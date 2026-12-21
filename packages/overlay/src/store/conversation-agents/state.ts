import { createStore } from "solid-js/store"
import { createMemo, createRoot } from "solid-js"
import type { AgentActivityRecord } from "../../utils/agent-activity"
import type { BoardSource } from "../board"
import { compareTimelineOrderKeys } from "../../utils/timeline-order"
import {
  type ConversationAgentStore,
  type ConversationAgentTargetRecord,
  type AgentTodoSnapshot,
  conversationAgentSourceKey,
  newerTodoSnapshot,
  newerInputPreview,
} from "./model"
import { recordForSource, projectedTargetForRecord } from "./projection"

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

export function conversationAgentIndexForOccurrence(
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

export const pendingTargetsBySource = new Map<string, Map<string, ConversationAgentTargetRecord>>()
export const pendingInputPreviewsBySource = new Map<string, Map<string, NonNullable<AgentActivityRecord["inputPreview"]>>>()
export const pendingTodosBySource = new Map<string, Map<string, AgentTodoSnapshot>>()
export const LIVE_ACTIVITY_PART_LIMIT = 512
const pendingSequences = new WeakMap<object, number>()
function boundPending<T extends object>(map: Map<string, T>, id: string, sequence?: number) {
  const value = map.get(id)!
  if (sequence) pendingSequences.set(value, Math.max(pendingSequences.get(value) ?? 0, sequence))
  // Unresolved metadata is reconstructible from the next authoritative view.
  if (map.size > LIVE_ACTIVITY_PART_LIMIT) map.delete(map.keys().next().value!)
}

export function settlePending<T extends object>(sources: Map<string, Map<string, T>>, source: string, cursor?: number) {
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

export function recordsForExecutionOccurrence(sourceKey: string, sessionID: string): AgentActivityRecord[] {
  const records = conversationAgentStore.taskID === sourceKey ? conversationAgentStore.records : []
  const scoped = records.filter((record) => record.sessionID !== sessionID || !!record.inputMessageID)
  if (scoped.length !== records.length) setConversationAgentStore("records", scoped)
  return scoped
}

export function pendingTargetsForSource(sourceKey: string): Map<string, ConversationAgentTargetRecord> {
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

export function rememberPendingTodos(sourceKey: string, sessionID: string, snapshot: AgentTodoSnapshot, sequence?: number): void {
  const pending = pendingTodosBySource.get(sourceKey) ?? new Map<string, AgentTodoSnapshot>()
  pending.set(sessionID, pending.has(sessionID) ? newerTodoSnapshot(pending.get(sessionID)!, snapshot) : snapshot)
  boundPending(pending, sessionID, sequence)
  pendingTodosBySource.set(sourceKey, pending)
}

export function takePendingTodos(sourceKey: string, sessionID: string): AgentTodoSnapshot | undefined {
  const pending = pendingTodosBySource.get(sourceKey)
  const snapshot = pending?.get(sessionID)
  if (!snapshot) return undefined
  pending!.delete(sessionID)
  if (pending!.size === 0) pendingTodosBySource.delete(sourceKey)
  return snapshot
}

export function rememberInputPreview(
  sourceKey: string,
  inputMessageID: string,
  preview: NonNullable<AgentActivityRecord["inputPreview"]>,
  sequence?: number,
): void {
  const pending = pendingInputPreviewsForSource(sourceKey)
  pending.set(inputMessageID, newerInputPreview(pending.get(inputMessageID), preview)!)
  boundPending(pending, inputMessageID, sequence)
}

export function takePendingInputPreview(sourceKey: string, inputMessageID: string): AgentActivityRecord["inputPreview"] {
  const pending = pendingInputPreviewsBySource.get(sourceKey)
  const preview = pending?.get(inputMessageID)
  if (!preview) return undefined
  pending!.delete(inputMessageID)
  if (pending!.size === 0) pendingInputPreviewsBySource.delete(sourceKey)
  return preview
}

export function rememberPendingTarget(sourceKey: string, target: ConversationAgentTargetRecord): void {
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

export function forgetPendingTargets(sourceKey: string, inputMessageIDs: Set<string>): void {
  const pending = pendingTargetsBySource.get(sourceKey)
  if (!pending) return
  for (const inputMessageID of inputMessageIDs) pending.delete(inputMessageID)
  if (pending.size === 0) pendingTargetsBySource.delete(sourceKey)
}

export function pendingTargetsForCurrentRecords(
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
