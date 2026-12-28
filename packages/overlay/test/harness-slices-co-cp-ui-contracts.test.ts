import { describe, expect, test } from "bun:test"
import { buildChartArtifactExports } from "../src/components/interactive-artifact/chart-exports"
import { mermaidThemeCSS } from "../src/components/interactive-artifact/diagram-theme"
import {
  readableNetworkLabelFontSize,
  selectedNetworkNodeStyle,
} from "../src/components/interactive-artifact/network-style"
import { handleProviderRowEscape } from "../src/components/settings/inline-form-escape"
import { resolveTableAncestorRevealTop } from "../src/utils/table-navigation"

describe("Slices CO-CP pure UI contract remediation", () => {
  test("CP-01: buildChartArtifactExports streams direct PNG Blobs at 2x scale without data-URL parsing", async () => {
    const requestedScales: number[] = []
    const pngSignature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
    const exports = buildChartArtifactExports(
      {
        renderer: "chart@1",
        title: "Atlas tide",
        spec: { mark: "line", encoding: { x: { field: "hour" }, y: { field: "tide" } } },
        data: [{ hour: "00:00", tide: 1.4 }],
      },
      {
        toPngBlob: async (scaleFactor) => {
          if (scaleFactor !== undefined) requestedScales.push(scaleFactor)
          return new Blob([pngSignature], { type: "image/png" })
        },
        toSVG: async () => "<svg />",
      },
    )
    const pngExport = exports[0]!
    expect(pngExport.filename).toBe("Atlas tide.png")
    expect("blob" in pngExport).toBe(true)
    if ("blob" in pngExport) {
      const blob = await pngExport.blob()
      expect(requestedScales).toEqual([2])
      expect(blob.type).toBe("image/png")
      expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(Array.from(pngSignature))
    }
  })

  test("CP-02 & CP-08: readableNetworkLabelFontSize scales zoomed-out labels and selectedNetworkNodeStyle draws a concentric surface-separated outline", () => {
    expect(readableNetworkLabelFontSize(1)).toBe(12)
    expect(readableNetworkLabelFontSize(0.65)).toBe(17)
    expect(readableNetworkLabelFontSize(0.2)).toBe(36)

    const darkSelection = selectedNetworkNodeStyle({
      surface: "#181a1f",
      textStrong: "#f8fafc",
    })
    expect(darkSelection).toEqual({
      "border-width": 3,
      "border-color": "#181a1f",
      "outline-width": 3,
      "outline-color": "#f8fafc",
      "outline-offset": 3,
    })
  })

  test("CP-04: handleProviderRowEscape collapses expanded provider controls, stops propagation, and returns focus to search or configure", () => {
    let prevented = false
    let stopped = false
    let collapsed = false
    let returnedToSearch = false
    let returnedToConfigure = false

    const handledWithSearch = handleProviderRowEscape(
      {
        key: "Escape",
        defaultPrevented: false,
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {
          stopped = true
        },
      },
      {
        expanded: true,
        collapse: () => {
          collapsed = true
        },
        returnToSearch: () => {
          returnedToSearch = true
          return true
        },
        returnToConfigure: () => {
          returnedToConfigure = true
          return true
        },
      },
    )
    expect(handledWithSearch).toBe(true)
    expect(prevented).toBe(true)
    expect(stopped).toBe(true)
    expect(collapsed).toBe(true)
    expect(returnedToSearch).toBe(true)
    expect(returnedToConfigure).toBe(false)

    // Without active search, focus falls back to the row's Configure toggle
    let configuredAfterCollapse = false
    const handledWithoutSearch = handleProviderRowEscape(
      {
        key: "Escape",
        defaultPrevented: false,
        preventDefault: () => {},
        stopPropagation: () => {},
      },
      {
        expanded: true,
        collapse: () => {},
        returnToSearch: () => false,
        returnToConfigure: () => {
          configuredAfterCollapse = true
          return true
        },
      },
    )
    expect(handledWithoutSearch).toBe(true)
    expect(configuredAfterCollapse).toBe(true)

    // Open popup inside row keeps Escape ownership for the popup
    const handledWithPopup = handleProviderRowEscape(
      {
        key: "Escape",
        defaultPrevented: false,
        target: { closest: () => ({}) },
        preventDefault: () => {},
        stopPropagation: () => {},
      },
      {
        expanded: true,
        collapse: () => {},
        returnToSearch: () => true,
        returnToConfigure: () => true,
      },
    )
    expect(handledWithPopup).toBe(false)
  })

  test("CP-03: resolveTableAncestorRevealTop snaps scrolled split table panes back to header and first row while preserving tall pane offsets", () => {
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 140, regionOffsetTop: 84.6 })).toBe(84)
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 0, regionOffsetTop: 84 })).toBe(0)
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 40, regionOffsetTop: 84 })).toBe(40)
  })

  test("CP-06: mermaidThemeCSS generates opaque surface-matched edge-label backing CSS", () => {
    const css = mermaidThemeCSS("#1b1d22")
    expect(css).toContain(".edgeLabel rect")
    expect(css).toContain("fill: #1b1d22 !important")
    expect(css).toContain("opacity: 1 !important")
  })
})
