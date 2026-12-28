import { describe, expect, test } from "bun:test"
import {
  resolveMarkdownPreviewActiveFragment,
  resolveMarkdownSectionHeading,
} from "../src/utils/markdown-preview-anchor"
import {
  missionCardDisplayTitle,
  missionCardMatchExcerpt,
  missionCardSummaryLines,
} from "../src/components/mission-card-summary"
import { resolveDiagramDisplayMetrics } from "../src/components/interactive-artifact/diagram-layout"
import { buildChartArtifactExports, dataUrlToBlob } from "../src/components/interactive-artifact/chart-exports"
import { buildReleaseNoteSearchExcerpt } from "../src/utils/release-notes-search"

describe("Harness Slices BY-BZ overlay pure contracts", () => {
  test("BZ-02: Preview Find hit takes precedence over scroll anchor for heading & line resolution", () => {
    const sections = [
      { fragment: "phase-10", depth: 2, label: "Phase 10" },
      { fragment: "phase-11", depth: 2, label: "Phase 11" },
    ]
    const symbols = [
      { name: "Phase 10", kind: "heading" as const, depth: 2, line: 147 },
      { name: "Phase 11", kind: "heading" as const, depth: 2, line: 163 },
    ]
    const activeWithFind = resolveMarkdownPreviewActiveFragment({
      findMatchFragment: "phase-11",
      scrollFragment: "phase-10",
      availableFragments: sections.map((s) => s.fragment),
    })
    expect(activeWithFind).toBe("phase-11")
    const headingWithFind = resolveMarkdownSectionHeading(activeWithFind, sections, symbols)
    expect(headingWithFind?.line).toBe(163)

    // Clearing Find restores scroll anchor deterministically.
    const activeAfterClose = resolveMarkdownPreviewActiveFragment({
      findMatchFragment: undefined,
      scrollFragment: "phase-10",
      availableFragments: sections.map((s) => s.fragment),
    })
    expect(activeAfterClose).toBe("phase-10")
    expect(resolveMarkdownSectionHeading(activeAfterClose, sections, symbols)?.line).toBe(147)
  })

  test("BZ-03: Mission card display title retains distinguishing suffix and summary centers on matched search token", () => {
    const shanghai = "Harbor dispatch review for Friday — Shanghai"
    const guangzhou = "Harbor dispatch review for Friday — Guangzhou"
    const siblings = [shanghai, guangzhou]

    const displayShanghai = missionCardDisplayTitle(shanghai, siblings)
    const displayGuangzhou = missionCardDisplayTitle(guangzhou, siblings)
    expect(displayShanghai).toContain("Shanghai")
    expect(displayGuangzhou).toContain("Guangzhou")
    expect(displayShanghai).not.toBe(displayGuangzhou)
    expect(displayShanghai.length).toBeLessThanOrEqual(36)
    expect(displayGuangzhou.length).toBeLessThanOrEqual(36)

    const longRequest =
      "Reconcile shipments against the latest port manifest and hand off the signed Guangzhou checklist before weekend berth turnover. 台账编号 GZ-26"
    const excerpt = missionCardMatchExcerpt(longRequest, "GZ-26")
    expect(excerpt).toContain("GZ-26")
    expect(excerpt.length).toBeLessThanOrEqual(42)
    expect(excerpt.indexOf("GZ-26")).toBeLessThanOrEqual(24)

    const lines = missionCardSummaryLines(
      { title: guangzhou, requestText: longRequest, outcome: undefined, pendingPrompt: undefined },
      "GZ-26",
    )
    expect(lines.primary).toContain("GZ-26")
  })

  test("BZ-04: Diagram Fit mode fits the full viewBox while Actual Size renders explicit natural dimensions", () => {
    const fit = resolveDiagramDisplayMetrics({
      naturalSize: false,
      dimensions: { width: 920, height: 180 },
    })
    expect(fit).toEqual({ explicit: false, width: 920, height: 180 })

    const actual = resolveDiagramDisplayMetrics({
      naturalSize: true,
      dimensions: { width: 920, height: 180 },
    })
    expect(actual).toEqual({ explicit: true, width: 920, height: 180 })
  })

  test("BZ-07: Chart artifact exports unify PNG, SVG, and Vega-Lite JSON with explicit filenames", async () => {
    const payload = {
      renderer: "chart@1" as const,
      title: "各港口 Units 对比",
      spec: { mark: "bar", encoding: { x: { field: "port" }, y: { field: "units" } } },
      data: [{ port: "上海", units: 42 }],
    }
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64")
    const exports = buildChartArtifactExports(payload, {
      toImageURL: async () => `data:image/png;base64,${pngBase64}`,
      toSVG: async () => '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
    })
    expect(exports.map((item) => item.filename)).toEqual([
      "各港口 Units 对比.png",
      "各港口 Units 对比.svg",
      "各港口 Units 对比.vl.json",
    ])
    const pngItem = exports[0]!
    expect("blob" in pngItem).toBe(true)
    if ("blob" in pngItem) {
      const blob = await pngItem.blob()
      expect(blob.type).toBe("image/png")
      expect(blob.size).toBe(8)
    }
    const svgItem = exports[1]!
    expect("blob" in svgItem).toBe(true)
    if ("blob" in svgItem) {
      const blob = await svgItem.blob()
      expect(await blob.text()).toContain("<svg")
    }
    const decoded = dataUrlToBlob(`data:image/png;base64,${pngBase64}`, "image/png")
    expect(decoded.size).toBe(8)
  })

  test("BZ-09: Release notes search excerpt centers and highlights late-sentence matches like Quick Open", () => {
    const longBullet =
      "Fixed diff/VCS commit flows, workspace search debouncing, multi-pane tab restore, Quick Open line targeting, LSP diagnostics, and sidebar resize jitter across desktop viewports."
    const result = buildReleaseNoteSearchExcerpt(longBullet, ["Quick Open"], 96)
    expect(result.text).toContain("Quick Open")
    expect(result.text.length).toBeLessThanOrEqual(102)
    expect(result.segments.some((segment) => segment.matched && segment.text === "Quick Open")).toBe(true)
  })
})
