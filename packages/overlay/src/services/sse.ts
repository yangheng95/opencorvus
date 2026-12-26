import { isRecord, rawEventProperties, type ConversationEvent } from "./tree/event-identity"
import { localeTag, t } from "../utils/i18n"
// ── SSE Connection Manager ──
// Manages the Server-Sent Events connection for real-time task updates.
// Events are dispatched through routeSSEEvent() first (message/agent/runtime).
// Unhandled events are forwarded to handleEventStreamEvent for board/task
// lifecycle processing.
//
// Streams flow through `HostTransport.openStream` (services/host-transport.ts)
// so the same business logic runs identically under the Tauri overlay and
// standalone browser/Vite hosts. The host transport owns transient reconnect
// behaviour; this module owns the business reconnect policy: reopen from the
// last consumed persisted sequence without full-hydrating the already mounted
// conversation.

import {
  WorkLedgerEvent,
} from "@opencorvus-ai/transport-protocol"
import { messageStore, setSseStatus, type SseConnectionStatus } from "../store/messages"
import { boardStore, activeTaskID, type BoardSource } from "../store/board"
import { routeSSEEvent, handleEventStreamEvent, handleTaskListNotification } from "./events"
import { createSelectedTaskRecoveryScheduler } from "./selected-task-recovery"
import { formatErrorDetails } from "./diagnostics"
import { STREAM_RECONNECT_DELAY_MS, type StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import {
  recordConversationRecoveryAborted,
  recordConversationRecoveryFailed,
  recordConversationRecoveryStarted,
  recordConversationRecoverySucceeded,
} from "./refresh-diagnostics"
import {
  conversationSourceDirectory,
  mergeSessionConnectionSnapshot,
  mergeLatestConversationTail,
  registerConversationSourceDirectory,
} from "./conversation"
import { selectedLiveReplayQuery } from "./selected-stream-cursor"
import { AppLog } from "../utils/log"
import {
  pauseSelectedTaskSseActivity,
  taskRuntimeActivityKey,
} from "./task-runtime-activity"
import { refreshActiveComposerModelFromSession } from "./composer-model"
import { observeContinuousGoalRefresh } from "./continuous-goal"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"

let sseHandle: StreamHandle | null = null
let selectedStreamRetry: { timer: ReturnType<typeof setTimeout>; run: () => void } | undefined
let sseWatchdogTimer: ReturnType<typeof setTimeout> | null = null
let sseTaskID = ""
let selectedTaskStreamGeneration = 0

// audit-2026-04-29 W2-V10 — reconnect tick extracted so the regression
// test can exercise restart failures and task-switch races directly, without
// standing up the real HostTransport + 3 s timers. Production path: onClose
// sets a 3 s timer that calls this with the live deps below.
export interface SseReconnectDeps {
  authority?: ApiAuthority
  taskID: string
  directory: string
  after: number
  currentTaskID: () => string
  isCurrent?: () => boolean
  resumeAfter: () => number
  restart: (source: BoardSource, after: number, options?: SseStartOptions) => void
  scheduleRetry: (fn: () => void, ms: number) => void
  retryDelayMs: number
  connectionStatus?: Extract<SseConnectionStatus, "connecting" | "reconnecting">
  beforeRestart?: (taskID: string, sequence: number) => void | Promise<void>
  afterRestart?: (taskID: string, sequence: number) => void | Promise<void>
}

export interface SseStartOptions {
  authority?: ApiAuthority
  directory?: string
  connectionStatus?: Extract<SseConnectionStatus, "connecting" | "reconnecting">
  /** Initial selection opens already launch `projectComposerModelFromSession`
   *  concurrently; skip the redundant handshake refresh so `task.connected` /
   *  `session.connected` does not abort that in-flight projection. Reconnects
   *  and explicit stream reopens leave this true (default). */
  refreshComposerModelOnConnect?: boolean
}

function ssePayloadSample(data: string): string {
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

function boundedErrorDetails(error: unknown): string {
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

function selectedTaskRuntimeKey(taskID: string): string {
  const boardTask = boardStore.board?.task
  if (!taskID || boardTask?.id !== taskID) return ""
  const startedAt = Number(boardTask?.time?.started)
  if (!Number.isFinite(startedAt) || startedAt <= 0) return ""
  return taskRuntimeActivityKey({ taskID, startedAt })
}

function pauseSelectedTaskSseStreamActivity(taskID: string): void {
  const key = selectedTaskRuntimeKey(taskID)
  if (!key) return
  pauseSelectedTaskSseActivity(key)
}

function dispatchEventDiagnostic(event: ConversationEvent): Record<string, unknown> {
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

function dispatchNotificationDetails(errorDetails: string, event: unknown): string {
  return boundedString(
    `${errorDetails}\n\nevent diagnostic:\n${jsonSample(dispatchEventDiagnostic(event), SSE_DISPATCH_EVENT_SAMPLE_LIMIT)}`,
    SSE_DISPATCH_EVENT_SAMPLE_LIMIT + SSE_DISPATCH_ERROR_DETAIL_LIMIT,
  )
}

function logMalformedSsePayload(input: {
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

export async function performSseReconnect(deps: SseReconnectDeps): Promise<void> {
  const authority = deps.authority ?? captureApiAuthority()
  if (!isApiAuthorityCurrent(authority)) return
  if (deps.isCurrent?.() === false || deps.currentTaskID() !== deps.taskID) return
  const startedAt = Date.now()
  recordConversationRecoveryStarted({
    channel: "sse-reconnect",
    reason: "sse stream reconnect",
    taskID: deps.taskID,
    source: "sse-reconnect",
  })
  const resumeSequence = () => Math.max(0, Math.floor(Number(deps.resumeAfter()) || 0))
  let nextSequence = resumeSequence()
  function retired(restarted = false) {
    // A successful startSSE rotates the stream generation it just replaced.
    if (isApiAuthorityCurrent(authority) && (restarted || deps.isCurrent?.() !== false) &&
        deps.currentTaskID() === deps.taskID) return false
    recordConversationRecoveryAborted({
      channel: "sse-reconnect",
      reason: "sse stream reconnect",
      taskID: deps.taskID,
      source: "sse-reconnect",
      durationMs: Date.now() - startedAt,
      error: "task changed before restart",
    })
    return true
  }
  if (retired()) return
  try {
    const directory = deps.directory.trim()
    if (!directory) throw new Error("SSE reconnect requires a project directory")
    await deps.beforeRestart?.(deps.taskID, nextSequence)
    if (retired()) return
    if (deps.beforeRestart) nextSequence = resumeSequence()
    deps.restart(
      { kind: "task", id: deps.taskID },
      nextSequence,
      { authority, directory, connectionStatus: deps.connectionStatus ?? "reconnecting" },
    )
    await deps.afterRestart?.(deps.taskID, nextSequence)
  } catch (err) {
    if (retired()) return
    recordConversationRecoveryFailed({
      channel: "sse-reconnect",
      reason: "sse stream reconnect",
      taskID: deps.taskID,
      source: "sse-reconnect",
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err || ""),
    })
    // Persistent toast (id'd per task) keeps the operator aware that the
    // live stream is currently broken even after we schedule a retry.
    // Re-firing with the same id collapses repeated retries into one row.
    AppLog.error("sse", `reconnect restart failed for task ${deps.taskID}`, {
      taskID: deps.taskID,
      retryDelayMs: deps.retryDelayMs,
      error: formatErrorDetails(err),
      diagnosticID: `sse:reconnect-failed:${deps.taskID}`,
      diagnosticTitle: t("stream.disconnected"),
      diagnosticMessage: t("stream.retry", { id: deps.taskID, seconds: Math.round(deps.retryDelayMs / 1000).toLocaleString(localeTag()) }),
      diagnosticDetails: formatErrorDetails(err),
    })
    if (deps.isCurrent?.() === false || deps.currentTaskID() !== deps.taskID) return
    deps.scheduleRetry(() => {
      if (!isApiAuthorityCurrent(authority)) return
      if (deps.isCurrent?.() === false || deps.currentTaskID() !== deps.taskID) return
      observeSseReconnect("scheduled-retry", performSseReconnect({ ...deps, authority }))
    }, deps.retryDelayMs)
    return
  }
  if (retired(true)) return
  recordConversationRecoverySucceeded({
    channel: "sse-reconnect",
    reason: "sse stream reconnect",
    taskID: deps.taskID,
    source: "sse-reconnect",
    durationMs: Date.now() - startedAt,
    resumeSequence: nextSequence,
  })
}

function observeSseReconnect(owner: string, promise: Promise<void>): void {
  const authority = captureApiAuthority()
  void promise.catch((error) => {
    if (!isApiAuthorityCurrent(authority)) return
    AppLog.error("sse", `unhandled reconnect owner failure: ${owner}`, {
      error: formatErrorDetails(error),
      diagnosticID: `sse:reconnect-owner:${owner}`,
      diagnosticTitle: t("stream.reconnect"),
      diagnosticMessage: error instanceof Error ? error.message : String(error),
      diagnosticDetails: formatErrorDetails(error),
    })
  })
}

/**
 * A `task.live_replay_expired` close is not a failure: the server is up, it
 * answered us, and it asked us to reopen with a fresh snapshot cursor. Paying the
 * failure backoff for a handshake the server itself directed leaves the live
 * stream dark for three seconds with nothing wrong.
 */
export const LIVE_REPLAY_REOPEN_DELAY_MS = 0
export const SELECTED_TASK_STREAM_STALL_MS = 35_000

export function performSessionSseReconnect(input: {
  source: Extract<BoardSource, { kind: "session" }>
  directory?: string
  connectionStatus?: Extract<SseConnectionStatus, "connecting" | "reconnecting">
  isCurrent: () => boolean
  restart: typeof startSSE
}): void {
  if (!input.isCurrent()) return
  input.restart(input.source, 0, {
    directory: input.directory,
    connectionStatus: input.connectionStatus ?? "reconnecting",
  })
}

function clearSelectedStreamWatchdog(): void {
  if (!sseWatchdogTimer) return
  clearTimeout(sseWatchdogTimer)
  sseWatchdogTimer = null
}

export function isSelectedTaskSSEConnected(taskID: string): boolean {
  return !!taskID && sseTaskID === taskID && sseHandle !== null && messageStore.sseStatus === "connected"
}

function cancelSelectedStreamRetry(): void {
  if (!selectedStreamRetry) return
  clearTimeout(selectedStreamRetry.timer)
  selectedStreamRetry = undefined
}

function scheduleSelectedStreamRetry(action: () => void, delay: number): void {
  cancelSelectedStreamRetry()
  const run = () => {
    if (selectedStreamRetry?.run !== run) return
    cancelSelectedStreamRetry()
    action()
  }
  selectedStreamRetry = { timer: setTimeout(run, delay), run }
}

export function retrySelectedStream(): void {
  selectedStreamRetry?.run()
}

const selectedTaskRecoveryScheduler = createSelectedTaskRecoveryScheduler(startSSE)

export function startSSE(source: BoardSource, after = 0, options: SseStartOptions = {}) {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  disposeSelectedStream()
  const streamGeneration = ++selectedTaskStreamGeneration
  const owns = () => isApiAuthorityCurrent(authority) && streamGeneration === selectedTaskStreamGeneration
  setSseStatus(options.connectionStatus ?? "connecting")
  const taskID = source.kind === "task" ? source.id : ""
  sseTaskID = taskID
  const directory = options.directory?.trim()
    ? registerConversationSourceDirectory(source, options.directory)
    : conversationSourceDirectory(source)

  // Initial task restore now hydrates board + messages + persisted task events
  // through /task/:id/conversation before opening SSE. That means this stream
  // can safely resume from the last persisted protocol_event sequence instead
  // of replaying from zero on every reconnect.
  const transport = getHostTransport()
  let liveReplayExpiredClose = false
  let dispatchFailed = false
  let opened = false
  const failureStatus = (): Extract<SseConnectionStatus, "connecting" | "reconnecting"> =>
    opened || options.connectionStatus === "reconnecting" ? "reconnecting" : "connecting"
  const armWatchdog = (handle: StreamHandle) => {
    clearSelectedStreamWatchdog()
    sseWatchdogTimer = setTimeout(() => {
      if (!owns() || handle !== sseHandle) return
      console.warn("[sse] selected task stream stalled; reconnecting", { taskID })
      setSseStatus(failureStatus())
      handle.close("watchdog")
      if (handle === sseHandle) handleClosed("watchdog-stalled")
    }, SELECTED_TASK_STREAM_STALL_MS)
    if (typeof (sseWatchdogTimer as { unref?: () => void }).unref === "function") {
      ;(sseWatchdogTimer as { unref?: () => void }).unref!()
    }
  }
  const handleClosed = (_reason: string) => {
    // Permanent close: re-open from the current selected task sequence.
    // Same-task full hydrate is intentionally forbidden here because it
    // clears cardTreeStore and produces the visible scroll jump.
    if (streamGeneration !== selectedTaskStreamGeneration || handle !== sseHandle) return
    clearSelectedStreamWatchdog()
    if (!isApiAuthorityCurrent(authority)) {
      sseHandle = null
      sseTaskID = ""
      return
    }
    pauseSelectedTaskSseStreamActivity(taskID)
    setSseStatus(liveReplayExpiredClose ? "connecting" : failureStatus())
    sseHandle = null
    sseTaskID = ""
    if (source.kind === "session") {
      scheduleSelectedStreamRetry(() => {
        performSessionSseReconnect({
          source,
          directory,
          connectionStatus: failureStatus(),
          isCurrent: owns,
          restart: startSSE,
        })
      }, STREAM_RECONNECT_DELAY_MS)
      return
    }
    scheduleSelectedStreamRetry(() => {
      observeSseReconnect(
        "stream-close",
        performSseReconnect({
          authority,
          taskID: source.id,
          directory,
          after,
          currentTaskID: () => activeTaskID(),
          isCurrent: owns,
          resumeAfter: () => boardStore.taskSequence,
          restart: startSSE,
          connectionStatus: liveReplayExpiredClose ? "connecting" : failureStatus(),
          beforeRestart: liveReplayExpiredClose || dispatchFailed
            ? (restartedTaskID) => mergeLatestConversationTail(restartedTaskID, { directory, authority })
            : undefined,
          scheduleRetry: scheduleSelectedStreamRetry,
          // A restart that *fails* still backs off: at that point we no longer
          // know the server is healthy.
          retryDelayMs: STREAM_RECONNECT_DELAY_MS,
        }),
      )
    }, liveReplayExpiredClose ? LIVE_REPLAY_REOPEN_DELAY_MS : STREAM_RECONNECT_DELAY_MS)
  }
  const recoverDispatch = () => {
    if (!owns() || handle !== sseHandle) return
    dispatchFailed = true
    // Retire this reader synchronously, including the rest of this socket
    // message. Resume only after the selected tail or Session snapshot.
    handle.close("transport-error")
    handleClosed("dispatch-failed")
  }
  const handle = transport.openStream(
    {
      authority,
      path: `${source.kind}/${encodeURIComponent(source.id)}/events`,
      query: {
        directory,
        ...(source.kind === "task" && after > 0 ? { after: String(after) } : {}),
        ...(source.kind === "task" ? selectedLiveReplayQuery() : {}),
      },
    },
    {
      onOpen: () => {
        if (!owns() || handle !== sseHandle) return
        opened = true
        setSseStatus("connected")
        armWatchdog(handle)
      },
      onEvent: (data) => {
        if (!owns() || handle !== sseHandle || dispatchFailed || liveReplayExpiredClose) return
        armWatchdog(handle)
        let event: ConversationEvent
        try {
          event = JSON.parse(data)
          if (!isRecord(event) || typeof event.type !== "string" || !event.type.trim())
            throw new TypeError("Missing stream event type")
          if (event.sequence !== undefined && (!Number.isSafeInteger(event.sequence) || event.sequence < 0))
            throw new TypeError("Invalid selected stream sequence")
        } catch (error) {
          recoverDispatch()
          logMalformedSsePayload({ stream: "selected-task", taskID, directory, data, error })
          return
        }
        try {
          if (source.kind === "session" && event.type === "session.snapshot.overflow") {
            stopSSE()
            AppLog.error("sse", "Session snapshot exceeds the framed event limit", {
              diagnosticID: `sse:snapshot-overflow:${source.id}`,
              diagnosticTitle: t("stream.event"),
              diagnosticMessage: t("stream.render", { type: event.type }),
              diagnosticDetails: ssePayloadSample(data),
            })
            return
          }
          if (event.type === "task.heartbeat" || event.type === "session.heartbeat") return
          observeContinuousGoalRefresh({
            kind: source.kind === "task" ? "task" : source.sessionKind === "mission" ? "mission" : "chat",
            id: source.id,
            directory,
          }, authority, event)
          if (event.type === "task.connected" || event.type === "session.connected") {
            if (event.type === "session.connected") {
              if (source.kind !== "session") {
                throw new Error(`session.connected arrived on ${source.kind} stream ${source.id}`)
              }
              mergeSessionConnectionSnapshot(source, event.payload)
            }
            if (options.refreshComposerModelOnConnect !== false) {
              void refreshActiveComposerModelFromSession()
            }
            return
          }
          if (event.type === "task.live_replay_expired") {
            // The server ends this stream after the expiration notice.
            liveReplayExpiredClose = true
            return
          }
          if (event.live_sequence !== undefined || event.live_epoch !== undefined) {
            if (!Number.isSafeInteger(event.live_sequence) || !(event.live_sequence > 0) ||
                !Number.isSafeInteger(event.live_epoch) || !(event.live_epoch > 0))
              throw new TypeError("Invalid selected stream live cursor")
          }
          const handled = routeSSEEvent(event, selectedTaskRecoveryScheduler)
          if (!handled) {
            handleEventStreamEvent(event, selectedTaskRecoveryScheduler)
          }
        } catch (err) {
          recoverDispatch()
          const diagnostic = dispatchEventDiagnostic(event)
          const errorDetails = boundedErrorDetails(err)
          AppLog.error("sse", `dispatch error for event ${event?.type || "<unknown>"}`, {
            taskID,
            eventType: event?.type || "<unknown>",
            error: errorDetails,
            event: diagnostic,
            diagnosticID: `sse:dispatch-error:${taskID}`,
            diagnosticTitle: t("stream.event"),
            diagnosticMessage: t("stream.render", { type: event?.type || "<unknown>" }),
            diagnosticDetails: dispatchNotificationDetails(errorDetails, event),
          })
        }
      },
      onError: (error) => {
        // Malformed binary or control frames can fail inside the decoder
        // before onEvent sees a payload. Rebuild the tail for these as well.
        if (opened && (error instanceof TypeError || error instanceof RangeError)) return recoverDispatch()
        if (!owns() || handle !== sseHandle) return
        setSseStatus(failureStatus())
        handle.close("transport-error")
      },
      onClose: (_reason, _info) => {
        handleClosed(_reason)
      },
    },
  )
  sseHandle = handle
  armWatchdog(handle)
}

function disposeSelectedStream() {
  selectedTaskStreamGeneration += 1
  cancelSelectedStreamRetry()
  clearSelectedStreamWatchdog()
  const handle = sseHandle
  const taskID = sseTaskID
  pauseSelectedTaskSseStreamActivity(taskID)
  sseHandle = null
  sseTaskID = ""
  if (handle) handle.close("consumer-dispose")
}

export function stopSSE() {
  disposeSelectedStream()
  setSseStatus("idle")
}

// ── Unified Work Ledger change stream ──
let workLedgerAuthority: ApiAuthority | undefined
let workLedgerStream: StreamHandle | null = null
let workLedgerRetryTimer: ReturnType<typeof setTimeout> | null = null
export type WorkLedgerStreamEvent = Exclude<WorkLedgerEvent, { type: "mailbox.changed" | "work-ledger.heartbeat" }>

const workLedgerChangeHandlers = new Set<(event: WorkLedgerStreamEvent) => void>()
const mailboxChangeHandlers = new Set<() => void>()

function dispatchMailboxRefresh(): void {
  for (const handler of mailboxChangeHandlers) {
    try {
      handler()
    } catch (error) {
      AppLog.error("sse", "mailbox notification handler failed", {
        error: boundedErrorDetails(error),
        diagnosticID: "work-ledger-sse:mailbox-dispatch-error",
      })
    }
  }
}

function reconcileWorkLedgerSubscribers() {
  if (mailboxChangeHandlers.size + workLedgerChangeHandlers.size === 0) {
    closeWorkLedgerStream()
  } else if (workLedgerAuthority && isApiAuthorityCurrent(workLedgerAuthority) && !workLedgerRetryTimer) {
    startWorkLedgerSSE(workLedgerAuthority)
  }
}

export function subscribeMailboxChanges(
  handler: () => void,
): () => void {
  mailboxChangeHandlers.add(handler)
  reconcileWorkLedgerSubscribers()
  return () => {
    mailboxChangeHandlers.delete(handler)
    reconcileWorkLedgerSubscribers()
  }
}

export function subscribeWorkLedgerChanges(handler: (event: WorkLedgerStreamEvent) => void): () => void {
  workLedgerChangeHandlers.add(handler)
  reconcileWorkLedgerSubscribers()
  return () => {
    workLedgerChangeHandlers.delete(handler)
    reconcileWorkLedgerSubscribers()
  }
}

function reportWorkLedgerDispatchError(error: unknown, event: WorkLedgerStreamEvent): void {
  const errorDetails = boundedErrorDetails(error)
  AppLog.error("sse", "work ledger change handler failed", {
    eventType: event.type,
    error: errorDetails,
    event: dispatchEventDiagnostic(event),
    diagnosticID: "work-ledger-sse:dispatch-error",
    diagnosticTitle: t("stream.ledger"),
    diagnosticMessage: t("stream.sidebar"),
    diagnosticDetails: dispatchNotificationDetails(errorDetails, event),
  })
}

export function startWorkLedgerSSE(authority = captureApiAuthority()) {
  assertApiAuthorityCurrent(authority)
  if (workLedgerStream && workLedgerAuthority && isApiAuthorityCurrent(workLedgerAuthority)) return
  workLedgerAuthority = authority
  closeWorkLedgerStream()
  if (workLedgerChangeHandlers.size + mailboxChangeHandlers.size === 0) return
  const transport = getHostTransport()
  const handle = transport.openStream(
    { path: "work-ledger/events", authority },
    {
      onEvent: (data) => {
        if (!isApiAuthorityCurrent(authority) || handle !== workLedgerStream) return
        let event: unknown
        try {
          event = JSON.parse(data)
        } catch (error) {
          handle.close("transport-error")
          logMalformedSsePayload({ stream: "work-ledger", data, error })
          return
        }
        const parsed = WorkLedgerEvent.safeParse(event)
        if (!parsed.success) {
          const error = parsed.error
          handle.close("transport-error")
          logMalformedSsePayload({ stream: "work-ledger", data, error })
          return
        }
        if (parsed.data.type === "mailbox.changed") {
          dispatchMailboxRefresh()
          return
        }
        if (
          parsed.data.type === "work-ledger.connected" ||
          (parsed.data.type === "work-ledger.changed" && parsed.data.sourceType === "project.updated")
        ) {
          dispatchMailboxRefresh()
        }
        if (parsed.data.type === "work-ledger.heartbeat") return
        const workLedgerEvent: WorkLedgerStreamEvent = parsed.data
        let failed = false
        try {
          if (workLedgerEvent.type === "work-ledger.changed" && workLedgerEvent.taskID) {
            handleTaskListNotification(
              {
                type: workLedgerEvent.sourceType,
                source: workLedgerEvent.source,
                taskID: workLedgerEvent.taskID,
                sequence: workLedgerEvent.sequence,
              },
              selectedTaskRecoveryScheduler,
            )
          }
          for (const handler of [...workLedgerChangeHandlers]) {
            if (!isApiAuthorityCurrent(authority) || handle !== workLedgerStream) return
            if (!workLedgerChangeHandlers.has(handler)) continue
            try {
              handler(workLedgerEvent)
            } catch (error) {
              failed = true
              reportWorkLedgerDispatchError(error, workLedgerEvent)
            }
          }
          if (failed) handle.close("transport-error")
        } catch (err) {
          handle.close("transport-error")
          reportWorkLedgerDispatchError(err, workLedgerEvent)
        }
      },
      onClose: (_reason, info) => {
        if (handle !== workLedgerStream) return
        workLedgerStream = null
        if (workLedgerRetryTimer) clearTimeout(workLedgerRetryTimer)
        if (info?.current === false || !isApiAuthorityCurrent(authority)) return
        workLedgerRetryTimer = setTimeout(() => {
          workLedgerRetryTimer = null
          if (isApiAuthorityCurrent(authority)) startWorkLedgerSSE(authority)
        }, 3000)
      },
      onError: () => {
        if (!isApiAuthorityCurrent(authority) || handle !== workLedgerStream) return
        handle.close("transport-error")
      },
    },
  )
  workLedgerStream = handle
}

export function stopWorkLedgerSSE() {
  workLedgerAuthority = undefined
  closeWorkLedgerStream()
}

function closeWorkLedgerStream() {
  if (workLedgerRetryTimer) {
    clearTimeout(workLedgerRetryTimer)
    workLedgerRetryTimer = null
  }
  const handle = workLedgerStream
  workLedgerStream = null
  if (handle) handle.close("consumer-dispose")
}
