import { expect, test } from "bun:test"
import { emptyUsageAggregate } from "../src/utils/format-usage"
import {
  deriveFloatingTelemetrySnapshot,
  disambiguateSubagentCompositionRows,
  latestPromptForSessionCards,
  resolveConversationContextSessionTarget,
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
  expect(snapshot.context.subagents[0]!.displayLabel).not.toBe(snapshot.context.subagents[1]!.displayLabel)
  expect(snapshot.context.subagents[0]!.roleBadge).toBeNull()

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
