import {
  tryRunWithIndependentProjectIdentity,
} from "@/project/independent-project-identity"
import { assertGoalRecoveryReady, taskGoalRecoveryReady, inspectGoalFrontier, admitGoalContinuation } from "./admission"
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
import { sliceUtf16 } from "@/util/utf8"
import { Scheduler } from "@/scheduler"
import { Log } from "@/util/log"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { DeclarativeHooks } from "@/hooks"
import { Provider } from "@/provider/provider"
import {
  tryRunWithInitializedIndependentProject,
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
  resolveGoalOwner,
  resolveGoalTurnRecoveryMessageID,
  goalScope,
  type GoalScope,
  readGoalExecutionState,
  type GoalExecutionState,
  planGoalContinuation, updateContinuousGoal, userGoalActivation,
  type GoalOwner,
  type GoalContinuation
} from "./store"
import { ContinuousGoalError, goalError, type ContinuousGoalOwner, type ContinuousGoalView } from "./schema"

const log = Log.create({ service: "continuous-goal" })

export {
  BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS,
  TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS,
  MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES,
  transientApiErrorGoalBackoffMs,
  goalContinuationFrontier,
  admitGoalContinuation,
} from "./admission"

function goalPrompt(goal: ContinuousGoalView, request: GoalContinuation) {
  const activation = userGoalActivation(goal, request.revision)
  return [
    `The goal controller requested automatic turn ${request.number} for goal ${goal.id} after ${request.frontier}.`,
    ...(activation ? [`User decision that activated this revision before this turn was admitted: ${JSON.stringify(activation)}`] : []),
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
  recoveryMessageID?: string,
) {
  const identity = goalContinuationIdentity(request)
  const targetMessageID = recoveryMessageID ?? identity.messageID
  const recoveringSuccessor = targetMessageID !== identity.messageID
  const wake = { sessionID: owner.sessionID, messageID: targetMessageID }
  const committed = (db: Database.TxOrDb) => {
    const row = db.select({ sessionID: MessageTable.session_id, data: MessageTable.data })
      .from(MessageTable).where(eq(MessageTable.id, targetMessageID)).get()
    if (!row) return false
    if (row.sessionID !== owner.sessionID) return goalError("conflict", "Goal wake belongs to another Session.")
    if (!recoveringSuccessor) {
      assertGoalContinuationInput(Message.Info.parse({ ...row.data, id: wake.messageID, sessionID: row.sessionID }), request)
    }
    return true
  }
  // Recovery starts with a persisted input. A concurrent first delivery that
  // commits during preparation shares our admission and can already be running.
  const existing = Database.use(committed)
  const activate = async (admission?: Parameters<Parameters<typeof admitMissionExecutionWake>[0]["wake"]>[0]) => {
    const ownerPreflight = (db: Database.TxOrDb) => {
      admission?.ownerPreflight(db)
      if (existing) return assertGoalRecoveryReady(db, owner, goal, request, targetMessageID)
      const current = readGoalExecutionState(owner)
      if (
        current?.goal.id !== goal.id || current.goal.revision !== goal.revision ||
        current.previous?.id !== request.id ||
        (current.goal.status !== "active" && current.goal.status !== "budget_limited")
      ) {
        return goalError("revision_conflict", "The goal changed before the accepted input could start.")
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

type GoalModelBlockReason = "model_not_configured" | "model_unavailable" | "policy_hook_blocked"

function modelBlockReason(error: unknown): GoalModelBlockReason | undefined {
  if (MissingModelConfigError.isInstance(error) && error.data.agent) return "model_not_configured"
  if (Provider.ModelNotFoundError.isInstance(error)) return "model_unavailable"
  if (error instanceof DeclarativeHooks.DeclarativeHookBlockedError && error.causeClass === "policy") {
    return "policy_hook_blocked"
  }
}

function recordGoalBlock(owner: GoalOwner, goal: ContinuousGoalView, reason: string, error?: unknown) {
  const outcome = Database.immediateTransaction(() => {
    const current = readContinuousGoal(owner)
    // Domain cancellation can pause the projection without a new Goal intent.
    if (current?.id === goal.id && current.revision === goal.revision && current.status === "paused") return "paused"
    updateContinuousGoal(owner, {
      requestID: sliceUtf16(`${goal.id}:${goal.revision}:${sliceUtf16(reason, 0, 120)}`, 0, 200),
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
      await deliverConversation(owner, goal, request, signal, plan.recoveryMessageID)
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
  | { action: "deliver"; outcome: "accepted" | "recovered"; request: GoalContinuation; recoveryMessageID?: string }

/** A read-only hint. Delivery always plans again under the initialized owner. */
function planGoalReconciliation(scope: GoalScope, { goal, previous }: GoalExecutionState): GoalReconciliationPlan {
  const { owner } = scope
  if (goal.status === "complete" || goal.status === "paused" || goal.status === "blocked")
    return { action: "idle", outcome: goal.status }
  if (goal.status === "budget_limited" && !previous) return { action: "idle", outcome: goal.status }
  const { frontier, running, parked, queued, blockedReason } = inspectGoalFrontier(scope, goal)
  if (blockedReason) return { action: "block", outcome: "blocked", blockedReason }
  if (parked || queued) return { action: "idle", outcome: "waiting" }
  if (!frontier && previous) {
    const targetMessageID = Database.use((db) =>
      resolveGoalTurnRecoveryMessageID(db, owner, previous, scope.latestInput()),
    )
    if (targetMessageID) {
      if (running) return { action: "idle", outcome: "running" }
      if (owner.kind === "task") {
        if (!taskGoalRecoveryReady(owner, targetMessageID)) return { action: "idle", outcome: "waiting" }
      } else {
        // An interrupted physical attempt leaves the same accepted turn (or its
        // chained continuation/steer) outstanding, even at its budget limit.
        const wake = { sessionID: owner.sessionID, messageID: targetMessageID }
        if (Database.use((db) => settledRecoveryReplyExistsInTransaction(db, wake))) return { action: "idle", outcome: "settled_control" }
      }
      return { action: "deliver", outcome: "recovered", request: previous, recoveryMessageID: targetMessageID }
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
  const scan = await tryRunWithIndependentProjectIdentity({
    directory,
    signal,
    fn: () => projectGoalExecutionScan(owners),
  })
  if (!scan.admitted) return
  const { candidates, uninitializedTaskRuntimeOwners } = scan.value
  if (candidates.length === 0 && uninitializedTaskRuntimeOwners.length === 0) return
  signal.throwIfAborted()
  try {
    const execution = await tryRunWithInitializedIndependentProject({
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
    if (!execution.admitted) return
  } catch (error) {
    signal.throwIfAborted()
    const reason = modelBlockReason(error)
    if (!reason) throw error
    const blockTargets = [...candidates, ...uninitializedTaskRuntimeOwners]
    await tryRunWithIndependentProjectIdentity({
      directory,
      signal,
      fn: () => {
        for (const { owner, goal } of blockTargets) {
          try {
            recordGoalBlock(owner, goal, reason, error)
          } catch (conflict) {
            if (!ContinuousGoalError.isInstance(conflict as Error)) throw conflict
          }
        }
      },
    })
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
