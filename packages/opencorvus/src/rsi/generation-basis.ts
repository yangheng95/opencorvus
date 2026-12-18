import { GenomeOverlayResolver } from "./overlay-resolver"
import { createHash } from "node:crypto"
import { FactoryGenomeAssets, DEFAULT_META_POLICY } from "./factory-assets"
import {
  computeChangedAssets,
  verifyGenomeSmokeBoot,
  buildDefaultVersionNotes,
  GenomeSmokeBootError,
} from "./genome-repo"
import {
  GenomeMetaPolicySchema,
  RsiDomainError,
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
export interface Proposal {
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
export type PublicationIntent =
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
  configRevision: string
  operatorPolicyRevision: number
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
export function prepareCandidate(input: {
  proposal: Proposal
  scope: ScopeRef
  deployment: DeploymentRef
  active: Tree
  search: Tree
  global: Tree
  modelFamily: string
}) {
  const { proposal, scope, deployment, active, search, global } = input
  const tree = new Map(search)
  const seen = new Set<string>()
  for (const { path, content } of proposal.edits) {
    if (
      path === "genome.json" ||
      seen.has(path) ||
      path.includes("\\") ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new RsiDomainError("invalid_genome")
    seen.add(path)
    if (content === null) tree.delete(path)
    else tree.set(path, content)
  }
  function effective(layer: Tree) {
    const root = scope.scope === "project" ? global : layer
    const project = scope.scope === "project" ? layer : new Map<string, string>()
    const keys = new Set([...FactoryGenomeAssets.keys(), ...root.keys(), ...project.keys()])
    const base = new Map<string, string>()
    const prefix = "overrides/models/" + input.modelFamily + "/"
    for (const key of keys) {
      if (key.startsWith("overrides/") && !key.startsWith(prefix)) continue
      const target = key.startsWith(prefix) ? key.slice(prefix.length) : key
      base.set(target, GenomeOverlayResolver.resolveInTrees(target, root, project, input.modelFamily).content)
    }
    return base
  }
  try {
    const physical = computeChangedAssets(active, tree)
    const behavior = computeChangedAssets(effective(active), effective(tree))
    const effectiveTier = Math.max(physical.maxRequiredTier, behavior.maxRequiredTier) as RsiTier
    const effectiveModules = [...new Set([...physical.changed, ...behavior.changed].map((item) => item.kind))]
    if (effectiveModules.some((kind) => !proposal.targetModules.includes(kind)))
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
    }
    tree.set("genome.json", JSON.stringify(manifest, null, 2) + "\n")
    const inherited = global.get("meta/policy.json")
    const { policy } = verifyGenomeSmokeBoot({
      scopeKey: deployment.scopeKey,
      scope: scope.scope,
      beforeTree: active,
      candidateTree: tree,
      manifest,
      inheritedPolicy: inherited ? GenomeMetaPolicySchema.parse(JSON.parse(inherited)) : DEFAULT_META_POLICY,
    })
    const count = (items: RsiChangedAssetRecord[]) =>
      new Set(items.map((item) => (item.kind === "micro_tool" ? item.key.replace(/\.(json|ts)$/, "") : item.key))).size
    const logicalAssetCount = Math.max(count(physical.changed), count(behavior.changed))
    const netBytesDelta = Math.max(physical.netBytesDelta, behavior.netBytesDelta)
    if (logicalAssetCount > policy.max_changed_assets_per_cycle || netBytesDelta > policy.max_net_byte_growth)
      throw new RsiDomainError("invalid_genome")
    return {
      tree,
      manifest,
      changes: {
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
