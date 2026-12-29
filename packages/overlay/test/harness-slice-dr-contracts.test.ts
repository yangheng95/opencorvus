import { describe, expect, test } from "bun:test"
import { computeScrollContainerRevealTop } from "../src/utils/workbench-layout-contracts"
import { docxOutline, selectActiveDocxHeadingIndex } from "../src/utils/docx-outline"
import { marketInstallActionKey, marketInstalledBadgeKey } from "../src/components/settings/market-presentation"

describe("Round 26 Slice DR Pure TypeScript Contracts", () => {
  test("DR-01 & DR-03: computeScrollContainerRevealTop reveals off-viewport DOCX matches and aligns outline headings cleanly", () => {
    // Match sits 450px below the reading viewport bottom -> scrolls inner container to reveal it cleanly.
    const revealedMatch = computeScrollContainerRevealTop({
      scrollTop: 0,
      clientHeight: 340,
      scrollHeight: 1600,
      targetTop: 890,
      targetBottom: 912,
      containerTop: 100,
      containerBottom: 440,
      padding: 48,
      mode: "nearest",
    })
    expect(revealedMatch).not.toBeNull()
    expect(revealedMatch!).toBeGreaterThan(500)
    expect(revealedMatch!).toBeLessThan(800)

    // Match already comfortably inside viewport -> returns null (no jump).
    expect(
      computeScrollContainerRevealTop({
        scrollTop: 650,
        clientHeight: 340,
        scrollHeight: 1600,
        targetTop: 220,
        targetBottom: 242,
        containerTop: 100,
        containerBottom: 440,
        padding: 48,
        mode: "nearest",
      }),
    ).toBeNull()

    // Outline heading jump ("start" mode) aligns heading cleanly near top padding and clamps to maxScrollTop.
    const headingTop = computeScrollContainerRevealTop({
      scrollTop: 0,
      clientHeight: 340,
      scrollHeight: 1600,
      targetTop: 620,
      targetBottom: 648,
      containerTop: 100,
      containerBottom: 440,
      padding: 20,
      mode: "start",
    })
    expect(headingTop).toBe(500)
  })

  test("DR-03: docxOutline preserves paragraphId & y coordinates and selectActiveDocxHeadingIndex picks exactly one heading", async () => {
    const body = [
      { type: "paragraph", paragraphId: "p-1", outlineLevel: 0, runs: [{ type: "text", text: "Overview" }] },
      { type: "paragraph", paragraphId: "p-2", runs: [{ type: "text", text: "Intro copy" }] },
      { type: "paragraph", paragraphId: "p-3", outlineLevel: 0, runs: [{ type: "text", text: "Scope" }] },
      { type: "paragraph", paragraphId: "p-4", outlineLevel: 0, runs: [{ type: "text", text: "Targets" }] },
    ]
    const headings = await docxOutline(
      body,
      1,
      async () => [
        { source: { story: "body", storyInstance: "body", path: [0] }, paragraphId: "p-1", text: "Overview", y: 60 },
        { source: { story: "body", storyInstance: "body", path: [2] }, paragraphId: "p-3", text: "Scope", y: 340 },
        { source: { story: "body", storyInstance: "body", path: [3] }, paragraphId: "p-4", text: "Targets", y: 680 },
      ],
      () => true,
      async () => {},
    )
    expect(headings).toEqual([
      { index: 0, paragraphId: "p-1", level: 1, title: "Overview", page: 0, y: 60 },
      { index: 2, paragraphId: "p-3", level: 1, title: "Scope", page: 0, y: 340 },
      { index: 3, paragraphId: "p-4", level: 1, title: "Targets", page: 0, y: 680 },
    ])

    // When scrolled near top of page 0, ONLY Overview (index 0) is current — not all 3 page-1 headings.
    expect(
      selectActiveDocxHeadingIndex({
        headings,
        currentPage: 0,
        visibleHeadings: [
          { index: 0, topOffsetPx: 20 },
          { index: 2, topOffsetPx: 300 },
          { index: 3, topOffsetPx: 640 },
        ],
      }),
    ).toBe(0)

    // When scrolled down so Targets is at the top of the viewport, ONLY Targets (index 3) is current.
    expect(
      selectActiveDocxHeadingIndex({
        headings,
        currentPage: 0,
        visibleHeadings: [
          { index: 0, topOffsetPx: -600 },
          { index: 2, topOffsetPx: -320 },
          { index: 3, topOffsetPx: 20 },
        ],
      }),
    ).toBe(3)
  })

  test("DR-04: marketInstalledBadgeKey and marketInstallActionKey provide consistent scoped labels across panel and preview", () => {
    expect(marketInstalledBadgeKey(["global"])).toBe("expert_squad.market_installed_global")
    expect(marketInstalledBadgeKey(["project"])).toBe("expert_squad.market_installed_project")
    expect(marketInstalledBadgeKey(["global", "project"])).toBe("expert_squad.market_installed_both")
    expect(marketInstallActionKey({ scopes: ["global"], targetScope: "project", busy: false })).toBe(
      "expert_squad.market_install_project",
    )
    expect(marketInstallActionKey({ scopes: ["project"], targetScope: "global", busy: false })).toBe(
      "expert_squad.market_install_global",
    )
    expect(marketInstallActionKey({ scopes: ["project"], targetScope: "project", busy: false })).toBe(
      "expert_squad.market_installed",
    )
  })
})
