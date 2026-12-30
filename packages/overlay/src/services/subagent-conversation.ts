import type { Part, TaskConversationSessionResponse } from "@opencorvus-ai/sdk"
import { isRecord } from "./tree/event-identity"
import {
  conversationHistoryPath, CONVERSATION_HISTORY_PAGE_LIMIT, olderCursor, type ConversationCursor,
} from "./conversation-history-path"
import { boardStore, type BoardSource } from "../store/board"
import { readTaskHistoryWindow } from "./conversation-history-page-reader"
import type { CardNode } from "../store/card-tree"
import type { AgentActivityRecord } from "../utils/agent-activity"
import { isHiddenControlTextPart, isHiddenTranscriptMessage, isVisibleTranscriptContextKind, messageContextKind } from "../utils/message-origin"
import {
  assistantMessageFailure, conversationMessageHasDisplayContent, countPendingUserInputs,
  isCardBodyMessagePart,
} from "../utils/message-part"
import { isGoalControllerMessage, orderedMessageParts, roleLabel } from "../utils/message"
import { compareTimelineOrderKeys, requireTimelineOrderKeyDomain } from "../utils/timeline-order"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"
import {
  type SubagentTranscriptMessage, type SubagentConversationTranscript as Transcript, liveMessageFromInfo,
} from "./subagent-conversation-live"
export {
  type SubagentTranscriptMessage,
  type SubagentConversationLiveProjection, type SubagentConversationUpdate,
  publishSubagentConversationUpdate, listenSubagentConversationUpdates, listenCompletedConversationTools,
  createSubagentConversationLiveProjection, observeSubagentConversationLiveEvent,
  reconcileSubagentConversationLive, projectSubagentConversationLive,
} from "./subagent-conversation-live"

export type SubagentConversationTranscript = Transcript & { events?: TaskConversationSessionResponse["events"] }

export interface SubagentConversationTarget {
  cursor?: ConversationCursor
  source: BoardSource
  sessionID: string
  directory: string
  authority: ApiAuthority
}

export function subagentConversationTargetKey(input: SubagentConversationTarget): string {
  return JSON.stringify({
    source: input.source,
    cursor: input.cursor,
    sessionID: input.sessionID.trim(),
    directory: input.directory.trim(),
    authority: input.authority,
  })
}

export const SUBAGENT_TRANSCRIPT_REFRESH_INTERVAL_MS = 120

export interface SubagentTranscriptRefreshController {
  observe(target: string, revision: string, ready?: boolean): void
  invalidate(target: string, ready?: boolean): void
  dispose(): void
}

/**
 * Convert bursty transcript revisions into bounded refresh work. The first
 * observation for a target belongs to the resource's immediate initial load;
 * later revisions share one timer, one in-flight refresh, and at most one
 * trailing refresh when more revisions arrive during that request. Committed
 * source snapshots use the same queue even when their live revision is unchanged.
 */
export function createSubagentTranscriptRefreshController(
  refresh: () => unknown | Promise<unknown>,
  intervalMs = SUBAGENT_TRANSCRIPT_REFRESH_INTERVAL_MS,
): SubagentTranscriptRefreshController {
  let target = ""
  let revision = ""
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight = false
  let pending = false
  let disposed = false

  const clearTimer = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  const schedule = () => {
    if (disposed || !target || timer !== undefined || inFlight) return
    const scheduledGeneration = generation
    timer = setTimeout(
      () => {
        timer = undefined
        if (disposed || scheduledGeneration !== generation || !target) return
        inFlight = true
        pending = false
        void Promise.resolve().then(refresh)
          .catch(() => undefined)
          .finally(() => {
            if (disposed || scheduledGeneration !== generation) return
            inFlight = false
            if (!pending) return
            schedule()
          })
      },
      Math.max(0, intervalMs),
    )
  }

  return {
    observe(nextTarget, nextRevision, ready = true) {
      if (disposed) return
      if (nextTarget !== target) {
        generation += 1
        clearTimer()
        target = nextTarget
        revision = nextRevision
        inFlight = false
        pending = false
        return
      }
      if (!target) return
      if (nextRevision !== revision) {
        revision = nextRevision
        pending = true
      }
      if (!pending || !ready || inFlight) return
      schedule()
    },
    invalidate(currentTarget, ready = true) {
      if (disposed || !target || currentTarget !== target) return
      pending = true
      if (ready && !inFlight) schedule()
    },
    dispose() {
      disposed = true
      generation += 1
      clearTimer()
      target = ""
      revision = ""
      inFlight = false
      pending = false
    },
  }
}

/** Exact selected-session transcript revision.
 *
 * The full transcript remains owned by the backend route. This bounded key
 * follows only canonical facts that can change that selected Session's
 * rendered transcript; broad Conversation-tree versions and TODO-only progress
 * must never become network request identity. */
export function subagentConversationTranscriptRevision(
  record: Pick<AgentActivityRecord, "sessionID" | "transcriptSequence">,
): string {
  return JSON.stringify([record.sessionID, Math.max(0, Number(record.transcriptSequence || 0))])
}

function messageSource(info: Record<string, unknown>): string {
  const extra = isRecord(info.extra) ? info.extra : {}
  return String(info.originSource || info.source || extra.source || "")
}

function collapsedContext(message: SubagentTranscriptMessage) {
  const kind = messageContextKind({
    role: String(message.info.role || ""),
    author: String(message.info.author || ""),
    channel: String(message.info.channel || message.stage),
    source: messageSource(message.info),
  }, message.info.extra)
  return isVisibleTranscriptContextKind(kind) ? [{ messageID: message.messageID, kind }] : []
}

/** Project one exact child session's content and identity. The Dock binds the
 * selected execution's clock when assembling the complete presentation card.
 * Message boundaries remain inside that one continuous card. */
export function projectSubagentConversationCard(
  conversation: SubagentConversationTranscript,
  status: CardNode["status"],
): Omit<CardNode, "time" | "timeCompleted"> | null {
  const messages = conversation.messages.filter(
    (message) =>
      conversationMessageHasDisplayContent(message) &&
      !isGoalControllerMessage(message.info) &&
      !isHiddenTranscriptMessage({ info: message.info, parts: message.parts, fallbackChannel: message.stage }),
  )
  const first = messages[0]
  if (!first) return null
  const last = messages.at(-1) ?? first
  const messageFailures = messages.flatMap((message) => {
    const failure = assistantMessageFailure(message.info)
    return failure ? [{ messageID: message.messageID, ...failure }] : []
  })
  const failedMessageIDs = new Set(messageFailures.map((failure) => failure.messageID))
  const parts: CardNode["parts"] = []
  for (const [index, message] of messages.entries()) {
    const role = message.info.role
    const fileMessageRole = role === "user" || role === "assistant" ? role : undefined
    if (index > 0 || failedMessageIDs.has(message.messageID)) {
      parts.push({
        type: "boundary",
        messageID: message.messageID,
        role: message.stage,
        roleLabel: roleLabel(message.stage),
        time: message.time,
      })
    }
    for (const part of orderedMessageParts({
      parts: message.parts.filter((part) => isCardBodyMessagePart(part) && !isHiddenControlTextPart(part)),
    })) {
      parts.push({
        ...part,
        messageID: String(part.messageID || message.messageID),
        sessionID: String(part.sessionID || message.sessionID),
        ...(part.type === "file" ? { fileMessageRole } : {}),
      })
    }
  }
  return {
    id: `subagent-transcript:${conversation.sessionID}`,
    kind: "agent",
    sessionID: conversation.sessionID,
    agentID: last.agentID,
    messageID: first.messageID,
    stage: last.stage,
    role: last.stage,
    status,
    messageFailures,
    pendingInputCount: countPendingUserInputs(conversation.messages.map(message => message.info)),
    title: last.agentID,
    parts,
    childIDs: [],
    collapsedContexts: messages.flatMap(collapsedContext),
    orderKey: first.orderKey,
  }
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function requireArray<T = unknown>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value
}

function subagentConversationPath(input: {
  source: BoardSource
  sessionID: string
  directory: string
  cursor?: ConversationCursor
  afterSequence?: number
  afterLiveEpoch?: number
  afterEventSequence?: number
}): string {
  const task = input.source.kind === "task"
  const path = conversationHistoryPath(task ? input.source : { kind: "session", id: input.sessionID }, {
    directory: input.directory,
    afterEventSequence: input.afterEventSequence,
    limit: CONVERSATION_HISTORY_PAGE_LIMIT,
    ...(task ? { member: input.sessionID } : { scope: "session" as const }),
    ...(input.cursor ?? { before: undefined }),
  })
  if (!task || input.cursor || input.afterEventSequence !== undefined || input.afterSequence === undefined) return path
  const resume = new URLSearchParams({
    after_live_sequence: String(Math.max(0, input.afterSequence)),
    after_live_epoch: String(Math.max(0, Number(input.afterLiveEpoch || 0))),
  })
  return `${path}&${resume}`
}

export async function loadSubagentConversation(input: {
  cursor?: ConversationCursor
  authority?: ApiAuthority
  source: BoardSource
  sessionID: string
  directory: string
  afterSequence?: number
  afterLiveEpoch?: number
  signal?: AbortSignal
}): Promise<SubagentConversationTranscript> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const sessionID = String(input.sessionID || "").trim()
  const directory = String(input.directory || "").trim()
  if (!sessionID) throw new Error("subagent conversation requires a sessionID")
  if (!directory) throw new Error(`subagent conversation ${sessionID} requires a project directory`)
  const epoch = boardStore.selectEpoch
  const assertActive = () => {
    assertApiAuthorityCurrent(authority)
    input.signal?.throwIfAborted()
    if (boardStore.selectEpoch !== epoch) throw new DOMException("Member selection superseded", "AbortError")
  }
  const target = { ...input, sessionID, directory, authority }
  const options = { signal: input.signal, authority }
  if (input.source.kind === "task") {
    const page = await readTaskHistoryWindow(input.source.id, (afterEventSequence) =>
      apiJson<TaskConversationSessionResponse>(subagentConversationPath({ ...target, afterEventSequence }), options),
      assertActive,
    )
    assertActive()
    return { ...parseSubagentConversation(target, page), events: page.events }
  }
  const payload = requireObject(await apiJson(subagentConversationPath(target), options), `subagent conversation ${sessionID}`)
  assertActive()
  return parseSubagentConversation(target, payload)
}

/** Shared hydration parser for HTTP reads and the ordered Session connection snapshot. */
export function parseSubagentConversation(
  input: SubagentConversationTarget,
  payload: Record<string, unknown>,
): SubagentConversationTranscript {
  const { sessionID } = input
  const transcript = requireArray(payload.transcript, `subagent conversation ${sessionID} transcript`)
  const view = requireObject(payload.view, `subagent conversation ${sessionID} view`)
  const viewMessages = requireArray(view.messages, `subagent conversation ${sessionID} view.messages`)
  const transcriptByMessageID = new Map<string, { info: Record<string, unknown>; parts: Part[] }>()
  for (const item of transcript) {
    const message = requireObject(item, `subagent conversation ${sessionID} transcript message`)
    const info = requireObject(message.info, `subagent conversation ${sessionID} message.info`)
    const messageID = String(info.id || "")
    if (!messageID) throw new Error(`subagent conversation ${sessionID} transcript message missing id`)
    if (transcriptByMessageID.has(messageID)) {
      throw new Error(`subagent conversation ${sessionID} contains duplicate message ${messageID}`)
    }
    transcriptByMessageID.set(messageID, { info, parts: requireArray<Part>(message.parts, "transcript message parts") })
  }

  const membership = new Map<string, { sessionID: string }>()
  for (const raw of requireArray(view.sessions, `subagent conversation ${sessionID} view.sessions`)) {
    const session = requireObject(raw, `subagent conversation ${sessionID} session`)
    if (!session.sessionID || !session.agentID)
      throw new Error(`subagent conversation ${sessionID} session has incomplete identity`)
    for (const id of requireArray(session.messageIDs, `subagent conversation ${sessionID} session.messageIDs`)) {
      if (typeof id !== "string" || !id || membership.has(id))
        throw new Error(`subagent conversation ${sessionID} invalid message membership ${id}`)
      membership.set(id, { sessionID: String(session.sessionID) })
    }
  }
  const messages: SubagentTranscriptMessage[] = []
  for (const [messageID, message] of transcriptByMessageID) {
    const owner = membership.get(messageID)
    if (!owner || owner.sessionID !== String(message.info.sessionID || ""))
      throw new Error(`subagent conversation ${sessionID} message ${messageID} session identity drift`)
    if (!String(message.info.sessionAgentID || "").trim())
      throw new Error(`subagent conversation ${sessionID} message ${messageID} missing session actor identity`)
    const parts = message.parts
    for (const part of parts) {
      if (!part?.id || part.messageID !== messageID || part.sessionID !== owner.sessionID)
        throw new Error(`subagent conversation ${sessionID} message ${messageID} Part owner drift`)
      requireTimelineOrderKeyDomain(part.orderKey, `subagent conversation Part ${part.id}`, "part")
    }
    if (owner.sessionID === sessionID) messages.push(liveMessageFromInfo(sessionID, messageID, message.info, parts))
  }
  for (const messageID of membership.keys())
    if (!transcriptByMessageID.has(messageID))
      throw new Error(`subagent conversation ${sessionID} missing transcript message ${messageID}`)
  const visibleIDs = new Set<string>()
  for (const raw of viewMessages) {
    const meta = requireObject(raw, `subagent conversation ${sessionID} view message`)
    const messageID = String(meta.messageID || "")
    if (visibleIDs.has(messageID))
      throw new Error(`subagent conversation ${sessionID} duplicate view message ${messageID}`)
    visibleIDs.add(messageID)
    const original = transcriptByMessageID.get(messageID)
    if (!original) throw new Error(`subagent conversation ${sessionID} missing transcript message ${messageID}`)
    const actual = liveMessageFromInfo(String(original.info.sessionID || ""), messageID, original.info, original.parts)
    if (
      meta.sessionID !== actual.sessionID ||
      meta.sessionAgentID !== String(original.info.sessionAgentID) ||
      meta.agentID !== actual.agentID ||
      meta.stage !== actual.stage ||
      meta.time !== actual.time ||
      meta.orderKey !== actual.orderKey ||
      (String(meta.parentSessionID || "") || undefined) !== actual.parentSessionID
    )
      throw new Error(`subagent conversation ${sessionID} message ${messageID} view identity drift`)
  }
  messages.sort((left, right) =>
    compareTimelineOrderKeys(left.orderKey, right.orderKey, `subagent conversation ${sessionID}`),
  )
  const lastLiveSequence = Math.max(0, Number(payload.lastLiveSequence || 0))
  const liveEpoch = input.source.kind === "task" ? Math.max(0, Number(payload.liveEpoch || 0)) : 0
  const transcriptMode = input.source.kind === "task" ? String(payload.transcriptMode || "") : "snapshot"
  if (transcriptMode !== "snapshot" && transcriptMode !== "delta") {
    throw new Error(`subagent conversation ${sessionID} transcriptMode must be snapshot or delta`)
  }
  const removedMessageIDs = requireArray(
    payload.removedMessageIDs ?? [],
    `subagent conversation ${sessionID} removedMessageIDs`,
  )
    .map((value) => String(value || ""))
    .filter(Boolean)
  return {
    older: olderCursor(payload.history),
    targetKey: subagentConversationTargetKey({
      source: input.source,
      cursor: input.cursor,
      sessionID,
      directory: input.directory,
      authority: input.authority,
    }),
    sessionID,
    messages,
    lastLiveSequence,
    liveEpoch,
    transcriptMode,
    removedMessageIDs,
  }
}

export function mergeSubagentConversation(
  current: SubagentConversationTranscript,
  delta: SubagentConversationTranscript,
): SubagentConversationTranscript {
  if (current.targetKey !== delta.targetKey) return delta
  const replacesMembership =
    delta.transcriptMode === "snapshot" ||
    current.liveEpoch !== delta.liveEpoch ||
    delta.lastLiveSequence < current.lastLiveSequence
  // A snapshot or a new stream epoch supersedes the preceding exclusion window.
  // Retain the immediately displaced tail for racing live updates.
  const removedMessageIDs = new Set([...(replacesMembership ? [] : current.removedMessageIDs), ...delta.removedMessageIDs])
  const removedParts = new Map<string, Set<string>>()
  for (const transcript of replacesMembership ? [delta] : [current, delta]) {
    for (const [messageID, partIDs] of Object.entries(transcript.removedPartIDs ?? {})) {
      const removed = removedParts.get(messageID) ?? new Set<string>()
      for (const partID of partIDs) removed.add(partID)
      removedParts.set(messageID, removed)
    }
  }
  const previousMessages = new Map(current.messages.map((message) => [message.messageID, message]))
  const retireParts = (message: SubagentTranscriptMessage) => {
    const removed = removedParts.get(message.messageID) ?? new Set<string>()
    for (const part of message.parts) removed.add(part.id)
    removedParts.set(message.messageID, removed)
  }
  if (replacesMembership) {
    // A refreshed snapshot owns membership. Retain exclusions for known prior
    // members so an older live Info cannot reintroduce them after this read.
    for (const message of current.messages) removedMessageIDs.add(message.messageID)
  }
  for (const message of current.messages) {
    if (removedMessageIDs.has(message.messageID)) retireParts(message)
  }
  const merged = new Map((replacesMembership ? [] : current.messages).map((message) => [message.messageID, message]))
  for (const messageID of removedMessageIDs) merged.delete(messageID)
  for (const message of delta.messages) {
    // Each returned Message owns its complete presented Part membership;
    // accepted live fields may still be ahead of those Parts' text checkpoints.
    const previous = previousMessages.get(message.messageID)
    if (previous) retireParts(previous)
    const removed = removedParts.get(message.messageID)
    if (removed) {
      for (const part of message.parts) removed.delete(part.id)
      if (removed.size === 0) removedParts.delete(message.messageID)
    }
    merged.set(message.messageID, message)
    removedMessageIDs.delete(message.messageID)
  }
  const messages = [...merged.values()].sort((left, right) =>
    compareTimelineOrderKeys(left.orderKey, right.orderKey, `subagent conversation ${current.sessionID}`),
  )
  // Bound the live tail as new turns arrive. The first retained message
  // becomes the same exclusive history cursor used for a fresh snapshot.
  const overflow = messages.length - CONVERSATION_HISTORY_PAGE_LIMIT
  if (overflow > 0) messages.splice(0, overflow)
  const first = messages[0]
  const retained = new Set(messages.map(message => message.messageID))
  const exclusionLimit = CONVERSATION_HISTORY_PAGE_LIMIT
  return {
    targetKey: current.targetKey,
    events: replacesMembership ? delta.events : current.events,
    older: overflow > 0 && first
      ? { before: first.time, beforeOrderKey: first.orderKey, beforeID: first.messageID }
      : replacesMembership ? delta.older : current.older,
    sessionID: current.sessionID,
    messages,
    lastLiveSequence: delta.lastLiveSequence,
    liveEpoch: delta.liveEpoch,
    transcriptMode: delta.transcriptMode,
    removedMessageIDs: [...removedMessageIDs].slice(-exclusionLimit),
    removedPartIDs: Object.fromEntries([...removedParts]
      .filter(([id, ids]) => retained.has(id) && ids.size > 0)
      .map(([id, ids]) => [id, [...ids].slice(-exclusionLimit)])),
  }
}
