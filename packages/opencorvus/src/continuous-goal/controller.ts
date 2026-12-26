import { runWithIndependentProjectIdentity } from "@/project/independent-project-identity"
import { taskGoalRecoveryReady, inspectGoalFrontier, admitGoalContinuation } from "./admission"
import { Database, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { MessageTable } from "@/session/session.sql"
import { SessionWake } from "@/session/wake"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import {
  settledRecoveryReplyExistsInTransaction
} from "@/session/completed-reply"
import { mapBounded } from "@/util/queue"
import { Scheduler } from "@/scheduler"
import { Log } from "@/util/log"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Provider } from "@/provider/provider"
import {
  runWithInitializedIndependentProject,
} from "@/project/independent-project-execution"
import {
  hasActiveTaskControlRuntime
} from "@/engine/task-root-ingress-delivery"
import { admitMissionExecutionWake } from "@/mission/execution-closure"
import {
  assertGoalContinuationInput, goalContinuationIdentity, goalRecoveryHints,
  nextGoalDirectory,
  latestGoalInput,
  readContinuousGoal,
  resolveGoalOwner, goalScope,
  type GoalScope,
  readGoalExecutionState,
  type GoalExecutionState,
  planGoalContinuation, updateContinuousGoal,
  type GoalOwner,
  type GoalContinuation
} from "./store"
import { ContinuousGoalError, goalError, type ContinuousGoalOwner, type ContinuousGoalView } from "./schema"

const log = Log.create({ service: "continuous-goal" })

export {
  BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS,
  TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS,
  TRANSIENT_API_ERROR_GOAL_RECOVERY_MAX_MS,
  MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES,
  transientApiErrorGoalBackoffMs,
  goalContinuationFrontier,
  admitGoalContinuation,
} from "./admission"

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

function recordGoalBlock(owner: GoalOwner, goal: ContinuousGoalView, reason: string, error?: unknown) {
  const outcome = Database.immediateTransaction(() => {
    const current = readContinuousGoal(owner)
    // Domain cancellation can pause the projection without a new Goal intent.
    if (current?.id === goal.id && current.revision === goal.revision && current.status === "paused") return "paused"
    updateContinuousGoal(owner, {
      requestID: `${goal.id}:${goal.revision}:${reason.slice(0, 120)}`,
      goalID: goal.id,
      expectedRevision: goal.revision,
      status: "blocked",
      reason,
    }, "goal-controller")
    return "blocked"
  })
  if (outcome === "blocked")
    log.error("goal blocked", { owner, goalID: goal.id, revision: goal.revision, reason, ...(error ? { error: String(error) } : {}) })
  return outcome
}

/** One normal and restart path. Its result is diagnostic, not a persisted queue state. */
export async function reconcileContinuousGoal(owner: GoalOwner, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const state = readGoalExecutionState(owner)
  if (!state) return "absent"
  const { goal } = state
  try {
    const plan = planGoalReconciliation(goalScope(owner), state)
    if (plan.action === "block") {
      return recordGoalBlock(owner, goal, plan.blockedReason)
    }
    if (plan.action === "idle") return plan.outcome
    const request = plan.request
    if (owner.kind === "task") {
      const { EngineService } = await import("@/task-api")
      await EngineService.deliverContinuousGoalMessage({ owner, goal, request, text: goalPrompt(goal, request), signal })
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
    return recordGoalBlock(owner, goal, reason, error)
  }
}

type GoalReconciliationPlan =
  | { action: "idle"; outcome: string }
  | { action: "block"; outcome: "blocked"; blockedReason: string }
  | { action: "deliver"; outcome: "accepted" | "recovered"; request: GoalContinuation }

/** A read-only hint. Delivery always plans again under the initialized owner. */
function planGoalReconciliation(scope: GoalScope, { goal, previous }: GoalExecutionState): GoalReconciliationPlan {
  const { owner } = scope
  if (goal.status === "complete" || goal.status === "paused" || goal.status === "blocked")
    return { action: "idle", outcome: goal.status }
  if (goal.status === "budget_limited" && !previous) return { action: "idle", outcome: goal.status }
  const { frontier, running, parked, blockedReason } = inspectGoalFrontier(scope, goal)
  if (blockedReason) return { action: "block", outcome: "blocked", blockedReason }
  if (parked) return { action: "idle", outcome: "waiting" }
  if (!frontier && previous) {
    const identity = goalContinuationIdentity(previous)
    if (scope.latestInput()?.id === identity.messageID) {
      if (running) return { action: "idle", outcome: "running" }
      if (owner.kind === "task") {
        if (!taskGoalRecoveryReady(owner, identity.messageID)) return { action: "idle", outcome: "waiting" }
      } else {
        // An interrupted physical attempt leaves the same accepted turn outstanding, even at its budget limit.
        const wake = { sessionID: owner.sessionID, messageID: identity.messageID }
        if (Database.use((db) => settledRecoveryReplyExistsInTransaction(db, wake))) return { action: "idle", outcome: "settled_control" }
      }
      return { action: "deliver", outcome: "recovered", request: previous }
    }
  }
  if (goal.status !== "active") return { action: "idle", outcome: goal.status }
  if (!frontier) return { action: "idle", outcome: "waiting" }
  if (previous?.revision === goal.revision && previous.frontier === frontier) return { action: "idle", outcome: "accepted" }
  return { action: "deliver", outcome: "accepted", request: planGoalContinuation(goal, frontier) }
}

type GoalExecutionCandidate = { owner: GoalOwner; goal: ContinuousGoalView }

function ownerRequiresActiveTaskControlRuntime(scope: GoalScope, goal: ContinuousGoalView): boolean {
  const { owner } = scope
  if (goal.status !== "active" || owner.kind === "chat" || hasActiveTaskControlRuntime(owner.directory)) return false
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
      if (planGoalReconciliation(scope, state).action !== "idle") {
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
  const result: ContinuousGoalOwner[] = []
  let cursor: string | undefined
  do {
    const page = goalRecoveryHints({ projectID: Instance.project.id }, cursor)
    const { candidates } = projectGoalExecutionScan(page.owners)
    for (const { owner } of candidates) result.push({ kind: owner.kind, id: owner.id })
    cursor = page.next
  } while (cursor)
  return result
}

// The scan deadline covers admission only. Once activation completes, the
// individual reply remains owned by its Session and the runtime lifecycle.
export async function reconcileGoalInBatch(owner: GoalOwner, batch: AbortSignal, lifecycle: AbortSignal) {
  batch.throwIfAborted()
  const admission = new AbortController()
  const cancel = () => admission.abort(batch.reason)
  batch.addEventListener("abort", cancel, { once: true })
  try {
    return await reconcileContinuousGoal(owner, AbortSignal.any([admission.signal, lifecycle]))
  } finally {
    batch.removeEventListener("abort", cancel)
  }
}

async function reconcileProjectGoals(directory: string, owners: ContinuousGoalOwner[], signal: AbortSignal, lifecycle: AbortSignal) {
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
        await mapBounded(candidates, 4, async ({ owner }) => {
          try {
            await reconcileGoalInBatch(resolveGoalOwner(owner), signal, lifecycle)
          } catch (error) {
            if ((signal.aborted && error === signal.reason) || ContinuousGoalError.isInstance(error as Error)) return
            log.error("goal reconciliation failed", { owner, error: String(error) })
          }
        })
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
          recordGoalBlock(owner, goal, reason, error)
        } catch (conflict) {
          if (!ContinuousGoalError.isInstance(conflict as Error)) throw conflict
        }
      }
    } })
  }
}

export function initializeContinuousGoals() {
  // The scheduler joins overlapping ticks by ID. Independent workers let
  // other Projects advance while one initialization is still pending.
  const busy = new Set<string>()
  const ownerAfter = new Map<string, string>()
  let after: string | undefined
  for (let worker = 0; worker < 4; worker++) {
    Scheduler.register({
      id: "continuous-goal.reconcile." + worker,
      interval: 1_000,
      runAtStart: false,
      async run(signal, lifecycle) {
        const directory = nextGoalDirectory(after, [...busy]) ?? (after ? nextGoalDirectory(undefined, [...busy]) : undefined)
        if (!directory) return
        after = directory
        busy.add(directory)
        try {
          const page = goalRecoveryHints({ directory }, ownerAfter.get(directory))
          if (page.next) ownerAfter.set(directory, page.next)
          else ownerAfter.delete(directory)
          await reconcileProjectGoals(directory, page.owners, signal, lifecycle)
        } catch (error) {
          if (signal.aborted && error === signal.reason) return
          log.error("goal project reconciliation failed", { directory, error: String(error) })
        } finally {
          busy.delete(directory)
        }
      },
    })
  }
}
