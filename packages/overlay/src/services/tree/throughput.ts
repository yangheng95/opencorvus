import type { Part } from "@opencorvus-ai/sdk"
import { createSignal } from "solid-js"
import {
  type MutableLiveSessionThroughput,
  type SettledSessionThroughputSnapshot,
  type MessageInfo,
  type ProjectedSessionStatus,
  type SessionThroughputRuntimeState,
  type LiveSessionThroughputSnapshot,
} from "./contracts"
import { weightScriptCounts, countScriptCharacters, resolveStepThroughput } from "@opencorvus-ai/util/token-throughput"
import { compareTimelineOrderKeys } from "../../utils/timeline-order"

/** Standalone Question facts and pending Permission requests share one projection.
 *  Engine task interactions are normalized by the backend into board.interactions
 *  and must not be duplicated here. */
const [sessionThroughputVersion, setSessionThroughputVersion] = createSignal(0)

export const sessionLiveThroughput = new Map<string, MutableLiveSessionThroughput>()

export const sessionSettledThroughput = new Map<string, SettledSessionThroughputSnapshot>()

export function bumpSessionThroughputVersion(): void {
  setSessionThroughputVersion((version) => version + 1)
}

export function isThroughputEligibleAssistant(
  owner: Pick<MessageInfo, "role" | "author" | "settlement"> | undefined,
): boolean {
  if (!owner) return false
  if (owner.role !== "assistant") return false
  if (owner.author === "compaction") return false
  return true
}

export function startSessionLiveThroughput(sessionID: string, messageID: string): void {
  if (!sessionID || !messageID) return
  sessionLiveThroughput.set(sessionID, {
    active: true,
    messageID,
    firstDeltaAt: null,
    lastDeltaAt: null,
    partWeights: new Map(),
    totalWeight: 0,
  })
  bumpSessionThroughputVersion()
}

export function stopSessionLiveThroughput(sessionID: string, expectedMessageID?: string): void {
  if (!sessionID) return
  const current = sessionLiveThroughput.get(sessionID)
  if (!current || !current.active) return
  if (expectedMessageID && current.messageID && current.messageID !== expectedMessageID) return
  current.active = false
  bumpSessionThroughputVersion()
}

export function isAssistantSettlementDone(settlement: ProjectedSessionStatus | undefined): boolean {
  return Boolean(
    settlement &&
      (settlement.timeCompleted !== undefined ||
        settlement.cardStatus === "completed" ||
        settlement.cardStatus === "error"),
  )
}

export function recordSessionLiveOutput(
  sessionID: string,
  messageID: string,
  partID: string,
  text: string,
  owner: Pick<MessageInfo, "role" | "author" | "settlement"> | undefined,
): void {
  if (!sessionID || !messageID || !partID || !text) return
  if (!isThroughputEligibleAssistant(owner) || isAssistantSettlementDone(owner?.settlement)) return
  let state = sessionLiveThroughput.get(sessionID)
  if (!state || !state.active || (state.messageID && state.messageID !== messageID)) {
    state = {
      active: true,
      messageID,
      firstDeltaAt: null,
      lastDeltaAt: null,
      partWeights: new Map(),
      totalWeight: 0,
    }
    sessionLiveThroughput.set(sessionID, state)
  }
  const nextWeight = weightScriptCounts(countScriptCharacters(text))
  const prevWeight = state.partWeights.get(partID) ?? 0
  if (nextWeight <= prevWeight) return
  const now = performance.now()
  if (state.firstDeltaAt === null) state.firstDeltaAt = now
  state.lastDeltaAt = now
  state.partWeights.set(partID, nextWeight)
  state.totalWeight += nextWeight - prevWeight
  bumpSessionThroughputVersion()
}

export function invalidateSettledThroughput(sessionID: string, messageID: string, partID?: string): void {
  const current = sessionSettledThroughput.get(sessionID)
  if (current?.messageID !== messageID || (partID && current.partID !== partID)) return
  sessionSettledThroughput.delete(sessionID)
  bumpSessionThroughputVersion()
}

export function recordSessionSettledThroughput(
  sessionID: string,
  messageID: string,
  part: Part,
  source: "sse" | "hydrated",
  owner?: Pick<MessageInfo, "role" | "author">,
): void {
  if (!sessionID || !messageID || !part || part.type !== "step-finish") return
  if (owner && (owner.role !== "assistant" || owner.author === "compaction")) return
  const resolved = resolveStepThroughput(part.tokens, part.timing)
  if (!resolved) return
  const partID = String(part.id || "")
  const orderKey = typeof part.orderKey === "string" ? part.orderKey : ""
  if (!partID || !orderKey) return
  const existing = sessionSettledThroughput.get(sessionID)
  if (existing && compareTimelineOrderKeys(orderKey, existing.orderKey, `settled throughput ${sessionID}`) < 0) {
    return
  }
  sessionSettledThroughput.set(sessionID, {
    ...resolved,
    partID,
    messageID,
    orderKey,
    source,
    receivedAt: source === "sse" ? performance.now() : 0,
  })
  bumpSessionThroughputVersion()
}

/** Reactive per-session live + settled throughput snapshot strictly isolated by sessionID. */
export function sessionThroughputState(sessionID: string): SessionThroughputRuntimeState {
  sessionThroughputVersion()
  const key = String(sessionID || "").trim()
  if (!key) return { live: null, latestSettled: null }
  const liveRaw = sessionLiveThroughput.get(key)
  const live: LiveSessionThroughputSnapshot | null = liveRaw?.active
    ? {
        active: true,
        messageID: liveRaw.messageID,
        firstDeltaAt: liveRaw.firstDeltaAt,
        lastDeltaAt: liveRaw.lastDeltaAt,
        estimatedTokens: Math.round(liveRaw.totalWeight),
      }
    : null
  return {
    live,
    latestSettled: sessionSettledThroughput.get(key) ?? null,
  }
}
