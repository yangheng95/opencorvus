import type { Part } from "@opencorvus-ai/sdk"
import type { MessageFacts } from "./event-identity"
import {
  type MessageUsageProjection,
  type ProjectedSessionStatus,
  type MessageModelProjection,
  type SessionInfo,
  type MessageInfo,
  type ProjectedToolPartFacts,
  type ProjectedStepPartFacts,
  type ProjectedMessageFacts,
} from "./contracts"
import { finitePositiveNumber, requireMessageOrigin, requireCanonicalMessageAgentID } from "./identity"
import { requireTimelineOrderKeyDomain, compareTimelineOrderKeys } from "../../utils/timeline-order"
import {
  assistantMessageFailure,
  countPendingUserInputs,
  isBoundaryMessagePart,
  assistantStructuredResponseText,
} from "../../utils/message-part"
import { type TurnUsageContribution, aggregateTurnUsage } from "../../utils/turn-usage"
import { setCardTreeStore, cardTreeStore, type CardNode } from "../../store/card-tree"
import { extractAssistantHabitGuardReview, extractUserHabitGuardReview } from "../../utils/habit-guard"
import { promptTokenCount } from "../../utils/format-usage"
import { markCardStatsDirty } from "../../store/card-tree-stats"
import { resolveStepThroughput } from "@opencorvus-ai/util/token-throughput"
import { messages, pendingPartFirstMessages, requireSessionProjection, sessions } from "./indexes"
import { type AcceptedSessionInput } from "../../store/messages"

function usageProjectionFromInfo(info: MessageFacts): MessageUsageProjection | undefined {
  if (info?.role !== "assistant") return undefined
  const tokens = info?.tokens
  const cost = info?.cost
  if (!tokens && typeof cost !== "number") return undefined
  const inputTokens = finitePositiveNumber(tokens?.input)
  const outputTokens = finitePositiveNumber(tokens?.output)
  const reasoningTokens = finitePositiveNumber(tokens?.reasoning)
  const cacheReadTokens = finitePositiveNumber(tokens?.cache?.read)
  const cacheWriteTokens = finitePositiveNumber(tokens?.cache?.write)
  const totalTokens =
    finitePositiveNumber(tokens?.total) ||
    inputTokens + outputTokens + reasoningTokens + cacheReadTokens + cacheWriteTokens
  const rawCostUSD = Number.isFinite(Number(cost)) ? Number(cost) : 0
  const billingStatus = info?.billing?.status
  const billing =
    billingStatus === "priced"
      ? { pricedTokens: totalTokens, unpricedTokens: 0, unknownTokens: 0 }
      : billingStatus === "unpriced"
        ? { pricedTokens: 0, unpricedTokens: totalTokens, unknownTokens: 0 }
        : { pricedTokens: 0, unpricedTokens: 0, unknownTokens: totalTokens }
  const costUSD = billingStatus === "priced" ? rawCostUSD : 0
  const contextTokens = inputTokens + cacheReadTokens + cacheWriteTokens
  if (inputTokens <= 0 && outputTokens <= 0 && totalTokens <= 0 && rawCostUSD <= 0 && contextTokens <= 0) {
    return undefined
  }
  const model = modelProjectionFromInfo(info)
  if (!model) {
    throw new Error(`assistant message ${String(info?.id || "")} usage requires providerID/modelID`)
  }
  return {
    ...model,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    costUSD,
    billing,
    orderKey: requireTimelineOrderKeyDomain(info.orderKey, "assistant usage", "message"),
  }
}

function messageInfoIsAssistant(info: MessageFacts): info is Extract<MessageFacts, { role: "assistant" }> {
  return String(info?.role || "") === "assistant"
}

export function assistantMessageSettlement(info: MessageFacts): ProjectedSessionStatus | undefined {
  if (!messageInfoIsAssistant(info)) return
  const completedAt = Number(info?.time?.completed)
  const failure = assistantMessageFailure(info)
  if (failure?.cancelled) {
    return {
      cardStatus: "completed",
      terminalReason: "aborted",
      errorReason: failure.reason,
      errorDetails: failure.details,
      ...(completedAt > 0 ? { timeCompleted: completedAt } : {}),
    }
  }
  if (failure) {
    return {
      cardStatus: "error",
      terminalReason: "error",
      errorReason: failure.reason,
      errorDetails: failure.details,
      ...(completedAt > 0 ? { timeCompleted: completedAt } : {}),
    }
  }
  // A tool step can finish while the same input is still running. The
  // occurrence lifecycle owns terminal transitions for park and handoff.
  if (completedAt > 0 && info.finish !== "tool-calls") {
    return {
      cardStatus: "completed",
      terminalReason: "completed",
      timeCompleted: completedAt,
    }
  }
}

function modelProjectionFromInfo(info: MessageFacts): MessageModelProjection | undefined {
  if (!messageInfoIsAssistant(info)) return undefined
  const providerID = typeof info?.providerID === "string" ? info.providerID.trim() : ""
  const modelID = typeof info?.modelID === "string" ? info.modelID.trim() : ""
  if (!providerID || !modelID) return undefined
  return {
    providerID,
    modelID,
    display: `${providerID}/${modelID}`,
  }
}

export function retainMessageMetadata(session: SessionInfo, messageID: string, info: MessageFacts): void {
  const usage = usageProjectionFromInfo(info)
  if (usage) session.messageUsage.set(messageID, usage)
  else session.messageUsage.delete(messageID)
  const model = modelProjectionFromInfo(info)
  if (model) session.messageModels.set(messageID, model)
  else session.messageModels.delete(messageID)
}

export function habitGuardCardFields(owners: readonly Pick<MessageInfo, "id" | "role" | "habitGuard">[]) {
  let habitGuard: CardNode["habitGuard"]
  let habitGuardReviews: CardNode["habitGuardReviews"]
  for (const owner of owners) {
    if (!owner.habitGuard) continue
    if (owner.role === "user") habitGuard = owner.habitGuard
    if (owner.role === "assistant") {
      habitGuardReviews ??= []
      habitGuardReviews.push({ messageID: owner.id, review: owner.habitGuard })
    }
  }
  return { habitGuard, habitGuardReviews }
}

function sameReview(left: CardNode["habitGuard"], right: CardNode["habitGuard"]): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.verdict === right.verdict && left.category === right.category &&
    left.violatedHabit === right.violatedHabit && left.summary === right.summary &&
    left.evidence === right.evidence && left.actionableFix === right.actionableFix &&
    left.attempt === right.attempt && left.maxAttempts === right.maxAttempts &&
    left.modelID === right.modelID && left.providerID === right.providerID && left.reviewedAt === right.reviewedAt &&
    left.habitSources.length === right.habitSources.length &&
    left.habitSources.every((source, index) => source === right.habitSources[index])
}

export function sameHabitGuardCardFields(existing: CardNode, fields: Pick<CardNode, "habitGuard" | "habitGuardReviews">) {
  if (!sameReview(existing.habitGuard, fields.habitGuard)) return false
  const current = existing.habitGuardReviews ?? []
  const next = fields.habitGuardReviews ?? []
  return current.length === next.length && current.every((item, index) =>
    item.messageID === next[index].messageID && sameReview(item.review, next[index].review),
  )
}

// Each timeline segment already buckets its owners by Session and card, including
// metadata-only messages. Read just those IDs, even during a full replay.
export function refreshCardMetadata(cardID: string, session: SessionInfo, owners: readonly MessageInfo[]): void {
  const guard = habitGuardCardFields(owners)
  if (!sameHabitGuardCardFields(cardTreeStore.cards[cardID], guard)) setCardTreeStore("cards", cardID, guard)
  const contributions: TurnUsageContribution[] = []
  let sharedModel: MessageModelProjection | undefined
  let mixed = false
  for (const owner of owners) {
    const model = session.messageModels.get(owner.id)
    if (model) {
      if (sharedModel && (sharedModel.providerID !== model.providerID || sharedModel.modelID !== model.modelID))
        mixed = true
      sharedModel = model
    }
    const usage = session.messageUsage.get(owner.id)
    if (usage) contributions.push({ ...usage, messageID: owner.id, observedAt: owner.time })
  }
  const usage = contributions.length ? aggregateTurnUsage(contributions) : undefined
  setCardTreeStore("cards", cardID, "model", mixed ? undefined : sharedModel)
  setCardTreeStore("cards", cardID, "usage", usage)
  setCardTreeStore(
    "cards",
    cardID,
    "contextTokens",
    usage?.latestPrompt ? promptTokenCount(usage.latestPrompt) : undefined,
  )
  setCardTreeStore("cards", cardID, "contextTokensEstimated", usage?.latestPrompt ? false : undefined)
  setCardTreeStore("cards", cardID, "pendingInputCount", countPendingUserInputs(owners))
  setCardTreeStore(
    "cards",
    cardID,
    "steered",
    owners.some((owner) => owner.role === "user" && owner.deliveryLane === "next_step"),
  )
  markCardStatsDirty(cardID)
}

export function retainActualPartFact(
  owner: Pick<MessageInfo, "id" | "sessionID" | "stepParts" | "toolParts">,
  part: Part,
): void {
  if (part.type !== "step-start" && part.type !== "step-finish" && part.type !== "tool") return
  if (part.messageID !== owner.id || part.sessionID !== owner.sessionID || typeof part.id !== "string" || !part.id) {
    throw new Error(`message part facts ownership mismatch for ${owner.id}`)
  }
  const orderKey = requireTimelineOrderKeyDomain(part.orderKey, `message part facts ${part.id}`, "part")
  if (part.type === "tool") {
    if (typeof part.tool !== "string" || !part.tool) throw new Error(`message Tool facts ${part.id} missing tool`)
    const prior = owner.toolParts?.find((fact) => fact.id === part.id)
    if (owner.stepParts?.some((fact) => fact.id === part.id))
      throw new Error(`message part facts ${part.id} type drift`)
    if (prior && (prior.orderKey !== orderKey || prior.tool !== part.tool))
      throw new Error(`message part facts ${part.id} identity drift`)
    const time = part.state && "time" in part.state ? part.state.time : undefined
    const fact: ProjectedToolPartFacts = {
      id: part.id,
      orderKey,
      tool: part.tool,
      status: typeof part.state?.status === "string" ? part.state.status : undefined,
      start: typeof time?.start === "number" ? time.start : undefined,
      end: time && "end" in time && typeof time.end === "number" ? time.end : undefined,
    }
    owner.toolParts = [...(owner.toolParts ?? []).filter((item) => item.id !== fact.id), fact]
  } else {
    if (owner.toolParts?.some((fact) => fact.id === part.id))
      throw new Error(`message part facts ${part.id} type drift`)
    const prior = owner.stepParts?.find((fact) => fact.id === part.id)
    if (prior && (prior.orderKey !== orderKey || prior.type !== part.type))
      throw new Error(`message part facts ${part.id} identity drift`)
    const resolvedThroughput = part.type === "step-finish" ? resolveStepThroughput(part.tokens, part.timing) : null
    const fact: ProjectedStepPartFacts = {
      id: part.id,
      orderKey,
      type: part.type,
      reason: "reason" in part && typeof part.reason === "string" ? part.reason : undefined,
      ...(resolvedThroughput ? { throughput: resolvedThroughput } : {}),
    }
    owner.stepParts = [...(owner.stepParts ?? []).filter((item) => item.id !== fact.id), fact]
  }
}

export function replaceActualPartFacts(
  owner: Pick<MessageInfo, "id" | "sessionID" | "stepParts" | "toolParts">,
  parts: Part[],
): void {
  owner.stepParts = []
  owner.toolParts = []
  for (const part of parts) retainActualPartFact(owner, part)
}

export function validateIncomingFullMessage(info: MessageFacts, parts: Part[], admittedSourceSessionID?: string): void {
  const id = String(info?.id || ""),
    sessionID = String(info?.sessionID || "")
  if (!id || !sessionID || !Array.isArray(parts))
    throw new Error("Full Message replay missing actual identity or Parts bundle")
  const origin = requireMessageOrigin(info, id)
  requireCanonicalMessageAgentID(info.agentID, origin, id)
  if (
    !String(info.sessionAgentID || "").trim() ||
    typeof info.role !== "string" ||
    !info.role ||
    typeof info.resolvedRole !== "string" ||
    !info.resolvedRole
  ) {
    throw new Error(`Full Message replay ${id} missing canonical actor or role`)
  }
  if (typeof info.time?.created !== "number" || !Number.isFinite(info.time.created) || info.time.created <= 0)
    throw new Error(`Full Message replay ${id} missing actual created time`)
  requireTimelineOrderKeyDomain(info.orderKey, `Full Message replay ${id}`, "message")
  const ids = new Set<string>()
  for (const part of parts) {
    if (!part || typeof part.id !== "string" || !part.id || part.messageID !== id || part.sessionID !== sessionID)
      throw new Error(`Full Message replay ${id} Part ownership mismatch`)
    if (ids.has(part.id)) throw new Error(`Full Message replay ${id} duplicate Part ${part.id}`)
    ids.add(part.id)
    requireTimelineOrderKeyDomain(part.orderKey, `Full Message replay Part ${part.id}`, "part")
  }
  replaceActualPartFacts({ id, sessionID }, parts)
  const existing = messages.get(id) ?? pendingPartFirstMessages.get(id)
  if (!existing) return
  if (existing.sessionID !== sessionID && existing.sessionID !== admittedSourceSessionID)
    throw new Error(`Full Message replay ${id} current Session owner mismatch`)
  // A real Move retires its source owner and carries the target's new timeline
  // position. Replaying an already-target-owned bundle still requires that key.
  if (existing.sessionID !== admittedSourceSessionID && existing.orderKey !== info.orderKey) {
    throw new Error(`Full Message replay ${id} current orderKey mismatch`)
  }
  const session = requireSessionProjection(existing.sessionID, "Full Message replay")
  if (messages.has(id) && !session.messageIDs.has(id))
    throw new Error(`Full Message replay ${id} current membership mismatch`)
  const cardID = session.messageCardIDs.get(id)
  if (!cardID && !existing.metadataOnly) throw new Error(`Full Message replay ${id} current display owner missing`)
  if (cardID) {
    const card = cardTreeStore.cards[cardID]
    if (!card || card.sessionID !== existing.sessionID)
      throw new Error(`Full Message replay ${id} current Card owner mismatch`)
    for (const part of card.parts ?? []) {
      if (part.messageID !== id || isBoundaryMessagePart(part)) continue
      const target = session.partIndex.get(String(part.id || ""))
      if (!target || target.cardID !== cardID || card.parts?.[target.index]?.id !== part.id)
        throw new Error(`Full Message replay ${id} current Part owner mismatch`)
    }
  }
}

export function actualMessageQualificationFacts(
  info: MessageFacts,
): Pick<
  MessageInfo,
  "acceptedInputMessageIDs" | "completed" | "finish" | "hasError" | "structuredResponse" | "habitGuard"
> & {
  pendingDelivery: boolean
  deliveryLane?: "next_turn" | "next_step"
  sessionInboxRequestID?: string
  summary: boolean
} {
  const accepted = info.role === "assistant" ? info.acceptedInputMessageIDs : undefined
  const completed = info.time?.completed
  const deliveryLane =
    info.role === "user" && (info.deliveryLane === "next_step" || info.deliveryLane === "next_turn")
      ? info.deliveryLane
      : undefined
  const rawInboxRequestID =
    info.role === "user" && info.extra && typeof info.extra === "object"
      ? (info.extra as Record<string, unknown>).sessionInboxRequestID
      : undefined
  const sessionInboxRequestID =
    typeof rawInboxRequestID === "string" && rawInboxRequestID.trim() ? rawInboxRequestID.trim() : undefined
  return {
    pendingDelivery: info.role === "user" && info.pendingDelivery === true,
    summary: info.summary === true,
    deliveryLane,
    sessionInboxRequestID,
    acceptedInputMessageIDs:
      Array.isArray(accepted) && accepted.every((id) => typeof id === "string" && id.length > 0)
        ? [...accepted]
        : undefined,
    completed: typeof completed === "number" && Number.isFinite(completed) && completed > 0 ? completed : undefined,
    finish: info.role === "assistant" && typeof info.finish === "string" ? info.finish : undefined,
    hasError: info.role === "assistant" && info.error !== undefined && info.error !== null,
    structuredResponse: assistantStructuredResponseText(info),
    habitGuard: info.role === "user" ? extractUserHabitGuardReview(info) : extractAssistantHabitGuardReview(info),
  }
}

/** A dropped HTTP response can race the actual turn result or its reconnect
 * snapshot. Only facts for this accepted input settle that uncertainty. */
/** Read the canonical root tail without copying the transcript or projecting tool data. */
export function composerReplySource(sessionID: string) {
  const session = sessions.get(sessionID)
  if (!session) return
  let last: MessageInfo | undefined
  for (const id of session.messageIDs) {
    const row = messages.get(id)
    if (row?.sessionID !== sessionID || !row.serverTimeConfirmed) continue
    if (!last || compareTimelineOrderKeys(row.orderKey, last.orderKey, "composer reply") > 0) last = row
  }
  if (
    last?.role !== "assistant" ||
    last.finish !== "stop" ||
    !last.completed ||
    last.hasError ||
    last.summary ||
    last.contextKind === "compaction"
  )
    return
  const input = messages.get(last.parentMessageID)
  if (input?.sessionID !== sessionID || input.role !== "user" || input.author !== "user" || input.pendingDelivery)
    return
  return { inputMessageID: input.id, assistantMessageID: last.id }
}

export function hasConfirmedSessionInboxRequest(sessionID: string, requestID: string): boolean {
  const normalizedRequestID = requestID.trim()
  if (!normalizedRequestID) return false
  const session = sessions.get(sessionID)
  if (!session) return false
  for (const id of session.messageIDs) {
    const entry = messages.get(id)
    if (!entry || entry.sessionID !== sessionID) continue
    if (entry.id === normalizedRequestID || entry.sessionInboxRequestID === normalizedRequestID) return true
  }
  return false
}

export function hasSettledSessionReply({ sessionID, messageID }: AcceptedSessionInput): boolean {
  const session = sessions.get(sessionID)
  if (!session) return false
  if (session.occurrenceIdentities.get(messageID)?.lifecycle?.terminalReason) return true
  for (const id of session.messageIDs) {
    const reply = messages.get(id)
    if (
      !reply ||
      reply.sessionID !== sessionID ||
      reply.role !== "assistant" ||
      !reply.serverTimeConfirmed ||
      !reply.completed ||
      reply.contextKind === "compaction" ||
      reply.summary
    )
      continue
    if (
      reply.acceptedInputMessageIDs
        ? !reply.acceptedInputMessageIDs.includes(messageID)
        : reply.parentMessageID !== messageID
    )
      continue
    if (reply.hasError || reply.finish === "stop") return true
  }
  return false
}

/** Transient copies from the sole message owner. The collector subscribes to
 * conversationFactsVersion before deriving. This getter never publishes. */
export function projectedConversationMessageFacts(sessionIDs: readonly string[]): ProjectedMessageFacts[] {
  const result: ProjectedMessageFacts[] = []
  for (const sessionID of new Set(sessionIDs)) {
    const session = sessions.get(sessionID)
    if (!session) continue
    for (const id of session.messageIDs) {
      const message = messages.get(id)
      if (!message || message.sessionID !== sessionID) continue
      result.push({
        id: message.id,
        sessionID: message.sessionID,
        sessionAgentID: message.sessionAgentID,
        agentID: message.agentID,
        role: message.role,
        orderKey: message.orderKey,
        time: message.time,
        acceptedInputMessageIDs: message.acceptedInputMessageIDs ? [...message.acceptedInputMessageIDs] : undefined,
        completed: message.completed,
        finish: message.finish,
        hasError: message.hasError,
        stepParts: message.stepParts?.map((part) => ({ ...part })),
        toolParts: message.toolParts?.map((part) => ({ ...part })),
      })
    }
  }
  return result
}

export function projectedConversationPartSnapshot(
  sessionID: string,
  partID: string,
): Record<string, unknown> | undefined {
  const target = sessions.get(sessionID)?.partIndex.get(partID)
  if (!target) return undefined
  const part = cardTreeStore.cards[target.cardID]?.parts?.[target.index]
  if (!part || typeof part !== "object" || Array.isArray(part)) return undefined
  return { ...part }
}
