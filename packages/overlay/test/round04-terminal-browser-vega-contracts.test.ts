import { describe, expect, test } from "bun:test"
import { browserLiveFailureSummaryKey, carryableEmbedUrl } from "../src/utils/browser-dock"
import {
  resolveBaseVegaAxisPolicy,
  resolveScaledVegaTypography,
} from "../src/services/artifact-vega-layout"

describe("Round 4 non-UI browser mode carry-over, failure summary, and Vega typography contracts", () => {
  test("R4-02: carryableEmbedUrl preserves valid http/https URLs and skips blank or non-web schemes", () => {
    expect(carryableEmbedUrl("http://127.0.0.1:19987/")).toBe("http://127.0.0.1:19987/")
    expect(carryableEmbedUrl("  https://example.com/app?q=1  ")).toBe("https://example.com/app?q=1")
    expect(carryableEmbedUrl("about:blank")).toBeUndefined()
    expect(carryableEmbedUrl("chrome://settings")).toBeUndefined()
    expect(carryableEmbedUrl("")).toBeUndefined()
    expect(carryableEmbedUrl(undefined)).toBeUndefined()
  })

  test("R4-04: resolveScaledVegaTypography and resolveBaseVegaAxisPolicy scale with UI zoom and prevent tick collisions", () => {
    const base = resolveScaledVegaTypography(1)
    expect(base).toEqual({
      scale: 1,
      axisLabel: 11,
      axisTitle: 11,
      legendLabel: 11,
      legendTitle: 11,
      title: 14,
      labelSeparation: 8,
    })

    const zoomed = resolveScaledVegaTypography(1.5)
    expect(zoomed).toEqual({
      scale: 1.5,
      axisLabel: 17,
      axisTitle: 17,
      legendLabel: 17,
      legendTitle: 17,
      title: 21,
      labelSeparation: 12,
    })

    expect(resolveBaseVegaAxisPolicy(1.5)).toEqual({
      labelFontSize: 17,
      labelOverlap: "greedy",
      labelSeparation: 12,
      labelFlush: false,
      titleFontSize: 17,
    })
  })

  test("R4-06: browserLiveFailureSummaryKey maps navigation failures to navigation_failed and other failures to live.error", () => {
    expect(browserLiveFailureSummaryKey("navigate")).toBe("browser_preview.address.navigation_failed")
    expect(browserLiveFailureSummaryKey("connection")).toBe("browser_preview.live.error")
    expect(browserLiveFailureSummaryKey("reload")).toBe("browser_preview.live.error")
    expect(browserLiveFailureSummaryKey("action")).toBe("browser_preview.live.error")
  })
})
