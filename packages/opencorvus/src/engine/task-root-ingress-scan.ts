import type { createDispatchRecovery } from "./abandoned-dispatch"
import { sessionExecution } from "@/application/execution"

import { type OrchestratorEvent } from "./orchestrator-event"
import { Instance } from "@/project/instance"
import {
  currentRuntimeOccurrenceID,
  cachedRuntimeProcessOccurrenceObserver,
  type RuntimeProcessOccurrenceObserver,
} from "@/runtime/process-occurrence"
import { RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "@/runtime/execution-settlement"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { Message } from "@/session/message"
import { settledUnfinishedToolQuestions } from "@/question/publication"
import { MessageTable, ProviderActivityRequestTable, ToolPartRequestTable } from "@/session/session.sql"
import { Database, and, eq, sql } from "@/storage/db"
import { IntentBundle } from "@/intent/bundle"
import { EngineInteractionRequestTable, EngineTaskRootIngressTable, EngineTaskTable } from "./engine.sql"
import { taskExecutionEligible, taskNotDeleted } from "./task-scope"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import {
  currentTaskIngressEpochInTransaction,
  findPendingTaskStopWaveInTransaction,
  isTaskStoppingInTransaction,
  listTaskStopWavesInTransaction,
  taskStopCoversIngress,
} from "./task-stop-fence"
import {
  acquireTaskRootIngressLease,
  isTaskRootActivationConsumedByOwnReplyInTransaction,
  renewTaskRootIngressLease,
  taskRootIngressFactsInTransaction,
} from "./task-root-fact-store"
import type { TaskRootIngressProjection, TaskRootIngressFacts } from "./task-root-ingress-reducer"
import {
  CANCELLATION_RECONCILE_WAKE_MS,
  classifyTaskRootIngressWake,
  reduceTaskRootIngressFacts,
  latestTaskRootIngressLease,
  taskRootIngressActivationConsumed,
} from "./task-root-ingress-reducer"
import {
  TASK_CONTROL_HEARTBEAT_MS,
  type TaskControlScanContext,
  type TaskControlScanResult,
} from "./task-control-driver"
import { isCheckpointBlocked } from "@/storage/db-pragmas"
import { TaskRootActivationSupersededError, TaskRootIngressIntegrityError } from "./task-root-ingress-integrity"
import { joinProcessLiveness } from "./process-liveness"
import {
  ControlLeaseFenceLostError,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
} from "./control-lease"
import { insertEngineInteractionRequest } from "./interaction-request"
import { listCurrentTaskWaitsInTransaction } from "./task-wait"
import {
  taskRootIngressDispositionInTransaction,
  taskRootIngressReconciliationPageInTransaction,
  taskActivationAuthority,
  observeTaskActivationSettlement,
  type TaskRootIngressFrontierCursor,
} from "./task-root-ingress-disposition"
import { persistTaskRootIngressInTransaction } from "./task-ingress-acceptance"
import { eventForIngress } from "./task-ingress-event"
import { readTaskRootIngressEvidence } from "./task-ingress-evidence"
import {
  log,
  surfaceUnconvergedTaskBoundary,
  surfaceOperatorGatedTaskRootIngress,
  recordAbsorbingTaskRootIngressDisposition,
} from "./task-root-disposition"

export const ACTIVITY_RECONCILIATION_ANSWER = "acknowledge_unknown"

export type TaskIngressRunResult = { finalMessageID?: string }
export type TaskIngressRunner = (input: {
  taskID: string
  event?: OrchestratorEvent
  signal?: AbortSignal
  wakeID?: string
  activationID?: string
  predecessorID?: string
}) => Promise<TaskIngressRunResult | void>

/** Drives one Task's requested cancellation to convergence. Injected because
 * the Task API owns cancellation and the engine may not depend on it. */
export type TaskCancellationReconciler = (taskID: string) => Promise<void>

export function ownerOccurrenceID(): string {
  return currentRuntimeOccurrenceID()
}

export function currentProjectOwnsTask(taskID: string, eligibility = taskExecutionEligible): boolean {
  return Database.use((db) => {
    const task = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.project_id, Instance.project.id), eq(EngineTaskTable.id, taskID), eligibility))
      .get()
    return Boolean(task)
  })
}
export function createIngressScanner(deps: {
  runner: () => TaskIngressRunner
  cancellationReconciler: () => TaskCancellationReconciler | undefined
  liveness: () => ReturnType<typeof joinProcessLiveness>
  reconcileAbandonedDispatches: ReturnType<typeof createDispatchRecovery>
  forgetCursor: (taskID: string) => void
  requestRescan: (taskID: string, operation: string) => void
}) {
  const { runner, cancellationReconciler, reconcileAbandonedDispatches } = deps
  const orchestratorRuntimeWaiters = new Set<string>()
  let leaseMilliseconds = 120_000
  let leaseRenewalMilliseconds = 40_000

  function deferWhileOrchestratorSessionOccupied(taskID: string): number | undefined {
    const rootSessionID = Database.use((db) =>
      db
        .select({ sessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, taskID))
        .get()?.sessionID,
    )
    if (!rootSessionID || !SessionRuntimeContractStore.isOccupied(rootSessionID)) return undefined
    if (!orchestratorRuntimeWaiters.has(taskID)) {
      orchestratorRuntimeWaiters.add(taskID)
      void SessionRuntimeContractStore.whenReleased(rootSessionID).finally(() => {
        orchestratorRuntimeWaiters.delete(taskID)
        deps.requestRescan(taskID, "orchestrator-runtime-released")
      })
    }
    return Date.now() + 250
  }

  let afterSourceReconciliationForTest: ((input: { taskID: string; pass: number }) => void | Promise<void>) | undefined
  let beforeTaskRootOwnerSettlementForTest:
    | ((input: { ingressID: string; activationID: string }) => void | Promise<void>)
    | undefined

  function ensureActivityReconciliationInteractions(
    taskID: string,
    ingressID: string,
    requestIDs: readonly string[],
    now: number,
  ): number {
    return Database.immediateTransaction((db) => {
      const task = db
        .select({ sessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, taskID))
        .get()
      if (!task?.sessionID) throw new Error(`Task ${taskID} has no root Session for activity reconciliation`)
      let created = 0
      for (const requestID of requestIDs) {
        const externalID = `task-root-activity-reconciliation-v1:${requestID}`
        const existing = db
          .select({ id: EngineInteractionRequestTable.id })
          .from(EngineInteractionRequestTable)
          .where(eq(EngineInteractionRequestTable.external_id, externalID))
          .get()
        if (existing) continue
        const tool = db
          .select({ assistantMessageID: ToolPartRequestTable.message_id })
          .from(ToolPartRequestTable)
          .where(eq(ToolPartRequestTable.id, requestID))
          .get()
        const provider = db
          .select({ assistantMessageID: ProviderActivityRequestTable.assistant_message_id })
          .from(ProviderActivityRequestTable)
          .where(eq(ProviderActivityRequestTable.id, requestID))
          .get()
        if (Boolean(tool) === Boolean(provider)) {
          throw new Error(`Task-root activity request ${requestID} has ambiguous or missing canonical storage`)
        }
        const assistantMessageID = tool?.assistantMessageID ?? provider!.assistantMessageID
        insertEngineInteractionRequest(db, {
          taskID,
          sessionID: task.sessionID,
          externalID,
          requestType: "question",
          title: "外部操作结果待确认",
          body: `外部操作 ${requestID} 已发出，但进程在结果收据落盘前中断。系统不会自动重放；确认后将以“结果未知”继续。`,
          payload: {
            activity_reconciliation: {
              ingress_id: ingressID,
              request_id: requestID,
              assistant_message_id: assistantMessageID,
            },
            questions: [
              {
                header: "结果确认",
                custom: false,
                question: "是否确认该外部操作的最终结果无法从权威来源确定，并允许会话以“结果未知”继续？",
                options: [
                  {
                    value: ACTIVITY_RECONCILIATION_ANSWER,
                    label: "确认结果未知",
                    description: "不会重放外部操作；保留未知结果事实并继续决策。",
                  },
                ],
              },
            ],
          },
          eventSource: "task-control.activity-reconciliation",
          eventSummary: "External activity outcome requires operator reconciliation",
          timeCreated: now,
        })
        created += 1
      }
      return created
    })
  }

  /** Observe the exact physical executor before settling its original activation
   * or admitting a successor. Expiry alone cannot end a live peer's effects. */
  async function recoverTaskRootActivationOwner(
    facts: TaskRootIngressFacts,
    now: number,
    terminal: boolean,
    observe: RuntimeProcessOccurrenceObserver = cachedRuntimeProcessOccurrenceObserver(),
  ): Promise<{ changed?: boolean; wakeAt?: number }> {
    const latest = latestTaskRootIngressLease(facts)
    if (!latest) return {}
    if (!terminal && taskRootIngressActivationConsumed(facts, latest.id)) return {}
    const local = latest.ownerOccurrenceID === ownerOccurrenceID()
    if (local && !latest.released && latest.expiresAt > now && !terminal) return {}
    const ingressID = facts.ingress.id
    const snapshot = Database.use((db) => {
      const current = taskActivationAuthority(db, ingressID)
      if (
        !current ||
        current.lease.id !== latest.id ||
        current.lease.expires_at !== latest.expiresAt ||
        current.lease.owner_occurrence_id !== latest.ownerOccurrenceID
      )
        return
      const task = db
        .select({ rootSessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, facts.ingress.taskID))
        .get()
      if (!task?.rootSessionID) throw new TaskRootIngressIntegrityError(ingressID, "Task has no root Session")
      return { ...current, rootSessionID: task.rootSessionID }
    })
    if (!snapshot) return { changed: true }
    const proof = observeTaskActivationSettlement(facts.ingress.taskID, ingressID, snapshot, observe)
    if (proof.status !== "settled") {
      log.warn("Task-root physical owner remains unresolved", {
        ingressID, activationID: latest.id, ownerOccurrenceID: latest.ownerOccurrenceID, observation: proof.status,
      })
      return {
        wakeAt:
          !latest.released && latest.expiresAt > now
            ? Math.min(latest.expiresAt, now + TASK_CONTROL_HEARTBEAT_MS)
            : now + TASK_CONTROL_HEARTBEAT_MS,
      }
    }
    const sameSnapshot = proof.matches
    if (beforeTaskRootOwnerSettlementForTest) {
      await beforeTaskRootOwnerSettlementForTest({ ingressID, activationID: latest.id })
    }
    if (!Database.immediateTransaction(sameSnapshot)) return { changed: true }
    const candidates = Database.use((db) =>
      db
        .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
        .from(MessageTable)
        .where(sql`json_extract(${MessageTable.data}, '$.activationID') = ${latest.id}`)
        .all()
        .flatMap((row) => {
          const assistant = Message.Assistant.parse({ ...row.data, id: row.id, sessionID: row.sessionID })
          return assistant.time.completed === undefined
            ? [{ sessionID: row.sessionID, messageID: row.id, completedAt: now }]
            : []
        }),
    )
    const bySession = new Map<string, typeof candidates>()
    for (const candidate of candidates) {
      bySession.set(candidate.sessionID, [...(bySession.get(candidate.sessionID) ?? []), candidate])
    }
    let terminalized = 0
    for (const [sessionID, messages] of bySession) {
      if (!terminal) {
        const messageIDs = new Set(messages.map((message) => message.messageID))
        const settledQuestions = Database.readSnapshot((db) =>
          settledUnfinishedToolQuestions(db, { projectID: Instance.project.id, sessionID }),
        ).filter((item) => messageIDs.has(item.messageID))
        for (const { request, terminal: questionTerminal } of settledQuestions) {
          if (questionTerminal.type === "question.abandoned") continue
          const outcome = await sessionExecution.get().resumeQuestion(request, questionTerminal)
          if (outcome === "resumed") terminalized += 1
        }
      }
      if (
        await sessionExecution.get().terminalize(
          sessionID,
          undefined,
          messages.map((message) => ({ messageID: message.messageID, completedAt: message.completedAt })),
          undefined,
          terminal
            ? { cancelled: { reason: "Task stopped or deleted before interrupted assistant completed" } }
            : undefined,
        )
      ) {
        terminalized += messages.length
      }
    }
    const settlement = Database.immediateTransaction((db) => {
      if (!sameSnapshot(db)) return { changed: true, released: false }
      const released = releaseControlLeaseInTransaction(db, {
        target: "task_root_ingress",
        targetID: ingressID,
        leaseID: snapshot.lease.id,
        ownerOccurrenceID: snapshot.lease.owner_occurrence_id,
        now: Date.now(),
      })
      return { changed: released, released }
    })
    const released = settlement.released
    if (terminalized || released) {
      log.warn("recovered Task-root activation after physical owner settlement", {
        taskID: facts.ingress.taskID,
        ingressID,
        activationID: latest.id,
        ownerOccurrenceID: latest.ownerOccurrenceID,
        evidence: local ? "local_execution_settled" : "process_dead_or_reused",
        terminalized,
        leaseReleased: released,
      })
    }
    return { changed: terminalized > 0 || settlement.changed }
  }

  type ActivationAttempt =
    | { activated: true }
    /** The exact projection that refused activation, for wake-instant pacing. */
    | { activated: false; projection: TaskRootIngressProjection }
    | { activated: false; cancelled: true }

  async function activate(input: { taskID: string; ingressID: string }): Promise<ActivationAttempt> {
    let reservation: RuntimeExecutionReservation | undefined
    let bound = false
    let activation: { id: string; ownerOccurrenceID: string } | undefined
    let ingress: typeof EngineTaskRootIngressTable.$inferSelect | undefined
    reservation = RuntimeExecutionSettlement.reserve(
      "task_control_activation",
      `task-control:${input.taskID}:${input.ingressID}`,
    )
    try {
      // Everything derived from immutable sources is computed before the lease
      // is taken. An integrity violation here is a durable `host_fault` value,
      // and reaching it after acquisition would burn one of only 4 activations
      // per ingress on every heartbeat.
      const faulted: ActivationAttempt = {
        activated: false,
        projection: { state: "host_fault", reason: "evidence_violation" },
      }
      let event: OrchestratorEvent
      const currentIngress = Database.use((db) =>
        db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.id, input.ingressID)).get(),
      )!
      ingress = currentIngress
      try {
        event = eventForIngress(currentIngress)
      } catch (error) {
        if (!(error instanceof TaskRootIngressIntegrityError)) throw error
        reservation.settle()
        return faulted
      }
      const ownerID = ownerOccurrenceID()
      const runTaskIngress = runner()
      const liveness = deps.liveness()
      const acquired = acquireTaskRootIngressLease({
        ingressID: input.ingressID,
        ownerOccurrenceID: ownerID,
        leaseMilliseconds,
        readEvidence: readTaskRootIngressEvidence,
        assertControlOwnerInTransaction: (db) => liveness.assertOwnedInTransaction(db, ownerID),
      })
      if (!acquired.acquired) {
        reservation.settle()
        // The acquisition transaction reread the facts; its projection is newer
        // than the one this caller reduced, so pacing must use it. A stale
        // `ready` would arm no timer at all and strand the Task.
        return { activated: false, projection: acquired.projection }
      }
      activation = { id: acquired.activationID, ownerOccurrenceID: ownerID }
      reservation.bindTaskActivation({ ...input, activationID: acquired.activationID, ownerOccurrenceID: ownerID })
      // The lease transaction may have applied this exact Mission input. Rebuild from its immutable outcome.
      event = eventForIngress(currentIngress)
      const operation = runTaskIngress({
        taskID: input.taskID,
        event,
        signal: reservation.signal,
        wakeID: currentIngress.id,
        activationID: acquired.activationID,
        predecessorID: acquired.predecessorID,
      })
      reservation.settleWith(operation)
      bound = true
      let renewalFailure: unknown
      // A busy writer can retry while this grant covers the next tick. A failed
      // ownership fence ends this physical activation even before local expiry.
      let currentExpiry = acquired.expiresAt
      const renewal = setInterval(() => {
        try {
          currentExpiry = renewTaskRootIngressLease({
            ingressID: currentIngress.id,
            activationID: acquired.activationID,
            ownerOccurrenceID: ownerID,
            leaseMilliseconds,
          })
        } catch (error) {
          if (
            error instanceof TaskRootActivationSupersededError &&
            Database.use((db) =>
              isTaskRootActivationConsumedByOwnReplyInTransaction(db, {
                ingressID: currentIngress.id,
                activationID: acquired.activationID,
              }),
            )
          ) {
            clearInterval(renewal)
            return
          }
          if (
            !(error instanceof ControlLeaseFenceLostError) &&
            isCheckpointBlocked(error) &&
            Date.now() + leaseRenewalMilliseconds < currentExpiry
          ) {
            log.warn("Task-root lease renewal failed; retrying before expiry", {
              taskID: input.taskID,
              ingressID: currentIngress.id,
              activationID: acquired.activationID,
              expiresAt: currentExpiry,
              error,
            })
            return
          }
          clearInterval(renewal)
          renewalFailure = error
          reservation?.cancel(error)
        }
      }, leaseRenewalMilliseconds)
      ;(renewal as { unref?: () => void }).unref?.()
      try {
        await operation
      } finally {
        clearInterval(renewal)
      }
      if (renewalFailure) throw renewalFailure
      // If the activation settled a durable terminal disposition (such as a
      // runtime exhaustion) without throwing, release the physical lease now so
      // diagnostic readers never observe a stale live grant.
      if (
        activation &&
        Database.use((db) =>
          Boolean(taskRootIngressDispositionInTransaction(db, { taskID: input.taskID, ingressID: input.ingressID })),
        )
      ) {
        releaseControlLeaseOnErrorPath({
          target: "task_root_ingress",
          targetID: input.ingressID,
          leaseID: activation.id,
          ownerOccurrenceID: activation.ownerOccurrenceID,
          now: Date.now(),
        })
      }
      return { activated: true }
    } catch (error) {
      if (activation) {
        releaseControlLeaseOnErrorPath({
          target: "task_root_ingress",
          targetID: input.ingressID,
          leaseID: activation.id,
          ownerOccurrenceID: activation.ownerOccurrenceID,
          now: Date.now(),
        })
      }
      if (!bound) reservation.settle()
      if (isExecutionCancellationError(error)) {
        const matchesPersistedStop = Database.use((db) => {
          const waves = listTaskStopWavesInTransaction(db, input.taskID)
          const causationEventID = error.origin.causationEventID
          return waves.some(
            (wave) =>
              (causationEventID !== undefined && wave.requestEventID === causationEventID) ||
              (ingress !== undefined &&
                taskStopCoversIngress(wave, {
                  executionEpoch: ingress.execution_epoch,
                  sequence: ingress.sequence,
                })),
          )
        })
        if (matchesPersistedStop) {
          return { activated: false as const, cancelled: true as const }
        }
      }
      throw error
    }
  }

  /**
   * Bound on ingress steps inside one scan. Every `continue` below must be
   * justified by a strictly decreasing well-founded measure — an abandoned
   * assistant terminalized, a reconciliation Interaction created, an activation
   * consumed against its immutable budget. The bound is a guard against a
   * measure that stops decreasing: exceeding it paces the Task on a timer
   * instead of spinning the reconciler hot.
   */
  const MAX_INGRESS_STEPS_PER_SCAN = 32

  /**
   * One pass of the project-partitioned recovery/activation algorithm for one
   * Task. The epoch ingress list is re-read on every pass, so an ingress
   * accepted while this Task was blocked in a long activation is visible to the
   * next pass; the driver guarantees that pass exists.
   */
  async function scanTaskControlPlane(
    taskID: string,
    context: TaskControlScanContext = { pass: 0 },
  ): Promise<TaskControlScanResult> {
    if (!currentProjectOwnsTask(taskID, taskNotDeleted)) {
      // Task retention is also the lifetime boundary of its process-local page
      // state. A deletion between descriptor pages has no future Project source
      // wake, so leaving this cursor behind would leak one entry per deleted
      // Task for the lifetime of the Project Instance.
      deps.forgetCursor(taskID)
      return { activated: 0 }
    }
    let pendingStop = Database.use((db) => findPendingTaskStopWaveInTransaction(db, taskID))
    if (pendingStop) {
      const reconcile = cancellationReconciler()
      if (reconcile) await reconcile(taskID)
      pendingStop = Database.use((db) => findPendingTaskStopWaveInTransaction(db, taskID))
      if (pendingStop) {
        if (!reconcile) {
          surfaceUnconvergedTaskBoundary({
            taskID,
            epoch: pendingStop.stoppedThroughEpoch,
            status: "cancelling",
            now: Date.now(),
          })
        }
        return { activated: 0, wakeAt: Date.now() + CANCELLATION_RECONCILE_WAKE_MS }
      }
      // After a stop wave settles, continue scanning immediately so any queued
      // follow-up ingress accepted past the stop wave's sequence activates now.
    }
    const directory = Instance.directory
    return (
      (await Database.runOutsideContext(() =>
        Instance.tryProvideActive({
          directory,
          fn: () => scanTaskRuntimeControlPlane(taskID, context),
        }),
      )) ?? { activated: 0, noProgress: true }
    )
  }

  async function scanTaskRuntimeControlPlane(
    taskID: string,
    context: TaskControlScanContext,
  ): Promise<TaskControlScanResult> {
    if (!currentProjectOwnsTask(taskID)) return { activated: 0 }
    if (Database.use((db) => isTaskStoppingInTransaction(db, taskID))) {
      return { activated: 0, wakeAt: Date.now() + CANCELLATION_RECONCILE_WAKE_MS }
    }
    await IntentBundle.ensure(taskID)
    const { epoch, taskWaitWakeAt } = Database.immediateTransaction((db) => {
      const epoch = currentTaskIngressEpochInTransaction(db, taskID)
      const now = Date.now()
      const [wait] = listCurrentTaskWaitsInTransaction(db, { taskID, executionEpoch: epoch, now, limit: 1 })
      if (!wait || wait.status === "scheduled") return { epoch, taskWaitWakeAt: wait?.dueAt }
      const task = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
      if (task) {
        // Acceptance settles every outstanding wait in this epoch atomically.
        persistTaskRootIngressInTransaction(
          db,
          task,
          {
            note: `Task wait ${wait.id} became due`,
            taskWaitWake: { jobID: wait.id, fireID: wait.id, dueAt: wait.dueAt },
          },
          { waitJobID: wait.id },
          now,
        )
      }
      return { epoch, taskWaitWakeAt: undefined }
    })
    // Worker completion is delivered by an in-process callback owned by the
    // dispatching runtime. That owner can vanish (crash, kill, OOM) after the
    // dispatch decision resolved its ingress, leaving the Task with an empty
    // ready set and no pending timer — a permanent stall no ingress projection
    // can see. Settling abandoned dispatches is therefore part of every scan,
    // once per driver revision. A source request can coalesce after a prior pass
    // crossed this boundary; every following pass must therefore read its fixed
    // descriptor page before the provisional Project cursor may be considered
    // consumed.
    const dispatchRecovery = await reconcileAbandonedDispatches(taskID)
    await afterSourceReconciliationForTest?.({ taskID, pass: context.pass })
    const recovered = dispatchRecovery.recovered
    let activated = 0
    let after: TaskRootIngressFrontierCursor | undefined
    for (;;) {
      const page = Database.use((db) =>
        taskRootIngressReconciliationPageInTransaction(db, {
          taskID,
          executionEpoch: epoch,
          ...(after ? { after } : {}),
          limit: 32,
        }),
      )
      if (page.scannedCount === 0) break
      for (const ingress of page.ingresses) {
        let stopTask = false
        let wakeAt: number | undefined
        let noProgress = false
        /**
         * Classify where this ingress comes to rest and honour the obligation that
         * class carries: a finite wake is returned for the driver to arm, and an
         * operator gate that only an infrastructure fact can express is surfaced
         * durably. Every arm is covered by construction, so no state can rest with
         * neither a timer nor a trace.
         */
        const settle = (projection: TaskRootIngressProjection, absoluteDeadline: number | undefined) => {
          const classification = classifyTaskRootIngressWake(projection, absoluteDeadline, Date.now())
          if (classification.class === "finite_wake") return classification.wakeAt
          if (classification.class === "operator_gated" && classification.surface === "infrastructure_fact") {
            const surfaced = surfaceOperatorGatedTaskRootIngress({
              taskID,
              ingressID: ingress.id,
              projection,
              now: Date.now(),
            })
            if (!surfaced) return Date.now() + 1_000
          }
          // `interaction` gates are already surfaced by their pending Interaction
          // row, and `fifo_deferred`/`absorbing` owe nothing.
          return undefined
        }
        for (let step = 0; ; step += 1) {
          const now = Date.now()
          if (step >= MAX_INGRESS_STEPS_PER_SCAN) {
            log.warn("Task-root ingress made no reducible progress within one scan", { taskID, ingressID: ingress.id })
            noProgress = true
            stopTask = true
            break
          }
          const facts = Database.transaction((db) =>
            taskRootIngressFactsInTransaction(db, ingress.id, readTaskRootIngressEvidence),
          )
          const projection = reduceTaskRootIngressFacts(facts, now)
          if (!["resolved", "input_rejected", "operator_abandoned", "host_fault"].includes(projection.state)) {
            const ownership = await recoverTaskRootActivationOwner(facts, now, projection.state === "terminal_inapplicable")
            if (ownership.changed) continue
            if (ownership.wakeAt !== undefined) {
              wakeAt = ownership.wakeAt
              stopTask = true
              break
            }
          }
          if (projection.state === "operator_abandoned") break
          if (
            projection.state === "resolved" ||
            projection.state === "terminal_inapplicable" ||
            projection.state === "input_rejected"
          ) {
            if (projection.state === "resolved") {
              const occupiedWakeAt = deferWhileOrchestratorSessionOccupied(taskID)
              if (occupiedWakeAt !== undefined) {
                wakeAt = occupiedWakeAt
                stopTask = true
                break
              }
            }
            recordAbsorbingTaskRootIngressDisposition({
              taskID,
              ingressID: ingress.id,
              expected: projection,
              now,
            })
            break
          }
          if (projection.state === "exhausted" || projection.state === "host_fault") {
            // A persisted gate releases the FIFO. Failed publication keeps this
            // ingress at the head and competes with all earlier wake deadlines.
            if (surfaceOperatorGatedTaskRootIngress({ taskID, ingressID: ingress.id, projection, now })) break
            wakeAt = Date.now() + 1_000
            stopTask = true
            break
          }
          if (projection.state === "reconcile_required") {
            const settledQuestions = Database.readSnapshot((db) => {
              const targetMessages = new Set(
                facts.activityRequests
                  .filter((request) => projection.requestIDs.includes(request.id))
                  .map((request) => request.assistantMessageID),
              )
              if (targetMessages.size === 0) return []
              return settledUnfinishedToolQuestions(db, { projectID: Instance.project.id }).filter((item) =>
                targetMessages.has(item.messageID),
              )
            })
            if (settledQuestions.length > 0) {
              let settledAny = false
              for (const { request, terminal: questionTerminal } of settledQuestions) {
                if (questionTerminal.type === "question.abandoned") continue
                const outcome = await sessionExecution.get().resumeQuestion(request, questionTerminal)
                if (outcome === "resumed") settledAny = true
              }
              if (settledAny) continue
            }
            if (ensureActivityReconciliationInteractions(taskID, ingress.id, projection.requestIDs, now) > 0) continue
            wakeAt = settle(projection, facts.policy.absoluteDeadline)
            stopTask = true
            break
          }
          if (projection.state === "ready") {
            const occupiedWakeAt = deferWhileOrchestratorSessionOccupied(taskID)
            if (occupiedWakeAt !== undefined) {
              wakeAt = occupiedWakeAt
              stopTask = true
              break
            }
            const attempt = await activate({ taskID, ingressID: ingress.id })
            if (attempt.activated) {
              activated += 1
              continue
            }
            if ("cancelled" in attempt) {
              if (Database.use((db) => Boolean(findPendingTaskStopWaveInTransaction(db, taskID)))) {
                wakeAt = Date.now() + CANCELLATION_RECONCILE_WAKE_MS
              }
              stopTask = true
              break
            }
            if (attempt.projection.state === "operator_abandoned") break
            if (attempt.projection.state === "input_rejected") continue
            // Pace on what the acquisition actually saw, never on the stale
            // `ready` that led here.
            wakeAt = settle(attempt.projection, facts.policy.absoluteDeadline)
            stopTask = true
            break
          }
          wakeAt = settle(projection, facts.policy.absoluteDeadline)
          stopTask = true
          break
        }
        if (stopTask) {
          const dispatchRecoveryWakeAt = dispatchRecovery.hasMore
            ? Math.min(dispatchRecovery.wakeAt ?? Number.POSITIVE_INFINITY, Date.now() + 25)
            : dispatchRecovery.wakeAt
          return {
            activated: activated + recovered,
            ...(wakeAt === undefined && taskWaitWakeAt === undefined && dispatchRecoveryWakeAt === undefined
              ? {}
              : {
                  wakeAt: Math.min(
                    wakeAt ?? Number.POSITIVE_INFINITY,
                    taskWaitWakeAt ?? Number.POSITIVE_INFINITY,
                    dispatchRecoveryWakeAt ?? Number.POSITIVE_INFINITY,
                  ),
                }),
            ...(noProgress ? { noProgress: true } : {}),
            ...(!dispatchRecovery.hasMore && dispatchRecovery.retryRequired ? { noProgress: true } : {}),
          }
        }
      }
      if (!page.next) break
      after = page.next
    }
    return {
      activated: activated + recovered,
      ...(taskWaitWakeAt === undefined && !dispatchRecovery.hasMore && dispatchRecovery.wakeAt === undefined
        ? {}
        : {
            wakeAt: Math.min(
              taskWaitWakeAt ?? Number.POSITIVE_INFINITY,
              dispatchRecovery.wakeAt ?? Number.POSITIVE_INFINITY,
              dispatchRecovery.hasMore ? Date.now() + 25 : Number.POSITIVE_INFINITY,
            ),
          }),
      ...(!dispatchRecovery.hasMore && dispatchRecovery.retryRequired ? { noProgress: true } : {}),
    }
  }
  return {
    scanTaskControlPlane,
    ownerHooks: {
      recoverTaskRootActivationOwner(ingressID: string, now: number, observe?: RuntimeProcessOccurrenceObserver) {
        const facts = Database.transaction((db) =>
          taskRootIngressFactsInTransaction(db, ingressID, readTaskRootIngressEvidence),
        )
        return recoverTaskRootActivationOwner(facts, now, reduceTaskRootIngressFacts(facts, now).state === "terminal_inapplicable", observe)
      },
      replaceBeforeTaskRootOwnerSettlement(
        hook: (input: { ingressID: string; activationID: string }) => void | Promise<void>,
      ): Disposable {
        const prior = beforeTaskRootOwnerSettlementForTest
        beforeTaskRootOwnerSettlementForTest = hook
        return {
          [Symbol.dispose]() {
            beforeTaskRootOwnerSettlementForTest = prior
          },
        }
      },
    },
    scanHooks: {
      scanTaskControlPlane(taskID: string, context: TaskControlScanContext) {
        return scanTaskControlPlane(taskID, context)
      },
      replaceAfterSourceReconciliation(
        hook: (input: { taskID: string; pass: number }) => void | Promise<void>,
      ): Disposable {
        const prior = afterSourceReconciliationForTest
        afterSourceReconciliationForTest = hook
        return {
          [Symbol.dispose]() {
            afterSourceReconciliationForTest = prior
          },
        }
      },
    },
    timingHooks: {
      replaceLeaseTiming(input: { leaseMilliseconds: number; renewalMilliseconds: number }): Disposable {
        if (
          !Number.isSafeInteger(input.leaseMilliseconds) ||
          input.leaseMilliseconds <= 0 ||
          !Number.isSafeInteger(input.renewalMilliseconds) ||
          input.renewalMilliseconds <= 0 ||
          input.renewalMilliseconds >= input.leaseMilliseconds
        ) {
          throw new Error("Task-control lease test timing requires positive renewal shorter than the lease")
        }
        const priorLease = leaseMilliseconds
        const priorRenewal = leaseRenewalMilliseconds
        leaseMilliseconds = input.leaseMilliseconds
        leaseRenewalMilliseconds = input.renewalMilliseconds
        return {
          [Symbol.dispose]() {
            leaseMilliseconds = priorLease
            leaseRenewalMilliseconds = priorRenewal
          },
        }
      },
    },
  }
}
