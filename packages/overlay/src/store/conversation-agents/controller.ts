import { createStore } from "solid-js/store"
import { batch, createMemo, createRoot } from "solid-js"
import { cancelConversationDeltas, scheduleConversationDeltas } from "../../services/conversation-deltas"
import {
  isAgentActivityTerminalStatus,
  type AgentActivityRecord,
  type AgentActivityStatus,
} from "../../utils/agent-activity"
import { normalizeAgentRole } from "../../utils/message"
import { type BoardSource } from "../board"
import {
  conversationUserInputTextForMessage,
  projectedConversationMessageFacts,
  projectedConversationPartSnapshot,
  renderedConversationCardTargetForMessage,
} from "../../services/tree-writer"
import {
  compareTimelineOrderKeys,
  requireTimelineOrderKey,
  timelineOrderKeyTime,
  requireTimelineOrderKeyDomain,
} from "../../utils/timeline-order"
import { messagePartHasDisplayContent } from "../../utils/message-part"
import {
  projectConversationAgentActivityPart,
  type ConversationAgentActivityItem,
} from "@opencorvus-ai/transport-protocol"
import {
  type ConversationAgentMessageView,
  type ConversationAgentView,
  type ConversationAgentStore,
  type ConversationAgentTargetRecord,
  type AgentTodoSnapshot,
  conversationAgentSourceKey,
  mergeConversationAgentActivity,
  sortAgentRecords,
  requireTodoList,
  newerTodoSnapshot,
  newerInputPreview,
  applyDepth,
} from "./model"
import {
  recordForSource,
  agentRenderedTargetFromProjection,
  agentRecordFromSession,
  projectedTargetForRecord,
  clearRecordTarget,
  clearRecordRenderedProjection,
  recordWithCurrentProjection,
  recordWithCurrentProjectionPreservingCanonicalTarget,
  mergeTargetIntoRecord,
  agentTargetRecordsFromMessages,
  mergeHydratedRecordWithCurrentRecord,
  validateConversationAgentView,
} from "./projection"

export const [conversationAgentStore, setConversationAgentStore] = createStore<ConversationAgentStore>({
  taskID: "",
  records: [],
})
// Observe identity and membership only. Activity and token updates leave this index intact.
const occurrenceMessages = createRoot(() =>
  createMemo(() => {
    const index = new Map<string, number>()
    conversationAgentStore.records.forEach((record, i) => {
      for (const id of record.messageIDs ?? []) {
        if (!index.has(id)) index.set(id, i)
      }
    })
    return index
  }),
)

function conversationAgentIndexForOccurrence(
  records: readonly AgentActivityRecord[],
  input: { sessionID: string; inputMessageID?: string; messageID?: string },
): number | undefined {
  if (input.inputMessageID) {
    const exact = records.findIndex(
      (record) => record.sessionID === input.sessionID && record.inputMessageID === input.inputMessageID,
    )
    return exact >= 0 ? exact : undefined
  }
  if (input.messageID) {
    if (records === conversationAgentStore.records) {
      const index = occurrenceMessages().get(input.messageID)
      return index !== undefined && records[index]?.sessionID === input.sessionID ? index : undefined
    }
    const exact = records.findIndex(
      (record) => record.sessionID === input.sessionID && record.messageIDs?.includes(input.messageID!),
    )
    return exact >= 0 ? exact : undefined
  }
  let selected: number | undefined
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!
    if (record.sessionID !== input.sessionID) continue
    if (
      selected === undefined ||
      compareTimelineOrderKeys(record.orderKey, records[selected]!.orderKey, "conversation agent session occurrence") >
        0
    ) {
      selected = index
    }
  }
  return selected
}

const pendingTargetsBySource = new Map<string, Map<string, ConversationAgentTargetRecord>>()
const pendingInputPreviewsBySource = new Map<string, Map<string, NonNullable<AgentActivityRecord["inputPreview"]>>>()
const pendingTodosBySource = new Map<string, Map<string, AgentTodoSnapshot>>()
const LIVE_ACTIVITY_PART_LIMIT = 512
const pendingSequences = new WeakMap<object, number>()
function boundPending<T extends object>(map: Map<string, T>, id: string, sequence?: number) {
  const value = map.get(id)!
  if (sequence) pendingSequences.set(value, Math.max(pendingSequences.get(value) ?? 0, sequence))
  // Unresolved metadata is reconstructible from the next authoritative view.
  if (map.size > LIVE_ACTIVITY_PART_LIMIT) map.delete(map.keys().next().value!)
}

function settlePending<T extends object>(sources: Map<string, Map<string, T>>, source: string, cursor?: number) {
  for (const [owner, entries] of sources) {
    if (owner !== source) {
      sources.delete(owner)
      continue
    }
    for (const [id, value] of entries) {
      if (cursor === undefined || (pendingSequences.get(value) ?? 0) <= cursor) entries.delete(id)
    }
    if (!entries.size) sources.delete(owner)
  }
}
type LiveActivityPartSnapshot = {
  sourceKey: string
  sessionID: string
  messageID: string
  partID: string
  part: Record<string, unknown>
  observedAt: number
}
const liveActivityParts = new Map<string, LiveActivityPartSnapshot>()
const pendingLiveActivityPartKeys = new Set<string>()

export function conversationAgentRecordsForSource(source: BoardSource | null): AgentActivityRecord[] {
  const key = conversationAgentSourceKey(source)
  return key && conversationAgentStore.taskID === key
    ? conversationAgentStore.records.map((record) => recordForSource(source, record))
    : []
}

export function conversationAgentRecordForSourceSession(
  source: BoardSource | null,
  sessionID: string,
): AgentActivityRecord | undefined {
  const key = conversationAgentSourceKey(source)
  if (!key || conversationAgentStore.taskID !== key) return undefined
  const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, { sessionID })
  const record = index === undefined ? undefined : conversationAgentStore.records[index]
  return record ? recordForSource(source, record) : undefined
}

function liveActivityPartKey(sourceKey: string, sessionID: string, messageID: string, partID: string): string {
  return `${sourceKey}\u0000${sessionID}\u0000${messageID}\u0000${partID}`
}

function liveActivityPartFromCurrentStore(
  sourceKey: string,
  sessionID: string,
  messageID: string,
  partID: string,
): Record<string, unknown> | undefined {
  if (conversationAgentStore.taskID !== sourceKey) return undefined
  const exactIndex = conversationAgentIndexForOccurrence(conversationAgentStore.records, { sessionID, messageID })
  const fallbackIndex = conversationAgentStore.records.findIndex(
    (record) =>
      record.sessionID === sessionID &&
      record.activity.some((item) => item.id === partID && item.messageID === messageID),
  )
  const index = exactIndex ?? (fallbackIndex >= 0 ? fallbackIndex : undefined)
  if (index === undefined) return undefined
  const activity = conversationAgentStore.records[index]?.activity.find(
    (item) => item.id === partID && item.type === "text",
  )
  if (!activity || activity.type !== "text" || activity.messageID !== messageID) return undefined
  return {
    id: activity.id,
    orderKey: activity.orderKey,
    type: "text",
    text: activity.text,
    sessionID,
    messageID: activity.messageID,
  }
}

function rememberLiveActivityPart(
  sourceKey: string,
  part: Record<string, unknown>,
  observedAt = 0,
): string | undefined {
  const sessionID = String(part.sessionID || "")
  const messageID = String(part.messageID || "")
  const partID = String(part.id || "")
  if (!sessionID || !messageID || !partID) return undefined
  const key = liveActivityPartKey(sourceKey, sessionID, messageID, partID)
  liveActivityParts.delete(key)
  liveActivityParts.set(key, { sourceKey, sessionID, messageID, partID, part: { ...part }, observedAt })
  if (liveActivityParts.size > LIVE_ACTIVITY_PART_LIMIT) {
    const oldest = liveActivityParts.keys().next().value!
    if (pendingLiveActivityPartKeys.has(oldest)) flushLiveConversationAgentPartDeltas()
    liveActivityParts.delete(oldest)
  }
  return key
}

function forgetLiveActivityPart(sourceKey: string, sessionID: string, messageID: string, partID: string): void {
  const key = liveActivityPartKey(sourceKey, sessionID, messageID, partID)
  liveActivityParts.delete(key)
  pendingLiveActivityPartKeys.delete(key)
}

function forgetLiveActivityMessage(sourceKey: string, sessionID: string, messageID: string): void {
  for (const [key, snapshot] of liveActivityParts) {
    if (snapshot.sourceKey !== sourceKey || snapshot.sessionID !== sessionID || snapshot.messageID !== messageID)
      continue
    liveActivityParts.delete(key)
    pendingLiveActivityPartKeys.delete(key)
  }
}

function clearLiveActivityParts(sourceKey?: string): void {
  if (!sourceKey) {
    liveActivityParts.clear()
    pendingLiveActivityPartKeys.clear()
    cancelConversationDeltas(flushLiveConversationAgentPartDeltas)
    return
  }
  for (const [key, snapshot] of liveActivityParts) {
    if (snapshot.sourceKey !== sourceKey) continue
    liveActivityParts.delete(key)
    pendingLiveActivityPartKeys.delete(key)
  }
}

export function flushLiveConversationAgentPartDeltas(): void {
  cancelConversationDeltas(flushLiveConversationAgentPartDeltas)
  const keys = [...pendingLiveActivityPartKeys]
  pendingLiveActivityPartKeys.clear()
  batch(() => {
    for (const key of keys) {
      const snapshot = liveActivityParts.get(key)
      if (!snapshot || !(snapshot.observedAt > 0)) continue
      const activity = projectConversationAgentActivityPart(snapshot.part)
      if (!activity) continue
      applyConversationAgentActivityToStore(
        snapshot.sourceKey,
        snapshot.sessionID,
        activity,
        snapshot.observedAt,
        snapshot.messageID,
      )
    }
  })
}

function applyConversationAgentActivityToStore(
  sourceKey: string,
  sessionID: string,
  activity: ConversationAgentActivityItem,
  observedAt: number,
  messageID?: string,
): void {
  if (conversationAgentStore.taskID !== sourceKey) return
  const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, {
    sessionID,
    messageID,
  })
  if (index === undefined) {
    throw new Error(`conversation agent activity ${activity.id} missing canonical session ${sessionID}`)
  }
  setConversationAgentStore("records", index, (record) => ({
    lastObservedAt: Math.max(record.lastObservedAt, observedAt),
    activity: mergeConversationAgentActivity(record.activity, [activity]),
  }))
}

function recordsForExecutionOccurrence(sourceKey: string, sessionID: string): AgentActivityRecord[] {
  const records = conversationAgentStore.taskID === sourceKey ? conversationAgentStore.records : []
  const scoped = records.filter((record) => record.sessionID !== sessionID || !!record.inputMessageID)
  if (scoped.length !== records.length) setConversationAgentStore("records", scoped)
  return scoped
}

function upsertLiveConversationAgentIdentity(
  sourceKey: string,
  input: {
    inputMessageID: string
    messageID: string
    sessionID: string
    parentSessionID: string
    agentID: string
    stage: string
    rawStage: string
    orderKey: string
    observedAt: number
  },
): void {
  if (conversationAgentStore.taskID !== sourceKey) return
  const currentRecords = recordsForExecutionOccurrence(sourceKey, input.sessionID)
  const index = conversationAgentIndexForOccurrence(currentRecords, {
    sessionID: input.sessionID,
    inputMessageID: input.inputMessageID,
  })
  const pendingTodos = takePendingTodos(sourceKey, input.sessionID)
  if (index === undefined) {
    const nextRecords = [...currentRecords]
    nextRecords.push({
      id: input.inputMessageID,
      inputMessageID: input.inputMessageID,
      messageIDs: [...new Set([input.inputMessageID, input.messageID])],
      sessionID: input.sessionID,
      parentSessionID: input.parentSessionID,
      agentID: input.agentID,
      stage: input.stage,
      rawStage: input.rawStage,
      viewSource: "live",
      status: "unobserved",
      orderKey: input.orderKey,
      startedAt: input.observedAt,
      lastObservedAt: input.observedAt,
      attempts: 1,
      depth: 0,
      activity: [],
      ...(pendingTodos ?? { todos: [], todoUpdatedAt: 0 }),
      targetMessageID: "",
    })
    setConversationAgentStore({
      taskID: sourceKey,
      records: applyDepth(sortAgentRecords(nextRecords)),
    })
    return
  }
  const existing = currentRecords[index]!
  if (existing.agentID !== input.agentID) {
    throw new Error(
      `conversation agent session ${input.sessionID} agentID drift: ${existing.agentID} -> ${input.agentID}`,
    )
  }
  const updated: AgentActivityRecord = {
    ...existing,
    messageIDs: [...new Set([...(existing.messageIDs ?? []), input.inputMessageID, input.messageID])],
    ...(pendingTodos
      ? newerTodoSnapshot({ todos: existing.todos, todoUpdatedAt: existing.todoUpdatedAt }, pendingTodos)
      : {}),
    parentSessionID: input.parentSessionID || existing.parentSessionID,
    stage: input.stage,
    rawStage: input.rawStage,
    viewSource: "live",
    orderKey:
      compareTimelineOrderKeys(existing.orderKey, input.orderKey, "conversation agent live identity") <= 0
        ? existing.orderKey
        : input.orderKey,
    startedAt: Math.min(existing.startedAt, input.observedAt),
    lastObservedAt: Math.max(existing.lastObservedAt, input.observedAt),
  }
  if (updated.orderKey === existing.orderKey && updated.parentSessionID === existing.parentSessionID) {
    setConversationAgentStore("records", index, updated)
    return
  }
  const nextRecords = [...currentRecords]
  nextRecords[index] = updated
  setConversationAgentStore({
    taskID: sourceKey,
    records: applyDepth(sortAgentRecords(nextRecords)),
  })
}

function pendingTargetsForSource(sourceKey: string): Map<string, ConversationAgentTargetRecord> {
  const existing = pendingTargetsBySource.get(sourceKey)
  if (existing) return existing
  const created = new Map<string, ConversationAgentTargetRecord>()
  pendingTargetsBySource.set(sourceKey, created)
  return created
}

function pendingInputPreviewsForSource(
  sourceKey: string,
): Map<string, NonNullable<AgentActivityRecord["inputPreview"]>> {
  const existing = pendingInputPreviewsBySource.get(sourceKey)
  if (existing) return existing
  const created = new Map<string, NonNullable<AgentActivityRecord["inputPreview"]>>()
  pendingInputPreviewsBySource.set(sourceKey, created)
  return created
}

function rememberPendingTodos(sourceKey: string, sessionID: string, snapshot: AgentTodoSnapshot, sequence?: number): void {
  const pending = pendingTodosBySource.get(sourceKey) ?? new Map<string, AgentTodoSnapshot>()
  pending.set(sessionID, pending.has(sessionID) ? newerTodoSnapshot(pending.get(sessionID)!, snapshot) : snapshot)
  boundPending(pending, sessionID, sequence)
  pendingTodosBySource.set(sourceKey, pending)
}

function takePendingTodos(sourceKey: string, sessionID: string): AgentTodoSnapshot | undefined {
  const pending = pendingTodosBySource.get(sourceKey)
  const snapshot = pending?.get(sessionID)
  if (!snapshot) return undefined
  pending!.delete(sessionID)
  if (pending!.size === 0) pendingTodosBySource.delete(sourceKey)
  return snapshot
}

function rememberInputPreview(
  sourceKey: string,
  inputMessageID: string,
  preview: NonNullable<AgentActivityRecord["inputPreview"]>,
  sequence?: number,
): void {
  const pending = pendingInputPreviewsForSource(sourceKey)
  pending.set(inputMessageID, newerInputPreview(pending.get(inputMessageID), preview)!)
  boundPending(pending, inputMessageID, sequence)
}

function takePendingInputPreview(sourceKey: string, inputMessageID: string): AgentActivityRecord["inputPreview"] {
  const pending = pendingInputPreviewsBySource.get(sourceKey)
  const preview = pending?.get(inputMessageID)
  if (!preview) return undefined
  pending!.delete(inputMessageID)
  if (pending!.size === 0) pendingInputPreviewsBySource.delete(sourceKey)
  return preview
}

function rememberPendingTarget(sourceKey: string, target: ConversationAgentTargetRecord): void {
  const pending = pendingTargetsForSource(sourceKey)
  const existing = pending.get(target.inputMessageID)
  if (
    !existing ||
    compareTimelineOrderKeys(
      target.orderKey,
      existing.orderKey,
      `conversation agent pending target ${target.sessionID}`,
    ) >= 0
  ) {
    pending.set(target.inputMessageID, target)
    boundPending(pending, target.inputMessageID)
  }
}

function forgetPendingTargets(sourceKey: string, inputMessageIDs: Set<string>): void {
  const pending = pendingTargetsBySource.get(sourceKey)
  if (!pending) return
  for (const inputMessageID of inputMessageIDs) pending.delete(inputMessageID)
  if (pending.size === 0) pendingTargetsBySource.delete(sourceKey)
}

function pendingTargetsForCurrentRecords(
  sourceKey: string,
  records: AgentActivityRecord[],
): ConversationAgentTargetRecord[] {
  const pending = pendingTargetsBySource.get(sourceKey)
  if (!pending) return []
  const inputMessageIDs = new Set(records.map((record) => record.inputMessageID || record.id))
  const current: ConversationAgentTargetRecord[] = []
  for (const target of pending.values()) {
    if (!inputMessageIDs.has(target.inputMessageID)) continue
    if (!projectedTargetForRecord(target)) {
      pending.delete(target.inputMessageID)
      continue
    }
    current.push(target)
  }
  if (pending.size === 0) pendingTargetsBySource.delete(sourceKey)
  return current
}

function applyTargetRecordsToStore(sourceKey: string, targets: ConversationAgentTargetRecord[]): void {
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

// Only persisted Task sequences share the snapshot cursor. Stream delivery
// cursors and emitted wall times cannot establish that a Part is newer.
const activityChanges = new Map<string, number>()
const removedInputs = new Map<string, number>()
let coveredSequence = 0
function removedAfter(source: string, record: AgentActivityRecord, cursor?: number) {
  const sequence = removedInputs.get(liveActivityPartKey(source, record.sessionID, record.inputMessageID || record.id, ""))
  return sequence !== undefined && (cursor === undefined || sequence > cursor)
}
function rememberChange(source: string, session: string, message: string, part: string, event: any) {
  const sequence = Number(event.sequence)
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || conversationAgentStore.taskID !== source) return
  const key = liveActivityPartKey(source, session, message, part)
  // Sequence evidence is owned by the outstanding snapshot, not the part cache.
  activityChanges.set(key, Math.max(sequence, activityChanges.get(key) ?? 0))
}

function mergeHydratedRecordsWithCurrentSource(
  sourceKey: string,
  recordsBySession: Map<string, AgentActivityRecord>,
  snapshotSequence?: number,
): Map<string, AgentActivityRecord> {
  if (conversationAgentStore.taskID !== sourceKey) return recordsBySession
  const merged = new Map(recordsBySession)
  for (const currentRecord of conversationAgentStore.records.map(
    recordWithCurrentProjectionPreservingCanonicalTarget,
  )) {
    const newer = (message: string, part: string) =>
      snapshotSequence !== undefined &&
      (activityChanges.get(liveActivityPartKey(sourceKey, currentRecord.sessionID, message, part)) ?? 0) >
        snapshotSequence
    const changed = (item: ConversationAgentActivityItem) => newer(item.messageID, item.id) || newer(item.messageID, "")
    if (
      currentRecord.viewSource !== "live" &&
      !currentRecord.activity.some(changed) &&
      !merged.get(currentRecord.id)?.activity.some(changed)
    )
      continue
    if (
      !currentRecord.inputMessageID &&
      [...merged.values()].some((record) => record.sessionID === currentRecord.sessionID && !!record.inputMessageID)
    )
      continue
    const hydratedRecord = merged.get(currentRecord.id)
    if (!hydratedRecord) {
      if (
        snapshotSequence !== undefined &&
        ((currentRecord.lifecycleSequence ?? 0) > snapshotSequence || currentRecord.activity.some(changed))
      )
        merged.set(currentRecord.id, { ...currentRecord })
      continue
    }
    merged.set(
      currentRecord.id,
      mergeHydratedRecordWithCurrentRecord(hydratedRecord, currentRecord, snapshotSequence, changed),
    )
  }
  return merged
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

function liveRawStageFromMessageInfo(info: any): string | null {
  const channel = String(info?.channel || "").trim()
  if (!channel) {
    throw new Error(`conversation agent live view: message info is missing channel. info=${JSON.stringify(info)}`)
  }
  if (channel === "filtered") {
    throw new Error("conversation agent live view: retired hidden channel is invalid")
  }
  if (channel === "main") return null
  return normalizeAgentRole(channel) === "user" ? null : channel
}

function liveEventProperties(event: any): any {
  return event?.properties && typeof event.properties === "object" ? event.properties : event?.payload
}

function liveEventObservedAt(event: any): number {
  const value = Number(event?.emittedAt || event?.emitted_at || event?.timestamp || event?.time?.emitted || 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function livePartHasDisplay(part: any): boolean {
  return messagePartHasDisplayContent(part)
}

function liveMessageRecordTarget(
  sessionID: string,
  messageID: string,
): Pick<AgentActivityRecord, "cardID" | "renderedCardID"> | null {
  const target = renderedConversationCardTargetForMessage(messageID)
  void sessionID
  return target ? agentRenderedTargetFromProjection(target) : null
}

export function applyLiveConversationAgentMessageUpdated(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const info = properties?.info
  if (!info || typeof info !== "object" || Array.isArray(info)) {
    throw new Error("conversation agent live view message.updated missing info")
  }
  const messageID = String(info.id || "")
  const sessionID = String(info.sessionID || "")
  if (!messageID || !sessionID) throw new Error("conversation agent live view missing message id/sessionID")
  const rawStage = liveRawStageFromMessageInfo(info)
  if (!rawStage) return
  if (String(info.role || "").trim() === "user") return
  const inputMessageID = String(info.parentID || "").trim()
  if (!inputMessageID) throw new Error(`conversation agent live message ${messageID} missing inputMessageID`)
  const agentID = String(info.agentID || "").trim()
  if (!agentID) throw new Error(`conversation agent live message ${messageID} missing info.agentID`)
  const sessionAgentID = String(info.sessionAgentID || "").trim()
  if (!sessionAgentID) {
    throw new Error(`conversation agent live message ${messageID} missing info.sessionAgentID`)
  }
  const author = String(info.author || "").trim()
  if (author !== agentID) {
    throw new Error(`conversation agent live message ${messageID} author ${author} does not match agentID ${agentID}`)
  }
  const stage = normalizeAgentRole(rawStage)
  const observedAt = Number(info?.time?.created || 0)
  const orderKey = requireTimelineOrderKey(event?.orderKey, `conversation agent live message ${messageID}`)
  if (typeof info?.orderKey === "string" && info.orderKey.length > 0 && info.orderKey !== orderKey) {
    throw new Error(`conversation agent live message ${messageID} orderKey drift between envelope and info`)
  }
  if (!(observedAt > 0)) {
    throw new Error(`conversation agent live view info.time.created must be positive (got ${info?.time?.created})`)
  }
  const parentSessionID = String(info.parentSessionID || "")
  const completedAt = Number(info?.time?.completed || 0)
  const completed = Number.isFinite(completedAt) && completedAt > 0
  batch(() => {
    upsertLiveConversationAgentIdentity(sourceKey, {
      inputMessageID,
      messageID,
      sessionID,
      parentSessionID,
      agentID: sessionAgentID,
      stage,
      rawStage,
      orderKey,
      observedAt,
    })
    const occurrenceIndex = conversationAgentIndexForOccurrence(conversationAgentStore.records, {
      sessionID,
      inputMessageID,
      messageID,
    })
    if (occurrenceIndex !== undefined) {
      setConversationAgentStore("records", occurrenceIndex, "messageIDs", (current) => [
        ...new Set([...(current ?? []), messageID]),
      ])
    }
    const target = liveMessageRecordTarget(sessionID, messageID)
    if (!target) return
    const nextObservedAt = completed ? Math.max(observedAt, completedAt) : observedAt
    applyTargetRecordsToStore(sourceKey, [
      {
        inputMessageID,
        sessionID,
        parentSessionID,
        agentID: sessionAgentID,
        stage,
        rawStage,
        viewSource: "live",
        orderKey,
        startedAt: observedAt,
        lastObservedAt: nextObservedAt,
        targetMessageID: messageID,
        targetObservedAt: observedAt,
        ...target,
      },
    ])
  })
}

export function advanceLiveConversationAgentTranscriptSequence(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  const sequence = Number(event?.liveSequence || event?.live_sequence || event?.sequence || 0)
  if (!sourceKey || !Number.isInteger(sequence) || sequence <= 0) return
  const properties = liveEventProperties(event)
  const info = properties?.info
  const part = properties?.part
  const sessionID = String(
    properties?.sessionID ||
      (info && typeof info === "object" ? info.sessionID : "") ||
      (part && typeof part === "object" ? part.sessionID : "") ||
      "",
  )
  if (!sessionID || conversationAgentStore.taskID !== sourceKey) return
  const messageID = String(
    properties?.messageID ||
      (info && typeof info === "object" ? info.id : "") ||
      (part && typeof part === "object" ? part.messageID : "") ||
      "",
  )
  if (!messageID) return
  if (event?.type === "message.part.updated" && part && typeof part === "object") {
    const time = part.time
    const streamingText =
      (part.type === "text" || part.type === "reasoning") && typeof time?.start === "number" && time.end === undefined
    const toolDraft = part.type === "tool" && part.state?.status === "pending"
    if (streamingText || toolDraft) {
      const message = projectedConversationMessageFacts([sessionID]).find((item) => item.id === messageID)
      // The live projection already owns these complete intermediate values.
      // Ended Parts and completed Message edits still request canonical reads.
      if (message?.role === "assistant" && message.completed === undefined) return
    }
  }
  const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, { sessionID, messageID })
  if (index === undefined) return
  setConversationAgentStore("records", index, "transcriptSequence", (current) =>
    Math.max(Number(current || 0), sequence),
  )
}

export function applyLiveConversationAgentPartUpdated(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const part = properties?.part
  if (!part || typeof part !== "object" || Array.isArray(part)) return
  const messageID = String(part.messageID || "")
  const sessionID = String(part.sessionID || "")
  if (!messageID || !sessionID) throw new Error("conversation agent live view part missing messageID/sessionID")
  const channel = typeof properties?.channel === "string" ? properties.channel.trim() : ""
  const resolvedRole = typeof properties?.resolvedRole === "string" ? properties.resolvedRole.trim() : ""
  const author = typeof properties?.author === "string" ? properties.author.trim() : ""
  const role = typeof properties?.role === "string" ? properties.role.trim() : ""
  const agentID = typeof properties?.agentID === "string" ? properties.agentID.trim() : ""
  const sessionAgentID = typeof properties?.sessionAgentID === "string" ? properties.sessionAgentID.trim() : ""
  if (!agentID || !sessionAgentID || !channel || !resolvedRole || !role || !author) {
    throw new Error(
      `conversation agent live view message.part.updated for ${messageID} missing top-level agentID/sessionAgentID/role/author/channel/resolvedRole`,
    )
  }
  const rawStage = liveRawStageFromMessageInfo({ channel, role })
  if (!rawStage) return
  if (role !== "user") {
    forgetLiveActivityPart(sourceKey, sessionID, messageID, String(part.id || ""))
    rememberLiveActivityPart(sourceKey, part)
    rememberChange(sourceKey, sessionID, messageID, String(part.id), event)
  }
  if (!livePartHasDisplay(part)) return
  const observedAt = liveEventObservedAt(event)
  if (!(observedAt > 0)) {
    throw new Error("conversation agent live view message.part.updated missing emitted time")
  }
  if (role === "user") {
    const text = conversationUserInputTextForMessage(messageID)
    if (!text) return
    const preview: NonNullable<AgentActivityRecord["inputPreview"]> = {
      text,
      messageID,
      observedAt,
      source: "user_message",
    }
    if (conversationAgentStore.taskID !== sourceKey) {
      rememberInputPreview(sourceKey, messageID, preview, event.sequence)
      return
    }
    const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, {
      sessionID,
      inputMessageID: messageID,
      messageID,
    })
    if (index === undefined) {
      rememberInputPreview(sourceKey, messageID, preview, event.sequence)
      return
    }
    setConversationAgentStore("records", index, "inputPreview", (current) => newerInputPreview(current, preview))
    return
  }
  if (author !== agentID) {
    throw new Error(`conversation agent live part ${messageID} author ${author} does not match agentID ${agentID}`)
  }
  const stage = normalizeAgentRole(rawStage)
  const orderKey = requireTimelineOrderKey(event?.orderKey, `conversation agent live part ${messageID}`)
  const activityOrderKey = requireTimelineOrderKey(
    part.orderKey,
    `conversation agent live activity ${String(part.id || "")}`,
  )
  if (typeof properties?.orderKey === "string" && properties.orderKey.length > 0 && properties.orderKey !== orderKey) {
    throw new Error(`conversation agent live part ${messageID} orderKey drift between envelope and payload`)
  }
  const parentSessionID = String(properties.parentSessionID || "")
  const inputMessageID = String(properties.parentMessageID || "").trim()
  if (!inputMessageID) throw new Error(`conversation agent live part ${messageID} missing inputMessageID`)
  const activity = projectConversationAgentActivityPart({
    ...part,
    orderKey: activityOrderKey,
  })
  batch(() => {
    upsertLiveConversationAgentIdentity(sourceKey, {
      inputMessageID,
      messageID,
      sessionID,
      parentSessionID,
      agentID: sessionAgentID,
      stage,
      rawStage,
      orderKey,
      observedAt,
    })
    const target = liveMessageRecordTarget(sessionID, messageID)
    if (target) {
      applyTargetRecordsToStore(sourceKey, [
        {
          inputMessageID,
          sessionID,
          parentSessionID,
          agentID: sessionAgentID,
          stage,
          rawStage,
          viewSource: "live",
          orderKey,
          startedAt: observedAt,
          lastObservedAt: observedAt,
          targetMessageID: messageID,
          targetObservedAt: observedAt,
          ...target,
        },
      ])
    }
    if (activity) applyConversationAgentActivityToStore(sourceKey, sessionID, activity, observedAt, messageID)
  })
}

export function applyLiveConversationAgentMessageRemoved(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const sessionID = String(properties?.sessionID || "")
  const messageID = String(properties?.messageID || "")
  if (!sessionID || !messageID) {
    throw new Error("conversation agent live Message removal missing sessionID/messageID")
  }
  const info = properties?.info
  if (!info || typeof info !== "object" || Array.isArray(info)) {
    throw new Error("conversation agent live Message removal missing canonical info")
  }
  if (String(info.id || "") !== messageID || String(info.sessionID || "") !== sessionID) {
    throw new Error(`conversation agent live Message removal ${messageID} info identity drift`)
  }
  const role = String(info.role || "")
  if (role !== "user" && role !== "assistant") {
    throw new Error(`conversation agent live Message removal ${messageID} missing canonical role`)
  }
  rememberChange(sourceKey, sessionID, messageID, "", event)
  forgetLiveActivityMessage(sourceKey, sessionID, messageID)
  if (role === "user") {
    forgetPendingTargets(sourceKey, new Set([messageID]))
    takePendingInputPreview(sourceKey, messageID)
    if (conversationAgentStore.taskID !== sourceKey) return
    const key = liveActivityPartKey(sourceKey, sessionID, messageID, "")
    const sequence = Number(event.sequence)
    const removedAt = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : Infinity
    removedInputs.set(key, Math.max(removedInputs.get(key) ?? 0, removedAt))
    const index = conversationAgentIndexForOccurrence(conversationAgentStore.records, {
      sessionID,
      inputMessageID: messageID,
    })
    if (index === undefined) return
    const record = conversationAgentStore.records[index]
    if (!record) return
    for (const occurrenceMessageID of new Set([messageID, ...(record.messageIDs ?? [])])) {
      forgetLiveActivityMessage(sourceKey, sessionID, occurrenceMessageID)
    }

    setConversationAgentStore("records", (records) => records.filter((_, candidateIndex) => candidateIndex !== index))
    return
  }
  if (conversationAgentStore.taskID !== sourceKey) return
  const observedAt = liveEventObservedAt(event)
  setConversationAgentStore("records", (records) =>
    records.map((record) => {
      if (record.sessionID !== sessionID) return record
      const ownsMessage = record.messageIDs?.includes(messageID) === true
      const ownsActivity = record.activity.some((item) => item.messageID === messageID)
      if (!ownsMessage && !ownsActivity) return record
      return {
        ...record,
        lastObservedAt: observedAt > 0 ? Math.max(record.lastObservedAt, observedAt) : record.lastObservedAt,
        messageIDs: record.messageIDs?.filter((candidate) => candidate !== messageID),
        activity: record.activity.filter((item) => item.messageID !== messageID),
      }
    }),
  )
}

export function applyLiveConversationAgentPartDelta(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const partType = String(properties?.partType || "")
  const field = String(properties?.field || "")
  if (partType !== "text") return
  const value = properties?.value
  if (field !== "text" || typeof value !== "string")
    throw new Error("conversation agent live text delta requires complete value")
  const channel = typeof properties?.channel === "string" ? properties.channel.trim() : ""
  const role = typeof properties?.role === "string" ? properties.role.trim() : ""
  const rawStage = liveRawStageFromMessageInfo({ channel, role })
  if (!rawStage || role === "user") return
  const sessionID = String(properties?.sessionID || "")
  const messageID = String(properties?.messageID || "")
  const partID = String(properties?.partID || "")
  if (!sessionID || !messageID || !partID) {
    throw new Error("conversation agent live text delta missing sessionID/messageID/partID")
  }
  const key = liveActivityPartKey(sourceKey, sessionID, messageID, partID)
  const snapshot = liveActivityParts.get(key)
  const initialPart =
    snapshot?.part ??
    projectedConversationPartSnapshot(sessionID, partID) ??
    liveActivityPartFromCurrentStore(sourceKey, sessionID, messageID, partID)
  if (!initialPart) {
    throw new Error(`conversation agent live text delta ${partID} missing initial Part snapshot`)
  }
  if (
    String(initialPart.id || "") !== partID ||
    String(initialPart.sessionID || "") !== sessionID ||
    String(initialPart.messageID || "") !== messageID ||
    initialPart.type !== "text"
  ) {
    throw new Error(`conversation agent live text delta ${partID} initial Part identity drift`)
  }
  const observedAt = liveEventObservedAt(event)
  if (!(observedAt > 0)) throw new Error("conversation agent live text delta missing emitted time")
  const nextPart = {
    ...initialPart,
    text: value,
  }
  rememberChange(sourceKey, sessionID, messageID, partID, event)
  rememberLiveActivityPart(sourceKey, nextPart, observedAt)
  pendingLiveActivityPartKeys.add(key)
  scheduleConversationDeltas(flushLiveConversationAgentPartDeltas)
}

export function applyLiveConversationAgentPartRemoved(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const sessionID = String(properties?.sessionID || "")
  const messageID = String(properties?.messageID || "")
  const partID = String(properties?.partID || "")
  if (!sessionID || !messageID || !partID) {
    throw new Error("conversation agent live Part removal missing sessionID/messageID/partID")
  }
  rememberChange(sourceKey, sessionID, messageID, partID, event)
  forgetLiveActivityPart(sourceKey, sessionID, messageID, partID)
  if (conversationAgentStore.taskID !== sourceKey) return
  let index = conversationAgentIndexForOccurrence(conversationAgentStore.records, { sessionID, messageID })
  if (index === undefined) {
    const matches = conversationAgentStore.records
      .map((record, candidateIndex) => ({ record, candidateIndex }))
      .filter(({ record }) => record.sessionID === sessionID && record.activity.some((item) => item.id === partID))
    if (matches.length > 1) {
      throw new Error(`conversation agent live Part removal ${partID} spans multiple execution occurrences`)
    }
    index = matches[0]?.candidateIndex
  }
  if (index === undefined) return
  const observedAt = liveEventObservedAt(event)
  setConversationAgentStore("records", index, (record) => ({
    ...record,
    lastObservedAt: observedAt > 0 ? Math.max(record.lastObservedAt, observedAt) : record.lastObservedAt,
    activity: record.activity.filter((item) => item.id !== partID),
  }))
}

export function applyLiveConversationAgentTodoUpdated(sourceKeyInput: string, event: any): void {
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

function liveAgentStatusFromSessionStatus(status: any): AgentActivityStatus {
  const type = String(status?.type || "")
  if (type === "streaming" || type === "retry") return "running"
  if (type === "idle") return "idle"
  if (type === "terminal") {
    const reason = String(status?.reason || "")
    if (reason === "error") return "error"
    if (reason === "completed") return "completed"
    if (reason === "coordinated") return "completed"
    if (reason === "aborted") return "skipped"
  }
  throw new Error(`conversation agent live view unknown execution lifecycle: ${JSON.stringify(status)}`)
}

export function applyLiveConversationAgentSessionStatus(sourceKeyInput: string, event: any): void {
  const sourceKey = String(sourceKeyInput || "").trim()
  if (!sourceKey) throw new Error("conversation agent live view requires a source key")
  const properties = liveEventProperties(event)
  const sessionID = String(properties?.sessionID || event.session_id || "")
  if (!sessionID) throw new Error("conversation agent live view execution lifecycle missing sessionID")
  const inputMessageID = String(properties?.inputMessageID || "")
  if (!inputMessageID) throw new Error("conversation agent live view execution lifecycle missing inputMessageID")
  const rawStage = liveRawStageFromMessageInfo(properties)
  if (!rawStage) return
  const agentID = String(properties.agentID || "").trim()
  if (!agentID) throw new Error(`conversation agent live session ${sessionID} missing agentID`)
  const stage = normalizeAgentRole(rawStage)
  const status = liveAgentStatusFromSessionStatus(properties?.status)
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
  if (
    occurrences.some(
      (row) =>
        (row.lifecycleOrderKey && compareTimelineOrderKeys(orderKey, row.lifecycleOrderKey) < 0) ||
        (row !== current && row.orderKey && compareTimelineOrderKeys(orderKey, row.orderKey) < 0) ||
        (current?.orderKey && row.orderKey && compareTimelineOrderKeys(current.orderKey, row.orderKey) < 0),
    )
  )
    return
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
      errorReason: status === "error" ? String(properties?.status?.error || "").trim() || undefined : undefined,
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
        ? String(properties?.status?.error || existing.errorReason || "").trim() || undefined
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
