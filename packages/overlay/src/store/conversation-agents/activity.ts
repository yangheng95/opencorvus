import { batch } from "solid-js"
import { cancelConversationDeltas } from "../../services/conversation-deltas"
import type { AgentActivityRecord } from "../../utils/agent-activity"
import {
  projectConversationAgentActivityPart,
  type ConversationAgentActivityItem,
} from "@opencorvus-ai/transport-protocol"
import { mergeConversationAgentActivity } from "./model"
import {
  recordWithCurrentProjectionPreservingCanonicalTarget,
  mergeHydratedRecordWithCurrentRecord,
} from "./projection"
import {
  conversationAgentStore,
  setConversationAgentStore,
  conversationAgentIndexForOccurrence,
  LIVE_ACTIVITY_PART_LIMIT,
} from "./state"

type LiveActivityPartSnapshot = {
  sourceKey: string
  sessionID: string
  messageID: string
  partID: string
  part: Record<string, unknown>
  observedAt: number
}
export const liveActivityParts = new Map<string, LiveActivityPartSnapshot>()
export const pendingLiveActivityPartKeys = new Set<string>()

export function liveActivityPartKey(sourceKey: string, sessionID: string, messageID: string, partID: string): string {
  return `${sourceKey}\u0000${sessionID}\u0000${messageID}\u0000${partID}`
}

export function liveActivityPartFromCurrentStore(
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

export function rememberLiveActivityPart(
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

export function forgetLiveActivityPart(sourceKey: string, sessionID: string, messageID: string, partID: string): void {
  const key = liveActivityPartKey(sourceKey, sessionID, messageID, partID)
  liveActivityParts.delete(key)
  pendingLiveActivityPartKeys.delete(key)
}

export function forgetLiveActivityMessage(sourceKey: string, sessionID: string, messageID: string): void {
  for (const [key, snapshot] of liveActivityParts) {
    if (snapshot.sourceKey !== sourceKey || snapshot.sessionID !== sessionID || snapshot.messageID !== messageID)
      continue
    liveActivityParts.delete(key)
    pendingLiveActivityPartKeys.delete(key)
  }
}

export function clearLiveActivityParts(sourceKey?: string): void {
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

export function applyConversationAgentActivityToStore(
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

// Only persisted Task sequences share the snapshot cursor. Stream delivery
// cursors and emitted wall times cannot establish that a Part is newer.
export const activityChanges = new Map<string, number>()
export const removedInputs = new Map<string, number>()

export function removedAfter(source: string, record: AgentActivityRecord, cursor?: number) {
  const sequence = removedInputs.get(liveActivityPartKey(source, record.sessionID, record.inputMessageID || record.id, ""))
  return sequence !== undefined && (cursor === undefined || sequence > cursor)
}
export function rememberChange(source: string, session: string, message: string, part: string, event: { sequence?: number }) {
  const sequence = Number(event.sequence)
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || conversationAgentStore.taskID !== source) return
  const key = liveActivityPartKey(source, session, message, part)
  // Sequence evidence is owned by the outstanding snapshot, not the part cache.
  activityChanges.set(key, Math.max(sequence, activityChanges.get(key) ?? 0))
}

export function mergeHydratedRecordsWithCurrentSource(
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
