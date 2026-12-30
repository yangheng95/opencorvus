import { alias } from "drizzle-orm/sqlite-core"
import { sliceUtf16 } from "@/util/utf8"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { ProtocolStore } from "@/protocol/store"
import { SessionStatus } from "@/session/status"
import { MessageTable } from "@/session/session.sql"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionInbox } from "@/session/inbox"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import {
  completedAssistantForInput,
  operatorInputStop,
  settledRecoveryReplyExistsInTransaction,
  settledRecoveryReplyPredicateSql,
} from "@/session/completed-reply"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { projectTaskRootIngress } from "@/engine/task-root-fact-store"
import { isTaskStopping } from "@/engine/task-stop-fence"
import { pendingInteractionCounts } from "@/engine/store"
import {
  inspectTaskRootIngressContinuation,
  readTaskRootIngressEvidence,
  taskRootIngressContinuationFrontier,
} from "@/engine/task-root-ingress-delivery"
import {
  assertTaskDispatchesSettledInTransaction,
  TaskDispatchSettlementPendingError,
} from "@/engine/dispatch-settlement"
import { listCurrentTaskWaits } from "@/engine/task-wait"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import {
  completedControllerFrontier,
  goalReplyBoundary,
  goalScopeCandidates,
  goalContinuationIdentity,
  readGoalExecutionState,
  resolveGoalTurnRecoveryMessageID,
  goalScope,
  type GoalScope,
  requestGoalContinuation,
  type GoalOwner,
  type GoalContinuation,
} from "./store"
import { goalError, type ContinuousGoalView } from "./schema"

/**
 * Bounded supervision cadence while an in-memory background process or busy
 * persistent shell is actively running inside a Chat or Mission goal scope.
 * Natural process exit wakes the Session immediately via BackgroundWakeup ->
 * SessionInbox; this bound prevents 1-second tight polling storms while keeping
 * long-lived background services and hung processes periodically supervised.
 */
export const BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS = 180_000
export const TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS = 30_000
const TRANSIENT_API_ERROR_GOAL_RECOVERY_MAX_MS = 300_000
export const MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES = 8

// Read the same strict boolean on the latest reply and the limited streak.
// Keep ordinary settlements in the result so they end a streak.
const retryable = sql`(
  json_extract(${MessageTable.data}, '$.finish') IS 'error'
  AND json_extract(${MessageTable.data}, '$.error.name') IS 'APIError'
  AND json_type(${MessageTable.data}, '$.error.data.isRetryable') IS 'true'
)`.mapWith(Boolean)

export function transientApiErrorGoalBackoffMs(consecutiveFailures: number): number {
  const exponent = Math.max(0, consecutiveFailures - 1)
  return Math.min(
    TRANSIENT_API_ERROR_GOAL_RECOVERY_MAX_MS,
    TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS * Math.pow(2, exponent),
  )
}

// A streaming reply has both an opening and a terminal assistant_turn.
function settlementSequence(sessionID: string) {
  return sql<number | null>`(
    SELECT max(seq) FROM session_event
    WHERE session_id = ${sessionID} AND ref_id = ${MessageTable.id} AND kind = 'assistant_turn'
  )`
}

function consecutiveRetryableAssistantFailures(sessionID: string, boundary: number): number {
  // Limit settled replies, not the intermediate tool steps of each attempt.
  const input = alias(MessageTable, "goal_retry_input")
  const rows = Database.use((db) =>
    db
      .select({ id: MessageTable.id, settledSeq: settlementSequence(sessionID), retryable })
      .from(MessageTable)
      .innerJoin(input, eq(input.id, sql`json_extract(${MessageTable.data}, '$.parentID')`))
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          eq(input.session_id, sessionID),
          sql`json_extract(${input.data}, '$.role')='user'`,
          sql`json_type(${input.data}, '$.copySources') IS NULL`,
          settledRecoveryReplyPredicateSql({
            data: sql`${MessageTable.data}`,
            messageID: sql`${MessageTable.id}`,
            userMessageID: sql`${input.id}`,
          }),
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES + 1)
      .all(),
  )
  let count = 0
  for (const row of rows) {
    if (row.settledSeq === null) throw new Error(`Missing assistant settlement for ${row.id} in Session ${sessionID}`)
    if (row.settledSeq <= boundary || !row.retryable) break
    count += 1
  }
  return count
}

/** Ready frontiers are facts, never process-local spinner state. */
export function goalContinuationFrontier(
  owner: GoalOwner,
  goal?: ContinuousGoalView,
  options?: { now?: number },
): string | undefined {
  return inspectGoalFrontier(goalScope(owner), goal, options).frontier
}

export function inspectGoalFrontier(scope: GoalScope, goal?: ContinuousGoalView, options?: { now?: number }) {
  const background = new Set(
    scope.owner.kind === "task"
      ? []
      : [...BackgroundProcessRegistry.runningSessionIDs(), ...PersistentShellRegistry.busySessionIDs()],
  )
  const candidates = goalScopeCandidates(scope, background)
  // A queued input in one session must not hide an executing sibling during recovery.
  if (candidates.some(({ id, execution }) => execution && SessionPromptOwner.activeExecution(id)))
    return { running: true }
  // A claimed input still belongs to the user while its message is being prepared.
  if (scope.owner.kind === "task" && taskGoalParked(scope.owner.id)) return { parked: true }
  const inboxes = candidates.filter((row) => row.inbox).map((row) => row.id)
  if (SessionInbox.hasPending(inboxes, { includeClaim: true })) return { queued: true }
  const supervised = candidates.some(({ id }) => background.has(id))
  const reply = latestGoalReply(scope)
  const fault = nonRetryableProviderErrorForGoal(scope, reply, goal)
  if (fault) return { blockedReason: fault }
  if (scope.owner.kind === "task") {
    const taskIngress = inspectTaskRootIngressContinuation(scope.owner.id, options?.now)
    if (taskIngress.status === "blocked") {
      return goal?.status === "active" ? { blockedReason: taskIngress.reason } : { frontier: undefined }
    }
    return { frontier: taskIngress.status === "ready" ? taskIngress.frontier : undefined }
  }
  return { frontier: idleGoalFrontier(scope, reply, goal, supervised, options?.now) }
}

function latestGoalReply(scope: GoalScope) {
  const { owner } = scope
  if (owner.kind === "task") return
  const user = scope.latestInput()
  if (!user) return
  const assistant = Database.use((db) =>
    db
      .select({
        id: MessageTable.id,
        // Keep the assistant validation fields without decoding the answer on every scheduler tick.
        data: sql`json_remove(${MessageTable.data}, '$.structured')`.mapWith(MessageTable.data),
        settledSeq: settlementSequence(owner.sessionID),
        retryable,
      })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, owner.sessionID),
          MessageStore.afterPosition(user),
          completedAssistantForInput({ data: sql`${MessageTable.data}`, userMessageID: sql`${user.id}` }),
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get(),
  )
  const info = assistant && Message.Assistant.parse({ ...assistant.data, id: assistant.id, sessionID: owner.sessionID })
  return { user, assistant, info }
}

type GoalReply = ReturnType<typeof latestGoalReply>

function nonRetryableProviderErrorForGoal(scope: GoalScope, reply: GoalReply, goal?: ContinuousGoalView): string | undefined {
  const { owner } = scope
  if (owner.kind === "task" || !goal || goal.status !== "active") return undefined
  const { assistant, info } = reply ?? {}
  if (!assistant || !info || assistant.retryable) return undefined
  const boundary = goalReplyBoundary(owner.sessionID, goal.revision)
  if (assistant.settledSeq === null || assistant.settledSeq <= boundary) return undefined
  if (info.finish === "content-filter") {
    return "provider_content_filtered"
  }
  if (info.finish !== "error" || info.error?.name !== "APIError") return undefined
  const detail =
    typeof info.error.data.message === "string" && info.error.data.message.trim()
      ? sliceUtf16(info.error.data.message.trim(), 0, 500)
      : "Provider rejected the request with a non-retryable API error."
  return `provider_request_rejected: ${detail}`
}

function taskGoalParked(taskID: string) {
  if ((pendingInteractionCounts([taskID]).get(taskID) ?? 0) > 0) return true
  if (listCurrentTaskWaits({ taskID, limit: 1 }).length) return true
  try {
    Database.use((db) => assertTaskDispatchesSettledInTransaction(db, taskID))
  } catch (error) {
    if (error instanceof TaskDispatchSettlementPendingError) return true
    throw error
  }
  return isTaskStopping(taskID)
}

/** Re-read the occurrence and its entire scope under the activation writer. */
export function assertGoalRecoveryReady(
  db: Database.TxOrDb,
  owner: GoalOwner,
  goal: ContinuousGoalView,
  request: GoalContinuation,
  recoveryMessageID?: string,
) {
  const current = readGoalExecutionState(owner)
  const scope = goalScope(owner)
  const targetMessageID = recoveryMessageID ?? goalContinuationIdentity(request).messageID
  const disposition = inspectGoalFrontier(scope, current?.goal)
  if (current?.goal.id !== goal.id || current.goal.revision !== goal.revision ||
      current.previous?.id !== request.id || (current.goal.status !== "active" && current.goal.status !== "budget_limited") ||
      resolveGoalTurnRecoveryMessageID(db, owner, request, scope.latestInput()) !== targetMessageID ||
      disposition.running || disposition.queued || disposition.parked ||
      disposition.blockedReason || (owner.kind === "task" ? !taskGoalRecoveryReady(owner, targetMessageID) :
        settledRecoveryReplyExistsInTransaction(db, { sessionID: owner.sessionID, messageID: targetMessageID }))) {
    return goalError("revision_conflict", "The accepted goal occurrence or its execution frontier changed before recovery.")
  }
}

export function taskGoalRecoveryReady(owner: GoalOwner, messageID: string) {
  const ingress = EngineTaskRootIngressTable
  return Database.transaction(db => {
    const row = db.select({ id: ingress.id }).from(ingress).where(and(
      eq(ingress.project_id, owner.projectID), eq(ingress.task_id, owner.id),
      eq(ingress.source, "message"), eq(ingress.source_id, messageID),
    )).get()
    return row !== undefined && projectTaskRootIngress(row.id, Date.now(), readTaskRootIngressEvidence).state === "ready"
  })
}

function idleGoalFrontier(
  scope: GoalScope,
  reply: GoalReply,
  goal: ContinuousGoalView | undefined,
  supervised: boolean,
  now = Date.now(),
) {
  const { owner } = scope
  if (owner.kind === "task") {
    return taskRootIngressContinuationFrontier(owner.id, now)
  }
  if (owner.kind === "mission") {
    if (scope.hasRunningTasks()) return undefined
    if ([...pendingInteractionCounts(scope.tasks().map((task) => task.id)).values()].some((count) => count > 0))
      return undefined
  }
  if (!reply) return "start"
  const { user, assistant, info } = reply
  const retryableFailure = assistant?.retryable
  if (info && (((info.finish === "stop" || info.finish === "length") && !info.error) || retryableFailure)) {
    if (retryableFailure || supervised) {
      const boundary = goal ? goalReplyBoundary(owner.sessionID, goal.revision) : 0
      if (assistant?.settledSeq == null)
        throw new Error(`Missing assistant settlement for ${info.id} in Session ${owner.sessionID}`)
      if (assistant.settledSeq <= boundary) return info.id
      const streak = retryableFailure ? consecutiveRetryableAssistantFailures(owner.sessionID, boundary) : 0
      if (streak > MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES) return undefined
      const delay = Math.max(
        streak ? transientApiErrorGoalBackoffMs(streak) : 0,
        supervised ? BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS : 0,
      )
      if (info.time.completed !== undefined && now - info.time.completed < delay) return undefined
    }
    return info.id
  }
  // Stopping seals that input. Only a later active goal decision may start
  // a new turn, even when stop and resume share a millisecond.
  if (owner.kind === "chat" && goal?.status === "active" && operatorInputStop(owner.sessionID, user.id)) {
    const stop = ProtocolStore.latestSessionOccurrenceEvent(owner.sessionID, "agent.execution.lifecycle", user.id)
    if (stop?.aggregate === "session" && stop.sequence < ProtocolStore.requireEvent(goal.revision).sequence) {
      const status = SessionStatus.Info.parse(stop.payload?.status)
      if (status.type === "terminal" && status.reason === "aborted") return stop.id
    }
  }
  // An explicit active resume after a settled terminal error (including a
  // non-retryable API error or a prior error/interruption before resume)
  // establishes a new boundary and is eligible for one continuation anchored to
  // that resumed revision.
  if (
    goal?.status === "active" &&
    assistant &&
    info &&
    !assistant.retryable &&
    info.finish === "error" &&
    info.error &&
    assistant.settledSeq !== null &&
    assistant.settledSeq <= goalReplyBoundary(owner.sessionID, goal.revision)
  ) {
    return `${info.id}:${goal.revision}`
  }
  // Only the first turn of a replacement can follow an earlier goal's completion.
  if (goal?.turnsAccepted) return
  const wake = { sessionID: owner.sessionID, messageID: user.id }
  const completed = completedControllerFrontier(MessageStore.info(wake))
  if (!completed) return
  // Committed waits and handoffs retain their original scheduler.
  if (info?.finish === "tool-calls" && Database.use((db) => settledRecoveryReplyExistsInTransaction(db, wake))) return
  return completed
}

export function admitGoalContinuation(owner: GoalOwner, goal: ContinuousGoalView, request: GoalContinuation) {
  if (goalContinuationFrontier(owner, goal) !== request.frontier)
    return goalError("revision_conflict", "The execution frontier changed before goal continuation.")
  const accepted = requestGoalContinuation(owner, goal, request.frontier)
  if (accepted.id !== request.id) return goalError("conflict", "Goal continuation identity changed.")
}
