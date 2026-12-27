import type { ConversationEvent, MessageFacts } from "./event-identity"
import {
  projection, messages, pendingPartFirstMessages, movedMessageSources, standaloneInteractions,
  removeIndexedParts, messageTimeOrder, requireSessionProjection, requireMessageCardProjection,
  cardStillOwnsSessionMessage, removeCardReferences,
} from "./indexes"
import { regroupTimelineSegments } from "./timeline"
import {
  rebuildCardHierarchy, rebuildTopLevelOrder, ensureSessionProjection, syncSessionTopLevelVisibility,
  ensureMessageTurnProjection,
} from "./hierarchy"
import { handlePartUpdated } from "./deltas"
import { isAssistantSettlementDone, stopSessionLiveThroughput, invalidateSettledThroughput } from "./throughput"
import { requireTimelineOrderKeyDomain } from "../../utils/timeline-order"
import { type MessageInfo } from "./contracts"
import {
  validateIncomingFullMessage, retainMessageMetadata, actualMessageQualificationFacts,
  assistantMessageSettlement, replaceActualPartFacts, refreshCardMetadata,
} from "./message-facts"
import {
  isUserStage, deriveRuntimeSessionStage, requireMessageOrigin, requireCanonicalMessageAgentID,
  displayRoleForResolvedRole, propsOf, deriveSessionStage, transcriptMessageHasDisplay,
} from "./identity"
import { messageContextKind } from "../../utils/message-origin"
import { drainPendingSessionStatus, applyProjectedSessionStatus } from "./lifecycle"
import { boardStore } from "../../store/board"

export function retireIncomingFullMessage(info: MessageFacts): void {
  if (!messages.has(info.id) && !pendingPartFirstMessages.has(info.id)) return
  handleMessageRemoved({ type: "message.removed", properties: { sessionID: info.sessionID, messageID: info.id } })
}

// ── Handlers ──

export function handleMessageUpdated(event: ConversationEvent, options: { metadataOnly?: boolean } = {}): void {
  const info = propsOf(event).info
  if (!info || typeof info !== "object") throw new Error("message.updated missing info")

  const id = String(info.id || "")
  const sessionID = String(info.sessionID || "")
  if (!id || !sessionID) throw new Error("message.updated info missing id/sessionID")

  // No assistant-fallback (一个萝卜一个坑). Every event must arrive with role
  // + resolvedRole already populated by the server bridge (overlayMeta). If
  // either is missing, throw — silently routing role-less events into the
  // generic assistant card orphans the actual agent's stream.
  const rawRole = info.role
  if (typeof rawRole !== "string" || rawRole.length === 0) {
    throw new Error(`message.updated info missing role for message ${info.id}; bridge must enrich it`)
  }
  const role = rawRole
  const origin = requireMessageOrigin(info, id)
  const canonicalAgentID = requireCanonicalMessageAgentID(info.agentID, origin, id)
  const sessionAgentID = String(info.sessionAgentID || "").trim()
  if (!sessionAgentID) {
    throw new Error(`message.updated info missing sessionAgentID for message ${info.id}; bridge must enrich it`)
  }
  const rawResolvedRole = info.resolvedRole
  if (typeof rawResolvedRole !== "string" || rawResolvedRole.length === 0) {
    throw new Error(`message.updated info missing resolvedRole for message ${info.id}`)
  }
  const agent = typeof info.agent === "string" ? info.agent : ""
  const parentSessionID = String(info.parentSessionID || "")
  const incomingTimeCreated = Number(info?.time?.created)
  if (!(incomingTimeCreated > 0)) {
    throw new Error(
      `message.updated info.time.created must be positive (got ${info?.time?.created}); server emitter is the single source of truth`,
    )
  }
  const envelopeOrderKey = requireTimelineOrderKeyDomain(event?.orderKey, `message.updated ${id} envelope`, "message")
  const infoOrderKey = requireTimelineOrderKeyDomain(info.orderKey, `message.updated ${id}`, "message")
  if (envelopeOrderKey !== infoOrderKey) {
    throw new Error(`message.updated ${id} orderKey drift between envelope and info`)
  }
  const orderKey = envelopeOrderKey
  const existingMessage = messages.get(id)
  if (existingMessage && existingMessage.sessionID !== sessionID)
    throw new Error(`message.updated ${id} Session owner drift`)
  if (existingMessage && existingMessage.orderKey !== orderKey) {
    throw new Error(`message.updated ${id} orderKey drift from existing message owner`)
  }
  const pendingPartFirstMessage = pendingPartFirstMessages.get(id)
  if (pendingPartFirstMessage && pendingPartFirstMessage.sessionID !== sessionID)
    throw new Error(`message.updated ${id} pending Session owner drift`)
  if (pendingPartFirstMessage && pendingPartFirstMessage.orderKey !== orderKey) {
    throw new Error(`message.updated ${id} orderKey drift from pending part-first owner`)
  }
  pendingPartFirstMessages.delete(id)
  const timeCreated = existingMessage?.serverTimeConfirmed ? existingMessage.time : incomingTimeCreated

  // Channel-driven stage. Bridge stamps it on every event; an absent
  // channel is a bridge bug, not a case we silently accommodate.
  const stage = deriveSessionStage(origin)
  const displayRole = displayRoleForResolvedRole(rawResolvedRole)
  const rawQualification = actualMessageQualificationFacts(info)
  const qualification =
    existingMessage?.role === "user" && existingMessage.pendingDelivery === false && rawQualification.pendingDelivery
      ? { ...rawQualification, pendingDelivery: false }
      : rawQualification
  const settlement = assistantMessageSettlement(info)
  const hasInfoDisplay = transcriptMessageHasDisplay({ info })
  const nextMessageInfo: MessageInfo = {
    ...qualification,
    stepParts: (existingMessage ?? pendingPartFirstMessage)?.stepParts,
    toolParts: (existingMessage ?? pendingPartFirstMessage)?.toolParts,
    metadataOnly: hasInfoDisplay
      ? false
      : (options.metadataOnly ?? (existingMessage ?? pendingPartFirstMessage)?.metadataOnly),
    id,
    sessionID,
    sessionAgentID,
    agentID: canonicalAgentID,
    stage,
    role,
    author: origin.author,
    channel: origin.channel,
    source: origin.source,
    resolvedRole: displayRole,
    agent,
    parentSessionID,
    parentMessageID: String(info?.parentID || ""),
    orderKey,
    time: timeCreated,
    serverTimeConfirmed: true,
    settlement,
    contextKind: messageContextKind(origin, info.extra),
  }
  const runtimeStage = deriveRuntimeSessionStage(origin.channel)
  const session = ensureSessionProjection(sessionID, {
    agentID: isUserStage(runtimeStage) ? undefined : sessionAgentID,
    stage: runtimeStage,
    parentSessionID,
  })
  const insertsBeforeKnownTail =
    !existingMessage && projection.latestTimelineMessage
      ? messageTimeOrder(nextMessageInfo, projection.latestTimelineMessage) < 0
      : false

  // Index the message.
  messages.set(id, nextMessageInfo)
  if (role === "assistant" && isAssistantSettlementDone(settlement)) {
    stopSessionLiveThroughput(sessionID, id)
  }
  retainMessageMetadata(session, id, info)
  if (
    !nextMessageInfo.metadataOnly &&
    (!projection.latestTimelineMessage || messageTimeOrder(projection.latestTimelineMessage, nextMessageInfo) <= 0)
  ) {
    projection.latestTimelineMessage = nextMessageInfo
  } else if (projection.latestTimelineMessage?.id === id) {
    projection.latestTimelineMessage = [...messages.values()]
      .filter((message) => !message.metadataOnly)
      .sort(messageTimeOrder)
      .at(-1)
  }

  const priorMessageCount = session.messageIDs.size
  session.messageIDs.add(id)

  if (nextMessageInfo.metadataOnly && !session.messageCardIDs.has(id)) {
    regroupTimelineSegments({ updatedMessageID: id })
    drainPendingSessionStatus(sessionID)
    return
  }

  const messageCardID = ensureMessageTurnProjection(session, id, {
    stage,
    author: origin.author,
    agentID: isUserStage(stage) ? undefined : canonicalAgentID,
    contextKind: nextMessageInfo.contextKind,
    orderKey,
    time: timeCreated,
    stampServerTime: true,
    occurrenceInputMessageID: role === "user" ? id : String(info?.parentID || "") || undefined,
  })
  if (nextMessageInfo.settlement) applyProjectedSessionStatus(messageCardID, nextMessageInfo.settlement)
  const needsIntegrityHierarchyRebuild = stage === "integrity" && Boolean(parentSessionID || session.parentSessionID)

  // Regroup ordinary cards from the authoritative message timeline; doing
  // that from live arrival order would make card identity arrival-dependent.
  const needsTimelineRegroup = priorMessageCount > 0 || insertsBeforeKnownTail
  if (!needsTimelineRegroup) refreshCardMetadata(messageCardID, session, [nextMessageInfo])
  if (needsTimelineRegroup) {
    regroupTimelineSegments({ updatedMessageID: id })
  } else if (needsIntegrityHierarchyRebuild) {
    rebuildCardHierarchy()
    rebuildTopLevelOrder()
  } else if (
    (Array.isArray(boardStore.board?.interactions) && boardStore.board.interactions.length > 0) ||
    standaloneInteractions.size > 0
  ) {
    rebuildCardHierarchy()
  } else {
    rebuildTopLevelOrder()
  }

  drainPendingSessionStatus(sessionID)
}

export function handleMessageRemoved(event: ConversationEvent): void {
  const p = propsOf(event)
  const sessionID = String(p.sessionID || "")
  const messageID = String(p.messageID || "")
  if (!sessionID || !messageID) throw new Error("message.removed missing sessionID/messageID")

  const session = requireSessionProjection(sessionID, "message.removed")
  const metadataOnly = messages.get(messageID)?.metadataOnly || pendingPartFirstMessages.get(messageID)?.metadataOnly
  const cardID = metadataOnly
    ? session.messageCardIDs.get(messageID)
    : requireMessageCardProjection(session, messageID, "message.removed")

  session.messageIDs.delete(messageID)
  session.messageUsage.delete(messageID)
  session.messageModels.delete(messageID)
  session.messageCardIDs.delete(messageID)
  messages.delete(messageID)
  pendingPartFirstMessages.delete(messageID)
  stopSessionLiveThroughput(sessionID, messageID)
  invalidateSettledThroughput(sessionID, messageID)
  if (movedMessageSources.get(messageID)?.targetSessionID === sessionID) {
    movedMessageSources.delete(messageID)
  }

  if (projection.latestTimelineMessage?.id === messageID) {
    projection.latestTimelineMessage = [...messages.values()]
      .filter((message) => !message.metadataOnly)
      .sort(messageTimeOrder)
      .at(-1)
  }

  if (!cardID) return

  removeIndexedParts(session, cardID, (part) => String(part?.messageID || "") === messageID)

  if (!cardStillOwnsSessionMessage(session, cardID)) {
    removeCardReferences(cardID)
    if (session.activeCardID === cardID) session.activeCardID = undefined
  }
  regroupTimelineSegments({ removedFromCardID: cardID })
  syncSessionTopLevelVisibility(session)
}

export function handleMessageMoved(event: ConversationEvent): void {
  const p = propsOf(event)
  const sourceSessionID = String(p.sourceSessionID || "")
  const info = p.info
  const parts = Array.isArray(p.parts) ? p.parts : undefined
  const messageID = String(info?.id || "")
  const targetSessionID = String(info?.sessionID || "")
  if (!sourceSessionID || !messageID || !targetSessionID || !parts) {
    throw new Error("message.moved missing sourceSessionID, target info, or parts")
  }
  if (sourceSessionID === targetSessionID) {
    throw new Error(`message.moved ${messageID} source and target Session must differ`)
  }
  validateIncomingFullMessage(info, parts, sourceSessionID)

  const existing = messages.get(messageID) ?? pendingPartFirstMessages.get(messageID)
  if (existing?.sessionID === sourceSessionID) {
    handleMessageRemoved({
      type: "message.removed",
      properties: { sessionID: sourceSessionID, messageID },
    })
  } else if (existing?.sessionID === targetSessionID) {
    handleMessageRemoved({ type: "message.removed", properties: { sessionID: targetSessionID, messageID } })
  } else if (existing && existing.sessionID !== targetSessionID) {
    throw new Error(
      `message.moved ${messageID} existing owner ${existing.sessionID} is neither source ${sourceSessionID} nor target ${targetSessionID}`,
    )
  }

  handleMessageUpdated(
    { ...event, type: "message.updated", properties: { ...p, info } },
    { metadataOnly: !transcriptMessageHasDisplay({ info, parts }) },
  )
  const movedOwner = messages.get(messageID)
  if (!movedOwner) throw new Error(`message.moved ${messageID} missing canonical metadata owner`)
  movedMessageSources.set(messageID, { sourceSessionID, targetSessionID })
  replaceActualPartFacts(movedOwner, parts)
  for (const part of parts) {
    handlePartUpdated({
      ...event,
      type: "message.part.updated",
      properties: { ...p, orderKey: info.orderKey, part },
    })
  }
}
