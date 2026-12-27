import path from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { ExpertSquadPackageManager } from "../../opencorvus/script/website-boundary/src/expert-squad/manager.js"
import { ExpertSquadRegistry } from "../../opencorvus/script/website-boundary/src/expert-squad/registry.js"
import { shippedDistributionSources } from "../../opencorvus/script/website-boundary/script/expert-squad-shipped-inventory.js"
import { projectExpertSquadFacts } from "../src/lib/expert-squad-facts"
import { projectPublicSquadRecord, type PublicSquadRecord } from "../src/content/public-market"
import { squadCompositions } from "../src/content/squad-compositions"
import {
  registryDigest,
  websiteRegistryFacts,
  websiteRegistryProjection,
  websiteRegistrySeedSchema,
  type WebsiteRegistrySeed,
} from "../src/lib/website-registry-contract"
import { generateExpertSquadDistribution, publishGeneratedText } from "./generate-expert-squad-distribution"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")

export function createWebsiteRegistrySeed(
  records: readonly PublicSquadRecord[],
  distribution: Awaited<ReturnType<typeof generateExpertSquadDistribution>>,
): WebsiteRegistrySeed {
  const byIdentity = new Map(records.map((entry) => [`${entry.identity.namespace}/${entry.identity.id}`, entry]))
  const packages = distribution.catalog.packages.map((item) => {
    const identity = `${item.namespace}/${item.id}`
    const entry = byIdentity.get(identity)
    if (!entry || item.packageDigest !== entry.identity.digest || item.version !== entry.identity.version) {
      throw new Error(`Registry seed archive disagrees with canonical Market facts for ${identity}`)
    }
    const projection = websiteRegistryProjection(entry, item.disposition, item.archive)
    return { ...projection, factsSha256: registryDigest(websiteRegistryFacts(projection)) }
  })
  return websiteRegistrySeedSchema.parse({
    protocol: "opencorvus/website-registry-seed@1",
    schemaVersion: 1,
    catalog: {
      path: distribution.catalogPath,
      sha256: distribution.catalogSha256,
      bytes: Buffer.byteLength(`${JSON.stringify(distribution.catalog, null, 2)}\n`),
    },
    resources: distribution.catalog.resources,
    packages,
  })
}

if (import.meta.main) {
  const check = process.argv.includes("--check")
  // The website prebuild and precheck both run this producer before Astro.
  const boundary = Bun.spawnSync(
    [process.execPath, path.join(repoRoot, "packages/opencorvus/script/generate-website-boundary.ts"), "--check"],
    {
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  if (boundary.exitCode !== 0) throw new Error("Website boundary freshness check failed")
  const market = await ExpertSquadPackageManager.payloadMarket({ projectDirectory: process.cwd() })
  const marketByIdentity = new Map(market.map((item) => [`${item.namespace}/${item.id}`, item]))
  const { sources: shippedSources, embeddedIdentities: embeddedIDs } = shippedDistributionSources(repoRoot)
  const shippedPackages = shippedSources.map((source) => ({
    source,
    loaded: ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source),
  }))
  for (const { loaded } of shippedPackages) {
    const identity = `${loaded.namespace}/${loaded.id}`
    if (embeddedIDs.has(identity)) continue
    const item = marketByIdentity.get(identity)
    if (!item || item.packageDigest !== loaded.packageDigest) {
      throw new Error(`Payload market and shipped declaration disagree for ${identity}`)
    }
  }

  const records = shippedPackages.map(({ loaded }) => projectPublicSquadRecord(projectExpertSquadFacts(loaded)))

  const distribution = await generateExpertSquadDistribution(
    undefined,
    undefined,
    undefined,
    {
      sources: shippedSources,
      embeddedIdentities: embeddedIDs,
    },
    check ? "check" : "full",
  )
  const registrySeed = createWebsiteRegistrySeed(records, distribution)
  // The seed is a build output, absent on clean checkouts. Check it when
  // available, and always check the two versioned TypeScript projections.
  const seedPath = fileURLToPath(new URL("../.generated/website-registry-seed.json", import.meta.url))
  if (!check || existsSync(seedPath))
    await publishGeneratedText(seedPath, `${JSON.stringify(registrySeed, null, 2)}\n`, check)

  /*
   * Expert Squad composition facts.
   *
   * `src/content/squad-compositions.ts` declares which squads make up each published combination and
   * what each stage is called. It deliberately declares no counts: "six squads, thirty-three roles"
   * is exactly the claim that survives a year past the squad that gained a role. The counts are
   * resolved here, from the same records the market pages are built from, and an unknown squad id is
   * a hard failure rather than a silently shorter chain.
   */
  const publicRecordsByIdentity = new Map(
    records.map((record) => [`${record.identity.namespace}/${record.identity.id}`, record]),
  )

  function resolveCompositionSquad(squadId: string, compositionID: string) {
    const record = publicRecordsByIdentity.get(squadId)
    if (!record) {
      throw new Error(
        `Squad composition ${compositionID} names ${squadId}, which is not in the shipped Expert Squad catalog`,
      )
    }
    return {
      namespace: record.identity.namespace,
      id: record.identity.id,
      displayLabel: record.displayLabel,
      agentCount: record.agents.length,
    }
  }

  const compositions = Object.fromEntries(
    squadCompositions.map((composition) => {
      const squads = composition.steps.map((step) => resolveCompositionSquad(step.squadId, composition.id))
      const expanded = (composition.expandedSteps ?? []).map((step) =>
        resolveCompositionSquad(step.squadId, composition.id),
      )
      const extras = (composition.extras?.squadIds ?? []).map((id) => resolveCompositionSquad(id, composition.id))
      const roleCount = squads.reduce((sum, squad) => sum + squad.agentCount, 0)
      const expandedRoleCount = expanded.reduce((sum, squad) => sum + squad.agentCount, 0)
      const extraRoleCount = extras.reduce((sum, squad) => sum + squad.agentCount, 0)
      return [
        composition.id,
        {
          squads,
          expanded,
          extras,
          squadCount: squads.length,
          roleCount,
          expandedSquadCount: expanded.length,
          expandedRoleCount,
          withExtrasSquadCount: squads.length + extras.length,
          withExtrasRoleCount: roleCount + extraRoleCount,
        },
      ] as const
    }),
  )

  await publishGeneratedText(
    fileURLToPath(new URL("../src/content/squad-compositions.generated.ts", import.meta.url)),
    [
      "// Auto-generated by script/generate-public-market.ts. Do not edit.",
      "// Squad and role counts for every combination declared in src/content/squad-compositions.ts,",
      "// resolved from the shipped catalog so published totals cannot drift from the packages.",
      "//",
      "// Typed rather than `as const`: these are counts a consumer does arithmetic over, and literal",
      "// types would make `roleCount === sum(agentCount)` a type error instead of an assertion.",
      "",
      "export type GeneratedCompositionSquad = {",
      "  readonly namespace: string",
      "  readonly id: string",
      '  readonly displayLabel: { readonly root: string; readonly "zh-cn": string }',
      "  readonly agentCount: number",
      "}",
      "",
      "export type GeneratedComposition = {",
      "  readonly squads: readonly GeneratedCompositionSquad[]",
      "  readonly expanded: readonly GeneratedCompositionSquad[]",
      "  readonly extras: readonly GeneratedCompositionSquad[]",
      "  readonly squadCount: number",
      "  readonly roleCount: number",
      "  readonly expandedSquadCount: number",
      "  readonly expandedRoleCount: number",
      "  readonly withExtrasSquadCount: number",
      "  readonly withExtrasRoleCount: number",
      "}",
      "",
      "export const generatedSquadCompositions: Readonly<Record<string, GeneratedComposition>> =",
      JSON.stringify(compositions, null, 2),
      "",
    ].join("\n"),
    check,
  )
}
