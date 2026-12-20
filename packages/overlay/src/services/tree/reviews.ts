import { sessionCardID, eventEmittedAt, propsOf, createSessionCardNode, roleTitleKey } from "./identity"
import { terminalReviewOrderKeys, runningReviews } from "./indexes"
import { compareTimelineOrderKeys, requireTimelineOrderKey } from "../../utils/timeline-order"
import { type ReviewStreamPhase, type ReviewStreamStep, type RunningReviewPayload, type SessionInfo } from "./contracts"
import { cardTreeStore, setCardTreeStore } from "../../store/card-tree"
import { produce } from "solid-js/store"
import { markCardStatsDirty } from "../../store/card-tree-stats"
import { rebuildTopLevelOrder, ensureSessionProjection, rebuildCardHierarchy } from "./hierarchy"
import { drainPendingSessionStatus } from "./lifecycle"
import { t } from "../../utils/i18n"
import { stageAccent } from "../../utils/card-color"

// ── Shared review stream + completed review bodies ──

function integrityCardID(sessionID: string): string {
  return sessionCardID("integrity", sessionID)
}

function acceptReviewEvent(reviewID: string, orderKey: string, opensOccurrence = false): boolean {
  const terminalOrderKey = terminalReviewOrderKeys.get(reviewID)
  if (terminalOrderKey) {
    if (!opensOccurrence) return false
    if (compareTimelineOrderKeys(orderKey, terminalOrderKey, `review ${reviewID} terminal`) <= 0) return false
    terminalReviewOrderKeys.delete(reviewID)
  }
  const active = runningReviews.get(reviewID)
  return !active || compareTimelineOrderKeys(orderKey, active.orderKey, `review ${reviewID} active`) >= 0
}

function normalizeReviewPhase(raw: string): ReviewStreamPhase {
  if (raw === "integrity") return raw
  throw new Error(`review.stream phase unsupported: ${raw}`)
}

function normalizeReviewStep(raw: string): ReviewStreamStep | undefined {
  if (!raw) return undefined
  if (
    raw === "manifest" ||
    raw === "runtime" ||
    raw === "visual" ||
    raw === "specialist" ||
    raw === "agent" ||
    raw === "post_repair"
  )
    return raw
  throw new Error(`review.stream progress currentStep unsupported: ${raw}`)
}

function reviewCardID(p: Pick<RunningReviewPayload, "phase" | "reviewID" | "sessionID">): string {
  if (!p.sessionID) throw new Error(`review.stream.${p.phase} missing sessionID (reviewID=${p.reviewID})`)
  return integrityCardID(p.sessionID)
}

function integritySessionIDFromReviewID(reviewID: string): string | undefined {
  const prefix = "integrity:"
  if (!reviewID.startsWith(prefix)) return undefined
  const sessionID = reviewID.slice(prefix.length)
  return sessionID.startsWith("ses") ? sessionID : undefined
}

function requireExactReviewAgentID(value: unknown, reviewID: string): string {
  const agentID = String(value || "").trim()
  if (!agentID) throw new Error(`review stream ${reviewID} missing exact agentID`)
  return agentID
}

function reconstructRunningIntegrityReview(input: {
  taskID: string
  reviewID: string
  phase: ReviewStreamPhase
  event: any
  attempt: number
  elapsedMs?: number
  agentID: string
}): RunningReviewPayload | undefined {
  if (input.phase !== "integrity") return undefined
  const sessionID = integritySessionIDFromReviewID(input.reviewID)
  if (!sessionID) return undefined
  const elapsedMs = Math.max(0, Number(input.elapsedMs || 0))
  const payload: RunningReviewPayload = {
    taskID: input.taskID,
    reviewID: input.reviewID,
    phase: input.phase,
    sessionID,
    agentID: input.agentID,
    orderKey: requireTimelineOrderKey(input.event?.orderKey, `review.stream.${input.phase} ${input.reviewID}`),
    startedAt: Math.max(1, eventEmittedAt(input.event, `review.stream.${input.phase} ${input.reviewID}`) - elapsedMs),
    attempt: input.attempt,
    elapsedMs,
  }
  materializeRunningReview(payload)
  runningReviews.set(input.reviewID, payload)
  return payload
}

function ensureIntegrityReviewProjection(input: {
  taskID: string
  reviewID: string
  phase: ReviewStreamPhase
  event: any
  attempt: number
  elapsedMs?: number
  agentID: string
}): RunningReviewPayload | undefined {
  const exactAgentID = requireExactReviewAgentID(input.agentID, input.reviewID)
  const existing = runningReviews.get(input.reviewID)
  if (existing) {
    if (existing.agentID !== exactAgentID) {
      throw new Error(`review stream ${input.reviewID} agentID drift: ${existing.agentID} -> ${exactAgentID}`)
    }
    return existing
  }
  return reconstructRunningIntegrityReview({ ...input, agentID: exactAgentID })
}

export function handleReviewStreamStarted(event: any): void {
  const props = propsOf(event)
  const taskID = String(props.taskID || "")
  const reviewID = String(props.reviewID || "")
  const phase = normalizeReviewPhase(String(props.phase || ""))
  const sessionID = typeof props.sessionID === "string" ? props.sessionID : undefined
  if (!taskID) throw new Error("review.stream.started missing taskID")
  if (!reviewID) throw new Error(`review.stream.started missing reviewID (taskID=${taskID})`)
  const agentID = requireExactReviewAgentID(props.agentID, reviewID)
  if (phase === "integrity" && !sessionID)
    throw new Error(`review.stream.started integrity missing sessionID (taskID=${taskID})`)
  const orderKey = requireTimelineOrderKey(event?.orderKey, `review.stream.started ${reviewID}`)
  if (!acceptReviewEvent(reviewID, orderKey, true)) return
  const payload: RunningReviewPayload = {
    taskID,
    reviewID,
    phase,
    sessionID,
    agentID,
    orderKey,
    startedAt: eventEmittedAt(event, `review.stream.started ${reviewID}`),
    attempt: 0,
    elapsedMs: 0,
  }
  const existing = runningReviews.get(reviewID)
  if (existing && existing.agentID !== agentID) {
    throw new Error(`review stream ${reviewID} agentID drift: ${existing.agentID} -> ${agentID}`)
  }
  materializeRunningReview(payload)
  runningReviews.set(reviewID, payload)
}

export function handleReviewStreamProgress(event: any): void {
  const props = propsOf(event)
  const taskID = String(props.taskID || "")
  const reviewID = String(props.reviewID || "")
  const phase = normalizeReviewPhase(String(props.phase || ""))
  if (!taskID) throw new Error("review.stream.progress missing taskID")
  if (!reviewID) throw new Error(`review.stream.progress missing reviewID (taskID=${taskID})`)
  const attempt = Number(props.attempt || 0)
  const elapsedMs = Number(props.elapsedMs || props.elapsed_ms || 0)
  const agentID = requireExactReviewAgentID(props.agentID, reviewID)
  const orderKey = requireTimelineOrderKey(event?.orderKey, `review.stream.progress ${reviewID}`)
  if (!acceptReviewEvent(reviewID, orderKey)) return
  const existing = ensureIntegrityReviewProjection({
    taskID,
    reviewID,
    phase,
    event,
    attempt,
    elapsedMs,
    agentID,
  })
  if (!existing) {
    throw new Error(`review.stream.progress arrived before started (taskID=${taskID}, reviewID=${reviewID})`)
  }
  const payload: RunningReviewPayload = {
    ...existing,
    taskID,
    reviewID,
    phase,
    orderKey,
    startedAt: existing.startedAt,
    attempt,
    elapsedMs,
    currentStep: normalizeReviewStep(String(props.currentStep || props.current_step || "")),
    activity: typeof props.activity === "string" ? props.activity : undefined,
    reviewerID: typeof props.reviewerID === "string" ? props.reviewerID : undefined,
    roundID: typeof props.roundID === "string" ? props.roundID : undefined,
    summary: typeof props.summary === "string" ? props.summary : undefined,
  }
  materializeRunningReview(payload)
  runningReviews.set(reviewID, payload)
}

export function handleReviewStreamChunk(event: any): void {
  const props = propsOf(event)
  const taskID = String(props.taskID || "")
  const reviewID = String(props.reviewID || "")
  const phase = normalizeReviewPhase(String(props.phase || ""))
  if (!taskID) throw new Error("review.stream.chunk missing taskID")
  if (!reviewID) throw new Error(`review.stream.chunk missing reviewID (taskID=${taskID})`)
  const kind = String(props.kind || "")
  const delta = String(props.delta || "")
  const attempt = Number(props.attempt || 1)
  const agentID = requireExactReviewAgentID(props.agentID, reviewID)
  const orderKey = requireTimelineOrderKey(event?.orderKey, `review.stream.chunk ${reviewID}`)
  if (!acceptReviewEvent(reviewID, orderKey)) return
  if (kind !== "reasoning") {
    throw new Error(`review.stream.chunk unexpected kind: ${kind}`)
  }
  if (!delta) return

  const running = ensureIntegrityReviewProjection({
    taskID,
    reviewID,
    phase,
    event,
    attempt,
    agentID,
  })
  if (!running) {
    throw new Error(`review.stream.chunk arrived before started (taskID=${taskID}, reviewID=${reviewID})`)
  }
  const cardID = reviewCardID({ ...running, phase })
  const existing = cardTreeStore.cards[cardID]
  if (!existing) {
    throw new Error(`review.stream.chunk missing materialized card (taskID=${taskID}, reviewID=${reviewID})`)
  }

  const partID = `review:${reviewID}:reasoning:${attempt}`

  setCardTreeStore(
    "cards",
    cardID,
    "parts",
    produce((parts: any[]) => {
      const idx = parts.findIndex((p) => p?.partID === partID)
      if (idx >= 0) {
        parts[idx].text = String(parts[idx].text || "") + delta
      } else {
        parts.push({
          type: "reasoning",
          partID,
          orderKey: requireTimelineOrderKey(event?.orderKey, partID),
          text: delta,
        })
      }
    }),
  )
  markCardStatsDirty(cardID)
  rebuildTopLevelOrder()
}

/** Integrity is a real session, but its reasoning/verdict reach the overlay
 *  through `integrity.review.*` events (NOT `message.updated`), so there is
 *  no durable messageID to scope a message-turn card by. It therefore keeps
 *  a single dedicated card id (`integrity:session:<sid>`). We still register
 *  a SessionInfo so execution lifecycle / usage routing (active turn card) works
 *  uniformly — `activeCardID` is pinned to the dedicated card. */
function ensureIntegritySession(
  sessionID: string,
  agentID: string,
  orderKey: string,
  time: number,
): { session: SessionInfo; cardID: string } {
  const exactAgentID = agentID.trim()
  if (!exactAgentID) throw new Error(`integrity session ${sessionID} missing exact agentID`)
  const session = ensureSessionProjection(sessionID, {
    agentID: exactAgentID,
    stage: "integrity",
    parentSessionID: "",
  })
  const cardID = sessionCardID("integrity", sessionID)
  const created = !cardTreeStore.cards[cardID]
  if (created) {
    setCardTreeStore(
      "cards",
      cardID,
      createSessionCardNode(cardID, "integrity", exactAgentID, orderKey, time, sessionID, ""),
    )
  } else if (cardTreeStore.cards[cardID]?.agentID !== exactAgentID) {
    throw new Error(
      `integrity session ${sessionID} agentID drift: ${String(cardTreeStore.cards[cardID]?.agentID || "<missing>")} -> ${exactAgentID}`,
    )
  }
  session.activeCardID = cardID
  if (created) {
    rebuildCardHierarchy()
    drainPendingSessionStatus(sessionID)
  }
  return { session, cardID }
}

/** Upsert the running-phase integrity session card. Integrity is now a normal
 *  agent session, so lifecycle events target the session card directly. */
function materializeRunningReview(p: RunningReviewPayload): void {
  if (!p.sessionID) throw new Error(`review.stream integrity missing sessionID (reviewID=${p.reviewID})`)
  materializeRunningIntegrity({
    taskID: p.taskID,
    reviewID: p.reviewID,
    sessionID: p.sessionID,
    agentID: p.agentID,
    orderKey: p.orderKey,
    startedAt: p.startedAt,
    attempt: p.attempt,
    elapsedMs: p.elapsedMs,
    phase: p.phase,
    currentStep: p.currentStep,
    activity: p.activity,
    reviewerID: p.reviewerID,
    roundID: p.roundID,
    summary: p.summary,
  })
}

function materializeRunningIntegrity(p: RunningReviewPayload & { sessionID: string }): void {
  const { cardID } = ensureIntegritySession(p.sessionID, p.agentID, p.orderKey, p.startedAt)
  const existing = cardTreeStore.cards[cardID]
  // Subtitle carries only the retry attempt label (when applicable).
  // The live elapsed-time display is owned by CardHeader's
  // `.card__duration` chip, which subtracts `time` from a shared 1Hz
  // tick (services/clock.ts). `p.elapsedMs` stays on the payload
  // because it still reconstructs `startedAt` on SSE replay above.
  const subtitle = p.attempt > 0 ? t("integrity.attempt_label", { value: String(p.attempt) }) : undefined
  // Progress ticks every 20s. If the card already exists, patch only the
  // volatile fields (status + subtitle) — writing a fresh card with
  // `parts: []` would wipe any reasoning/tool_input chunks that have
  // streamed in between two Progress events.
  if (existing) {
    setCardTreeStore("cards", cardID, {
      ...existing,
      status: "running",
      subtitle,
      stage: "integrity",
      accent: stageAccent("integrity"),
      title: roleTitleKey("integrity"),
      reviewStream: {
        phase: "integrity",
        currentStep: p.currentStep,
        activity: p.activity,
        reviewerID: p.reviewerID,
        roundID: p.roundID,
        elapsedMs: p.elapsedMs,
        summary: p.summary,
      },
    })
    return
  }
  throw new Error(`integrity session card missing after ensureIntegritySession (sessionID=${p.sessionID})`)
}
