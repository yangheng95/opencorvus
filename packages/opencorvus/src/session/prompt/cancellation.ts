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
  "delegate_agent.cancel",
  "delegate_agent.discard",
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
  readonly diagnostic?: string
  readonly origin: ExecutionCancellationOrigin

  constructor(input: {
    source: ExecutionCancellationSource
    message: string
    origin: ExecutionCancellationOrigin
    sessionID?: string
    diagnostic?: string
    cause?: unknown
  }) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause })
    this.name = "ExecutionCancellationError"
    this.source = input.source
    this.sessionID = input.sessionID
    this.diagnostic = input.diagnostic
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
    diagnostic?: unknown
    origin?: unknown
  }
  return Boolean(
    candidate.name === "ExecutionCancellationError" &&
      typeof candidate.message === "string" &&
      ExecutionCancellationSource.safeParse(candidate.source).success &&
      (candidate.sessionID === undefined || typeof candidate.sessionID === "string") &&
      (candidate.diagnostic === undefined || typeof candidate.diagnostic === "string") &&
      ExecutionCancellationOrigin.safeParse(candidate.origin).success,
  )
}

const OPERATOR_CANCELLATION_SOURCES = new Set<ExecutionCancellationOrigin["source"]>([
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
])

/** True when a typed cancellation originated from an intentional operator stop
 *  or lifecycle command rather than an unexpected runtime failure. */
export function isOperatorInitiatedCancellation(origin: ExecutionCancellationOrigin | undefined): boolean {
  if (!origin) return false
  if (origin.actor === "user") return true
  if (origin.actor === "right_sidebar_conversation") {
    return origin.source === "right_sidebar.abort" || origin.source === "right_sidebar.archive"
  }
  return (origin.actor === "mission" || origin.actor === "control_agent") && OPERATOR_CANCELLATION_SOURCES.has(origin.source)
}

/** Single user-facing summary for a typed cancellation, preferring the canonical
 *  origin reason over internal lease or fence diagnostics. */
export function cancellationSummaryText(input: {
  message?: string
  origin?: Pick<ExecutionCancellationOrigin, "reason">
}): string | undefined {
  const reason = input.origin?.reason?.trim()
  if (reason) return reason
  const message = input.message?.trim()
  return message || undefined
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

/** True only when a typed cancellation origin explicitly targets one worker
 * Session through an authorized operator or Orchestrator child-abort path. */
export function isTargetedChildCancellationOrigin(
  origin: ExecutionCancellationOrigin | undefined,
  target: { taskID: string; sessionID: string },
): origin is ExecutionCancellationOrigin & {
  actor: "user" | "orchestrator"
  source: "engine.child_execution_abort"
} {
  if (!origin) return false
  return (
    origin.source === "engine.child_execution_abort" &&
    (origin.actor === "user" || origin.actor === "orchestrator") &&
    origin.targetSessionID === target.sessionID &&
    (!origin.taskID || origin.taskID === target.taskID)
  )
}

export function isTargetedChildCancellation(
  value: unknown,
  target: { taskID: string; sessionID: string },
): value is ExecutionCancellationError & {
  origin: ExecutionCancellationOrigin & {
    actor: "user" | "orchestrator"
    source: "engine.child_execution_abort"
  }
} {
  return isExecutionCancellationError(value) && isTargetedChildCancellationOrigin(value.origin, target)
}
