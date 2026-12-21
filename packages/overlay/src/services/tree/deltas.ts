import { cancelConversationDeltas, scheduleConversationDeltas } from "../conversation-deltas"
import {
  propsOf,
  requireCanonicalMessageAgentID,
  deriveSessionStage,
  displayRoleForResolvedRole,
  deriveRuntimeSessionStage,
  isUserStage,
  conversationPartHasDisplay,
  conversationPartIsProjectable,
} from "./identity"
import {
  requireSessionProjection,
  requirePartProjection,
  bufferedPartDeltas,
  scheduleCardTreeDisplayAggregates,
  messages,
  pendingPartFirstMessages,
  sessions,
  upsertPart,
  removeIndexedParts,
} from "./indexes"
import { batch } from "solid-js"
import { cardTreeStore, setCardTreeStore } from "../../store/card-tree"
import {
  shouldHideSessionCard,
  sessionOwnedCardIDs,
  rebuildTopLevelOrder,
  ensureSessionProjection,
  syncSessionTopLevelVisibility,
  ensureMessageTurnProjection,
} from "./hierarchy"
import { markCardStatsDirty } from "../../store/card-tree-stats"
import {
  recordSessionLiveOutput,
  stopSessionLiveThroughput,
  isThroughputEligibleAssistant,
  startSessionLiveThroughput,
  recordSessionSettledThroughput,
  invalidateSettledThroughput,
} from "./throughput"
import { requireTimelineOrderKeyDomain, timelineOrderKeyTime } from "../../utils/timeline-order"
import { retainActualPartFact } from "./message-facts"
import { type PartEventRouteMeta, type EnsuredPartProjection, type PendingPartFirstMessageInfo } from "./contracts"
import { messageContextKind } from "../../utils/message-origin"
import { regroupTimelineSegments } from "./timeline"
import { drainPendingSessionStatus } from "./lifecycle"

export function cancelBufferedPartDeltaTimer(): void {
  cancelConversationDeltas(flushBufferedPartDeltas)
}

function validatePartDeltaTarget(event: any): {
  key: string
} {
  const p = propsOf(event)
  const partID = String(p.partID || "")
  const sessionID = String(p.sessionID || "")
  const field = String(p.field || "")
  if (!partID || !sessionID || field !== "text" || typeof p.value !== "string") {
    throw new Error("message.part.delta requires partID/sessionID/text field/complete value")
  }
  const session = requireSessionProjection(sessionID, "message.part.delta")
  requirePartProjection(session, partID, "message.part.delta")
  return {
    key: `${sessionID}|${partID}|${field}`,
  }
}

export function queuePartDelta(event: any): void {
  const { key } = validatePartDeltaTarget(event)
  bufferedPartDeltas.set(key, { event })
  scheduleConversationDeltas(flushBufferedPartDeltas)
}

export function flushBufferedPartDeltas(): void {
  if (bufferedPartDeltas.size === 0) {
    cancelBufferedPartDeltaTimer()
    return
  }
  cancelBufferedPartDeltaTimer()
  const entries = [...bufferedPartDeltas.entries()]
  batch(() => {
    for (const [key, entry] of entries) {
      bufferedPartDeltas.delete(key)
      handlePartDelta(entry.event)
    }
  })
  scheduleCardTreeDisplayAggregates()
}

function handlePartDelta(event: any): void {
  const p = propsOf(event)
  const partID = String(p.partID || "")
  const sessionID = String(p.sessionID || "")
  const field = String(p.field || "")
  const value = p.value
  if (!partID || !sessionID || field !== "text" || typeof value !== "string") {
    throw new Error("message.part.delta requires partID/sessionID/text field/complete value")
  }

  const session = requireSessionProjection(sessionID, "message.part.delta")
  const target = requirePartProjection(session, partID, "message.part.delta")

  // Resolve the EXACT card that owns this part. A late delta for an older
  // message turn must land on that turn's card, never on whatever turn is
  // currently active for the session (spec §3.3 — primary failure mode).
  const cardBefore = cardTreeStore.cards[target.cardID]
  const wasHiddenSessionCard = shouldHideSessionCard(cardBefore)
  const previous = cardBefore.parts[target.index]
  if (previous?.type !== "text" && previous?.type !== "reasoning")
    throw new Error("message.part.delta requires a text or reasoning part")
  setCardTreeStore("cards", target.cardID, "parts", target.index, { ...previous, text: value })
  markCardStatsDirty(target.cardID)
  const deltaPart = cardTreeStore.cards[target.cardID]?.parts?.[target.index]
  if (
    deltaPart &&
    (deltaPart.type === "reasoning" || (deltaPart.type === "text" && deltaPart.kind !== "context" && deltaPart.source !== "system"))
  ) {
    const deltaMessageID = String(deltaPart.messageID || "")
    const deltaOwner = deltaMessageID
      ? (messages.get(deltaMessageID) ?? pendingPartFirstMessages.get(deltaMessageID))
      : undefined
    recordSessionLiveOutput(sessionID, deltaMessageID, partID, value, deltaOwner)
  }
  const cardAfter = cardTreeStore.cards[target.cardID]
  const isHiddenSessionCard = shouldHideSessionCard(cardAfter)
  if (wasHiddenSessionCard !== isHiddenSessionCard) {
    session.topLevelVisible =
      !isHiddenSessionCard || sessionOwnedCardIDs(session).some((id) => !shouldHideSessionCard(cardTreeStore.cards[id]))
    rebuildTopLevelOrder()
  }
}

function requirePartEventRouteMeta(
  meta: PartEventRouteMeta | undefined,
  messageID: string,
): {
  channel: string
  agentID: string
  sessionAgentID: string
  resolvedRole: string
  role: string
  author: string
  source: string
  parentSessionID: string
  parentMessageID: string
  orderKey: string
} {
  const channel = typeof meta?.channel === "string" ? meta.channel.trim() : ""
  const agentID = typeof meta?.agentID === "string" ? meta.agentID.trim() : ""
  const sessionAgentID = typeof meta?.sessionAgentID === "string" ? meta.sessionAgentID.trim() : ""
  const resolvedRole = typeof meta?.resolvedRole === "string" ? meta.resolvedRole.trim() : ""
  const role = typeof meta?.role === "string" ? meta.role.trim() : ""
  const author = typeof meta?.author === "string" ? meta.author.trim() : ""
  const source = typeof meta?.originSource === "string" ? meta.originSource.trim() : ""
  if (!agentID || !sessionAgentID || !channel || !resolvedRole || !role || !author) {
    throw new Error(
      `message.part.updated for ${messageID} missing top-level agentID/sessionAgentID/role/author/channel/resolvedRole; backend bridge must stamp origin metadata outside part`,
    )
  }
  requireCanonicalMessageAgentID(agentID, { role, author }, messageID)
  return {
    channel,
    agentID,
    sessionAgentID,
    resolvedRole,
    role,
    author,
    source,
    parentSessionID: String(meta?.parentSessionID || ""),
    parentMessageID: String(meta?.parentMessageID || ""),
    orderKey: requireTimelineOrderKeyDomain(meta?.orderKey, `message.part.updated ${messageID}`, "message"),
  }
}

function messageOrderKeyTime(eventType: string, messageID: string, orderKey: string): number {
  return timelineOrderKeyTime(orderKey, `${eventType} ${messageID}`)
}

function ensurePartProjection(part: any, opts: { routeMeta?: PartEventRouteMeta } = {}): EnsuredPartProjection | null {
  if (!part || typeof part !== "object") throw new Error("message.part.updated missing part")
  const partID = String(part.id || "")
  const messageID = String(part.messageID || "")
  const sessionID = String(part.sessionID || "")
  if (!partID || !messageID || !sessionID) {
    throw new Error("message.part.updated part missing id/messageID/sessionID")
  }
  const partHasDisplay = conversationPartHasDisplay(part)
  const routeOrderKey = requireTimelineOrderKeyDomain(
    opts.routeMeta?.orderKey,
    `message.part.updated ${messageID}`,
    "message",
  )
  const partOrderKey = requireTimelineOrderKeyDomain(part.orderKey, `message.part.updated part ${partID}`, "part")

  const existingSession = sessions.get(sessionID)
  let session = existingSession
  let cardID = session?.messageCardIDs.get(messageID)
  let createdMessageTurn = false
  let displayRole = ""
  const existingMessage = messages.get(messageID)
  if (existingMessage) {
    if (existingMessage.sessionID !== sessionID)
      throw new Error(`message.part.updated ${messageID} Session owner drift`)
    if (existingMessage.orderKey !== routeOrderKey) {
      throw new Error(`message.part.updated ${messageID} orderKey drift from existing message owner`)
    }
    displayRole = existingMessage.resolvedRole
  } else {
    const pendingMessage = pendingPartFirstMessages.get(messageID)
    if (pendingMessage) {
      if (pendingMessage.sessionID !== sessionID)
        throw new Error(`message.part.updated ${messageID} pending Session owner drift`)
      if (pendingMessage.orderKey !== routeOrderKey) {
        throw new Error(`message.part.updated ${messageID} orderKey drift from pending part-first owner`)
      }
      displayRole = pendingMessage.resolvedRole
    }
  }
  const eventResolvedRole = typeof opts.routeMeta?.resolvedRole === "string" ? opts.routeMeta.resolvedRole.trim() : ""
  if (!displayRole && eventResolvedRole) displayRole = displayRoleForResolvedRole(eventResolvedRole)
  let route: ReturnType<typeof requirePartEventRouteMeta> | undefined

  if (part.type === "step-start" || part.type === "step-finish") {
    let owner = existingMessage ?? pendingPartFirstMessages.get(messageID)
    if (!owner) {
      const meta = requirePartEventRouteMeta(opts.routeMeta, messageID)
      ensureSessionProjection(sessionID, {
        agentID: isUserStage(deriveRuntimeSessionStage(meta.channel)) ? undefined : meta.sessionAgentID,
        stage: deriveRuntimeSessionStage(meta.channel),
        parentSessionID: meta.parentSessionID,
      })
      owner = {
        id: messageID,
        sessionID,
        sessionAgentID: meta.sessionAgentID,
        agentID: meta.agentID,
        role: meta.role,
        author: meta.author,
        channel: meta.channel,
        source: meta.source,
        resolvedRole: displayRoleForResolvedRole(meta.resolvedRole),
        agent: meta.resolvedRole,
        stage: deriveSessionStage(meta),
        parentSessionID: meta.parentSessionID,
        parentMessageID: meta.parentMessageID,
        orderKey: meta.orderKey,
        time: messageOrderKeyTime("message.part.updated", messageID, meta.orderKey),
        serverTimeConfirmed: false,
        contextKind: messageContextKind(meta),
        pendingPartFirst: true,
        metadataOnly: true,
      } as PendingPartFirstMessageInfo
      pendingPartFirstMessages.set(messageID, owner as PendingPartFirstMessageInfo)
    }
    retainActualPartFact(owner, part)
    if (part.type === "step-start") {
      if (isThroughputEligibleAssistant(owner)) {
        startSessionLiveThroughput(sessionID, messageID)
      }
    } else if (part.type === "step-finish") {
      stopSessionLiveThroughput(sessionID)
      recordSessionSettledThroughput(sessionID, messageID, part, "sse", owner)
    }
    return null
  }

  if (!session || !cardID) {
    // Bridge stamps channel/parentSessionID onto the event payload.
    // A part can arrive before its message.updated (saveMessage is silent;
    // updatePart fires before updateMessage). Because messageID is already
    // known, the turn card's deterministic id and message-domain orderKey time
    // are too — build it now from backend timeline evidence; no synthetic stub
    // or rename.
    route = requirePartEventRouteMeta(opts.routeMeta, messageID)
    displayRole = displayRoleForResolvedRole(route.resolvedRole)
    const runtimeStage = deriveRuntimeSessionStage(route.channel)
    session = ensureSessionProjection(sessionID, {
      agentID: isUserStage(runtimeStage) ? undefined : route.sessionAgentID,
      stage: runtimeStage,
      parentSessionID: route.parentSessionID,
    })
    cardID = session.messageCardIDs.get(messageID)
  }

  if (!session) {
    throw new Error(`message.part.updated could not ensure session ${sessionID}`)
  }
  if (!cardID) {
    if (!partHasDisplay) return null
    if (!displayRole) {
      throw new Error(`message.part.updated for ${messageID} missing resolved display role`)
    }
    if (!route) route = requirePartEventRouteMeta(opts.routeMeta, messageID)
    const turnStage = deriveSessionStage(route)
    const messageTime = messageOrderKeyTime("message.part.updated", messageID, route.orderKey)
    if (!existingMessage)
      pendingPartFirstMessages.set(messageID, {
        stepParts: pendingPartFirstMessages.get(messageID)?.stepParts,
        toolParts: pendingPartFirstMessages.get(messageID)?.toolParts,
        id: messageID,
        sessionID,
        sessionAgentID: route.sessionAgentID,
        agentID: route.agentID,
        stage: session.stage,
        role: route.role,
        author: route.author,
        channel: route.channel,
        source: route.source,
        resolvedRole: displayRole,
        agent: displayRole,
        parentSessionID: route.parentSessionID,
        parentMessageID: route.parentMessageID,
        orderKey: route.orderKey,
        time: messageTime,
        serverTimeConfirmed: false,
        contextKind: messageContextKind(route),
        pendingPartFirst: true,
      })
    cardID = ensureMessageTurnProjection(session, messageID, {
      stage: turnStage,
      author: route.author,
      agentID: isUserStage(turnStage) ? undefined : route.agentID,
      contextKind: messageContextKind(route),
      orderKey: route.orderKey,
      time: messageTime,
      stampServerTime: false,
      occurrenceInputMessageID: route.role === "user" ? messageID : route.parentMessageID || undefined,
    })
    createdMessageTurn = true
    drainPendingSessionStatus(sessionID)
  }

  if (!conversationPartIsProjectable(part)) return null

  const factOwner = messages.get(messageID) ?? pendingPartFirstMessages.get(messageID)
  if (factOwner) {
    factOwner.metadataOnly = false
    retainActualPartFact(factOwner, part)
  }

  upsertPart(session, messageID, cardID, partID, { ...part, orderKey: partOrderKey })
  if (part.type === "tool") {
    const toolStatus = String(part.state?.status || "")
    if (toolStatus === "pending" && typeof part.state?.raw === "string") {
      recordSessionLiveOutput(sessionID, messageID, partID, part.state.raw, factOwner)
    } else if (toolStatus === "running" || toolStatus === "completed" || toolStatus === "error") {
      stopSessionLiveThroughput(sessionID)
    }
  } else if (
    (part.type === "text" || part.type === "reasoning") &&
    typeof part.text === "string" &&
    part.kind !== "context" &&
    part.source !== "system"
  ) {
    recordSessionLiveOutput(sessionID, messageID, partID, part.text, factOwner)
  }
  if (!displayRole) {
    throw new Error(
      `message.part.updated for ${messageID} could not resolve display role from message or event metadata`,
    )
  }
  return { session, cardID, partID, messageID, sessionID, displayRole, createdMessageTurn }
}

export function handlePartUpdated(event: any): void {
  const props = propsOf(event)
  const part = props.part
  const envelopeMessageID = String(part?.messageID || "")
  const envelopeOrderKey = requireTimelineOrderKeyDomain(
    event?.orderKey,
    `message.part.updated ${envelopeMessageID} envelope`,
    "message",
  )
  if (typeof props?.orderKey === "string" && props.orderKey.length > 0 && props.orderKey !== envelopeOrderKey) {
    throw new Error(`message.part.updated ${envelopeMessageID} orderKey drift between envelope and payload`)
  }
  const projection = ensurePartProjection(part, {
    routeMeta: { ...props, orderKey: envelopeOrderKey },
  })
  if (!projection) return
  const { session } = projection
  // `ensurePartProjection` has already placed this part: `upsertPart` either
  // rewrote it in place or inserted it at its exact order-key position inside
  // the owning message's run, keeping `partIndex` correct. Message segmentation
  // is derived from the message timeline, not from parts, so a part landing in
  // an already-projected message turn cannot change it — regrouping there would
  // re-derive the identical segments and rewrite every card in the conversation.
  // The one part-driven exception is a part that arrived before its message and
  // had to create the turn itself; that new message may merge into an adjacent
  // segment, which only the regroup can settle. `handleMessageUpdated` already
  // guards its own regroup the same way.
  if (conversationPartHasDisplay(part) && projection.createdMessageTurn) {
    regroupTimelineSegments()
  } else {
    rebuildTopLevelOrder()
  }
  syncSessionTopLevelVisibility(session)
}

export function projectPersistedConversationPart(info: any, part: any): void {
  if (!part || typeof part !== "object") throw new Error("persisted message part missing part")
  const messageID = String(part.messageID || "")
  const sessionID = String(part.sessionID || "")
  const partID = String(part.id || "")
  const infoID = String(info?.id || "")
  const infoSessionID = String(info?.sessionID || "")
  if (!partID || !messageID || !sessionID) {
    throw new Error("persisted message part missing id/messageID/sessionID")
  }
  if (messageID !== infoID || sessionID !== infoSessionID) {
    throw new Error(`persisted message part ${partID} does not belong to message ${infoID}`)
  }
  const session = sessions.get(sessionID)
  const cardID = session?.messageCardIDs.get(messageID)
  const message = messages.get(messageID)
  if (!session || !message) {
    throw new Error(`persisted message ${messageID} was not projected before part ${partID}`)
  }
  const partOrderKey = requireTimelineOrderKeyDomain(part.orderKey, `persisted message part ${partID}`, "part")
  if (!conversationPartIsProjectable(part)) return
  // A complete reply can retain only empty text/reasoning and protocol facts.
  // Its canonical metadata owner is valid without a visible conversation card,
  // just as on the live Part path; full-response ingestion must preserve that
  // distinction instead of reporting a successful send as a projection error.
  if (!cardID && message.metadataOnly && !conversationPartHasDisplay(part)) return
  if (!cardID) {
    throw new Error(`persisted message ${messageID} was not projected before part ${partID}`)
  }

  upsertPart(session, messageID, cardID, partID, { ...part, orderKey: partOrderKey })
  if (conversationPartHasDisplay(part)) rebuildTopLevelOrder()
  syncSessionTopLevelVisibility(session)
}

export function handlePartRemoved(event: any): void {
  const p = propsOf(event)
  const sessionID = String(p.sessionID || "")
  const partID = String(p.partID || "")
  const messageID = String(p.messageID || ""),
    partType = String(p.partType || "")
  if (!sessionID || !partID || !messageID || !partType)
    throw new Error("message.part.removed missing actual Session/Message/Part/type identity")

  const owners = [...messages.values(), ...pendingPartFirstMessages.values()].filter(
    (owner) => owner.sessionID === sessionID && owner.stepParts?.some((part) => part.id === partID),
  )
  if (owners.length > 1) throw new Error(`message.part.removed ${partID} ambiguous metadata owner`)
  if (owners[0]) {
    const fact = owners[0].stepParts!.find((part) => part.id === partID)!
    if (owners[0].id !== messageID || fact.type !== partType)
      throw new Error(`message.part.removed ${partID} retained owner/type mismatch`)
    invalidateSettledThroughput(sessionID, messageID, partID)
    owners[0].stepParts = owners[0].stepParts?.filter((part) => part.id !== partID)
    return
  }

  const session = requireSessionProjection(sessionID, "message.part.removed")
  const target = requirePartProjection(session, partID, "message.part.removed")
  const actual = cardTreeStore.cards[target.cardID]?.parts?.[target.index]
  if (actual?.messageID !== messageID || actual?.sessionID !== sessionID || actual?.type !== partType)
    throw new Error(`message.part.removed ${partID} display owner/type mismatch`)

  for (const owner of messages.values()) {
    if (owner.sessionID === sessionID) owner.toolParts = owner.toolParts?.filter((part) => part.id !== partID)
  }
  for (const owner of pendingPartFirstMessages.values()) {
    if (owner.sessionID === sessionID) owner.toolParts = owner.toolParts?.filter((part) => part.id !== partID)
  }

  removeIndexedParts(session, target.cardID, (_part, index) => index === target.index)
  syncSessionTopLevelVisibility(session)
}
