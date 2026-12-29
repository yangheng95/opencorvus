import { describe, expect, test } from "bun:test"
import { deriveFloatingTelemetrySnapshot } from "../src/utils/floating-status-telemetry"
import { projectDirectoryHints, projectNameWithDirectoryHint } from "../src/utils/project-directory"
import { collectProviderModelLimitErrors } from "../src/services/provider-form"
import { resolveComposerToolbarLayout } from "../src/components/composer-resizer"

describe("Round 35 Overlay Pure-Logic Contracts (EA-02, EA-04, EA-07, EA-08)", () => {
  test("EA-02: deriveFloatingTelemetrySnapshot distinguishes authoritative session usage from loaded-card fallback", () => {
    const baseInput = {
      preferredScope: "session" as const,
      hasSelectedConversation: true,
      sessionUsage: {
        tokens: 16_506,
        inputTokens: 14_791,
        outputTokens: 1_715,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUSD: 0.043302,
        estimated: false,
        latestModel: "atlas/atlas-fast",
      },
      composerModel: "atlas/atlas-fast",
      activeAgentCount: 0,
      totalAgentCount: 0,
    }

    const authoritative = deriveFloatingTelemetrySnapshot({
      ...baseInput,
      authoritativeSessionUsage: {
        tokens: {
          input: 100_000,
          output: 20_529,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 120_529,
        },
        costUSD: 0.311618,
        calls: 48,
      },
    })
    expect(authoritative.authoritativeSession).toBe(true)
    expect(authoritative.totalTokens).toBe(120_529)
    expect(authoritative.requests).toBe(48)

    const fallback = deriveFloatingTelemetrySnapshot({
      ...baseInput,
      authoritativeSessionUsage: null,
    })
    expect(fallback.authoritativeSession).toBe(false)
    expect(fallback.totalTokens).toBe(16_506)
    expect(fallback.requests).toBeNull()
  })

  test("EA-04: colliding project display names resolve distinct parent directory hints for One List badges", () => {
    const hints = projectDirectoryHints([
      { directory: "C:\\tmp\\Pacific\\Atlas", name: "Atlas" },
      { directory: "C:\\tmp\\Atlantic\\Atlas", name: "Atlas" },
      { directory: "C:\\tmp\\Solo\\Observatory", name: "Observatory" },
    ])
    expect(projectNameWithDirectoryHint("Atlas", hints.get("C:\\tmp\\Pacific\\Atlas"))).toBe("Atlas · Pacific")
    expect(projectNameWithDirectoryHint("Atlas", hints.get("C:\\tmp\\Atlantic\\Atlas"))).toBe("Atlas · Atlantic")
    expect(projectNameWithDirectoryHint("Observatory", hints.get("C:\\tmp\\Solo\\Observatory"))).toBe("Observatory")
  })

  test("EA-07: collectProviderModelLimitErrors reports all invalid model limit fields concurrently across rows", () => {
    const limits = new Map([
      ["atlas-reasoner", { input: "bad", context: "128000", output: "8192" }],
      ["atlas-fast", { input: "", context: "-2", output: "8192" }],
    ])
    const errors = collectProviderModelLimitErrors(["atlas-reasoner", "atlas-fast"], limits)
    expect(errors.map((e) => `${e.modelID}:${e.field}:${e.reason}`)).toEqual([
      "atlas-reasoner:input:invalid",
      "atlas-fast:context:invalid",
    ])

    // Clearing the first field keeps the second field's error intact.
    limits.set("atlas-reasoner", { input: "", context: "128000", output: "8192" })
    const remaining = collectProviderModelLimitErrors(["atlas-reasoner", "atlas-fast"], limits)
    expect(remaining.map((e) => `${e.modelID}:${e.field}:${e.reason}`)).toEqual(["atlas-fast:context:invalid"])
  })

  test("EA-08: resolveComposerToolbarLayout respects breakpoints and open popover inline retention", () => {
    expect(resolveComposerToolbarLayout(500, { conversationActive: true, keepInline: false })).toBe("full")
    expect(resolveComposerToolbarLayout(380, { conversationActive: true, keepInline: false })).toBe("icons")
    expect(resolveComposerToolbarLayout(300, { conversationActive: true, keepInline: false })).toBe("overflow")
    expect(resolveComposerToolbarLayout(300, { conversationActive: true, keepInline: true })).toBe("icons")
  })
})
