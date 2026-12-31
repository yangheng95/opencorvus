import { describe, expect, test } from "bun:test"
import { buildChartArtifactExports } from "../src/components/interactive-artifact/chart-exports"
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

  test("CP-03: resolveTableAncestorRevealTop snaps scrolled split table panes back to header and first row while preserving tall pane offsets", () => {
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 140, regionOffsetTop: 84.6 })).toBe(84)
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 0, regionOffsetTop: 84 })).toBe(0)
    expect(resolveTableAncestorRevealTop({ outerScrollTop: 40, regionOffsetTop: 84 })).toBe(40)
  })
})
