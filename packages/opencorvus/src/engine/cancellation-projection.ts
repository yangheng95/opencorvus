import { Identifier } from "@/id/id"
import { ProtocolStore } from "@/protocol/store"
import { Database } from "@/storage/db"
import {
  TASK_STOP_SETTLED_EVENT_TYPE,
  TaskCancellationProjection,
  parseTaskStopRequestEvent,
  projectTaskStopSettledChain,
} from "./cancellation-origin"
import {
  ExecutionCancellationError,
  createExecutionCancellationOrigin,
} from "@/session/prompt/cancellation"
import { findPendingTaskStopWaveInTransaction, type TaskStopWaveFact } from "./task-stop-fence"

export function taskCancellationAuthorityExecutionError(
  taskID: string,
  operation: string,
): ExecutionCancellationError | undefined {
  return Database.use((db) => taskCancellationAuthorityExecutionErrorInTransaction(db, taskID, operation))
}

export function taskCancellationAuthorityExecutionErrorInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  operation: string,
): ExecutionCancellationError | undefined {
  const pending = findPendingTaskStopWaveInTransaction(db, taskID)
  if (!pending) return undefined
  return taskStopExecutionError(taskID, pending, operation)
}

export function taskStopExecutionError(
  taskID: string,
  wave: TaskStopWaveFact,
  operation: string,
  wakeID?: string,
): ExecutionCancellationError {
  const request = requireTaskCancellationRequestEvent(taskID, wave.requestEventID)
  const origin = wave.settledEventID
    ? projectTaskStopSettledChain(taskID, ProtocolStore.requireEvent(wave.settledEventID), request.event)
    : request.origin
  return new ExecutionCancellationError({
    source: "dispatch_preparation",
    message: origin.reason,
    diagnostic: `${operation} is inapplicable under Task ${taskID} stop ${wave.requestEventID}`,
    origin: createExecutionCancellationOrigin({
      actor: origin.actor,
      source: origin.source,
      surface: origin.surface,
      requestID: origin.requestID,
      reason: origin.reason,
      taskID,
      ...(wakeID ? { wakeID } : {}),
      ...(origin.missionID ? { missionID: origin.missionID } : {}),
      ...(origin.messageID ? { messageID: origin.messageID } : {}),
      ...(origin.toolCallID ? { toolCallID: origin.toolCallID } : {}),
      ...(origin.toolPartID ? { toolPartID: origin.toolPartID } : {}),
      causationEventID: wave.requestEventID,
    }),
  })
}

function requireTaskCancellationRequestEvent(taskID: string, eventID: string) {
  const parsedEventID = Identifier.schema("protocol_event").parse(eventID)
  const event = ProtocolStore.requireEvent(parsedEventID)
  const parsed = parseTaskStopRequestEvent(taskID, parsedEventID, event)
  return {
    ...parsed,
    event,
  }
}

export function settledTaskStopProjection(
  taskID: string,
  settledEventID?: string,
): Extract<TaskCancellationProjection, { status: "stopped" }> | undefined {
  const settled = settledEventID
    ? ProtocolStore.requireEvent(Identifier.schema("protocol_event").parse(settledEventID))
    : ProtocolStore.latestTaskEvent(taskID, TASK_STOP_SETTLED_EVENT_TYPE)
  if (!settled || !settled.causationID) return undefined
  const requested = ProtocolStore.requireEvent(settled.causationID)
  return projectTaskStopSettledChain(taskID, settled, requested)
}

export function pendingTaskCancellationProjection(taskID: string) {
  const pending = findPendingTaskCancellationRequestEvent(taskID)
  if (!pending) return undefined
  const { requested, request } = pending
  const origin = request.origin
  return TaskCancellationProjection.parse({
    status: "cancelling",
    requestEventID: requested.id,
    requestedAt: requested.time.emitted,
    source: origin.source,
    requestID: origin.requestID,
    actor: origin.actor,
    surface: origin.surface,
    reason: origin.reason,
    ...(origin.sessionID ? { sessionID: origin.sessionID } : {}),
    ...(origin.messageID ? { messageID: origin.messageID } : {}),
    ...(origin.toolCallID ? { toolCallID: origin.toolCallID } : {}),
    ...(origin.toolPartID ? { toolPartID: origin.toolPartID } : {}),
    ...(origin.missionID ? { missionID: origin.missionID } : {}),
  })
}

export function findPendingTaskCancellationRequestEvent(taskID: string) {
  const pending = Database.use((db) => findPendingTaskStopWaveInTransaction(db, taskID))
  if (!pending) return undefined
  const requested = ProtocolStore.requireEvent(pending.requestEventID)
  const request = parseTaskStopRequestEvent(taskID, requested.id, requested)
  return { requested, request, wave: pending }
}
