import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { createHash } from "node:crypto"
import z from "zod"
import { DEFAULT_PROMPT_PROFILE_ID } from "@/agent/prompt-profile"
import type { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { Instance } from "@/project/instance"
import { Skill } from "@/skill/skill"
import { joinAll } from "@/util/queue"
import { getLoadedBuiltInPackages } from "../builtin"
import { decodeCatalogCursor, encodeCatalogCursor } from "../catalog-cursor"
import {
  ExpertSquadCatalogSchema,
  ExpertSquadCatalogIndexEntrySchema,
  ExpertSquadCatalogPageSchema,
  ExpertSquadDiagnosticPageSchema,
  ExpertSquadInventoryStatusSchema,
  ExpertSquadSettingsDetailSchema,
  type ExpertSquadCatalogIndexEntry,
  type ExpertSquadCatalogInspection,
  type ExpertSquadCatalogPage,
  type ExpertSquadDiagnosticPage,
  type ExpertSquadCatalog,
  type ExpertSquadCatalogSummary,
} from "../catalog"
import { scoreDiscoveryFields, type DiscoverySearchField } from "@/capability/fuzzy"
import { BUILTIN_EXPERT_SQUAD_NAMESPACE } from "../id"
import { expertSquadSearchLocalizations } from "../../../generated/expert-squad-search-localization"
import { compareCanonicalStrings } from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import { materializeExpertSquadCapabilities } from "../capability-grants"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { NamedError } from "@opencorvus-ai/util/error"
import {
  discoverAvailableExternalPackages,
  packageForActiveProfile,
  skillInventoryByName,
  resolvedPackageRevision,
} from "./package"
import { catalogRow, catalogInspectionFromPackage, catalogSummaryFromPackage } from "./catalog-row"
import { type ExpertSquadCatalogInput, type CapabilityResolutionContext } from "./contract"
import { resolvePackageCapabilitySet } from "./resolve"
import { resolveSkillProjectionForContext } from "./turn"
import { activeAgentProjection } from "./prompt"

function disambiguateDisplayLabels<T extends { index: ExpertSquadCatalogIndexEntry }>(rows: readonly T[]): T[] {
  const idsByLabel = new Map<string, Set<string>>()
  for (const row of rows) {
    const label = row.index.display_label
    let ids = idsByLabel.get(label)
    if (!ids) {
      ids = new Set()
      idsByLabel.set(label, ids)
    }
    ids.add(row.index.id)
  }
  return rows.map((row) => {
    const ids = idsByLabel.get(row.index.display_label)
    if (!ids || ids.size <= 1) return row
    const disambiguated = `${row.index.display_label} (${row.index.id})`.slice(0, 240)
    return {
      ...row,
      index: {
        ...row.index,
        display_label: disambiguated,
      },
    }
  })
}

async function buildCatalogInventory(projectDirectory?: string) {
  const external = await discoverAvailableExternalPackages(projectDirectory)
  const builtIns = getLoadedBuiltInPackages().map((pkg) => catalogRow({ pkg, builtIn: true }))
  const installed = (pkg: ExpertSquadRegistry.CatalogDeclaration) => catalogRow({ pkg, builtIn: false })
  const effectiveRows = disambiguateDisplayLabels([...builtIns, ...external.items.map(installed)])
  const installationRows = disambiguateDisplayLabels([
    ...builtIns,
    ...external.installations
      .sort((left, right) => {
        if (left.installationScope === right.installationScope) return left.id.localeCompare(right.id)
        return left.installationScope === "project" ? -1 : 1
      })
      .map(installed),
  ])
  const declarationRevision = (row: (typeof installationRows)[number]) =>
    createHash("sha256")
      .update(JSON.stringify({ version: row.pkg.version, manifest: row.pkg.manifest }))
      .digest("hex")
  const revision = createHash("sha256")
    .update(
      JSON.stringify({
        effective: effectiveRows.map((row) => ({ index: row.index, declaration: declarationRevision(row) })),
        installations: installationRows.map((row) => ({ index: row.index, declaration: declarationRevision(row) })),
        issues: external.issues,
        warnings: external.warnings,
      }),
    )
    .digest("hex")
  return {
    projectSelectorPackages: external.items,
    effectiveRows,
    installationRows,
    builtInCount: builtIns.length,
    revision,
    issues: external.issues,
    warnings: external.warnings,
  }
}

type CatalogInventory = Awaited<ReturnType<typeof buildCatalogInventory>>

const catalogInventoryCache = new Map<string, { generation: string; inventory: Promise<CatalogInventory> }>()

async function catalogInventory(projectDirectory?: string): Promise<CatalogInventory> {
  return ExpertSquadRegistry.stableInventory(async (generation) => {
    const key = `${projectDirectory ? path.resolve(projectDirectory) : "<global>"}:${ExpertSquadRegistry.genomeCacheIdentity(projectDirectory)}`
    const active = catalogInventoryCache.get(key)
    if (active?.generation === generation) {
      const existing = await active.inventory
      if (existing.issues.length === 0) return existing
    }
    const inventory = buildCatalogInventory(projectDirectory)
    catalogInventoryCache.delete(key)
    catalogInventoryCache.set(key, { generation, inventory })
    if (catalogInventoryCache.size > 64) catalogInventoryCache.delete(catalogInventoryCache.keys().next().value!)
    try {
      return await inventory
    } catch (error) {
      if (catalogInventoryCache.get(key)?.inventory === inventory) catalogInventoryCache.delete(key)
      throw error
    }
  })
}

function catalogQueryFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function catalogRowKey(entry: ExpertSquadCatalogIndexEntry): string {
  return entry.source.kind === "built_in"
    ? `built_in:${entry.id}`
    : `${entry.source.installation_scope}:${entry.source.namespace}:${entry.id}`
}

// Installed packages keep their English source bytes, so discovery has to reach the same reviewed
// localized projection the market search uses. Otherwise a request that finds a Squad in the market
// stops finding it the moment that Squad is installed.
function catalogLocalizedSearchFields(entry: ExpertSquadCatalogIndexEntry): DiscoverySearchField[] {
  const namespace = entry.source.kind === "built_in" ? BUILTIN_EXPERT_SQUAD_NAMESPACE : entry.source.namespace
  const localization = expertSquadSearchLocalizations[`${namespace}/${entry.id}`]
  if (!localization) return []
  return [
    ...localization.primary.map((text) => ({ text, weight: 0.94 })),
    ...localization.detail.map((text) => ({ text, weight: 0.8 })),
  ]
}

export async function searchCatalog(input: {
  projectDirectory?: string
  view?: "effective" | "installations"
  query?: string
  productPillar?: "code" | "work"
  restrictToExpertSquadIDs?: readonly string[]
  cursor?: string
  limit?: number
  activeEffective?: string
}): Promise<ExpertSquadCatalogPage> {
  const inventory = await catalogInventory(input.projectDirectory)
  const sourceRows = input.view === "installations" ? inventory.installationRows : inventory.effectiveRows
  const restrictedIDs = input.restrictToExpertSquadIDs
    ? new Set([...new Set(input.restrictToExpertSquadIDs)])
    : undefined
  const query = input.query?.trim() ?? ""
  const queryFingerprint = catalogQueryFingerprint({
    kind: "catalog_search",
    view: input.view ?? "effective",
    query: query.toLowerCase(),
    product_pillar: input.productPillar ?? null,
    restricted_ids: restrictedIDs ? [...restrictedIDs].sort(compareCanonicalStrings) : null,
  })
  const rankedCacheKey = `${inventory.revision}:${queryFingerprint}`
  let ranked = rankedCatalogSearches.get(rankedCacheKey)
  if (!ranked) {
    ranked = sourceRows
      .filter((row) => !restrictedIDs || restrictedIDs.has(row.index.id))
      .filter((row) => !input.productPillar || row.index.product_pillars.includes(input.productPillar))
      .flatMap((row) => {
        if (!query) return [{ index: row.index, score: null as number | null }]
        const score = scoreDiscoveryFields(
          query,
          [
            { text: row.index.id, weight: 1, kind: "name" },
            { text: row.index.name, weight: 1, kind: "name" },
            { text: row.index.display_label, weight: 0.96, kind: "name" },
            { text: row.index.description ?? "", weight: 0.9 },
            ...catalogLocalizedSearchFields(row.index),
          ],
          { requireWordEvidence: true },
        )
        return score === undefined ? [] : [{ index: row.index, score }]
      })
      .sort((left, right) => {
        if (left.score !== right.score) {
          if (left.score === null) return -1
          if (right.score === null) return 1
          return right.score - left.score
        }
        return catalogRowKey(left.index).localeCompare(catalogRowKey(right.index))
      })
      .map(({ index }) => index)
    rankedCatalogSearches.set(rankedCacheKey, ranked)
    if (rankedCatalogSearches.size > 128) rankedCatalogSearches.delete(rankedCatalogSearches.keys().next().value!)
  }
  const limit = z
    .number()
    .int()
    .min(1)
    .max(20)
    .parse(input.limit ?? 20)
  const offset = input.cursor ? decodeCatalogCursor(input.cursor, inventory.revision, queryFingerprint, ranked.length) : 0
  const pageRows = ranked.slice(offset, offset + limit)
  const nextOffset = offset + pageRows.length
  const activeEffective =
    input.activeEffective && inventory.effectiveRows.some((row) => row.index.id === input.activeEffective)
      ? input.activeEffective
      : input.activeEffective !== undefined
        ? DEFAULT_PROMPT_PROFILE_ID
        : undefined
  return ExpertSquadCatalogPageSchema.parse({
    catalog_revision: inventory.revision,
    entries: pageRows,
    next_cursor:
      nextOffset < ranked.length ? encodeCatalogCursor(inventory.revision, queryFingerprint, nextOffset) : null,
    total_count: ranked.length,
    ...(activeEffective ? { active_effective: activeEffective } : {}),
  })
}

const rankedCatalogSearches = new Map<string, ExpertSquadCatalogIndexEntry[]>()

const catalogWorkflowSummaries = new Map<string, ExpertSquadCatalogInspection["workflows"]>()

const catalogDiagnosticEntries = new Map<string, ExpertSquadDiagnosticPage["entries"]>()

export const MissionVisibleExpertSquadCatalogError = NamedError.create(
  "MissionVisibleExpertSquadCatalogError",
  z.object({
    message: z.string(),
    code: z.literal("MISSION_VISIBLE_EXPERT_SQUAD_CATALOG_UNAVAILABLE"),
    heldCount: z.number().int().positive(),
    unknownCount: z.number().int().nonnegative(),
    incompatibleCount: z.number().int().nonnegative(),
    heldSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
    catalogRevision: z.string().regex(/^[a-f0-9]{64}$/),
  }),
)

/** Complete owner-published index. Caller product-pillar and held-set
 * filtering belongs to the runtime catalog projection, not this revision. */
export async function catalogIndexSnapshot(projectDirectory: string): Promise<{
  revision: string
  entries: readonly ExpertSquadCatalogIndexEntry[]
}> {
  const { effectiveRows, revision } = await catalogInventory(projectDirectory)
  return Object.freeze({
    revision,
    entries: Object.freeze(effectiveRows.map((row) => ExpertSquadCatalogIndexEntrySchema.parse(row.index))),
  })
}

export async function recommendationCatalogSnapshot(input: {
  projectDirectory: string
  productPillar: "code" | "work"
  restrictToExpertSquadIDs?: readonly string[]
}): Promise<{ revision: string; entries: readonly ExpertSquadCatalogIndexEntry[] }> {
  const restrictedIDs = input.restrictToExpertSquadIDs ? [...new Set(input.restrictToExpertSquadIDs)] : undefined
  const { entries, revision } = await catalogIndexSnapshot(input.projectDirectory)
  const byID = new Map(entries.map((entry) => [entry.id, entry]))
  const unknown = (restrictedIDs ?? []).filter((id) => !byID.has(id))
  const requested =
    restrictedIDs === undefined
      ? [...byID.values()]
      : restrictedIDs.flatMap((id) => {
          const squad = byID.get(id)
          return squad ? [squad] : []
        })
  const incompatible = requested.filter((squad) => !squad.product_pillars.includes(input.productPillar))
  if (restrictedIDs !== undefined && (unknown.length > 0 || incompatible.length > 0)) {
    const heldSnapshotHash = createHash("sha256")
      .update(JSON.stringify([...restrictedIDs].sort(compareCanonicalStrings)))
      .digest("hex")
    const detail =
      unknown.length > 0 && incompatible.length > 0
        ? `${unknown.length} unknown and ${incompatible.length} incompatible with ${input.productPillar}`
        : unknown.length > 0
          ? `${unknown.length} unknown Expert Squad selection(s)`
          : `${incompatible.length} Expert Squad selection(s) incompatible with ${input.productPillar}`
    throw new MissionVisibleExpertSquadCatalogError({
      message: `Mission-visible Expert Squad selection rejected: ${detail}.`,
      code: "MISSION_VISIBLE_EXPERT_SQUAD_CATALOG_UNAVAILABLE",
      heldCount: restrictedIDs.length,
      unknownCount: unknown.length,
      incompatibleCount: incompatible.length,
      heldSnapshotHash,
      catalogRevision: revision,
    })
  }
  const selected = requested.filter((squad) => squad.product_pillars.includes(input.productPillar))
  return Object.freeze({
    revision,
    entries: Object.freeze(selected.map((squad) => ExpertSquadCatalogIndexEntrySchema.parse(squad))),
  })
}

export async function recommendationCatalog(input: {
  projectDirectory: string
  productPillar: "code" | "work"
  restrictToExpertSquadIDs?: readonly string[]
}): Promise<ExpertSquadCatalogIndexEntry[]> {
  return [...(await recommendationCatalogSnapshot(input)).entries]
}

export const ExpertSquadCatalogConflictError = NamedError.create(
  "ExpertSquadCatalogConflictError",
  z
    .object({
      message: z.string(),
      id: z.string().optional(),
      installationScope: z.string().optional(),
      namespace: z.string().optional(),
    })
    .strict(),
)

const MAX_CATALOG_COHERENT_ATTEMPTS = 4

export async function catalogInspection(input: {
  projectDirectory?: string
  id: string
  installationScope?: "built_in" | "project" | "global"
  namespace?: string
  agentCursor?: string
  workflowCursor?: string
}): Promise<ExpertSquadCatalogInspection | undefined> {
  if (input.installationScope && input.installationScope !== "built_in" && !input.namespace) {
    throw new Error("Installed expert squad inspection requires namespace.")
  }
  const hasPinnedCursor = Boolean(input.workflowCursor || input.agentCursor)
  for (let attempt = 1; attempt <= MAX_CATALOG_COHERENT_ATTEMPTS; attempt += 1) {
    const inventory = await catalogInventory(input.projectDirectory)
    const rows = input.installationScope ? inventory.installationRows : inventory.effectiveRows
    const row = rows.find((row) => {
      if (row.index.id !== input.id) return false
      if (!input.installationScope) return true
      if (input.installationScope === "built_in") return row.index.source.kind === "built_in"
      return (
        row.index.source.kind === "installed_package" &&
        row.index.source.installation_scope === input.installationScope &&
        (!input.namespace || row.index.source.namespace === input.namespace)
      )
    })
    if (!row) return undefined
    const workflowCount = Object.keys(row.pkg.manifest.capability_projection.virtual_workflows ?? {}).length
    const queryFingerprint = catalogQueryFingerprint({
      kind: "workflow_inspection",
      identity: catalogRowKey(row.index),
    })
    const offset = input.workflowCursor
      ? decodeCatalogCursor(input.workflowCursor, inventory.revision, queryFingerprint, workflowCount)
      : 0
    const workflowCacheKey = `${inventory.revision}:${catalogRowKey(row.index)}`
    let workflows = catalogWorkflowSummaries.get(workflowCacheKey)
    if (!workflows) {
      workflows = Object.entries(row.pkg.manifest.capability_projection.virtual_workflows ?? {})
        .sort(([left], [right]) => compareCanonicalStrings(left, right))
        .map(([id, workflow]) => ({
          id,
          label: workflow.label.slice(0, 240),
          description: workflow.description.slice(0, 500),
          node_count: Object.keys(workflow.nodes).length,
        }))
      catalogWorkflowSummaries.set(workflowCacheKey, workflows)
      if (catalogWorkflowSummaries.size > 64)
        catalogWorkflowSummaries.delete(catalogWorkflowSummaries.keys().next().value!)
    }
    const agentIDs = Object.keys(row.pkg.manifest.capability_projection.agents).sort(compareCanonicalStrings)
    const agentFingerprint = catalogQueryFingerprint({ kind: "agent_inspection", identity: catalogRowKey(row.index) })
    const agentOffset = input.agentCursor
      ? decodeCatalogCursor(input.agentCursor, inventory.revision, agentFingerprint, agentIDs.length)
      : 0
    const nextAgentOffset = Math.min(agentOffset + 10, agentIDs.length)
    const agents = agentIDs.slice(agentOffset, nextAgentOffset).map((agentID) => {
      const projection = row.pkg.manifest.capability_projection.agents[agentID]
      const capabilities = materializeExpertSquadCapabilities({
        manifest: row.pkg.manifest,
        projection,
        runtime: { kind: "worker", baseRole: projection.base_role as RuntimeTemplateID },
        context: `Expert Squad inspection ${row.index.id}/${agentID}`,
      })
      return {
        agent_id: agentID,
        label: projection.label,
        description: projection.description ?? "",
        base_role: projection.base_role,
        capability_refs: capabilities.expandedRefs.map(CapabilityRefCodec.encode),
      }
    })
    let selected: z.output<typeof ExpertSquadSettingsDetailSchema> | undefined
    try {
      selected = await settingsDetail({
        projectDirectory: input.projectDirectory ?? Instance.directory,
        id: row.index.id,
        installationScope: row.index.source.kind === "built_in" ? "built_in" : row.index.source.installation_scope,
        ...(row.index.source.kind === "installed_package" ? { namespace: row.index.source.namespace } : {}),
      })
    } catch (error) {
      if (ExpertSquadCatalogConflictError.isInstance(error) && !hasPinnedCursor && attempt < MAX_CATALOG_COHERENT_ATTEMPTS) {
        continue
      }
      throw error
    }
    if (!selected) return undefined
    if (selected.selection.catalog_revision !== inventory.revision) {
      if (!hasPinnedCursor && attempt < MAX_CATALOG_COHERENT_ATTEMPTS) continue
      throw new ExpertSquadCatalogConflictError({
        id: input.id,
        ...(input.installationScope ? { installationScope: input.installationScope } : {}),
        ...(input.namespace ? { namespace: input.namespace } : {}),
        message: "Expert squad catalog changed concurrently while loading inspection detail; retry the request.",
      })
    }
    const nextOffset = Math.min(offset + 20, workflowCount)
    return catalogInspectionFromPackage({
      pkg: { ...row.pkg, packageDigest: selected.selected.package_digest },
      builtIn: row.builtIn,
      workflows: workflows.slice(offset, offset + 20),
      workflowCount,
      agents,
      agentCount: agentIDs.length,
      nextAgentCursor:
        nextAgentOffset < agentIDs.length
          ? encodeCatalogCursor(inventory.revision, agentFingerprint, nextAgentOffset)
          : null,
      nextWorkflowCursor:
        nextOffset < workflowCount ? encodeCatalogCursor(inventory.revision, queryFingerprint, nextOffset) : null,
    })
  }
  throw new ExpertSquadCatalogConflictError({
    id: input.id,
    ...(input.installationScope ? { installationScope: input.installationScope } : {}),
    ...(input.namespace ? { namespace: input.namespace } : {}),
    message: "Expert squad catalog changed concurrently while loading inspection detail; retry the request.",
  })
}

export async function settingsInventory(projectDirectory?: string) {
  const inventory = await catalogInventory(projectDirectory)
  return ExpertSquadInventoryStatusSchema.parse({
    catalog_revision: inventory.revision,
    effective_count: inventory.effectiveRows.length,
    installation_count: inventory.installationRows.length,
    built_in_count: inventory.builtInCount,
    issue_count: inventory.issues.length,
    warning_count: inventory.warnings.length,
  })
}

export async function catalogDiagnostics(input: {
  projectDirectory?: string
  cursor?: string
  limit?: number
}): Promise<ExpertSquadDiagnosticPage> {
  const inventory = await catalogInventory(input.projectDirectory)
  let entries = catalogDiagnosticEntries.get(inventory.revision)
  if (!entries) {
    entries = [
      ...inventory.issues.map((issue) => ({ kind: "issue" as const, issue })),
      ...inventory.warnings.map((warning) => ({ kind: "warning" as const, warning })),
    ]
    catalogDiagnosticEntries.set(inventory.revision, entries)
    if (catalogDiagnosticEntries.size > 64) {
      catalogDiagnosticEntries.delete(catalogDiagnosticEntries.keys().next().value!)
    }
  }
  const queryFingerprint = catalogQueryFingerprint({ kind: "catalog_diagnostics" })
  const offset = input.cursor ? decodeCatalogCursor(input.cursor, inventory.revision, queryFingerprint, entries.length) : 0
  const limit = z
    .number()
    .int()
    .min(1)
    .max(20)
    .parse(input.limit ?? 20)
  const page = entries.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return ExpertSquadDiagnosticPageSchema.parse({
    catalog_revision: inventory.revision,
    entries: page,
    next_cursor:
      nextOffset < entries.length ? encodeCatalogCursor(inventory.revision, queryFingerprint, nextOffset) : null,
    total_count: entries.length,
  })
}

export async function settingsDetail(input: {
  projectDirectory: string
  id: string
  installationScope: "built_in" | "project" | "global"
  namespace?: string
}): Promise<z.output<typeof ExpertSquadSettingsDetailSchema> | undefined> {
  if (input.installationScope !== "built_in" && !input.namespace) {
    throw new Error("Installed expert squad settings detail requires namespace.")
  }
  for (let attempt = 1; attempt <= MAX_CATALOG_COHERENT_ATTEMPTS; attempt += 1) {
    const generation = await ExpertSquadRegistry.catalogInventoryGeneration()
    const inventory = await catalogInventory(input.projectDirectory)
    const declaration = inventory.installationRows.find((row) => {
      if (row.index.id !== input.id) return false
      const source = row.index.source
      return input.installationScope === "built_in"
        ? source.kind === "built_in"
        : source.kind === "installed_package" &&
            source.installation_scope === input.installationScope &&
            source.namespace === input.namespace
    })
    let selected: ExpertSquadCatalogSummary | undefined
    let drifted = false
    if (input.installationScope === "built_in") {
      if (declaration?.builtIn) selected = catalogSummaryFromPackage(declaration)
    } else {
      let loaded: ExpertSquadRegistry.CatalogPackage | undefined
      try {
        loaded = await ExpertSquadRegistry.loadInstalledCatalogPackage({
          projectDirectory: input.projectDirectory,
          installationScope: input.installationScope,
          namespace: input.namespace!,
          id: input.id,
        })
      } catch {
        await ExpertSquadRegistry.clearInventoryProjections()
        if ((await ExpertSquadRegistry.catalogInventoryGeneration()) !== generation && attempt < MAX_CATALOG_COHERENT_ATTEMPTS) {
          continue
        }
        return undefined
      }
      if (loaded) {
        if (
          !declaration ||
          loaded.id !== declaration.pkg.id ||
          loaded.namespace !== declaration.pkg.namespace ||
          loaded.version !== declaration.pkg.version ||
          !isDeepStrictEqual(loaded.manifest, declaration.pkg.manifest)
        ) {
          drifted = true
        } else {
          selected = catalogSummaryFromPackage({
            pkg: { ...loaded, installationScope: input.installationScope },
            builtIn: false,
          })
        }
      }
    }
    if (drifted || (await ExpertSquadRegistry.catalogInventoryGeneration()) !== generation) {
      await ExpertSquadRegistry.clearInventoryProjections()
      if (attempt < MAX_CATALOG_COHERENT_ATTEMPTS) continue
      throw new ExpertSquadCatalogConflictError({
        id: input.id,
        installationScope: input.installationScope,
        ...(input.namespace ? { namespace: input.namespace } : {}),
        message: "Expert squad catalog changed concurrently while loading settings detail; retry the request.",
      })
    }
    if (!selected) return undefined
    const winner = inventory.effectiveRows.find((row) => row.index.id === input.id)
    const collision = input.installationScope === "built_in" && inventory.issues.some((issue) => issue.id === input.id)
    return ExpertSquadSettingsDetailSchema.parse({
      scope: { kind: "project", directory: input.projectDirectory },
      selected,
      selection: {
        catalog_revision: inventory.revision,
        effective_identity: winner && !collision ? { id: winner.index.id, source: winner.index.source } : null,
      },
    })
  }
  throw new ExpertSquadCatalogConflictError({
    id: input.id,
    installationScope: input.installationScope,
    ...(input.namespace ? { namespace: input.namespace } : {}),
    message: "Expert squad catalog changed concurrently while loading settings detail; retry the request.",
  })
}

export async function catalog(input: ExpertSquadCatalogInput): Promise<ExpertSquadCatalog> {
  const projectDirectory = input.scope.directory
  const [inventory, defaultSkills] = await joinAll([
    catalogInventory(projectDirectory),
    input.defaultSkills === undefined
      ? Instance.provideProjectIdentity({ directory: projectDirectory, fn: () => Skill.all() })
      : Promise.resolve(input.defaultSkills),
  ])
  const activePackage = await packageForActiveProfile({
    projectDirectory,
    config: input.config,
    defaultSkills,
    packageRevision: input.packageRevision,
  })
  const active = activePackage.profileID
  const context: CapabilityResolutionContext = {
    active: activePackage,
    projectID:
      !activePackage.builtIn && activePackage.pkg.installationScope === "project"
        ? await Instance.provideProjectIdentity({ directory: projectDirectory, fn: () => Instance.project.id })
        : null,
    defaultSkills,
    defaultSkillsByName: skillInventoryByName(defaultSkills),
  }
  const activeCapabilitySet = await resolvePackageCapabilitySet(context, input.config, "inspection")
  const skillProjection = await resolveSkillProjectionForContext({
    context,
    config: input.config,
    projectDirectory,
    projectSelectorPackages: inventory.projectSelectorPackages,
    capabilitySet: activeCapabilitySet,
  })
  const packageRevision = resolvedPackageRevision(context)
  return ExpertSquadCatalogSchema.parse({
    active: {
      name: ExpertSquadRegistry.displayName(activePackage.pkg.manifest),
      effective: active,
      project: input.projectActive,
      session_override: input.sessionOverride,
      package_revision: {
        scope: packageRevision.scope,
        project_id: packageRevision.projectID,
        namespace: packageRevision.namespace,
        id: packageRevision.id,
        version: packageRevision.version,
        package_digest: packageRevision.packageDigest,
      },
    },
    default: DEFAULT_PROMPT_PROFILE_ID,
    scope: input.scope,
    launch_catalog_revision: inventory.revision,
    ...(skillProjection.disabledDefaultMcpServers.length > 0
      ? { disabled_default_mcp_servers: skillProjection.disabledDefaultMcpServers }
      : {}),
    active_agent_projection: await activeAgentProjection({
      capabilitySet: activeCapabilitySet,
      promptProfileActive: active,
    }),
    active_skill_projection: {
      active_squad_id: skillProjection.expertSquadID,
      built_in: skillProjection.builtIn,
      projection_hash: skillProjection.projectionHash,
      projected_tool_ids: skillProjection.projectedToolIDs,
      projected_agent_ids: skillProjection.projectedAgentIDs,
      selector_skill_names: skillProjection.selectorSkillNames,
      production_skill_names: skillProjection.productionSkillNames,
      projected_skill_names: skillProjection.projectedSkillNames,
      production_grants: skillProjection.productionSkills.map((grant) => ({
        kind: grant.kind,
        authority: grant.authority,
        source: grant.source,
        ref: grant.ref,
        agent_ids: grant.agentIDs,
        skill: {
          name: grant.skill.name,
          description: grant.skill.description,
          builtin: grant.skill.builtin,
          location: grant.skill.location,
          required_tools: grant.skill.required_tools,
        },
      })),
    },
  })
}
