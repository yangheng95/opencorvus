import { isRecord, rawEventProperties, type ConversationEvent } from "./tree/event-identity"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "./diagnostics"
import { AppLog } from "../utils/log"

export function ssePayloadSample(data: string): string {
  return String(data || "").slice(0, 500)
}

const SSE_DISPATCH_EVENT_SAMPLE_LIMIT = 12_000
const SSE_DISPATCH_ERROR_DETAIL_LIMIT = 4_000
const SSE_DISPATCH_PAYLOAD_KEY_LIMIT = 80

function boundedString(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n...[truncated ${value.length - limit} chars]`
}

function jsonSample(value: unknown, limit: number): string {
  try {
    return boundedString(JSON.stringify(value, null, 2), limit)
  } catch {
    return boundedString(String(value), limit)
  }
}

export function boundedErrorDetails(error: unknown): string {
  return boundedString(formatErrorDetails(error), SSE_DISPATCH_ERROR_DETAIL_LIMIT)
}

function payloadKeyDiagnostic(properties: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(properties).sort()
  return {
    keys: keys.slice(0, SSE_DISPATCH_PAYLOAD_KEY_LIMIT),
    total: keys.length,
    truncated: Math.max(0, keys.length - SSE_DISPATCH_PAYLOAD_KEY_LIMIT),
  }
}

export function dispatchEventDiagnostic(event: ConversationEvent): Record<string, unknown> {
  const properties = rawEventProperties(event)
  const info = isRecord(properties.info) ? properties.info : undefined
  const part = isRecord(properties.part) ? properties.part : undefined
  return {
    eventID: event?.event_id || event?.eventID || "",
    taskID: event?.task_id || event?.taskID || properties.taskID || properties.task_id || "",
    type: event?.type || "",
    orderKey: event?.orderKey || properties.orderKey || "",
    messageID: info?.id || part?.messageID || properties.messageID || "",
    sessionID: info?.sessionID || part?.sessionID || properties.sessionID || "",
    partID: part?.id || properties.partID || "",
    sequence: event?.sequence ?? "",
    liveSequence: event?.live_sequence ?? "",
    liveEpoch: event?.live_epoch ?? "",
    emittedAt: event?.emittedAt || event?.emitted_at || "",
    timestamp: event?.timestamp || "",
    payloadKeys: payloadKeyDiagnostic(properties),
    eventSample: jsonSample(event, SSE_DISPATCH_EVENT_SAMPLE_LIMIT),
  }
}

export function dispatchNotificationDetails(errorDetails: string, event: unknown): string {
  return boundedString(
    `${errorDetails}\n\nevent diagnostic:\n${jsonSample(dispatchEventDiagnostic(event), SSE_DISPATCH_EVENT_SAMPLE_LIMIT)}`,
    SSE_DISPATCH_EVENT_SAMPLE_LIMIT + SSE_DISPATCH_ERROR_DETAIL_LIMIT,
  )
}

export function logMalformedSsePayload(input: {
  stream: "selected-task" | "task-list" | "work-ledger"
  data: string
  error: unknown
  taskID?: string
  directory?: string
}): void {
  const where =
    input.stream === "selected-task"
      ? t("stream.task", { id: input.taskID || "<unknown>" })
      : input.stream === "work-ledger"
        ? t("stream.work")
        : t("stream.list")
  AppLog.error("sse", `malformed ${input.stream} SSE payload`, {
    stream: input.stream,
    taskID: input.taskID,
    directory: input.directory,
    error: boundedErrorDetails(input.error),
    payloadSample: ssePayloadSample(input.data),
    diagnosticID: `sse:parse-error:${input.stream}:${input.taskID || input.directory || "global"}`,
    diagnosticTitle: t("stream.malformed"),
    diagnosticMessage: t("stream.bad_data", { where }),
    diagnosticDetails: boundedString(
      `${boundedErrorDetails(input.error)}\n\npayload sample:\n${ssePayloadSample(input.data)}`,
      SSE_DISPATCH_ERROR_DETAIL_LIMIT + 600,
    ),
  })
}
