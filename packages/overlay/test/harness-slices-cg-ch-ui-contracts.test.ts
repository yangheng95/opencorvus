import { describe, expect, test } from "bun:test"
import {
  extractScenegraphMarkPoints,
  extractVegaTooltipFields,
  formatChartPointLabel,
  resolveNextChartPointIndex,
} from "../src/components/interactive-artifact/chart-keyboard"
import {
  captureDiagramScrollAnchor,
  resolveDiagramResizeScroll,
} from "../src/components/interactive-artifact/diagram-layout"
import {
  isViewportRangeVisible,
  shouldRevealCaretAfterResize,
} from "../src/components/ui/editor-layout-preserve"
import { resolveTableCancelScrollLeft } from "../src/utils/table-navigation"
import { resolveArtifactSpaceDisplayedBytes } from "../src/services/artifact-quote"

describe("Slices CH overlay pure UI contract helpers", () => {
  test("CH-02: Vega keyboard scenegraph extractor orders bars and exposes exact tooltip values", () => {
    const sceneRoot = {
      marktype: "group",
      items: [
        {
          x: 40,
          y: 20,
          items: [
            {
              marktype: "rule",
              role: "axis-grid",
              items: [{ datum: { grid: 1 }, bounds: { x1: 0, y1: 0, x2: 400, y2: 1 } }],
            },
            {
              marktype: "rect",
              role: "mark",
              interactive: true,
              items: [
                {
                  datum: { route: "AX104", trips: 37 },
                  tooltip: { Route: "AX104", Trips: "37" },
                  bounds: { x1: 180, y1: 40, x2: 220, y2: 200 },
                },
                {
                  datum: { route: "AX101", trips: 24 },
                  tooltip: { Route: "AX101", Trips: "24" },
                  bounds: { x1: 20, y1: 90, x2: 60, y2: 200 },
                },
              ],
            },
          ],
        },
      ],
    }

    const points = extractScenegraphMarkPoints(sceneRoot, { left: 100, top: 50, paddingLeft: 5, paddingTop: 5 })
    expect(points).toHaveLength(2)
    expect(points[0]?.tooltipFields).toEqual({ Route: "AX101", Trips: "24" })
    expect(points[1]?.tooltipFields).toEqual({ Route: "AX104", Trips: "37" })
    expect(points[1]?.label).toBe("Route: AX104, Trips: 37")
    expect(points[1]?.clientX).toBe(100 + 40 + 5 + 200)

    // Vega view.scenegraph().root is a SceneGroup item whose child plot container
    // is a SceneMark with marktype: "group" and role: "frame" / "scope".
    const runtimeRootGroup = {
      x: 0,
      y: 0,
      mark: { marktype: "group", role: "scope" },
      items: [{ ...sceneRoot, role: "frame" }],
    }
    const runtimePoints = extractScenegraphMarkPoints(runtimeRootGroup, { left: 100, top: 50, paddingLeft: 5, paddingTop: 5 })
    expect(runtimePoints).toHaveLength(2)
    expect(runtimePoints[1]?.tooltipFields).toEqual({ Route: "AX104", Trips: "37" })

    expect(extractVegaTooltipFields(undefined, { route: "AX104", trips: 37, _internal: "skip" })).toEqual({
      route: "AX104",
      trips: "37",
    })
    expect(formatChartPointLabel({ Route: "AX104", Trips: "37" })).toBe("Route: AX104, Trips: 37")

    expect(resolveNextChartPointIndex(-1, 6, "ArrowRight")).toBe(0)
    expect(resolveNextChartPointIndex(2, 6, "ArrowRight")).toBe(3)
    expect(resolveNextChartPointIndex(0, 6, "ArrowLeft")).toBe(5)
    expect(resolveNextChartPointIndex(3, 6, "Home")).toBe(0)
    expect(resolveNextChartPointIndex(1, 6, "End")).toBe(5)
  })

  test("CH-03: Diagram logical anchor restores right-pinned and centered pans across Expand and Escape", () => {
    // 1,258px wide diagram in 494px inspector panned fully right (scrollLeft = 764)
    const rightAnchor = captureDiagramScrollAnchor({
      scrollLeft: 764,
      scrollTop: 0,
      clientWidth: 494,
      clientHeight: 400,
      scrollWidth: 1258,
      scrollHeight: 400,
    })
    expect(rightAnchor.rightPinned).toBe(true)

    // Expanding to 1,119px keeps right edge pinned (139)
    expect(
      resolveDiagramResizeScroll({
        anchor: rightAnchor,
        clientWidth: 1119,
        clientHeight: 700,
        scrollWidth: 1258,
        scrollHeight: 400,
      }),
    ).toEqual({ left: 139, top: 0 })

    // Returning to 494px restores full right-hand branch (764) instead of clamping at 139
    expect(
      resolveDiagramResizeScroll({
        anchor: rightAnchor,
        clientWidth: 494,
        clientHeight: 400,
        scrollWidth: 1258,
        scrollHeight: 400,
      }),
    ).toEqual({ left: 764, top: 0 })

    // Non-edge mid-pan preserves visible center across widen and collapse
    const midAnchor = captureDiagramScrollAnchor({
      scrollLeft: 300,
      scrollTop: 0,
      clientWidth: 494,
      clientHeight: 400,
      scrollWidth: 1258,
      scrollHeight: 400,
    })
    expect(midAnchor.rightPinned).toBe(false)
    expect(
      resolveDiagramResizeScroll({
        anchor: midAnchor,
        clientWidth: 494,
        clientHeight: 400,
        scrollWidth: 1258,
        scrollHeight: 400,
      }),
    ).toEqual({ left: 300, top: 0 })
  })

  test("CH-04: CodeEditor caret preservation triggers reveal only when previously visible caret leaves viewport on resize", () => {
    expect(
      isViewportRangeVisible({ scrollTop: 500, clientHeight: 220, itemTop: 600, itemBottom: 620 }),
    ).toBe(true)
    expect(
      isViewportRangeVisible({ scrollTop: 500, clientHeight: 220, itemTop: 760, itemBottom: 780 }),
    ).toBe(false)

    // Collapsing expanded workspace (height 640 -> 220) pushes visible line 38 outside viewport -> reveal
    expect(
      shouldRevealCaretAfterResize({
        wasCaretVisible: true,
        isCaretVisibleNow: false,
        previousWidth: 1100,
        previousHeight: 640,
        nextWidth: 480,
        nextHeight: 220,
      }),
    ).toBe(true)

    // User intentionally scrolled away from caret before resize -> preserve scroll position
    expect(
      shouldRevealCaretAfterResize({
        wasCaretVisible: false,
        isCaretVisibleNow: false,
        previousWidth: 1100,
        previousHeight: 640,
        nextWidth: 480,
        nextHeight: 220,
      }),
    ).toBe(false)
  })

  test("CH-05: CSV cancel restores pre-edit horizontal offset while commit preserves current scroll", () => {
    expect(
      resolveTableCancelScrollLeft({
        action: "escape",
        preEditScrollLeft: 0,
        currentScrollLeft: 99,
      }),
    ).toBe(0)
    expect(
      resolveTableCancelScrollLeft({
        action: "enter",
        preEditScrollLeft: 0,
        currentScrollLeft: 99,
      }),
    ).toBe(99)
  })

  test("CH-06: Artifact Space displayed bytes reflect live UTF-8 local code draft over published size", () => {
    expect(
      resolveArtifactSpaceDisplayedBytes({
        publishedBytes: 1861,
        localDraftSource: undefined,
      }),
    ).toBe(1861)
    expect(
      resolveArtifactSpaceDisplayedBytes({
        publishedBytes: 1861,
        localDraftSource: "<h1>Atlas CH Updated</h1>\n",
      }),
    ).toBe(new TextEncoder().encode("<h1>Atlas CH Updated</h1>\n").byteLength)
    // Multibyte UTF-8 characters measure exact byte length, not UTF-16 code units
    expect(
      resolveArtifactSpaceDisplayedBytes({
        publishedBytes: 100,
        localDraftSource: "本地修改",
      }),
    ).toBe(12)
  })
})
