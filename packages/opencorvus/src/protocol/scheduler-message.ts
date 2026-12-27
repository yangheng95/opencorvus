import { createHash, randomUUID } from "node:crypto"
import { Database, DatabaseEffectAdmissionClosedError } from "@/storage/db"
import { Instance, InstanceProcessAdmissionClosedError, runInstanceBackgroundWork } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Project } from "@/project/project"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Scheduler } from "@/scheduler"
import { TaskExecutionIneligibleError } from "@/engine/task"
import { TaskDeletedError } from "@/engine/store"
import type { SessionWake } from "@/session/wake"
import type { EngineService } from "@/task-api"
import { ProtocolStore } from "./store"
import {
  assertSchedulerTargetOccurrenceAvailableInTransaction,
  claimNextSchedulerDelivery,
  deadLetterSchedulerDelivery,
  decodeSchedulerEndpoint,
  encodeSchedulerEndpoint,
  enqueueSchedulerMessageInTransaction,
  listPendingSchedulerProjectIDs, listPendingSchedulerRecipientIDs, listUnansweredSchedulerSessionWakes,
  nextSchedulerDeliveryDueAt,
  renderSchedulerParticipantMessage,
  requireSchedulerDelivery,
  rescheduleSchedulerDelivery,
  schedulerSessionWakeNeedsRecovery,
  assertMissionSchedulerOccurrenceAdmission,
  missionSchedulerOccurrenceDispositionForEnvelope,
  schedulerTargetOccurrenceIdentity,
  schedulerSourceBodyInTransaction,
  SchedulerMessageConflictError,
  MissionSchedulerOccurrenceClosedError,
  settleSchedulerDeliveryInTransaction,
  type SchedulerDeliveryReceipt,
} from "./delivery"
import { SchedulerEndpoint, SchedulerMessagePayload, type SchedulerMessageKind } from "./schema"
import { installSchedulerMessageDrainSignal, signalSchedulerMessageDrain } from "./scheduler-drain-signal"
import { RuntimeExecutionAdmissionClosedError } from "@/runtime/execution-settlement"
import {
  admitMissionExecutionWake, MissionExecutionClosingError, MissionExecutionWakeClosedError,
} from "@/mission/execution-closure"
import { requireMissionSession } from "@/mission/session"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { globalExecutionCapacity } from "@/runtime/execution-capacity"
import {
  createMessageFrontier, DELIVERY_LEASE_MS, MAX_DELIVERY_ATTEMPTS, DELIVERY_POLL_INTERVAL_MS, deliveryRetryDelay, log,
} from "./scheduler-message-frontier"

const drainState = createInstanceState(
  () => ({
    lifecycle: new AbortController(),
    drain: undefined as Promise<void> | undefined,
    changed: Promise.withResolvers<void>(),
    revision: 0,
  }),
  async (state) => {
    state.lifecycle.abort(new InstanceProcessAdmissionClosedError())
    state.changed.resolve()
    await state.drain?.catch(() => undefined)
  },
  "scheduler-message-delivery",
)
let beforeMissionMaterializationForTest: (() => void | Promise<void>) | undefined
type TaskMaterializationHook = (input: { inboxID: string; signal?: AbortSignal }) => void | Promise<void>
let beforeTaskMaterializationForTest: TaskMaterializationHook | undefined
let beforeProjectDrainForTest: (() => void | Promise<void>) | undefined
let beforeGlobalPollForTest: (() => void | Promise<void>) | undefined
let signalDrainFailureReportForTest: ((error: unknown) => void) | undefined
type TaskDeliveryMaterializer = typeof EngineService.materializeClaimedSchedulerMessageToTask
type SessionWakePort = Pick<typeof SessionWake, "resumePersistedWakeWithReceipt" | "wakeWithReceipt">
let taskDeliveryMaterializer: TaskDeliveryMaterializer | undefined
let sessionWake: SessionWakePort | undefined

function requireTaskDeliveryMaterializer(): TaskDeliveryMaterializer {
  if (!taskDeliveryMaterializer) {
    throw new Error("Scheduler Message Task delivery materializer is not bound by Project bootstrap.")
  }
  return taskDeliveryMaterializer
}

function requireSessionWake(): SessionWakePort {
  if (!sessionWake) throw new Error("Scheduler Message Session wake port is not bound by Project bootstrap.")
  return sessionWake
}

function sameEndpoint(left: SchedulerEndpoint, right: SchedulerEndpoint) {
  return encodeSchedulerEndpoint(left) === encodeSchedulerEndpoint(right)
}

export async function sendSchedulerMessage(input: {
  invocationID: string
  kind: SchedulerMessageKind
  source: SchedulerEndpoint
  target?: SchedulerEndpoint
  replyTo?: string
  subject: string
  sourceMessageID?: string
  sourcePartID?: string
  sourceSettlementEventID?: string
}): Promise<SchedulerDeliveryReceipt> {
  const source = SchedulerEndpoint.parse(input.source)
  let target: SchedulerEndpoint
  let correlationID: string
  let threadID: string
  if (input.kind === "reply") {
    if (!input.replyTo) throw new Error(`scheduler_message reply requires reply_to.`)
    const request = ProtocolStore.requireEvent(input.replyTo)
    if (request.type !== "scheduler.message" || request.kind !== "command" || !request.target) {
      throw new Error(`scheduler_message reply_to ${input.replyTo} is not a scheduler request.`)
    }
    const requestPayload = SchedulerMessagePayload.parse(request.payload)
    if (requestPayload.message_kind !== "request") {
      throw new Error(`scheduler_message reply_to ${input.replyTo} is not a request.`)
    }
    const requestTarget = decodeSchedulerEndpoint(request.target)
    if (!sameEndpoint(requestTarget, source)) {
      throw new Error(`scheduler_message source is not the target of request ${input.replyTo}.`)
    }
    target = decodeSchedulerEndpoint(request.source)
    if (input.target && !sameEndpoint(input.target, target)) {
      throw new Error(`scheduler_message reply target must be the original request source.`)
    }
    correlationID = request.correlationID ?? request.id
    threadID = requestPayload.thread_id
  } else {
    if (input.replyTo) throw new Error(`Only scheduler_message reply may set reply_to.`)
    if (!input.target) throw new Error(`scheduler_message ${input.kind} requires target.`)
    target = SchedulerEndpoint.parse(input.target)
    correlationID = input.invocationID
    threadID = input.invocationID
  }

  const receipt = Database.immediateTransaction((db) => {
    const persisted = enqueueSchedulerMessageInTransaction(db, {
      invocationID: input.invocationID,
      kind: input.kind,
      source,
      target,
      subject: input.subject,
      sourceMessageID: input.sourceMessageID,
      sourcePartID: input.sourcePartID,
      sourceSettlementEventID: input.sourceSettlementEventID,
      correlationID,
      threadID,
      replyTo: input.replyTo,
    })
    Database.effect(() => signalSchedulerMessageDrain())
    return persisted
  })
  // A sender can itself be the recipient's awaited participant. Only durable
  // enqueue belongs to this Tool call; the delivery owner settles execution.
  return receipt
}

async function sourceMessageText(delivery: ReturnType<typeof requireSchedulerDelivery>): Promise<string> {
  const body = Database.use((db) =>
    schedulerSourceBodyInTransaction(db, {
      source: delivery.source,
      sourceMessageID: delivery.message.source_message_id,
      sourcePartID: delivery.message.source_part_id,
      sourceSettlementEventID: delivery.message.source_settlement_event_id,
    }),
  )
  const digest = createHash("sha256").update(body).digest("hex")
  if (digest !== delivery.message.source_body_sha256) {
    throw new Error(`Scheduler event ${delivery.event.id} source body changed after enqueue.`)
  }
  return body
}

async function drainMissionRecipient(sessionID: string, signal: AbortSignal): Promise<void> {
  while (true) {
    signal.throwIfAborted()
    const ownerID = `scheduler-message:${process.pid}:${randomUUID()}`
    const claimed = claimNextSchedulerDelivery({
      actor: "session",
      actorID: sessionID,
      ownerID,
      leaseMilliseconds: DELIVERY_LEASE_MS,
    })
    if (!claimed) return
    try {
      const delivery = requireSchedulerDelivery(claimed.id)
      if (delivery.target.kind !== "mission_scheduler" || delivery.target.session_id !== sessionID) {
        throw new Error(`Scheduler inbox ${claimed.id} target does not match recipient Mission Session.`)
      }
      const message = await sourceMessageText(delivery)
      const ids = schedulerTargetOccurrenceIdentity(delivery.id)
      const disposition = missionSchedulerOccurrenceDispositionForEnvelope(sessionID, delivery.event.id)
      if (disposition.kind === "mission_closed") {
        Database.immediateTransaction((db) =>
          settleSchedulerDeliveryInTransaction(db, {
            inboxID: delivery.id,
            ownerID,
            result: { kind: "mission_closed", closure_event_id: disposition.closureEventID },
          }),
        )
        continue
      }
      await beforeMissionMaterializationForTest?.()
      const mission = await requireMissionSession(sessionID)
      const receipt = await admitMissionExecutionWake({
        missionID: mission.missionID,
        sessionID,
        wake: async (missionAdmission) => {
          assertMissionSchedulerOccurrenceAdmission({
            sessionID,
            openedEventID: disposition.openedEventID,
            admissionOpenedEventID: missionAdmission.closureEventID,
          })
          const wakeReceipt = await requireSessionWake().wakeWithReceipt({
            signal,
            sessionID,
            messageID: ids.messageID,
            textPartID: ids.textPartID,
            controlID: ids.controlID,
            author: "orchestrator",
            agent: "mission",
            surface: "panel",
            reason: {
              source: "scheduler.message",
              eventID: delivery.event.id,
              inboxID: delivery.id,
              threadID: delivery.message.thread_id,
              messageKind: delivery.message.message_kind,
              sourceEndpoint: delivery.source,
              targetEndpoint: delivery.target,
              ...(delivery.event.replyTo ? { replyTo: delivery.event.replyTo } : {}),
            },
            prompt: renderSchedulerParticipantMessage({
              eventID: delivery.event.id,
              kind: delivery.message.message_kind,
              source: delivery.source,
              threadID: delivery.message.thread_id,
              replyTo: delivery.event.replyTo,
              subject: delivery.message.subject,
              message,
            }),
            commitBundle: (userMessage) => {
              if (userMessage.id !== ids.messageID) {
                throw new Error(`Scheduler inbox ${delivery.id} materialized an unexpected Mission Message.`)
              }
              Database.use((db) => {
                const currentBody = schedulerSourceBodyInTransaction(db, {
                  source: delivery.source,
                  sourceMessageID: delivery.message.source_message_id,
                  sourcePartID: delivery.message.source_part_id,
                  sourceSettlementEventID: delivery.message.source_settlement_event_id,
                })
                const currentDigest = createHash("sha256").update(currentBody).digest("hex")
                if (currentDigest !== delivery.message.source_body_sha256 || currentBody !== message) {
                  throw new Error(
                    `Scheduler event ${delivery.event.id} source body changed before Mission materialization.`,
                  )
                }
                settleSchedulerDeliveryInTransaction(db, {
                  inboxID: delivery.id,
                  ownerID,
                  result: { kind: "session_wake", message_id: userMessage.id },
                })
              })
            },
            preflightBundle: (userMessage, parts) => {
              missionAdmission.preflightBundle(userMessage, parts)
              const textPart = parts.find((part) => part.id === ids.textPartID)
              if (!textPart) {
                throw new SchedulerMessageConflictError({
                  message: `Scheduler inbox ${delivery.id} did not materialize its exact text Part.`,
                  eventID: delivery.event.id,
                })
              }
              Database.use((db) =>
                assertSchedulerTargetOccurrenceAvailableInTransaction(db, {
                  inboxID: delivery.id,
                  messageID: userMessage.id,
                  textPartID: textPart.id,
                  controlID: ids.controlID,
                }),
              )
            },
            ownerPreflight: missionAdmission.ownerPreflight,
            ownerLifecycle: missionAdmission.ownerLifecycle,
          })
          await wakeReceipt.activation
          return wakeReceipt
        },
      })
      await receipt.completion
    } catch (error) {
      const current = requireSchedulerDelivery(claimed.id)
      if (current.status !== "leased" || current.leaseOwner !== ownerID) continue
      if (MissionSchedulerOccurrenceClosedError.isInstance(error)) {
        Database.immediateTransaction((db) =>
          settleSchedulerDeliveryInTransaction(db, {
            inboxID: current.id,
            ownerID,
            result: { kind: "mission_closed", closure_event_id: error.data.closureEventID },
          }),
        )
        continue
      }
      if (current.attempt >= MAX_DELIVERY_ATTEMPTS) {
        deadLetterSchedulerDelivery({ inboxID: current.id, ownerID, error })
        continue
      }
      rescheduleSchedulerDelivery({
        inboxID: current.id,
        ownerID,
        error,
        visibleAt: Date.now() + deliveryRetryDelay(current.attempt),
      })
      return
    }
  }
}

async function drainTaskRecipient(taskID: string, signal?: AbortSignal): Promise<void> {
  while (true) {
    signal?.throwIfAborted()
    const ownerID = `scheduler-message:${process.pid}:${randomUUID()}`
    const claimed = claimNextSchedulerDelivery({
      actor: "task",
      actorID: taskID,
      ownerID,
      leaseMilliseconds: DELIVERY_LEASE_MS,
    })
    if (!claimed) return
    try {
      const delivery = requireSchedulerDelivery(claimed.id)
      if (delivery.target.kind !== "task_scheduler" || delivery.target.task_id !== taskID) {
        throw new Error(`Scheduler inbox ${claimed.id} target does not match recipient Task.`)
      }
      const message = await sourceMessageText(delivery)
      await beforeTaskMaterializationForTest?.({ inboxID: delivery.id, signal })
      await requireTaskDeliveryMaterializer()({
        inboxID: delivery.id,
        ownerID,
        message,
      })
    } catch (error) {
      const current = requireSchedulerDelivery(claimed.id)
      if (current.status !== "leased" || current.leaseOwner !== ownerID) continue
      if (
        current.attempt >= MAX_DELIVERY_ATTEMPTS ||
        (error instanceof TaskExecutionIneligibleError && error.taskID === taskID) ||
        (error instanceof TaskDeletedError && error.taskID === taskID) ||
        (error instanceof Error && error.message ===
          `Scheduler delivery ${current.id} cannot materialize into Task ${taskID} after its root changed or was deleted.`)
      ) {
        deadLetterSchedulerDelivery({ inboxID: current.id, ownerID, error })
        continue
      }
      rescheduleSchedulerDelivery({
        inboxID: current.id,
        ownerID,
        error,
        visibleAt: Date.now() + deliveryRetryDelay(current.attempt),
      })
      return
    }
  }
}

const { drainSchedulerMessagesForCurrentProject, pollSchedulerMessageDeliveries } = createMessageFrontier({
  currentProject: () => Instance.current()?.project,
  drainState, drainMissionRecipient, drainTaskRecipient, listUnansweredSchedulerSessionWakes,
  listPendingSchedulerRecipientIDs, listPendingSchedulerProjectIDs, nextSchedulerDeliveryDueAt,
  schedulerSessionWakeNeedsRecovery, requestSchedulerMessageDrainForProject,
  getProject: Project.get,
  capacity: () => globalExecutionCapacity("scheduler_message"),
  beforeGlobalPoll: () => beforeGlobalPollForTest?.(),
  runBackground: (run, signal) => Database.runOutsideContext(() =>
    runInstanceBackgroundWork("scheduler-message-delivery", run, signal)),
  closed: error => MissionSchedulerOccurrenceClosedError.isInstance(error) ||
    MissionExecutionWakeClosedError.isInstance(error) || MissionExecutionClosingError.isInstance(error),
  recoveryFence: error => error instanceof SessionPromptOwner.RecoveryFenceError ? error.recoveryMessageID : undefined,
  requireMissionSession,
  async recover(mission, wake, directory, signal) {
    const reconciliation = await admitMissionExecutionWake({
      missionID: mission.missionID,
      sessionID: wake.sessionID,
      wake: async (missionAdmission) => {
        assertMissionSchedulerOccurrenceAdmission({
          sessionID: wake.sessionID,
          openedEventID: wake.openedEventID,
          admissionOpenedEventID: missionAdmission.closureEventID,
        })
        const receipt = requireSessionWake().resumePersistedWakeWithReceipt({
          signal,
          sessionID: wake.sessionID,
          messageID: wake.messageID,
          directory,
          retryFailedReply: true,
          ownerPreflight: missionAdmission.ownerPreflight,
          ownerLifecycle: missionAdmission.ownerLifecycle,
        })
        await receipt.activation
        return { activation: Promise.resolve(undefined), completion: receipt.completion }
      },
    })
    if (reconciliation) await reconciliation.completion
  },
})

function requestSchedulerMessageDrain(): void {
  const current = Instance.current()
  if (!current) return
  void drainSchedulerMessagesForCurrentProject().catch((error) => {
    handleSignalDrainFailure(error)
  })
}

function handleSignalDrainFailure(error: unknown): "lifecycle_closed" | "reported" {
  if (
    error instanceof InstanceProcessAdmissionClosedError ||
    error instanceof DatabaseEffectAdmissionClosedError ||
    error instanceof RuntimeExecutionAdmissionClosedError
  ) {
    return "lifecycle_closed"
  }
  signalDrainFailureReportForTest?.(error)
  log.error("signal drain failed", { error })
  return "reported"
}

export function drainSchedulerMessagesForProject(input?: { excludeSessionIDs?: ReadonlySet<string> }): Promise<void> {
  const current = Instance.current()
  if (!current) return Promise.resolve()
  return drainSchedulerMessagesForCurrentProject(input)
}

function requestSchedulerMessageDrainForProject(
  _key: string,
  directory: string,
  signal?: AbortSignal,
  input?: { excludeSessionIDs?: ReadonlySet<string> },
): Promise<void> {
  return Database.runOutsideContext(() =>
    runWithInitializedIndependentProject({
      directory,
      signal,
      fn: async () => {
        drainState()
        await beforeProjectDrainForTest?.()
        return drainSchedulerMessagesForCurrentProject({ ...input, signal })
      },
    }),
  )
}

installSchedulerMessageDrainSignal(requestSchedulerMessageDrain)

export namespace SchedulerMessageDeliveryService {
  export function bindSessionWake(next: SessionWakePort): void {
    const bound = Object.freeze({
      wakeWithReceipt: next.wakeWithReceipt,
      resumePersistedWakeWithReceipt: next.resumePersistedWakeWithReceipt,
    }) satisfies SessionWakePort
    if (
      sessionWake &&
      (sessionWake.wakeWithReceipt !== bound.wakeWithReceipt ||
        sessionWake.resumePersistedWakeWithReceipt !== bound.resumePersistedWakeWithReceipt)
    ) {
      throw new Error("Scheduler Message Session wake port is already bound to another implementation.")
    }
    sessionWake = bound
  }

  export function bindTaskDeliveryMaterializer(materializer: TaskDeliveryMaterializer): void {
    if (taskDeliveryMaterializer && taskDeliveryMaterializer !== materializer) {
      throw new Error("Scheduler Message Task delivery materializer is already bound to another implementation.")
    }
    taskDeliveryMaterializer = materializer
  }

  export function initGlobal(): void {
    Scheduler.register({
      id: "scheduler-message-delivery.poll",
      interval: DELIVERY_POLL_INTERVAL_MS,
      runAtStart: true,
      // Long-lived while draining multi-project session wakes; each woken
      // session enforces its own LLM/tool activity timeouts.
      runTimeoutMs: null,
      run: pollSchedulerMessageDeliveries,
    })
  }

  export async function runDueNow(): Promise<void> {
    await pollSchedulerMessageDeliveries(new AbortController().signal)
  }
}

export const SchedulerMessageTestHooks = {
  handleSignalDrainFailure(error: unknown): "lifecycle_closed" | "reported" {
    return handleSignalDrainFailure(error)
  },
  installSignalDrainFailureReport(observer: (error: unknown) => void): Disposable {
    if (signalDrainFailureReportForTest) throw new Error("Scheduler Message signal-drain failure observer is installed")
    signalDrainFailureReportForTest = observer
    return {
      [Symbol.dispose]() {
        if (signalDrainFailureReportForTest === observer) signalDrainFailureReportForTest = undefined
      },
    }
  },
  poll(signal: AbortSignal): Promise<void> {
    return pollSchedulerMessageDeliveries(signal)
  },
  requestProjectDrain(projectID: string, directory: string, signal?: AbortSignal): Promise<void> {
    return requestSchedulerMessageDrainForProject(projectID, directory, signal)
  },
  installBeforeProjectDrain(hook: () => void | Promise<void>): Disposable {
    if (beforeProjectDrainForTest) throw new Error("Scheduler Project drain admission test hook is already installed")
    beforeProjectDrainForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeProjectDrainForTest === hook) beforeProjectDrainForTest = undefined
      },
    }
  },
  installBeforeGlobalPoll(hook: () => void | Promise<void>): Disposable {
    if (beforeGlobalPollForTest) throw new Error("Scheduler Message global poll test hook is already installed")
    beforeGlobalPollForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeGlobalPollForTest === hook) beforeGlobalPollForTest = undefined
      },
    }
  },
  installBeforeMissionMaterialization(hook: () => void | Promise<void>): Disposable {
    if (beforeMissionMaterializationForTest) throw new Error("Mission materialization test hook is already installed")
    beforeMissionMaterializationForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeMissionMaterializationForTest === hook) beforeMissionMaterializationForTest = undefined
      },
    }
  },
  installBeforeTaskMaterialization(hook: TaskMaterializationHook): Disposable {
    if (beforeTaskMaterializationForTest) throw new Error("Task materialization test hook is already installed")
    beforeTaskMaterializationForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeTaskMaterializationForTest === hook) beforeTaskMaterializationForTest = undefined
      },
    }
  },
}
