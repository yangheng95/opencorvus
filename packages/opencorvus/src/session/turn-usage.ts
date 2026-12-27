import type { Message } from "./message"

export type TurnUsageTokens = {
  total: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

export type SettledTurnUsageSummary = {
  stepCount: number
  tokens: TurnUsageTokens
  costUSD: number
  billingCoveragePct: number | null
}

type AssistantLike = {
  id: string
  role: string
  parentID?: string
  acceptedInputMessageIDs?: readonly string[]
  tokens?: {
    total?: number
    input?: number
    output?: number
    reasoning?: number
    cache?: { read?: number; write?: number }
  }
  cost?: number
  billing?: { status?: string }
  time?: { created?: number; completed?: number }
}

type MessageLike = {
  info: AssistantLike
  parts?: ReadonlyArray<{ type: string; id?: string; tokens?: AssistantLike["tokens"]; cost?: number; billing?: { status?: string } }>
}

export function assistantBelongsToInput(info: AssistantLike, inputMessageID: string): boolean {
  if (info.role !== "assistant") return false
  if (info.parentID === inputMessageID) return true
  return Array.isArray(info.acceptedInputMessageIDs) && info.acceptedInputMessageIDs.includes(inputMessageID)
}

/**
 * Aggregate settled token usage, cost, billing coverage, and step count across
 * every assistant reply belonging to one accepted user input occurrence.
 * Shared by CLI replay summaries and ACP session/prompt responses so multi-step
 * tool turns never drop earlier steps' usage.
 */
export function summarizeSettledTurnUsage(
  messages: readonly MessageLike[],
  inputMessageID: string,
  fallbackFinal?: AssistantLike,
): SettledTurnUsageSummary {
  const seenAssistantIDs = new Set<string>()
  const assistants: MessageLike[] = []
  for (const entry of messages) {
    if (!assistantBelongsToInput(entry.info, inputMessageID)) continue
    if (seenAssistantIDs.has(entry.info.id)) continue
    seenAssistantIDs.add(entry.info.id)
    assistants.push(entry)
  }
  if (assistants.length === 0 && fallbackFinal && fallbackFinal.role === "assistant") {
    assistants.push({ info: fallbackFinal })
  }

  const tokens: TurnUsageTokens = {
    total: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
  }
  let costUSD = 0
  let measured = 0
  let priced = 0
  let stepCount = 0

  const add = (
    t: AssistantLike["tokens"] | undefined,
    cost: number | undefined,
    billing: { status?: string } | undefined,
  ) => {
    if (!t) return
    const input = t.input ?? 0
    const output = t.output ?? 0
    const reasoning = t.reasoning ?? 0
    const cacheRead = t.cache?.read ?? 0
    const cacheWrite = t.cache?.write ?? 0
    const total = t.total ?? input + output + reasoning + cacheRead + cacheWrite
    tokens.total += total
    tokens.input += input
    tokens.output += output
    tokens.reasoning += reasoning
    tokens.cacheRead += cacheRead
    tokens.cacheWrite += cacheWrite
    costUSD += cost ?? 0
    measured += total
    if (billing?.status === "priced") priced += total
  }

  for (const entry of assistants) {
    const stepParts = (entry.parts ?? []).filter(
      (part): part is { type: "step-finish"; id?: string; tokens?: AssistantLike["tokens"]; cost?: number; billing?: { status?: string } } =>
        part.type === "step-finish",
    )
    if (stepParts.length > 0) {
      for (const step of stepParts) {
        stepCount += 1
        add(step.tokens, step.cost, step.billing)
      }
    } else if (entry.info.tokens) {
      stepCount += 1
      add(entry.info.tokens, entry.info.cost, entry.info.billing)
    }
  }

  return {
    stepCount,
    tokens,
    costUSD,
    billingCoveragePct: measured > 0 ? (priced * 100) / measured : null,
  }
}

export type TurnUsageMessage = Message.WithParts
