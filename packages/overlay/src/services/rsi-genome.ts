import type {
  RsiConversationListResponse,
  RsiConversationSnapshot,
  GlobalRsiEventsResponse,
  GlobalRsiOperationResponse,
  GlobalRsiRevertData,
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
import { ApiError, apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"

export type {
  RsiConversationListResponse,
  RsiConversationSummary,
  RsiConversationSnapshot,
  RsiConversationMessage,
  RsiConversationStreamEvent,
} from "@opencorvus-ai/sdk"

export type RsiOverviewResponse = GlobalRsiOverviewResponse
export type RsiPointerSummary = GlobalRsiOverviewResponse["global"]
export type RsiFrictionCluster = GlobalRsiOverviewResponse["frictionClusters"][number]
export type RsiSkillItem = GlobalRsiOverviewResponse["skills"][number]
export type RsiExpertSquadItem = GlobalRsiOverviewResponse["expertSquads"][number]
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
export type RsiEventPage = GlobalRsiEventsResponse
export type RsiEvent = RsiEventPage["events"][number]
export interface RsiViewIdentity {
  gatewayInstanceID: string
  authorityRevision: number
  scopeKey: string
  projectID: string | null
  activationID: string
  revision: number
  requestSequence: number
}
export function fetchRsiEvents(authority: ApiAuthority, after?: number, recover = false) {
  const query = new URLSearchParams({ limit: after === undefined ? "1" : "100" })
  if (after !== undefined) query.set("after", String(after))
  if (recover) query.set("recover", "true")
  return apiJson<RsiEventPage>("global/rsi/events?" + query, { authority })
}
export function fetchRsiOperation(id: string, authority: ApiAuthority, signal?: AbortSignal) {
  return apiJson<GlobalRsiOperationResponse>("global/rsi/operations/" + encodeURIComponent(id), { authority, signal })
}

interface RsiQuery {
  scope?: RsiScope
  directory?: string
  projectID?: string | null
  authority?: ApiAuthority
  signal?: AbortSignal
}

export const RSI_CONVERSATION_HISTORY_LIMIT = 50

function scopeQuery(input: RsiQuery) {
  const params = new URLSearchParams()
  if (input.scope) params.set("scope", input.scope)
  if (input.scope === "global") return params
  if (input.projectID) params.set("projectID", input.projectID)
  else if (input.directory?.trim()) params.set("directory", input.directory.trim())
  return params
}

export async function fetchRsiConversations(
  input: RsiQuery & { limit?: number },
): Promise<RsiConversationListResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = scopeQuery(input)
  if (input.limit !== undefined) params.set("limit", String(input.limit))
  return apiJson<RsiConversationListResponse>(`global/rsi/conversations?${params}`, { authority, signal: input.signal })
}

export async function fetchRsiConversation(
  correlationID: string,
  input: Pick<RsiQuery, "authority" | "signal"> = {},
): Promise<RsiConversationSnapshot> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<RsiConversationSnapshot>(`global/rsi/conversations/${encodeURIComponent(correlationID)}`, {
    authority,
    signal: input.signal,
  })
}

export async function fetchRsiOverview(input: RsiQuery & { scope: RsiScope }): Promise<RsiOverviewResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = scopeQuery(input)
  return apiJson<RsiOverviewResponse>(`global/rsi/overview?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function fetchRsiLogs(input: {
  scope?: RsiScope
  projectID?: string | null
  beforeSeq?: number
  operationID?: string
  correlationID?: string
  action?: RsiAuditAction
  limit?: number
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiAuditLogsResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams()
  if (input.scope) params.set("scope", input.scope)
  if (input.projectID) params.set("projectID", input.projectID)
  if (input.beforeSeq) params.set("beforeSeq", String(input.beforeSeq))
  if (input.operationID) params.set("operationID", input.operationID)
  if (input.correlationID) params.set("correlationID", input.correlationID)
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
  projectID: string | null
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
  if (input.scope === "project" && !input.projectID) throw new Error("project_identity_required")
  if (input.projectID) params.set("projectID", input.projectID)
  return apiJson<RsiGenerationDiffResponse>(`global/rsi/generation/diff?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

export async function fetchRsiAssetContent(input: {
  scope: RsiScope
  path: string
  projectID: string | null
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<RsiAssetContentResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams({ scope: input.scope, path: input.path })
  if (input.projectID) params.set("projectID", input.projectID)
  return apiJson<RsiAssetContentResponse>(`global/rsi/asset?${params.toString()}`, {
    authority,
    signal: input.signal,
  })
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry !== undefined) out[key] = canonicalizeValue(entry)
    }
    return out
  }
  return value
}

export function canonicalMutationSignature(
  authorityRevision: number,
  method: string,
  route: string,
  body: unknown,
): string {
  return JSON.stringify([authorityRevision, method, route, canonicalizeValue(body)])
}

export function shouldPreserveIdempotencyKeyOnError(error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false
  return true
}

export function createRetryIdempotencyPool(options?: { maxEntries?: number; ttlMs?: number; makeKey?: () => string }) {
  const maxEntries = options?.maxEntries ?? 64
  const ttlMs = options?.ttlMs ?? 15 * 60_000
  const makeKey = options?.makeKey ?? (() => crypto.randomUUID())
  const entries = new Map<string, { key: string; createdAt: number }>()

  return {
    acquire(signature: string, now = Date.now()): string {
      const existing = entries.get(signature)
      if (existing) {
        entries.delete(signature)
        if (now - existing.createdAt <= ttlMs) {
          entries.set(signature, existing)
          return existing.key
        }
      }
      const key = makeKey()
      entries.set(signature, { key, createdAt: now })
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value
        if (!oldest) break
        entries.delete(oldest)
      }
      return key
    },
    release(signature: string) {
      entries.delete(signature)
    },
    size() {
      return entries.size
    },
  }
}

const retryIdempotencyPool = createRetryIdempotencyPool()

type Mutation<T> = Omit<T, "idempotencyKey"> & { idempotencyKey?: string; authority?: ApiAuthority }
async function mutate<T>(route: string, input: Mutation<T>, method = "POST") {
  const { authority = captureApiAuthority(), idempotencyKey, ...body } = input
  assertApiAuthorityCurrent(authority)
  const signature = idempotencyKey ? undefined : canonicalMutationSignature(authority.revision, method, route, body)
  const key = idempotencyKey ?? retryIdempotencyPool.acquire(signature!)
  try {
    const response = await apiJson<RsiEvolveResponse>("global/rsi/" + route, {
      authority,
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, idempotencyKey: key }),
    })
    if (signature) retryIdempotencyPool.release(signature)
    return response
  } catch (error) {
    if (signature && !shouldPreserveIdempotencyKeyOnError(error)) {
      retryIdempotencyPool.release(signature)
    }
    throw error
  }
}
export const triggerRsiEvolution = (input: Mutation<GlobalRsiEvolveData["body"]>) =>
  mutate<GlobalRsiEvolveData["body"]>("evolve", input)
export const promoteRsiCommit = (input: Mutation<GlobalRsiPromoteData["body"]>) =>
  mutate<GlobalRsiPromoteData["body"]>("promote", input)
export const revertRsiGeneration = (input: Mutation<GlobalRsiRevertData["body"]>) =>
  mutate<GlobalRsiRevertData["body"]>("revert", input)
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
