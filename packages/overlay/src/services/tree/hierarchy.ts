import { type EnsureSessionOpts, type SessionInfo, type EnsureTurnCardOpts } from "./contracts"
import {
  sessions,
  conversationInteractions,
  projection,
  migrateLifecycleCardToTurnCard,
  bindMessageOccurrence,
  advanceActiveOccurrence,
} from "./indexes"
import { requireTimelineOrderKey, compareTimelineOrderKeys } from "../../utils/timeline-order"
import { cardTreeStore, setCardTreeStore, type CardNode, replaceCardTreeOrder } from "../../store/card-tree"
import {
  interactionCardID,
  roleTitleKey,
  isUserStage,
  messageTurnCardID,
  occurrenceCardID,
  sessionCardID,
  initialSessionCardStatus,
  createSessionCardNode,
} from "./identity"
import {
  markCardStatsDirty,
  markCardStatsRemoved,
  unlinkChildFromParent,
  linkChildToParent,
} from "../../store/card-tree-stats"
import { retireResolvedQuestionDrafts } from "../../store/question-draft"
import { partitionInteractions, interactionToCardSeeds } from "../../utils/interaction"
import { produce } from "solid-js/store"
import { messagePartHasDisplayContent } from "../../utils/message-part"
import { batch } from "solid-js"
import { boardStore } from "../../store/board"

/** Register / backfill the runtime session index. NEVER creates a display
 *  card — display identity is per message turn, not per session (spec
 *  §2.3). `ensureMessageTurnProjection` owns card creation. */
export function ensureSessionProjection(sessionID: string, opts: EnsureSessionOpts): SessionInfo {
  const existing = sessions.get(sessionID)
  if (existing) {
    if (!existing.agentID && opts.agentID) existing.agentID = opts.agentID
    if (!existing.stage && opts.stage) existing.stage = opts.stage
    if (!existing.parentSessionID && opts.parentSessionID) {
      existing.parentSessionID = opts.parentSessionID
      rebuildCardHierarchy()
    }
    return existing
  }
  const info: SessionInfo = {
    sessionID,
    agentID: opts.agentID,
    stage: opts.stage || "",
    parentSessionID: opts.parentSessionID || "",
    messageIDs: new Set(),
    messageCardIDs: new Map(),
    occurrenceCardIDs: new Map(),
    occurrenceIdentities: new Map(),
    partIndex: new Map(),
    topLevelVisible: false,
    messageUsage: new Map(),
    messageModels: new Map(),
  }
  sessions.set(sessionID, info)
  return info
}

function interactionCardOrderKey(cardID: string): string {
  return requireTimelineOrderKey(cardTreeStore.cards[cardID]?.orderKey, `interaction card ${cardID}`)
}

function upsertInteractionCard(seed: {
  info: { id: string; orderKey: string; role: string; time: { created: number } }
  parts: any[]
}): string {
  const seedID = String(seed?.info?.id || "")
  if (!seedID) throw new Error("interaction card seed missing info.id")
  const cardID = interactionCardID(seedID)
  const role = String(seed?.info?.role || "system")
  const time = Number(seed?.info?.time?.created || 0)
  if (!(time > 0)) {
    throw new Error(
      `interaction card seed ${seedID} missing info.time.created; server emitter is the single source of truth`,
    )
  }
  const orderKey = requireTimelineOrderKey(seed?.info?.orderKey, `interaction card seed ${seedID}`)
  const parts = Array.isArray(seed?.parts) ? seed.parts.slice() : []
  setCardTreeStore("cards", cardID, {
    id: cardID,
    kind: "message",
    role,
    title: roleTitleKey(role),
    parts,
    childIDs: [],
    orderKey,
    time,
  })
  markCardStatsDirty(cardID)
  return cardID
}

function sessionTurnCardAtOrBefore(session: SessionInfo | undefined, orderKey: string): string | undefined {
  if (!session) return undefined
  let selectedCardID = ""
  let selectedOrderKey = ""
  for (const cardID of new Set(session.messageCardIDs.values())) {
    const card = cardTreeStore.cards[cardID]
    const cardOrderKey = requireTimelineOrderKey(card?.orderKey, `interaction owner card ${cardID}`)
    if (compareTimelineOrderKeys(cardOrderKey, orderKey, "interaction owner") > 0) continue
    if (
      !selectedCardID ||
      compareTimelineOrderKeys(cardOrderKey, selectedOrderKey, "interaction owner selected") >= 0
    ) {
      selectedCardID = cardID
      selectedOrderKey = cardOrderKey
    }
  }
  return selectedCardID || undefined
}

function rebuildInteractionCards(board: any): {
  bySessionCardID: Map<string, string[]>
  topLevel: string[]
} {
  const knownSessionIDs = new Set<string>(sessions.keys())
  const interactions = conversationInteractions(board)
  retireResolvedQuestionDrafts(interactions, board?.task?.directory?.trim() ?? "")
  const { bySession, orphan } = partitionInteractions(interactions, knownSessionIDs)
  const aliveCardIDs = new Set<string>()
  const bySessionCardID = new Map<string, string[]>()
  const topLevel: string[] = []

  const addMessages = (items: any[], sessionID?: string) => {
    const ordered = (Array.isArray(items) ? items : [])
      .flatMap((interaction) => interactionToCardSeeds(interaction))
      .sort((left, right) => compareTimelineOrderKeys(left?.info?.orderKey, right?.info?.orderKey, "interaction seed"))
    for (const seed of ordered) {
      if (cardTreeStore.rewindCursor && seed.info.time.created > cardTreeStore.rewindCursor) continue
      const cardID = upsertInteractionCard(seed)
      aliveCardIDs.add(cardID)
      if (sessionID) {
        const session = sessions.get(sessionID)
        // Attach to the latest turn that existed at the interaction time.
        // Rebuilds can run after newer turns appear; using activeCardID here
        // would make old prompts drift onto the newest card.
        const ownerCardID = sessionTurnCardAtOrBefore(session, seed.info.orderKey)
        if (!ownerCardID) {
          topLevel.push(cardID)
          continue
        }
        const bucket = bySessionCardID.get(ownerCardID)
        if (bucket) bucket.push(cardID)
        else bySessionCardID.set(ownerCardID, [cardID])
      } else {
        topLevel.push(cardID)
      }
    }
  }

  for (const [sessionID, claimed] of bySession.entries()) {
    addMessages(claimed, sessionID)
  }
  addMessages(orphan)

  setCardTreeStore(
    "cards",
    produce((cards: Record<string, CardNode>) => {
      const removedCardIDs: string[] = []
      for (const cardID of Object.keys(cards)) {
        if (!cardID.startsWith("interaction-card:")) continue
        if (!aliveCardIDs.has(cardID)) {
          removedCardIDs.push(cardID)
          delete cards[cardID]
        }
      }
      for (const cardID of removedCardIDs) markCardStatsRemoved(cardID)
    }),
  )

  topLevel.sort((a, b) =>
    compareTimelineOrderKeys(interactionCardOrderKey(a), interactionCardOrderKey(b), "interaction top-level"),
  )
  for (const ids of bySessionCardID.values()) {
    ids.sort((a, b) =>
      compareTimelineOrderKeys(interactionCardOrderKey(a), interactionCardOrderKey(b), "interaction child"),
    )
  }
  return { bySessionCardID, topLevel }
}

function sessionSortOrderKey(cardID: string | undefined): string {
  if (!cardID) return ""
  return typeof cardTreeStore.cards[cardID]?.orderKey === "string" ? cardTreeStore.cards[cardID]!.orderKey : ""
}

/** Display cards this session owns for hierarchy and visibility. Integrity
 *  may pin activeCardID to its dedicated lifecycle card. */
export function sessionOwnedCardIDs(info: SessionInfo): string[] {
  const ids = new Set<string>()
  for (const cid of info.messageCardIDs.values()) ids.add(cid)
  if (info.activeCardID) ids.add(info.activeCardID)
  return [...ids]
}

function pushUniqueChild(target: string[], childID: string): void {
  if (!childID || target.includes(childID)) return
  target.push(childID)
}

function cardHasDisplayPart(card: CardNode | undefined): boolean {
  if (!card) return false
  for (const part of card.parts || []) {
    if (messagePartHasDisplayContent(part)) return true
  }
  return false
}

export function shouldHideSessionCard(card: CardNode | undefined): boolean {
  if (!card || cardHasDisplayPart(card)) return false
  if (card.status === "running") return false
  if (card.status === "error") return false
  if (card.terminalReason === "aborted" && Boolean(card.errorReason?.trim())) return false
  if (card.messageFailures?.length || card.structuredResponses?.length) return false
  if (card.habitGuard || card.habitGuardReviews?.length) return false
  return true
}

export function syncSessionTopLevelVisibility(session: SessionInfo | undefined): void {
  if (!session) return
  let visible = false
  for (const cid of sessionOwnedCardIDs(session)) {
    const card = cardTreeStore.cards[cid]
    if (card && !shouldHideSessionCard(card)) {
      visible = true
      break
    }
  }
  if (session.topLevelVisible === visible) return
  session.topLevelVisible = visible
  rebuildTopLevelOrder()
}

export function rebuildCardHierarchy(): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredHierarchyRebuild = true
    return
  }
  // batch ensures that the interaction-card GC inside rebuildInteractionCards
  // and the final childIDs write at the bottom of this function are visible
  // atomically to downstream reactions. Otherwise a parent card can be
  // observed holding a `childIDs` entry whose corresponding child was just
  // deleted by the GC, causing visibleChildIDsForCard to throw
  // "references missing child …".
  batch(() => rebuildCardHierarchyImpl())
}

function rebuildCardHierarchyImpl(): void {
  const nextChildIDs = new Map<string, string[]>()
  const interactions = rebuildInteractionCards(boardStore.board)

  // Ordinary message-turn cards are top-level by design. Their
  // `orderKey` puts an orchestrator turn that ran after a child agent after
  // that child's card. No parent claim, no "move parent after child" logic.
  const orderedSessions = [...sessions.values()].sort((a, b) => {
    const left = sessionSortOrderKey(a.activeCardID)
    const right = sessionSortOrderKey(b.activeCardID)
    if (!left && !right) return 0
    if (!left) return -1
    if (!right) return 1
    return compareTimelineOrderKeys(left, right, "session hierarchy")
  })
  for (const info of orderedSessions) {
    for (const cid of sessionOwnedCardIDs(info)) {
      if (cardTreeStore.cards[cid]) nextChildIDs.set(cid, nextChildIDs.get(cid) || [])
    }
  }
  for (const [sessionCardID, childIDs] of interactions.bySessionCardID.entries()) {
    const bucket = nextChildIDs.get(sessionCardID) || []
    for (const childID of childIDs) {
      pushUniqueChild(bucket, childID)
      nextChildIDs.set(childID, nextChildIDs.get(childID) || [])
    }
    nextChildIDs.set(sessionCardID, bucket)
  }
  for (const childID of interactions.topLevel) {
    nextChildIDs.set(childID, nextChildIDs.get(childID) || [])
  }

  // Snapshot every affected parent's childIDs BEFORE the produce so we can
  // diff: which children got newly attached (need parentID link + dirty
  // parent), which got detached from a parent without landing in any other
  // (need parentID unlink), and which parents lost or gained any child
  // (need their cached aggregates recomputed). Without this snapshot, an
  // old parent whose child moves to a different parent keeps the
  // stale child's contributions baked into its cached counts forever.
  const affectedParents = new Set<string>()
  for (const info of sessions.values()) {
    for (const cid of sessionOwnedCardIDs(info)) affectedParents.add(cid)
  }
  for (const parentID of nextChildIDs.keys()) affectedParents.add(parentID)

  const childIDsBefore = new Map<string, string[]>()
  for (const parentID of affectedParents) {
    const existing = cardTreeStore.cards[parentID]?.childIDs
    childIDsBefore.set(parentID, Array.isArray(existing) ? [...existing] : [])
  }

  const changedParents = new Set<string>()
  for (const parentID of affectedParents) {
    const before = childIDsBefore.get(parentID)!
    const next = nextChildIDs.get(parentID) ?? []
    if (before.length === next.length && before.every((id, index) => id === next[index])) continue
    changedParents.add(parentID)
    if (cardTreeStore.cards[parentID]) setCardTreeStore("cards", parentID, "childIDs", next)
  }

  // Build the parent-after map across every affected parent so we can tell
  // whether a child that disappeared from one parent's childIDs landed in
  // ANOTHER parent's (move — handled by linkChildToParent below) or in
  // none (orphan — needs unlinkChildFromParent so the bubble-up walk does
  // not keep climbing through a parent that no longer reaches it).
  const parentAfterByChild = new Map<string, string>()
  for (const parentID of affectedParents) {
    const after = cardTreeStore.cards[parentID]?.childIDs ?? []
    for (const childID of after) parentAfterByChild.set(childID, parentID)
  }

  for (const parentID of changedParents) {
    const before = childIDsBefore.get(parentID) ?? []
    for (const childID of before) {
      // Detached from this parent. If another affected parent claimed it,
      // the link below repoints the back-pointer; otherwise it is an orphan
      // and we explicitly clear parentID so bubble-up stops here.
      if (!parentAfterByChild.has(childID)) unlinkChildFromParent(childID)
    }
    markCardStatsDirty(parentID)
  }
  // Link every (new) parent→child edge. Idempotent when the link already
  // matched the prior parent; overwrites stale links from a previous attempt.
  for (const [childID, parentID] of parentAfterByChild.entries()) {
    linkChildToParent(parentID, childID)
  }

  rebuildTopLevelOrder()
}

// ── Top-level ordering ──
//
// One rule: every top-level card sorts by backend `orderKey`. No grouping,
// no per-kind priority lanes. User-request, session cards (orchestrator,
// requirements, architect, planner, build, ...), orphan
// interactions (question / permission), and optimistic bubbles
// all interleave on a single durable timeline axis. Card identity rules
// (see specs/current/architecture/07-panel-reactivity.md §身份规则) still decide
// *whether* a card surfaces at the top level — not where.
//
// Invariants this function relies on, enforced by the writer elsewhere:
//   • Every surfacing card carries `orderKey` from the backend projection.
//   • Integrity and tool cards are always claimed as childIDs of their
//     owning real session before this runs.

export function rebuildTopLevelOrder(): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredTopLevelRebuild = true
    return
  }
  const claimedChildIDs = new Set<string>()
  for (const node of Object.values(cardTreeStore.cards)) {
    for (const childID of node.childIDs || []) claimedChildIDs.add(childID)
  }

  // A contentless running Agent card is the real pre-output lifecycle fact and
  // remains visible as the pending thinking row. Contentless idle/completed/
  // aborted cards stay out of the conversation, while a pre-output error keeps
  // its ordinary diagnostic card.
  const hiddenSessionCardIDs = new Set<string>()
  for (const info of sessions.values()) {
    for (const cid of sessionOwnedCardIDs(info)) {
      if (shouldHideSessionCard(cardTreeStore.cards[cid])) hiddenSessionCardIDs.add(cid)
    }
  }

  const order: string[] = []
  for (const cardID of Object.keys(cardTreeStore.cards)) {
    if (claimedChildIDs.has(cardID)) continue
    if (hiddenSessionCardIDs.has(cardID)) continue
    const card = cardTreeStore.cards[cardID]
    if (!card) continue
    if (card.kind === "tool") continue
    order.push(cardID)
  }

  order.sort((a, b) => {
    const ca = cardTreeStore.cards[a]
    const cb = cardTreeStore.cards[b]
    return compareTimelineOrderKeys(ca?.orderKey, cb?.orderKey, "top-level card")
  })

  replaceCardTreeOrder(order)
}

/** Create or refresh the ordinary display card for one message turn and
 *  point the session's active pointers at it. */
export function ensureMessageTurnProjection(session: SessionInfo, messageID: string, opts: EnsureTurnCardOpts): string {
  const stage = opts.stage || session.stage || ""
  if (!isUserStage(stage) && !opts.agentID) {
    throw new Error(`message ${messageID} agent turn requires canonical agentID`)
  }
  const canonicalCardID = messageTurnCardID(stage, session.sessionID, messageID)
  let cardID = canonicalCardID
  const activeOccurrenceInputMessageID = opts.occurrenceInputMessageID ?? session.activeOccurrenceInputMessageID
  const lifecycleCardID = activeOccurrenceInputMessageID
    ? occurrenceCardID(stage, session.sessionID, activeOccurrenceInputMessageID)
    : sessionCardID(stage, session.sessionID)
  const preserveDedicatedLifecycleCard = stage === "integrity" && Boolean(cardTreeStore.cards[lifecycleCardID])

  const prior = session.messageCardIDs.get(messageID)
  if (prior) cardID = prior

  if (preserveDedicatedLifecycleCard) {
    session.messageCardIDs.set(messageID, lifecycleCardID)
    session.activeMessageID = messageID
    session.activeCardID = lifecycleCardID
    if (!opts.deferHierarchy) rebuildCardHierarchy()
    return lifecycleCardID
  }

  if (!prior && lifecycleCardID !== cardID && cardTreeStore.cards[lifecycleCardID]) {
    migrateLifecycleCardToTurnCard(session, lifecycleCardID, cardID, messageID, opts.orderKey, opts.time)
  }
  const existing = cardTreeStore.cards[cardID]
  if (existing) {
    setCardTreeStore("cards", cardID, "sessionID", session.sessionID)
    if (existing.author !== opts.author) setCardTreeStore("cards", cardID, "author", opts.author)
    if (existing.parentSessionID !== session.parentSessionID) {
      setCardTreeStore("cards", cardID, "parentSessionID", session.parentSessionID || undefined)
    }
    if (!isUserStage(stage) && existing.agentID !== opts.agentID) {
      setCardTreeStore("cards", cardID, "agentID", opts.agentID)
    }
    if (!existing.messageID) setCardTreeStore("cards", cardID, "messageID", messageID)
    if (existing.orderKey !== opts.orderKey) setCardTreeStore("cards", cardID, "orderKey", opts.orderKey)
    if (opts.stampServerTime && prior && existing.messageID === messageID && existing.time !== opts.time) {
      setCardTreeStore("cards", cardID, "time", opts.time)
      markCardStatsDirty(cardID)
    }
    if (!existing.terminalReason) {
      setCardTreeStore("cards", cardID, "status", initialSessionCardStatus(stage))
    }
  } else {
    setCardTreeStore(
      "cards",
      cardID,
      createSessionCardNode(
        cardID,
        stage,
        opts.agentID,
        opts.orderKey,
        opts.time,
        session.sessionID,
        messageID,
        [],
        [],
        session.parentSessionID,
        opts.author,
      ),
    )
  }
  // Freeze the previous still-running turn: a newer real message in the
  // same session means the older turn is no longer the active stream.
  const prevCardID = session.activeCardID
  if (prevCardID && prevCardID !== cardID && cardTreeStore.cards[prevCardID]?.status === "running") {
    setCardTreeStore("cards", prevCardID, "status", "completed")
  }

  const projectedCard = cardTreeStore.cards[cardID]
  if (projectedCard) {
    const contexts = projectedCard.collapsedContexts ?? []
    const index = contexts.findIndex((entry) => entry.messageID === messageID)
    if (contexts[index]?.kind !== opts.contextKind) {
      const next = contexts.slice()
      if (opts.contextKind) next[index < 0 ? next.length : index] = { messageID, kind: opts.contextKind }
      else next.splice(index, 1)
      setCardTreeStore("cards", cardID, "collapsedContexts", next)
    }
  }

  session.messageCardIDs.set(messageID, cardID)
  if (opts.occurrenceInputMessageID) {
    bindMessageOccurrence(session, opts.occurrenceInputMessageID, cardID, isUserStage(stage))
    advanceActiveOccurrence(session, opts.occurrenceInputMessageID, opts.orderKey, cardID)
  }
  session.activeMessageID = messageID
  if (!preserveDedicatedLifecycleCard && !opts.occurrenceInputMessageID) session.activeCardID = cardID

  if (!opts.deferHierarchy) rebuildCardHierarchy()
  return cardID
}
