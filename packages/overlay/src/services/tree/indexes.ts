import type { Part } from "@opencorvus-ai/sdk"
import type { Board } from "../../store/board"
import type { Interaction } from "../../utils/interaction"
import type { PermissionInteraction } from "../../utils/permission-interaction"
import type { QuestionInteraction } from "../../utils/question-interaction"
import {
  type MessageInfo,
  type SessionInfo,
  type PendingPartFirstMessageInfo,
  type ProjectedSessionStatus,
  type BufferedPartDelta,
  type ProjectionPrerequisiteEntity,
  type PartTarget,
  type RunningReviewPayload,
} from "./contracts"
import {
  flushCardStats as flushCardStatsNow,
  markCardStatsRemoved,
  markCardStatsDirty,
} from "../../store/card-tree-stats"
import { createSignal, batch } from "solid-js"
import {
  markCardTreeVisibleChanged as markCardTreeVisibleChangedNow,
  publishCardTreeVisibleNow,
  cardTreeStore,
  replaceCardTreeOrder,
  setCardTreeStore,
  type CardNode,
} from "../../store/card-tree"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { produce } from "solid-js/store"
import { isUserStage } from "./identity"
import { compareTimelineOrderKeys, requireTimelineOrderKey } from "../../utils/timeline-order"
import { normalizeToolPartRecord } from "../../utils/tool"
import { type CardPart, isBoundaryMessagePart } from "../../utils/message-part"

export const projection = {
  latestTimelineMessage: undefined as MessageInfo | undefined,
  projectionDeferralDepth: 0,
  deferredTimelineRegroup: false,
  deferredHierarchyRebuild: false,
  deferredBoardProjection: false,
  deferredTopLevelRebuild: false,
  deferredStatsFlush: false,
  deferredVisibleChange: false,
}

export const sessions = new Map<string, SessionInfo>()

export const messages = new Map<string, MessageInfo>()

export const pendingPartFirstMessages = new Map<string, PendingPartFirstMessageInfo>()

/** Server-authoritative message.moved provenance so a pre-move HTTP response
 *  arriving after SSE `message.moved` is recognized as superseded instead of
 *  throwing an owner mismatch or regressing the moved owner. */
export const movedMessageSources = new Map<string, { sourceSessionID: string; targetSessionID: string }>()

export const pendingSessionStatus = new Map<string, ProjectedSessionStatus>()

export const standaloneInteractions = new Map<string, QuestionInteraction | PermissionInteraction>()

export const bufferedPartDeltas = new Map<string, BufferedPartDelta>()

export function flushCardStats(): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredStatsFlush = true
    return
  }
  flushCardStatsNow()
}

// Text deltas alter display aggregates, never message membership, tool
// receipts or usage facts. Publish their dependencies only at fact boundaries.
const [conversationFactsVersion, publishConversationFacts] = createSignal(0)
export { conversationFactsVersion }

export function markCardTreeVisibleChanged(): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredVisibleChange = true
    return
  }
  publishConversationFacts((version) => version + 1)
  markCardTreeVisibleChangedNow()
}

// ── Display-aggregate settlement ──
//
// `flushCardStats` recomputes a touched card's own aggregates by walking all of
// its parts and then bubbling to its ancestors, so its cost tracks the size of
// the card, not the size of the change. Running it once per event made it the
// single most expensive thing the live path did.
//
// It is a display cache — collapsed-bubble counters, the latest-activity line,
// the header usage strip — and nothing that resolves identity or placement
// reads it. The projection the agent rail reads back synchronously right after
// each write (card order, hierarchy, message→card ownership) therefore stays
// synchronous; only this cache is coalesced.
//
// The frame callback runs before the browser paints, so a frame is never
// painted from a stale cache. Events landing in the same frame collapse into
// one recompute per touched card because the dirty set already dedupes.
const cardStatsSettlementFrame = createAnimationFrameScheduler(() => {
  cardStatsSettlementScheduled = false
  settleCardTreeDisplayAggregates()
})

let cardStatsSettlementScheduled = false

/** Coalescing needs the host's frame clock to decide when "before the next
 *  paint" is. Where there is none there is also nothing to paint, so the same
 *  settlement runs immediately instead — same result, no coalescing. */
function hostSchedulesFrames(): boolean {
  return typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function"
}

function settleCardTreeDisplayAggregates(): void {
  batch(() => {
    flushCardStats()
    // Already inside the frame that will paint: publish now so the projection
    // token never runs ahead of the aggregates it is meant to publish.
    if (projection.projectionDeferralDepth > 0) markCardTreeVisibleChanged()
    else publishCardTreeVisibleNow()
  })
}

/** Settle a pending frame's aggregates now. A deferred projection block owns
 *  its own settlement, so it must start from a settled cache rather than race a
 *  frame scheduled by the live events that came before it. */
export function settlePendingCardTreeDisplayAggregates(): void {
  if (!cardStatsSettlementScheduled) return
  cardStatsSettlementScheduled = false
  cardStatsSettlementFrame.cancel()
  settleCardTreeDisplayAggregates()
}

export function cancelCardTreeDisplayAggregateSettlement(): void {
  if (!cardStatsSettlementScheduled) return
  cardStatsSettlementScheduled = false
  cardStatsSettlementFrame.cancel()
}

export function scheduleCardTreeDisplayAggregates(): void {
  if (!hostSchedulesFrames()) {
    settleCardTreeDisplayAggregates()
    return
  }
  if (cardStatsSettlementScheduled) return
  cardStatsSettlementScheduled = true
  cardStatsSettlementFrame.schedule()
}

export function applyVisibleCardTreeEvent(handler: () => void): void {
  batch(() => {
    handler()
    if (projection.projectionDeferralDepth) projection.deferredVisibleChange = true
    else publishConversationFacts((version) => version + 1)
  })
  scheduleCardTreeDisplayAggregates()
}

export class ProjectionPrerequisiteError extends Error {
  readonly code = "projection_prerequisite_missing" as const
  readonly eventType: string
  readonly missingEntity: ProjectionPrerequisiteEntity
  readonly missingID: string
  readonly sessionID?: string

  constructor(input: {
    eventType: string
    missingEntity: ProjectionPrerequisiteEntity
    missingID: string
    sessionID?: string
  }) {
    super(
      `${input.eventType}: missing ${input.missingEntity} projection ${input.missingID}` +
        (input.sessionID ? ` in session ${input.sessionID}` : ""),
    )
    this.name = "ProjectionPrerequisiteError"
    this.eventType = input.eventType
    this.missingEntity = input.missingEntity
    this.missingID = input.missingID
    this.sessionID = input.sessionID
  }
}

export function isProjectionPrerequisiteError(error: unknown): error is ProjectionPrerequisiteError {
  return error instanceof ProjectionPrerequisiteError && error.code === "projection_prerequisite_missing"
}

export function requireSessionProjection(sessionID: string, eventType: string): SessionInfo {
  const session = sessions.get(sessionID)
  if (!session) {
    throw new ProjectionPrerequisiteError({
      eventType,
      missingEntity: "session",
      missingID: sessionID,
      sessionID,
    })
  }
  return session
}

export function requirePartProjection(session: SessionInfo, partID: string, eventType: string): PartTarget {
  const target = session.partIndex.get(partID)
  if (!target) {
    throw new ProjectionPrerequisiteError({
      eventType,
      missingEntity: "part",
      missingID: partID,
      sessionID: session.sessionID,
    })
  }
  return target
}

export function requireMessageCardProjection(session: SessionInfo, messageID: string, eventType: string): string {
  const cardID = session.messageCardIDs.get(messageID)
  if (!cardID) {
    throw new ProjectionPrerequisiteError({
      eventType,
      missingEntity: "message",
      missingID: messageID,
      sessionID: session.sessionID,
    })
  }
  return cardID
}

export function removeCardReferences(cardID: string): void {
  if (cardTreeStore.order.includes(cardID)) {
    replaceCardTreeOrder(cardTreeStore.order.filter((id) => id !== cardID))
  }
  const affectedParents: string[] = []
  setCardTreeStore(
    "cards",
    produce((cards: Record<string, CardNode>) => {
      for (const card of Object.values(cards)) {
        if (!Array.isArray(card.childIDs) || !card.childIDs.includes(cardID)) continue
        card.childIDs = card.childIDs.filter((id) => id !== cardID)
        affectedParents.push(card.id)
      }
      markCardStatsRemoved(cardID)
      delete cards[cardID]
    }),
  )
  // The deleted card's contribution to ancestor aggregates has to be
  // subtracted — mark each parent that just lost this child so the next
  // flushCardStats bubbles the new totals upward.
  for (const parentID of affectedParents) markCardStatsDirty(parentID)
}

export function removeIndexedParts(
  session: SessionInfo,
  cardID: string,
  shouldRemove: (part: CardPart, index: number) => boolean,
): number {
  const card = cardTreeStore.cards[cardID]
  const parts = Array.isArray(card?.parts) ? card.parts : []
  const nextParts: CardPart[] = []
  const indexMap = new Map<number, number>()
  let removed = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (shouldRemove(part, i)) {
      removed += 1
      continue
    }
    indexMap.set(i, nextParts.length)
    nextParts.push(part)
  }
  if (removed === 0) return 0
  setCardTreeStore("cards", cardID, "parts", nextParts)
  markCardStatsDirty(cardID)
  for (const [partID, target] of [...session.partIndex]) {
    if (target.cardID !== cardID) continue
    const nextIndex = indexMap.get(target.index)
    if (nextIndex === undefined) {
      session.partIndex.delete(partID)
    } else {
      session.partIndex.set(partID, { cardID, index: nextIndex })
    }
  }
  return removed
}

export function cardStillOwnsSessionMessage(session: SessionInfo, cardID: string): boolean {
  for (const mappedCardID of session.messageCardIDs.values()) {
    if (mappedCardID === cardID) return true
  }
  return false
}

export function cardCanReceiveSessionLifecycle(session: SessionInfo, cardID: string): boolean {
  const card = cardTreeStore.cards[cardID]
  if (!card) return false
  return card.kind === "agent" && (!card.sessionID || card.sessionID === session.sessionID)
}

export function bindMessageOccurrence(session: SessionInfo, inputID: string, cardID: string, isInput: boolean): void {
  // A repeated input snapshot still owns its bubble, but cannot reclaim
  // the execution from a pre-output failure or an actual assistant reply.
  const existing = session.occurrenceCardIDs.get(inputID)
  if (isInput && existing && cardCanReceiveSessionLifecycle(session, existing)) return
  session.occurrenceCardIDs.set(inputID, cardID)
}

export function sessionHasExecutableLifecycle(session: SessionInfo): boolean {
  return !isUserStage(session.stage)
}

export function advanceActiveOccurrence(
  session: SessionInfo,
  inputMessageID: string,
  orderKey: string,
  cardID?: string,
): void {
  const currentOrderKey = session.activeOccurrenceOrderKey
  if (
    currentOrderKey &&
    compareTimelineOrderKeys(orderKey, currentOrderKey, `active occurrence ${session.sessionID}`) < 0
  ) {
    return
  }
  session.activeOccurrenceInputMessageID = inputMessageID
  session.activeOccurrenceOrderKey = orderKey
  if (cardID) session.activeCardID = cardID
}

export const runningReviews = new Map<string, RunningReviewPayload>()

/** Canonical Session lifecycle terminal tombstones. They prevent delayed
 * review-stream events from recreating a running review after its occurrence
 * has ended; a genuinely later review.started opens the next occurrence. */
export const terminalReviewOrderKeys = new Map<string, string>()

export function migrateLifecycleCardToTurnCard(
  session: SessionInfo,
  fromCardID: string,
  toCardID: string,
  messageID: string,
  orderKey: string,
  time: number,
): void {
  if (fromCardID === toCardID || !cardTreeStore.cards[fromCardID] || cardTreeStore.cards[toCardID]) return
  setCardTreeStore(
    "cards",
    produce((cards: Record<string, CardNode>) => {
      const from = cards[fromCardID]
      if (!from) return
      cards[toCardID] = {
        ...from,
        id: toCardID,
        messageID,
        orderKey,
        time,
      }
      markCardStatsRemoved(fromCardID)
      delete cards[fromCardID]
    }),
  )
  markCardStatsDirty(toCardID)
  if (session.activeCardID === fromCardID) session.activeCardID = toCardID
  for (const [inputMessageID, occurrenceOwnerCardID] of session.occurrenceCardIDs) {
    if (occurrenceOwnerCardID === fromCardID) session.occurrenceCardIDs.set(inputMessageID, toCardID)
  }
}

export function messageTimeOrder(left: MessageInfo, right: MessageInfo): number {
  return compareTimelineOrderKeys(left.orderKey, right.orderKey, "message timeline")
}

export function isMessageTurnCardID(cardID: string): boolean {
  return cardID.includes(":session:") && cardID.includes(":message:")
}

export function upsertPart(session: SessionInfo, messageID: string, cardID: string, partID: string, part: Part): void {
  const existing = session.partIndex.get(partID)
  const sameCard = existing !== undefined && existing.cardID === cardID
  if (existing && !sameCard) {
    throw new Error(`part ${partID} is already owned by card ${existing.cardID}`)
  }
  const previousPart = sameCard ? cardTreeStore.cards[cardID]?.parts?.[existing!.index] : undefined
  const normalizedPart = normalizeToolPartRecord(part, previousPart)
  if (sameCard) {
    if (previousPart?.orderKey !== normalizedPart.orderKey) {
      throw new Error(`part ${partID} orderKey drift from existing part owner`)
    }
    setCardTreeStore("cards", cardID, "parts", existing!.index, normalizedPart)
    markCardStatsDirty(cardID)
    return
  }
  const newIdx = insertSessionPartByOrderKey(session, messageID, cardID, normalizedPart)
  session.partIndex.set(partID, { cardID, index: newIdx })
}

function insertSessionPartByOrderKey(session: SessionInfo, messageID: string, cardID: string, part: Part): number {
  const current = cardTreeStore.cards[cardID]?.parts
  if (!Array.isArray(current)) {
    throw new Error(`insertSessionPartByOrderKey: card ${cardID} missing parts array`)
  }
  const targetMessage = messages.get(messageID) ?? pendingPartFirstMessages.get(messageID)
  if (!targetMessage) {
    throw new Error(`insertSessionPartByOrderKey: message ${messageID} missing timeline projection`)
  }
  const targetMessageOrderKey = requireTimelineOrderKey(
    targetMessage.orderKey,
    `message ${messageID} live part segment`,
  )
  let insertionIndex = current.length
  let ownsMessageSegment = false
  for (let index = 0; index < current.length; index += 1) {
    const candidate = current[index]
    const candidateMessageID = String(candidate?.messageID || "")
    if (!candidateMessageID) continue
    if (candidateMessageID !== messageID) {
      if (ownsMessageSegment) {
        insertionIndex = index
        break
      }
      const candidateMessage = messages.get(candidateMessageID) ?? pendingPartFirstMessages.get(candidateMessageID)
      if (
        candidateMessage &&
        compareTimelineOrderKeys(
          targetMessageOrderKey,
          candidateMessage.orderKey,
          `message ${messageID} live segment placement`,
        ) < 0
      ) {
        insertionIndex = index
        break
      }
      continue
    }
    ownsMessageSegment = true
    if (isBoundaryMessagePart(candidate)) continue
    if (compareTimelineOrderKeys(part.orderKey, candidate.orderKey, `message ${messageID} live parts`) < 0) {
      insertionIndex = index
      break
    }
  }
  const next = [...current.slice(0, insertionIndex), part, ...current.slice(insertionIndex)]
  setCardTreeStore("cards", cardID, "parts", next)
  markCardStatsDirty(cardID)
  for (const [indexedPartID, target] of session.partIndex) {
    if (target.cardID === cardID && target.index >= insertionIndex) {
      session.partIndex.set(indexedPartID, { cardID, index: target.index + 1 })
    }
  }
  return insertionIndex
}

export function conversationInteractions(board: Board | null): Interaction[] {
  const boardInteractions = Array.isArray(board?.interactions) ? board.interactions : []
  return [...boardInteractions, ...standaloneInteractions.values()]
}
