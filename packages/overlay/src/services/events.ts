import { eventTaskID } from "./task-runtime-activity"
// ── SSE Event Router & Board/Task Lifecycle ──
// Central dispatch for all incoming SSE events.
// Executor protocol events are routed as protocol events only. Visible
// conversation cards are sourced from backend message.* events.

import {
  boardStore,
  setBoardStore,
  scheduleBoard,
  loadTasks,
  setTaskSequence,
  activeTaskID,
  activeSessionID,
  activeBrowserPreviewTaskID,
} from "../store/board"
import { batch } from "solid-js"
import {
  advanceLiveConversationAgentTranscriptSequence,
  pruneConversationAgentView,
  applyLiveConversationAgentMessageUpdated,
  applyLiveConversationAgentMessageRemoved,
  applyLiveConversationAgentPartDelta,
  applyLiveConversationAgentPartRemoved,
  applyLiveConversationAgentPartUpdated,
  applyLiveConversationAgentSessionStatus,
  applyLiveConversationAgentTodoUpdated,
} from "../store/conversation-agents"
import { markSessionConfigStale } from "./config"
import { refreshActiveComposerModelFromSession } from "./composer-model"
import { captureApiAuthority, isApiAuthorityCurrent } from "./api"
import { markExpertSquadCatalogStale } from "./expert-squad"
import {
  applyEvent as applyTreeWriterEvent,
  rewindConversationTree,
  isProjectionPrerequisiteError,
} from "./tree-writer"
import { cancelConversationReplay, cancelConversationHistoryPage, refreshConversationTurnArtifacts } from "./conversation"
import { publishSubagentConversationUpdate } from "./subagent-conversation"
import { bumpBrowserPreviewRevision, isBrowserPreviewUpdateEvent, observeBrowserPreviewUpdateEvent } from "./browser-preview"
import { bumpFileWorkbenchRevision } from "./file-workbench"
import { conversationEventOwner, isBoardInvalidatingEventType, isRouterConsumedNoopEventType } from "./event-policy"
import { applySessionInboxView, isSessionInboxView } from "../store/session-inbox"
import { markSelectedLiveEventConsumed } from "./selected-stream-cursor"
import type { SelectedTaskRecoveryOptions, SelectedTaskRecoveryScheduler } from "./selected-task-recovery"

function writeSelectedMessageToTree(event: any, sourceEvent: any = event): void {
  applyTreeWriterEvent(event)
  const sourceKey = selectedConversationAgentSourceKey(sourceEvent)
  if (!sourceKey) return
  publishSubagentConversationUpdate({ kind: "live", event })
  if (event?.type === "message.moved") {
    // A Move is the complete, original target bundle, including its user
    // input. Feed those same facts to member projections after the tree move.
    applyLiveConversationAgentMessageUpdated(sourceKey, event)
    const properties = event.properties ?? event.payload
    for (const part of properties.parts) {
      applyLiveConversationAgentPartUpdated(sourceKey, { ...event, properties: { ...properties, part } })
    }
  } else if (event?.type === "message.updated") {
    applyLiveConversationAgentMessageUpdated(sourceKey, event)
  } else if (event?.type === "message.removed") {
    applyLiveConversationAgentMessageRemoved(sourceKey, event)
  } else if (event?.type === "message.part.updated") {
    applyLiveConversationAgentPartUpdated(sourceKey, event)
  } else if (event?.type === "message.part.delta") {
    applyLiveConversationAgentPartDelta(sourceKey, event)
  } else if (event?.type === "message.part.removed") {
    applyLiveConversationAgentPartRemoved(sourceKey, event)
  }
  if (event?.type !== "message.part.delta") {
    advanceLiveConversationAgentTranscriptSequence(sourceKey, event)
  }
}

function isMessageStreamEvent(type: string): boolean {
  return (
    type === "message.moved" ||
    type === "message.updated" ||
    type === "message.part.updated" ||
    type === "message.part.delta" ||
    type === "message.removed" ||
    type === "message.part.removed"
  )
}

// ── Helpers ──

function record(value: any): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function rightSidebarConversationSelectedTaskID(info: any): string | null | undefined {
  const conversation = record(info?.metadata?.conversation) ? info.metadata.conversation : undefined
  if (
    !conversation ||
    conversation.surface !== "right-sidebar" ||
    (conversation.experience !== "chat" && conversation.experience !== "work")
  ) {
    return undefined
  }
  const selectedTaskID = conversation.selectedTaskID
  if (selectedTaskID === undefined || selectedTaskID === null) return null
  if (typeof selectedTaskID === "string" && selectedTaskID.trim()) return selectedTaskID.trim()
  throw new Error("session.updated right-sidebar conversation selectedTaskID must be a non-empty string or null")
}

function currentTaskSessionID(): string {
  const boardSession = boardStore.board?.task?.sessionID
  if (typeof boardSession === "string" && boardSession) return boardSession
  const taskID = activeTaskID()
  if (!taskID) return ""
  const entry = boardStore.tasks.find((item: any) => item?.task?.id === taskID)
  return typeof entry?.task?.sessionID === "string" ? entry.task.sessionID : ""
}

function messageEventSessionID(event: any): string {
  const properties = record(event?.properties) ? event.properties : record(event?.payload) ? event.payload : {}
  if (typeof properties?.info?.sessionID === "string") return properties.info.sessionID
  if (typeof properties?.part?.sessionID === "string") return properties.part.sessionID
  return typeof properties?.sessionID === "string" ? properties.sessionID : ""
}

function shouldRecoverForMessageEvent(event: any): boolean {
  const type = String(event?.type || "").trim()
  if (!isMessageStreamEvent(type)) return false
  if (!activeTaskID()) return false
  if (currentTaskSessionID()) return false
  return !!messageEventSessionID(event)
}

function shouldRecoverSelectedTaskSequenceGap(event: any): boolean {
  const taskID = eventTaskID(event)
  if (!taskID || taskID !== activeTaskID()) return false
  const sequence = eventSequence(event)
  if (sequence <= 0) return false
  const current = boardStore.taskSequence
  return current > 0 && sequence > current + 1
}

function advanceHandledSelectedTaskSequence(event: any): void {
  const taskID = eventTaskID(event)
  if (!taskID || taskID !== activeTaskID()) return
  const sequence = eventSequence(event)
  if (sequence <= 0) return
  const current = boardStore.taskSequence
  // Gap detection runs before a handled event reaches this helper. If we
  // still see a jump here, do not paper over it by moving the cursor.
  if (current > 0 && sequence > current + 1) return
  if (sequence <= current) return
  setTaskSequence(sequence)
}

function markHandledSelectedLiveEvent(event: any): void {
  const taskID = eventTaskID(event)
  if (taskID && taskID !== activeTaskID()) return
  markSelectedLiveEventConsumed(event)
}

function selectedConversationAgentSourceKey(event: any): string {
  const selectedTaskID = activeTaskID()
  if (selectedTaskID) {
    const taskID = eventTaskID(event)
    if (taskID && taskID !== selectedTaskID) return ""
    return `task:${selectedTaskID}`
  }
  const selectedSessionID = activeSessionID()
  return selectedSessionID ? `session:${selectedSessionID}` : ""
}

function messageWriterRecoveryOptions(error: unknown): SelectedTaskRecoveryOptions | null {
  if (isProjectionPrerequisiteError(error)) return {}
  return null
}

function scheduleSelectedTaskRecovery(
  recovery: SelectedTaskRecoveryScheduler,
  reason: string,
  taskID = activeTaskID(),
  options: SelectedTaskRecoveryOptions = {},
): void {
  const authority = options.authority ?? captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const selectedTaskID = String(taskID || "")
  if (!selectedTaskID) return
  void recovery.recoverConversation(reason, selectedTaskID, { ...options, authority }).catch((error) => {
    if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch) return
    if (error instanceof DOMException && error.name === "AbortError") return
    console.error("[sse] selected-task recovery failed", reason, selectedTaskID, error)
  })
}

function scheduleRewindClearRecovery(
  recovery: SelectedTaskRecoveryScheduler,
  reason: string,
  taskID = activeTaskID(),
): void {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const selectedTaskID = String(taskID || "")
  if (!selectedTaskID) return
  void recovery.recoverAfterRewindClear(reason, selectedTaskID).catch((error) => {
    if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch) return
    if (error instanceof DOMException && error.name === "AbortError") return
    console.error("[sse] rewind clear recovery failed", reason, selectedTaskID, error)
  })
}

// ── Main router ──

const BOARD_EVENT_DEBOUNCE = 500

let tasksKickTimer: ReturnType<typeof setTimeout> | null = null

export function retireEventProjection(): void {
  if (tasksKickTimer) clearTimeout(tasksKickTimer)
  tasksKickTimer = null
}

/**
 * Route a parsed SSE event to the appropriate Solid store or action.
 * @returns true if the event was consumed; false if it should be forwarded to
 * handleEventStreamEvent for board/task lifecycle processing.
 */
export function routeSSEEvent(event: any, recovery: SelectedTaskRecoveryScheduler): boolean {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const owns = () => isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch
  const type: string = event.type || ""
  if (type === "file.watcher.updated") {
    bumpFileWorkbenchRevision()
  }
  if (shouldRecoverSelectedTaskSequenceGap(event)) {
    const taskID = eventTaskID(event)
    scheduleSelectedTaskRecovery(recovery, "selected task sequence gap", taskID)
    scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
    return true
  }

  // ── Message stream events → batched queue ──
  if (isMessageStreamEvent(type)) {
    if (shouldRecoverForMessageEvent(event)) {
      scheduleSelectedTaskRecovery(recovery, `message writer prerequisites missing: ${type}`)
      return true
    }
    // Write only after the prerequisite check. If the message graph cannot
    // attach this event, selected-task recovery reopens the live stream with
    // the current persisted/live cursors; it must not clear cardTreeStore.
    try {
      writeSelectedMessageToTree(event)
    } catch (error) {
      const recoveryOptions = messageWriterRecoveryOptions(error)
      if (!recoveryOptions) throw error
      scheduleSelectedTaskRecovery(
        recovery,
        `message writer prerequisites missing: ${type}`,
        activeTaskID(),
        recoveryOptions,
      )
      return true
    }
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (type === "session.updated") {
    const properties = record(event?.properties) ? event.properties : record(event?.payload) ? event.payload : {}
    const sessionID = String(properties?.info?.id || properties?.sessionID || properties?.session_id || "")
    if (sessionID) markSessionConfigStale(sessionID)
    if (sessionID && sessionID === activeSessionID()) {
      const selectedTaskID = rightSidebarConversationSelectedTaskID(properties?.info)
      const board = boardStore.board
      if (selectedTaskID !== undefined && board?.kind === "session" && board.sessionID === sessionID) {
        setBoardStore("board", { ...board, selectedTaskID })
      }
    }
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (type === "session.inbox.updated") {
    const properties = record(event?.properties) ? event.properties : record(event?.payload) ? event.payload : {}
    if (isSessionInboxView(properties.view)) {
      applySessionInboxView(properties.view)
    }
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (type === "session.diff") {
    const properties = record(event?.properties) ? event.properties : record(event?.payload) ? event.payload : {}
    const sessionID = properties.sessionID
    if (typeof sessionID !== "string" || !sessionID || !Array.isArray(properties.diff)) {
      throw new Error("session.diff is missing canonical sessionID or diff")
    }
    const source = boardStore.selectedSource
    const board = boardStore.board
    if (
      source?.kind === "session" && source.id === sessionID &&
      board?.kind === "session" && board.sessionID === sessionID
    ) {
      setBoardStore("board", "changes", properties.diff)
    }
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (type === "task.live_replay_expired") {
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (isBrowserPreviewUpdateEvent(event)) {
    const taskID = eventTaskID(event)
    let advanced = false
    if (taskID && taskID === activeBrowserPreviewTaskID()) {
      advanced = observeBrowserPreviewUpdateEvent({
        type: event.type,
        source: event.source,
        taskID,
        sequence: eventSequence(event),
      })
    }
    if (advanced && taskID === activeTaskID()) {
      scheduleBoard(BOARD_EVENT_DEBOUNCE)
    }
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  // Project only tree-owned events before router-specific side effects.
  // Board-only control-plane events continue to the Board refresh path without
  // entering the strict message-card writer.
  if (conversationEventOwner(type) === "tree-writer" && applyTreeWriterEvent(event) === false) {
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (type === "todo.updated") {
    const sourceKey = selectedConversationAgentSourceKey(event)
    if (sourceKey) applyLiveConversationAgentTodoUpdated(sourceKey, event)
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  if (
    type === "agent.execution.lifecycle" &&
    (event?.properties ?? event?.payload)?.status?.type === "terminal" &&
    boardStore.selectedSource?.kind === "session" &&
    boardStore.selectedSource.sessionKind === "mission"
  ) {
    void refreshConversationTurnArtifacts().catch((error) => {
      if (!owns()) return
      console.error("[sse] Mission turn Artifact refresh failed", error)
    })
  }
  if (type === "agent.execution.lifecycle") {
    const sourceKey = selectedConversationAgentSourceKey(event)
    if (sourceKey) applyLiveConversationAgentSessionStatus(sourceKey, event)
    const taskID = eventTaskID(event)
    if (taskID && taskID === activeTaskID()) scheduleBoard(BOARD_EVENT_DEBOUNCE)
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  // Replay buffer expiry is loud. Do not full-refresh the loaded transcript:
  // that clears cardTreeStore and causes the observed scroll jump.
  if (type === "task.replay_expired") {
    const taskID: string = activeTaskID() || ""
    if (taskID) scheduleSelectedTaskRecovery(recovery, "task.replay_expired", taskID)
    markHandledSelectedLiveEvent(event)
    return true
  }

  const properties = record(event?.properties) ? event.properties : record(event?.payload) ? event.payload : {}
  if (type === "task.rewound") {
    const taskID = eventTaskID(event)
    if (!taskID || taskID !== activeTaskID()) return true
    const cursor = properties.cursorTime
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("task.rewound invalid cursorTime")
    if (eventSequence(event) > 0 && eventSequence(event) <= boardStore.taskSequence) return true
    batch(() => {
      cancelConversationReplay()
      cancelConversationHistoryPage()
      const removed = rewindConversationTree(cursor)
      if (cursor) pruneConversationAgentView(cursor, removed)
      advanceHandledSelectedTaskSequence(event)
      markHandledSelectedLiveEvent(event)
    })
    if (!cursor) scheduleRewindClearRecovery(recovery, "task rewind cleared", taskID)
    return true
  }

  // Session overlays and project config are separate authorities. A Session
  // config event must re-project the selected root Session; loading /config
  // here would overwrite the freshly persisted Session model with the
  // project default and disable the Composer.
  if (type === "config.changed") {
    const changedSessionID = typeof properties.sessionID === "string" ? properties.sessionID.trim() : ""
    if (!changedSessionID) throw new Error("config.changed is missing canonical properties.sessionID")
    markSessionConfigStale(changedSessionID)
    void refreshActiveComposerModelFromSession(changedSessionID)
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  // Explicitly consumed protocol events that do not project into either
  // messageStore or cardTreeStore. tree-writer whitelists them as no-ops so
  // they remain auditable and don't surface as unknown-event crashes.
  if (isRouterConsumedNoopEventType(type)) {
    advanceHandledSelectedTaskSequence(event)
    markHandledSelectedLiveEvent(event)
    return true
  }

  return false
}

// ── Board / Task Lifecycle Event Handling ──

function normalizedEventType(event: any): string {
  const raw = String(event?.type || "").trim()
  return raw
}

function eventSequence(event: any): number {
  const value = Number(event?.sequence)
  return Number.isFinite(value) ? value : 0
}

function boardInvalidatingEvent(type: string): boolean {
  return isBoardInvalidatingEventType(type)
}

function shouldRefreshSelectedBoard(type: string): boolean {
  if (type.startsWith("message.")) return false
  // agent.execution.lifecycle is handled before this generic path so the same event both
  // updates the live Session card and schedules exactly one Board refresh.
  if (type === "agent.execution.lifecycle") return false
  return boardInvalidatingEvent(type) || type === "task.message"
}

function scheduleTasksCompat(delay = 0): void {
  const authority = captureApiAuthority()
  if (tasksKickTimer) clearTimeout(tasksKickTimer)
  const timer = setTimeout(() => {
    if (tasksKickTimer !== timer) return
    tasksKickTimer = null
    if (!isApiAuthorityCurrent(authority)) return
    void loadTasks({ authority }).catch((err) => {
      if (!isApiAuthorityCurrent(authority)) return
      console.error("[task-list-sse] task refresh failed", err)
    })
  }, delay)
  tasksKickTimer = timer
}

export function handleEventStreamEvent(event: any, recovery: SelectedTaskRecoveryScheduler): void {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const type = normalizedEventType(event)
  if (
    (type === "task.settled" || type === "task.stop.settled") &&
    eventTaskID(event) === activeTaskID()
  ) {
    // Checkpoints can retire a preview process without changing its saved URL.
    bumpBrowserPreviewRevision()
    void refreshConversationTurnArtifacts().catch((error) => {
      if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch) return
      console.error("[sse] Task turn Artifact refresh failed", error)
    })
  }
  const taskID = eventTaskID(event)
  const sequence = eventSequence(event)
  if (taskID && taskID === activeTaskID() && sequence > 0) {
    const current = boardStore.taskSequence
    if (current > 0 && sequence <= current) return
    if (current > 0 && sequence > current + 1) {
      scheduleSelectedTaskRecovery(recovery, "selected task sequence gap", taskID)
      scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
      // Do not advance taskSequence across a gap. The selected conversation
      // stream missed persisted events; only full selected-task recovery can
      // rebuild cardTreeStore and compute the next safe resume cursor.
      return
    }
    setTaskSequence(sequence)
  }
  if (boardInvalidatingEvent(type)) {
    scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
  }
  if (taskID && taskID === activeTaskID() && shouldRefreshSelectedBoard(type)) {
    scheduleBoard(BOARD_EVENT_DEBOUNCE)
  }
  markHandledSelectedLiveEvent(event)
}

/**
 * Handle task changes projected from GET /work-ledger/events. These notifications
 * refresh sidebar freshness. Full messages arrive on the per-task stream.
 */
export function handleTaskListNotification(
  event: { type: string; taskID: string; sequence: number; source?: string },
  recovery: SelectedTaskRecoveryScheduler,
): void {
  const type = normalizedEventType(event)
  if (type === "task.settled" || type === "task.stop.settled") {
    // Task-owned extension writes (including Multica import) do not pass
    // through Overlay mutation services. The global task-list settlement edge
    // invalidates their catalog.
    markExpertSquadCatalogStale()
  }
  // The list carries hints, not conversation payloads. During hydration the
  // old sequence is not a valid gap detector. The selected stream will replay
  // any changes after the new snapshot, including events arriving mid-read.
  const taskID = eventTaskID(event)
  if (boardStore.taskSwitching && taskID && taskID === activeTaskID()) {
    scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
    return
  }
  if (type === "task.replay_expired") {
    if (taskID && taskID === activeTaskID()) {
      scheduleSelectedTaskRecovery(recovery, "task.replay_expired", taskID)
    }
    return
  }
  const sequence = eventSequence(event)
  if (isBrowserPreviewUpdateEvent(event)) {
    let advanced = false
    if (taskID && taskID === activeBrowserPreviewTaskID()) {
      advanced = observeBrowserPreviewUpdateEvent({
        type: event.type,
        source: event.source,
        taskID,
        sequence,
      })
    }
    if (advanced && taskID === activeTaskID()) {
      scheduleBoard(BOARD_EVENT_DEBOUNCE)
    }
    return
  }
  if (taskID && taskID === activeTaskID() && sequence > 0) {
    const current = boardStore.taskSequence
    if (current > 0 && sequence > current + 1) {
      scheduleSelectedTaskRecovery(recovery, "task-list selected task sequence gap", taskID)
      scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
      return
    }
  }
  if (taskID) {
    scheduleTasksCompat(BOARD_EVENT_DEBOUNCE)
  }
  if (taskID && taskID === activeTaskID() && shouldRefreshSelectedBoard(type)) {
    scheduleBoard(BOARD_EVENT_DEBOUNCE)
  }
}
