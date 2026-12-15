import z from "zod"
import { randomUUID } from "node:crypto"

export const ExecutionCancellationSource = z.enum(["session_prompt", "dispatch_preparation"])
export type ExecutionCancellationSource = z.infer<typeof ExecutionCancellationSource>

const ExecutionCancellationActor = z.enum([
  "user",
  "mission",
  "control_agent",
  "right_sidebar_conversation",
  "orchestrator",
  "scheduler",
  "runtime",
])

const ExecutionCancellationSourceIdentity = z.enum([
  "control.message_stream_disconnect",
  "mission.abort",
  "mission.archive",
  "mission.delete",
  "session.abort",
  "session.delete",
  "right_sidebar.abort",
  "right_sidebar.archive",
  "project.delete",
  "task.cancel",
  "task.delete",
  "task.archive",
  "panel.cancel_task",
  "task.stop",
  "process.shutdown",
  "agent.parent_signal",
  "agent.coordination_signal",
  "orchestrator.abort_cascade",
  "orchestrator.inactivity",
  "delegate_agent.parent_signal",
  "engine.child_execution_abort",
  "dispatch.preparation",
  "runtime.prompt_owner",
])

const ExecutionCancellationSurface = z.string().trim().min(1)

export const ExecutionCancellationOrigin = z
  .object({
    actor: ExecutionCancellationActor,
    source: ExecutionCancellationSourceIdentity,
    surface: ExecutionCancellationSurface,
    requestID: z.string().trim().min(1),
    reason: z.string().trim().min(1),
    targetSessionID: z.string().trim().min(1).optional(),
    taskID: z.string().trim().min(1).optional(),
    missionID: z.string().trim().min(1).optional(),
    messageID: z.string().trim().min(1).optional(),
    toolCallID: z.string().trim().min(1).optional(),
    toolPartID: z.string().trim().min(1).optional(),
    wakeID: z.string().trim().min(1).optional(),
    causationEventID: z.string().trim().min(1).optional(),
  })
  .strict()

export type ExecutionCancellationOrigin = z.infer<typeof ExecutionCancellationOrigin>

/** An untyped abort reason need not supply text. Keep arbitrary objects out of the durable receipt. */
export function cancellationReasonText(reason: unknown): string {
  const value = reason instanceof Error || reason instanceof DOMException ? reason.message : reason
  if (value != null && typeof value !== "object" && typeof value !== "function") {
    const text = String(value).trim()
    if (text) return text
  }
  return "The operation was aborted."
}

export function createExecutionCancellationOrigin(
  input: Omit<ExecutionCancellationOrigin, "requestID"> & { requestID?: string },
): ExecutionCancellationOrigin {
  return ExecutionCancellationOrigin.parse({
    ...input,
    requestID: input.requestID ?? randomUUID(),
  })
}

export class ExecutionCancellationError extends Error {
  readonly source: ExecutionCancellationSource
  readonly sessionID?: string
  readonly origin: ExecutionCancellationOrigin

  constructor(input: {
    source: ExecutionCancellationSource
    message: string
    origin: ExecutionCancellationOrigin
    sessionID?: string
    cause?: unknown
  }) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause })
    this.name = "ExecutionCancellationError"
    this.source = input.source
    this.sessionID = input.sessionID
    this.origin = ExecutionCancellationOrigin.parse(input.origin)
  }
}

export function isExecutionCancellationError(value: unknown): value is ExecutionCancellationError {
  if (value instanceof ExecutionCancellationError) return true
  if (!value || typeof value !== "object") return false
  const candidate = value as {
    name?: unknown
    message?: unknown
    source?: unknown
    sessionID?: unknown
    origin?: unknown
  }
  return Boolean(
    candidate.name === "ExecutionCancellationError" &&
      typeof candidate.message === "string" &&
      ExecutionCancellationSource.safeParse(candidate.source).success &&
      (candidate.sessionID === undefined || typeof candidate.sessionID === "string") &&
      ExecutionCancellationOrigin.safeParse(candidate.origin).success,
  )
}

/** A direct stop supersedes the addressed Session's current automatic wake.
 * Owner turnover, process shutdown and parent cancellation retain their own recovery policy. */
export function isOperatorSessionStop(origin: ExecutionCancellationOrigin, sessionID: string): boolean {
  return origin.targetSessionID === sessionID && (
    (origin.actor === "user" && origin.source === "session.abort") ||
    (origin.actor === "right_sidebar_conversation" &&
      (origin.source === "right_sidebar.abort" || origin.source === "right_sidebar.archive"))
  )
}

const TASK_WIDE_CANCELLATION_SOURCES = new Set<ExecutionCancellationOrigin["source"]>([
  "mission.abort",
  "mission.archive",
  "mission.delete",
  "project.delete",
  "task.cancel",
  "task.delete",
  "task.archive",
  "panel.cancel_task",
  "task.stop",
  "process.shutdown",
])

/** True only when the abort reason represents a Task/Mission/Project/Process-wide
 * destructive cancellation rather than a single ephemeral Orchestrator wake abort. */
export function isTaskWideCancellationReason(value: unknown): boolean {
  if (!isExecutionCancellationError(value)) return false
  return TASK_WIDE_CANCELLATION_SOURCES.has(value.origin.source)
}
