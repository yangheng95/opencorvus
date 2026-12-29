import { describe, expect, test } from "bun:test"
import {
  COMPACT_BROWSER_FIT_HEIGHT_PX,
  COMPACT_OFFICE_FIND_HEIGHT_PX,
  computeBrowserPreviewFitMode,
  computeOfficeStageRevealScrollTop,
  isCompactOfficeFindHeight,
} from "../src/utils/workbench-layout-contracts"

describe("Round 25 Slice DJ pure layout and reveal contracts", () => {
  test("DJ-02: compact office find activates on short splits and computes exact outer scroll reveal offset", () => {
    expect(isCompactOfficeFindHeight(201)).toBe(true)
    expect(isCompactOfficeFindHeight(COMPACT_OFFICE_FIND_HEIGHT_PX - 1)).toBe(true)
    expect(isCompactOfficeFindHeight(COMPACT_OFFICE_FIND_HEIGHT_PX)).toBe(false)
    expect(isCompactOfficeFindHeight(0)).toBe(false)

    // Stage completely below visible 201px pane (container 178..379, stage 388..588, scrollTop 0)
    expect(
      computeOfficeStageRevealScrollTop({
        scrollTop: 0,
        clientHeight: 201,
        stageTop: 388,
        stageBottom: 588,
        containerTop: 178,
        containerBottom: 379,
      }),
    ).toBe(210)

    // Stage already substantially visible returns null (no scroll jump)
    expect(
      computeOfficeStageRevealScrollTop({
        scrollTop: 120,
        clientHeight: 201,
        stageTop: 185,
        stageBottom: 370,
        containerTop: 178,
        containerBottom: 379,
      }),
    ).toBeNull()
  })

  test("DJ-04: browser Fit mode enables single remaining-height budget and compacts chrome on short splits while preserving scrollable fixed presets", () => {
    expect(
      computeBrowserPreviewFitMode({
        panelHeightPx: 284,
        hasEvidenceSelection: false,
        fixedWidthPx: null,
        stageKind: "web-iframe",
        hasLiveState: false,
      }),
    ).toEqual({ fitMode: true, compactChrome: true })

    expect(
      computeBrowserPreviewFitMode({
        panelHeightPx: COMPACT_BROWSER_FIT_HEIGHT_PX + 100,
        hasEvidenceSelection: false,
        fixedWidthPx: null,
        stageKind: "web-iframe",
        hasLiveState: false,
      }),
    ).toEqual({ fitMode: true, compactChrome: false })

    // Explicit fixed-size presets remain independently scrollable (fitMode: false)
    expect(
      computeBrowserPreviewFitMode({
        panelHeightPx: 284,
        hasEvidenceSelection: false,
        fixedWidthPx: 390,
        stageKind: "web-iframe",
        hasLiveState: false,
      }),
    ).toEqual({ fitMode: false, compactChrome: false })
  })
})
