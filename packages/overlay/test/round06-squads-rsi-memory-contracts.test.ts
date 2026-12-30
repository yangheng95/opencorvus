import { describe, expect, test } from "bun:test"
import {
  expertSquadMarketDetailCandidateIDs,
  resolveMarketFeedbackPlacement,
} from "../src/services/expert-squad-selection"
import {
  readRsiProactiveBubblesEnabled,
  RSI_PROACTIVE_BUBBLES_STORAGE_KEY,
  writeRsiProactiveBubblesEnabled,
} from "../src/store/rsi-dock"
import { resolveGlobalMemoryDisplayedTokens } from "../src/components/settings/memory-context/global-preferences-controller"

describe("Round 6 non-UI contracts — Expert Squads, RSI & Memory", () => {
  test("expertSquadMarketDetailCandidateIDs skips custom non-builtin installed packages while keeping builtin market packages", () => {
    const candidates = expertSquadMarketDetailCandidateIDs({
      candidateIDs: ["pricing-auditor", "academic-paper-review", "base"],
      squads: [
        {
          id: "pricing-auditor",
          built_in: false,
          source: { kind: "installed_package", installation_scope: "project", namespace: "custom" },
        },
        {
          id: "academic-paper-review",
          built_in: false,
          source: { kind: "installed_package", installation_scope: "global", namespace: "builtin" },
        },
        {
          id: "base",
          built_in: true,
          source: { kind: "built_in" },
        },
      ],
      marketIndexComplete: false,
    })

    expect(candidates).toEqual(["academic-paper-review"])
  })

  test("resolveMarketFeedbackPlacement selects at most one surface in priority order preview -> card -> panel", () => {
    expect(
      resolveMarketFeedbackPlacement({ hasPackageKey: true, previewMatches: true, cardMatches: true }),
    ).toBe("preview")
    expect(
      resolveMarketFeedbackPlacement({ hasPackageKey: true, previewMatches: false, cardMatches: true }),
    ).toBe("card")
    expect(
      resolveMarketFeedbackPlacement({ hasPackageKey: true, previewMatches: false, cardMatches: false }),
    ).toBe("panel")
    expect(
      resolveMarketFeedbackPlacement({ hasPackageKey: false, previewMatches: true, cardMatches: true }),
    ).toBe("panel")
  })

  test("read/writeRsiProactiveBubblesEnabled persists explicit false/true values and defaults to true", () => {
    const backing = new Map<string, string>()
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value)
      },
    }

    expect(readRsiProactiveBubblesEnabled(storage)).toBe(true)
    writeRsiProactiveBubblesEnabled(false, storage)
    expect(backing.get(RSI_PROACTIVE_BUBBLES_STORAGE_KEY)).toBe("false")
    expect(readRsiProactiveBubblesEnabled(storage)).toBe(false)
    writeRsiProactiveBubblesEnabled(true, storage)
    expect(readRsiProactiveBubblesEnabled(storage)).toBe(true)
  })

  test("resolveGlobalMemoryDisplayedTokens preserves authoritative server tokenCount when editing with zero changes", () => {
    const draft = "## User Preferences\n\n- Prefer strict TypeScript.\n"
    expect(
      resolveGlobalMemoryDisplayedTokens({
        editing: false,
        dirty: false,
        draft,
        serverTokenCount: 65,
      }),
    ).toBe(65)
    expect(
      resolveGlobalMemoryDisplayedTokens({
        editing: true,
        dirty: false,
        draft,
        serverTokenCount: 65,
      }),
    ).toBe(65)
    expect(
      resolveGlobalMemoryDisplayedTokens({
        editing: true,
        dirty: true,
        draft: `${draft}- Added an extra rule covering deterministic clocks.\n`,
        serverTokenCount: 65,
      }),
    ).toBeGreaterThan(0)
  })
})
