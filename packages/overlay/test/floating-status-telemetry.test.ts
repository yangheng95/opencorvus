import { describe, expect, test } from "bun:test"
import {
  aggregateUsageAcrossSessions,
  combineUsageAggregates,
  emptyUsageAggregate,
} from "../src/utils/format-usage"
import {
  computeContextWindowMetrics,
  computeKvCacheMetrics,
  deriveFloatingTelemetrySnapshot,
  formatCompactModelName,
  resolveModelContextLimit,
} from "../src/utils/floating-status-telemetry"

describe("UsageAggregate bucket and latest context projection", () => {
  test("aggregates disjoint token buckets, cost, and latest context across cards", () => {
    const agg = aggregateUsageAcrossSessions([
      {
        time: 1000,
        contextTokens: 25_000,
        model: { providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol" },
        usage: {
          inputTokens: 1_500,
          outputTokens: 600,
          reasoningTokens: 200,
          cacheReadTokens: 23_500,
          cacheWriteTokens: 0,
          totalTokens: 25_600,
          costUSD: 0.04,
        },
      },
      {
        time: 2000,
        contextTokens: 48_000,
        usage: {
          inputTokens: 800,
          outputTokens: 900,
          reasoningTokens: 350,
          cacheReadTokens: 47_200,
          cacheWriteTokens: 0,
          totalTokens: 48_900,
          costUSD: 0.06,
          models: [{ providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol" }],
        },
      },
    ])

    expect(agg.tokens).toBe(74_500)
    expect(agg.costUSD).toBeCloseTo(0.1, 6)
    expect(agg.inputTokens).toBe(2_300)
    expect(agg.outputTokens).toBe(1_500)
    expect(agg.reasoningTokens).toBe(550)
    expect(agg.cacheReadTokens).toBe(70_700)
    expect(agg.cacheWriteTokens).toBe(0)
    expect(agg.latestContextTokens).toBe(48_000)
    expect(agg.latestContextTime).toBe(2000)
    expect(agg.latestModel).toBe("openai/gpt-6.2-sol")
  })

  test("combines partial subtree aggregates while preserving the newest context timestamp", () => {
    const older = aggregateUsageAcrossSessions([
      {
        time: 100,
        contextTokens: 12_000,
        model: { providerID: "anthropic", modelID: "claude-opus-4-6", display: "anthropic/claude-opus-4-6" },
        usage: { inputTokens: 1_000, outputTokens: 500, cacheReadTokens: 10_000, cacheWriteTokens: 1_000, costUSD: 0.1 },
      },
    ])
    const newer = aggregateUsageAcrossSessions([
      {
        time: 300,
        contextTokens: 92_000,
        model: { providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol" },
        usage: { inputTokens: 2_000, outputTokens: 1_000, cacheReadTokens: 90_000, cacheWriteTokens: 0, costUSD: 0.2 },
      },
    ])

    const combined = combineUsageAggregates([newer, older])
    expect(combined.cacheReadTokens).toBe(100_000)
    expect(combined.cacheWriteTokens).toBe(1_000)
    expect(combined.inputTokens).toBe(3_000)
    expect(combined.outputTokens).toBe(1_500)
    expect(combined.latestContextTokens).toBe(92_000)
    expect(combined.latestModel).toBe("openai/gpt-6.2-sol")
  })
})

describe("Floating status telemetry kernel", () => {
  test("computes exact KV cache hit rate, healthy verdict, and normalized stacked segments", () => {
    const metrics = computeKvCacheMetrics({
      inputTokens: 1_800,
      outputTokens: 600,
      reasoningTokens: 200,
      cacheReadTokens: 98_200,
      cacheWriteTokens: 0,
    })

    expect(metrics.totalPromptTokens).toBe(100_000)
    expect(metrics.hitRatePct).toBe(98.2)
    expect(metrics.tone).toBe("good")
    expect(metrics.verdict).toBe("healthy")
    expect(metrics.segments.find((s) => s.key === "cacheRead")?.sharePct).toBe(97.6)
    expect(metrics.segments.find((s) => s.key === "output")?.barWidthPct).toBeGreaterThanOrEqual(1.9)
    const widthSum = metrics.segments.reduce((sum, segment) => sum + segment.barWidthPct, 0)
    expect(widthSum).toBeLessThanOrEqual(100.2)
  })

  test("classifies degraded, cold, and empty warming KV cache states deterministically", () => {
    const degraded = computeKvCacheMetrics({
      inputTokens: 4_000,
      outputTokens: 200,
      reasoningTokens: 0,
      cacheReadTokens: 5_000,
      cacheWriteTokens: 1_000,
    })
    expect(degraded.hitRatePct).toBe(50)
    expect(degraded.tone).toBe("warn")
    expect(degraded.verdict).toBe("degraded")

    const cold = computeKvCacheMetrics({
      inputTokens: 8_000,
      outputTokens: 300,
      reasoningTokens: 0,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 1_000,
    })
    expect(cold.hitRatePct).toBe(10)
    expect(cold.tone).toBe("bad")
    expect(cold.verdict).toBe("cold")

    const empty = computeKvCacheMetrics({
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
    expect(empty.hitRatePct).toBeNull()
    expect(empty.tone).toBe("neutral")
    expect(empty.verdict).toBe("warming")
  })

  test("computes context window pressure tiers and resolves provider catalog context limits", () => {
    const catalog = {
      all: [
        {
          id: "openai",
          models: {
            "gpt-6.2-sol": { id: "gpt-6.2-sol", limit: { context: 500_000 } },
          },
        },
      ],
    }

    expect(resolveModelContextLimit(catalog, "openai/gpt-6.2-sol")).toBe(500_000)
    expect(resolveModelContextLimit(catalog, "gpt-6.2-sol")).toBe(500_000)
    expect(formatCompactModelName("openai/gpt-6.2-sol")).toBe("gpt-6.2-sol")

    expect(computeContextWindowMetrics({ usedTokens: 105_000, limitTokens: 500_000 })).toEqual({
      usedTokens: 105_000,
      limitTokens: 500_000,
      occupancyPct: 21,
      tone: "accent",
    })
    expect(computeContextWindowMetrics({ usedTokens: 375_000, limitTokens: 500_000 }).tone).toBe("warn")
    expect(computeContextWindowMetrics({ usedTokens: 460_000, limitTokens: 500_000 }).tone).toBe("bad")
  })

  test("switches gracefully between live session scope and global daily scope in auto mode", () => {
    const globalToday = {
      tokens: {
        input: 10_000,
        output: 4_000,
        reasoning: 1_000,
        cacheRead: 190_000,
        cacheWrite: 0,
        total: 204_000,
      },
      costUSD: 0.42,
      calls: 19,
    }

    // On Home (no selected conversation), auto mode surfaces global daily totals.
    const homeSnap = deriveFloatingTelemetrySnapshot({
      preferredScope: "auto",
      hasSelectedConversation: false,
      sessionUsage: emptyUsageAggregate(),
      globalToday,
      composerModel: "openai/gpt-6.2-sol",
      providerCatalog: null,
      activeAgentCount: 0,
      totalAgentCount: 0,
      gitBranch: "main",
      permissionMode: "full_access",
    })
    expect(homeSnap.effectiveScope).toBe("global")
    expect(homeSnap.canInspectSession).toBe(false)
    expect(homeSnap.kv.hitRatePct).toBe(95)
    expect(homeSnap.requests).toBe(19)
    expect(homeSnap.modelCompact).toBe("gpt-6.2-sol")

    // Inside an active conversation with usage, auto mode prioritizes live session telemetry.
    const sessionSnap = deriveFloatingTelemetrySnapshot({
      preferredScope: "auto",
      hasSelectedConversation: true,
      sessionUsage: aggregateUsageAcrossSessions([
        {
          time: 500,
          contextTokens: 100_000,
          model: { providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol" },
          usage: {
            inputTokens: 1_100,
            outputTokens: 500,
            cacheReadTokens: 98_900,
            cacheWriteTokens: 0,
            totalTokens: 100_500,
            costUSD: 0.12,
          },
        },
      ]),
      globalToday,
      composerModel: "openai/gpt-6.2-sol",
      providerCatalog: {
        all: [{ id: "openai", models: { "gpt-6.2-sol": { limit: { context: 400_000 } } } }],
      },
      activeAgentCount: 2,
      totalAgentCount: 4,
      gitBranch: "main",
      permissionMode: "full_access",
    })
    expect(sessionSnap.effectiveScope).toBe("session")
    expect(sessionSnap.kv.hitRatePct).toBe(98.9)
    expect(sessionSnap.context.occupancyPct).toBe(25)
    expect(sessionSnap.activeAgentCount).toBe(2)
  })
})
