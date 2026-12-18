import type {
  EventRsiAuditRecorded,
  EventRsiGenomeEvolved,
  GlobalRsiAssetResponse,
  GlobalRsiEvolveResponse,
  GlobalRsiGenerationDiffResponse,
  GlobalRsiLogsResponse,
  GlobalRsiOverviewResponse,
  GlobalRsiPromoteResponse,
  GlobalRsiRollbackResponse,
  GlobalRsiSkillActionResponse,
  GlobalRsiUpdatePolicyResponse,
} from "@opencorvus-ai/sdk"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"

export type RsiOverviewResponse = GlobalRsiOverviewResponse
export type RsiPointerSummary = GlobalRsiOverviewResponse["global"]
export type RsiAssetInventoryCounts = GlobalRsiOverviewResponse["globalInventory"]
export type RsiFrictionCluster = GlobalRsiOverviewResponse["frictionClusters"][number]
export type RsiEvalBankSummary = GlobalRsiOverviewResponse["evalBank"]
export type RsiSkillItem = GlobalRsiOverviewResponse["skills"][number]
export type RsiGenerationItem = GlobalRsiOverviewResponse["recentGenerations"][number]
export type RsiAssetFileEntry = GlobalRsiOverviewResponse["assets"][number]
export type RsiAuditLogItem = GlobalRsiOverviewResponse["recentLogs"][number]
export type RsiAuditLogsResponse = GlobalRsiLogsResponse
export type RsiGenerationDiffResponse = GlobalRsiGenerationDiffResponse
export type RsiAssetContentResponse = GlobalRsiAssetResponse
export type RsiEvolveResponse = GlobalRsiEvolveResponse
export type RsiScope = RsiPointerSummary["scope"]
export type RsiTier = RsiGenerationItem["tier"]
export type RsiAssetKind = RsiAssetFileEntry["kind"]
export type RsiSkillLifecycle = RsiSkillItem["lifecycle"]
export type RsiEvolveOutcome = RsiEvolveResponse["outcome"]
export type RsiAuditAction = RsiAuditLogItem["action"]
export type RsiGenomeEvolvedEvent = EventRsiGenomeEvolved["properties"]
export type RsiAuditRecordedEvent = EventRsiAuditRecorded["properties"]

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

export async function fetchRsiLogs(input: {
  scope?: RsiScope
  directory?: string
  action?: RsiAuditAction
  limit?: number
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiAuditLogsResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams()
  if (input.scope) params.set("scope", input.scope)
  if (input.directory?.trim()) params.set("directory", input.directory.trim())
  if (input.action) params.set("action", input.action)
  if (input.limit) params.set("limit", String(input.limit))
  const qs = params.toString()
  return apiJson<RsiAuditLogsResponse>(`global/rsi/logs${qs ? `?${qs}` : ""}`, {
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
  scope: RsiScope
  path: string
  directory?: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiAssetContentResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams({ scope: input.scope, path: input.path })
  if (input.scope === "project" && input.directory?.trim()) {
    params.set("directory", input.directory.trim())
  }
  return apiJson<RsiAssetContentResponse>(`global/rsi/asset?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function triggerRsiEvolution(input: {
  scope: RsiScope
  mode: "crystallize" | "evolve" | "prune"
  directory?: string
  projectID?: string
  maxTier?: RsiTier
  targetModules?: RsiAssetKind[]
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
      ...(input.projectID?.trim() ? { projectID: input.projectID.trim() } : {}),
      ...(input.maxTier ? { maxTier: input.maxTier } : {}),
      ...(input.targetModules?.length ? { targetModules: input.targetModules } : {}),
      ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    }),
  })
}

export async function promoteRsiCommit(input: {
  scope: RsiScope
  commitSha: string
  expectedActiveCommit?: string
  directory?: string
  projectID?: string
  authority?: ApiAuthority
}): Promise<GlobalRsiPromoteResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<GlobalRsiPromoteResponse>("global/rsi/promote", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      commitSha: input.commitSha,
      ...(input.expectedActiveCommit ? { expectedActiveCommit: input.expectedActiveCommit } : {}),
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.projectID?.trim() ? { projectID: input.projectID.trim() } : {}),
    }),
  })
}

export async function rollbackRsiGenome(input: {
  scope: RsiScope
  target: string
  expectedActiveCommit?: string
  reason?: string
  directory?: string
  projectID?: string
  authority?: ApiAuthority
}): Promise<GlobalRsiRollbackResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<GlobalRsiRollbackResponse>("global/rsi/rollback", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      target: input.target,
      ...(input.expectedActiveCommit ? { expectedActiveCommit: input.expectedActiveCommit } : {}),
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.projectID?.trim() ? { projectID: input.projectID.trim() } : {}),
    }),
  })
}

export async function updateRsiPolicy(input: {
  scope: RsiScope
  directory?: string
  projectID?: string
  autoEvolveEnabled?: boolean
  dailyBudgetUsd?: number
  assetEdit?: {
    path: string
    content: string | null
    title: string
    hypothesis?: string
    baseCommit?: string
  }
  authority?: ApiAuthority
}): Promise<GlobalRsiUpdatePolicyResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<GlobalRsiUpdatePolicyResponse>("global/rsi/policy", {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.projectID?.trim() ? { projectID: input.projectID.trim() } : {}),
      ...(input.autoEvolveEnabled !== undefined ? { autoEvolveEnabled: input.autoEvolveEnabled } : {}),
      ...(input.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: input.dailyBudgetUsd } : {}),
      ...(input.assetEdit ? { assetEdit: input.assetEdit } : {}),
    }),
  })
}

export async function applyRsiSkillAction(input: {
  scope: RsiScope
  skillName: string
  action: "activate" | "promote_global" | "archive"
  directory?: string
  projectID?: string
  authority?: ApiAuthority
}): Promise<GlobalRsiSkillActionResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<GlobalRsiSkillActionResponse>("global/rsi/skills/action", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scope: input.scope,
      skillName: input.skillName,
      action: input.action,
      ...(input.directory?.trim() ? { directory: input.directory.trim() } : {}),
      ...(input.projectID?.trim() ? { projectID: input.projectID.trim() } : {}),
    }),
  })
}
