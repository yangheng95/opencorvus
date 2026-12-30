import {
  messageTurnCardID,
  isUserStage,
  requirePositiveNumber,
  conversationPartIsProjectable,
  roleTitleKey,
  createSessionCardNode,
} from "./identity"
import {
  type MessageInfo,
  type SessionInfo,
  type TimelineProjectionItem,
  type RenderedConversationCardTarget,
  type TimelineSegment,
} from "./contracts"
import { compareTimelineOrderKeys, requireTimelineOrderKey } from "../../utils/timeline-order"
import {
  cardTreeStore,
  type CardNode,
  type CardStatus,
  type CardTerminalReason,
  setCardTreeStore,
} from "../../store/card-tree"
import { roleLabel, userMessageAuthorLabel } from "../../utils/message"
import { isHiddenConversationCard } from "../../utils/chat-bubble"
import { isHiddenTranscriptContextKind } from "../../utils/message-origin"
import { createRoot, createMemo } from "solid-js"
import {
  messages,
  pendingPartFirstMessages,
  sessions,
  projection,
  messageTimeOrder,
  conversationInteractions,
  isMessageTurnCardID,
  bindMessageOccurrence,
  removeCardReferences,
  advanceActiveOccurrence,
} from "./indexes"
import { type CardPart, type ReviewReasoningPart, isBoundaryMessagePart, countPendingUserInputs } from "../../utils/message-part"
import { boardStore } from "../../store/board"
import { interactionToCardSeeds } from "../../utils/interaction"
import { stageAccent } from "../../utils/card-color"
import { habitGuardCardFields, refreshCardMetadata, sameHabitGuardCardFields } from "./message-facts"
import { rebuildCardHierarchy } from "./hierarchy"

function timelineCardID(stage: string, sessionID: string, messageID: string): string {
  return messageTurnCardID(stage, sessionID, messageID)
}

function timelineSegmentKey(message: MessageInfo, session: SessionInfo, stage: string): string {
  return JSON.stringify({
    placement: "top_level",
    sessionID: message.sessionID,
    agentID: isUserStage(stage) ? "" : message.agentID,
    author: isUserStage(stage) ? message.author : undefined,
    // Every persisted user submission owns an independent turn card, timestamp,
    // copy button, and fork/edit boundary — even when an earlier turn stopped
    // before an assistant message persisted or a hook shared the agent's stage.
    userMessageID: isUserStage(stage) || message.role === "user" ? message.id : undefined,
    stage,
    parentSessionID: message.parentSessionID || session.parentSessionID || "",
  })
}

function timelineProjectionItemOrder(left: TimelineProjectionItem, right: TimelineProjectionItem): number {
  const byOrderKey = compareTimelineOrderKeys(left.orderKey, right.orderKey, "visible message segment")
  if (byOrderKey !== 0) return byOrderKey
  const leftID = left.message.id
  const rightID = right.message.id
  return leftID < rightID ? -1 : leftID > rightID ? 1 : 0
}

function renderedCardTargetFromProjectedCardID(
  cardID: string,
  source: {
    orderKey: string
    time: number
    sessionID?: string
    messageID?: string
  },
): RenderedConversationCardTarget | null {
  const card = cardTreeStore.cards[cardID]
  if (!card || isHiddenConversationCard(card, cardTreeStore.cards)) return null
  const orderKey = requireTimelineOrderKey(source.orderKey, `rendered conversation card ${cardID}`)
  const time = requirePositiveNumber(source.time, `rendered conversation card ${cardID} time`)
  return {
    renderedCardID: cardID,
    orderKey,
    time,
    ...(source?.sessionID ? { sessionID: source.sessionID } : {}),
    ...(source?.messageID ? { messageID: source.messageID } : {}),
  }
}

// Only root membership and child links determine reachability. Resolve the
// entire forest once per structural change, including orphan/cycle handling.
// Instantiate on first use after the store and the writer have initialized.
let reachableCards: (() => Set<string>) | undefined

function cardIsRenderedReachable(cardID: string): boolean {
  reachableCards ??= createRoot(() =>
    createMemo(() => {
      const reachable = new Set<string>(cardTreeStore.order)
      for (const id of reachable) {
        const children = cardTreeStore.cards[id]?.childIDs
        if (children) for (const child of children) reachable.add(child)
      }
      return reachable
    }),
  )
  return reachableCards().has(cardID)
}

export function renderedConversationCardTargetForMessage(
  messageIDInput: string,
): RenderedConversationCardTarget | null {
  const messageID = String(messageIDInput || "")
  if (!messageID) return null
  const message = messages.get(messageID) ?? pendingPartFirstMessages.get(messageID)
  if (!message || isHiddenTranscriptContextKind(message.contextKind)) return null
  const session = sessions.get(message.sessionID)
  const cardID = session?.messageCardIDs.get(messageID)
  if (!cardID) return null
  const card = cardTreeStore.cards[cardID]
  if (!card || isHiddenConversationCard(card, cardTreeStore.cards)) return null
  if (!cardIsRenderedReachable(cardID)) return null
  return renderedCardTargetFromProjectedCardID(cardID, {
    orderKey: message.orderKey,
    time: message.time,
    sessionID: message.sessionID,
    messageID,
  })
}

function isReviewStreamPart(part: CardPart): part is ReviewReasoningPart {
  return part?.type === "reasoning" && "partID" in part && part.partID.startsWith("review:integrity:")
}

/** Boundary rows are rebuilt as fresh objects on every regroup and carry a
 *  translated label, so they are compared by value. Every other part is carried
 *  over by reference from the card it already lives in. */
function projectedPartIsUnchanged(existing: CardPart, next: CardPart): boolean {
  if (existing === next) return true
  if (!isBoundaryMessagePart(existing) || !isBoundaryMessagePart(next)) return false
  return (
    existing.messageID === next.messageID &&
    existing.role === next.role &&
    existing.roleLabel === next.roleLabel &&
    existing.time === next.time
  )
}

/** True when the card already in the store is exactly what this regroup derived. */
function projectedCardIsUnchanged(
  existing: CardNode,
  fields: {
    sessionID: string
    parentSessionID: string | undefined
    agentID: string | undefined
    author: string
    messageID: string
    stage: string
    accent: string | undefined
    title: string
    orderKey: string
    time: number
    status: CardStatus
    timeCompleted: number | undefined
    terminalReason: CardTerminalReason | undefined
    errorReason: string | undefined
    errorDetails: string | undefined
    collapsedContexts: NonNullable<CardNode["collapsedContexts"]>
    messageFailures: NonNullable<CardNode["messageFailures"]>
    structuredResponses: NonNullable<CardNode["structuredResponses"]>
    habitGuard: CardNode["habitGuard"]
    habitGuardReviews: CardNode["habitGuardReviews"]
    pendingInputCount: number
    steered: boolean
  },
  parts: readonly CardPart[],
): boolean {
  const current = existing
  if (
    current.sessionID !== fields.sessionID ||
    current.parentSessionID !== fields.parentSessionID ||
    current.agentID !== fields.agentID ||
    current.author !== fields.author ||
    current.messageID !== fields.messageID ||
    current.stage !== fields.stage ||
    current.accent !== fields.accent ||
    current.title !== fields.title ||
    current.orderKey !== fields.orderKey ||
    current.time !== fields.time ||
    current.status !== fields.status ||
    current.timeCompleted !== fields.timeCompleted ||
    current.terminalReason !== fields.terminalReason ||
    current.errorReason !== fields.errorReason ||
    current.errorDetails !== fields.errorDetails ||
    (current.pendingInputCount ?? 0) !== fields.pendingInputCount ||
    Boolean(current.steered) !== fields.steered
  ) {
    return false
  }
  const contexts = existing.collapsedContexts ?? []
  if (
    contexts.length !== fields.collapsedContexts.length ||
    contexts.some(
      (entry, index) =>
        entry.messageID !== fields.collapsedContexts[index]!.messageID ||
        entry.kind !== fields.collapsedContexts[index]!.kind,
    )
  )
    return false
  const failures = existing.messageFailures ?? []
  if (failures.length !== fields.messageFailures.length) return false
  for (let index = 0; index < failures.length; index += 1) {
    const current = failures[index],
      next = fields.messageFailures[index]
    if (
      current.messageID !== next.messageID ||
      current.reason !== next.reason ||
      current.details !== next.details ||
      current.cancelled !== next.cancelled
    )
      return false
  }
  const currentParts = existing.parts ?? []
  const responses = existing.structuredResponses ?? []
  if (responses.length !== fields.structuredResponses.length) return false
  for (let index = 0; index < responses.length; index += 1) {
    const current = responses[index],
      next = fields.structuredResponses[index]
    if (current.messageID !== next.messageID || current.text !== next.text) return false
  }
  if (!sameHabitGuardCardFields(existing, fields)) return false
  if (currentParts.length !== parts.length) return false
  for (let index = 0; index < currentParts.length; index += 1) {
    if (!projectedPartIsUnchanged(currentParts[index], parts[index])) return false
  }
  return true
}

function collectTimelineParts(messageIDs: Set<string>): Map<string, CardPart[]> {
  const byMessage = new Map<string, CardPart[]>()
  const seenPartIDs = new Set<string>()
  for (const card of Object.values(cardTreeStore.cards)) {
    for (const part of card?.parts || []) {
      if (!part || isBoundaryMessagePart(part)) continue
      if (!conversationPartIsProjectable(part)) continue
      const messageID = String(part.messageID || "")
      if (!messageIDs.has(messageID)) continue
      const partID = String(part.id || "")
      if (partID && seenPartIDs.has(partID)) continue
      if (partID) seenPartIDs.add(partID)
      const list = byMessage.get(messageID)
      if (list) list.push(part)
      else byMessage.set(messageID, [part])
    }
  }
  for (const [messageID, parts] of byMessage) {
    parts.sort((left, right) => compareTimelineOrderKeys(left.orderKey, right.orderKey, `message ${messageID} parts`))
  }
  return byMessage
}

function clearTimelinePartIndexes(messageIDs: Set<string>): void {
  for (const session of sessions.values()) {
    for (const [partID, target] of [...session.partIndex]) {
      const part = cardTreeStore.cards[target.cardID]?.parts?.[target.index]
      const indexedMessageID =
        part?.messageID || (partID.startsWith("__boundary__:") ? partID.slice(partID.lastIndexOf(":") + 1) : "")
      if (messageIDs.has(String(indexedMessageID || ""))) {
        session.partIndex.delete(partID)
      }
    }
  }
}

function clearMessageCardOwnership(cardIDs: ReadonlySet<string>): void {
  if (!cardIDs.size) return
  for (const session of sessions.values()) {
    for (const [messageID, mappedCardID] of [...session.messageCardIDs]) {
      if (cardIDs.has(mappedCardID)) session.messageCardIDs.delete(messageID)
    }
    for (const [inputMessageID, mappedCardID] of [...session.occurrenceCardIDs]) {
      if (cardIDs.has(mappedCardID)) session.occurrenceCardIDs.delete(inputMessageID)
    }
    if (session.activeCardID && cardIDs.has(session.activeCardID)) {
      session.activeCardID = undefined
      session.activeMessageID = undefined
    }
  }
}

/** Rebuild ordinary message segment card ownership from the authoritative
 *  message timeline. Live `message.*` events are ephemeral and can arrive
 *  out of chronological order. Only an immediately adjacent message with
 *  the same segment key is absorbed into the previous segment card. */
export function regroupTimelineSegments(
  opts: {
    deferHierarchy?: boolean
    updatedMessageID?: string
    removedFromCardID?: string
    refreshAllMetadata?: boolean
  } = {},
): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredTimelineRegroup = true
    if (!opts.deferHierarchy) projection.deferredHierarchyRebuild = true
    return
  }
  const timelineMessages = new Map<string, MessageInfo>()
  for (const message of pendingPartFirstMessages.values()) timelineMessages.set(message.id, message)
  for (const message of messages.values()) timelineMessages.set(message.id, message)
  const ordered = [...timelineMessages.values()]
    .filter((message) => sessions.has(message.sessionID))
    .sort(messageTimeOrder)
  if (ordered.length === 0) return
  const projectionItems: TimelineProjectionItem[] = []
  for (const message of ordered) {
    const session = sessions.get(message.sessionID)
    if (!session) continue
    projectionItems.push({ orderKey: message.orderKey, message })
  }
  projectionItems.sort(timelineProjectionItemOrder)
  const boundaryKeys = conversationInteractions(boardStore.board)
    .flatMap((interaction) => interactionToCardSeeds(interaction))
    .map((seed) => seed.info.orderKey)
  for (const session of sessions.values()) {
    for (const cardID of session.occurrenceCardIDs.values()) {
      const card = cardTreeStore.cards[cardID]
      if (card?.kind !== "agent" || card.messageID || !card.orderKey) continue
      boundaryKeys.push(card.orderKey)
    }
  }
  boundaryKeys.sort((left, right) => compareTimelineOrderKeys(left, right, "timeline segment boundary"))
  let boundaryIndex = 0

  const segments: TimelineSegment[] = []
  const desiredCardByMessage = new Map<string, string>()
  const targetMessageIDs = new Set<string>()
  let previousAdjacentSegment: TimelineSegment | undefined
  let previousMessageOrderKey = ""
  const executionSegments = new Map<string, TimelineSegment>()
  const pendingExecutionMessages = new Map<string, MessageInfo[]>()

  for (const item of projectionItems) {
    const message = item.message
    const session = sessions.get(message.sessionID)
    if (!session) continue
    const stage = message.stage || session.stage
    const key = timelineSegmentKey(message, session, stage)
    const executionKey =
      message.role === "assistant" && message.parentMessageID
        ? JSON.stringify([key, message.parentMessageID])
        : undefined
    if (message.metadataOnly) {
      if (!executionKey) continue
      const owner = executionSegments.get(executionKey)
      if (owner) {
        owner.messages.push(message)
        desiredCardByMessage.set(message.id, owner.cardID)
        targetMessageIDs.add(message.id)
      } else {
        const pending = pendingExecutionMessages.get(executionKey) ?? []
        pending.push(message)
        pendingExecutionMessages.set(executionKey, pending)
      }
      continue
    }
    while (
      previousMessageOrderKey &&
      boundaryIndex < boundaryKeys.length &&
      compareTimelineOrderKeys(boundaryKeys[boundaryIndex]!, previousMessageOrderKey, "segment start") <= 0
    ) {
      boundaryIndex++
    }
    const boundary = boundaryKeys[boundaryIndex]
    const breaksAdjacency =
      boundary !== undefined && compareTimelineOrderKeys(boundary, message.orderKey, "segment end") < 0
    let segment = !breaksAdjacency && previousAdjacentSegment?.key === key ? previousAdjacentSegment : undefined
    if (!segment) {
      const cardID = timelineCardID(stage, message.sessionID, message.id)
      segment = { key, cardID, session, stage, messages: [] }
      segments.push(segment)
    }
    previousAdjacentSegment = segment
    if (executionKey) {
      for (const retained of pendingExecutionMessages.get(executionKey) ?? []) {
        segment.messages.push(retained)
        desiredCardByMessage.set(retained.id, segment.cardID)
        targetMessageIDs.add(retained.id)
      }
      pendingExecutionMessages.delete(executionKey)
      executionSegments.set(executionKey, segment)
    }
    segment.messages.push(message)
    desiredCardByMessage.set(message.id, segment.cardID)
    targetMessageIDs.add(message.id)
    previousMessageOrderKey = message.orderKey
  }
  if (segments.length === 0) return

  const oldOwnedCardIDs = new Set<string>()
  for (const session of sessions.values()) {
    for (const cardID of session.messageCardIDs.values()) {
      if (isMessageTurnCardID(cardID)) oldOwnedCardIDs.add(cardID)
    }
  }

  const partsByMessage = collectTimelineParts(targetMessageIDs)
  clearTimelinePartIndexes(targetMessageIDs)

  const activeBySession = new Map<string, { messageID: string; cardID: string; orderKey: string }>()
  for (const message of ordered) {
    const cardID = desiredCardByMessage.get(message.id)
    if (!cardID) continue
    const current = activeBySession.get(message.sessionID)
    if (!current || compareTimelineOrderKeys(message.orderKey, current.orderKey, "active session message") >= 0) {
      activeBySession.set(message.sessionID, { messageID: message.id, cardID, orderKey: message.orderKey })
    }
  }

  for (const [messageID, cardID] of desiredCardByMessage) {
    const message = timelineMessages.get(messageID)
    const session = message ? sessions.get(message.sessionID) : undefined
    if (session && message) {
      session.messageCardIDs.set(messageID, cardID)
      const occurrenceInputMessageID = message.role === "user" ? message.id : message.parentMessageID
      if (occurrenceInputMessageID)
        bindMessageOccurrence(session, occurrenceInputMessageID, cardID, message.role === "user")
    }
  }

  const inputsWithAssistant = new Set<string>()
  for (const segment of segments) {
    if (isUserStage(segment.stage)) continue
    for (const message of segment.messages) {
      if (message.role === "assistant" && message.parentMessageID && (!message.metadataOnly || !!message.settlement?.errorReason)) {
        inputsWithAssistant.add(message.parentMessageID)
      }
    }
  }

  const updatedCardID = opts.updatedMessageID && desiredCardByMessage.get(opts.updatedMessageID)
  for (const segment of segments) {
    segment.messages.sort(messageTimeOrder)
    const displayMessages = segment.messages.filter(
      (message) => !message.metadataOnly || !!message.settlement?.errorReason,
    )
    const first = displayMessages[0]
    if (!first) continue
    const existing = cardTreeStore.cards[segment.cardID]
    const latest = segment.messages.at(-1)!
    const userHasAssistantSettlement =
      isUserStage(segment.stage) && segment.messages.some((message) => inputsWithAssistant.has(message.id))
    const occurrenceInput = latest.role === "user" ? latest.id : latest.parentMessageID
    const lifecycle =
      !userHasAssistantSettlement && segment.session.occurrenceCardIDs.get(occurrenceInput) === segment.cardID
        ? segment.session.occurrenceIdentities.get(occurrenceInput)?.lifecycle
        : undefined
    const settlement = userHasAssistantSettlement
      ? undefined
      : lifecycle?.terminalReason
        ? lifecycle
        : (latest.settlement ?? lifecycle)
    const failure = userHasAssistantSettlement
      ? undefined
      : latest.settlement?.errorReason
        ? latest.settlement
        : settlement
    const hasCurrentAssistant = latest.role === "assistant" && latest.serverTimeConfirmed
    const clearLiveFailure = hasCurrentAssistant || userHasAssistantSettlement
    const active = activeBySession.get(first.sessionID)?.cardID === segment.cardID
    const status: CardStatus = (() => {
      if (isUserStage(segment.stage)) return "completed"
      if (settlement) return settlement.cardStatus
      if (active) {
        if (hasCurrentAssistant) return "running"
        if (existing?.status === "error") return "error"
        if (existing?.terminalReason) return existing.status ?? "completed"
        return "running"
      }
      return existing?.status === "error" ? "error" : "completed"
    })()
    const projectedFields = {
      sessionID: first.sessionID,
      parentSessionID: segment.session.parentSessionID || undefined,
      agentID: isUserStage(segment.stage) ? undefined : first.agentID,
      author: first.author,
      messageID: first.id,
      stage: segment.stage,
      accent: !isUserStage(segment.stage) && segment.stage ? stageAccent(segment.stage) : undefined,
      title: roleTitleKey(segment.stage),
      orderKey: first.orderKey,
      time: segment.messages[0].time,
      latestMessageTime: displayMessages.at(-1)?.time ?? latest.time,
      status,
      timeCompleted: settlement?.timeCompleted ?? (clearLiveFailure ? undefined : existing?.timeCompleted),
      terminalReason: settlement?.terminalReason ?? (clearLiveFailure ? undefined : existing?.terminalReason),
      errorReason: failure?.errorReason ?? (clearLiveFailure ? undefined : existing?.errorReason),
      errorDetails: failure ? failure.errorDetails : clearLiveFailure ? undefined : existing?.errorDetails,
      ...habitGuardCardFields(displayMessages),
      collapsedContexts: displayMessages.flatMap(({ id, contextKind }) =>
        contextKind ? [{ messageID: id, kind: contextKind }] : [],
      ),
      messageFailures: displayMessages.flatMap((message) =>
        message.settlement?.errorReason
          ? [
              {
                messageID: message.id,
                reason: message.settlement.errorReason,
                details: message.settlement.errorDetails,
                cancelled: message.settlement.terminalReason === "aborted",
              },
            ]
          : [],
      ),
      structuredResponses: displayMessages.flatMap((message) =>
        message.structuredResponse !== undefined
          ? [
              {
                messageID: message.id,
                text: message.structuredResponse,
              },
            ]
          : [],
      ),
      pendingInputCount: countPendingUserInputs(segment.messages),
      steered: segment.messages.some((message) => message.role === "user" && message.deliveryLane === "next_step"),
    }

    // The part index is authoritative for live updates and was just cleared for
    // every target message, so it is rebuilt whether or not the card itself
    // changed. Only the store write below is conditional.
    const rebuiltParts: CardPart[] = existing?.parts?.filter(isReviewStreamPart) ?? []
    for (const [index, message] of displayMessages.entries()) {
      if (index > 0 || message.settlement?.errorReason || message.structuredResponse !== undefined) {
        const boundaryKey = `__boundary__:${segment.session.sessionID}:${message.id}`
        const boundary: CardPart = {
          type: "boundary",
          messageID: message.id,
          role: message.stage,
          roleLabel:
            isUserStage(message.stage) ? userMessageAuthorLabel(message.author) : roleLabel(message.stage),
          time: message.time > 0 ? message.time : undefined,
        }
        segment.session.partIndex.set(boundaryKey, {
          cardID: segment.cardID,
          index: rebuiltParts.length,
        })
        rebuiltParts.push(boundary)
      }
      for (const part of partsByMessage.get(message.id) || []) {
        const partID = String(part.id || "")
        if (partID) {
          segment.session.partIndex.set(partID, {
            cardID: segment.cardID,
            index: rebuiltParts.length,
          })
        }
        rebuiltParts.push(part)
      }
    }

    // A regroup re-derives every segment, but one new message changes at most
    // its own segment and the one it split. Writing an identical projection back
    // is not free: it hands a fresh `parts` array to every mounted card, invalidates
    // their memos, and dirties the whole subtree-stats chain. Skip the write when
    // the derived projection is the one already in the store.
    if (existing && projectedCardIsUnchanged(existing, projectedFields, rebuiltParts)) {
      // An unchanged display can still have a new usage receipt or lose a metadata-only owner.
      if (opts.refreshAllMetadata || segment.cardID === updatedCardID || segment.cardID === opts.removedFromCardID) {
        refreshCardMetadata(segment.cardID, segment.session, segment.messages)
      }
      continue
    }

    const base =
      existing ??
      createSessionCardNode(
        segment.cardID,
        segment.stage,
        isUserStage(segment.stage) ? undefined : first.agentID,
        first.orderKey,
        first.time,
        first.sessionID,
        first.id,
        [],
        [],
        segment.session.parentSessionID,
      )
    setCardTreeStore("cards", segment.cardID, { ...base, ...projectedFields, parts: rebuiltParts })
    refreshCardMetadata(segment.cardID, segment.session, segment.messages)
  }

  for (const segment of segments) oldOwnedCardIDs.delete(segment.cardID)
  clearMessageCardOwnership(oldOwnedCardIDs)
  for (const cardID of oldOwnedCardIDs) removeCardReferences(cardID)

  for (const [sessionID, active] of activeBySession) {
    const session = sessions.get(sessionID)
    if (!session) continue
    session.activeMessageID = active.messageID
    session.activeCardID = active.cardID
    const activeMessage = timelineMessages.get(active.messageID)
    const occurrenceInputMessageID = activeMessage?.role === "user" ? activeMessage.id : activeMessage?.parentMessageID
    if (occurrenceInputMessageID) {
      advanceActiveOccurrence(session, occurrenceInputMessageID, active.orderKey, active.cardID)
    }
  }

  if (!opts.deferHierarchy) rebuildCardHierarchy()
}

export function conversationUserInputTextForMessage(messageIDInput: string): string {
  const messageID = String(messageIDInput || "")
  if (!messageID) return ""
  return (collectTimelineParts(new Set([messageID])).get(messageID) || [])
    .filter((part) => part?.type === "text")
    .map((part) => String(part?.text || "").trim())
    .filter(Boolean)
    .join("\n\n")
}
