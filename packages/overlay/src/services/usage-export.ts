import type { UsageStatistics } from "@opencorvus-ai/sdk"
import { usageCostStatus } from "../utils/format-usage"
import { artifactCSV } from "./artifact-export"

const USAGE_MODEL_CSV_COLUMNS = [
  "period", "timeZone", "start", "end", "provider", "model", "calls", "input", "output",
  "reasoning", "cacheRead", "cacheWrite", "total", "costUSD", "priced", "unpriced", "unknown",
] as const

export type UsageModelCSVLabels = Record<(typeof USAGE_MODEL_CSV_COLUMNS)[number], string>
type UsageModelReport = Pick<UsageStatistics, "period" | "timeZone" | "models"> & {
  current: Pick<UsageStatistics["current"], "start" | "end">
}

/** Export the accepted model rows verbatim, together with their report identity. */
export function usageModelCSV(data: UsageModelReport, labels: UsageModelCSVLabels) {
  const scope = {
    period: data.period,
    timeZone: data.timeZone,
    start: new Date(data.current.start).toISOString(),
    end: new Date(data.current.end).toISOString(),
  }
  const rows = data.models.map((model) => {
    const { tokens, billing } = model.summary
    const values = {
      ...scope,
      provider: model.providerID,
      model: model.modelID,
      calls: model.summary.calls,
      input: tokens.input,
      output: tokens.output,
      reasoning: tokens.reasoning,
      cacheRead: tokens.cacheRead,
      cacheWrite: tokens.cacheWrite,
      total: tokens.total,
      costUSD: usageCostStatus(model.summary) === "amount" ? model.summary.costUSD : "",
      priced: billing.pricedTokens,
      unpriced: billing.unpricedTokens,
      unknown: billing.unknownTokens,
    }
    return USAGE_MODEL_CSV_COLUMNS.map((column) => values[column])
  })
  return {
    filename: `usage-models-${data.period}.csv`,
    mime: "text/csv;charset=utf-8",
    text: "\uFEFF" + artifactCSV([USAGE_MODEL_CSV_COLUMNS.map((column) => labels[column]), ...rows]) + "\r\n",
  }
}
