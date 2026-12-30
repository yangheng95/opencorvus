import { expect, test } from "bun:test"
import { aggregateTurnUsage, type TurnUsageContribution } from "../src/utils/turn-usage"
import { aggregateUsageAcrossSessions, combineUsageAggregates } from "../src/utils/format-usage"
import { deriveFloatingTelemetrySnapshot } from "../src/utils/floating-status-telemetry"

function step(order: number, input: number, read: number, write = 0): TurnUsageContribution {
  const totalTokens = input + read + write + 15
  return {
    messageID: `msg_${order}`, orderKey: `v1:100:0:${order}:message:msg_${order}`, observedAt: 100,
    providerID: "lab", modelID: "large", display: "lab/large",
    inputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: 7, outputTokens: 8,
    totalTokens, costUSD: 0,
    billing: { pricedTokens: totalTokens, unpricedTokens: 0, unknownTokens: 0 },
  }
}

const latest = step(3, 232, 103296)
const history = step(1, 5400, 100, 250)
const options = {
  hasSelectedConversation: true, composerModel: "lab/other", activeAgentCount: 0, totalAgentCount: 1,
  providerCatalog: { all: [{ id: "lab", models: { large: { limit: { context: 500000 } } } }] },
}

test("late history and earlier steps change totals while the last prompt keeps its exact input buckets", () => {
  const recent = aggregateUsageAcrossSessions([{ time: 101, contextTokens: 103528, usage: aggregateTurnUsage([latest, step(2, 500, 700)]) }])
  const older = aggregateUsageAcrossSessions([{ time: 100, contextTokens: 5750, usage: aggregateTurnUsage([history]) }])
  const sessionUsage = combineUsageAggregates([recent, older])
  const snapshot = deriveFloatingTelemetrySnapshot({ ...options, sessionUsage, preferredScope: "session" })
  expect(snapshot.totalTokens).toBe(110523)
  expect(snapshot.kv.totalAllTokens).toBe(110523)
  expect(snapshot.kv.billedInputTokens).toBe(110478)
  expect(snapshot.kv.reasoningTokens).toBe(21)
  expect(snapshot.context.usedTokens).toBe(103528)
  expect(snapshot.context.occupancyPct).toBe(21)
  expect(sessionUsage.latestPrompt).toMatchObject({
    inputTokens: 232,
    cacheReadTokens: 103296,
    cacheWriteTokens: 0,
  })
})

test("the daily range keeps its own totals and the current prompt's exact read, write and uncached counts", () => {
  const sessionUsage = aggregateUsageAcrossSessions([{ time: 101, contextTokens: 12, usage: aggregateTurnUsage([history, step(2, 4, 6, 2)]) }])
  const snapshot = deriveFloatingTelemetrySnapshot({
    ...options, sessionUsage, preferredScope: "global",
    globalToday: { tokens: { input: 230, cacheRead: 700, cacheWrite: 0, output: 12, reasoning: 4, total: 946 }, calls: 3, costUSD: 0 },
  })
  expect(snapshot.totalTokens).toBe(946)
  expect(snapshot.kv.totalAllTokens).toBe(946)
  expect(snapshot.context.limitTokens).toBe(500000)
  expect(snapshot.context.usedTokens).toBe(12)
  expect(sessionUsage.latestPrompt).toMatchObject({
    inputTokens: 4,
    cacheReadTokens: 6,
    cacheWriteTokens: 2,
  })
  const loading = deriveFloatingTelemetrySnapshot({ ...options, sessionUsage, preferredScope: "global" })
  expect(loading.effectiveScope).toBe("global")
  expect(loading.totalTokens).toBe(0)
  expect(loading.context.usedTokens).toBe(12)
})

test("known provider totals and component-only totals retain reasoning usage", () => {
  const recorded = aggregateUsageAcrossSessions([{ usage: { totalTokens: 182, inputTokens: 100, outputTokens: 6, reasoningTokens: 4 } }])
  const componentOnly = aggregateUsageAcrossSessions([{ usage: { inputTokens: 30, outputTokens: 4, reasoningTokens: 2 } }])
  const sessionUsage = combineUsageAggregates([recorded, componentOnly])
  const snapshot = deriveFloatingTelemetrySnapshot({ ...options, sessionUsage, preferredScope: "session" })
  expect(snapshot.totalTokens).toBe(218)
  expect(snapshot.kv.totalAllTokens).toBe(218)
  expect(snapshot.kv.reasoningTokens).toBe(6)
})
