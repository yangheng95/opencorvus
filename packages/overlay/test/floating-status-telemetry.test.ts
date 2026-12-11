import { describe, expect, test } from "bun:test"
import {
  compactGoalObjectivePreview,
  summarizeContinuousGoalHud,
} from "../src/utils/continuous-goal-presentation"
import {
  aggregateUsageAcrossSessions,
  combineUsageAggregates,
  emptyUsageAggregate,
} from "../src/utils/format-usage"
import {
  computeContextWindowMetrics,
  computeKvCacheMetrics,
  deriveFloatingTelemetrySnapshot,
  formatCacheHitPercent,
  formatCompactModelName,
  formatCompactTokens,
  resolveModelContextLimit,
} from "../src/utils/floating-status-telemetry"

describe("UsageAggregate bucket, turn/step, and latest context projection", () => {
  test("aggregates disjoint token buckets, turn/step counts, cost, and latest context across cards", () => {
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
          models: [{ providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol", messageCount: 3 }],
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
          models: [{ providerID: "openai", modelID: "gpt-6.2-sol", display: "openai/gpt-6.2-sol", messageCount: 4 }],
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
    expect(agg.turnCount).toBe(2)
    expect(agg.stepCount).toBe(7)
  })

  test("combines partial subtree aggregates while preserving turns, steps, and newest context", () => {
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
    expect(combined.turnCount).toBe(2)
    expect(combined.stepCount).toBe(2)
    expect(combined.latestContextTokens).toBe(92_000)
    expect(combined.latestModel).toBe("openai/gpt-6.2-sol")
  })
})

describe("dsh-aligned honest cache hit and token formatters", () => {
  test("never rounds a partial hit up to 100% and hides zero billed input", () => {
    expect(formatCacheHitPercent(0, 0, 0)).toBeNull()
    expect(formatCacheHitPercent(100_000, 100_000, 0)).toBe("100")
    expect(formatCacheHitPercent(85_200, 100_000, 0)).toBe("85")
    expect(formatCacheHitPercent(85_200, 100_000, 1)).toBe("85.2")
    expect(formatCacheHitPercent(99_600, 100_000, 0)).toBe("99.6")
    expect(formatCacheHitPercent(99_960, 100_000, 1)).toBe("99.96")
    expect(formatCacheHitPercent(999_960, 1_000_000, 0)).toBe("99.996")
  })

  test("formats compact K/M token readings cleanly", () => {
    expect(formatCompactTokens(517)).toBe("517")
    expect(formatCompactTokens(12_240)).toBe("12.2K")
    expect(formatCompactTokens(577_342)).toBe("577K")
    expect(formatCompactTokens(72_138_400)).toBe("72.1M")
  })

  test("computes context ring occupancy, pressure tiers, and proportional bar segments", () => {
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

    const normal = computeContextWindowMetrics({
      usedTokens: 105_000,
      limitTokens: 500_000,
      cacheReadTokens: 84_000,
      uncachedInputTokens: 21_000,
      cacheWriteTokens: 0,
    })
    expect(normal.occupancyPct).toBe(21)
    expect(normal.tone).toBe("normal")
    expect(normal.segments.map((s) => s.key)).toEqual(["cacheRead", "uncachedInput"])
    expect(normal.segments[0]!.widthPct + normal.segments[1]!.widthPct).toBeCloseTo(21, 1)

    expect(computeContextWindowMetrics({ usedTokens: 380_000, limitTokens: 500_000 }).tone).toBe("warn")
    expect(computeContextWindowMetrics({ usedTokens: 460_000, limitTokens: 500_000 }).tone).toBe("bad")
  })

  test("derives session and global telemetry snapshots cleanly", () => {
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
    expect(homeSnap.kv.hitRateCompact).toBe("95")
    expect(homeSnap.requests).toBe(19)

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
    expect(sessionSnap.kv.hitRateCompact).toBe("99")
    expect(sessionSnap.kv.hitRateDetailed).toBe("98.9")
    expect(sessionSnap.context.occupancyPct).toBe(25)
    expect(sessionSnap.turnCount).toBe(1)
    expect(sessionSnap.stepCount).toBe(1)

    const kvZero = computeKvCacheMetrics({
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
    expect(kvZero.hitRateCompact).toBeNull()
    expect(kvZero.hitRateDetailed).toBeNull()
  })
})

describe("continuous goal HUD summary presentation", () => {
  test("maps status tone, visual-width objective preview, and active budget progress", () => {
    const activeTurn = summarizeContinuousGoalHud({
      status: "active",
      objective: "  Build   an isometric dungeon crawler with full test coverage  ",
      tokensUsed: 12_500,
      tokenBudget: 100_000,
      turnsAccepted: 3,
      turnBudget: 10,
    })
    expect(activeTurn.tone).toBe("accent")
    expect(activeTurn.statusKey).toBe("continuous_goal.status.active")
    expect(activeTurn.budgetProgress).toEqual({ kind: "turns", used: 3, limit: 10 })
    expect(activeTurn.objectivePreview).toBe("Build an isometric dung…")

    const budgetLimitedTokens = summarizeContinuousGoalHud({
      status: "budget_limited",
      objective: "完成论文排版与全部矢量图表并核验构建产物",
      tokensUsed: 50_000,
      tokenBudget: 50_000,
      turnsAccepted: 2,
    })
    expect(budgetLimitedTokens.tone).toBe("warn")
    expect(budgetLimitedTokens.budgetProgress).toEqual({ kind: "tokens", used: 50_000, limit: 50_000 })
    expect(budgetLimitedTokens.objectivePreview).toBe("完成论文排版与全部矢量…")

    const completed = summarizeContinuousGoalHud({
      status: "complete",
      objective: "Ship release",
      tokensUsed: 42_000,
      tokenBudget: 100_000,
      turnsAccepted: 4,
      turnBudget: 10,
    })
    expect(completed.tone).toBe("good")
    expect(completed.budgetProgress).toBeNull()
    expect(completed.objectivePreview).toBe("Ship release")

    expect(compactGoalObjectivePreview("  Keep   concise ")).toBe("Keep concise")
  })
})
