import type {
  EventAgentExecutionLifecycle,
  EventMessagePartDelta,
  Part,
  TaskConversationEventsResponse,
  VisibleMessage,
} from "@opencorvus-ai/sdk"

export type ConversationEvent = Partial<TaskConversationEventsResponse["events"][number]> & {
  properties?: Record<string, unknown>
  taskID?: string
  sessionID?: string
  emitted_at?: number
  time?: { emitted?: number }
  liveSequence?: number
  eventID?: string
}

// The protocol carries actor and channel facts alongside the SDK message.
export type MessageFacts = VisibleMessage & {
  parentSessionID?: string
  parentID?: string
  time: { created: number; completed?: number }
  extra?: Record<string, unknown>
  channel?: string
  originSource?: string
  sessionAgentID?: string
  resolvedRole?: string
  agentID?: string
}

type EventProperties = Record<string, unknown> &
  Partial<EventMessagePartDelta["properties"]> & {
    taskID?: string
    inputMessageID?: EventAgentExecutionLifecycle["properties"]["inputMessageID"]
    info?: MessageFacts
    part?: Part
    parts?: Part[]
    channel?: string
    role?: string
    status?: EventAgentExecutionLifecycle["properties"]["status"] | "running" | "inactive"
  }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** A reusable Session returns to idle between occurrences. */
export function isSettledExecutionStatus(status: unknown): boolean {
  return isRecord(status) && (status.type === "idle" || status.type === "terminal")
}

function identity(kind: string, ...values: unknown[]): string | undefined {
  let result: string | undefined
  for (const value of values) {
    if (value == null || value === "") continue
    if (typeof value !== "string" || !value.trim() || value.trim() !== value)
      throw new Error(`protocol event invalid ${kind} identity`)
    if (result && result !== value)
      throw new Error(`protocol event ${kind} identity conflict: envelope=${result} payload=${value}`)
    result = value
  }
  return result
}

/** Diagnostics also need the raw payload when validating its identity failed. */
export function rawEventProperties(event: ConversationEvent): Record<string, unknown> {
  if (isRecord(event?.properties)) return event.properties
  return isRecord(event?.payload) ? event.payload : {}
}

/** Resolve aggregate identity before any projection consumes an event. */
export function eventProperties(value: unknown): EventProperties {
  if (!isRecord(value)) return {}
  const payload = isRecord(value.payload) ? value.payload : {}
  const base = rawEventProperties(value)
  const taskID = identity(
    "task",
    value.task_id,
    value.taskID,
    base.taskID,
    base.task_id,
    payload.taskID,
    payload.task_id,
  )
  const sessionID = identity(
    "session",
    value.session_id,
    value.sessionID,
    base.sessionID,
    base.session_id,
    payload.sessionID,
    payload.session_id,
  )
  if (base.taskID === taskID && base.sessionID === sessionID) return base
  return { ...base, ...(taskID && { taskID }), ...(sessionID && { sessionID }) }
}

export function eventTaskID(event: unknown): string {
  return eventProperties(event).taskID ?? ""
}
