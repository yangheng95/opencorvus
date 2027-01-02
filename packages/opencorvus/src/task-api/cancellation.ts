import { projectExecution, sessionExecution } from "@/application/execution"
import { enqueueTaskNotice } from "@/channel/ingress/outbound"
import { randomUUID } from "node:crypto"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { PermissionAuthority } from "@/permission/authority"
import { ProtocolStore } from "@/protocol/store"
import { enqueueSchedulerMessageInTransaction } from "@/protocol/delivery"
import { signalSchedulerMessageDrain } from "@/protocol/scheduler-drain-signal"
import { EngineProtocol } from "@/engine/protocol"
import { Instance } from "@/project/instance"
import { runWithIndependentProjectIdentity, runWithProjectDeletionIdentity } from "@/project/independent-project-identity"
import { Project } from "@/project/project"
import { Ownership } from "@/engine/ownership"
import { Question } from "@/question"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, NotFoundError, and, asc, eq, sql } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Log } from "@/util/log"
import { EngineTaskTable, EngineTaskRootIngressTable } from "@/engine/engine.sql"
import {
  findPendingTaskStopWaveInTransaction,
  latestTaskIngressFrontierInTransaction,
  listTaskStopWavesInTransaction,
  taskIngressWithoutDisposition,
  taskStopCoversIngress,
} from "@/engine/task-stop-fence"
import {
  taskControlProjectFrontierSliceInTransaction,
  type TaskControlProjectFrontierCursor,
  recordTaskRootIngressDispositionInTransaction,
  taskActivationAuthority,
  observeTaskActivationSettlement,
} from "@/engine/task-root-ingress-disposition"
import { Event } from "@/engine/model"
import { requestTaskControlScanInBackground } from "@/engine/task-root-ingress-delivery"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { cachedRuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import {
  createExecutionCancellationOrigin,
  ExecutionCancellationError,
  type ExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { TaskCreatorMetadata } from "./task-creator"
import { assertSessionPromptSubtreeFinished } from "@/engine/cancellation-scope"
import { createTaskCancellationIncomplete } from "@/engine/cancellation-error"
import { taskStopRevision } from "@/engine/durable-activity"
import { TaskCancellationOrigin, parseTaskStopRequestEvent } from "@/engine/cancellation-origin"
import {
  findPendingTaskCancellationRequestEvent,
  pendingTaskCancellationProjection,
  settledTaskStopProjection,
} from "@/engine/cancellation-projection"
import {
  publishTaskAgentCancellationStatusesAfterSettlement,
  requestTaskAgentLifecycleCancellation,
} from "@/engine/task-agent-lifecycle"
import { createDecisionLog } from "@/decision-log"
import { FifoPermitPool, mapBounded } from "@/util/queue"
import { type TaskRow, taskDeletedInTransaction } from "@/engine/store"
import { requireExecutableTask } from "@/engine/task"
import {
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"
import { Identifier } from "@/id/id"
import { type CancelTaskOptions, type DestructiveTaskOptions } from "./contracts"

const log = Log.create({ service: "assistant" })

export async function awaitTaskRootIngressSettled(task: TaskRow, inactivityTimeoutMs: number, signal?: AbortSignal): Promise<void> {
  if (!task.session_id) return
  try {
    await SessionPromptState.waitForTaskRootIngressIdle(task.session_id, inactivityTimeoutMs, signal)
  } catch (cause) {
    throw createTaskCancellationIncomplete({
      taskID: task.id,
      handle: "Task root ingress settlement before destructive operation",
      cause,
    })
  }
}

export async function settleTaskSessionWork(
  task: TaskRow,
  input: {
    reason: string
    handle: string
    origin: Omit<ExecutionCancellationOrigin, "targetSessionID">
  },
  options?: DestructiveTaskOptions,
): Promise<string[]> {
  const lifecycle = await requestTaskAgentLifecycleCancellation({
    task,
    reason: input.reason,
    handle: input.handle,
    origin: input.origin,
  })
  await assertSessionPromptSubtreeFinished({
    sessions: lifecycle.cancelledSessions,
    failures: lifecycle.cancellationFailures,
    taskID: task.id,
    handle: input.handle,
    inactivityTimeoutMs: options?.promptSettleInactivityMs,
    projectDeletionAdmission: options?.projectDeletionAdmission,
    publishTerminalStatus: false,
  })
  return lifecycle.sessionIDs
}

/**
 * Per-call inactivity window for owned SessionPrompt cancellation during cancelTask.
 * A prompt controller that does not settle prevents truthful cancellation.
 * Expiry is fatal to cancellation success: callers surface
 * TaskCancellationIncompleteError instead of marking an executing Task cancelled.
 * Tests can override via CancelTaskOptions.
 */
const CANCEL_PROMPT_SETTLE_INACTIVITY_MS = 5_000

/**
 * Inactivity window for ingress and prompt settlement. Any observable ingress/session
 * activity renews the window; this is not a wall-clock cancellation deadline.
 */
export const CANCEL_INGRESS_SETTLE_INACTIVITY_MS = 60_000

type TaskCancellationOperation = {
  promise: Promise<boolean>
  requestEventID: Promise<string>
  options: CancelTaskOptions
}

const cancellationOperations = new Map<string, TaskCancellationOperation>()
const RECOVERY_CONCURRENCY = 4
const recoveryPermits = new Map<string, FifoPermitPool>()
const CANCELLATION_CONVERGENCE_LEASE_MS = 10_000
const CANCELLATION_CONVERGENCE_HEARTBEAT_MS = 2_000

type ClaimLifecycleLease = (
  db: Database.TxOrDb,
  input: { targetID: string; ownerOccurrenceID: string; now: number; leaseMilliseconds: number; leaseID: string },
) => string | undefined

export function createTaskCancellationService(claimLifecycleLease: ClaimLifecycleLease) {
  GlobalBus.registerEventAudienceResolver(Event.TaskStopRequested.type, (properties, ownerDirectory) => {
    const taskID = typeof properties.taskID === "string" ? properties.taskID.trim() : ""
    if (!taskID) return undefined
    return Database.use((db) => {
      const rows = db.all<{ directory: string | null }>(sql`
        WITH RECURSIVE lineage(id) AS (
          SELECT session_id FROM engine_task WHERE id = ${taskID} AND session_id IS NOT NULL
          UNION ALL
          SELECT s.id FROM session s JOIN lineage l ON s.parent_id = l.id
        )
        SELECT DISTINCT s.directory AS directory
        FROM session s
        JOIN lineage l ON s.id = l.id
        WHERE s.directory IS NOT NULL AND s.directory <> ${ownerDirectory}
      `)
      const dirs = rows.map((row) => row.directory).filter((dir): dir is string => Boolean(dir))
      return dirs.length > 0 ? dirs : undefined
    })
  })

  async function acquireCancellationConvergence(taskID: string, requestEventID: string, recovery = false) {
    // The durable lease guarantees some process eventually acquires, so waiting
    // forever only hides a stuck owner. Past this deadline the caller fails, the
    // control-plane scan paces the Task under backoff, and a later scan retries.
    const deadline = Date.now() + 3 * CANCELLATION_CONVERGENCE_LEASE_MS
    for (;;) {
      const claimed = Database.immediateTransaction((db) => {
        const pending = findPendingTaskStopWaveInTransaction(db, taskID)
        if (!pending || pending.requestEventID !== requestEventID) return undefined
        const activationID = Identifier.ascending("activity")
        const ownerOccurrenceID = `task-cancellation:${process.pid}:${randomUUID()}`
        const leaseID = claimLifecycleLease(db, {
          targetID: pending.requestEventID,
          ownerOccurrenceID,
          now: Date.now(),
          leaseMilliseconds: CANCELLATION_CONVERGENCE_LEASE_MS,
          leaseID: activationID,
        })
        if (!leaseID) return false
        return { activationID: leaseID, ownerOccurrenceID, requestEventID: pending.requestEventID }
      })
      if (claimed === undefined || (recovery && !claimed)) return undefined
      if (claimed) {
        const leaseFence = new AbortController()
        const renew = () => {
          if (leaseFence.signal.aborted) return
          try {
            renewControlLease({
              target: "lifecycle",
              targetID: claimed.requestEventID,
              leaseID: claimed.activationID,
              ownerOccurrenceID: claimed.ownerOccurrenceID,
              leaseMilliseconds: CANCELLATION_CONVERGENCE_LEASE_MS,
            })
          } catch (error) {
            leaseFence.abort(error)
          }
        }
        const heartbeat = setInterval(renew, CANCELLATION_CONVERGENCE_HEARTBEAT_MS)
        heartbeat.unref?.()
        return {
          signal: leaseFence.signal,
          assertActive() {
            leaseFence.signal.throwIfAborted()
            try {
              Database.use((db) =>
                assertControlLeaseInTransaction(db, {
                  target: "lifecycle",
                  targetID: claimed.requestEventID,
                  leaseID: claimed.activationID,
                  ownerOccurrenceID: claimed.ownerOccurrenceID,
                  now: Date.now(),
                }),
              )
            } catch (cause) {
              const error = new Error(`Task ${taskID} cancellation convergence owner lease is no longer authoritative`, {
                cause,
              })
              leaseFence.abort(error)
              throw error
            }
          },
          assertInTransaction(db: Database.TxOrDb) {
            leaseFence.signal.throwIfAborted()
            assertControlLeaseInTransaction(db, {
              target: "lifecycle",
              targetID: claimed.requestEventID,
              leaseID: claimed.activationID,
              ownerOccurrenceID: claimed.ownerOccurrenceID,
              now: Date.now(),
            })
          },
          close() {
            clearInterval(heartbeat)
            // This convergence is settled, so its owner is done. Holding the
            // activation until expiry is what makes the next cancellation wait
            // out the lease in a hundred-millisecond poll instead of taking it.
            // close() runs in a finally, so a handback failure must not replace
            // the path's own error — but one that silently did not take returns
            // the next cancellation to exactly that poll, so say so.
            const handback = releaseControlLeaseOnErrorPath({
              target: "lifecycle",
              targetID: claimed.requestEventID,
              leaseID: claimed.activationID,
              ownerOccurrenceID: claimed.ownerOccurrenceID,
              now: Date.now(),
            })
            if (!handback.released && !handback.error) {
              log.warn("task cancellation convergence lease was already gone at close", {
                taskID,
                requestEventID: claimed.requestEventID,
              })
            }
          },
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Task ${taskID} cancellation convergence is held by another owner that did not release within ` +
            `${3 * CANCELLATION_CONVERGENCE_LEASE_MS}ms`,
        )
      }
      await Bun.sleep(100)
    }
  }

  const stopRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const STOP_RETRY_DELAYS_MS = [500, 1500, 3000, 5000, 5000] as const

  function schedulePendingStopConvergenceRetry(taskID: string, directory: string, attempt = 0) {
    if (attempt >= STOP_RETRY_DELAYS_MS.length) return
    if (stopRetryTimers.has(taskID)) return
    const delayMs = STOP_RETRY_DELAYS_MS[attempt]!
    const timer = setTimeout(() => {
      stopRetryTimers.delete(taskID)
      void Instance.tryProvideActive({
        directory,
        fn: async () => {
          const pending = findPendingTaskCancellationRequestEvent(taskID)
          if (!pending) return
          try {
            await recoverStop(taskID, pending)
          } catch (retryError) {
            log.warn("pending Task stop convergence retry did not settle yet", {
              taskID,
              attempt: attempt + 1,
              error: retryError instanceof Error ? retryError.message : String(retryError),
            })
            if (findPendingTaskCancellationRequestEvent(taskID)) {
              schedulePendingStopConvergenceRetry(taskID, directory, attempt + 1)
            }
          }
        },
      }).catch(() => {})
    }, delayMs)
    timer.unref?.()
    stopRetryTimers.set(taskID, timer)
  }

  async function requestTaskCancellation(taskID: string, options: CancelTaskOptions) {
    requireTaskInCurrentProject(taskID)
    Database.transaction((db) => requireExecutableTask(db, taskID))
    const directory = Instance.directory
    const joined = startTaskCancellationOperation(taskID, options)
    void joined.promise.catch((error) => {
      log.error("accepted Task stop convergence failed", {
        taskID,
        error: error instanceof Error ? error.message : String(error),
        errorName: error instanceof Error ? error.name : undefined,
      })
      schedulePendingStopConvergenceRetry(taskID, directory, 0)
    })
    const requestEventID = await joined.requestEventID
    const pending = pendingTaskCancellationProjection(taskID)
    if (pending && pending.requestEventID === requestEventID) return pending
    const settled = Database.use((db) => {
      const wave = listTaskStopWavesInTransaction(db, taskID).find((w) => w.requestEventID === requestEventID)
      return wave?.settledEventID ? settledTaskStopProjection(taskID, wave.settledEventID) : undefined
    })
    if (settled) return settled
    await joined.promise
    const afterSettle = Database.use((db) => {
      const wave = listTaskStopWavesInTransaction(db, taskID).find((w) => w.requestEventID === requestEventID)
      return wave?.settledEventID ? settledTaskStopProjection(taskID, wave.settledEventID) : undefined
    })
    if (!afterSettle) {
      throw new Error(`Task ${taskID} stop wave ${requestEventID} did not produce a projection`)
    }
    return afterSettle
  }

  // A bootstrap stop can itself start heartbeat discovery. Both sources
  // must share physical capacity across directories of the same Project.
  async function recoverStop(taskID: string, pending: NonNullable<ReturnType<typeof findPendingTaskCancellationRequestEvent>>) {
    const project = JSON.stringify([Database.Path(), Instance.project.id])
    const permits = recoveryPermits.get(project) ?? new FifoPermitPool(RECOVERY_CONCURRENCY)
    recoveryPermits.set(project, permits)
    try {
      await permits.run(() => startTaskCancellationOperation(taskID, { origin: pending.request.origin }, pending.requested.id).promise)
    } finally {
      if (!permits.snapshot.active && !permits.snapshot.pending && recoveryPermits.get(project) === permits) {
        recoveryPermits.delete(project)
      }
    }
  }

  /**
   * Drive one Task's requested stop wave to convergence.
   *
   * Returns whether a pending stop request existed.
   */
  async function reconcilePendingTaskCancellation(taskID: string): Promise<boolean> {
    const pending = findPendingTaskCancellationRequestEvent(taskID)
    if (!pending) return false
    await recoverStop(taskID, pending)
    return true
  }

  async function reconcilePendingTaskCancellations() {
    const exhausted = { state: "exhausted" } as const
    let cursor: TaskControlProjectFrontierCursor | undefined = {
      connectionEpoch: Database.physicalConnectionEpoch(),
      ingress: exhausted, wait: exhausted, dispatch: exhausted, preparation: exhausted,
    }
    const result = {
      attempted: 0, settled: 0, ownedElsewhere: 0,
      failures: [] as { taskID: string; requestEventID: string; error: string }[],
    }
    do {
      const page = Database.transaction(db => {
        const slice = taskControlProjectFrontierSliceInTransaction(db, {
          projectID: Instance.project.id, cursor, perSourceLimit: 16,
        })
        const requests = slice.taskIDs.flatMap(taskID => {
          const pending = findPendingTaskCancellationRequestEvent(taskID)
          return pending ? [{ taskID, pending }] : []
        })
        return { requests, next: slice.next }
      })
      await mapBounded(page.requests, RECOVERY_CONCURRENCY, async ({ taskID, pending }) => {
        result.attempted++
        const requestEventID = pending.requested.id
        try {
          await recoverStop(taskID, pending)
          if (findPendingTaskCancellationRequestEvent(taskID)?.requested.id === requestEventID) result.ownedElsewhere++
          else result.settled++
        } catch (error) {
          const failure = { taskID, requestEventID, error: error instanceof Error ? error.message : String(error) }
          result.failures.push(failure)
          log.error("recovered Task stop convergence failed", failure)
        }
      })
      cursor = page.next
    } while (cursor)
    return result
  }

  function cancelTask(taskID: string, options: CancelTaskOptions): Promise<boolean> {
    return startTaskCancellationOperation(taskID, options).promise
  }

  function startTaskCancellationOperation(taskID: string, options: CancelTaskOptions, recoveryEventID?: string): TaskCancellationOperation {
    requireTaskInCurrentProject(taskID)
    const operationOptions = { ...options }
    const requestEventDeferred = Promise.withResolvers<string>()
    void requestEventDeferred.promise.catch(() => undefined)
    let waveKey: string | undefined
    const onRequestCommitted = (eventID: string) => {
      requestEventDeferred.resolve(eventID)
      const wave = Database.use(db => findPendingTaskStopWaveInTransaction(db, taskID))
      if (wave?.requestEventID !== eventID) return
      const key = JSON.stringify([taskID, eventID, wave.stoppedThroughEpoch, wave.stoppedThroughSequence])
      const existing = cancellationOperations.get(key)
      if (existing) {
        if (options.projectDeletionAdmission) existing.options.projectDeletionAdmission = options.projectDeletionAdmission
        return existing.promise
      }
      waveKey = key
      cancellationOperations.set(key, joined)
    }
    const authority = RuntimeExecutionSettlement.reserve("task_cancellation", `task-cancellation:${taskID}`)
    const operation = Promise.resolve().then(async () => {
      const task = requireTaskInCurrentProject(taskID)
      const project = Project.get(task.project_id)
      if (!project) throw new NotFoundError({ message: `Project not found: ${task.project_id}` })
      // Cleanup retains the owning Project; physical settlement still uses taskCwd.
      return operationOptions.projectDeletionAdmission
        ? runWithProjectDeletionIdentity({
            directory: project.worktree,
            projectDeletionAdmission: operationOptions.projectDeletionAdmission,
            fn: () => cancelTaskOnce(taskID, operationOptions, onRequestCommitted, recoveryEventID),
          })
        : runWithIndependentProjectIdentity({
            directory: project.worktree,
            fn: () => cancelTaskOnce(taskID, operationOptions, onRequestCommitted, recoveryEventID),
          })
    })
    void operation.catch(requestEventDeferred.reject)
    const joined: TaskCancellationOperation = {
      promise: operation,
      requestEventID: requestEventDeferred.promise,
      options: operationOptions,
    }
    authority.settleWith(operation)
    void operation
      .finally(() => {
        if (waveKey && cancellationOperations.get(waveKey) === joined) cancellationOperations.delete(waveKey)
      })
      .catch(() => undefined)
    return joined
  }

  async function cancelTaskOnce(
    taskID: string,
    options: CancelTaskOptions,
    onRequestCommitted: (eventID: string) => Promise<boolean> | undefined,
    recoveryEventID?: string,
  ): Promise<boolean> {
    const task = requireTaskInCurrentProject(taskID)
    if (!task.session_id) throw new Error(`Task ${taskID} has no root Session`)
    const origin = TaskCancellationOrigin.parse(options.origin)
    if (origin.sessionID) {
      await Session.assertLineageInProject({
        sessionID: origin.sessionID,
        projectID: task.project_id,
      })
    }
    let stopRequestedPub: Bus.Publication | undefined
    const explicitIdempotencyKey = options.idempotencyKey?.trim() || undefined
    const cancellationRequest = Database.immediateTransaction((db) => {
      const current = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
      if (!current || taskDeletedInTransaction(db, taskID)) {
        throw new NotFoundError({ message: `Task not found: ${taskID}` })
      }
      if (explicitIdempotencyKey) {
        const priorByKey = db
          .select({ id: ProtocolEventTable.id })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "task"),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, Event.TaskStopRequested.type),
              eq(ProtocolEventTable.correlation_id, explicitIdempotencyKey),
            ),
          )
          .orderBy(asc(ProtocolEventTable.seq))
          .limit(1)
          .get()
        if (priorByKey) {
          const priorEvent = ProtocolStore.requireEvent(priorByKey.id)
          const parsedPrior = parseTaskStopRequestEvent(taskID, priorEvent.id, priorEvent)
          const intentChanged =
            parsedPrior.origin.source !== origin.source ||
            parsedPrior.origin.surface !== origin.surface ||
            parsedPrior.origin.reason !== origin.reason
          if (intentChanged) {
            throw createTaskCancellationIncomplete({
              taskID,
              handle: "task.cancel",
              cause: `Cancellation request key "${explicitIdempotencyKey}" was already used with different stop intent.`,
            })
          }
          return priorEvent
        }
        const priorJoined = db
          .select({ id: ProtocolEventTable.id })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "task"),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, "task.stop.request.joined"),
              eq(ProtocolEventTable.correlation_id, explicitIdempotencyKey),
            ),
          )
          .orderBy(asc(ProtocolEventTable.seq))
          .limit(1)
          .get()
        if (priorJoined) {
          const joinedEvent = ProtocolStore.requireEvent(priorJoined.id)
          const joinedPayload = joinedEvent.payload as {
            canonicalEventID?: unknown
            source?: unknown
            surface?: unknown
            reason?: unknown
          }
          const intentChanged =
            joinedPayload?.source !== origin.source ||
            joinedPayload?.surface !== origin.surface ||
            joinedPayload?.reason !== origin.reason
          if (intentChanged) {
            throw createTaskCancellationIncomplete({
              taskID,
              handle: "task.cancel",
              cause: `Cancellation request key "${explicitIdempotencyKey}" was already used with different stop intent.`,
            })
          }
          if (typeof joinedPayload?.canonicalEventID === "string" && joinedPayload.canonicalEventID.length > 0) {
            return ProtocolStore.requireEvent(joinedPayload.canonicalEventID)
          }
        }
      }
      const existingPending = findPendingTaskStopWaveInTransaction(db, taskID)
      if (recoveryEventID && existingPending?.requestEventID !== recoveryEventID) {
        return ProtocolStore.requireEvent(recoveryEventID)
      }
      if (existingPending) {
        if (explicitIdempotencyKey) {
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.stop.request.joined",
            aggregate: "task",
            aggregate_id: taskID,
            session_id: origin.sessionID,
            source: origin.source,
            correlation_id: explicitIdempotencyKey,
            causation_id: existingPending.requestEventID,
            payload: {
              taskID,
              canonicalEventID: existingPending.requestEventID,
              source: origin.source,
              surface: origin.surface,
              reason: origin.reason,
            },
          })
        }
        return ProtocolStore.requireEvent(existingPending.requestEventID)
      }
      if (options.expectedStopRevision !== undefined && options.expectedStopRevision !== taskStopRevision(db, taskID)) {
        throw createTaskCancellationIncomplete({ taskID, handle: "task.cancel", cause: "Task execution changed since stop confirmation." })
      }
      const frontier = latestTaskIngressFrontierInTransaction(db, taskID)
      const payload = {
        taskID,
        stopped_through_epoch: frontier.epoch,
        stopped_through_sequence: frontier.sequence,
        actor: origin.actor,
        surface: origin.surface,
        reason: origin.reason,
        summary: `Stop requested: ${origin.reason}`,
        ...(origin.messageID ? { messageID: origin.messageID } : {}),
        ...(origin.toolCallID ? { toolCallID: origin.toolCallID } : {}),
        ...(origin.toolPartID ? { toolPartID: origin.toolPartID } : {}),
        ...(origin.missionID ? { missionID: origin.missionID } : {}),
      }
      const requested = EngineProtocol.emitInTransaction(Event.TaskStopRequested, payload, {
        source: origin.source,
        sessionID: origin.sessionID,
        correlationID: origin.requestID,
      })
      stopRequestedPub = Bus.publishOwnedInTransaction(Event.TaskStopRequested, payload)
      return requested
    })
    const stopDrainKey = `task-stop:${taskID}`
    if (stopRequestedPub) {
      Bus.trackPendingPublicationDrain(stopDrainKey, stopRequestedPub)
    }
    const joined = onRequestCommitted(cancellationRequest.id)
    if (joined) return joined
    await stopRequestedPub
    await Bus.waitForNamedPublicationDrain(stopDrainKey)
    const parsedCancellation = findPendingTaskCancellationRequestEvent(taskID)
    if (!parsedCancellation || parsedCancellation.requested.id !== cancellationRequest.id) {
      // Another process may have already settled this stop wave.
      return true
    }
    const cancellationOrigin = parsedCancellation.request.origin
    await projectExecution.get().cleanup()
    const executionCancellationOrigin = createExecutionCancellationOrigin({
      actor: cancellationOrigin.actor,
      source: cancellationOrigin.source,
      surface: cancellationOrigin.surface,
      requestID: cancellationOrigin.requestID,
      reason: cancellationOrigin.reason,
      taskID,
      ...(cancellationOrigin.missionID ? { missionID: cancellationOrigin.missionID } : {}),
      ...(cancellationOrigin.messageID ? { messageID: cancellationOrigin.messageID } : {}),
      ...(cancellationOrigin.toolCallID ? { toolCallID: cancellationOrigin.toolCallID } : {}),
      ...(cancellationOrigin.toolPartID ? { toolPartID: cancellationOrigin.toolPartID } : {}),
      causationEventID: cancellationRequest.id,
    })
    const convergenceOwner = await acquireCancellationConvergence(taskID, cancellationRequest.id, !!recoveryEventID)
    if (!convergenceOwner) return true
    const logConvergenceStage = (stage: string) =>
      log.info("Task stop convergence stage", {
        taskID,
        requestEventID: cancellationRequest.id,
        stage,
      })
    logConvergenceStage("owner_acquired")
    let destructiveScope: ReturnType<typeof SessionPromptState.beginRootSessionDestructiveScope> | undefined
    try {
      convergenceOwner.assertActive()
      destructiveScope = SessionPromptState.beginRootSessionDestructiveScope(
        task.session_id,
        executionCancellationOrigin,
      )
      const decisions = createDecisionLog(taskID)
      const promptSettleInactivityMs = options.promptSettleInactivityMs ?? CANCEL_PROMPT_SETTLE_INACTIVITY_MS
      const ingressSettleInactivityMs = options.ingressSettleInactivityMs ?? CANCEL_INGRESS_SETTLE_INACTIVITY_MS

      const onAbortFailure = (label: string, err: unknown, refs: Record<string, unknown>): never => {
        log.warn(`${label} failed during cancelTask`, {
          taskID,
          ...refs,
          error: err instanceof Error ? err.message : String(err),
        })
        decisions.append({
          phase: "cancel",
          key: "abort_failed",
          value: JSON.stringify({
            cancellationRequestEventID: cancellationRequest.id,
            label,
            ...refs,
            error: err instanceof Error ? err.message : String(err),
          }),
          reason: "session prompt or ingress settlement failed; stop wave was not settled.",
        })
        throw createTaskCancellationIncomplete({ taskID, handle: label, cause: err })
      }

      convergenceOwner.assertActive()
      const lifecycle = await requestTaskAgentLifecycleCancellation({
        task,
        reason: "task stopped",
        handle: "task-api.cancel-task",
        origin: executionCancellationOrigin,
        signal: convergenceOwner.signal,
      })
      logConvergenceStage("session_cancellation_requested")
      convergenceOwner.assertActive()
      // Unblock prompts waiting on pending questions or permissions before
      // awaiting prompt-owner exit, especially when project deletion has
      // closed ordinary re-entry and only projectDeletionAdmission can enter.
      await Question.cancelPendingForSessions({
        projectID: task.project_id,
        sessionIDs: lifecycle.sessionIDs,
        reason: cancellationOrigin.reason,
        projectDeletionAdmission: options.projectDeletionAdmission,
      })
      convergenceOwner.assertActive()
      await PermissionAuthority.cancelPendingForSessions(lifecycle.sessionIDs, cancellationOrigin.reason, "system", {
        projectDeletionAdmission: options.projectDeletionAdmission,
      })
      convergenceOwner.assertActive()
      await assertSessionPromptSubtreeFinished({
        sessions: lifecycle.cancelledSessions,
        failures: lifecycle.cancellationFailures,
        taskID,
        inactivityTimeoutMs: promptSettleInactivityMs,
        signal: convergenceOwner.signal,
        projectDeletionAdmission: () => options.projectDeletionAdmission,
        publishTerminalStatus: false,
      })
      logConvergenceStage("session_prompts_settled")
      convergenceOwner.assertActive()
      decisions.append({
        phase: "cancel",
        key: "physical_lifecycle_report",
        value: JSON.stringify({
          taskID,
          cancellationRequestEventID: cancellationRequest.id,
          sessionIDs: lifecycle.sessionIDs,
          promptCancellations: lifecycle.cancelledSessions.map((session) => session.id),
          cancellationFailures: lifecycle.cancellationFailures.map((error) =>
            error instanceof Error ? error.message : String(error),
          ),
        }),
        reason: "Task stop proved every task-owned physical prompt handle stopped before settling the stop wave.",
      })
      convergenceOwner.assertActive()
      logConvergenceStage("task_root_ingress_waiting")
      await SessionPromptState.waitForTaskRootIngressIdle(
        task.session_id,
        ingressSettleInactivityMs,
        convergenceOwner.signal,
      ).catch((err) => onAbortFailure("Task root ingress idle before stop settlement", err, {}))
      convergenceOwner.assertActive()
      await RuntimeExecutionSettlement.cancelAndWaitTaskActivations({
        taskID,
        reason: new ExecutionCancellationError({
          source: "session_prompt",
          sessionID: task.session_id,
          message: executionCancellationOrigin.reason,
          origin: executionCancellationOrigin,
        }),
        inactivityTimeoutMilliseconds: ingressSettleInactivityMs,
        signal: convergenceOwner.signal,
      }).catch((err) => onAbortFailure("Task control activation settlement before stop settlement", err, {}))
      logConvergenceStage("task_root_ingress_idle")
      convergenceOwner.assertActive()
      await Question.cancelPendingForSessions({
        projectID: task.project_id,
        sessionIDs: lifecycle.sessionIDs,
        reason: cancellationOrigin.reason,
        projectDeletionAdmission: options.projectDeletionAdmission,
      })
      convergenceOwner.assertActive()
      await PermissionAuthority.cancelPendingForSessions(lifecycle.sessionIDs, cancellationOrigin.reason, "system", {
        projectDeletionAdmission: options.projectDeletionAdmission,
      })
      convergenceOwner.assertActive()
      logConvergenceStage("permission_decisions_settled")

      const observe = cachedRuntimeProcessOccurrenceObserver()
      const activations = new Map<string, {
        authority: ReturnType<typeof taskActivationAuthority>
        proof: ReturnType<typeof observeTaskActivationSettlement>
      }>()
      const coveredIngresses = (db: Database.TxOrDb) => {
        const wave = findPendingTaskStopWaveInTransaction(db, taskID)
        if (!wave || wave.requestEventID !== cancellationRequest.id) return []
        return db.select().from(EngineTaskRootIngressTable)
          .where(and(eq(EngineTaskRootIngressTable.task_id, taskID), taskIngressWithoutDisposition()))
          .all().filter((row) => taskStopCoversIngress(wave, { executionEpoch: row.execution_epoch, sequence: row.sequence }))
      }
      for (const { id } of Database.use(coveredIngresses)) {
        try {
          const authority = Database.use((db) => taskActivationAuthority(db, id))
          const proof = observeTaskActivationSettlement(taskID, id, authority, observe)
          Database.use(proof.assertSettled)
          activations.set(id, { authority, proof })
        } catch (error) {
          onAbortFailure("Task root ingress physical owner settlement", error, { ingressID: id })
        }
      }

      // Close unfinished assistants and dead prompt owners left by a crashed
      // prior process before sealing TaskStopSettled and absorbing ingress
      // dispositions (otherwise startup scan skips terminal_inapplicable rows).
      for (const sessionID of lifecycle.sessionIDs) {
        convergenceOwner.assertActive()
        const observed = SessionPromptOwner.observeCurrent(sessionID)
        if (observed && observed.observation !== "dead_or_reused") continue
        const unfinishedIDs = SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)
        if (unfinishedIDs.length > 0) {
          const completedAt = Date.now()
          await sessionExecution.get().terminalize(
            sessionID,
            convergenceOwner.signal,
            unfinishedIDs.map((messageID) => ({ messageID, completedAt })),
            undefined,
            {
              cancelled: {
                reason: cancellationOrigin.reason,
                cancellation: createExecutionCancellationOrigin({
                  ...executionCancellationOrigin,
                  targetSessionID: sessionID,
                }),
              },
            },
          )
        }
        if (observed?.observation === "dead_or_reused") {
          Database.immediateTransaction((db) => {
            const current = SessionPromptOwner.currentInTransaction(db, sessionID)
            if (current && SessionPromptOwner.sameAuthority(current, observed.authority)) {
              SessionPromptOwner.releaseDeadInTransaction(db, { observed })
            }
          })
        }
      }

      convergenceOwner.assertActive()
      await publishTaskAgentCancellationStatusesAfterSettlement({
        task,
        reason: cancellationOrigin.reason,
        signal: convergenceOwner.signal,
        projectDeletionAdmission: options.projectDeletionAdmission,
      }).catch((err) => onAbortFailure("Task agent cancellation terminal lifecycle publication", err, {}))

      let stopSettledPub: Bus.Publication | undefined
      let releaseOwners: (() => Promise<void>) | undefined
      await ProcessSupervisor.withTaskCancellationBarrier(
        taskID,
        async () => {
          Database.immediateTransaction((db) => {
            convergenceOwner.assertInTransaction(db)
            const currentPending = findPendingTaskStopWaveInTransaction(db, taskID)
            if (!currentPending || currentPending.requestEventID !== cancellationRequest.id) return
            const persistedTask = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
            if (!persistedTask || taskDeletedInTransaction(db, taskID)) return
            const now = Date.now()
            const unsettledIngresses = coveredIngresses(db)
            for (const row of unsettledIngresses) {
              const observed = activations.get(row.id)
              if (!observed) throw new Error(`Unobserved Task root ingress ${row.id} during stop`)
              observed.proof.assertSettled(db)
              const lease = observed.authority?.lease
              if (lease) releaseControlLeaseInTransaction(db, {
                target: "task_root_ingress", targetID: row.id, leaseID: lease.id,
                ownerOccurrenceID: lease.owner_occurrence_id, now,
              })
            }
            const settledPayload = {
              taskID,
              stopped_through_epoch: currentPending.stoppedThroughEpoch,
              stopped_through_sequence: currentPending.stoppedThroughSequence,
              summary: "Task stopped",
              reason: cancellationOrigin.reason,
            }
            const settledEvent = EngineProtocol.emitInTransaction(Event.TaskStopSettled, settledPayload, {
              source: cancellationOrigin.source,
              sessionID: cancellationOrigin.sessionID,
              causationID: cancellationRequest.id,
              correlationID: cancellationOrigin.requestID,
              emittedAt: now,
            })
            enqueueTaskNotice(db, taskID, cancellationRequest.id, settledEvent.id, settledPayload.summary)
            stopSettledPub = Bus.publishOwnedInTransaction(Event.TaskStopSettled, settledPayload)

            for (const row of unsettledIngresses) {
              recordTaskRootIngressDispositionInTransaction(db, {
                taskID,
                ingressID: row.id,
                executionEpoch: row.execution_epoch,
                disposition: "terminal_inapplicable",
                evidenceIDs: [settledEvent.id],
                now,
              })
            }

            if (cancellationOrigin.source !== "mission.delete" && persistedTask.session_id) {
              const parsedCreator = TaskCreatorMetadata.safeParse(persistedTask.metadata)
              if (parsedCreator.success && parsedCreator.data.actor === "mission") {
                const creator = parsedCreator.data
                const missionSession = db
                  .select({ id: SessionTable.id })
                  .from(SessionTable)
                  .where(and(eq(SessionTable.id, creator.mission.session_id), sessionNotDeletedSql(SessionTable.id)))
                  .get()
                if (missionSession) {
                  enqueueSchedulerMessageInTransaction(db, {
                    invocationID: `task-stopped:${settledEvent.id}`,
                    kind: "notification",
                    source: {
                      kind: "task_scheduler",
                      project_id: persistedTask.project_id,
                      task_id: taskID,
                      root_session_id: persistedTask.session_id,
                    },
                    target: {
                      kind: "mission_scheduler",
                      project_id: persistedTask.project_id,
                      mission_id: creator.mission.id,
                      session_id: creator.mission.session_id,
                    },
                    subject: `Task ${taskID} stopped`,
                    sourceSettlementEventID: settledEvent.id,
                  })
                  Database.effect(() => signalSchedulerMessageDrain())
                }
              }
            }
            releaseOwners = Ownership.Worktree.captureTaskRelease({
              taskID, projectID: task.project_id, primaryWorktreeDir: Instance.project.worktree,
            })
          })
          await stopSettledPub
        },
        { signal: convergenceOwner.signal },
      )
      logConvergenceStage("stop_wave_settled")
      if (releaseOwners) {
        // Any follow-up ingress queued after the stop frontier while the wave
        // was stopping can now proceed immediately.
        requestTaskControlScanInBackground(taskID, "task.stop.settled")
        await releaseOwners()
      }
      return true
    } finally {
      try {
        destructiveScope?.close()
      } finally {
        convergenceOwner.close()
      }
    }
  }

  return { requestTaskCancellation, reconcilePendingTaskCancellation, reconcilePendingTaskCancellations, cancelTask }
}
