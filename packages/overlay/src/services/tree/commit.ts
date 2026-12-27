import type { VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { acknowledgeChatRequestMessage } from "../../store/messages"
import {
  projection, settlePendingCardTreeDisplayAggregates, flushCardStats, markCardTreeVisibleChanged,
  cancelCardTreeDisplayAggregateSettlement, bufferedPartDeltas, sessions, messages, pendingPartFirstMessages,
  movedMessageSources, runningReviews, terminalReviewOrderKeys, pendingSessionStatus, standaloneInteractions,
  removeIndexedParts, messageTimeOrder, upsertPart,
} from "./indexes"
import { rebuildBoardDerivedCards } from "./interactions"
import { regroupTimelineSegments } from "./timeline"
import {
  rebuildCardHierarchy, rebuildTopLevelOrder, ensureSessionProjection, ensureMessageTurnProjection,
} from "./hierarchy"
import { cancelBufferedPartDeltaTimer, flushBufferedPartDeltas } from "./deltas"
import {
  sessionLiveThroughput, sessionSettledThroughput, bumpSessionThroughputVersion, recordSessionSettledThroughput,
} from "./throughput"
import {
  replaceCardTreeOrder, setCardTreeStore, type CardNode, markCardTreeReplaced, setHydratedRewindCursor,
  cardTreeStore, pruneCardsAfterCursor,
} from "../../store/card-tree"
import { produce } from "solid-js/store"
import { markCardStatsRemoved } from "../../store/card-tree-stats"
import { timelineOrderKeyTime, requireTimelineOrderKeyDomain } from "../../utils/timeline-order"
import { batch } from "solid-js"
import { type ConversationView, type PreparedConversationView } from "./contracts"
import {
  validateIncomingFullMessage, retainMessageMetadata, actualMessageQualificationFacts,
  assistantMessageSettlement, replaceActualPartFacts,
} from "./message-facts"
import {
  isUserStage, deriveRuntimeSessionStage, requireMessageOrigin, requireCanonicalMessageAgentID,
  displayRoleForResolvedRole, conversationPartIsProjectable,
} from "./identity"
import { messageContextKind } from "../../utils/message-origin"
import { drainPendingSessionStatus } from "./lifecycle"
import { prepareConversationView } from "./hydration"
import { retireIncomingFullMessage } from "./message-events"
export { retireIncomingFullMessage, handleMessageUpdated, handleMessageRemoved, handleMessageMoved } from "./message-events"

export function deferConversationTreeProjection(run: () => void): void {
  if (projection.projectionDeferralDepth === 0) settlePendingCardTreeDisplayAggregates()
  projection.projectionDeferralDepth += 1
  let completed = false
  try {
    run()
    completed = true
  } finally {
    projection.projectionDeferralDepth -= 1
    if (projection.projectionDeferralDepth === 0) {
      const projectBoard = projection.deferredBoardProjection
      const regroupTimeline = projection.deferredTimelineRegroup
      const rebuildHierarchy = projection.deferredHierarchyRebuild
      const rebuildTopLevel = projection.deferredTopLevelRebuild
      const flushStats = projection.deferredStatsFlush
      const changeVisible = projection.deferredVisibleChange
      projection.deferredBoardProjection = false
      projection.deferredTimelineRegroup = false
      projection.deferredHierarchyRebuild = false
      projection.deferredTopLevelRebuild = false
      projection.deferredStatsFlush = false
      projection.deferredVisibleChange = false
      if (completed) {
        if (projectBoard) {
          rebuildBoardDerivedCards()
        } else {
          if (regroupTimeline) regroupTimelineSegments({ deferHierarchy: true, refreshAllMetadata: true })
          if (rebuildHierarchy) rebuildCardHierarchy()
          else if (rebuildTopLevel) rebuildTopLevelOrder()
          if (flushStats) flushCardStats()
          if (changeVisible) markCardTreeVisibleChanged()
        }
      }
    }
  }
}

// ── Entry point ──

/** Reset all writer state + cardTreeStore. Called on task switch, hydrate,
 *  recovery, and in tests. The caller must stamp the replacement scroll
 *  intent explicitly so the conversation view does not guess whether this
 *  replacement should preserve the operator's viewport or jump to the tail. */
export function resetWriter(
  options: {
    scrollIntent?: "preserve" | "bottom"
    cause?: string
  } = {},
): void {
  // Reset is a source-ownership boundary. Pending deltas belong to the source
  // being discarded, so executing them here would mutate the old tree before
  // clearing it and could prevent the clear if a stale delta is malformed.
  cancelBufferedPartDeltaTimer()
  // A pending display-aggregate settlement belongs to the tree being replaced.
  cancelCardTreeDisplayAggregateSettlement()
  bufferedPartDeltas.clear()
  sessions.clear()
  messages.clear()
  pendingPartFirstMessages.clear()
  movedMessageSources.clear()
  projection.latestTimelineMessage = undefined
  runningReviews.clear()
  terminalReviewOrderKeys.clear()
  pendingSessionStatus.clear()
  standaloneInteractions.clear()
  sessionLiveThroughput.clear()
  sessionSettledThroughput.clear()
  bumpSessionThroughputVersion()
  // Drop every key explicitly — plain assignment on a store merges instead of
  // replacing the existing keyed card collection.
  replaceCardTreeOrder([])
  setCardTreeStore(
    "cards",
    produce((c: Record<string, CardNode>) => {
      for (const k of Object.keys(c)) {
        markCardStatsRemoved(k)
        delete c[k]
      }
    }),
  )
  setCardTreeStore("screenshotItems", [])
  setCardTreeStore("rewindCursor", null)
  flushCardStats()
  markCardTreeReplaced({
    scrollIntent: options.scrollIntent ?? "preserve",
    cause: options.cause ?? "writer-reset",
  })
  markCardTreeVisibleChanged()
}

/** Rewind is a single projection transaction, including mixed-message segments. */
export function rewindConversationTree(cursor: number): ReadonlySet<string> {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("Invalid rewind cursor")
  const removed = new Set<string>()
  if (!cursor) {
    setHydratedRewindCursor(null)
    return removed
  }
  const after = (key?: string) => !!key && timelineOrderKeyTime(key, "rewind") > cursor
  batch(() => {
    cancelBufferedPartDeltaTimer()
    bufferedPartDeltas.clear()
    cancelCardTreeDisplayAggregateSettlement()
    for (const message of [...messages.values(), ...pendingPartFirstMessages.values()]) {
      // The persisted page filters Message creation time, then hydrates the
      // complete Part set of each survivor. A Part may postdate its anchor.
      if (message.time <= cursor) continue
      removed.add(message.id)
      messages.delete(message.id)
      pendingPartFirstMessages.delete(message.id)
      movedMessageSources.delete(message.id)
      const session = sessions.get(message.sessionID)
      session?.messageIDs.delete(message.id)
      session?.messageUsage.delete(message.id)
      session?.messageModels.delete(message.id)
      session?.messageCardIDs.delete(message.id)
    }
    for (const card of Object.values(cardTreeStore.cards)) {
      const session = card.sessionID && sessions.get(card.sessionID)
      if (session)
        removeIndexedParts(
          session,
          card.id,
          (part) => removed.has(part.messageID) || (!part.messageID && after(part.orderKey)),
        )
      if (card.turnArtifacts?.length)
        setCardTreeStore(
          "cards",
          card.id,
          "turnArtifacts",
          card.turnArtifacts.filter((entry) => !removed.has(entry.messageID)),
        )
    }
    for (const [id, review] of runningReviews) if (after(review.orderKey)) runningReviews.delete(id)
    for (const [id, key] of terminalReviewOrderKeys) if (after(key)) terminalReviewOrderKeys.delete(id)
    for (const [id, interaction] of standaloneInteractions)
      if (after(interaction.orderKey)) standaloneInteractions.delete(id)
    pruneCardsAfterCursor(cursor)
    for (const [id, session] of sessions) {
      for (const [input, identity] of session.occurrenceIdentities) {
        if (!removed.has(input) && !after(identity.lifecycleOrderKey)) {
          if (identity.lifecycleAt && identity.lifecycleAt > cursor) {
            identity.lifecycle = undefined
            identity.lifecycleAt = undefined
            identity.lifecycleOrderKey = undefined
            pendingSessionStatus.delete(`${id}:${input}`)
            terminalReviewOrderKeys.delete(`integrity:${id}`)
          }
          continue
        }
        session.occurrenceIdentities.delete(input)
        pendingSessionStatus.delete(`${id}:${input}`)
      }
      for (const [input, card] of session.occurrenceCardIDs) {
        if (removed.has(input) || !cardTreeStore.cards[card]) session.occurrenceCardIDs.delete(input)
      }
      for (const [part, target] of session.partIndex) {
        if (!cardTreeStore.cards[target.cardID]) session.partIndex.delete(part)
      }
      if (after(session.activeOccurrenceOrderKey) || removed.has(session.activeOccurrenceInputMessageID ?? "")) {
        session.activeOccurrenceInputMessageID = undefined
        session.activeOccurrenceOrderKey = undefined
        session.activeCardID = undefined
        session.activeMessageID = undefined
      }
      if (!session.messageIDs.size && !session.occurrenceCardIDs.size && !session.occurrenceIdentities.size)
        sessions.delete(id)
    }
    sessionLiveThroughput.clear()
    for (const [id, value] of sessionSettledThroughput) {
      if (removed.has(value.messageID)) sessionSettledThroughput.delete(id)
    }
    bumpSessionThroughputVersion()
    projection.latestTimelineMessage = [...messages.values()]
      .filter((item) => !item.metadataOnly)
      .sort(messageTimeOrder)
      .at(-1)
    regroupTimelineSegments({ refreshAllMetadata: true, deferHierarchy: true })
    rebuildCardHierarchy()
    flushCardStats()
    markCardTreeVisibleChanged()
  })
  return removed
}

/** Replay a validated persisted task into the exact same visible card identity
 *  the live SSE stream would have built. Display message metadata comes from
 *  `view.messages[]`; transcript rows only provide payload and per-message
 *  role/model/usage fields. */
export function commitPreparedConversationView(prepared: PreparedConversationView): void {
  const { transcriptByMessageID, ordered } = prepared
  const touched = new Set<string>()
  for (const message of transcriptByMessageID.values()) validateIncomingFullMessage(message.info, message.parts)
  flushBufferedPartDeltas()
  for (const message of transcriptByMessageID.values()) retireIncomingFullMessage(message.info)
  for (const message of prepared.metadataOnlyMessages) {
    const session = ensureSessionProjection(message.sessionID, {
      agentID: isUserStage(deriveRuntimeSessionStage(message.channel)) ? undefined : message.sessionAgentID,
      stage: deriveRuntimeSessionStage(message.channel),
      parentSessionID: message.parentSessionID,
    })
    pendingPartFirstMessages.delete(message.id)
    messages.set(message.id, message)
    session.messageIDs.add(message.id)
    retainMessageMetadata(session, message.id, transcriptByMessageID.get(message.id)!.info)
    touched.add(message.sessionID)
  }
  for (const meta of ordered) {
    const message = transcriptByMessageID.get(meta.messageID)
    if (!message) {
      throw new Error(`hydrateConversationView: view message ${meta.messageID} missing transcript payload`)
    }
    const info = message?.info
    if (!info || typeof info !== "object") {
      throw new Error("hydrateConversationView: transcript message missing info")
    }
    const messageID = String(info.id || "")
    const sessionID = String(info.sessionID || "")
    if (!messageID || !sessionID) {
      throw new Error("hydrateConversationView: transcript message missing id/sessionID")
    }
    if (messageID !== meta.messageID || sessionID !== meta.sessionID) {
      throw new Error(`hydrateConversationView: view metadata drift for message ${meta.messageID}`)
    }
    // No assistant-fallback (一个萝卜一个坑) — replay must reflect the same
    // role attribution the live event stream carries.
    const rawRole = info.role
    if (typeof rawRole !== "string" || rawRole.length === 0) {
      throw new Error(`hydrateConversationView: message ${messageID} missing info.role`)
    }
    const role = rawRole
    const origin = requireMessageOrigin(info, messageID)
    const canonicalAgentID = requireCanonicalMessageAgentID(meta.agentID, origin, messageID)
    const rawResolvedRole = info.resolvedRole
    if (typeof rawResolvedRole !== "string" || rawResolvedRole.length === 0) {
      throw new Error(`hydrateConversationView: message ${messageID} missing resolvedRole`)
    }
    const parentSessionID = meta.parentSessionID
    const timeCreated = meta.time
    const transcriptTimeCreated = Number(info?.time?.created || 0)
    if (transcriptTimeCreated > 0 && transcriptTimeCreated !== timeCreated) {
      throw new Error(`hydrateConversationView: message ${messageID} time drift between transcript and view`)
    }
    const transcriptOrderKey = requireTimelineOrderKeyDomain(
      info.orderKey,
      `transcript message ${messageID}`,
      "message",
    )
    if (transcriptOrderKey && transcriptOrderKey !== meta.orderKey) {
      throw new Error(`hydrateConversationView: message ${messageID} orderKey drift between transcript and view`)
    }
    const stage = meta.stage
    const displayRole = displayRoleForResolvedRole(rawResolvedRole)
    const runtimeStage = deriveRuntimeSessionStage(origin.channel)
    const session = ensureSessionProjection(sessionID, {
      agentID: isUserStage(runtimeStage) ? undefined : meta.sessionAgentID,
      stage: runtimeStage,
      parentSessionID,
    })
    pendingPartFirstMessages.delete(messageID)
    messages.set(messageID, {
      ...actualMessageQualificationFacts(info),
      id: messageID,
      sessionID,
      sessionAgentID: meta.sessionAgentID,
      agentID: canonicalAgentID,
      stage,
      role,
      author: origin.author,
      channel: origin.channel,
      source: origin.source,
      resolvedRole: displayRole,
      agent: typeof info.agent === "string" ? info.agent : "",
      parentSessionID,
      parentMessageID: String(info?.parentID || ""),
      orderKey: meta.orderKey,
      time: timeCreated,
      serverTimeConfirmed: true,
      settlement: assistantMessageSettlement(info),
      contextKind: messageContextKind(origin, info.extra),
    })
    session.messageIDs.add(messageID)
    retainMessageMetadata(session, messageID, info)
    const committedMessage = messages.get(messageID)!
    replaceActualPartFacts(committedMessage, message.parts)
    if (info?.summary !== true) {
      for (const part of message.parts) {
        if (part?.type === "step-finish") {
          recordSessionSettledThroughput(sessionID, messageID, part, "hydrated", committedMessage)
        }
      }
    }
    const cardID = ensureMessageTurnProjection(session, messageID, {
      stage,
      author: origin.author,
      agentID: isUserStage(stage) ? undefined : canonicalAgentID,
      contextKind: messageContextKind(origin, info.extra),
      orderKey: meta.orderKey,
      time: timeCreated,
      stampServerTime: true,
      deferHierarchy: true,
      occurrenceInputMessageID:
        String(info?.role || "") === "user" ? messageID : String(info?.parentID || "") || undefined,
    })
    const parts = Array.isArray(message?.parts) ? message.parts : []
    for (const part of parts) {
      const partID = String(part?.id || "")
      if (!partID) {
        throw new Error(`hydrateConversationView: message ${messageID} contains part without id`)
      }
      const partMessageID = String(part?.messageID || "")
      const partSessionID = String(part?.sessionID || "")
      if (!partMessageID || !partSessionID) {
        throw new Error(`hydrateConversationView: part ${partID} missing messageID/sessionID`)
      }
      if (partMessageID !== messageID || partSessionID !== sessionID) {
        throw new Error(`hydrateConversationView: part ${partID} metadata drift for message ${messageID}`)
      }
      requireTimelineOrderKeyDomain(part.orderKey, `persisted message part ${partID}`, "part")
      if (!conversationPartIsProjectable(part)) continue
      upsertPart(session, messageID, cardID, partID, part)
    }
    touched.add(sessionID)
  }
  regroupTimelineSegments({ deferHierarchy: true, refreshAllMetadata: true })
  for (const payload of transcriptByMessageID.values()) {
    const messageID = String(payload.info.id)
    const session = sessions.get(String(payload.info.sessionID))
    if (!session) throw new Error(`message ${messageID} missing session projection for metadata`)
    const cardID = session.messageCardIDs.get(messageID)
    if (!cardID && !messages.get(messageID)?.metadataOnly)
      throw new Error(`message ${messageID} missing rendered card projection for metadata`)
  }
  rebuildCardHierarchy()
  for (const sessionID of touched) {
    drainPendingSessionStatus(sessionID)
  }
  flushCardStats()
  markCardTreeVisibleChanged()
  for (const message of transcriptByMessageID.values()) {
    if (message?.info?.role === "user") acknowledgeChatRequestMessage(message.info)
  }
}

export function applyConversationTurnArtifacts(
  summaries: ReadonlyArray<NonNullable<CardNode["turnArtifacts"]>[number]>,
): void {
  const byCardID = new Map<string, NonNullable<CardNode["turnArtifacts"]>>()
  for (const summary of summaries) {
    const message = messages.get(summary.messageID)
    if (!message) continue
    const session = sessions.get(message.sessionID)
    const cardID = session?.messageCardIDs.get(summary.messageID)
    if (!cardID || !cardTreeStore.cards[cardID]) {
      throw new Error(`Turn Artifact summary message ${summary.messageID} is missing its conversation card`)
    }
    const entries = byCardID.get(cardID)
    if (entries) entries.push(summary)
    else byCardID.set(cardID, [summary])
  }
  for (const [id, card] of Object.entries(cardTreeStore.cards)) {
    if (card.turnArtifacts?.length && !byCardID.has(id)) setCardTreeStore("cards", id, "turnArtifacts", [])
  }
  for (const [cardID, entries] of byCardID) {
    const current = cardTreeStore.cards[cardID]?.turnArtifacts
    if (current?.length === entries.length && current.every((row, index) => row === entries[index])) continue
    setCardTreeStore("cards", cardID, "turnArtifacts", entries)
  }
}

export function hydrateConversationView(view: ConversationView, transcript: VisibleMessageWithParts[]): void {
  commitPreparedConversationView(prepareConversationView(view, transcript))
}
