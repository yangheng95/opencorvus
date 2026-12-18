import type {
  EventRsiAuditRecorded,
  EventRsiGenomeEvolved,
  GlobalRsiAssetResponse,
  GlobalRsiEvolveResponse,
  GlobalRsiGenerationDiffResponse,
  GlobalRsiLogsResponse,
  GlobalRsiOverviewResponse,
  GlobalRsiEvolveData,
  GlobalRsiPromoteData,
  GlobalRsiRollbackData,
  GlobalRsiUpdatePolicyData,
  GlobalRsiEditAssetData,
  GlobalRsiSkillActionData,
  GlobalRsiCancelOperationData,
} from "@opencorvus-ai/sdk"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"

export type RsiOverviewResponse = GlobalRsiOverviewResponse
export type RsiPlanSummary = GlobalRsiOverviewResponse["plans"][number]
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
export type RsiEvolveOutcome = RsiEvolveResponse["state"]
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

type Mutation<T> = Omit<T, "idempotencyKey"> & { authority?: ApiAuthority }
async function mutate<T>(route: string, input: Mutation<T>, method = "POST") {
  const { authority = captureApiAuthority(), ...body } = input
  assertApiAuthorityCurrent(authority)
  return apiJson<RsiEvolveResponse>("global/rsi/" + route, {
    authority,
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, idempotencyKey: crypto.randomUUID() }),
  })
}
export const triggerRsiEvolution = (input: Mutation<GlobalRsiEvolveData["body"]>) =>
  mutate<GlobalRsiEvolveData["body"]>("evolve", input)
export const promoteRsiCommit = (input: Mutation<GlobalRsiPromoteData["body"]>) =>
  mutate<GlobalRsiPromoteData["body"]>("promote", input)
export const rollbackRsiGenome = (input: Mutation<GlobalRsiRollbackData["body"]>) =>
  mutate<GlobalRsiRollbackData["body"]>("rollback", input)
export const updateRsiPolicy = (input: Mutation<GlobalRsiUpdatePolicyData["body"]>) =>
  mutate<GlobalRsiUpdatePolicyData["body"]>("policy", input, "PATCH")
export const editRsiAsset = (input: Mutation<GlobalRsiEditAssetData["body"]>) =>
  mutate<GlobalRsiEditAssetData["body"]>("assets/edit", input)
export const applyRsiSkillAction = (input: Mutation<GlobalRsiSkillActionData["body"]>) =>
  mutate<GlobalRsiSkillActionData["body"]>("skills/action", input)
export const cancelRsiOperation = (id: string, input: Mutation<GlobalRsiCancelOperationData["body"]>) =>
  mutate<GlobalRsiCancelOperationData["body"]>("operations/" + encodeURIComponent(id) + "/cancel", input)
