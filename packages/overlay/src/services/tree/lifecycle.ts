import type { ConversationEvent } from "./event-identity"
import { type ProjectedSessionStatus, type SessionInfo, type MessageInfo } from "./contracts"
import {
  sessionHasExecutableLifecycle,
  pendingSessionStatus,
  messages,
  sessions,
  messageTimeOrder,
  runningReviews,
  terminalReviewOrderKeys,
  advanceActiveOccurrence,
  cardCanReceiveSessionLifecycle,
} from "./indexes"
import {
  propsOf,
  mapSessionStatusToCardStatus,
  terminalCardProjection,
  eventEmittedAt,
  occurrenceCardID,
  createSessionCardNode,
  isUserStage,
} from "./identity"
import { messageFailurePresentation } from "../../utils/message-part"
import { cardTreeStore, setCardTreeStore } from "../../store/card-tree"
import {
  compareTimelineOrderKeys,
  requireTimelineOrderKeyDomain,
  timelineOrderKeyTime,
} from "../../utils/timeline-order"
import {
  shouldHideSessionCard,
  syncSessionTopLevelVisibility,
  rebuildTopLevelOrder,
  rebuildCardHierarchy,
  ensureSessionProjection,
} from "./hierarchy"
import { stopSessionLiveThroughput } from "./throughput"
import { boardStore, setBoardStore } from "../../store/board"
import { regroupTimelineSegments } from "./timeline"

function sessionLifecycleHasVisiblePreOutput(projected: ProjectedSessionStatus): boolean {
  return (
    projected.cardStatus === "running" ||
    projected.cardStatus === "error" ||
    (projected.terminalReason === "aborted" && Boolean(projected.errorReason?.trim()))
  )
}

function holdSessionLifecycleForExecutableCard(
  event: ConversationEvent,
  session: SessionInfo,
  projected: ProjectedSessionStatus,
): void {
  if (!projected.sessionID || !projected.inputMessageID) {
    throw new Error("execution lifecycle pending projection requires occurrence identity")
  }
  const pendingKey = `${projected.sessionID}:${projected.inputMessageID}`
  if (!sessionHasExecutableLifecycle(session)) {
    pendingSessionStatus.delete(pendingKey)
    return
  }
  if (sessionLifecycleHasVisiblePreOutput(projected)) {
    materializeLifecycleCard(event, session, projected)
    return
  }
  pendingSessionStatus.set(pendingKey, projected)
}

function projectSessionStatus(event: ConversationEvent): ProjectedSessionStatus {
  const props = propsOf(event)
  const sessionID = String(props.sessionID || "")
  const inputMessageID = String(props.inputMessageID || "")
  if (!sessionID || !inputMessageID) {
    throw new Error("agent.execution.lifecycle missing sessionID/inputMessageID")
  }
  const status = typeof props.status === "object" ? props.status : undefined
  const cardStatus = mapSessionStatusToCardStatus(status)
  if (!cardStatus) {
    throw new Error(`agent.execution.lifecycle unknown status shape: ${JSON.stringify(status)}`)
  }
  const projected: ProjectedSessionStatus = { sessionID, inputMessageID, cardStatus }
  if (status?.type === "retry") {
    const attempt = Number(status.attempt)
    const next = Number(status.next)
    projected.retry = {
      attempt: Number.isFinite(attempt) && attempt > 0 ? Math.trunc(attempt) : 1,
      message: typeof status.message === "string" ? status.message.trim() : "",
      next: Number.isFinite(next) && next > 0 ? next : 0,
    }
  }
  if (status?.type === "terminal") {
    projected.terminalReason = terminalCardProjection(status).terminalReason
    projected.timeCompleted = eventEmittedAt(event, "agent.execution.lifecycle terminal")
    if (
      cardStatus === "error" ||
      (projected.terminalReason === "aborted" && typeof status.error === "string" && status.error.trim().length > 0)
    ) {
      const failure = messageFailurePresentation(typeof status.error === "string" ? status.error : "")
      projected.errorReason = failure.reason
      projected.errorDetails = failure.details
    }
  }
  return projected
}

export function applyProjectedSessionStatus(cardID: string, projected: ProjectedSessionStatus): void {
  const currentCard = cardTreeStore.cards[cardID]
  if (
    projected.cardStatus === "idle" &&
    (currentCard?.status === "error" || currentCard?.terminalReason === "aborted") &&
    currentCard?.errorReason
  ) {
    return
  }
  setCardTreeStore("cards", cardID, "status", projected.cardStatus)
  setCardTreeStore("cards", cardID, "retry", projected.retry)
  if (projected.terminalReason) {
    setCardTreeStore("cards", cardID, "terminalReason", projected.terminalReason)
  }
  if (
    (projected.cardStatus === "completed" || projected.cardStatus === "error") &&
    projected.timeCompleted &&
    !cardTreeStore.cards[cardID]?.timeCompleted
  ) {
    setCardTreeStore("cards", cardID, "timeCompleted", projected.timeCompleted)
  }
  let latestMessage: MessageInfo | undefined
  if (projected.inputMessageID) {
    for (const message of messages.values()) {
      if (message.sessionID !== projected.sessionID || message.parentMessageID !== projected.inputMessageID) continue
      if (!latestMessage || compareTimelineOrderKeys(message.orderKey, latestMessage.orderKey, "failure message") > 0) {
        latestMessage = message
      }
    }
  }
  const failure = latestMessage?.settlement?.errorReason ? latestMessage.settlement : projected
  if (failure.errorReason) {
    setCardTreeStore("cards", cardID, "errorReason", failure.errorReason)
    setCardTreeStore("cards", cardID, "errorDetails", failure.errorDetails)
  }
}

function applySessionLifecycleProjection(
  session: SessionInfo,
  cardID: string,
  projected: ProjectedSessionStatus,
): void {
  const cardWasHidden = shouldHideSessionCard(cardTreeStore.cards[cardID])
  const sessionWasVisible = session.topLevelVisible
  applyProjectedSessionStatus(cardID, projected)
  const cardIsHidden = shouldHideSessionCard(cardTreeStore.cards[cardID])
  syncSessionTopLevelVisibility(session)
  if (cardWasHidden !== cardIsHidden && sessionWasVisible === session.topLevelVisible) {
    rebuildTopLevelOrder()
  }
}

export function prepareSessionStatus(event: ConversationEvent) {
  const props = propsOf(event)
  const sessionID = String(props.sessionID || "")
  if (!sessionID) {
    throw new Error("agent.execution.lifecycle missing sessionID")
  }
  const inputMessageID = String(props.inputMessageID || "")
  if (!inputMessageID) throw new Error("agent.execution.lifecycle missing inputMessageID")
  const lifecycleOrderKey = requireTimelineOrderKeyDomain(
    event?.orderKey,
    `agent.execution.lifecycle ${sessionID}`,
    "session",
  )
  const current = sessions.get(sessionID)
  const previous = current?.occurrenceIdentities.get(inputMessageID)
  const active = current?.activeOccurrenceInputMessageID
  const input = messages.get(inputMessageID)
  const latest = active && messages.get(active)
  if (input && input.sessionID !== sessionID) return
  const statusType = typeof props.status === "object" && props.status ? props.status.type : undefined
  const isSettlement = statusType === "idle" || statusType === "terminal"
  // The server stamps all states of one occurrence with its input creation
  // key. Compare emission times *within* that key, never against reply time.
  const emittedAt = eventEmittedAt(event, "agent.execution.lifecycle")
  if (previous?.lifecycleOrderKey) {
    const order = compareTimelineOrderKeys(lifecycleOrderKey, previous.lifecycleOrderKey)
    if (order < 0 || (order === 0 && (emittedAt < previous.lifecycleAt || previous.lifecycle?.terminalReason))) return
  }
  let priorOccurrence = false
  if (active && active !== inputMessageID) {
    const earlierKnown =
      Boolean(previous) &&
      (!current.activeOccurrenceOrderKey ||
        compareTimelineOrderKeys(lifecycleOrderKey, current.activeOccurrenceOrderKey) <= 0 ||
        Boolean(input && latest && messageTimeOrder(input, latest) < 0))
    if (earlierKnown) {
      // A known earlier occurrence (such as a turn superseded mid-stream by Steer)
      // may still settle monotonically to idle/terminal, but must not re-enter
      // streaming/retry once a newer occurrence owns the session.
      if (!isSettlement) return
      priorOccurrence = true
    } else {
      if (input && latest && messageTimeOrder(input, latest) < 0) return
      if (
        current.activeOccurrenceOrderKey &&
        compareTimelineOrderKeys(lifecycleOrderKey, current.activeOccurrenceOrderKey) <= 0
      )
        return
    }
  }
  return { props, sessionID, inputMessageID, lifecycleOrderKey, emittedAt, priorOccurrence }
}

export function handleSessionStatus(event: ConversationEvent, accepted: NonNullable<ReturnType<typeof prepareSessionStatus>>): void {
  const { props, sessionID, inputMessageID, lifecycleOrderKey, emittedAt, priorOccurrence } = accepted
  const projected = projectSessionStatus(event)
  const info = ensureLifecycleSessionProjection(event, sessionID)
  const identity = info?.occurrenceIdentities.get(inputMessageID)
  if (identity) {
    identity.lifecycle = projected
    identity.lifecycleOrderKey = lifecycleOrderKey
    identity.lifecycleAt = emittedAt
  }
  if (projected.terminalReason && !priorOccurrence) {
    const reviewID = `integrity:${sessionID}`
    runningReviews.delete(reviewID)
    terminalReviewOrderKeys.set(reviewID, lifecycleOrderKey)
  }
  const lifecycleStatusType = typeof props.status === "object" ? props.status?.type : undefined
  const occurrenceOwnerCardID = info?.occurrenceCardIDs.get(inputMessageID)
  if (info && !priorOccurrence) advanceActiveOccurrence(info, inputMessageID, lifecycleOrderKey, occurrenceOwnerCardID)
  if (
    !priorOccurrence &&
    info?.activeOccurrenceInputMessageID === inputMessageID &&
    (lifecycleStatusType === "idle" || lifecycleStatusType === "terminal" || lifecycleStatusType === "retry")
  ) {
    stopSessionLiveThroughput(sessionID)
  }
  if (
    !priorOccurrence &&
    info?.activeOccurrenceInputMessageID === inputMessageID &&
    boardStore.selectedSource?.kind === "session" &&
    boardStore.selectedSource.id === sessionID &&
    boardStore.board?.kind === "session" &&
    boardStore.board.sessionID === sessionID
  ) {
    const lifecycleType = lifecycleStatusType
    const boardStatus = lifecycleType === "streaming" || lifecycleType === "retry" ? "active" : lifecycleType
    if (boardStatus !== "active" && boardStatus !== "idle" && boardStatus !== "terminal") {
      throw new Error(
        `agent.execution.lifecycle ${sessionID} has unsupported board lifecycle ${lifecycleType || "<missing>"}`,
      )
    }
    setBoardStore("board", "status", boardStatus)
  }
  const pendingKey = `${sessionID}:${inputMessageID}`
  if (!info || !occurrenceOwnerCardID || !cardTreeStore.cards[occurrenceOwnerCardID]) {
    if (info && sessionHasExecutableLifecycle(info)) {
      if (!priorOccurrence && sessionLifecycleHasVisiblePreOutput(projected)) {
        materializeLifecycleCard(event, info, projected)
      } else {
        pendingSessionStatus.set(pendingKey, projected)
      }
    }
    return
  }
  if (!cardCanReceiveSessionLifecycle(info, occurrenceOwnerCardID)) {
    holdSessionLifecycleForExecutableCard(event, info, projected)
    return
  }
  applySessionLifecycleProjection(info, occurrenceOwnerCardID, projected)
}

/** Materialize a real Agent lifecycle card before its first displayable
 * message. Running cards render as the pending thinking row; error cards retain
 * the ordinary diagnostic surface. The same deterministic card is migrated
 * into the first real message turn. */
function materializeLifecycleCard(event: ConversationEvent, session: SessionInfo, projected: ProjectedSessionStatus): void {
  const orderKey = requireTimelineOrderKeyDomain(event?.orderKey, `lifecycle ${session.sessionID}`, "session")
  const inputMessageID = projected.inputMessageID
  if (!inputMessageID) throw new Error(`lifecycle ${session.sessionID} missing execution occurrence identity`)
  const identity = session.occurrenceIdentities.get(inputMessageID)
  if (!identity) throw new Error(`lifecycle ${session.sessionID}/${inputMessageID} missing occurrence identity`)
  const cardID = occurrenceCardID(identity.stage, session.sessionID, inputMessageID)
  const created = !cardTreeStore.cards[cardID]
  if (created) {
    setCardTreeStore(
      "cards",
      cardID,
      createSessionCardNode(
        cardID,
        identity.stage,
        identity.agentID,
        orderKey,
        timelineOrderKeyTime(orderKey, `lifecycle ${session.sessionID}`),
        session.sessionID,
        "",
        [],
        [],
        session.parentSessionID,
      ),
    )
  }
  advanceActiveOccurrence(session, inputMessageID, orderKey, cardID)
  session.occurrenceCardIDs.set(inputMessageID, cardID)
  // A restored failure may arrive after its input and the next input were
  // already grouped. Give the standalone card its actual place between them.
  if (created) regroupTimelineSegments({ deferHierarchy: true })
  if (projected.sessionID && projected.inputMessageID) {
    pendingSessionStatus.delete(`${projected.sessionID}:${projected.inputMessageID}`)
  }
  rebuildCardHierarchy()
  applySessionLifecycleProjection(session, cardID, projected)
}

/** Drain any execution lifecycle buffered for this session. Called from
 *  ensureSessionCard after the session is committed, parallel to
 */
export function drainPendingSessionStatus(sessionID: string): void {
  const session = sessions.get(sessionID)
  if (!session) return
  for (const [pendingKey, projected] of pendingSessionStatus) {
    if (projected.sessionID !== sessionID || !projected.inputMessageID) continue
    const cardID = session.occurrenceCardIDs.get(projected.inputMessageID)
    if (!cardID || !cardTreeStore.cards[cardID]) continue
    if (!cardCanReceiveSessionLifecycle(session, cardID)) {
      if (!sessionHasExecutableLifecycle(session)) pendingSessionStatus.delete(pendingKey)
      continue
    }
    pendingSessionStatus.delete(pendingKey)
    applySessionLifecycleProjection(session, cardID, projected)
  }
}

function lifecycleStageFromProps(props: ReturnType<typeof propsOf>): string {
  const channel = String(props.channel || "").trim()
  if (!channel) throw new Error("tree-writer: lifecycle event is missing channel")
  if (channel === "filtered") throw new Error("tree-writer: retired hidden lifecycle channel is invalid")
  if (channel === "main") return "user"
  return channel
}

/** Index lifecycle metadata. Non-terminal lifecycle events stay buffered
 * until a real message/part materializes the session card; terminal failures
 * materialize a lifecycle card so pre-message startup failures remain visible. */
function ensureLifecycleSessionProjection(event: ConversationEvent, sessionID: string): SessionInfo | undefined {
  const props = propsOf(event)
  const existing = sessions.get(sessionID)
  const stage = lifecycleStageFromProps(props)
  const agentID = String(props.agentID || "").trim()
  if (!agentID) throw new Error(`tree-writer: lifecycle event for ${sessionID} is missing agentID`)
  const parentSessionID = String(props.parentSessionID || "")
  if (existing) {
    if (existing.parentSessionID && parentSessionID && existing.parentSessionID !== parentSessionID) {
      throw new Error(
        `tree-writer: lifecycle session ${sessionID} parentSessionID drift: ${existing.parentSessionID || "<none>"} -> ${parentSessionID || "<none>"}`,
      )
    }
  }
  const session = ensureSessionProjection(sessionID, {
    agentID: isUserStage(stage) ? undefined : agentID,
    stage,
    parentSessionID,
  })
  const inputMessageID = String(props.inputMessageID || "")
  if (!inputMessageID) throw new Error(`tree-writer: lifecycle event for ${sessionID} is missing inputMessageID`)
  const occurrenceIdentity = session.occurrenceIdentities.get(inputMessageID)
  if (occurrenceIdentity && (occurrenceIdentity.agentID !== agentID || occurrenceIdentity.stage !== stage)) {
    throw new Error(`tree-writer: lifecycle occurrence ${inputMessageID} identity changed`)
  }
  if (!occurrenceIdentity) session.occurrenceIdentities.set(inputMessageID, { agentID, stage })
  return session
}
