import z from "zod"
import { TaskCancellationReason, TaskCancellationRequestSurface } from "@opencorvus-ai/transport-protocol"
import { ChannelSurface } from "@/channel/catalog"
import { Identifier } from "@/id/id"
import { MissionID } from "@/mission/schema"

/**
 * Server-owned identity for the participant that requested stopping the
 * active execution wave of a Task.
 */
const TaskCancellationActor = z.enum(["user", "control_agent", "mission", "right_sidebar_conversation"])

const TaskCancellationSource = z.enum([
  "task.cancel",
  "task.delete",
  "task.archive",
  "mission.abort",
  "mission.archive",
  "mission.delete",
  "panel.cancel_task",
  "session.delete",
  "project.delete",
])

export const TaskCancellationSurface = z.enum([
  ...TaskCancellationRequestSurface.options,
  ...ChannelSurface.options,
  "right-sidebar",
  "runtime",
])

const NonEmptyCancellationIdentity = z.string().trim().min(1)
const CancellationSessionID = Identifier.schema("session")
const CancellationMessageID = Identifier.schema("message")
const CancellationToolPartID = Identifier.schema("part")

const NoCancellationToolIdentity = {
  messageID: z.never().optional(),
  toolCallID: z.never().optional(),
  toolPartID: z.never().optional(),
}

const CompleteCancellationToolIdentity = {
  messageID: CancellationMessageID,
  toolCallID: NonEmptyCancellationIdentity,
  toolPartID: CancellationToolPartID,
}

const CancellationToolIdentity = z.union([
  z.object(NoCancellationToolIdentity).strict(),
  z.object(CompleteCancellationToolIdentity).strict(),
])

const CancellationOriginBase = {
  surface: TaskCancellationSurface,
  requestID: NonEmptyCancellationIdentity,
  reason: TaskCancellationReason,
}

const DirectUserCancellationSource = z.enum(["task.cancel", "task.delete", "task.archive", "project.delete"])
const MissionCancellationSource = z.enum(["mission.abort", "mission.archive", "mission.delete"])
const NonMissionPanelAgentCancellationActor = z.enum(["control_agent", "right_sidebar_conversation"])

/**
 * Exact provenance recorded by `task.stop.requested`.
 *
 * The protocol-event envelope owns source, request correlation, and session
 * identity. The event payload owns the remaining actor/surface/reason and
 * causal ingress boundary fields.
 */
export const TaskCancellationOrigin = z.union([
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("user"),
      source: DirectUserCancellationSource,
      sessionID: z.never().optional(),
      ...NoCancellationToolIdentity,
      missionID: z.never().optional(),
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("user"),
      source: MissionCancellationSource,
      sessionID: CancellationSessionID,
      ...NoCancellationToolIdentity,
      missionID: MissionID,
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("mission"),
      source: MissionCancellationSource,
      surface: z.literal("runtime"),
      sessionID: CancellationSessionID,
      ...NoCancellationToolIdentity,
      missionID: MissionID,
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("user"),
      source: z.literal("panel.cancel_task"),
      sessionID: z.never().optional(),
      ...NoCancellationToolIdentity,
      missionID: z.never().optional(),
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("mission"),
      source: z.enum(["panel.cancel_task", "session.delete"]),
      sessionID: CancellationSessionID,
      ...CompleteCancellationToolIdentity,
      missionID: MissionID,
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: NonMissionPanelAgentCancellationActor,
      source: z.enum(["panel.cancel_task", "session.delete"]),
      sessionID: CancellationSessionID,
      ...CompleteCancellationToolIdentity,
      missionID: z.never().optional(),
    })
    .strict(),
  z
    .object({
      ...CancellationOriginBase,
      actor: z.literal("user"),
      source: z.literal("session.delete"),
      sessionID: CancellationSessionID.optional(),
      ...NoCancellationToolIdentity,
      missionID: z.never().optional(),
    })
    .strict(),
])

export type TaskCancellationOrigin = z.infer<typeof TaskCancellationOrigin>

export const TASK_STOP_REQUESTED_EVENT_TYPE = "task.stop.requested"
export const TASK_STOP_SETTLED_EVENT_TYPE = "task.stop.settled"

const TaskStopRequestedPayloadBase = {
  stopped_through_epoch: z.number().int().positive(),
  stopped_through_sequence: z.number().int().nonnegative(),
  actor: TaskCancellationActor,
  surface: TaskCancellationSurface,
  reason: TaskCancellationReason,
  summary: z.string().trim().min(1),
  missionID: MissionID.optional(),
}

export const TaskStopRequestedPayload = z
  .object({
    ...TaskStopRequestedPayloadBase,
    messageID: CancellationMessageID.optional(),
    toolCallID: NonEmptyCancellationIdentity.optional(),
    toolPartID: CancellationToolPartID.optional(),
  })
  .strict()
  .superRefine((payload, context) => {
    const identity = CancellationToolIdentity.safeParse({
      ...(payload.messageID ? { messageID: payload.messageID } : {}),
      ...(payload.toolCallID ? { toolCallID: payload.toolCallID } : {}),
      ...(payload.toolPartID ? { toolPartID: payload.toolPartID } : {}),
    })
    if (!identity.success) {
      context.addIssue({
        code: "custom",
        path: ["messageID"],
        message: "Stop tool identity must provide messageID, toolCallID, and toolPartID together.",
      })
    }
  })

export const TaskStopRequestedBusPayload = z
  .object({
    taskID: Identifier.schema("task"),
    ...TaskStopRequestedPayloadBase,
    messageID: CancellationMessageID.optional(),
    toolCallID: NonEmptyCancellationIdentity.optional(),
    toolPartID: CancellationToolPartID.optional(),
  })
  .strict()
  .superRefine((payload, context) => {
    const identity = CancellationToolIdentity.safeParse({
      ...(payload.messageID ? { messageID: payload.messageID } : {}),
      ...(payload.toolCallID ? { toolCallID: payload.toolCallID } : {}),
      ...(payload.toolPartID ? { toolPartID: payload.toolPartID } : {}),
    })
    if (!identity.success) {
      context.addIssue({
        code: "custom",
        path: ["messageID"],
        message: "Stop tool identity must provide messageID, toolCallID, and toolPartID together.",
      })
    }
  })

export const TaskStopSettledPayload = z
  .object({
    stopped_through_epoch: z.number().int().positive(),
    stopped_through_sequence: z.number().int().nonnegative(),
    summary: z.string().trim().min(1),
    reason: TaskCancellationReason,
  })
  .strict()

export const TaskCancellationEventLink = z
  .object({
    eventID: Identifier.schema("protocol_event"),
  })
  .strict()

export type TaskCancellationEventLink = z.infer<typeof TaskCancellationEventLink>

const TaskCancellationProjectionBase = {
  requestEventID: Identifier.schema("protocol_event"),
  requestedAt: z.number().int().positive(),
  source: TaskCancellationSource,
  requestID: z.string().trim().min(1),
  actor: TaskCancellationActor,
  surface: TaskCancellationSurface,
  reason: TaskCancellationReason,
  sessionID: CancellationSessionID.optional(),
  messageID: CancellationMessageID.optional(),
  toolCallID: z.string().trim().min(1).optional(),
  toolPartID: CancellationToolPartID.optional(),
  missionID: MissionID.optional(),
}

export const TaskCancellationProjection = z.discriminatedUnion("status", [
  z.object({ ...TaskCancellationProjectionBase, status: z.literal("cancelling") }).strict(),
  z
    .object({
      ...TaskCancellationProjectionBase,
      status: z.literal("stopped"),
      settledEventID: Identifier.schema("protocol_event"),
      settledAt: z.number().int().positive(),
    })
    .strict(),
])

export type TaskCancellationProjection = z.infer<typeof TaskCancellationProjection>

export type TaskCancellationProtocolEvent = {
  id: string
  kind: string
  type: string
  aggregate: string
  aggregateID: string
  taskID?: string
  sessionID?: string
  source: string
  causationID?: string
  correlationID?: string
  sequence: number
  payload?: Record<string, unknown>
  time: {
    emitted: number
  }
}

export function parseTaskStopRequestEvent(
  taskID: string,
  eventID: string,
  requested: TaskCancellationProtocolEvent | undefined,
) {
  Identifier.schema("protocol_event").parse(eventID)
  if (!requested) throw new Error(`Protocol event not found: ${eventID}`)
  Identifier.schema("protocol_event").parse(requested.id)
  if (
    requested.kind !== "event" ||
    requested.type !== TASK_STOP_REQUESTED_EVENT_TYPE ||
    requested.aggregate !== "task" ||
    requested.aggregateID !== taskID ||
    requested.taskID !== taskID
  ) {
    throw new Error(
      `Stop request event ${eventID} does not belong to task ${taskID} as ${TASK_STOP_REQUESTED_EVENT_TYPE}.`,
    )
  }
  if (!requested.correlationID) {
    throw new Error(`Stop request event ${eventID} is missing its correlation identifier.`)
  }
  const payload = TaskStopRequestedPayload.parse(requested.payload)
  const parsedOrigin = TaskCancellationOrigin.safeParse({
    actor: payload.actor,
    source: requested.source,
    surface: payload.surface,
    requestID: requested.correlationID,
    reason: payload.reason,
    ...(requested.sessionID ? { sessionID: requested.sessionID } : {}),
    ...(payload.messageID ? { messageID: payload.messageID } : {}),
    ...(payload.toolCallID ? { toolCallID: payload.toolCallID } : {}),
    ...(payload.toolPartID ? { toolPartID: payload.toolPartID } : {}),
    ...(payload.missionID ? { missionID: payload.missionID } : {}),
  })
  if (!parsedOrigin.success) {
    throw new Error(`Stop request event ${eventID} has invalid origin: ${z.prettifyError(parsedOrigin.error)}`)
  }
  return {
    event: requested,
    payload,
    origin: parsedOrigin.data,
  }
}

export function projectTaskStopSettledChain(
  taskID: string,
  settled: TaskCancellationProtocolEvent | undefined,
  requested: TaskCancellationProtocolEvent | undefined,
): Extract<TaskCancellationProjection, { status: "stopped" }> {
  if (!settled) {
    throw new Error(`Task stop data integrity violation: task ${taskID} has no settled ${TASK_STOP_SETTLED_EVENT_TYPE} event.`)
  }
  Identifier.schema("protocol_event").parse(settled.id)
  if (
    settled.type !== TASK_STOP_SETTLED_EVENT_TYPE ||
    settled.kind !== "event" ||
    settled.aggregate !== "task" ||
    settled.aggregateID !== taskID ||
    settled.taskID !== taskID
  ) {
    throw new Error(`Task stop settled event ${settled.id} does not belong exactly to task ${taskID}.`)
  }
  if (!settled.causationID) {
    throw new Error(`Task stop settled event ${settled.id} for task ${taskID} has no causation identifier.`)
  }
  const requestEventID = Identifier.schema("protocol_event").parse(settled.causationID)
  const request = parseTaskStopRequestEvent(taskID, requestEventID, requested)
  const settledPayload = TaskStopSettledPayload.parse(settled.payload)
  if (
    settledPayload.stopped_through_epoch !== request.payload.stopped_through_epoch ||
    settledPayload.stopped_through_sequence !== request.payload.stopped_through_sequence
  ) {
    throw new Error(`Task stop event chain ${request.event.id} -> ${settled.id} has boundary drift.`)
  }
  const origin = request.origin
  return TaskCancellationProjection.parse({
    status: "stopped",
    requestEventID: request.event.id,
    settledEventID: settled.id,
    requestedAt: request.event.time.emitted,
    settledAt: settled.time.emitted,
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
  }) as Extract<TaskCancellationProjection, { status: "stopped" }>
}
