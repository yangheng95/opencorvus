import { describe, expect, test } from "bun:test"
import { aggregateTurnUsage } from "../src/utils/turn-usage"
import {
  formatDetailedCostUSD,
  formatUsageSummaryCost,
  turnUsageCostSummary,
  usageCostStatus,
} from "../src/utils/format-usage"
import { formatRsiQualificationSourceLabels, formatRsiQualificationSourceOptions } from "../src/components/settings/rsi-presentation"
import { subagentTaskHeadline, subagentTaskObjective } from "../src/utils/subagent-presentation"
import { composerMountAvailableHeight } from "../src/components/ui/AutoGrowTextareaMetrics"
import { setLocale } from "../src/utils/i18n"

describe("Round 34 Slice DB overlay pure-logic contracts", () => {
  test("DB-02: turn usage preserves billing coverage, excludes unpriced/unknown cost, and keeps priced $0", async () => {
    await setLocale("en-US")

    const unknownTurn = aggregateTurnUsage([
      {
        messageID: "msg_1",
        orderKey: "v1:1000:0:1:message:msg_1",
        observedAt: 1000,
        providerID: "localdb",
        modelID: "db-unknown",
        display: "localdb/db-unknown",
        inputTokens: 9320,
        outputTokens: 236,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 9556,
        costUSD: 0.019348,
        billing: { pricedTokens: 0, unpricedTokens: 0, unknownTokens: 9556 },
      },
    ])
    expect(unknownTurn.costUSD).toBe(0)
    expect(usageCostStatus(turnUsageCostSummary(unknownTurn))).toBe("unknown")
    expect(formatUsageSummaryCost(turnUsageCostSummary(unknownTurn), formatDetailedCostUSD)).toBe("Unknown pricing")

    const unpricedTurn = aggregateTurnUsage([
      {
        messageID: "msg_2",
        orderKey: "v1:2000:0:2:message:msg_2",
        observedAt: 2000,
        providerID: "localdb",
        modelID: "db-free",
        display: "localdb/db-free",
        inputTokens: 9320,
        outputTokens: 236,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 9556,
        costUSD: 0,
        billing: { pricedTokens: 0, unpricedTokens: 9556, unknownTokens: 0 },
      },
    ])
    expect(unpricedTurn.costUSD).toBe(0)
    expect(usageCostStatus(turnUsageCostSummary(unpricedTurn))).toBe("unpriced")
    expect(formatUsageSummaryCost(turnUsageCostSummary(unpricedTurn), formatDetailedCostUSD)).toBe("Unpriced tokens")

    const pricedZeroTurn = aggregateTurnUsage([
      {
        messageID: "msg_3",
        orderKey: "v1:3000:0:3:message:msg_3",
        observedAt: 3000,
        providerID: "localdb",
        modelID: "db-zero",
        display: "localdb/db-zero",
        inputTokens: 100,
        outputTokens: 50,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 150,
        costUSD: 0,
        billing: { pricedTokens: 150, unpricedTokens: 0, unknownTokens: 0 },
      },
    ])
    expect(usageCostStatus(turnUsageCostSummary(pricedZeroTurn))).toBe("amount")
    expect(formatUsageSummaryCost(turnUsageCostSummary(pricedZeroTurn), formatDetailedCostUSD)).toBe("$0")

    const mixedTurn = aggregateTurnUsage([
      {
        messageID: "msg_4",
        orderKey: "v1:4000:0:4:message:msg_4",
        observedAt: 4000,
        providerID: "localdb",
        modelID: "db-pro",
        display: "localdb/db-pro",
        inputTokens: 9320,
        outputTokens: 236,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 9556,
        costUSD: 0.020528,
        billing: { pricedTokens: 9556, unpricedTokens: 0, unknownTokens: 0 },
      },
      {
        messageID: "msg_5",
        orderKey: "v1:5000:0:5:message:msg_5",
        observedAt: 5000,
        providerID: "localdb",
        modelID: "db-unknown",
        display: "localdb/db-unknown",
        inputTokens: 9320,
        outputTokens: 236,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 9556,
        costUSD: 0.019348,
        billing: { pricedTokens: 0, unpricedTokens: 0, unknownTokens: 9556 },
      },
    ])
    expect(mixedTurn.costUSD).toBeCloseTo(0.020528, 6)
    expect(formatUsageSummaryCost(turnUsageCostSummary(mixedTurn), formatDetailedCostUSD)).toBe("$0.020528")
    expect(formatUsageSummaryCost(turnUsageCostSummary(mixedTurn.models[1]!), formatDetailedCostUSD)).toBe("Unknown pricing")

    await setLocale("zh-CN")
    expect(formatUsageSummaryCost(turnUsageCostSummary(unknownTurn), formatDetailedCostUSD)).toBe("计价未知")
    expect(formatUsageSummaryCost(turnUsageCostSummary(unpricedTurn), formatDetailedCostUSD)).toBe("未定价词元")
    await setLocale("en-US")
  })

  test("DB-05: RSI qualification source labels include request excerpts and disambiguate colliding turns", () => {
    const ts = Date.UTC(2026, 11, 31, 3, 11, 32)
    const options = formatRsiQualificationSourceOptions(
      [
        {
          occurrenceID: "occ-1",
          delivery: "msg_019a0000t09jb8M7sowO",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Summarize north station discrepancies",
        },
        {
          occurrenceID: "occ-2",
          delivery: "msg_019a0000t07wohHMzl0n",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Check south station totals",
        },
        {
          occurrenceID: "occ-3",
          delivery: "msg_019a0000t059xliiqG2W",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Check south station totals",
        },
      ],
      { session: "Session", task: "Task", mission: "Mission" },
      "en-US",
    )

    expect(options.get("occ-1")?.label).toBe("Summarize north station discrepancies")
    expect(options.get("occ-1")?.description).toContain("Side chat · Compare handovers")
    expect(options.get("occ-2")?.label).toBe("#HMzl0n · Check south station totals")
    expect(options.get("occ-3")?.label).toBe("#iiqG2W · Check south station totals")
    expect(new Set([...options.values()].map((o) => o.label)).size).toBe(3)

    const labels = formatRsiQualificationSourceLabels(
      [
        {
          occurrenceID: "occ-1",
          delivery: "msg_019a0000t09jb8M7sowO",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Summarize north station discrepancies",
        },
        {
          occurrenceID: "occ-2",
          delivery: "msg_019a0000t07wohHMzl0n",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Check south station totals",
        },
        {
          occurrenceID: "occ-3",
          delivery: "msg_019a0000t059xliiqG2W",
          kind: "session",
          title: "Side chat · Compare handovers",
          agent: "chat",
          time: ts,
          requestExcerpt: "Check south station totals",
        },
      ],
      { session: "Session", task: "Task", mission: "Mission" },
      "en-US",
    )
    expect(new Set(labels.values()).size).toBe(3)
  })

  test("DB-06: explore subagent headline and objective extract the assigned Question section instead of adapter preamble", () => {
    const explorePrompt = [
      "# Repository Investigation",
      "",
      'You are projected agent "base-researcher" executing through the explore adapter. Answer the focused repository question using read-only repository evidence.',
      "",
      "## Task",
      "南站独立核算",
      "",
      "## Reason",
      "核对站点",
      "",
      "## Question",
      "清单有哪两个站点？只读核对。",
      "",
      "## Team Charter & Active Roster",
      "- Member name: 南站记录",
      "",
      "# Dispatch evidence",
      "current_dispatch_id: art_123",
    ].join("\n")

    expect(subagentTaskHeadline({ inputPreview: { text: explorePrompt } })).toBe("清单有哪两个站点？只读核对。")
    expect(subagentTaskObjective({ inputPreview: { text: explorePrompt } })).toBe("清单有哪两个站点？只读核对。")
  })

  test("DB-07: composerMountAvailableHeight subtracts mount padding from the collapsed connection tray", () => {
    const withoutTray = composerMountAvailableHeight({
      mountCapPx: 416,
      mountPadTop: 0,
      mountPadBottom: 0,
      mountBorderTop: 0,
      mountBorderBottom: 0,
      bannerHeight: 0,
      stackMargin: 12,
      nonTextareaChrome: 120,
      oneLineMinHeight: 34,
    })
    const withTray = composerMountAvailableHeight({
      mountCapPx: 416,
      mountPadTop: 0,
      mountPadBottom: 65,
      mountBorderTop: 0,
      mountBorderBottom: 0,
      bannerHeight: 0,
      stackMargin: 12,
      nonTextareaChrome: 120,
      oneLineMinHeight: 34,
    })
    expect(withoutTray).toBe(284)
    expect(withTray).toBe(219)
    expect(withoutTray - withTray).toBe(65)
  })
})
