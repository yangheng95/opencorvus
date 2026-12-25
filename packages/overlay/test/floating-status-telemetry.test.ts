import { expect, test } from "bun:test"
import { emptyUsageAggregate } from "../src/utils/format-usage"
import {
  deriveFloatingTelemetrySnapshot,
  resolveModelContextLimit, computeContextWindowMetrics,
  disambiguateSubagentCompositionRows,
  latestPromptForSessionCards,
  resolveConversationContextSessionTarget,
  resolveHudConversationSource,
} from "../src/utils/floating-status-telemetry"

test("resolveConversationContextSessionTarget targets the orchestrator Session for Expert Squad Tasks", () => {
  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "task", id: "tsk_1", directory: "C:/repo/beta" },
      board: {
        task: { id: "tsk_1", sessionID: "ses_root_empty", directory: "C:/repo/beta" },
        sessionInvocationTopology: {
          nodes: [
            { sessionID: "ses_orch_real", kind: "orchestrator" },
            { sessionID: "ses_worker_1", kind: "build" },
          ],
        },
      },
      activeDirectory: "C:/repo/beta",
    }),
  ).toEqual({
    sessionID: "ses_orch_real",
    directory: "C:/repo/beta",
  })

  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "task", id: "tsk_2" },
      board: {
        task: { id: "tsk_2", sessionID: "ses_root_initial", directory: "C:/repo/beta" },
        sessionInvocationTopology: { nodes: [] },
      },
      activeDirectory: "C:/repo/beta",
    }),
  ).toEqual({
    sessionID: "ses_root_initial",
    directory: "C:/repo/beta",
  })

  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "session", id: "ses_chat_1", directory: "C:/repo/alpha" },
      board: null,
      activeDirectory: "C:/repo/alpha",
    }),
  ).toEqual({
    sessionID: "ses_chat_1",
    directory: "C:/repo/alpha",
  })
})

test("latestPromptForSessionCards isolates parent session prompt from newer child subagent cards", () => {
  const cards = {
    card_parent_1: {
      sessionID: "ses_parent",
      usage: {
        latestPrompt: {
          orderKey: "m:000100:msg_p1",
          model: "openai/gpt-6.2",
          inputTokens: 20_000,
          cacheReadTokens: 100_000,
          cacheWriteTokens: 0,
        },
      },
    },
    card_subagent_newer: {
      sessionID: "ses_child_subagent",
      usage: {
        latestPrompt: {
          orderKey: "m:000200:msg_c1",
          model: "openai/gpt-6.2",
          inputTokens: 1_500,
          cacheReadTokens: 6_500,
          cacheWriteTokens: 0,
        },
      },
    },
  }

  const parentPrompt = latestPromptForSessionCards(cards, "ses_parent")
  expect(parentPrompt?.inputTokens).toBe(20_000)
  expect(parentPrompt?.cacheReadTokens).toBe(100_000)

  // Even when aggregate sessionUsage.latestPrompt points to the newer 8K child subagent,
  // deriveFloatingTelemetrySnapshot preserves the 120K parent window reading.
  const snapshot = deriveFloatingTelemetrySnapshot({
    preferredScope: "session",
    hasSelectedConversation: true,
    hasTargetSession: true,
    targetSessionPrompt: parentPrompt,
    sessionUsage: {
      ...emptyUsageAggregate(),
      tokens: 140_000,
      inputTokens: 21_500,
      cacheReadTokens: 106_500,
      latestModel: "openai/gpt-6.2",
      latestPrompt: cards.card_subagent_newer.usage.latestPrompt,
    },
    composerModel: "openai/gpt-6.2",
    providerCatalog: {
      all: [{ id: "openai", models: { "gpt-6.2": { id: "gpt-6.2", limit: { context: 200_000 } } } }],
    },
    activeAgentCount: 1,
    totalAgentCount: 2,
  })

  expect(snapshot.context.usedTokens).toBe(120_000)
  expect(snapshot.context.occupancyPct).toBe(60)
})

test("deriveFloatingTelemetrySnapshot projects authoritative active context composition and disambiguates subagents", () => {
  const snapshot = deriveFloatingTelemetrySnapshot({
    preferredScope: "session",
    hasSelectedConversation: true,
    hasTargetSession: true,
    sessionUsage: {
      ...emptyUsageAggregate(),
      tokens: 95_000,
      inputTokens: 15_000,
      cacheReadTokens: 65_000,
      outputTokens: 15_000,
      latestModel: "openai/gpt-6.2",
    },
    sessionComposition: {
      totalTokens: 50_000,
      rawEstimatedTokens: 48_200,
      calibrated: true,
      hasActivePrefix: true,
      contextLimitTokens: 200_000,
      usableLimitTokens: 184_000,
      categories: [
        { key: "system", tokens: 8_000, chars: 26_000, sharePct: 16, itemCount: 3 },
        { key: "user", tokens: 3_000, chars: 8_500, sharePct: 6, itemCount: 2 },
        { key: "assistant", tokens: 6_000, chars: 19_000, sharePct: 12, itemCount: 4 },
        { key: "skill", tokens: 7_000, chars: 22_000, sharePct: 14, itemCount: 2 },
        { key: "tool", tokens: 22_000, chars: 76_000, sharePct: 44, itemCount: 9 },
        { key: "subagent", tokens: 4_000, chars: 13_000, sharePct: 8, itemCount: 2 },
      ],
      systemDetail: { coreTokens: 6_200, memoryTokens: 1_100, runtimeTokens: 700 },
      userDetail: { activeMessages: 2, textTokens: 1_400, mediaTokens: 1_600, mediaParts: 1 },
      assistantDetail: { activeSteps: 4, textTokens: 4_200, reasoningTokens: 1_800 },
      skillDetail: {
        mountedSkills: 8,
        loadedSkillsCount: 2,
        catalogTokens: 1_100,
        schemaTokens: 400,
        loadedTokens: 5_500,
        skills: [
          { name: "work-artifacts", calls: 2, filesLoaded: 1, tokens: 3_800, chars: 12_000, sharePct: 54.3 },
          { name: "design-taste-frontend", calls: 1, filesLoaded: 0, tokens: 1_700, chars: 5_400, sharePct: 24.3 },
        ],
      },
      toolDetail: {
        exposedTools: 14,
        activeToolCalls: 9,
        failedToolCalls: 0,
        schemaTokens: 4_000,
        callTokens: 18_000,
        tools: [
          { tool: "read", calls: 5, errors: 0, tokens: 12_000, chars: 42_000, sharePct: 54.5 },
          { tool: "bash", calls: 4, errors: 0, tokens: 6_000, chars: 19_000, sharePct: 27.3 },
        ],
      },
      subagentDetail: {
        totalSubagents: 2,
        runningSubagents: 1,
        schemaTokens: 600,
        handoffTokens: 3_400,
        ownContextPeakTokens: 41_000,
        ownTotalTokens: 73_000,
        subagents: [
          {
            sessionID: "ses_build_alpha",
            agentID: "build",
            kind: "build",
            title: "build",
            status: "completed",
            model: "openai/gpt-6.2",
            steps: 6,
            parentContextTokens: 1_900,
            parentContextChars: 6_200,
            ownContextTokens: 41_000,
            totalPromptTokens: 38_000,
            outputTokens: 3_000,
            totalTokens: 41_000,
            cacheReadTokens: 31_000,
            cacheHitRatePct: 81.6,
          },
          {
            sessionID: "ses_build_beta",
            agentID: "build",
            kind: "build",
            title: "build",
            status: "running",
            model: "openai/gpt-6.2",
            steps: 3,
            parentContextTokens: 1_500,
            parentContextChars: 4_900,
            ownContextTokens: 32_000,
            totalPromptTokens: 30_200,
            outputTokens: 1_800,
            totalTokens: 32_000,
            cacheReadTokens: 25_000,
            cacheHitRatePct: 82.8,
          },
        ],
      },
    },
    composerModel: "openai/gpt-6.2",
    providerCatalog: null,
    activeAgentCount: 1,
    totalAgentCount: 3,
  })

  expect(snapshot.context.hasComposition).toBe(true)
  expect(snapshot.context.usedTokens).toBe(50_000)
  expect(snapshot.context.limitTokens).toBe(200_000)
  expect(snapshot.context.limitSource).toBe("model")
  expect(snapshot.context.usableLimitTokens).toBe(184_000)
  expect(snapshot.context.freeTokens).toBe(150_000)
  expect(snapshot.context.freeWindowPct).toBe(75)
  expect(snapshot.context.usableRemainingTokens).toBe(134_000)
  expect(snapshot.context.occupancyPct).toBe(25)

  // Proportional to the 200K context limit: 6 active categories (25% combined) + 1 trailing `free` segment (75%) = 100%.
  expect(snapshot.context.barSegments.map((seg) => seg.key)).toEqual([
    "system",
    "user",
    "assistant",
    "skill",
    "tool",
    "subagent",
    "free",
  ])
  const freeSegment = snapshot.context.barSegments.at(-1)!
  expect(freeSegment.key).toBe("free")
  expect(freeSegment.tokens).toBe(150_000)
  expect(freeSegment.widthPct).toBe(75)

  const usedWidthSum = snapshot.context.barSegments
    .filter((seg) => seg.key !== "free")
    .reduce((sum, seg) => sum + seg.widthPct, 0)
  expect(Math.round(usedWidthSum)).toBe(25)

  const barWidthSum = snapshot.context.barSegments.reduce((sum, seg) => sum + seg.widthPct, 0)
  expect(Math.round(barWidthSum)).toBe(100)

  // Category `windowPct` scales against the 200K total context window (e.g., 22K tool / 200K = 11%).
  const toolCategory = snapshot.context.categories.find((cat) => cat.key === "tool")
  expect(toolCategory?.sharePct).toBe(44)
  expect(toolCategory?.windowPct).toBe(11)

  // Same-role `build` sessions receive distinct suffixes; distinct-title delegated subagents show title + roleBadge.
  expect(snapshot.context.subagents.map(row => row.displayLabel)).toEqual(["build · lpha", "build · beta"])

  const delegated = disambiguateSubagentCompositionRows([
    {
      ...snapshot.context.subagents[0]!,
      sessionID: "ses_del_1",
      agentID: "coding (read-only)",
      title: "Audit HUD accessibility",
    },
  ])
  expect(delegated[0]!.displayLabel).toBe("Audit HUD accessibility")
  expect(delegated[0]!.roleBadge).toBe("coding (read-only)")
})

test("deriveFloatingTelemetrySnapshot projects live streaming ~tok/s, instant SSE settlement, multi-step weighted averages, and omits throughput in global Today scope", () => {
  // 1. Brand-new Turn 1 streaming before any settled tokens flips auto scope to `session` once warmed up.
  const turn1Live = deriveFloatingTelemetrySnapshot({
    preferredScope: "auto",
    hasSelectedConversation: true,
    sessionUsage: emptyUsageAggregate(),
    globalToday: {
      tokens: { input: 20_000, output: 4_000, reasoning: 0, cacheRead: 100_000, cacheWrite: 0, total: 124_000 },
      costUSD: 0.42,
      calls: 9,
    },
    liveThroughput: {
      active: true,
      messageID: "msg_turn1",
      firstDeltaAt: 1_000,
      lastDeltaAt: 2_000,
      estimatedTokens: 68,
    },
    liveNowMs: 2_000,
    composerModel: "openai/gpt-6.1-sol",
    activeAgentCount: 1,
    totalAgentCount: 1,
  })
  expect(turn1Live.effectiveScope).toBe("session")
  expect(turn1Live.throughput).toEqual({
    rateValue: 68,
    isLive: true,
    latest: null,
    averageTokensPerSec: null,
    measuredSteps: 0,
    totalOutputTokens: 0,
    totalGenerationMs: 0,
    averageFirstTokenMs: null,
    liveEstimatedTokens: 68,
    liveElapsedMs: 1_000,
  })

  // 2. Newer SSE step-finish supersedes stale `/context` summary immediately without waiting for HTTP reload.
  const sseSettled = deriveFloatingTelemetrySnapshot({
    preferredScope: "session",
    hasSelectedConversation: true,
    sessionUsage: { ...emptyUsageAggregate(), tokens: 5_000, inputTokens: 2_000, cacheReadTokens: 2_500, outputTokens: 500 },
    sessionThroughput: {
      measuredSteps: 1,
      totalOutputTokens: 120,
      totalGenerationMs: 2_000,
      averageTokensPerSec: 60,
      averageFirstTokenMs: 900,
      latest: {
        messageID: "msg_turn1",
        providerID: "openai",
        modelID: "gpt-6.1-sol",
        outputTokens: 120,
        durationMs: 2_900,
        generationMs: 2_000,
        firstTokenMs: 900,
        tokensPerSec: 60,
        basis: "decode",
      },
    },
    sessionThroughputFetchedAt: 5_000,
    settledThroughput: {
      partID: "prt_turn2_fin",
      messageID: "msg_turn2",
      source: "sse",
      receivedAt: 8_500,
      outputTokens: 380,
      durationMs: 5_000,
      generationMs: 4_000,
      firstTokenMs: 1_000,
      tokensPerSec: 95,
      basis: "decode",
    },
    composerModel: "openai/gpt-6.1-sol",
    activeAgentCount: 0,
    totalAgentCount: 1,
  })
  expect(sseSettled.throughput?.isLive).toBe(false)
  expect(sseSettled.throughput?.rateValue).toBe(95)
  expect(sseSettled.throughput?.latest?.outputTokens).toBe(380)
  expect(sseSettled.throughput?.latest?.firstTokenMs).toBe(1_000)

  // 3. Settled multi-step `/context` summary exposes weighted session average (`>= 2` steps) and hides it in `global` scope.
  const multiStepInput = {
    hasSelectedConversation: true,
    sessionUsage: { ...emptyUsageAggregate(), tokens: 12_000, inputTokens: 2_000, cacheReadTokens: 9_000, outputTokens: 1_000 },
    sessionThroughput: {
      measuredSteps: 3,
      totalOutputTokens: 1_200,
      totalGenerationMs: 15_000,
      averageTokensPerSec: 80,
      averageFirstTokenMs: 1_100,
      latest: {
        messageID: "msg_turn3",
        providerID: "openai",
        modelID: "gpt-6.1-sol",
        outputTokens: 600,
        durationMs: 6_000,
        generationMs: 6_000,
        firstTokenMs: 4_500,
        tokensPerSec: 100,
        basis: "step" as const,
      },
    },
    sessionThroughputFetchedAt: 10_000,
    settledThroughput: {
      partID: "prt_turn3_fin",
      messageID: "msg_turn3",
      source: "sse" as const,
      receivedAt: 9_500,
      outputTokens: 600,
      durationMs: 6_000,
      generationMs: 6_000,
      firstTokenMs: 4_500,
      tokensPerSec: 100,
      basis: "step" as const,
    },
    composerModel: "openai/gpt-6.1-sol",
    activeAgentCount: 0,
    totalAgentCount: 1,
  }
  const multiStepSession = deriveFloatingTelemetrySnapshot({ ...multiStepInput, preferredScope: "session" })
  expect(multiStepSession.throughput?.rateValue).toBe(100)
  expect(multiStepSession.throughput?.averageTokensPerSec).toBe(80)
  expect(multiStepSession.throughput?.measuredSteps).toBe(3)
  expect(multiStepSession.throughput?.latest?.basis).toBe("step")

  const multiStepGlobal = deriveFloatingTelemetrySnapshot({
    ...multiStepInput, preferredScope: "global", composerModel: "other/composer",
    globalToday: {
      tokens: { input: 20_000, output: 4_000, reasoning: 0, cacheRead: 100_000, cacheWrite: 0, total: 124_000 },
      costUSD: 0.42, calls: 9,
    },
  })
  expect(multiStepGlobal.effectiveScope).toBe("global")
  expect(multiStepGlobal).toMatchObject({ modelFull: "", totalTokens: 124_000, requests: 9, costUSD: 0.42, effectiveScope: "global", throughput: null })
})

test("resolveHudConversationSource scopes floating overview HUD to global telemetry while composer keeps active conversation", () => {
  const active = { kind: "session" as const, id: "ses_bg_1", directory: "C:/repo/alpha" }
  expect(resolveHudConversationSource("composer", active)).toEqual(active)
  expect(resolveHudConversationSource("floating", active)).toBeNull()

  const floatingSnapshot = deriveFloatingTelemetrySnapshot({
    preferredScope: "auto",
    hasSelectedConversation: Boolean(resolveHudConversationSource("floating", active)),
    sessionUsage: {
      ...emptyUsageAggregate(),
      tokens: 154_300,
      inputTokens: 16_000,
      cacheReadTokens: 135_000,
      outputTokens: 3_300,
      latestModel: "openai/gpt-6.1-sol",
    },
    globalToday: {
      tokens: { input: 27_535, output: 3_079, reasoning: 190, cacheRead: 136_227, cacheWrite: 0, total: 167_031 },
      costUSD: 0,
      calls: 16,
    },
    composerModel: "openai/gpt-6.1-sol",
    activeAgentCount: 0,
    totalAgentCount: 1,
  })
  expect(floatingSnapshot).toMatchObject({
    effectiveScope: "global",
    canInspectSession: false,
    totalTokens: 167_031,
    requests: 16,
    throughput: null,
  })
})

test("deriveFloatingTelemetrySnapshot falls back to usableLimitTokens as runtime_budget when custom model has no declared context limit", () => {
  const baseComposition = {
    totalTokens: 25_600,
    rawEstimatedTokens: 25_600,
    calibrated: true,
    hasActivePrefix: true,
    contextLimitTokens: null,
    usableLimitTokens: 256_000,
    categories: [
      { key: "system" as const, tokens: 10_240, chars: 36_000, sharePct: 40, itemCount: 2 },
      { key: "user" as const, tokens: 5_120, chars: 18_000, sharePct: 20, itemCount: 1 },
      { key: "assistant" as const, tokens: 10_240, chars: 36_000, sharePct: 40, itemCount: 1 },
    ],
    systemDetail: { coreTokens: 10_240, memoryTokens: 0, runtimeTokens: 0 },
    userDetail: { activeMessages: 1, textTokens: 5_120, mediaTokens: 0, mediaParts: 0 },
    assistantDetail: { activeSteps: 1, textTokens: 10_240, reasoningTokens: 0 },
    skillDetail: { mountedSkills: 0, loadedSkillsCount: 0, catalogTokens: 0, schemaTokens: 0, loadedTokens: 0, skills: [] },
    toolDetail: { exposedTools: 0, activeToolCalls: 0, failedToolCalls: 0, schemaTokens: 0, callTokens: 0, tools: [] },
    subagentDetail: {
      totalSubagents: 0,
      runningSubagents: 0,
      schemaTokens: 0,
      handoffTokens: 0,
      ownContextPeakTokens: 0,
      ownTotalTokens: 0,
      subagents: [],
    },
  }

  const defaultBudgetSnapshot = deriveFloatingTelemetrySnapshot({
    preferredScope: "session",
    hasSelectedConversation: true,
    hasTargetSession: true,
    sessionUsage: {
      ...emptyUsageAggregate(),
      tokens: 25_800,
      inputTokens: 5_600,
      cacheReadTokens: 20_000,
      outputTokens: 200,
      latestModel: "custom-gw/my-model",
    },
    sessionComposition: baseComposition,
    composerModel: "custom-gw/my-model",
    providerCatalog: {
      all: [{ id: "custom-gw", models: { "my-model": { id: "my-model", limit: { context: 0 } } } }],
    },
    activeAgentCount: 0,
    totalAgentCount: 1,
  })

  expect(defaultBudgetSnapshot.context.limitTokens).toBe(256_000)
  expect(defaultBudgetSnapshot.context.limitSource).toBe("runtime_budget")
  expect(defaultBudgetSnapshot.context.usableLimitTokens).toBe(256_000)
  expect(defaultBudgetSnapshot.context.occupancyPct).toBe(10)
  expect(defaultBudgetSnapshot.context.freeTokens).toBe(230_400)
  expect(defaultBudgetSnapshot.context.freeWindowPct).toBe(90)
  expect(defaultBudgetSnapshot.context.usableRemainingTokens).toBe(230_400)
  expect(defaultBudgetSnapshot.context.barSegments.at(-1)).toMatchObject({
    key: "free",
    tokens: 230_400,
    widthPct: 90,
  })

  // Session diagnostics own the usable prompt capacity, including output
  // reserves and input caps. Catalog values describe the raw window.
  for (const [limit, raw, usable] of [
    [{ input: 80_000 }, 80_000, 80_000],
    [{ context: 64_000, output: 64_000 }, 64_000, 48_000],
    [{ context: 1_050_000, input: 922_000, output: 128_000 }, 1_050_000, 922_000],
  ] as const) {
    const catalog = { all: [{ id: "custom", models: { item: { limit } } }] }
    const metrics = computeContextWindowMetrics({
      composition: { ...baseComposition, usableLimitTokens: usable },
      limitTokens: resolveModelContextLimit(catalog, "custom/item"),
    })
    expect(metrics).toMatchObject({ limitTokens: raw, usableLimitTokens: usable, usableRemainingTokens: usable - 25_600 })
  }

  const configuredBudgetSnapshot = deriveFloatingTelemetrySnapshot({
    preferredScope: "session",
    hasSelectedConversation: true,
    hasTargetSession: true,
    sessionUsage: {
      ...emptyUsageAggregate(),
      tokens: 25_800,
      inputTokens: 5_600,
      cacheReadTokens: 20_000,
      outputTokens: 200,
      latestModel: "custom-gw/my-model",
    },
    sessionComposition: {
      ...baseComposition,
      usableLimitTokens: 128_000,
    },
    composerModel: "custom-gw/my-model",
    providerCatalog: {
      all: [{ id: "custom-gw", models: { "my-model": { id: "my-model", limit: { context: 0 } } } }],
    },
    activeAgentCount: 0,
    totalAgentCount: 1,
  })

  expect(configuredBudgetSnapshot.context.limitTokens).toBe(128_000)
  expect(configuredBudgetSnapshot.context.limitSource).toBe("runtime_budget")
  expect(configuredBudgetSnapshot.context.occupancyPct).toBe(20)
  expect(configuredBudgetSnapshot.context.freeTokens).toBe(102_400)
})

test("formatCategoryMeta formats tool definition and call counts with locale-aware singular/plural rules", async () => {
  const { setLocale } = await import("../src/utils/i18n")
  const { formatCategoryMeta, formatTokenCountCompact, formatTokenCountExact } = await import(
    "../src/components/FloatingStatusHud.format"
  )
  const toolCat = { key: "tool" as const, tokens: 1200, sharePct: 10, windowPct: 1, itemCount: 1 }
  const makeComp = (exposedTools: number, activeToolCalls: number) => ({
    totalTokens: 1200,
    modelLimitTokens: 100000,
    usableLimitTokens: 90000,
    categories: [],
    systemDetail: { coreTokens: 0, memoryTokens: 0, runtimeTokens: 0 },
    userDetail: { activeMessages: 0, mediaParts: 0, textTokens: 0, mediaTokens: 0 },
    assistantDetail: { activeSteps: 0, textTokens: 0, reasoningTokens: 0 },
    skillDetail: { mountedSkills: 0, loadedSkillsCount: 0, catalogTokens: 0, schemaTokens: 0, skills: [] },
    toolDetail: { exposedTools, activeToolCalls, schemaTokens: 0, tools: [] },
    subagentDetail: { totalSubagents: 0, runningSubagents: 0, schemaTokens: 0, subagents: [] },
  })

  try {
    await setLocale("en-US")
    expect(formatCategoryMeta(toolCat, makeComp(22, 5), "en-US")).toBe("22 defs · 5 calls")
    expect(formatCategoryMeta(toolCat, makeComp(22, 1), "en-US")).toBe("22 defs · 1 call")
    expect(formatCategoryMeta(toolCat, makeComp(1, 1), "en-US")).toBe("1 def · 1 call")
    expect(formatCategoryMeta(toolCat, makeComp(1, 0), "en-US")).toBe("1 def")
    expect(formatCategoryMeta(toolCat, makeComp(0, 2), "en-US")).toBe("2 calls")
    expect(formatCategoryMeta(toolCat, makeComp(0, 0), "en-US")).toBe("")
    expect(formatTokenCountExact(1, "en-US")).toBe("1 token")
    expect(formatTokenCountExact(39, "en-US")).toBe("39 tokens")
    expect(formatTokenCountCompact(1)).toBe("1 token")
    expect(formatTokenCountCompact(1200)).toBe("1.2K tokens")

    await setLocale("zh-CN")
    expect(formatCategoryMeta(toolCat, makeComp(1, 1), "zh-CN")).toBe("1 定义 · 1 调用")
    expect(formatCategoryMeta(toolCat, makeComp(0, 3), "zh-CN")).toBe("3 调用")
    expect(formatTokenCountExact(1, "zh-CN")).toBe("1 词元")
    expect(formatTokenCountCompact(12000)).toBe("1.2万 词元")
  } finally {
    await setLocale("en-US")
  }
})
