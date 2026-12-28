import { describe, expect, test } from "bun:test"
import { shouldTransferSplitFocus } from "../src/components/terminal/panel-focus"
import { computeStackedDiffHighlights } from "../src/components/interactive-artifact/diff-stacked"
import { resolveDiffArtifactLayoutMode } from "../src/components/interactive-artifact/diff-layout"
import { computePdfFindRevealPlan } from "../src/utils/pdf-find-reveal"
import { disambiguateChangeRowPaths } from "../src/utils/change-row-disambiguation"

describe("Slice CT pure UI contract helpers", () => {
  test("CT-01: shouldTransferSplitFocus only transfers when panel is active, focused target matches, and focus originated inside panel", () => {
    expect(
      shouldTransferSplitFocus({ activeInsidePanel: true, targetFocused: true, panelActive: true }),
    ).toBe(true)
    expect(
      shouldTransferSplitFocus({ activeInsidePanel: false, targetFocused: true, panelActive: true }),
    ).toBe(false)
    expect(
      shouldTransferSplitFocus({ activeInsidePanel: true, targetFocused: false, panelActive: true }),
    ).toBe(false)
    expect(
      shouldTransferSplitFocus({ activeInsidePanel: true, targetFocused: true, panelActive: false }),
    ).toBe(false)
  })

  test("CT-02: stacked diff computes exact line and inline highlights independently without MergeView spacers", () => {
    expect(resolveDiffArtifactLayoutMode(380)).toBe("stacked")
    expect(resolveDiffArtifactLayoutMode(520)).toBe("stacked")
    expect(resolveDiffArtifactLayoutMode(640)).toBe("side-by-side")

    const original = [
      "export function routeGate(tier: number) {",
      "  if (tier < 2) return 'dock-a'",
      "  return 'dock-b'",
      "}",
    ].join("\n")
    const modified = [
      "export function routeGate(tier: number, priority: boolean) {",
      "  if (priority) return 'berth-express'",
      "  if (tier < 2) return 'dock-a'",
      "  return 'dock-c'",
      "}",
    ].join("\n")

    const highlights = computeStackedDiffHighlights(original, modified)
    expect(highlights.chunks.length).toBeGreaterThan(0)
    expect(highlights.originalLines).toEqual([1, 3])
    expect(highlights.modifiedLines).toEqual([1, 2, 4])
    expect(highlights.originalInline.length).toBeGreaterThan(0)
    expect(highlights.modifiedInline.length).toBeGreaterThan(0)
  })

  test("CT-04: computePdfFindRevealPlan scrolls short split preview past toolbar while keeping sticky Find bar and match visible", () => {
    // 201px split pane at y=500..701 with 76px toolbar + 38px sticky Find bar + 198px PDF viewport
    const plan = computePdfFindRevealPlan({
      matchTop: 720,
      matchBottom: 738,
      matchLeft: 64,
      innerRectTop: 614,
      innerRectBottom: 812,
      innerRectLeft: 20,
      outerRectTop: 500,
      outerRectBottom: 701,
      outerScrollTop: 0,
      outerMaxScrollTop: 111,
      stickyFindHeight: 38,
    })

    // Scrolls outer container 76px so inner viewport rises directly beneath the 38px sticky Find bar (y=538)
    expect(plan.outerScrollTopDelta).toBe(76)
    // Resulting visible match top = (720 - 76) - innerScrollTopDelta, inside 538..701
    const resultingMatchTop = 720 - plan.outerScrollTopDelta - plan.innerScrollTopDelta
    const resultingMatchBottom = resultingMatchTop + 18
    expect(resultingMatchTop).toBeGreaterThanOrEqual(538 + 8)
    expect(resultingMatchBottom).toBeLessThanOrEqual(701 - 8)

    // Medium pane with >=140px reading height below Find bar keeps outer toolbar unclipped
    const mediumPlan = computePdfFindRevealPlan({
      matchTop: 320,
      matchBottom: 336,
      matchLeft: 64,
      innerRectTop: 266,
      innerRectBottom: 446,
      innerRectLeft: 20,
      outerRectTop: 113,
      outerRectBottom: 446,
      outerScrollTop: 0,
      outerMaxScrollTop: 15,
      stickyFindHeight: 69,
    })
    expect(mediumPlan.outerScrollTopDelta).toBe(0)
  })

  test("CT-05: disambiguateChangeRowPaths preserves unique basenames and computes shortest unique parent suffix for colliding files", () => {
    const rows = disambiguateChangeRowPaths([
      { fileName: "README.md", directory: "" },
      { fileName: "system.md", directory: ".opencorvus/expert-squads/audit/agents/discrepancy-fact-checker" },
      { fileName: "system.md", directory: ".opencorvus/expert-squads/audit/agents/ledger-requirements" },
      { fileName: "system.md", directory: ".opencorvus/expert-squads/alpha/shared/agent" },
      { fileName: "system.md", directory: ".opencorvus/expert-squads/beta/shared/agent" },
      { fileName: "renamed.ts", directory: "Renamed from old.ts", isRename: true },
    ])

    expect(rows[0]).toEqual({ displayDirectory: "", accessibleFileLabel: "README.md" })
    expect(rows[1]).toEqual({
      displayDirectory: "…/discrepancy-fact-checker",
      accessibleFileLabel: "discrepancy-fact-checker/system.md",
    })
    expect(rows[2]).toEqual({
      displayDirectory: "…/ledger-requirements",
      accessibleFileLabel: "ledger-requirements/system.md",
    })
    // Deeper collision expands trailing segments until unique
    expect(rows[3]).toEqual({
      displayDirectory: "…/alpha/shared/agent",
      accessibleFileLabel: "alpha/shared/agent/system.md",
    })
    expect(rows[4]).toEqual({
      displayDirectory: "…/beta/shared/agent",
      accessibleFileLabel: "beta/shared/agent/system.md",
    })
    expect(rows[5]).toEqual({
      displayDirectory: "Renamed from old.ts",
      accessibleFileLabel: "renamed.ts",
    })
  })
})
