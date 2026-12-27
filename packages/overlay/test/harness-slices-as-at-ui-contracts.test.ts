import { describe, expect, test } from "bun:test"
import { isBackdropPointerOutside } from "../src/utils/top-layer"
import { resolvePostDeleteFocusAutomationID } from "../src/components/settings/scheduled-automations/model"
import { resolveBrowserPreviewUrlActions } from "../src/services/right-dock-chat-bridge"
import {
  BASE_CANDLE_MAX_BAR_SPACING,
  SPARSE_CANDLE_MAX_BAR_SPACING,
  computeCandlestickFitLayout,
} from "../src/services/artifact-candlestick"

describe("Slices AS-AT Overlay pure contract remediation (AT-01, AT-02, AT-03, AT-04)", () => {
  test("AT-01: backdrop pointer geometry distinguishes outside scrim clicks from workspace content", () => {
    const rect = { left: 200, right: 1200, top: 80, bottom: 780 }
    expect(isBackdropPointerOutside(rect, { clientX: 60, clientY: 172 })).toBe(true)
    expect(isBackdropPointerOutside(rect, { clientX: 1300, clientY: 400 })).toBe(true)
    expect(isBackdropPointerOutside(rect, { clientX: 700, clientY: 40 })).toBe(true)
    expect(isBackdropPointerOutside(rect, { clientX: 700, clientY: 820 })).toBe(true)
    expect(isBackdropPointerOutside(rect, { clientX: 200, clientY: 80 })).toBe(false)
    expect(isBackdropPointerOutside(rect, { clientX: 700, clientY: 400 })).toBe(false)
  })

  test("AT-02: post-delete focus resolves to next surviving row, previous row, or empty fallback", () => {
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "a", ["b", "c"])).toBe("b")
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "b", ["a", "c"])).toBe("c")
    expect(resolvePostDeleteFocusAutomationID(["a", "b", "c"], "c", ["a", "b"])).toBe("b")
    expect(resolvePostDeleteFocusAutomationID(["a"], "a", [])).toBeUndefined()
    expect(resolvePostDeleteFocusAutomationID(["a", "b"], "missing", ["b"])).toBe("b")
  })

  test("AT-03: browser preview URL actions align bookmark, copy, send, and open labels with embed divergence", () => {
    const alignedAdd = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:18524/",
      title: "Atlas Home",
      embedFrameDiverged: false,
      bookmarked: false,
    })
    expect(alignedAdd).toEqual({
      bookmarkUrl: "http://127.0.0.1:18524/",
      bookmarkLabelKey: "browser_preview.bookmark.add",
      copyLabelKey: "browser_preview.web.copy_url",
      sendLabelKey: "browser_preview.send_url_to_chat",
      openExternalLabelKey: "browser_preview.web.open_new_tab",
      chatText: "[Atlas Home](http://127.0.0.1:18524/)",
    })

    const divergedAdd = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:18524/",
      bookmarkUrl: "http://127.0.0.1:18524/",
      title: "Atlas Home",
      embedFrameDiverged: true,
      bookmarked: false,
    })
    expect(divergedAdd).toEqual({
      bookmarkUrl: "http://127.0.0.1:18524/",
      bookmarkLabelKey: "browser_preview.bookmark.add_start_url",
      copyLabelKey: "browser_preview.web.copy_start_url",
      sendLabelKey: "browser_preview.send_start_url_to_chat",
      openExternalLabelKey: "browser_preview.web.open_start_url_new_tab",
      chatText: "http://127.0.0.1:18524/",
    })

    const divergedRemove = resolveBrowserPreviewUrlActions({
      url: "http://127.0.0.1:18524/",
      title: "Atlas Home",
      embedFrameDiverged: true,
      bookmarked: true,
    })
    expect(divergedRemove.bookmarkLabelKey).toBe("browser_preview.bookmark.remove_start_url")
  })

  test("AT-04: candlestick fit layout widens and centers sparse series while keeping dense series edge-locked", () => {
    const expandedFive = computeCandlestickFitLayout({ plotWidth: 1060, barCount: 5 })
    expect(expandedFive.maxBarSpacing).toBe(SPARSE_CANDLE_MAX_BAR_SPACING)
    expect(expandedFive.fixEdges).toBe(false)
    expect(expandedFive.visibleRange).toBeDefined()
    const expandedMidpoint = (expandedFive.visibleRange!.from + expandedFive.visibleRange!.to) / 2
    expect(expandedMidpoint).toBeCloseTo(2, 6)
    expect(expandedFive.visibleRange!.from).toBeLessThan(0)
    expect(expandedFive.visibleRange!.to).toBeGreaterThan(4)

    const inlineFive = computeCandlestickFitLayout({ plotWidth: 540, barCount: 5 })
    expect(inlineFive.maxBarSpacing).toBeGreaterThan(BASE_CANDLE_MAX_BAR_SPACING)
    expect(inlineFive.maxBarSpacing).toBeLessThanOrEqual(SPARSE_CANDLE_MAX_BAR_SPACING)
    expect(inlineFive.fixEdges).toBe(false)
    expect((inlineFive.visibleRange!.from + inlineFive.visibleRange!.to) / 2).toBeCloseTo(2, 6)

    const singleBar = computeCandlestickFitLayout({ plotWidth: 1000, barCount: 1 })
    expect(singleBar.maxBarSpacing).toBe(SPARSE_CANDLE_MAX_BAR_SPACING)
    expect(singleBar.fixEdges).toBe(false)
    expect((singleBar.visibleRange!.from + singleBar.visibleRange!.to) / 2).toBeCloseTo(0, 6)

    const denseSeries = computeCandlestickFitLayout({ plotWidth: 1060, barCount: 60 })
    expect(denseSeries).toEqual({
      maxBarSpacing: BASE_CANDLE_MAX_BAR_SPACING,
      fixEdges: true,
    })
  })
})
