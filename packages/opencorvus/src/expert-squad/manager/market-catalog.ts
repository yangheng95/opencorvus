import { ExpertSquadRegistry } from "../registry"
import { materializeExpertSquadCapabilities } from "../capability-grants"
import { ExpertSquadPackageLocations } from "../locations"
import { payloadPackageSources } from "../../../generated/expert-squad-payload"
import { Filesystem } from "@/util/filesystem"
import { scoreDiscoveryFields } from "@/capability/fuzzy"
import path from "path"
import { createHash } from "node:crypto"
import type { PayloadMarketAvailability, PayloadMarketPage, PayloadMarketItem } from "./contracts"
import type { ProductPillar } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { expertSquadSearchLocalizations } from "../../../generated/expert-squad-search-localization"
import { decodeCatalogCursor, encodeCatalogCursor } from "../catalog-cursor"
import z from "zod"
import { lstat } from "fs/promises"

function payloadCapabilityCounts(loaded: ExpertSquadRegistry.EmbeddedPackageDeclaration) {
  const skills = new Set<string>()
  const tools = new Set<string>()
  const mcp = new Set<string>()
  const projections = [
    materializeExpertSquadCapabilities({
      manifest: loaded.manifest,
      projection: loaded.manifest.capability_projection.scheduler,
      runtime: { kind: "scheduler" },
      context: "payload capability_projection.scheduler",
    }),
    ...ExpertSquadRegistry.agentProjectionEntries(loaded.manifest).map(({ agentID, baseRole, projection }) =>
      materializeExpertSquadCapabilities({
        manifest: loaded.manifest,
        projection,
        runtime: { kind: "worker", baseRole },
        context: `payload capability_projection.agents.${agentID}`,
      }),
    ),
  ]
  for (const capabilities of projections) {
    for (const ref of [...capabilities.defaultSkillRefs, ...capabilities.packageSkillRefs]) skills.add(ref)
    for (const ref of [
      ...capabilities.builtInToolIDs,
      ...capabilities.defaultToolRefs,
      ...capabilities.packageToolRefs,
    ])
      tools.add(ref)
    for (const ref of [
      ...capabilities.defaultMcpServerRefs,
      ...capabilities.packageMcpServerRefs,
      ...capabilities.defaultMcpToolRefs,
      ...capabilities.packageMcpToolRefs,
      ...capabilities.defaultMcpPromptRefs,
      ...capabilities.packageMcpPromptRefs,
      ...capabilities.defaultMcpResourceRefs,
      ...capabilities.packageMcpResourceRefs,
    ])
      mcp.add(ref)
  }
  return { skillCount: skills.size, toolCount: tools.size, mcpCount: mcp.size }
}

type MarketExistingPackage = {
  installationScope: ExpertSquadPackageLocations.InstallationScope
  installedVersion: string | null
  installedPackageDigest: string
}

const payloadMarketDeclarations = payloadPackageSources.map((source) =>
  ExpertSquadRegistry.loadEmbeddedCatalogDeclaration(source),
)
const payloadMarketNamespaces = new Map(payloadMarketDeclarations.map(({ id, namespace }) => [id, namespace]))

type MarketInstallation = {
  scopes: ExpertSquadPackageLocations.InstallationScope[]
  projectBlocked: boolean
}

async function marketInstallations(projectDirectory: string) {
  const installations = new Map<string, MarketInstallation>()
  const stateFor = (id: string) => {
    let state = installations.get(id)
    if (!state) {
      state = { scopes: [], projectBlocked: false }
      installations.set(id, state)
    }
    return state
  }
  const inventory = await ExpertSquadRegistry.discoverAvailableIdentities(projectDirectory, { view: "installations" })
  for (const declaration of inventory.items) {
    const namespace = payloadMarketNamespaces.get(declaration.id)
    if (namespace === undefined) continue
    if (namespace === declaration.namespace) stateFor(declaration.id).scopes.push(declaration.location)
    else if (declaration.location === "project") stateFor(declaration.id).projectBlocked = true
  }
  const projectPackagesRoot = ExpertSquadPackageLocations.project(projectDirectory).packagesRoot
  for (const issue of inventory.issues) {
    if (issue.id && payloadMarketNamespaces.has(issue.id) && Filesystem.contains(projectPackagesRoot, issue.location)) {
      stateFor(issue.id).projectBlocked = true
    }
  }
  const scopeOrder: Record<ExpertSquadPackageLocations.InstallationScope, number> = { project: 0, global: 1 }
  for (const state of installations.values()) state.scopes.sort((left, right) => scopeOrder[left] - scopeOrder[right])
  return installations
}

const MARKET_SELECTOR_SEARCH_LIMIT = 2_400
const MARKET_SKILL_SEARCH_LIMIT = 8_000
const MARKET_PROMPT_SEARCH_LIMIT = 14_000

function payloadSourceText(file: (typeof payloadPackageSources)[number]["files"][string]): string {
  if (typeof file === "string") return file
  if (!file) return ""
  return file.encoding === "utf8" ? file.content : Buffer.from(file.content, "base64").toString("utf8")
}

function boundedPayloadSearchText(
  source: (typeof payloadPackageSources)[number],
  matches: (relativePath: string) => boolean,
  limit: number,
  perFileLimit: number,
): string {
  let remaining = limit
  const selected: string[] = []
  for (const relativePath of Object.keys(source.files).sort()) {
    if (!matches(relativePath) || remaining <= 0) continue
    const text = payloadSourceText(source.files[relativePath]).trim()
    if (!text) continue
    const excerpt = text.slice(0, Math.min(remaining, perFileLimit))
    selected.push(`${relativePath}\n${excerpt}`)
    remaining -= excerpt.length
  }
  return selected.join("\n")
}

const payloadMarketPackageSearchFields = new Map(
  payloadPackageSources.map((source) => [
    `${source.namespace}/${source.id}`,
    {
      // The selector is the package's statement of when it should be chosen and carries
      // the strongest weight among its longer documents.
      selector: boundedPayloadSearchText(
        source,
        (relativePath) => relativePath === "selector.md",
        MARKET_SELECTOR_SEARCH_LIMIT,
        MARKET_SELECTOR_SEARCH_LIMIT,
      ),
      skills: boundedPayloadSearchText(
        source,
        (relativePath) => /^skills\/.+\/SKILL\.md$/u.test(relativePath),
        MARKET_SKILL_SEARCH_LIMIT,
        2_000,
      ),
      prompts: boundedPayloadSearchText(
        source,
        (relativePath) => /^agents\/.+\/system\.md$/u.test(relativePath),
        MARKET_PROMPT_SEARCH_LIMIT,
        1_200,
      ),
    },
  ]),
)
function payloadMarketScore(input: {
  query: string
  entry: (typeof payloadMarketDeclarations)[number]
  packageFields: { selector: string; skills: string; prompts: string } | undefined
  localization: { primary: readonly string[]; detail: readonly string[] } | undefined
}): number | undefined {
  return scoreDiscoveryFields(
    input.query,
    [
      { text: input.entry.id, weight: 1, kind: "name" },
      { text: input.entry.name, weight: 1, kind: "name" },
      { text: input.entry.label, weight: 0.96, kind: "name" },
      { text: input.entry.description ?? "", weight: 0.9 },
      { text: input.entry.manifest.selector.summary, weight: 0.82 },
      { text: input.entry.manifest.selector.selection_guidance, weight: 0.72 },
      ...(input.localization?.primary ?? []).map((text) => ({ text, weight: 0.94 })),
      ...(input.localization?.detail ?? []).map((text) => ({ text, weight: 0.8 })),
      { text: input.packageFields?.selector ?? "", weight: 0.9, kind: "document" },
      { text: input.packageFields?.skills ?? "", weight: 0.84, kind: "document" },
      { text: input.packageFields?.prompts ?? "", weight: 0.76, kind: "document" },
    ],
    { requireWordEvidence: true },
  )
}

const payloadMarketSnapshotCache = new Map<
  string,
  {
    generation: string
    snapshot: Promise<{
      revision: string
      installations: Map<string, MarketInstallation>
      ranked: Map<string, typeof payloadMarketDeclarations>
    }>
  }
>()

async function payloadMarketSnapshot(projectDirectory: string) {
  const key = path.resolve(projectDirectory)
  return ExpertSquadRegistry.stableInventory(async (generation) => {
    const active = payloadMarketSnapshotCache.get(key)
    if (active?.generation === generation) return active.snapshot
    const snapshot = (async () => {
      const installations = await marketInstallations(projectDirectory)
      const revision = createHash("sha256")
        .update(
          JSON.stringify({
            declarations: payloadMarketDeclarations.map(({ manifest: _manifest, ...entry }) => entry),
            installations: [...installations.entries()].sort(([left], [right]) => left.localeCompare(right)),
          }),
        )
        .digest("hex")
      return { revision, installations, ranked: new Map<string, typeof payloadMarketDeclarations>() }
    })()
    payloadMarketSnapshotCache.delete(key)
    payloadMarketSnapshotCache.set(key, { generation, snapshot })
    if (payloadMarketSnapshotCache.size > 64) {
      payloadMarketSnapshotCache.delete(payloadMarketSnapshotCache.keys().next().value!)
    }
    try {
      return await snapshot
    } catch (error) {
      if (payloadMarketSnapshotCache.get(key)?.snapshot === snapshot) payloadMarketSnapshotCache.delete(key)
      throw error
    }
  })
}

export async function payloadMarketPage(input: {
  projectDirectory: string
  query?: string
  availability?: PayloadMarketAvailability
  productPillar?: ProductPillar
  cursor?: string
  limit?: number
}): Promise<PayloadMarketPage> {
  const snapshot = await payloadMarketSnapshot(input.projectDirectory)
  const query = input.query?.trim() ?? ""
  const availability = input.availability ?? "all"
  const productPillar = input.productPillar
  const queryFingerprint = createHash("sha256")
    .update(JSON.stringify({ query: query.toLowerCase(), availability, product_pillar: productPillar ?? null }))
    .digest("hex")
  let ranked = snapshot.ranked.get(queryFingerprint)
  if (!ranked) {
    ranked = payloadMarketDeclarations
      .filter((entry) => {
        const installation = snapshot.installations.get(entry.id)
        const installed = (installation?.scopes.length ?? 0) > 0
        if (availability === "available") return !installed && !installation?.projectBlocked
        if (availability === "installed") return installed
        return true
      })
      .filter((entry) => !productPillar || entry.manifest.product_pillars.includes(productPillar))
      .flatMap((entry) => {
        if (!query) return [{ entry, score: null as number | null }]
        const score = payloadMarketScore({
          query,
          entry,
          packageFields: payloadMarketPackageSearchFields.get(`${entry.namespace}/${entry.id}`),
          localization: expertSquadSearchLocalizations[`${entry.namespace}/${entry.id}`],
        })
        return score === undefined ? [] : [{ entry, score }]
      })
      .sort((left, right) => {
        if (left.score !== right.score) {
          if (left.score === null) return -1
          if (right.score === null) return 1
          return right.score - left.score
        }
        return left.entry.id.localeCompare(right.entry.id)
      })
      .map(({ entry }) => entry)
  }
  snapshot.ranked.set(queryFingerprint, ranked)
  if (snapshot.ranked.size > 128) snapshot.ranked.delete(snapshot.ranked.keys().next().value!)
  const offset = input.cursor ? decodeCatalogCursor(input.cursor, snapshot.revision, queryFingerprint) : 0
  const limit = z
    .number()
    .int()
    .min(1)
    .max(20)
    .parse(input.limit ?? 20)
  const page = ranked.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return {
    catalogRevision: snapshot.revision,
    entries: page.map((entry) => ({
      namespace: entry.namespace,
      id: entry.id,
      name: entry.name.slice(0, 160),
      label: entry.label.slice(0, 160),
      ...(entry.description?.length ? { description: entry.description.slice(0, 1_000) } : {}),
      version: entry.version.slice(0, 80),
      productPillars: [...entry.manifest.product_pillars],
      installationScopes: snapshot.installations.get(entry.id)?.scopes ?? [],
    })),
    nextCursor:
      nextOffset < ranked.length ? encodeCatalogCursor(snapshot.revision, queryFingerprint, nextOffset) : null,
    totalCount: ranked.length,
  }
}

export async function payloadMarketDetail(input: {
  projectDirectory: string
  id: string
}): Promise<PayloadMarketItem | undefined> {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad market package id")
  const source = payloadPackageSources.find((candidate) => candidate.id === id)
  if (!source) return undefined
  const loaded = ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source)
  const installations = (
    await Promise.all(
      (["project", "global"] as const).map(async (scope): Promise<MarketExistingPackage | undefined> => {
        const root = ExpertSquadRegistry.installedPackageRoot({
          projectDirectory: input.projectDirectory,
          installationScope: scope,
          namespace: loaded.namespace,
          id: loaded.id,
        })
        const state = await lstat(root).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        })
        if (!state) return undefined
        if (!state.isDirectory() || state.isSymbolicLink()) throw new Error(`Invalid installed package root: ${root}`)
        const installed = await ExpertSquadRegistry.readInstalledPackageRevision(root)
        return installed
          ? {
              installationScope: scope,
              installedVersion: installed.version,
              installedPackageDigest: installed.packageDigest,
            }
          : undefined
      }),
    )
  )
    .filter((item): item is MarketExistingPackage => item !== undefined)
    .map((item) => ({
      installationScope: item.installationScope,
      installedVersion: item.installedVersion,
      installedPackageDigest: item.installedPackageDigest,
      updateAvailable: item.installedVersion !== loaded.version || item.installedPackageDigest !== loaded.packageDigest,
    }))
  return {
    namespace: loaded.namespace,
    id: loaded.id,
    name: loaded.name,
    label: loaded.label,
    description: loaded.description,
    version: loaded.version,
    productPillars: [...loaded.manifest.product_pillars],
    packageDigest: loaded.packageDigest,
    selectorSummary: loaded.selector.summary,
    agents: Object.entries(loaded.manifest.capability_projection.agents).map(([agentID, projection]) => ({
      id: agentID,
      label: projection.label,
      description: projection.description,
      baseRole: projection.base_role,
    })),
    ...payloadCapabilityCounts(loaded),
    installations,
  } satisfies PayloadMarketItem
}

export async function payloadMarket(input: { projectDirectory: string }): Promise<PayloadMarketItem[]> {
  const items = await Promise.all(
    payloadPackageSources.map((source) =>
      payloadMarketDetail({ projectDirectory: input.projectDirectory, id: source.id }),
    ),
  )
  return items.filter((item): item is PayloadMarketItem => item !== undefined)
}
