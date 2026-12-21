import type { AgentActivityRecord } from "../../utils/agent-activity"
import { compareTimelineOrderKeys, timelineOrderKeyTime } from "../../utils/timeline-order"
import {
  type ConversationAgentMessageView,
  type ConversationAgentView,
  type ConversationAgentTargetRecord,
  sortAgentRecords,
  newerTodoSnapshot,
  newerInputPreview,
  applyDepth,
} from "./model"
import {
  agentRecordFromSession,
  clearRecordTarget,
  clearRecordRenderedProjection,
  recordWithCurrentProjection,
  mergeTargetIntoRecord,
  agentTargetRecordsFromMessages,
  validateConversationAgentView,
} from "./projection"
import {
  conversationAgentStore,
  setConversationAgentStore,
  pendingTargetsBySource,
  pendingInputPreviewsBySource,
  pendingTodosBySource,
  settlePending,
  takePendingTodos,
  takePendingInputPreview,
  rememberPendingTarget,
  forgetPendingTargets,
  pendingTargetsForCurrentRecords,
} from "./state"
import {
  liveActivityPartKey,
  clearLiveActivityParts,
  flushLiveConversationAgentPartDeltas,
  activityChanges,
  removedInputs,
  removedAfter,
  mergeHydratedRecordsWithCurrentSource,
} from "./activity"

let coveredSequence = 0

export function applyTargetRecordsToStore(sourceKey: string, targets: ConversationAgentTargetRecord[]): void {
  if (conversationAgentStore.taskID !== sourceKey) {
    for (const target of targets) rememberPendingTarget(sourceKey, target)
    return
  }
  const currentRecords = conversationAgentStore.records
  const nextRecords = [...currentRecords]
  const attachedInputMessageIDs = new Set<string>()
  let structureChanged = false
  const byInput = new Map(nextRecords.map((record, i) => [record.inputMessageID, i]))
  for (const target of targets) {
    const index = byInput.get(target.inputMessageID)
    if (index === undefined || nextRecords[index]?.sessionID !== target.sessionID) continue
    const existing = nextRecords[index]!
    const updated = mergeTargetIntoRecord(existing, target)
    structureChanged ||= updated.orderKey !== existing.orderKey || updated.parentSessionID !== existing.parentSessionID
    nextRecords[index] = updated
    attachedInputMessageIDs.add(target.inputMessageID)
  }
  for (const target of targets) {
    if (!attachedInputMessageIDs.has(target.inputMessageID)) rememberPendingTarget(sourceKey, target)
  }
  forgetPendingTargets(sourceKey, attachedInputMessageIDs)
  if (structureChanged) {
    setConversationAgentStore({
      taskID: sourceKey,
      records: applyDepth(sortAgentRecords(nextRecords)),
    })
    return
  }
  for (let index = 0; index < nextRecords.length; index += 1) {
    if (nextRecords[index] === currentRecords[index]) continue
    setConversationAgentStore("records", index, nextRecords[index]!)
  }
}

export function pruneConversationAgentView(cursor: number, removed: ReadonlySet<string>): void {
  const source = conversationAgentStore.taskID
  const retained = conversationAgentStore.records
    .filter((row) => row.startedAt <= cursor && !removed.has(row.inputMessageID ?? row.id))
    .map((row) => {
      const current = removed.has(row.targetMessageID ?? "")
        ? clearRecordTarget(row)
        : clearRecordRenderedProjection(row)
      const activity = row.activity.filter(
        (part) => !removed.has(part.messageID) && timelineOrderKeyTime(part.orderKey, "rewind activity") <= cursor,
      )
      const observed = row.lastObservedAt <= cursor ? row.lastObservedAt : row.startedAt
      return recordWithCurrentProjection({
        ...current,
        messageIDs: row.messageIDs?.filter((id) => !removed.has(id)),
        activity,
        lastObservedAt: activity.reduce(
          (time, part) => Math.max(time, timelineOrderKeyTime(part.orderKey, "rewind activity")),
          observed,
        ),
        ...(row.completedAt && row.completedAt > cursor
          ? {
              status: "unobserved" as const,
              completedAt: undefined,
              errorReason: undefined,
              lifecycleOrderKey: undefined,
              lifecycleObservedAt: undefined,
              lifecycleSequence: undefined,
            }
          : {}),
      })
    })
  resetConversationAgentView()
  setConversationAgentStore({ taskID: source, records: retained })
}

export function resetConversationAgentView(): void {
  activityChanges.clear()
  removedInputs.clear()
  coveredSequence = 0
  pendingTargetsBySource.clear()
  pendingInputPreviewsBySource.clear()
  pendingTodosBySource.clear()
  clearLiveActivityParts()
  setConversationAgentStore({ taskID: "", records: [] })
}

export function clearConversationAgentRenderedTargets(sourceKeyInput?: string): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (sourceKey && conversationAgentStore.taskID !== sourceKey) {
    pendingTargetsBySource.delete(sourceKey)
    return
  }
  if (sourceKey) pendingTargetsBySource.delete(sourceKey)
  else pendingTargetsBySource.clear()
  if (!conversationAgentStore.taskID) return
  setConversationAgentStore({
    taskID: conversationAgentStore.taskID,
    records: applyDepth(sortAgentRecords(conversationAgentStore.records.map(clearRecordRenderedProjection))),
  })
}

export function hydrateConversationAgentView(
  taskID: string,
  view: ConversationAgentView,
  options: { validated?: boolean; snapshotSequence?: number } = {},
): void {
  if (!options.validated) validateConversationAgentView(view)
  if (conversationAgentStore.taskID === taskID) {
    if (options.snapshotSequence !== undefined && options.snapshotSequence < coveredSequence) return
    flushLiveConversationAgentPartDeltas()
  } else {
    activityChanges.clear()
    removedInputs.clear()
    coveredSequence = 0
  }
  let recordsBySession = new Map<string, AgentActivityRecord>()
  const sessionRecords = (Array.isArray(view?.sessions) ? view.sessions : [])
    .map(agentRecordFromSession)
    .filter((record): record is AgentActivityRecord => !!record)
  for (const record of sessionRecords) {
    if (!removedAfter(taskID, record, options.snapshotSequence)) recordsBySession.set(record.id, { ...record })
  }
  for (const [executionID, record] of recordsBySession) {
    const pendingInputPreview = takePendingInputPreview(taskID, record.inputMessageID || record.id)
    if (!pendingInputPreview) continue
    recordsBySession.set(executionID, {
      ...record,
      inputPreview: newerInputPreview(record.inputPreview, pendingInputPreview),
    })
  }
  const latest = new Map<string, AgentActivityRecord>()
  for (const record of recordsBySession.values()) {
    const prior = latest.get(record.sessionID)
    if (!prior || compareTimelineOrderKeys(record.orderKey, prior.orderKey, "conversation agent pending todos") > 0) {
      latest.set(record.sessionID, record)
    }
  }
  for (const record of latest.values()) {
    const executionID = record.id
    const sessionID = record.sessionID
    const pendingTodos = takePendingTodos(taskID, sessionID)
    if (!pendingTodos) continue
    recordsBySession.set(executionID, {
      ...record,
      ...newerTodoSnapshot({ todos: record.todos, todoUpdatedAt: record.todoUpdatedAt }, pendingTodos),
    })
  }
  for (const target of agentTargetRecordsFromMessages(Array.isArray(view?.messages) ? view.messages : [])) {
    const existing = recordsBySession.get(target.inputMessageID)
    if (!existing || existing.sessionID !== target.sessionID) continue
    recordsBySession.set(existing.id, mergeTargetIntoRecord(existing, target))
  }

  clearLiveActivityParts()
  recordsBySession = mergeHydratedRecordsWithCurrentSource(taskID, recordsBySession, options.snapshotSequence)
  if (options.snapshotSequence !== undefined) {
    coveredSequence = options.snapshotSequence
    for (const changes of [activityChanges, removedInputs]) {
      for (const [key, sequence] of changes) if (sequence <= coveredSequence) changes.delete(key)
    }
  } else if (taskID.startsWith("session:")) {
    // Session snapshots have no comparable Task cursor. Retire only acknowledged removals.
    const present = new Set(sessionRecords.map(record =>
      liveActivityPartKey(taskID, record.sessionID, record.inputMessageID || record.id, "")))
    for (const key of removedInputs.keys()) if (!present.has(key)) removedInputs.delete(key)
  }
  const sourcePendingTargets = pendingTargetsForCurrentRecords(taskID, [...recordsBySession.values()])
  for (const target of sourcePendingTargets) {
    const existing = recordsBySession.get(target.inputMessageID)
    if (!existing || existing.sessionID !== target.sessionID) continue
    recordsBySession.set(existing.id, mergeTargetIntoRecord(existing, target))
  }
  settlePending(pendingTargetsBySource, taskID, options.snapshotSequence)
  settlePending(pendingInputPreviewsBySource, taskID, options.snapshotSequence)
  settlePending(pendingTodosBySource, taskID, options.snapshotSequence)
  const records = sortAgentRecords([...recordsBySession.values()])
  setConversationAgentStore({
    taskID,
    records: applyDepth(records),
  })
}

/** Older pages are additive. Overlapping records keep their current lifecycle
 * and latest Session Todos, while targets are attached to the rebuilt cards. */
export function mergeConversationAgentHistory(sourceKey: string, view: ConversationAgentView) {
  validateConversationAgentView(view)
  if (conversationAgentStore.taskID !== sourceKey) throw new Error("History has a different conversation owner")
  const records = new Map(conversationAgentStore.records.map((record) => [record.id, record]))
  const size = records.size
  for (const session of view.sessions) {
    const record = agentRecordFromSession(session)
    if (record && !removedAfter(sourceKey, record) && !records.has(record.id)) records.set(record.id, record)
  }
  if (records.size !== size) setConversationAgentStore("records", applyDepth(sortAgentRecords([...records.values()])))
  attachConversationAgentViewTargets(sourceKey, view)
}

export function attachConversationAgentViewTargets(
  sourceKeyInput: string,
  view: { messages?: ConversationAgentMessageView[] },
): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent target attachment requires a source key")
  const targets = agentTargetRecordsFromMessages(Array.isArray(view?.messages) ? view.messages : [])
  applyTargetRecordsToStore(sourceKey, targets)
}
