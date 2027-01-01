import { describe, expect, test } from "bun:test"
import {
  goalCreationDraftScope,
  reconcileGoalCreationDraft,
  updateGoalCreationDraft,
} from "../src/components/goal-editor-draft"
import { resolveMarkdownSplitOutlineTargetLine } from "../src/utils/markdown-preview-anchor"
import { computeStackedDiffRevealDelta } from "../src/components/interactive-artifact/diff-reveal"
import {
  formatArtifactSpaceQuoteForChat,
  interactiveArtifactReaderStateKey,
} from "../src/services/artifact-quote"
import {
  automationDraftValidationBlockers,
  canSubmitAutomationDraft,
} from "../src/components/settings/scheduled-automations/draft"
import {
  createArtifactTreeSearchDetails,
  resolveArtifactTreeBranchExpanded,
  resolveArtifactTreePropertiesExpanded,
} from "../src/services/artifact-tree"
import { computeRevealTimelineWindow } from "../src/services/artifact-timeline"
import { resolveUsageActivityTooltipPlacement } from "../src/components/settings/usage-tooltip-placement"

describe("Harness Slice CD overlay pure contracts", () => {
  test("CD-01: Goal creation draft preserves explicit objective and budgets across composer edits", () => {
    const scope = goalCreationDraftScope({
      authorityRevision: 1,
      selectionEpoch: 2,
      sourceKey: "chat:ses_1",
      composerDraftKey: "chat:ses_1",
    })
    const initial = reconcileGoalCreationDraft({
      current: undefined,
      scope,
      composerText: "Initial composer text",
    })
    expect(initial.objective).toBe("Initial composer text")
    expect(initial.objectiveEdited).toBe(false)

    // User sets budgets without editing objective: composer updates sync objective while preserving budgets.
    const withBudgets = updateGoalCreationDraft(initial, {
      tokens: "5000",
      turns: "2",
      budgetOptionsOpen: true,
    })
    const afterComposerUpdate = reconcileGoalCreationDraft({
      current: withBudgets,
      scope,
      composerText: "Updated composer draft",
    })
    expect(afterComposerUpdate.objective).toBe("Updated composer draft")
    expect(afterComposerUpdate.tokens).toBe("5000")
    expect(afterComposerUpdate.turns).toBe("2")
    expect(afterComposerUpdate.budgetOptionsOpen).toBe(true)

    // User explicitly edits objective: subsequent composer changes preserve both explicit objective and budgets.
    const edited = updateGoalCreationDraft(afterComposerUpdate, {
      objective: "Explicit goal objective",
    })
    expect(edited?.objectiveEdited).toBe(true)
    const reopened = reconcileGoalCreationDraft({
      current: edited,
      scope,
      composerText: "Unrelated follow-up chat note",
    })
    expect(reopened.objective).toBe("Explicit goal objective")
    expect(reopened.tokens).toBe("5000")
    expect(reopened.turns).toBe("2")

    // Changing owner scope starts a fresh draft cleanly.
    const nextScope = goalCreationDraftScope({
      authorityRevision: 1,
      selectionEpoch: 3,
      sourceKey: "chat:ses_2",
      composerDraftKey: "chat:ses_2",
    })
    const switched = reconcileGoalCreationDraft({
      current: reopened,
      scope: nextScope,
      composerText: "New chat draft",
    })
    expect(switched.objective).toBe("New chat draft")
    expect(switched.tokens).toBe("")
    expect(switched.turns).toBe("")
  })

  test("CD-02: Markdown Split outline jump resolves authoritative heading line for caret alignment", () => {
    const sections = [
      { fragment: "zone-1", depth: 2, label: "Zone 1" },
      { fragment: "zone-4", depth: 2, label: "Zone 4" },
    ]
    const symbols = [
      { name: "Zone 1", kind: "heading" as const, line: 5, depth: 2 },
      { name: "Zone 4", kind: "heading" as const, line: 30, depth: 2 },
    ]
    expect(
      resolveMarkdownSplitOutlineTargetLine({
        splitVisible: true,
        fragment: "zone-4",
        sections,
        symbols,
      }),
    ).toBe(30)
    expect(
      resolveMarkdownSplitOutlineTargetLine({
        splitVisible: false,
        fragment: "zone-4",
        sections,
        symbols,
      }),
    ).toBeUndefined()
  })

  test("CD-03: Stacked diff reveal delta scrolls matched line clear of bottom search panel", () => {
    // Match at y=[380, 400] is occluded by search panel starting at y=350 inside viewport [100, 420].
    const downDelta = computeStackedDiffRevealDelta({
      matchTop: 380,
      matchBottom: 400,
      viewportTop: 100,
      viewportBottom: 420,
      obscuringBottomTop: 350,
      marginPx: 12,
    })
    expect(downDelta).toBe(62)

    // Match already clearly visible inside [100 + 12, 350 - 12] produces zero scroll.
    const visibleDelta = computeStackedDiffRevealDelta({
      matchTop: 200,
      matchBottom: 220,
      viewportTop: 100,
      viewportBottom: 420,
      obscuringBottomTop: 350,
      marginPx: 12,
    })
    expect(visibleDelta).toBe(0)

    // Match clipped above header produces negative delta to scroll up.
    const upDelta = computeStackedDiffRevealDelta({
      matchTop: 90,
      matchBottom: 110,
      viewportTop: 100,
      viewportBottom: 420,
      obscuringBottomTop: 350,
      marginPx: 12,
    })
    expect(upDelta).toBe(-22)
  })

  test("CD-04: Artifact Space quote discloses local code draft while preserving artifact provenance", () => {
    const stateKey = interactiveArtifactReaderStateKey({
      authorityRevision: 4,
      directory: " D:/work/harbor-ui ",
      sessionID: "ses_1",
      artifactID: "art_code_1",
    })
    expect(stateKey).toBe(
      JSON.stringify(["artifact-reader", "interactive", 4, "D:/work/harbor-ui", "ses_1", "art_code_1"]),
    )

    const item = {
      title: "shipment-score.ts",
      locator: { kind: "interactive" as const, sessionID: "ses_1", messageID: "msg_1", artifactID: "art_code_1", renderer: "code@1" },
      sourceDownload: null,
    }
    const published = {
      schemaVersion: "1", renderer: "code@1", language: "typescript", title: item.title,
      filename: item.title, source: "export const score = 76",
    } as const
    expect(formatArtifactSpaceQuoteForChat({ item, published })).toBe(
      "`shipment-score.ts` [art_code_1]\n\n`shipment-score.ts`\n```typescript\nexport const score = 76\n```",
    )

    const withDraft = formatArtifactSpaceQuoteForChat({
      item,
      published,
      localCodeDraft: {
        source: "export const score = 99\n// ```embedded```",
        language: "ts",
        modifiedLabel: "Locally modified",
      },
    })
    expect(withDraft).toBe(
      "`shipment-score.ts` [art_code_1] (Locally modified)\n````ts\nexport const score = 99\n// ```embedded```\n````",
    )
  })

  test("CD-05: Scheduled automation validation blocks submit when calendar date or time segments are incomplete", () => {
    const base = {
      busy: false,
      name: "Daily triage",
      prompt: "Summarize overdue containers",
      scope: "global" as const,
      sessionTargetID: "",
      selectedProjectCount: 0,
      preset: "daily" as const,
      advancedRule: "",
      dirty: true,
    }
    expect(automationDraftValidationBlockers({ ...base, calendarFieldsComplete: false })).toEqual(["calendarFields"])
    expect(canSubmitAutomationDraft({ ...base, calendarFieldsComplete: false })).toBe(false)
    expect(canSubmitAutomationDraft({ ...base, calendarFieldsComplete: true })).toBe(true)
    expect(
      canSubmitAutomationDraft({
        ...base,
        preset: "custom",
        advancedRule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
        calendarFieldsComplete: false,
      }),
    ).toBe(true)
  })

  test("CD-06: Tree search reveals matched ancestors and metadata hits without mutating retained user collapses", () => {
    const nodes = [
      { id: "root", label: "Harbor Root", metadata: { region: "east" } },
      { id: "zone-a", parentID: "root", label: "Zone A", metadata: { code: "ZA" } },
      { id: "leaf-h07", parentID: "zone-a", label: "Bay H07", metadata: { owner: "crew-7" } },
      { id: "zone-b", parentID: "root", label: "Zone B" },
    ]
    const search = createArtifactTreeSearchDetails(nodes)
    const persistedCollapsed = new Map<string, boolean>([
      ["root", false],
      ["zone-a", false],
    ])

    const active = search("crew-7")
    expect([...active.visible].sort()).toEqual(["leaf-h07", "root", "zone-a"])
    expect(active.ancestorMatches.has("root")).toBe(true)
    expect(active.ancestorMatches.has("zone-a")).toBe(true)
    expect(active.metadataMatches.has("leaf-h07")).toBe(true)
    expect(active.metadataMatches.has("root")).toBe(false)

    // During search, ancestors auto-expand and only metadata-hit node expands properties.
    expect(
      resolveArtifactTreeBranchExpanded({
        query: "crew-7",
        nodeID: "zone-a",
        depth: 1,
        defaultExpandedDepth: 1,
        persistedOrDefault: () => persistedCollapsed.get("zone-a") ?? true,
        searchOverride: undefined,
        searchResult: active,
      }),
    ).toBe(true)
    expect(
      resolveArtifactTreePropertiesExpanded({
        query: "crew-7",
        nodeID: "leaf-h07",
        persistedOrDefault: () => false,
        searchOverride: undefined,
        searchResult: active,
      }),
    ).toBe(true)
    expect(
      resolveArtifactTreePropertiesExpanded({
        query: "crew-7",
        nodeID: "root",
        persistedOrDefault: () => false,
        searchOverride: undefined,
        searchResult: active,
      }),
    ).toBe(false)

    // Clearing search restores the untouched persisted manual collapse.
    const cleared = search("")
    expect(
      resolveArtifactTreeBranchExpanded({
        query: "",
        nodeID: "zone-a",
        depth: 1,
        defaultExpandedDepth: 1,
        persistedOrDefault: () => persistedCollapsed.get("zone-a") ?? false,
        searchOverride: undefined,
        searchResult: cleared,
      }),
    ).toBe(false)
  })

  test("CD-07: Timeline reveal window accounts for right-extending point label width without zooming", () => {
    const currentStart = Date.parse("2026-12-01T00:00:00Z")
    const currentEnd = Date.parse("2026-12-11T00:00:00Z")
    const span = currentEnd - currentStart
    const itemStart = Date.parse("2026-12-10T18:00:00Z")
    const canvasWidth = 600
    const labelWidthPx = 220

    const revealed = computeRevealTimelineWindow({
      currentStart,
      currentEnd,
      itemStart,
      kind: "point",
      pixelWidth: labelWidthPx,
      canvasWidth,
      paddingPx: 16,
      preserveVisibleWindow: false,
    })
    expect(revealed).toBeDefined()
    expect(revealed!.end - revealed!.start).toBe(span)

    const msPerPx = span / canvasWidth
    const labelStartPx = (itemStart - revealed!.start) / msPerPx
    const labelEndPx = labelStartPx + labelWidthPx
    expect(labelStartPx).toBeGreaterThanOrEqual(16)
    expect(labelEndPx).toBeLessThanOrEqual(canvasWidth - 16)
  })

  test("CD-09: Non-year usage bar chart tooltip places laterally away from header period buttons", () => {
    // Monthly chart (31 days): right-side bars place left, left-side bars place right.
    expect(
      resolveUsageActivityTooltipPlacement({
        isYear: false,
        gridRow: 1,
        columnIndex: 27,
        columnCount: 31,
      }),
    ).toBe("left")
    expect(
      resolveUsageActivityTooltipPlacement({
        isYear: false,
        gridRow: 1,
        columnIndex: 3,
        columnCount: 31,
      }),
    ).toBe("right")

    // Year heatmap preserves top-rows bottom / lower-rows top behavior.
    expect(
      resolveUsageActivityTooltipPlacement({
        isYear: true,
        gridRow: 1,
        columnIndex: 40,
        columnCount: 53,
      }),
    ).toBe("bottom")
    expect(
      resolveUsageActivityTooltipPlacement({
        isYear: true,
        gridRow: 5,
        columnIndex: 40,
        columnCount: 53,
      }),
    ).toBe("top")
  })
})
