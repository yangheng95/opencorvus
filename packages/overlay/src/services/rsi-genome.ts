import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"

export type RsiScope = "global" | "project"
export type RsiTier = 1 | 2 | 3 | 4
export type RsiAssetKind = "prompt" | "skill" | "micro_tool" | "hook" | "squad" | "meta"
export type RsiSkillLifecycle = "experimental" | "active" | "candidate_global" | "prune_candidate" | "archived"

export interface RsiPointerSummary {
  scopeKey: string
  scope: RsiScope
  projectID: string | null
  repoPath: string
  factoryMode: boolean
  activeCommit: string
  lastKnownGoodCommit: string
  stagedCommit: string | null
  paretoCommits: string[]
  consecutiveBootFailures: number
  autoEvolveEnabled: boolean
  dailyBudgetUsd: number
  spentTodayUsd: number
  cycleCounter: number
  timeUpdated: number
}

export interface RsiAssetInventoryCounts {
  prompts: number
  skills: number
  microTools: number
  hooks: number
  squads: number
  meta: number
  totalBytes: number
}

export interface RsiFrictionCluster {
  fingerprint: string
  kind:
    | "tool_error_storm"
    | "repeat_call_loop"
    | "human_correction"
    | "post_session_git_edit"
    | "verifier_rejection"
    | "cache_hit_drop"
  severity: "low" | "medium" | "high"
  summary: string
  occurrences: number
  projectCount: number
  latestAt: number
}

export interface RsiEvalBankSummary {
  hot: number
  anchorHoldout: number
  oodHoldout: number
  total: number
}

export interface RsiSkillItem {
  scopeKey: string
  scope: RsiScope
  projectID: string | null
  skillName: string
  origin: "crystallized" | "evolved" | "builtin_override" | "manual"
  lifecycle: RsiSkillLifecycle
  triggerSignature: string
  verificationCheck: string | null
  invocations: number
  helpedCount: number
  failedCount: number
  revertedCount: number
  winRate: number | null
  avgTokenOverhead: number
  lastUsedAt: number | null
  timeUpdated: number
  contentPreview: string
}

export interface RsiChangedAsset {
  kind: RsiAssetKind
  key: string
  action: "added" | "modified" | "deleted"
  bytesDelta: number
}

export interface RsiGenerationItem {
  scopeKey: string
  commitSha: string
  scope: RsiScope
  projectID: string | null
  parentCommits: string[]
  tier: RsiTier
  origin: "seed" | "fast_compile" | "slow_evolve" | "ablation_prune" | "manual" | "rollback"
  title: string
  hypothesis: string
  changedAssets: RsiChangedAsset[]
  status: "experimental" | "staged_l2" | "active" | "pareto" | "rejected" | "rolled_back" | "pruned"
  passRate: number | null
  holdoutPassRate: number | null
  tokenDeltaPct: number | null
  genomeBytes: number
  smokeBootOk: boolean
  criticVerdict: "approved" | "rejected" | "skipped"
  criticNotes: string | null
  isActive: boolean
  isLastKnownGood: boolean
  isStaged: boolean
  isPareto: boolean
  timeCreated: number
}

export interface RsiAssetFileEntry {
  path: string
  kind: RsiAssetKind
  tier: RsiTier
  overriddenInScope: boolean
  effectiveSource: "factory" | "global" | "model_slice" | "project"
  bytes: number
}

export interface RsiOverviewResponse {
  global: RsiPointerSummary
  project: RsiPointerSummary | null
  globalInventory: RsiAssetInventoryCounts
  projectInventory: RsiAssetInventoryCounts | null
  frictionClusters: RsiFrictionCluster[]
  evalBank: RsiEvalBankSummary
  skills: RsiSkillItem[]
  recentGenerations: RsiGenerationItem[]
  assets: RsiAssetFileEntry[]
}

export interface RsiGenerationDiffResponse {
  scope: RsiScope
  commitSha: string
  baseCommitSha: string
  diffText: string
  generation: RsiGenerationItem | null
}

export interface RsiAssetContentResponse {
  path: string
  kind: RsiAssetKind
  tier: RsiTier
  effectiveSource: "factory" | "global" | "model_slice" | "project"
  content: string
  factoryContent: string | null
}

export interface RsiEvolveResponse {
  ok: boolean
  mode: "crystallize" | "evolve" | "prune"
  scope: RsiScope
  action: string
  summary: string
  generation: RsiGenerationItem | null
  pointer: RsiPointerSummary
}

export async function fetchRsiOverview(input: {
  scope: RsiScope
  directory?: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiOverviewResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams({ scope: input.scope })
  if (input.directory?.trim()) params.set("directory", input.directory.trim())
  return apiJson<RsiOverviewResponse>(`global/rsi/overview?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function fetchRsiGenerationDiff(input: {
  scope: RsiScope
  commitSha: string
  baseCommitSha?: string
  directory?: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiGenerationDiffResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams({
    scope: input.scope,
    commitSha: input.commitSha,
  })
  if (input.baseCommitSha) params.set("baseCommitSha", input.baseCommitSha)
  if (input.directory?.trim()) params.set("directory", input.directory.trim())
  return apiJson<RsiGenerationDiffResponse>(`global/rsi/generation/diff?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function fetchRsiAssetContent(input: {
  path: string
  directory?: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiAssetContentResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams({ path: input.path })
  if (input.directory?.trim()) params.set("directory", input.directory.trim())
  return apiJson<RsiAssetContentResponse>(`global/rsi/asset?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function triggerRsiEvolution(input: {
  scope: RsiScope
  mode: "crystallize" | "evolve" | "prune"
  directory?: string
  maxTier?: RsiTier
  sessionID?: string
  authority?: ApiAuthority
}): Promise<RsiEvolveResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<RsiEvolveResponse>("global/rsi/evolve", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      mode: input.mode,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.maxTier ? { maxTier: input.maxTier } : {}),
      ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    }),
  })
}

export async function promoteRsiCommit(input: {
  scope: RsiScope
  commitSha: string
  directory?: string
  authority?: ApiAuthority
}): Promise<{ pointer: RsiPointerSummary }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ pointer: RsiPointerSummary }>("global/rsi/promote", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      commitSha: input.commitSha,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
    }),
  })
}

export async function rollbackRsiGenome(input: {
  scope: RsiScope
  target: string
  directory?: string
  authority?: ApiAuthority
}): Promise<{ pointer: RsiPointerSummary }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ pointer: RsiPointerSummary }>("global/rsi/rollback", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      target: input.target,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
    }),
  })
}

export async function updateRsiPolicy(input: {
  scope: RsiScope
  directory?: string
  autoEvolveEnabled?: boolean
  dailyBudgetUsd?: number
  assetEdit?: {
    path: string
    content: string | null
    title: string
    hypothesis?: string
  }
  authority?: ApiAuthority
}): Promise<{ pointer: RsiPointerSummary }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ pointer: RsiPointerSummary }>("global/rsi/policy", {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.autoEvolveEnabled !== undefined ? { autoEvolveEnabled: input.autoEvolveEnabled } : {}),
      ...(input.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: input.dailyBudgetUsd } : {}),
      ...(input.assetEdit !== undefined ? { assetEdit: input.assetEdit } : {}),
    }),
  })
}

export async function applyRsiSkillAction(input: {
  scope: RsiScope
  skillName: string
  action: "activate" | "promote_global" | "archive"
  directory?: string
  authority?: ApiAuthority
}): Promise<{ skill: RsiSkillItem | null }> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<{ skill: RsiSkillItem | null }>("global/rsi/skills/action", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      skillName: input.skillName,
      action: input.action,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
    }),
  })
}
