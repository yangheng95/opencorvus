import { assertPolicyNarrowing, evolutionPolicy } from "./operator-policy"
import { EffectiveGenome } from "./effective-genome"
import { createHash } from "node:crypto"
import { FactoryGenomeAssets } from "./factory-assets"
import { InvariantVerifier } from "./invariant-verifier"
import {
  computeChangedAssets,
  logicalAssetKey,
  diffGenomeTrees,
  verifyGenomeSmokeBoot,
  buildDefaultVersionNotes,
  GenomeSmokeBootError,
} from "./genome-repo"
import {
  classifyGenomeAssetPath,
  RsiDomainError,
  GenomeMetaPolicySchema,
  type RsiTier,
  type RsiAssetKind,
  type ScopeRef,
  type DeploymentRef,
  type GenomeManifest,
} from "./types"
import type { RsiChangedAssetRecord } from "./rsi.sql"
export interface GenomeEdit {
  path: string
  content: string | null
}
export function assertToolPromptWrites(paths: string[], allowBuiltinToolEvolution?: boolean) {
  if (allowBuiltinToolEvolution) return
  const affectedAssets = paths.filter(FactoryGenomeAssets.isBuiltinToolPromptPath)
  if (affectedAssets.length) throw new RsiDomainError("builtin_tool_evolution_disabled", { affectedAssets })
}
// A new micro-tool is one logical asset. Its descriptor determines the
// companion path. The normal compiler validates both files before staging.
export function manualAssetEdits(
  input: GenomeEdit & { microToolSource?: string | null; extraEdits?: readonly GenomeEdit[] },
): GenomeEdit[] {
  const { path, content, microToolSource, extraEdits } = input
  const edits: GenomeEdit[] = [{ path, content }]
  if (microToolSource !== undefined) {
    if (!/^micro-tools\/[a-z][a-z0-9_]{2,63}\.json$/.test(path) || (content === null) !== (microToolSource === null))
      throw new RsiDomainError("invalid_request")
    edits.push({ path: path.slice(0, -5) + ".ts", content: microToolSource })
  }
  if (extraEdits?.length) {
    for (const extra of extraEdits) {
      edits.push({ path: extra.path, content: extra.content })
    }
  }
  return edits
}
export interface Proposal {
  exactPolicy?: boolean
  kind: "propose"
  origin: "slow_evolve" | "fast_compile" | "ablation_prune" | "manual"
  edits: readonly GenomeEdit[]
  searchParent: string
  evidenceRefs: readonly string[]
  maxTier: RsiTier
  targetModules: readonly RsiAssetKind[]
  title: string
  hypothesis: string
}
type PublicationIntent =
  | Proposal
  | { kind: "promote_skill"; source: DeploymentRef; skillName: string; bundleOID: string }
  | { kind: "approve"; stagedOperationID: string; candidateCommit: string }
  | { kind: "rollback"; targetActivationID: string; reason: string }
  | { kind: "revert"; revertedActivationID: string; reason: string }
  | { kind: "circuit_break"; failedActivationID: string; healthOccurrenceIDs: readonly string[] }
export interface PublicationRequest {
  intent: PublicationIntent
  scope: ScopeRef
  expected: DeploymentRef
  idempotencyKey: string
  correlationID: string
}
export interface GenerationBasis {
  scope: ScopeRef
  operationID: string
  correlationID: string
  searchParent: string
  deploymentBase: DeploymentRef
  gitParent: string | null
  globalBase: DeploymentRef
  projectBase: DeploymentRef | null
  factoryRevision: string
  modelFamily: string
  modelID: string
  apiModelID: string
  modelProviderID: string
  priceRevision: string
  configRevision: string
  operatorPolicyRevision: number
  limits?: ReturnType<typeof evolutionPolicy>
  deploymentChangedAssets?: readonly RsiChangedAssetRecord[]
  candidateTreeOID: string
  searchChangedAssets: readonly RsiChangedAssetRecord[]
  effectiveChangedAssets: readonly RsiChangedAssetRecord[]
  effectiveTier: RsiTier
  effectiveModules: readonly RsiAssetKind[]
  logicalAssetCount: number
  netBytesDelta: number
}
type Tree = ReadonlyMap<string, string>
export function revision(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}
export function assertValidGenomeEditPath(path: string, seen?: ReadonlySet<string>) {
  if (
    path === "genome.json" ||
    seen?.has(path) ||
    /[\0\r\n]/.test(path) ||
    path.includes("\\") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new RsiDomainError("invalid_genome")
  }
  try {
    classifyGenomeAssetPath(path)
  } catch {
    throw new RsiDomainError("invalid_genome")
  }
}

export function prepareCandidate(input: {
  proposal: Proposal
  scope: ScopeRef
  deployment: DeploymentRef
  active: Tree
  search: Tree
  global: Tree
  modelFamily: string
  limits?: ReturnType<typeof evolutionPolicy>
}) {
  const { proposal, scope, deployment, active, search, global } = input
  const tree = new Map(search)
  const seen = new Set<string>()
  for (const { path, content } of proposal.edits) {
    assertValidGenomeEditPath(path, seen)
    seen.add(path)
    if (content === null) tree.delete(path)
    else if (path === "meta/policy.json") {
      try {
        const patch = JSON.parse(content)
        const previous =
          proposal.origin === "manual" && !proposal.exactPolicy
            ? JSON.parse(tree.get(path) ?? '{"schema_version":1}')
            : {}
        if (patch.schema_version !== 1 || !patch || Array.isArray(patch))
          throw new RsiDomainError("invalid_meta_policy")
        for (const [field, value] of Object.entries(patch)) {
          if (!Object.hasOwn(GenomeMetaPolicySchema.shape, field)) throw new RsiDomainError("policy_self_expansion")
          if (value === null) delete previous[field]
          else previous[field] = value
        }
        tree.set(path, JSON.stringify(previous, null, 2) + "\n")
      } catch (error) {
        if (error instanceof RsiDomainError) throw error
        throw new RsiDomainError("invalid_meta_policy")
      }
    } else tree.set(path, content)
  }
  function effective(layer: Tree) {
    const root = scope.scope === "project" ? global : layer
    const project = scope.scope === "project" ? layer : new Map<string, string>()
    return EffectiveGenome.compile(root, project, {
      globalCommit: deployment.commitSha,
      projectCommit: deployment.commitSha,
      projectID: scope.projectID,
      modelFamily: input.modelFamily,
      factoryRevision: FactoryGenomeAssets.revision(),
    })
  }
  try {
    const physical = computeChangedAssets(active, tree)
    const before = effective(active),
      after = effective(tree)
    const limits = input.limits ?? evolutionPolicy({ revision: 1, autoEvolveEnabled: false }, Infinity, before.policy)
    assertToolPromptWrites(
      physical.changed.filter((item) => item.action !== "deleted").map((item) => item.key),
      limits.allowBuiltinToolEvolution,
    )
    if (physical.changed.some((item) => item.key === "meta/policy.json"))
      assertPolicyNarrowing(before.policy, after.policy, limits)
    const behavior = computeChangedAssets(before.files, after.files)
    const review = InvariantVerifier.checkInstructions(before.files, after.files)
    // Compilation folds the selected family into prompts/ and omits inactive slices.
    if ([...tree.keys()].some((key) => key.startsWith("overrides/models/"))) {
      for (const pair of InvariantVerifier.checkInstructions(active, tree))
        if (!review.includes(pair)) review.push(pair)
    }
    const effectiveTier = Math.max(
      physical.maxRequiredTier,
      behavior.maxRequiredTier,
      InvariantVerifier.impact(behavior.changed, before.dependencies, after.dependencies),
    ) as RsiTier
    const effectiveModules = [...new Set([...physical.changed, ...behavior.changed].map((item) => item.kind))]
    if (
      effectiveModules.some((kind) => !proposal.targetModules.includes(kind) || !limits.allowedModules.includes(kind))
    )
      throw new RsiDomainError("module_scope_exceeded")
    if (effectiveTier > proposal.maxTier) throw new RsiDomainError("tier_exceeded")
    const gitParent = deployment.commitSha === "factory" ? null : deployment.commitSha
    const manifest: GenomeManifest = {
      schema_version: 1,
      scope: scope.scope,
      origin: proposal.origin,
      tier: effectiveTier,
      title: proposal.title,
      hypothesis: proposal.hypothesis,
      changed_assets: physical.changed,
      parent_commits: gitParent ? [gitParent] : [],
      created_at: Date.now(),
      version_notes: buildDefaultVersionNotes({ ...proposal, changedAssets: physical.changed }),
      version_notes_source: "generated",
    }
    tree.set("genome.json", JSON.stringify(manifest, null, 2) + "\n")
    const { policy } = verifyGenomeSmokeBoot({
      scopeKey: deployment.scopeKey,
      scope: scope.scope,
      beforeTree: active,
      candidateTree: tree,
      manifest,
      policy: before.policy,
    })
    const count = (items: RsiChangedAssetRecord[]) => new Set(items.map(logicalAssetKey)).size
    const logicalAssetCount = Math.max(count(physical.changed), count(behavior.changed))
    const netBytesDelta = Math.max(physical.netBytesDelta, behavior.netBytesDelta)
    if (logicalAssetCount > policy.max_changed_assets_per_cycle || netBytesDelta > policy.max_net_byte_growth)
      throw new RsiDomainError("invalid_genome")
    const tools = new Set([...before.microTools.keys(), ...after.microTools.keys()])
    const microTools = [...tools]
      .filter((id) =>
        behavior.changed.some((a) => a.key === "micro-tools/" + id + ".ts" || a.key === "micro-tools/" + id + ".json"),
      )
      .map((id) => ({ id, before: before.microTools.get(id) ?? null, after: after.microTools.get(id) ?? null }))
    const squadIDs = new Set([...before.expertSquads.keys(), ...after.expertSquads.keys()])
    const summarizeSquad = (squad: EffectiveGenome.Compiled["expertSquads"] extends Map<string, infer V> ? V | undefined : never) =>
      squad
        ? {
            id: squad.id,
            namespace: squad.namespace,
            version: squad.manifest.version,
            tier: squad.tier,
            productPillars: squad.manifest.product_pillars,
            agents: Object.keys(squad.manifest.capability_projection.agents).sort(),
            workflows: Object.keys(squad.manifest.capability_projection.virtual_workflows ?? {}).sort(),
            skillCount: squad.skillRefs.length,
            toolCount: squad.toolRefs.length,
            mcpCount: squad.mcpServerRefs.length,
            configurationFields: squad.manifest.configuration?.fields.map((f) => f.key) ?? [],
            artifactPublishers: Object.keys(squad.manifest.artifact_publishers ?? {}).sort(),
          }
        : null
    const expertSquads = [...squadIDs]
      .filter((id) => behavior.changed.some((a) => a.key.startsWith(`expert-squads/${id}/`)))
      .map((id) => ({
        id,
        before: summarizeSquad(before.expertSquads.get(id)),
        after: summarizeSquad(after.expertSquads.get(id)),
      }))
    return {
      tree,
      manifest,
      inspection: {
        storedDiff: diffGenomeTrees(active, tree),
        effectiveDiff: diffGenomeTrees(before.files, after.files),
        layers: behavior.changed.map(({ key }) => ({
          key,
          before: before.sources.get(key) ?? null,
          after: after.sources.get(key) ?? null,
        })),
        microTools,
        expertSquads,
      },
      changes: {
        review,
        logicalAssetCount,
        netBytesDelta,
        effectiveTier,
        effectiveModules,
        gitParent,
        searchParent: proposal.searchParent,
        searchChangedAssets: computeChangedAssets(search, tree).changed,
        effectiveChangedAssets: behavior.changed,
        deploymentChangedAssets: physical.changed,
        evidenceRefs: proposal.evidenceRefs,
      },
    }
  } catch (error) {
    if (error instanceof RsiDomainError) throw error
    throw new RsiDomainError(
      error instanceof GenomeSmokeBootError && error.data.code === "tier_exceeded" ? "tier_exceeded" : "invalid_genome",
    )
  }
}
