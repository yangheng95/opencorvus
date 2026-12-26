import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { Message } from "@/session/message"
import { Log } from "@/util/log"
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { ProjectTable } from "@/project/project.sql"
export const log = Log.create({ service: "task-message-protocol-bridge" })
export function sessionFromProperties(properties: Record<string, unknown>) {
  if (typeof properties.sessionID === "string" && properties.sessionID) return properties.sessionID
  const info = properties.info
  if (info && typeof info === "object" && "sessionID" in info && typeof info.sessionID === "string") {
    return info.sessionID
  }
  const part = properties.part
  if (part && typeof part === "object" && "sessionID" in part && typeof part.sessionID === "string") {
    return part.sessionID
  }
  return ""
}

export function hostProjectDirectoryForSession(sessionID: string): string {
  const row = Database.use((db) =>
    db
      .select({ worktree: ProjectTable.worktree })
      .from(SessionTable)
      .innerJoin(ProjectTable, eq(SessionTable.project_id, ProjectTable.id))
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
  if (!row) throw new Error(`cross-instance message bridge cannot resolve host project for session ${sessionID}`)
  return row.worktree
}

export function ephemeralEnvelopeOrderKey(type: string, payload: Record<string, unknown>): string {
  if (type === Message.Event.Updated.type) {
    const info = payload.info
    const orderKey = info && typeof info === "object" ? (info as Record<string, unknown>).orderKey : undefined
    if (typeof orderKey === "string" && orderKey.length > 0) return orderKey
    throw new Error("bridge: message.updated missing envelope orderKey")
  }
  const orderKey = payload.orderKey
  if (typeof orderKey === "string" && orderKey.length > 0) return orderKey
  throw new Error(`bridge: ${type} missing envelope orderKey`)
}

function bridgeFailureSummary(type: string, error: string) {
  return `Session bridge failed to persist ${type}: ${error}`
}

function durableBridgePayload(input: Record<string, unknown>): Record<string, unknown> {
  const payload = structuredClone(input)
  delete payload.taskID
  delete payload.sessionID
  delete payload.interactionID
  delete payload.orderKey
  delete payload.channel
  delete payload.agentID
  delete payload.resolvedRole
  delete payload.parentSessionID
  return payload
}

function appendBridgePersistFailure(input: {
  aggregate: "task" | "session"
  aggregateID: string
  sessionID: string
  type: string
  error: string
  properties: Record<string, unknown>
}) {
  const now = Date.now()
  return ProtocolStore.appendEvent({
    kind: "event",
    type: "session.bridge.persist_failed",
    aggregate: input.aggregate,
    aggregate_id: input.aggregateID,
    task_id: null,
    session_id: input.aggregate === "task" ? input.sessionID : null,
    interaction_id: null,
    stream_id: null,
    source: "session.bridge",
    target: null,
    correlation_id: null,
    causation_id: null,
    reply_to: null,
    emitted_at: now,
    payload: {
      failed_type: input.type,
      error: input.error,
      summary: bridgeFailureSummary(input.type, input.error),
    },
  })
}

export async function appendBridgeEvent(
  input: {
    type: string
    aggregate: "task" | "session"
    aggregateID: string
    sessionID: string
    orderKey?: string
    payload: Record<string, unknown>
  },
  options?: { required?: boolean; existing?: () => ProtocolEventView | undefined },
) {
  const now = Date.now()
  try {
    await ProtocolStore.appendEvent({
      kind: "event",
      type: input.type,
      aggregate: input.aggregate,
      aggregate_id: input.aggregateID,
      task_id: null,
      session_id: input.aggregate === "task" ? input.sessionID : null,
      interaction_id: null,
      stream_id: null,
      source: "session.bridge",
      target: null,
      correlation_id: null,
      causation_id: null,
      reply_to: null,
      emitted_at: now,
      order_key: input.orderKey,
      payload: durableBridgePayload(input.payload),
    }, options?.existing)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    log.warn("bridge: session event persist failed", { type: input.type, error: detail })
    try {
      await appendBridgePersistFailure({
        aggregate: input.aggregate,
        aggregateID: input.aggregateID,
        sessionID: input.sessionID,
        type: input.type,
        error: detail,
        properties: input.payload,
      })
    } catch (diagnosticError) {
      log.error("bridge: failed to persist bridge diagnostic event", {
        type: input.type,
        error: diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError),
      })
      throw new AggregateError(
        [err, diagnosticError],
        `bridge: failed to persist ${input.type} and its diagnostic event`,
        { cause: err },
      )
    }
    if (options?.required) throw err
  }
}

export async function appendBridgePreparationFailure(input: {
  type: string
  properties: Record<string, unknown>
  error: string
}) {
  const sessionID = sessionFromProperties(input.properties)
  if (!sessionID) {
    log.warn("bridge: cannot persist bridge preparation failure without session id", {
      type: input.type,
      error: input.error,
    })
    return
  }
  const lineageTaskID = taskIDForSession(sessionID)
  const explicitTaskID = typeof input.properties.taskID === "string" ? input.properties.taskID : undefined
  // A persisted lineage is authoritative for diagnostics too; a conflicting
  // caller value is the preparation failure and must not redirect its receipt.
  const taskID = lineageTaskID ?? explicitTaskID
  try {
    await appendBridgePersistFailure({
      aggregate: taskID ? "task" : "session",
      aggregateID: taskID ?? sessionID,
      sessionID,
      type: input.type,
      error: input.error,
      properties: input.properties,
    })
  } catch (diagnosticError) {
    log.error("bridge: failed to persist bridge preparation diagnostic event", {
      type: input.type,
      sessionID,
      error: diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError),
    })
    throw diagnosticError
  }
}

export function messageEventDiagnosticProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const diagnostic: Record<string, unknown> = {}
  if (typeof properties.sessionID === "string" && properties.sessionID) diagnostic.sessionID = properties.sessionID
  if (typeof properties.messageID === "string" && properties.messageID) diagnostic.messageID = properties.messageID
  if (typeof properties.partID === "string" && properties.partID) diagnostic.partID = properties.partID
  if (typeof properties.field === "string" && properties.field) diagnostic.field = properties.field

  const info = properties.info
  if (info && typeof info === "object") {
    const value = info as Record<string, unknown>
    diagnostic.info = {
      ...(typeof value.id === "string" && value.id ? { id: value.id } : {}),
      ...(typeof value.sessionID === "string" && value.sessionID ? { sessionID: value.sessionID } : {}),
      ...(typeof value.role === "string" && value.role ? { role: value.role } : {}),
    }
  }

  const part = properties.part
  if (part && typeof part === "object") {
    const value = part as Record<string, unknown>
    diagnostic.part = {
      ...(typeof value.id === "string" && value.id ? { id: value.id } : {}),
      ...(typeof value.sessionID === "string" && value.sessionID ? { sessionID: value.sessionID } : {}),
      ...(typeof value.messageID === "string" && value.messageID ? { messageID: value.messageID } : {}),
      ...(typeof value.type === "string" && value.type ? { type: value.type } : {}),
    }
  }

  return diagnostic
}

export function bridgeDiagnosticPropertiesForType(
  type: string,
  properties: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const diagnostic = type.startsWith("message.") ? messageEventDiagnosticProperties(properties) : { ...properties }
  return extra ? { ...diagnostic, ...extra } : diagnostic
}
