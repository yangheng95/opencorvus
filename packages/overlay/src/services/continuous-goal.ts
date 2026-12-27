import type { ContinuousGoalCreateData, ContinuousGoalGetResponse, ContinuousGoalUpdateData } from "@opencorvus-ai/sdk"
import { ApiError, apiJson, apiRequest, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { isRecord } from "./tree/event-identity"
import { directoryScopedPath } from "./task-path"
import { projectDirectoryKey } from "../utils/project-directory"

export type ContinuousGoal = NonNullable<ContinuousGoalGetResponse>
export type ContinuousGoalOwnerBoundary = "mission_closed" | "owner_cancelled" | "owner_archived" | "owner_unavailable"
export interface ContinuousGoalState {
  goal: ContinuousGoal | null
  ownerBoundary?: ContinuousGoalOwnerBoundary
}
type GoalVersion = Pick<ContinuousGoal, "id" | "revision">
export function goalEditorConflict(reviewed: GoalVersion, latest?: GoalVersion | null) {
  if (reviewed.id !== latest?.id) return { kind: "replaced" as const, reviewed, latest }
  if (reviewed.revision !== latest.revision) return { kind: "revised" as const, reviewed, latest }
}

export type ContinuousGoalTarget = ContinuousGoal["owner"] & { directory: string }
export type ContinuousGoalCreateInput = ContinuousGoalCreateData["body"]
export type ContinuousGoalUpdateInput = ContinuousGoalUpdateData["body"]

export type ContinuousGoalRefreshReason = "connected" | "intent" | "settled"
type GoalRefreshListener = {
  key: string
  authority: ApiAuthority
  refresh: (reason: ContinuousGoalRefreshReason) => void
}
const refreshListeners = new Set<GoalRefreshListener>()

function refreshKey(target: ContinuousGoalTarget, authority: ApiAuthority): string {
  return JSON.stringify([authority.revision, target.kind, target.id, projectDirectoryKey(target.directory)])
}

/** Execution notifications invalidate the existing HTTP projection; they carry no Goal state. */
export function listenContinuousGoalRefresh(
  target: ContinuousGoalTarget,
  authority: ApiAuthority,
  refresh: GoalRefreshListener["refresh"],
): () => void {
  const listener = { key: refreshKey(target, authority), authority, refresh }
  refreshListeners.add(listener)
  return () => {
    refreshListeners.delete(listener)
  }
}

export function observeContinuousGoalRefresh(
  target: ContinuousGoalTarget,
  authority: ApiAuthority,
  event: { type?: string; properties?: unknown; payload?: unknown },
): void {
  if (!isApiAuthorityCurrent(authority)) return
  const properties = event.properties ?? event.payload
  const info = isRecord(properties) ? properties.info : undefined
  const status = isRecord(properties) ? properties.status : undefined
  let reason: ContinuousGoalRefreshReason | undefined
  if (event.type === "session.connected" || event.type === "task.connected") reason = "connected"
  else if (
    event.type === "continuous_goal.created" ||
    event.type === "continuous_goal.updated" ||
    event.type === "continuous_goal.continuation_requested"
  )
    reason = "intent"
  else if (
    (event.type === "message.updated" &&
      isRecord(info) && info.role === "assistant" && isRecord(info.time) &&
      typeof info.time.completed === "number") ||
    (event.type === "agent.execution.lifecycle" && isRecord(status) && status.type === "terminal") ||
    event.type === "task.settled" ||
    event.type === "task.stop.settled"
  )
    reason = "settled"
  if (!reason) return
  const key = refreshKey(target, authority)
  for (const listener of refreshListeners) {
    if (listener.key === key && isApiAuthorityCurrent(listener.authority)) listener.refresh(reason)
  }
}

function goalPath(target: ContinuousGoalTarget): string {
  return directoryScopedPath(`continuous-goal/${target.kind}/${encodeURIComponent(target.id)}`, target.directory)
}

function decodeGoal(value: unknown, target: ContinuousGoalTarget, goalID?: string): ContinuousGoal {
  const text = (field: unknown): field is string => typeof field === "string" && !!field.trim()
  const count = (field: unknown): field is number =>
    typeof field === "number" && Number.isSafeInteger(field) && field >= 0
  const budget = (field: unknown): field is number | undefined => field === undefined || (count(field) && field > 0)
  if (!isRecord(value) || !isRecord(value.owner)) throw new TypeError("Invalid continuous goal")
  const { owner, id, directory, projectID, sessionID, revision, status, objective, reason,
    tokensUsed, turnsAccepted, tokenBudget, turnBudget, createdAt, updatedAt } = value
  if (!text(owner.id) || owner.kind !== target.kind || owner.id !== target.id ||
      !text(directory) || projectDirectoryKey(directory) !== projectDirectoryKey(target.directory) ||
      !text(sessionID) || (target.kind !== "task" && sessionID !== target.id) || !text(projectID) ||
      !text(id) || (goalID !== undefined && id !== goalID) || !text(revision) || !text(objective) ||
      (reason !== undefined && typeof reason !== "string") ||
      (status !== "active" && status !== "paused" && status !== "blocked" &&
        status !== "complete" && status !== "budget_limited") ||
      !count(tokensUsed) || !count(turnsAccepted) || !budget(tokenBudget) || !budget(turnBudget) ||
      !count(createdAt) || !count(updatedAt))
    throw new TypeError("Invalid continuous goal response or owner")
  return { owner: { kind: target.kind, id: owner.id }, id, directory, projectID, sessionID, revision, status,
    objective, ...(typeof reason === "string" && { reason }), tokensUsed, turnsAccepted,
    ...(tokenBudget !== undefined && { tokenBudget }), ...(turnBudget !== undefined && { turnBudget }),
    createdAt, updatedAt }
}

function parseOwnerBoundary(headers: Readonly<Record<string, string>>): ContinuousGoalOwnerBoundary | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "x-opencorvus-goal-owner-boundary") continue
    const normalized = value.trim()
    if (
      normalized === "mission_closed" ||
      normalized === "owner_cancelled" ||
      normalized === "owner_archived" ||
      normalized === "owner_unavailable"
    ) {
      return normalized
    }
  }
  return undefined
}

export async function loadContinuousGoalState(
  target: ContinuousGoalTarget,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<ContinuousGoalState> {
  const path = goalPath(target)
  const response = await apiRequest(path, { authority, signal, responseKind: "json" })
  if (!response.ok) {
    throw new ApiError(response.status, path, response.body, response.headers, "GET")
  }
  const ownerBoundary = parseOwnerBoundary(response.headers)
  const goal = response.body === null ? null : decodeGoal(response.body, target)
  return { goal, ...(ownerBoundary ? { ownerBoundary } : {}) }
}

export async function loadContinuousGoal(
  target: ContinuousGoalTarget,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<ContinuousGoal | null> {
  return (await loadContinuousGoalState(target, authority, signal)).goal
}

export async function createContinuousGoal(
  target: ContinuousGoalTarget,
  input: ContinuousGoalCreateInput,
  authority: ApiAuthority,
): Promise<ContinuousGoal> {
  const value = await apiJson(goalPath(target), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  return decodeGoal(value, target)
}

export async function updateContinuousGoal(
  target: ContinuousGoalTarget,
  input: ContinuousGoalUpdateInput,
  authority: ApiAuthority,
): Promise<ContinuousGoal> {
  const value = await apiJson(goalPath(target), {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  return decodeGoal(value, target, input.goalID)
}
