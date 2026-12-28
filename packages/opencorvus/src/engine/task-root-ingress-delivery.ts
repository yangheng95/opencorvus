import {
  requireTerminalLifecycleFinalMessageAuthority,
  settleTerminalAgentLifecycleFailure,
} from "./task-root-terminal-settlement"
import { projectControlReentry } from "@/project/independent-project-identity"
import { type DispatchTraversal, createDispatchRecovery, collectionDeliveryPlan } from "./abandoned-dispatch"
import {
  TASK_INFRASTRUCTURE_INGRESS_BUDGET,
  infrastructureRoundInTransaction,
  countInfrastructureFailureIngressesInTransaction,
} from "./task-ingress-budget"
export { TASK_INFRASTRUCTURE_INGRESS_BUDGET } from "./task-ingress-budget"
/**
 * Fact-reduced Task-root control plane.
 *
 * This module deliberately owns no durable delivery status. Acceptance writes
 * one immutable ingress, execution appends a physical lease, and every public
 * result is reduced from those rows plus the real conversation/domain facts.
 * Normal wakeup, restart and post-Turn continuation all enter the same
 * reconciler below.
 */
import { readTaskWorkerTerminalOccurrence } from "./task-worker-terminal-facts"
import { isTargetedChildCancellationOrigin } from "@/session/prompt/cancellation"
import { Identifier } from "@/id/id"
import { OrchestratorEventSchema, type OrchestratorEvent } from "./orchestrator-event"
import { Instance, reenterActiveInstance } from "@/project/instance"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { createInstanceState } from "@/project/instance-state"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { replaceRuntimeOccurrenceIDForTest } from "@/runtime/process-occurrence"
import { Database, and, desc, eq } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { EngineTaskRootIngressTable } from "./engine.sql"
import { findTask } from "./store"
import { currentTaskIngressEpochInTransaction, latestTaskIngressInTransaction } from "./task-stop-fence"
import { settleIdleTaskInTransaction } from "./task-idle-settlement"
import { TaskControlDriver } from "./task-control-driver"
import { joinProcessLiveness } from "./process-liveness"
import { TaskRootIngressError } from "./task-directory"
import { findDispatchLineageByDispatchID } from "./dispatch-lineage"
import { findDispatchSettlementByDispatchID, settleDispatchOrReturnExisting } from "./dispatch-settlement"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { recordTaskInfrastructureErrorInTransaction } from "./persist"
import {
  dispatchCollectionWakeCandidateMatchesInTransaction,
  dispatchRecoveryCandidateExistsInTransaction,
  dispatchRecoveryCandidatesInTransaction,
  recordDispatchBudgetSuppressionInTransaction,
  type DispatchCollectionWakeSource,
} from "./dispatch-delivery-disposition"
import {
  restartTaskControlProjectFrontier,
  taskControlProjectFrontierSliceInTransaction,
  type TaskControlProjectFrontierCursor,
} from "./task-root-ingress-disposition"
import { persistTaskRootIngressInTransaction } from "./task-ingress-acceptance"
import {
  log,
  recordAbsorbingTaskRootIngressDisposition,
  taskRootLifecycleDispositionEvidence,
  replaceOperatorGateWriter,
} from "./task-root-disposition"
import {
  createIngressScanner,
  type TaskIngressRunner,
  type TaskCancellationReconciler,
  ownerOccurrenceID,
  currentProjectOwnsTask,
} from "./task-root-ingress-scan"

export { shutdownFrontierInTransaction, persistProcessShutdownRecoveryHandoffs } from "./task-root-shutdown"

export type { TaskIngressRunResult } from "./task-root-ingress-scan"
const completionHooks = new Set<Promise<void>>()
const activeProjectDirectories = new Set<string>()

let beforeDispatchSettlementDeliveryForTest:
  | ((input: { taskID: string; dispatchID: string; settlementArtifactID: string }) => void | Promise<void>)
  | undefined
let beforeTerminalLifecycleDeliveryForTest:
  | ((input: { taskID: string; dispatchID: string; settlementArtifactID: string }) => void | Promise<void>)
  | undefined

const runtimeState = createInstanceState(
  () => {
    const directory = Filesystem.resolve(Instance.directory)
    activeProjectDirectories.add(directory)
    return {
      directory,
      runner: undefined as TaskIngressRunner | undefined,
      runnerOverrideForTest: undefined as TaskIngressRunner | undefined,
      cancellationReconciler: undefined as TaskCancellationReconciler | undefined,
      /** Bounded raw-lineage scan cursor. It carries no settlement authority;
       * restart merely resumes from the first immutable page. */
      dispatchRecoveryCursors: new Map<string, DispatchTraversal>(),
    }
  },
  async (state) => {
    activeProjectDirectories.delete(state.directory)
  },
  "task-root-fact-runner",
)

function runner(): TaskIngressRunner {
  const state = runtimeState()
  const configured = state.runnerOverrideForTest ?? state.runner
  if (!configured) throw new Error("Task-root fact runner is not configured for this instance")
  return configured
}

export function configureTaskIngressRunner(next: TaskIngressRunner): void {
  const state = runtimeState()
  if (state.runner && state.runner !== next) throw new Error("Task-root fact runner is already configured")
  state.runner = next
}

export function configureTaskCancellationReconciler(next: TaskCancellationReconciler): void {
  const state = runtimeState()
  if (state.cancellationReconciler && state.cancellationReconciler !== next) {
    throw new Error("Task cancellation reconciler is already configured")
  }
  state.cancellationReconciler = next
}

/** Undefined before the Task API is wired, which is the case in engine-only
 * unit tests; a `cancelling` Task then simply keeps its periodic wake. */
function cancellationReconciler(): TaskCancellationReconciler | undefined {
  return runtimeState().cancellationReconciler
}

export {
  persistTaskRootIngressInTransaction,
  persistTaskRootMessageIngressInTransaction,
  persistMissionAcceptanceResumeIngressInTransaction,
} from "./task-ingress-acceptance"

export function persistCoordinationIngressInTransaction(
  db: Database.TxOrDb,
  input: { taskID: string; rootSessionID: string; requestID: string; now?: number },
): string {
  const task = findTask(input.taskID)
  if (!task || task.session_id !== input.rootSessionID)
    throw new Error(`Coordination request ${input.requestID} has no exact Task root Session`)
  const ingressID = persistTaskRootIngressInTransaction(
    db,
    task,
    { coordinationRequest: { requestID: input.requestID } },
    { requestID: input.requestID },
    input.now ?? Date.now(),
  )
  // Callers persist this inside their own transaction and do not all request a
  // scan afterwards, which left an operator steer or a worker handoff waiting
  // for the heartbeat. The hint is idempotent, so signalling here is safe even
  // where the caller also signals.
  Database.effect(() => requestTaskControlScanInBackground(input.taskID, "engine.agent-coordination.request"))
  return ingressID
}

export { readTaskRootIngressEvidence } from "./task-ingress-evidence"

/**
 * Tasks a level-triggered sweep must cover: those whose lifecycle can still
 * enable an ingress.
 *
 * That is not only the open ones. A terminal Task absorbs ordinary ingress,
 * but acceptance deliberately keeps admitting `operator_message` and
 * `coordination_request` there — the post-completion conversation — and those
 * rely on the same wake edges as everything else. A terminal Task with an
 * ingress accepted at-or-after its terminal instant therefore stays in the
 * sweep until an immutable release proof exists; excluding it earlier is the
 * exact lost-wake class the sweep exists to close. The same indexed candidate
 * frontier serves terminal eligibility and execution, including after restart.
 */
const PROJECT_SOURCE_FRONTIER_PAGE_SIZE = 8
const PROJECT_MAXIMUM_CONCURRENT_SCANS = 4
const PROJECT_MAXIMUM_PENDING_SCANS = PROJECT_SOURCE_FRONTIER_PAGE_SIZE * 4 - PROJECT_MAXIMUM_CONCURRENT_SCANS

function currentProjectFrontierSlice(cursor?: TaskControlProjectFrontierCursor) {
  return Database.use((db) =>
    taskControlProjectFrontierSliceInTransaction(db, {
      projectID: Instance.project.id,
      ...(cursor ? { cursor } : {}),
      perSourceLimit: PROJECT_SOURCE_FRONTIER_PAGE_SIZE,
    }),
  )
}

const reconcileAbandonedDispatches = createDispatchRecovery({
  cursors: () => runtimeState().dispatchRecoveryCursors,
  log,
  ownerOccurrenceID,
  reconcileSettledDispatchDelivery,
  reconcileTerminalAgentLifecycleDelivery,
  deliverReadyCollection,
})
const { scanTaskControlPlane, ownerHooks, scanHooks, timingHooks } = createIngressScanner({
  runner,
  cancellationReconciler,
  reconcileAbandonedDispatches,
  liveness: () => driverState().shared.liveness,
  forgetCursor: (taskID) => {
    runtimeState().dispatchRecoveryCursors.delete(taskID)
  },
  requestRescan: (taskID, operation) => {
    requestTaskControlScanInBackground(taskID, operation)
  },
})

type SharedProjectTaskControlDriver = {
  projectID: string
  worktree: string
  directories: Set<string>
  driver: TaskControlDriver
  liveness: ReturnType<typeof joinProcessLiveness>
}

const projectDrivers = new Map<string, SharedProjectTaskControlDriver>()

const driverState = createInstanceState(
  () => {
    const directory = Filesystem.resolve(Instance.directory)
    const projectID = Instance.project.id
    const worktree = Filesystem.resolve(Instance.project.worktree)
    let shared = projectDrivers.get(projectID)
    if (!shared) {
      // Every Project driver joins one process-wide owner. Sharing one driver
      // per projectID across primary and managed worktree directories keeps
      // per-Task scanning strictly serialized while preventing duplicate
      // heartbeat sweeps on the same Project frontier.
      const liveness = joinProcessLiveness(ownerOccurrenceID())
      let heartbeatTraversal: { cursor?: TaskControlProjectFrontierCursor } | undefined
      let heartbeatCheckpoint: TaskControlProjectFrontierCursor | undefined
      const directories = new Set<string>([directory])
      const reenterDirectory = () =>
        directories.has(worktree) ? worktree : directories.values().next().value
      shared = {
        projectID,
        worktree,
        directories,
        liveness,
        driver: new TaskControlDriver({
          inputRevision: (taskID) =>
            Database.use((db) => {
              const ingress = latestTaskIngressInTransaction(db, taskID)
              const event = db
                .select({ sequence: ProtocolEventTable.seq })
                .from(ProtocolEventTable)
                .where(and(eq(ProtocolEventTable.aggregate_type, "task"), eq(ProtocolEventTable.aggregate_id, taskID)))
                .orderBy(desc(ProtocolEventTable.seq))
                .limit(1)
                .get()
              return `${ingress?.epoch ?? 0}:${ingress?.sequence ?? 0}:${event?.sequence ?? 0}`
            }),
          scan: async (taskID, context) => {
            liveness.assertOwned(ownerOccurrenceID())
            return scanTaskControlPlane(taskID, context)
          },
          liveTasks: () => {
            try {
              const traversal = heartbeatTraversal ?? { cursor: heartbeatCheckpoint }
              const slice = currentProjectFrontierSlice(traversal.cursor)
              return {
                taskIDs: slice.taskIDs,
                hasMore: slice.next !== undefined,
                commit() {
                  if (slice.next) {
                    heartbeatTraversal = { cursor: slice.next }
                  } else {
                    heartbeatCheckpoint = restartTaskControlProjectFrontier(slice.checkpoint)
                    heartbeatTraversal = undefined
                  }
                },
              }
            } catch (error) {
              log.error("Task-control heartbeat could not read its bounded candidate page", { error })
              heartbeatTraversal = undefined
              return { taskIDs: [], hasMore: false, commit() {} }
            }
          },
          maximumConcurrentScans: PROJECT_MAXIMUM_CONCURRENT_SCANS,
          maximumPendingScans: PROJECT_MAXIMUM_PENDING_SCANS,
          retireSettledEntries: true,
          reenter: async (fn) => {
            const target = reenterDirectory()
            if (!target) return
            await projectControlReentry(target)(fn)
          },
        }),
      }
      projectDrivers.set(projectID, shared)
    } else {
      shared.directories.add(directory)
    }
    return { directory, projectID, shared }
  },
  async (state) => {
    state.shared.directories.delete(state.directory)
    if (state.shared.directories.size === 0 && projectDrivers.get(state.projectID) === state.shared) {
      projectDrivers.delete(state.projectID)
      state.shared.driver.dispose()
      // Project disposal releases local admission only. The physical identity
      // remains observable until the OS proves process exit.
      state.shared.liveness.release()
    }
  },
  "task-control-driver",
)

/**
 * One project-partitioned recovery/activation algorithm.
 *
 * A single-Task request reports its owner's first-pass fault; a project-wide
 * request isolates each Task so one faulted Task cannot starve the rest.
 */
export async function reconcileTaskControlPlane(taskID?: string): Promise<number> {
  const { shared } = driverState()
  shared.liveness.assertOwned(ownerOccurrenceID())
  const driver = shared.driver
  if (taskID) return driver.request(taskID, { propagateFailure: true })
  // Install the first discovery tick; physical Turns acquire their own Project
  // scope after initialization and cannot delay Project open.
  return driver.bootstrapHeartbeatSlice()
}

/** Pending Task-control re-arms and faults, for diagnostics only. */
export function taskControlDriverSnapshot() {
  return driverState().shared.driver.snapshot()
}

export type DispatchTaskLoopResult = "accepted" | "ignored" | "suppressed_budget_exhausted"
export type DispatchTaskLoopAcceptedWake = { taskID: string; result: "accepted" }
export type DispatchTaskLoopInput = {
  taskID: string
  event?: OrchestratorEvent
  /** Transaction-local immutable-fact admission. When supplied, the check and
   * ingress acceptance share one BEGIN IMMEDIATE ownership boundary. */
  admitInTransaction?: (db: Database.TxOrDb) => boolean
  beforeAcceptedWake?: (wake: DispatchTaskLoopAcceptedWake) => void | Promise<void>
}

export async function dispatchTaskLoop(input: DispatchTaskLoopInput): Promise<DispatchTaskLoopResult> {
  const task = findTask(input.taskID)
  if (!task) throw new TaskRootIngressError(`Task ${input.taskID} does not exist`, "task_not_found", input.taskID)
  const event = OrchestratorEventSchema.parse(input.event ?? { note: "Task wake" })
  const identity = {
    messageID:
      event.rootMessage?.messageID ??
      event.missionAcceptanceResume?.messageID ??
      event.missionAcceptanceExtension?.messageID,
    requestID: event.coordinationRequest?.requestID,
    recoveryFactID: event.processRecovery?.recoveryFactID,
    infrastructureFactID: event.dispatchInfrastructureFailure?.infrastructureFactID,
    waitJobID: event.taskWaitWake?.fireID,
    lifecycleEventID: event.agentLifecycleDelivery?.eventID,
    taskCreationID: event.taskCreation?.taskID,
  }
  const accept = (db: Database.TxOrDb): DispatchTaskLoopResult => {
    if (input.admitInTransaction && !input.admitInTransaction(db)) return "ignored"
    if (event.dispatchInfrastructureFailure) {
      const epoch = currentTaskIngressEpochInTransaction(db, task.id)
      const round = infrastructureRoundInTransaction(db, task.id)
      const roundID = round?.id ?? task.id
      if (countInfrastructureFailureIngressesInTransaction(db, task.id, round) >= TASK_INFRASTRUCTURE_INGRESS_BUDGET) {
        // The failure stays recorded and visible; only the automatic retry
        // stops. Suppressing the wake is what makes the measure well-founded.
        const budgetArtifactID = recordTaskInfrastructureErrorInTransaction(db, {
          id: Identifier.deterministic("artifact", `task-control-infra-budget-v2\0${task.id}\0${roundID}`),
          taskID: task.id,
          component: "task-control",
          operation: "infrastructure-failure-budget-exhausted",
          reason:
            `Task request ${roundID} consumed its infrastructure-failure retry budget ` +
            `(${TASK_INFRASTRUCTURE_INGRESS_BUDGET}); further failures are recorded but no longer re-dispatched`,
          context: { epoch, roundID },
          now: Date.now(),
        })
        const authority = event.dispatchInfrastructureFailure.outcome.recovery_authority
        if (authority.occurrence_status === "occurrence_committed") {
          const suppression = recordDispatchBudgetSuppressionInTransaction(db, {
            taskID: task.id,
            dispatchLineageID: authority.dispatch_lineage_id,
            dispatchID: authority.dispatch_id,
            infrastructureSourceArtifactID: event.dispatchInfrastructureFailure.infrastructureFactID,
            executionEpoch: epoch,
            budgetArtifactID,
            now: Date.now(),
          })
          if (suppression.created) {
            const latest = latestTaskIngressInTransaction(db, task.id)!
            settleIdleTaskInTransaction(db, {
              taskID: task.id,
              ingressID: latest.id,
              dispositionID: suppression.id,
              now: Date.now(),
            })
          }
        }
        log.warn("suppressed an infrastructure-failure wake; request retry budget is spent", {
          roundID,
          taskID: task.id,
          epoch,
          suppressedInfrastructureFactID: event.dispatchInfrastructureFailure.infrastructureFactID,
        })
        return "suppressed_budget_exhausted"
      }
    }
    persistTaskRootIngressInTransaction(db, task, event, identity)
    return "accepted"
  }
  const accepted = Database.immediateTransaction(accept)
  if (accepted !== "accepted") return accepted
  await input.beforeAcceptedWake?.({ taskID: task.id, result: "accepted" })
  await reconcileTaskControlPlane(task.id)
  return "accepted"
}

/**
 * Re-scan one Task without accepting any new ingress.
 *
 * Answering an Interaction, for example, changes an existing ingress from
 * `waiting` to `ready` by appending a fact the reducer already reads — there is
 * nothing new to accept, only something new to observe. The scan is detached
 * because the caller (a Bus subscriber, an HTTP reply handler) must not block
 * on the Orchestrator Turn its own edge just enabled.
 */
/** Detach `run` from the caller's database owner and instance lease before letting it float.
 *
 * A background completion outlives the request that spawned it, but the
 * request's instance lease and post-commit database owner do not: retaining
 * either closed scope faults the independent scan on its next database access.
 * Re-entering acquires a fresh lease held exactly for the work's duration; a
 * project disposed in the meantime drops the work instead of faulting it. */
function runDetachedFromCallerLease(run: () => Promise<unknown>): Promise<unknown> {
  const directory = runtimeState().directory
  return Database.runOutsideContext(() => reenterActiveInstance({ directory, fn: run }))
}

export function requestTaskControlScanInBackground(taskID: string, operation: string): void {
  const completion = runDetachedFromCallerLease(() => reconcileTaskControlPlane(taskID))
    .then(() => undefined)
    .catch((error) => {
      log.error("background Task-control scan failed", { taskID, operation, error })
    })
    .finally(() => completionHooks.delete(completion))
  completionHooks.add(completion)
}

/** Acknowledge durable ingress, then request its existing project-owned scan.
 * HTTP and scheduler acceptance must not await the model Turn they enable. */
export async function dispatchPersistedTaskLoop(
  taskID: string,
  expectedWakeID: string,
): Promise<"accepted" | "ignored"> {
  if (!currentProjectOwnsTask(taskID)) return "ignored"
  const exists = Database.use((db) =>
    db
      .select({ id: EngineTaskRootIngressTable.id })
      .from(EngineTaskRootIngressTable)
      .where(and(eq(EngineTaskRootIngressTable.task_id, taskID), eq(EngineTaskRootIngressTable.id, expectedWakeID)))
      .get(),
  )
  if (!exists) throw new Error(`Task ${taskID} has no persisted ingress ${expectedWakeID}`)
  requestTaskControlScanInBackground(taskID, "persisted-ingress-accepted")
  return "accepted"
}

export function requireTaskCreationIngressID(taskID: string): string {
  const ingress = Database.use((db) =>
    db
      .select()
      .from(EngineTaskRootIngressTable)
      .where(
        and(
          eq(EngineTaskRootIngressTable.task_id, taskID),
          eq(EngineTaskRootIngressTable.source, "task"),
          eq(EngineTaskRootIngressTable.source_id, taskID),
        ),
      )
      .get(),
  )
  if (!ingress) throw new Error(`Task ${taskID} has no durable creation ingress`)
  return ingress.id
}

export function snapshotTaskControlReconciliationDirectories(): string[] {
  return [...activeProjectDirectories]
}

export function hasActiveTaskControlRuntime(directory: string): boolean {
  return activeProjectDirectories.has(Filesystem.resolve(directory))
}

export async function reconcileTaskControlAfterRuntimeRollback(directories: readonly string[]): Promise<void> {
  const failures: unknown[] = []
  for (const directory of directories) {
    try {
      await runWithInitializedIndependentProject({ directory, fn: () => reconcileTaskControlPlane() })
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, "Task-control rollback reconciliation failed")
}

export type TerminalAgentLifecycleDeliveryReconciliation =
  | "missing_lineage"
  | "missing_descriptor"
  | "missing_settlement"
  | "nonterminal"
  | "collection_pending"
  | "already_delivered"
  | "suppressed_budget_exhausted"
  | "delivered"

async function deliverReadyCollection(input: {
  taskID: string
  sessionID: string
  dispatchID: string
  source: DispatchCollectionWakeSource
  event: OrchestratorEvent
}): Promise<TerminalAgentLifecycleDeliveryReconciliation> {
  await beforeTerminalLifecycleDeliveryForTest?.({
    taskID: input.taskID,
    dispatchID: input.source.dispatchID,
    settlementArtifactID: input.source.settlement.artifactID,
  })
  const result = await dispatchTaskLoop({
    taskID: input.taskID,
    admitInTransaction: (db) =>
      dispatchCollectionWakeCandidateMatchesInTransaction(db, {
        taskID: input.taskID,
        sessionID: input.sessionID,
        dispatchID: input.dispatchID,
        source: input.source,
      }),
    event: input.event,
  })
  if (result === "suppressed_budget_exhausted") return "suppressed_budget_exhausted"
  return result === "ignored" ? "already_delivered" : "delivered"
}

export async function reconcileSettledDispatchDelivery(input: {
  taskID: string
  sessionID: string
  dispatchID: string
}): Promise<TerminalAgentLifecycleDeliveryReconciliation> {
  const lineage = findDispatchLineageByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })
  if (!lineage || lineage.payload.child_session_id !== input.sessionID) return "missing_lineage"
  const settlement = findDispatchSettlementByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })
  if (!settlement) return "missing_settlement"
  const collection = collectionDeliveryPlan(input)
  if (collection.kind === "pending") return "collection_pending"
  if (collection.kind === "delivered") return "already_delivered"
  if (collection.kind === "ready") {
    return deliverReadyCollection({ ...input, source: collection.source, event: collection.event })
  }
  const outcome = settlement.payload.outcome
  const infrastructureFactID =
    outcome.kind === "infrastructure_failure" ? outcome.infrastructure_error?.artifact_id : undefined
  if (outcome.kind === "infrastructure_failure" && !infrastructureFactID) {
    throw new Error(`Dispatch ${input.dispatchID} infrastructure settlement has no exact Artifact source`)
  }
  const sourceID = infrastructureFactID ?? settlement.artifactID
  const existed = Database.use((db) =>
    db
      .select({ id: EngineTaskRootIngressTable.id })
      .from(EngineTaskRootIngressTable)
      .where(
        and(
          eq(EngineTaskRootIngressTable.task_id, input.taskID),
          eq(EngineTaskRootIngressTable.source, "engine_artifact"),
          eq(EngineTaskRootIngressTable.source_id, sourceID),
        ),
      )
      .get(),
  )
  if (existed) return "already_delivered"
  await beforeDispatchSettlementDeliveryForTest?.({
    taskID: input.taskID,
    dispatchID: input.dispatchID,
    settlementArtifactID: settlement.artifactID,
  })
  const result = await dispatchTaskLoop({
    taskID: input.taskID,
    admitInTransaction: (db) => dispatchRecoveryCandidateExistsInTransaction(db, input),
    event:
      outcome.kind === "infrastructure_failure" && infrastructureFactID
        ? {
            note: `Accepted worker Session ${input.sessionID} failed ${outcome.operation}`,
            dispatchInfrastructureFailure: { infrastructureFactID, outcome },
          }
        : {
            note: `Dispatch ${input.dispatchID} settled without reaching the Orchestrator`,
            processRecovery: { recoveryFactID: settlement.artifactID },
          },
  })
  if (result === "suppressed_budget_exhausted") return "suppressed_budget_exhausted"
  return result === "ignored" ? "already_delivered" : "delivered"
}

export async function reconcileTerminalAgentLifecycleDelivery(input: {
  taskID: string
  sessionID: string
  dispatchID: string
}): Promise<TerminalAgentLifecycleDeliveryReconciliation> {
  const occurrence = readTaskWorkerTerminalOccurrence(input)
  if (occurrence.kind !== "terminal") return occurrence.kind
  const { lineage, descriptor, lifecycle, status: lifecycleStatus } = occurrence
  if (lifecycleStatus.reason === "error" || lifecycleStatus.reason === "aborted") {
    // Admit the member-level terminal settlement using the member predicate alone
    // (NOT collection readiness), avoiding a circular prerequisite when a sibling
    // has also terminated without yet committing its adapter settlement.
    const activeMember = Database.use(
      (db) =>
        dispatchRecoveryCandidatesInTransaction(db, {
          descriptors: [
            {
              taskID: input.taskID,
              sessionID: input.sessionID,
              dispatchID: input.dispatchID,
            },
          ],
        }).length === 1,
    )
    if (!activeMember) return "already_delivered"
    if (
      lifecycleStatus.reason === "aborted" &&
      isTargetedChildCancellationOrigin(lifecycleStatus.cancellation_origin, {
        taskID: input.taskID,
        sessionID: input.sessionID,
      })
    ) {
      const origin = lifecycleStatus.cancellation_origin
      const finalMessageID = lifecycleStatus.final_message_id
        ? requireTerminalLifecycleFinalMessageAuthority({
            lifecycleID: lifecycle.id,
            dispatchID: input.dispatchID,
            sessionID: input.sessionID,
            inputMessageID: descriptor.payload.messageAuthority.user_message_id,
            finalMessageID: lifecycleStatus.final_message_id,
          })
        : undefined
      settleDispatchOrReturnExisting({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        outcome: DispatchOutcome.cancelled({
          sessionID: input.sessionID,
          actor: origin.actor,
          source: origin.source,
          reason: origin.reason,
          requestID: origin.requestID,
          ...(finalMessageID ? { finalMessageID } : {}),
        }),
      })
    } else {
      const settlement = settleTerminalAgentLifecycleFailure({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        sessionID: input.sessionID,
        lineageArtifactID: lineage.artifactID,
        descriptor,
        lifecycle,
        lifecycleStatus: {
          type: "terminal",
          reason: lifecycleStatus.reason,
          ...(lifecycleStatus.error ? { error: lifecycleStatus.error } : {}),
          ...(lifecycleStatus.final_message_id ? { final_message_id: lifecycleStatus.final_message_id } : {}),
        },
      })
      const outcome = settlement.payload.outcome
      if (outcome.kind !== "infrastructure_failure" || !outcome.infrastructure_error) {
        throw new Error(
          `Terminal lifecycle ${lifecycle.id} failure conflicts with dispatch ${input.dispatchID} settlement ${outcome.kind}`,
        )
      }
      const infrastructureError = outcome.infrastructure_error
      const collection = collectionDeliveryPlan(input)
      if (collection.kind === "pending") return "collection_pending"
      if (collection.kind === "delivered") return "already_delivered"
      if (collection.kind === "ready") {
        return deliverReadyCollection({ ...input, source: collection.source, event: collection.event })
      }
      const existed = Database.use((db) =>
        db
          .select({ id: EngineTaskRootIngressTable.id })
          .from(EngineTaskRootIngressTable)
          .where(
            and(
              eq(EngineTaskRootIngressTable.task_id, input.taskID),
              eq(EngineTaskRootIngressTable.source, "engine_artifact"),
              eq(EngineTaskRootIngressTable.source_id, infrastructureError.artifact_id),
            ),
          )
          .get(),
      )
      if (existed) return "already_delivered"
      await beforeTerminalLifecycleDeliveryForTest?.({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        settlementArtifactID: settlement.artifactID,
      })
      const result = await dispatchTaskLoop({
        taskID: input.taskID,
        admitInTransaction: (db) =>
          dispatchRecoveryCandidateExistsInTransaction(db, {
            taskID: input.taskID,
            sessionID: input.sessionID,
            dispatchID: input.dispatchID,
          }),
        event: {
          note:
            `Worker Session ${input.sessionID} ended dispatch ${input.dispatchID} ` +
            `with lifecycle reason ${lifecycleStatus.reason}.`,
          dispatchInfrastructureFailure: {
            infrastructureFactID: infrastructureError.artifact_id,
            outcome,
          },
        },
      })
      if (result === "suppressed_budget_exhausted") return "suppressed_budget_exhausted"
      return result === "ignored" ? "already_delivered" : "delivered"
    }
  }
  if (!findDispatchSettlementByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })) {
    const finalMessageID = lifecycleStatus.final_message_id
    if (!finalMessageID) {
      throw new Error(
        `Terminal lifecycle ${lifecycle.id} for dispatch ${input.dispatchID} has no final_message_id authority`,
      )
    }
    requireTerminalLifecycleFinalMessageAuthority({
      lifecycleID: lifecycle.id,
      dispatchID: input.dispatchID,
      sessionID: input.sessionID,
      inputMessageID: descriptor.payload.messageAuthority.user_message_id,
      finalMessageID,
    })
    settleDispatchOrReturnExisting({
      taskID: input.taskID,
      dispatchID: input.dispatchID,
      outcome: DispatchOutcome.partial({
        sessionID: input.sessionID,
        finalMessageID,
        failedOperation: "recover_dispatch_domain_settlement",
      }),
    })
  }
  const settlement = findDispatchSettlementByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })
  if (!settlement) throw new Error(`Terminal lifecycle ${lifecycle.id} did not settle dispatch ${input.dispatchID}`)
  const collection = collectionDeliveryPlan(input)
  if (collection.kind === "pending") return "collection_pending"
  if (collection.kind === "delivered") return "already_delivered"
  if (collection.kind === "ready") {
    return deliverReadyCollection({ ...input, source: collection.source, event: collection.event })
  }
  const existed = Database.use((db) =>
    db
      .select({ id: EngineTaskRootIngressTable.id })
      .from(EngineTaskRootIngressTable)
      .where(
        and(
          eq(EngineTaskRootIngressTable.task_id, input.taskID),
          eq(EngineTaskRootIngressTable.source, "protocol_event"),
          eq(EngineTaskRootIngressTable.source_id, lifecycle.id),
        ),
      )
      .get(),
  )
  if (existed) return "already_delivered"
  await beforeTerminalLifecycleDeliveryForTest?.({
    taskID: input.taskID,
    dispatchID: input.dispatchID,
    settlementArtifactID: settlement.artifactID,
  })
  const result = await dispatchTaskLoop({
    taskID: input.taskID,
    admitInTransaction: (db) =>
      dispatchRecoveryCandidateExistsInTransaction(db, {
        taskID: input.taskID,
        sessionID: input.sessionID,
        dispatchID: input.dispatchID,
      }),
    event: {
      note: `Worker Session ${input.sessionID} completed dispatch ${input.dispatchID}.`,
      agentLifecycleDelivery: { eventID: lifecycle.id, sessionID: input.sessionID, dispatchID: input.dispatchID },
    },
  })
  return result === "ignored" ? "already_delivered" : "delivered"
}

export async function waitForIngressDeliveryHooksForTest(): Promise<void> {
  await Promise.all([...completionHooks])
}

export const TestHooks = {
  recordAbsorbingTaskRootIngressDisposition,
  ...ownerHooks,
  reconcileAbandonedDispatches(taskID: string) {
    return reconcileAbandonedDispatches(taskID)
  },
  taskRootLifecycleDispositionEvidence(input: Parameters<typeof taskRootLifecycleDispositionEvidence>[0]) {
    return taskRootLifecycleDispositionEvidence(input)
  },
  hasDispatchRecoveryCursor(taskID: string): boolean {
    return runtimeState().dispatchRecoveryCursors.has(taskID)
  },
  ...scanHooks,
  replaceBeforeDispatchSettlementDelivery(
    hook: (input: { taskID: string; dispatchID: string; settlementArtifactID: string }) => void | Promise<void>,
  ): Disposable {
    const prior = beforeDispatchSettlementDeliveryForTest
    beforeDispatchSettlementDeliveryForTest = hook
    return {
      [Symbol.dispose]() {
        beforeDispatchSettlementDeliveryForTest = prior
      },
    }
  },
  replaceBeforeTerminalLifecycleDelivery(
    hook: (input: { taskID: string; dispatchID: string; settlementArtifactID: string }) => void | Promise<void>,
  ): Disposable {
    const prior = beforeTerminalLifecycleDeliveryForTest
    beforeTerminalLifecycleDeliveryForTest = hook
    return {
      [Symbol.dispose]() {
        beforeTerminalLifecycleDeliveryForTest = prior
      },
    }
  },
  currentProjectFrontierSlice(cursor?: TaskControlProjectFrontierCursor) {
    return currentProjectFrontierSlice(cursor)
  },
  replaceOperatorGateWriter,
  replaceTerminalIngressDeliveryRuntime(value: string): Disposable {
    const prior = replaceRuntimeOccurrenceIDForTest(value)
    return {
      [Symbol.dispose]() {
        replaceRuntimeOccurrenceIDForTest(prior)
      },
    }
  },
  replaceTaskIngressRunner(input: { runner: TaskIngressRunner }): Disposable {
    const state = runtimeState()
    const prior = state.runnerOverrideForTest
    state.runnerOverrideForTest = input.runner
    return {
      [Symbol.dispose]() {
        state.runnerOverrideForTest = prior
      },
    }
  },
  ...timingHooks,
}

export {
  inspectTaskRootIngressContinuation,
  taskRootIngressContinuationFrontier,
  taskRootIngressDebugProjection,
} from "./task-root-ingress-queries"
