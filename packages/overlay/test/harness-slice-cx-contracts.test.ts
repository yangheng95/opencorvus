import { describe, expect, test } from "bun:test"
import {
  formatRequirementContextForChat,
  requirementDisplayCode,
} from "../src/services/right-dock-chat-bridge"
import type { SessionContextComposition } from "../src/services/session-context"
import { computeContextWindowMetrics } from "../src/utils/floating-status-telemetry"
import { selectFallbackWorktreeOccurrenceID } from "../src/components/project-runtime/worktree-removal"

function baseComposition(overrides: Partial<SessionContextComposition> = {}): SessionContextComposition {
  return {
    totalTokens: 27_500,
    rawEstimatedTokens: 600,
    calibrated: true,
    hasActivePrefix: true,
    contextLimitTokens: 128_000,
    usableLimitTokens: 96_000,
    categories: [
      { key: "system", tokens: 400, chars: 1600, sharePct: 1.5, itemCount: 1 },
      { key: "user", tokens: 200, chars: 800, sharePct: 0.7, itemCount: 1 },
      { key: "unattributed_prefix", tokens: 26_900, chars: 0, sharePct: 97.8, itemCount: 0 },
    ],
    systemDetail: { coreTokens: 400, userPreferenceTokens: 0, memoryTokens: 0, runtimeTokens: 0 },
    userDetail: { activeMessages: 1, textTokens: 200, mediaTokens: 0, mediaParts: 0 },
    assistantDetail: { activeSteps: 0, textTokens: 0, reasoningTokens: 0 },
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
    ...overrides,
  }
}

describe("Round 22 Slice CX pure logic contracts", () => {
  test("CX-02: requirementDisplayCode and formatRequirementContextForChat stay stable under acceptance filtering", () => {
    expect(requirementDisplayCode("REQ-2", 1)).toBe("REQ 02")
    expect(requirementDisplayCode("req_12", 1)).toBe("REQ 12")
    expect(requirementDisplayCode("opaque-id", 3)).toBe("REQ 03")

    const unfilteredQuote = formatRequirementContextForChat({
      index: 2,
      id: "REQ-2",
      description: "Preserve citation IDs",
      accepted: false,
    })
    const filteredQuote = formatRequirementContextForChat({
      index: 1,
      id: "REQ-2",
      description: "Preserve citation IDs",
      accepted: false,
    })
    expect(unfilteredQuote).toContain("[REQ 02]")
    expect(filteredQuote).toBe(unfilteredQuote)
  })

  test("CX-03: computeContextWindowMetrics preserves totalTokens = sum(used categories) + freeTokens with unattributed_prefix", () => {
    const metrics = computeContextWindowMetrics({
      composition: baseComposition(),
      limitTokens: 128_000,
    })
    expect(metrics.usedTokens).toBe(27_500)
    expect(metrics.occupancyPct).toBe(21)
    expect(metrics.freeTokens).toBe(100_500)
    expect(metrics.usableRemainingTokens).toBe(68_500)
    expect(metrics.freeWindowPct).toBeCloseTo((100_500 / 128_000) * 100, 4)

    const unattributedRow = metrics.categories.find((row) => row.key === "unattributed_prefix")
    expect(unattributedRow?.tokens).toBe(26_900)
    expect(unattributedRow?.windowPct).toBeCloseTo((26_900 / 128_000) * 100, 4)

    const usedSegmentSum = metrics.barSegments
      .filter((seg) => seg.key !== "free")
      .reduce((sum, seg) => sum + seg.tokens, 0)
    const freeSegment = metrics.barSegments.find((seg) => seg.key === "free")
    expect(usedSegmentSum).toBe(27_500)
    expect(freeSegment?.tokens).toBe(100_500)
    expect(usedSegmentSum + (freeSegment?.tokens ?? 0)).toBe(128_000)

    // Residual between totalTokens and known categories is folded into unattributed_prefix
    const residualMetrics = computeContextWindowMetrics({
      composition: baseComposition({
        totalTokens: 10_000,
        contextLimitTokens: 100_000,
        categories: [{ key: "system", tokens: 1_000, chars: 4000, sharePct: 10, itemCount: 1 }],
      }),
      limitTokens: 100_000,
    })
    expect(residualMetrics.usedTokens).toBe(10_000)
    expect(residualMetrics.freeTokens).toBe(90_000)
    expect(residualMetrics.categories.find((row) => row.key === "unattributed_prefix")?.tokens).toBe(9_000)
  })

  test("CX-05: selectFallbackWorktreeOccurrenceID picks nearest surviving removable neighbor", () => {
    const rows = [
      { occurrenceID: "wt-1", removable: true },
      { occurrenceID: "wt-2", removable: true },
      { occurrenceID: "wt-3", removable: false },
      { occurrenceID: "wt-4", removable: true },
    ]
    expect(selectFallbackWorktreeOccurrenceID(rows, new Set(["wt-1"]))).toBe("wt-2")
    expect(selectFallbackWorktreeOccurrenceID(rows, new Set(["wt-2"]))).toBe("wt-4")
    expect(selectFallbackWorktreeOccurrenceID(rows, new Set(["wt-4"]))).toBe("wt-2")
    expect(selectFallbackWorktreeOccurrenceID([{ occurrenceID: "wt-only", removable: true }], new Set(["wt-only"]))).toBeUndefined()
  })
})
