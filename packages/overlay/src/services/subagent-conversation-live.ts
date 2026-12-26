import type { Part } from "@opencorvus-ai/sdk"
import { eventProperties, eventTaskID, isRecord } from "./tree/event-identity"
import { CONVERSATION_HISTORY_PAGE_LIMIT, type ConversationCursor } from "./conversation-history-path"
import type { BoardSource } from "../store/board"
import { conversationMessageDisplayStage } from "../utils/message-origin"
import { compareTimelineOrderKeys, requireTimelineOrderKeyDomain } from "../utils/timeline-order"

export interface SubagentTranscriptMessage {
  messageID: string
  sessionID: string
  agentID: string
  stage: string
  parentSessionID?: string
  time: number
  orderKey: string
  info: Record<string, unknown>
  parts: Part[]
}

export interface SubagentConversationTranscript {
  older?: ConversationCursor
  targetKey: string
  sessionID: string
  messages: SubagentTranscriptMessage[]
  lastLiveSequence: number
  liveEpoch: number
  transcriptMode: "snapshot" | "delta"
  removedMessageIDs: string[]
  /** Sparse exclusions derived from prior authoritative reads of this target. */
  removedPartIDs?: Record<string, string[]>
}

export interface SubagentConversationLiveProjection {
  watermark?: { epoch: number; sequence: number }
  sessionID: string
  messageInfos: Record<string, Record<string, unknown>>
  parts: Record<
    string,
    {
      messageID: string
      partID: string
      snapshot?: Part
      fields: Record<string, string>
      removed?: boolean
    }
  >
  removedMessages: Record<string, unknown>
}

export type SubagentConversationUpdate =
  | { kind: "live"; source?: BoardSource; event: unknown }
  | { kind: "snapshot"; source: BoardSource; watermark?: { sequence: number; epoch: number }; transcript: readonly Pick<SubagentTranscriptMessage, "info" | "parts">[] }

type SubagentConversationListener = (update: SubagentConversationUpdate) => void

const subagentConversationListeners = new Set<SubagentConversationListener>()

export function publishSubagentConversationUpdate(update: SubagentConversationUpdate): void {
  for (const listener of subagentConversationListeners) listener(update)
}

export function listenSubagentConversationUpdates(listener: SubagentConversationListener): () => void {
  subagentConversationListeners.add(listener)
  return () => subagentConversationListeners.delete(listener)
}

/** Local tools arrive as live parts. A peer commit replaces the selected
 * transcript tail. In either case the host owns the actual control state. */
export function listenCompletedConversationTools(sessionID: string, tools: readonly string[], notify: () => void): () => void {
  const receipts = new Set<string>()
  let covered: { source: string; epoch: number; sequence: number } | undefined
  const sourceKey = (source: BoardSource) => JSON.stringify([source.kind, source.id, source.directory])
  function completedKey(source: BoardSource, messageID: string, part: Part) {
    if (part?.type !== "tool" || part.state?.status !== "completed" || !tools.includes(part.tool)) return
    if (!messageID || !part.id || (part.sessionID && part.sessionID !== sessionID) ||
        (part.messageID && part.messageID !== messageID)) return
    return JSON.stringify([sourceKey(source), sessionID, messageID, part.id])
  }
  function accept(key: string) {
    if (receipts.has(key)) return false
    receipts.add(key)
    if (receipts.size > CONVERSATION_HISTORY_PAGE_LIMIT) receipts.delete(receipts.values().next().value)
    return true
  }
  const unsubscribe = listenSubagentConversationUpdates((update) => {
    if (update.kind === "snapshot") {
      const source = sourceKey(update.source)
      if (update.watermark) {
        if (covered?.source === source && covered.epoch === update.watermark.epoch &&
            update.watermark.sequence < covered.sequence) return
        covered = { source, ...update.watermark }
      }
      const recent: string[] = []
      // Scan the newest matching tools first. An oversized snapshot must not
      // evict its own receipt window on each reconnect.
      for (let i = update.transcript.length - 1; i >= 0 && recent.length < CONVERSATION_HISTORY_PAGE_LIMIT; i--) {
        const message = update.transcript[i]
        if (message.info?.sessionID !== sessionID) continue
        for (let j = message.parts.length - 1; j >= 0 && recent.length < CONVERSATION_HISTORY_PAGE_LIMIT; j--) {
          const part = message.parts[j]
          const key = completedKey(update.source, String(message.info.id || part.messageID || ""), part)
          if (key) recent.push(key)
        }
      }
      let changed = false
      for (const key of recent.reverse()) if (accept(key)) changed = true
      if (changed) notify()
      return
    }
    if (liveEventType(update.event) !== "message.part.updated") return
    const identity = liveEventIdentity(update.event)
    const task = eventTaskID(update.event)
    const source = update.source ?? (task ? { kind: "task" as const, id: task } : { kind: "session" as const, id: sessionID })
    if (covered?.source === sourceKey(source) && isRecord(update.event) &&
        update.event.live_epoch === covered.epoch && Number(update.event.live_sequence) <= covered.sequence) return
    if (identity.sessionID !== sessionID) return
    const key = completedKey(source, identity.messageID, identity.properties.part)
    if (key && accept(key)) notify()
  })
  return () => {
    unsubscribe()
    receipts.clear()
  }
}

export function createSubagentConversationLiveProjection(sessionID: string): SubagentConversationLiveProjection {
  return {
    sessionID: sessionID.trim(),
    messageInfos: {},
    parts: {},
    removedMessages: {},
  }
}

function liveEventType(event: unknown): string {
  return event && typeof event === "object" && !Array.isArray(event)
    ? String((event as Record<string, unknown>).type || "")
    : ""
}

function liveEventIdentity(event: unknown) {
  const properties = eventProperties(event)
  return {
    sessionID: String(properties.sessionID || properties.info?.sessionID || properties.part?.sessionID || ""),
    messageID: String(properties.messageID || properties.info?.id || properties.part?.messageID || ""),
    partID: String(properties.partID || properties.part?.id || ""),
    properties,
  }
}

function livePartKey(messageID: string, partID: string): string {
  return JSON.stringify([messageID, partID])
}

/**
 * Compact exact selected-Session message events into an overlay for the
 * persisted transcript. Full snapshots supersede older field values; each
 * subsequent delta supplies its complete field independently of that prefix.
 */
export function observeSubagentConversationLiveEvent(
  current: SubagentConversationLiveProjection,
  event: unknown,
): SubagentConversationLiveProjection {
  if (current.watermark && isRecord(event) && event.live_epoch === current.watermark.epoch &&
      Number(event.live_sequence) <= current.watermark.sequence) return current
  const type = liveEventType(event)
  const identity = liveEventIdentity(event)
  if (type === "message.moved" && current.sessionID) {
    const { sourceSessionID, info, parts: incomingParts } = identity.properties
    if (!sourceSessionID || !info?.id || !info.sessionID || !Array.isArray(incomingParts) || sourceSessionID === info.sessionID) {
      throw new Error("member conversation Move requires original source and complete target bundle")
    }
    if (current.sessionID === sourceSessionID) {
      return { ...current, removedMessages: { ...current.removedMessages, [info.id]: event } }
    }
    if (current.sessionID !== info.sessionID) return current
    const parts = Object.fromEntries(Object.entries(current.parts).filter(([, part]) => part.messageID !== info.id))
    for (const part of incomingParts) {
      if (!part?.id || part.messageID !== info.id || part.sessionID !== info.sessionID) {
        throw new Error("member conversation Move Part ownership mismatch")
      }
      parts[livePartKey(info.id, part.id)] = {
        messageID: info.id, partID: part.id, snapshot: { ...part }, fields: {},
      }
    }
    const removedMessages = { ...current.removedMessages }
    delete removedMessages[info.id]
    return { ...current, messageInfos: { ...current.messageInfos, [info.id]: { ...info } }, parts, removedMessages }
  }
  if (!current.sessionID || identity.sessionID !== current.sessionID || !identity.messageID) return current

  if (type === "message.updated") {
    const info = identity.properties.info
    if (!info || typeof info !== "object" || Array.isArray(info)) return current
    const removedMessages = { ...current.removedMessages }
    delete removedMessages[identity.messageID]
    return {
      ...current,
      messageInfos: { ...current.messageInfos, [identity.messageID]: { ...info } },
      removedMessages,
    }
  }

  if (type === "message.removed") {
    return { ...current, removedMessages: { ...current.removedMessages, [identity.messageID]: event } }
  }

  if (!identity.partID) return current
  const key = livePartKey(identity.messageID, identity.partID)
  const previous = current.parts[key]

  if (type === "message.part.updated") {
    const part = identity.properties.part
    if (!part || typeof part !== "object" || Array.isArray(part)) return current
    return {
      ...current,
      parts: {
        ...current.parts,
        [key]: {
          messageID: identity.messageID,
          partID: identity.partID,
          snapshot: { ...part },
          fields: {},
        },
      },
    }
  }

  if (type === "message.part.delta") {
    const field = String(identity.properties.field || "")
    const value = identity.properties.value
    if (field !== "text" || typeof value !== "string")
      throw new Error("message.part.delta requires text field and complete value")
    return {
      ...current,
      parts: {
        ...current.parts,
        [key]: {
          messageID: identity.messageID,
          partID: identity.partID,
          snapshot: previous?.snapshot,
          fields: { ...(previous?.fields ?? {}), [field]: value },
        },
      },
    }
  }

  if (type === "message.part.removed") {
    return {
      ...current,
      parts: {
        ...current.parts,
        [key]: {
          messageID: identity.messageID,
          partID: identity.partID,
          fields: {},
          removed: true,
        },
      },
    }
  }

  return current
}

/** A read can retire durable observations received before it started, but
 * cannot acknowledge unpersisted text fields or events received during it. */
export function reconcileSubagentConversationLive(
  incoming: SubagentConversationTranscript,
  observed: SubagentConversationLiveProjection,
  current: SubagentConversationLiveProjection,
): SubagentConversationLiveProjection {
  if (incoming.sessionID !== current.sessionID || observed.sessionID !== current.sessionID) return current
  const messages = new Map(incoming.messages.map((message) => [message.messageID, message]))
  const removed = new Set(incoming.removedMessageIDs)
  const covers = (id: string) => incoming.transcriptMode === "snapshot" || messages.has(id) || removed.has(id)
  let messageInfos = current.messageInfos
  let parts = current.parts
  let removedMessages = current.removedMessages
  for (const [id, info] of Object.entries(observed.messageInfos)) {
    if (!covers(id) || current.messageInfos[id] !== info) continue
    if (messageInfos === current.messageInfos) messageInfos = { ...messageInfos }
    delete messageInfos[id]
  }
  for (const [key, change] of Object.entries(observed.parts)) {
    if (!covers(change.messageID) || current.parts[key] !== change) continue
    const message = messages.get(change.messageID)
    const persisted = message?.parts.some((part) => part.id === change.partID)
    const hasFields = Object.keys(change.fields).length > 0
    if (message && !persisted && !change.removed) {
      // Reasoning is omitted from the presented transcript; empty text is not.
      // Pending Tool input is explicitly ephemeral until validation commits it.
      if (change.snapshot?.type === "reasoning" || (!change.snapshot && hasFields)) continue
      if (change.snapshot?.type === "tool" && (change.snapshot.state as { status?: string })?.status === "pending") continue
    }
    if (message && persisted && hasFields && !change.removed) {
      if (!change.snapshot) continue
      if (parts === current.parts) parts = { ...parts }
      parts[key] = { messageID: change.messageID, partID: change.partID, fields: change.fields }
      continue
    }
    if (parts === current.parts) parts = { ...parts }
    delete parts[key]
  }
  for (const [id, event] of Object.entries(observed.removedMessages)) {
    if (!covers(id) || current.removedMessages[id] !== event) continue
    if (removedMessages === current.removedMessages) removedMessages = { ...removedMessages }
    delete removedMessages[id]
  }
  const watermark = incoming.liveEpoch > 0
    ? { epoch: incoming.liveEpoch, sequence: incoming.lastLiveSequence } : undefined
  if (messageInfos === current.messageInfos && parts === current.parts && removedMessages === current.removedMessages &&
      watermark?.epoch === current.watermark?.epoch && watermark?.sequence === current.watermark?.sequence) return current
  return { ...current, messageInfos, parts, removedMessages, watermark }
}

export function liveMessageFromInfo(
  sessionID: string,
  messageID: string,
  info: Record<string, unknown>,
  parts: Part[],
): SubagentTranscriptMessage {
  const ownerSessionID = String(info.sessionID || "")
  const agentID = String(info.agentID || "")
  const role = String(info.role || "")
  const author = String(info.author || "")
  const channel = String(info.channel || "")
  // The message bridge represents an absent origin marker as an empty string.
  // The persisted conversation view accepts that value too; only the field's
  // type is required for live messages.
  const source = info.originSource
  const time = Number((info.time as Record<string, unknown> | undefined)?.created || 0)
  if (
    ownerSessionID !== sessionID ||
    !agentID ||
    !role ||
    !author ||
    !channel ||
    typeof source !== "string" ||
    !(time > 0)
  ) {
    throw new Error(`subagent conversation ${sessionID} live message ${messageID} has incomplete identity`)
  }
  return {
    messageID,
    sessionID: ownerSessionID,
    agentID,
    stage: conversationMessageDisplayStage({ role, author, channel, source }),
    parentSessionID: String(info.parentSessionID || "") || undefined,
    time,
    orderKey: requireTimelineOrderKeyDomain(
      info.orderKey,
      `subagent conversation ${sessionID} live message ${messageID}`,
      "message",
    ),
    info,
    parts,
  }
}

export function projectSubagentConversationLive(
  base: SubagentConversationTranscript,
  live: SubagentConversationLiveProjection,
): SubagentConversationTranscript {
  if (base.sessionID !== live.sessionID) return base
  if (
    Object.keys(live.removedMessages).length === 0 &&
    Object.keys(live.messageInfos).length === 0 &&
    Object.keys(live.parts).length === 0
  ) {
    return base
  }
  const removedMessageIDs = new Set([...base.removedMessageIDs, ...Object.keys(live.removedMessages)])
  const changesByMessageID = new Map<string, SubagentConversationLiveProjection["parts"][string][]>()
  for (const change of Object.values(live.parts)) {
    const changes = changesByMessageID.get(change.messageID) ?? []
    changes.push(change)
    changesByMessageID.set(change.messageID, changes)
  }
  const projectParts = (messageID: string, persistedParts: Part[], completedAssistant = false) => {
    const changes = changesByMessageID.get(messageID) ?? []
    const removedPartIDs = new Set(base.removedPartIDs?.[messageID])
    const parts = [...persistedParts]
    for (const change of changes) {
      if (removedPartIDs.has(change.partID)) continue
      const index = parts.findIndex((part) => String(part?.id || "") === change.partID)
      if (change.removed) {
        if (index >= 0) parts.splice(index, 1)
        continue
      }
      const persisted = index >= 0 ? parts[index] : undefined
      const source = change.snapshot ?? persisted
      if (!source || typeof source !== "object" || Array.isArray(source)) continue
      // Assistant completion seals ordinary Part content. A retained live
      // prefix cannot undo the completed canonical value or revive a draft.
      // Tool outcomes and appended compaction checkpoints have separate facts.
      const type = persisted?.type ?? source.type
      if (completedAssistant && type !== "tool") {
        if (persisted || type !== "compaction") continue
      }
      if (
        persisted?.type === "tool" &&
        (persisted.state?.status === "completed" || persisted.state?.status === "error")
      ) continue
      if (completedAssistant && type === "tool" && !persisted) continue
      const next = { ...source }
      for (const [field, value] of Object.entries(change.fields)) {
        next[field] = value
      }
      if (index >= 0) parts[index] = next
      else parts.push(next)
    }
    // Replay keeps publication order: a later revision of an earlier Part can
    // follow a newer Part. Match the canonical transcript's Part order.
    return parts.sort((left, right) =>
      compareTimelineOrderKeys(left.orderKey, right.orderKey, `subagent conversation ${messageID} live parts`),
    )
  }
  const messages = base.messages
    .filter((message) => !removedMessageIDs.has(message.messageID))
    .map((message) => {
      const changes = changesByMessageID.get(message.messageID) ?? []
      if (!live.messageInfos[message.messageID] && changes.length === 0) return message
      const time = message.info.time as { completed?: unknown } | undefined
      const completedAssistant = message.info.role === "assistant" && typeof time?.completed === "number"
      return {
        ...message,
        info: completedAssistant ? message.info : live.messageInfos[message.messageID] ?? message.info,
        parts: projectParts(message.messageID, message.parts, completedAssistant),
      }
    })
  const persistedMessageIDs = new Set(messages.map((message) => message.messageID))
  for (const [messageID, info] of Object.entries(live.messageInfos)) {
    if (persistedMessageIDs.has(messageID) || removedMessageIDs.has(messageID)) continue
    messages.push(liveMessageFromInfo(base.sessionID, messageID, info, projectParts(messageID, [])))
  }
  messages.sort((left, right) =>
    compareTimelineOrderKeys(left.orderKey, right.orderKey, `subagent conversation ${base.sessionID} live projection`),
  )
  return { ...base, messages }
}
