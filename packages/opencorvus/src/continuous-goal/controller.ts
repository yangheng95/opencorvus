import { alias } from "drizzle-orm/sqlite-core"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { SessionStatus } from "@/session/status"
import { MessageTable } from "@/session/session.sql"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionInbox } from "@/session/inbox"
import { SessionWake } from "@/session/wake"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import {
  completedAssistantForInput,
  operatorInputStop,
  settledRecoveryReplyExistsInTransaction,
  settledRecoveryReplyPredicateSql,
} from "@/session/completed-reply"
import { Scheduler } from "@/scheduler"
import { Log } from "@/util/log"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Provider } from "@/provider/provider"
import {
  runWithIndependentProjectIdentity,
  runWithInitializedIndependentProject,
} from "@/project/independent-project-owner"
import { isTaskStopping } from "@/engine/task-stop-fence"
import { findTask, pendingInteractionCounts } from "@/engine/store"
import {
  hasActiveTaskControlRuntime,
  taskRootIngressContinuationFrontier,
} from "@/engine/task-root-ingress-delivery"
import {
  assertTaskDispatchesSettledInTransaction,
  TaskDispatchSettlementPendingError,
} from "@/engine/dispatch-settlement"
import { listCurrentTaskWaits } from "@/engine/task-wait"
import { admitMissionExecutionWake } from "@/mission/execution-closure"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import {
  assertGoalContinuationInput,
  completedControllerFrontier,
  goalContinuationIdentity,
  goalReplyBoundary,
  readContinuousGoal,
  resolveGoalOwner,
  goalScopeCandidates,
  goalScope,
  type GoalScope,
  readGoalExecutionState,
  type GoalExecutionState,
  planGoalContinuation,
  requestGoalContinuation,
  updateContinuousGoal,
  type GoalOwner,
  type GoalContinuation,
} from "./store"
import { ContinuousGoalError, goalError, type ContinuousGoalOwner, type ContinuousGoalView } from "./schema"

const log = Log.create({ service: "continuous-goal" })

/**
 * Bounded supervision cadence while an in-memory background process or busy
 * persistent shell is actively running inside a Chat or Mission goal scope.
 * Natural process exit wakes the Session immediately via BackgroundWakeup ->
 * SessionInbox; this bound prevents 1-second tight polling storms while keeping
 * long-lived background services and hung processes periodically supervised.
 */
export const BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS = 180_000
export const TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS = 30_000
export const TRANSIENT_API_ERROR_GOAL_RECOVERY_MAX_MS = 300_000
export const MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES = 8

function isRetryableTransientAssistantFailure(info: Message.Assistant | undefined): boolean {
  return Boolean(
    info &&
      info.finish === "error" &&
      info.error?.name === "APIError" &&
      info.error.data.isRetryable === true,
  )
}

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
      .select({ data: MessageTable.data, id: MessageTable.id, settledSeq: settlementSequence(sessionID) })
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
    if (row.settledSeq <= boundary) break
    const parsed = Message.Assistant.parse({ ...row.data, id: row.id, sessionID })
    if (!isRetryableTransientAssistantFailure(parsed)) break
    count += 1
  }
  return count
}

function latestGoalInput(sessionID: string) {
  return MessageStore.latestPosition(sessionID, "user", { localOnly: true })
}

/** Ready frontiers are facts, never process-local spinner state. */
export function goalContinuationFrontier(
  owner: GoalOwner,
  goal?: ContinuousGoalView,
  options?: { now?: number },
): string | undefined {
  return inspectGoalFrontier(goalScope(owner), goal, options).frontier
}

function inspectGoalFrontier(scope: GoalScope, goal?: ContinuousGoalView, options?: { now?: number }) {
  const background = new Set(scope.owner.kind === "task" ? [] : [
    ...BackgroundProcessRegistry.runningSessionIDs(),
    ...PersistentShellRegistry.busySessionIDs(),
  ])
  const candidates = goalScopeCandidates(scope, background)
  // A queued input in one session must not hide an executing sibling during recovery.
  if (candidates.some(({ id, execution }) => execution && SessionPromptOwner.activeExecution(id))) return { running: true }
  // A claimed input still belongs to the user while its message is being prepared.
  const inboxes = candidates.filter(row => row.inbox).map(row => row.id)
  if (SessionInbox.hasPending(inboxes, { includeClaim: true })) return { running: false }
  const supervised = candidates.some(({ id }) => background.has(id))
  return { frontier: idleGoalFrontier(scope, goal, supervised, options?.now) }
}

function idleGoalFrontier(scope: GoalScope, goal: ContinuousGoalView | undefined, supervised: boolean, now = Date.now()) {
  const { owner } = scope
  if (owner.kind === "task") {
    if ((pendingInteractionCounts([owner.id]).get(owner.id) ?? 0) > 0) return undefined
    if (listCurrentTaskWaits({ taskID: owner.id, limit: 1 }).length) return undefined
    try {
      Database.use((db) => assertTaskDispatchesSettledInTransaction(db, owner.id))
    } catch (error) {
      if (error instanceof TaskDispatchSettlementPendingError) return undefined
      throw error
    }
    if (isTaskStopping(owner.id)) return undefined
    return taskRootIngressContinuationFrontier(owner.id)
  }
  if (owner.kind === "mission") {
    if (scope.hasRunningTasks()) return undefined
    if ([...pendingInteractionCounts(scope.tasks().map((task) => task.id)).values()].some((count) => count > 0))
      return undefined
  }
  const user = latestGoalInput(owner.sessionID)
  if (!user) return "start"
  const assistant = Database.use(db => db.select({
    id: MessageTable.id, data: MessageTable.data, settledSeq: settlementSequence(owner.sessionID),
  }).from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, owner.sessionID),
      MessageStore.afterPosition(user),
      completedAssistantForInput({ data: sql`${MessageTable.data}`, userMessageID: sql`${user.id}` }),
    ))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(1).get())
  const info = assistant && Message.Assistant.parse({ ...assistant.data, id: assistant.id, sessionID: owner.sessionID })
  const retryableFailure = isRetryableTransientAssistantFailure(info)
  if (info && ((info.finish === "stop" && !info.error) || retryableFailure)) {
    if (retryableFailure || supervised) {
      const boundary = goal ? goalReplyBoundary(owner.sessionID, goal.revision) : 0
      if (assistant?.settledSeq == null) throw new Error(`Missing assistant settlement for ${info.id} in Session ${owner.sessionID}`)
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

function goalPrompt(goal: ContinuousGoalView, request: GoalContinuation) {
  return [
    `The goal controller requested automatic turn ${request.number} for goal ${goal.id} after ${request.frontier}.`,
    goal.objective,
    "Continue this user-authorized objective from the accumulated evidence within the original permissions and constraints.",
    "Report completion evidence or the specific blocker and remaining work.",
    `Recorded usage at planning was ${goal.tokensUsed} tokens. The token budget is ${goal.tokenBudget ?? "unspecified"}.`,
  ].join("\n")
}

async function deliverConversation(
  owner: GoalOwner,
  goal: ContinuousGoalView,
  request: GoalContinuation,
  signal?: AbortSignal,
) {
  const identity = goalContinuationIdentity(request)
  const wake = { sessionID: owner.sessionID, messageID: identity.messageID }
  const committed = (db: Database.TxOrDb) => {
    const row = db.select({ sessionID: MessageTable.session_id, data: MessageTable.data })
      .from(MessageTable).where(eq(MessageTable.id, identity.messageID)).get()
    if (!row) return false
    if (row.sessionID !== owner.sessionID) return goalError("conflict", "Goal wake belongs to another Session.")
    assertGoalContinuationInput(Message.Info.parse({ ...row.data, id: wake.messageID, sessionID: row.sessionID }), request)
    return true
  }
  const existing = Database.use(committed)
  const activate = async (admission?: Parameters<Parameters<typeof admitMissionExecutionWake>[0]["wake"]>[0]) => {
    const ownerPreflight = (db: Database.TxOrDb) => {
      admission?.ownerPreflight(db)
      const current = readGoalExecutionState(owner)
      if (
        current?.goal.id !== goal.id || current.goal.revision !== goal.revision ||
        current.previous?.id !== request.id ||
        (current.goal.status !== "active" && current.goal.status !== "budget_limited")
      ) {
        return goalError("revision_conflict", "The goal changed before the accepted input could start.")
      }
      if (existing && (
        latestGoalInput(wake.sessionID)?.id !== wake.messageID ||
        settledRecoveryReplyExistsInTransaction(db, wake)
      )) {
        return goalError("revision_conflict", "The accepted goal input changed or settled before recovery.")
      }
    }
    if (existing) {
      return SessionWake.resumePersistedWakeWithReceipt({
        ...wake,
        directory: owner.directory,
        signal,
        retryFailedReply: true,
        ownerPreflight,
        ownerLifecycle: admission?.ownerLifecycle,
      })
    }
    const last = latestGoalInput(owner.sessionID)
    const user = last && Message.User.parse(MessageStore.info({ sessionID: owner.sessionID, messageID: last.id }))
    return SessionWake.wakeWithReceipt({
      ...identity,
      sessionID: owner.sessionID,
      author: "goal-controller",
      agent: user?.agent ?? (owner.kind === "mission" ? "mission" : "chat"),
      carryVariantFrom: user,
      signal,
      prompt: goalPrompt(goal, request),
      reason: { source: "continuous_goal", goalID: goal.id, revision: request.revision, requestID: request.id },
      ...(owner.kind === "mission" ? { surface: "panel" as const } : {}),
      preflightBundle: (message, parts) => {
        admission?.preflightBundle(message, parts)
        // Another reconciler can publish the same turn while its model context is being prepared.
        if (Database.use(committed)) {
          Database.use(ownerPreflight)
          throw new SessionWake.PersistedWakeReplay(wake.sessionID, wake.messageID)
        }
        admitGoalContinuation(owner, goal, request)
      },
      commitBundle: admission?.commitBundle,
      ownerPreflight,
      ownerLifecycle: admission?.ownerLifecycle,
    })
  }
  if (owner.kind === "mission") {
    await admitMissionExecutionWake({ missionID: owner.missionID!, sessionID: owner.sessionID, wake: activate })
  } else {
    const receipt = await activate()
    await receipt.activation
  }
}

type GoalModelBlockReason = "model_not_configured" | "model_unavailable"

function modelBlockReason(error: unknown): GoalModelBlockReason | undefined {
  if (MissingModelConfigError.isInstance(error) && error.data.agent) return "model_not_configured"
  if (Provider.ModelNotFoundError.isInstance(error)) return "model_unavailable"
}

function recordModelBlock(owner: GoalOwner, goal: ContinuousGoalView, reason: GoalModelBlockReason, error: unknown) {
  const outcome = Database.immediateTransaction(() => {
    const current = readContinuousGoal(owner)
    // Domain cancellation can pause the projection without a new Goal intent.
    if (current?.id === goal.id && current.revision === goal.revision && current.status === "paused") return "paused"
    updateContinuousGoal(owner, {
      requestID: `${goal.id}:${goal.revision}:${reason}`,
      goalID: goal.id,
      expectedRevision: goal.revision,
      status: "blocked",
      reason,
    }, "goal-controller")
    return "blocked"
  })
  if (outcome === "blocked")
    log.error("goal blocked by model admission", { owner, goalID: goal.id, revision: goal.revision, reason, error: String(error) })
  return outcome
}

/** One normal and restart path. Its result is diagnostic, not a persisted queue state. */
export async function reconcileContinuousGoal(owner: GoalOwner, signal?: AbortSignal): Promise<string> {
  const state = readGoalExecutionState(owner)
  if (!state) return "absent"
  const { goal } = state
  try {
    const plan = planGoalReconciliation(goalScope(owner), state)
    if (!plan.request) return plan.outcome
    const request = plan.request
    if (owner.kind === "task") {
      const { EngineService } = await import("@/task-api")
      await EngineService.deliverContinuousGoalMessage({ owner, goal, request, text: goalPrompt(goal, request) })
    } else {
      await deliverConversation(owner, goal, request, signal)
    }
    return plan.outcome
  } catch (error) {
    signal?.throwIfAborted()
    const reason = modelBlockReason(error)
    if (!reason) throw error
    // Model admission failed on the original execution path. Record that real
    // blocker on the same intent revision, before asking the operator to resume.
    // A concurrent user decision or owner boundary retains its existing fence.
    return recordModelBlock(owner, goal, reason, error)
  }
}

type GoalReconciliationPlan =
  | { outcome: string; request?: never }
  | {
      outcome: "accepted" | "recovered"
      request: GoalContinuation
    }

/** A read-only hint. Delivery always plans again under the initialized owner. */
function planGoalReconciliation(scope: GoalScope, { goal, previous }: GoalExecutionState): GoalReconciliationPlan {
  const { owner } = scope
  if (goal.status === "complete" || goal.status === "paused" || goal.status === "blocked")
    return { outcome: goal.status }
  if (goal.status === "budget_limited" && !previous) return { outcome: goal.status }
  const { frontier, running } = inspectGoalFrontier(scope, goal)
  if (!frontier && previous) {
    const identity = goalContinuationIdentity(previous)
    if (latestGoalInput(owner.sessionID)?.id === identity.messageID) {
      if (running) return { outcome: "running" }
      if (owner.kind !== "task") {
        // An interrupted physical attempt leaves the same accepted turn outstanding, even at its budget limit.
        const wake = { sessionID: owner.sessionID, messageID: identity.messageID }
        if (Database.use((db) => settledRecoveryReplyExistsInTransaction(db, wake))) return { outcome: "settled_control" }
      }
      return { outcome: "recovered", request: previous }
    }
  }
  if (goal.status !== "active") return { outcome: goal.status }
  if (!frontier) return { outcome: "waiting" }
  if (previous?.revision === goal.revision && previous.frontier === frontier) return { outcome: "accepted" }
  return { outcome: "accepted", request: planGoalContinuation(goal, frontier) }
}

// Hints select only the latest user intent, before runtime boundaries and budgets.
// An accepted, unanswered wake must remain recoverable at its budget limit.
function goalRecoveryHints(projectID?: string) {
  return Database.use((db) =>
    db.all<ContinuousGoalOwner & { directory: string }>(sql`
      SELECT s.directory, e.aggregate_id AS id, json_extract(e.payload, '$.owner.kind') AS kind
      FROM protocol_event e JOIN session s ON
        (e.aggregate_type='session' AND e.aggregate_id=s.id) OR
        (e.aggregate_type='task' AND e.session_id=s.id)
      WHERE e.type='continuous_goal.created' AND s.time_archived IS NULL
        ${projectID ? sql`AND s.project_id=${projectID}` : sql``}
        AND NOT EXISTS (SELECT 1 FROM protocol_event newer
          WHERE newer.aggregate_type=e.aggregate_type AND newer.aggregate_id=e.aggregate_id
            AND newer.type='continuous_goal.created' AND newer.seq>e.seq)
        AND coalesce((SELECT json_extract(decision.payload,'$.input.status') FROM protocol_event decision
          WHERE decision.aggregate_type=e.aggregate_type AND decision.aggregate_id=e.aggregate_id
            AND decision.seq>e.seq AND decision.type='continuous_goal.updated'
            AND json_extract(decision.payload,'$.goal_id')=e.id
          ORDER BY decision.seq DESC LIMIT 1),'active')='active'
    `),
  )
}

type GoalExecutionCandidate = { owner: GoalOwner; goal: ContinuousGoalView }

function ownerRequiresActiveTaskControlRuntime(scope: GoalScope, goal: ContinuousGoalView): boolean {
  const { owner } = scope
  if (goal.status !== "active" || owner.kind === "chat" || hasActiveTaskControlRuntime(owner.directory)) return false
  if (owner.kind === "task") {
    return (
      findTask(owner.id)?.activity_status === "running" ||
      listCurrentTaskWaits({ taskID: owner.id, limit: 1 }).length > 0
    )
  }
  return scope.hasRunningTasks()
}

function projectGoalExecutionScan(owners: readonly ContinuousGoalOwner[]): {
  candidates: GoalExecutionCandidate[]
  uninitializedTaskRuntimeOwners: GoalExecutionCandidate[]
} {
  const candidates: GoalExecutionCandidate[] = []
  const uninitializedTaskRuntimeOwners: GoalExecutionCandidate[] = []
  for (const candidate of owners) {
    try {
      const owner = resolveGoalOwner(candidate)
      const state = readGoalExecutionState(owner)
      if (!state) continue
      const scope = goalScope(owner)
      if (planGoalReconciliation(scope, state).request) {
        candidates.push({ owner, goal: state.goal })
      } else if (ownerRequiresActiveTaskControlRuntime(scope, state.goal)) {
        uninitializedTaskRuntimeOwners.push({ owner, goal: state.goal })
      }
    } catch (error) {
      if (!ContinuousGoalError.isInstance(error as Error))
        log.error("goal reconciliation failed", { owner: candidate, error: String(error) })
    }
  }
  return { candidates, uninitializedTaskRuntimeOwners }
}

/** Exact owner hints from the same plan used at execution; no queue or stored plan. */
export async function projectGoalExecutionCandidates(): Promise<ContinuousGoalOwner[]> {
  const { candidates } = projectGoalExecutionScan(goalRecoveryHints(Instance.project.id))
  return candidates.map(({ owner }) => ({ kind: owner.kind, id: owner.id }))
}

async function reconcileProjectGoals(directory: string, owners: ContinuousGoalOwner[], signal: AbortSignal) {
  const { candidates, uninitializedTaskRuntimeOwners } = await runWithIndependentProjectIdentity({
    directory,
    fn: () => projectGoalExecutionScan(owners),
  })
  if (candidates.length === 0 && uninitializedTaskRuntimeOwners.length === 0) return
  signal.throwIfAborted()
  try {
    await runWithInitializedIndependentProject({
      directory,
      signal,
      fn: async () => {
        await Promise.allSettled(candidates.map(async ({ owner }) => {
          try {
            await reconcileContinuousGoal(resolveGoalOwner(owner), signal)
          } catch (error) {
            if (ContinuousGoalError.isInstance(error as Error)) return
            log.error("goal reconciliation failed", { owner, error: String(error) })
          }
        }))
      },
    })
  } catch (error) {
    signal.throwIfAborted()
    const reason = modelBlockReason(error)
    if (!reason) throw error
    const blockTargets = [...candidates, ...uninitializedTaskRuntimeOwners]
    await runWithIndependentProjectIdentity({ directory, fn: () => {
      for (const { owner, goal } of blockTargets) {
        try {
          recordModelBlock(owner, goal, reason, error)
        } catch (conflict) {
          if (!ContinuousGoalError.isInstance(conflict as Error)) throw conflict
        }
      }
    } })
  }
}

export function initializeContinuousGoals() {
  Scheduler.register({
    id: "continuous-goal.reconcile",
    interval: 1_000,
    runAtStart: false,
    async run(signal) {
      const directories = Map.groupBy(goalRecoveryHints(), (hint) => hint.directory)
      await Promise.allSettled(
        [...directories].map(async ([directory, owners]) => {
          try {
            await reconcileProjectGoals(directory, owners, signal)
          } catch (error) {
            if (signal.aborted && error === signal.reason) return
            log.error("goal project reconciliation failed", { directory, error: String(error) })
          }
        }),
      )
    },
  })
}
