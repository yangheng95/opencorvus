import type { TranscriptMessage, TokenBreakdown } from "./evidence-model"
export type { TokenBreakdown } from "./evidence-model"

export type ProviderUsageRow = {
  id: string
  occurred_at: number
  provider_id: string
  model_id: string
  purpose: string
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  total_tokens: number
  cost_usd: number
  billing_status: string
  session_id: string | null
  agent_id: string | null
}

export function summarizeProviderUsageRows(rows: ProviderUsageRow[]): TokenBreakdown & { modelCalls: number } {
  const result: TokenBreakdown & { modelCalls: number } = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    costUSD: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
    assistantMessages: 0,
    modelCalls: rows.length,
  }
  for (const row of rows) {
    result.input += finiteNonnegative(row.input_tokens)
    result.output += finiteNonnegative(row.output_tokens)
    result.reasoning += finiteNonnegative(row.reasoning_tokens)
    result.cacheRead += finiteNonnegative(row.cache_read_tokens)
    result.cacheWrite += finiteNonnegative(row.cache_write_tokens)
    result.total += finiteNonnegative(row.total_tokens)
    result.costUSD += finiteNonnegative(row.cost_usd)
    if (row.billing_status === "priced") result.pricedCalls++
    if (row.billing_status === "unpriced") result.unpricedCalls++
  }
  return result
}

export function providerUsageMatchesModel(rows: ProviderUsageRow[], model: string) {
  const separator = model.indexOf("/")
  if (separator <= 0 || separator === model.length - 1) {
    return { passed: false, provider_id: "", model_id: "" }
  }
  const providerID = model.slice(0, separator)
  const modelID = model.slice(separator + 1)
  return {
    passed: rows.every(
      (row) => row.provider_id === providerID && row.model_id === modelID && row.purpose !== "provider-connectivity",
    ),
    provider_id: providerID,
    model_id: modelID,
  }
}

export function summarizeProviderUsageByAgent(rows: ProviderUsageRow[]) {
  const byAgent = new Map<string, ProviderUsageRow[]>()
  for (const row of rows) {
    const key = `${row.session_id ?? "unattributed"}\u0000${row.agent_id ?? "unattributed"}`
    const bucket = byAgent.get(key)
    if (bucket) bucket.push(row)
    else byAgent.set(key, [row])
  }
  return [...byAgent.entries()]
    .map(([key, bucket]) => {
      const [sessionID, agentID] = key.split("\u0000")
      return {
        session_id: sessionID === "unattributed" ? null : sessionID!,
        agent_id: agentID === "unattributed" ? null : agentID!,
        ...summarizeProviderUsageRows(bucket),
      }
    })
    .sort(
      (left, right) =>
        right.total - left.total ||
        String(left.agent_id).localeCompare(String(right.agent_id)) ||
        String(left.session_id).localeCompare(String(right.session_id)),
    )
}

export function finiteNonnegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
}

export function summarizeTranscriptUsage(transcript: TranscriptMessage[]): TokenBreakdown {
  const result: TokenBreakdown = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    costUSD: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
    assistantMessages: 0,
  }
  for (const message of transcript) {
    const info = message.info
    if (info?.role !== "assistant" || !info.tokens) continue
    result.assistantMessages++
    result.input += finiteNonnegative(info.tokens.input)
    result.output += finiteNonnegative(info.tokens.output)
    result.reasoning += finiteNonnegative(info.tokens.reasoning)
    result.cacheRead += finiteNonnegative(info.tokens.cache?.read)
    result.cacheWrite += finiteNonnegative(info.tokens.cache?.write)
    result.total += finiteNonnegative(info.tokens.total)
    result.costUSD += finiteNonnegative(info.cost)
    if (info.billing?.status === "priced") result.pricedCalls++
    if (info.billing?.status === "unpriced") result.unpricedCalls++
  }
  return result
}
