import { eventProperties as liveEventProperties, type ConversationEvent } from "../../services/tree/event-identity"
import {
  isAgentActivityTerminalStatus,
  type AgentActivityRecord,
  type AgentActivityStatus,
} from "../../utils/agent-activity"
import { normalizeAgentRole } from "../../utils/message"
import { compareTimelineOrderKeys, requireTimelineOrderKeyDomain } from "../../utils/timeline-order"
import { sortAgentRecords, requireTodoList, newerTodoSnapshot, newerInputPreview, applyDepth } from "./model"
import {
  recordWithCurrentProjection,
  mergeTargetIntoRecord,
} from "./projection"
import {
  conversationAgentStore,
  setConversationAgentStore,
  conversationAgentIndexForOccurrence,
  recordsForExecutionOccurrence,
  pendingTargetsForSource,
  rememberPendingTodos,
  takePendingTodos,
  takePendingInputPreview,
  forgetPendingTargets,
} from "./state"
import { liveRawStageFromMessageInfo, liveEventObservedAt } from "./live-identity"

export function applyLiveConversationAgentTodoUpdated(sourceKeyInput: string, event: ConversationEvent): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live TODO view requires a source key")
  const properties = liveEventProperties(event)
  const sessionID = String(properties?.sessionID || "")
  if (!sessionID) throw new Error("conversation agent live todo.updated missing sessionID")
  const todos = requireTodoList(properties?.todos, `conversation agent live todo.updated for ${sessionID}`)
  const updatedAt = Number(properties?.updatedAt)
  if (!Number.isInteger(updatedAt) || updatedAt <= 0) {
    throw new Error("conversation agent live todo.updated missing updatedAt")
  }
  const observedAt = liveEventObservedAt(event)
  if (!(observedAt > 0)) throw new Error("conversation agent live todo.updated missing emitted time")
  const snapshot = { todos, todoUpdatedAt: updatedAt }
  if (conversationAgentStore.taskID !== sourceKey) {
    rememberPendingTodos(sourceKey, sessionID, snapshot, event.sequence)
    return
  }
  const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, { sessionID })
  if (index === undefined) {
    rememberPendingTodos(sourceKey, sessionID, snapshot, event.sequence)
    return
  }
  setConversationAgentStore("records", index, (record) => ({
    ...record,
    viewSource: "live",
    lastObservedAt: Math.max(record.lastObservedAt, observedAt),
    ...newerTodoSnapshot({ todos: record.todos, todoUpdatedAt: record.todoUpdatedAt }, snapshot),
  }))
}

function liveAgentStatusFromSessionStatus(status: unknown): AgentActivityStatus {
  const type = typeof status === "object" && status && "type" in status ? status.type : ""
  if (type === "streaming" || type === "retry") return "running"
  if (type === "idle") return "idle"
  if (type === "terminal") {
    const reason = typeof status === "object" && status && "reason" in status ? status.reason : ""
    if (reason === "error") return "error"
    if (reason === "completed") return "completed"
    if (reason === "coordinated") return "completed"
    if (reason === "aborted") return "skipped"
  }
  throw new Error(`conversation agent live view unknown execution lifecycle: ${JSON.stringify(status)}`)
}

export function applyLiveConversationAgentSessionStatus(sourceKeyInput: string, event: ConversationEvent): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const sessionID = String(properties?.sessionID || "")
  if (!sessionID) throw new Error("conversation agent live view execution lifecycle missing sessionID")
  const inputMessageID = String(properties?.inputMessageID || "")
  if (!inputMessageID) throw new Error("conversation agent live view execution lifecycle missing inputMessageID")
  const rawStage = liveRawStageFromMessageInfo(properties)
  if (!rawStage) return
  const agentID = String(properties.agentID || "").trim()
  if (!agentID) throw new Error(`conversation agent live session ${sessionID} missing agentID`)
  const stage = normalizeAgentRole(rawStage)
  const status = liveAgentStatusFromSessionStatus(properties.status)
  const failure = typeof properties.status === "object" && properties.status?.type === "terminal" ? properties.status.error : undefined
  const observedAt = liveEventObservedAt(event)
  const orderKey = requireTimelineOrderKeyDomain(
    event?.orderKey,
    `conversation agent live session ${sessionID}`,
    "session",
  )
  if (!(observedAt > 0)) {
    throw new Error("conversation agent live view execution lifecycle missing emitted time")
  }
  // Read the occurrence order before consuming previews, todos or placeholders.
  const records = conversationAgentStore.taskID === sourceKey ? conversationAgentStore.records : []
  const occurrences = records.filter((row) => row.sessionID === sessionID && row.inputMessageID)
  const current = occurrences.find((row) => row.inputMessageID === inputMessageID)
  if (current?.lifecycleOrderKey) {
    const order = compareTimelineOrderKeys(orderKey, current.lifecycleOrderKey)
    if (order < 0 || (order === 0 && isAgentActivityTerminalStatus(current.status))) return
  }
  if (current && observedAt < (current.lifecycleObservedAt ?? 0)) return
  const hasNewerOccurrence = occurrences.some(
    (row) =>
      row !== current &&
      ((row.lifecycleOrderKey && compareTimelineOrderKeys(orderKey, row.lifecycleOrderKey) < 0) ||
        (row.orderKey && compareTimelineOrderKeys(orderKey, row.orderKey) < 0) ||
        (current?.orderKey && row.orderKey && compareTimelineOrderKeys(current.orderKey, row.orderKey) < 0)),
  )
  if (hasNewerOccurrence) {
    // Allow an already-tracked earlier occurrence to settle monotonically
    // (idle/completed/error/skipped) without resurrecting it or creating
    // phantom rows behind a newer occurrence.
    const isSettlement = status === "idle" || isAgentActivityTerminalStatus(status)
    if (!current || !isSettlement) return
  }
  const pendingInputPreview = takePendingInputPreview(sourceKey, inputMessageID)
  const existingRecords = recordsForExecutionOccurrence(sourceKey, sessionID)
  const index = existingRecords.findIndex((record) => record.id === inputMessageID)
  const terminal = status === "completed" || status === "error" || status === "skipped"
  if (index === -1) {
    const nextRecords = [...existingRecords]
    const created: AgentActivityRecord = {
      id: inputMessageID,
      inputMessageID,
      messageIDs: [inputMessageID],
      sessionID,
      parentSessionID: String(properties.parentSessionID || ""),
      agentID: agentID,
      stage,
      rawStage,
      viewSource: "live",
      status,
      lifecycleOrderKey: orderKey,
      lifecycleObservedAt: observedAt,
      lifecycleSequence: event.sequence,
      orderKey,
      startedAt: observedAt,
      lastObservedAt: observedAt,
      ...(terminal ? { completedAt: observedAt } : {}),
      attempts: 1,
      depth: 0,
      activity: [],
      ...(takePendingTodos(sourceKey, sessionID) ?? { todos: [], todoUpdatedAt: 0 }),
      errorReason: status === "error" ? String(failure || "").trim() || undefined : undefined,
      targetMessageID: "",
      ...(pendingInputPreview ? { inputPreview: pendingInputPreview } : {}),
    }
    const pendingTarget = pendingTargetsForSource(sourceKey).get(inputMessageID)
    nextRecords.push(pendingTarget ? mergeTargetIntoRecord(created, pendingTarget) : created)
    const records = applyDepth(sortAgentRecords(nextRecords))
    forgetPendingTargets(sourceKey, new Set([inputMessageID]))
    setConversationAgentStore({
      taskID: sourceKey,
      records,
    })
    return
  }
  const existing = recordWithCurrentProjection(existingRecords[index]!)
  const updated = recordWithCurrentProjection({
    ...existing,
    parentSessionID: String(properties.parentSessionID || existing.parentSessionID || ""),
    agentID: agentID,
    stage,
    rawStage,
    viewSource: "live",
    status,
    lifecycleOrderKey: orderKey,
    lifecycleObservedAt: observedAt,
    lifecycleSequence: event.sequence,
    orderKey:
      existing.orderKey && compareTimelineOrderKeys(existing.orderKey, orderKey, "conversation agent live session") <= 0
        ? existing.orderKey
        : orderKey,
    startedAt: Math.min(existing.startedAt, observedAt),
    lastObservedAt: Math.max(existing.lastObservedAt, observedAt),
    ...(terminal ? { completedAt: Math.max(existing.completedAt || 0, observedAt) } : {}),
    inputPreview: newerInputPreview(existing.inputPreview, pendingInputPreview),
    errorReason:
      status === "error"
        ? String(failure || existing.errorReason || "").trim() || undefined
        : existing.errorReason,
  })
  forgetPendingTargets(sourceKey, new Set([inputMessageID]))
  if (updated.orderKey === existing.orderKey && updated.parentSessionID === existing.parentSessionID) {
    setConversationAgentStore("records", index, updated)
    return
  }
  const nextRecords = [...existingRecords]
  nextRecords[index] = updated
  setConversationAgentStore({
    taskID: sourceKey,
    records: applyDepth(sortAgentRecords(nextRecords)),
  })
}
