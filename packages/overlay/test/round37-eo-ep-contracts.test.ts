import { describe, expect, test } from "bun:test"
import { resolveTerminalTheme } from "../src/services/theme"
import { disambiguatedProjectLabel } from "../src/utils/project-directory"
import { matchesArtifactTableCell } from "../src/services/artifact-table"
import { selectUsageAxisTickIndices } from "../src/components/settings/usage-axis-ticks"

describe("Round 37 Wave 192 pure logic contracts (EO-07, EO-11, EO-12, EP-07, EP-11)", () => {
  test("EP-11: light terminal ANSI palette provides distinct chromatic normal and bright pairs", () => {
    const light = resolveTerminalTheme({
      scheme: "light",
      color: (token) => {
        if (token === "--surface-inset") return "#f4f4f6"
        if (token === "--text") return "#18181b"
        if (token === "--accent") return "#1a42b8"
        return "rgba(26, 66, 184, 0.2)"
      },
    })
    const pairs = [
      [light.red, light.brightRed],
      [light.green, light.brightGreen],
      [light.yellow, light.brightYellow],
      [light.blue, light.brightBlue],
      [light.magenta, light.brightMagenta],
      [light.cyan, light.brightCyan],
      [light.black, light.brightBlack],
      [light.white, light.brightWhite],
    ] as const
    for (const [normal, bright] of pairs) {
      expect(normal.toLowerCase()).not.toBe(bright.toLowerCase())
    }
    expect(new Set(pairs.flat().map((hex) => hex.toLowerCase())).size).toBe(16)
  })

  test("EO-07 / EO-11: disambiguatedProjectLabel separates colliding atlas roots using shortest distinct parent hint", () => {
    const projects = [
      { directory: "C:\\work\\north\\atlas" },
      { directory: "C:\\work\\south\\atlas" },
      { directory: "C:\\work\\harbor" },
    ]
    const north = disambiguatedProjectLabel({
      directory: "C:\\work\\north\\atlas",
      projects,
      unknownName: "Unknown",
      implicitProjectName: "Workspace",
    })
    const south = disambiguatedProjectLabel({
      directory: "C:\\work\\south\\atlas",
      projects,
      unknownName: "Unknown",
      implicitProjectName: "Workspace",
    })
    const harbor = disambiguatedProjectLabel({
      directory: "C:\\work\\harbor",
      projects,
      unknownName: "Unknown",
      implicitProjectName: "Workspace",
    })
    expect(north).toBe("atlas · north")
    expect(south).toBe("atlas · south")
    expect(harbor).toBe("harbor")
  })

  test("EO-12: selectUsageAxisTickIndices binds axis labels inside visible horizontal scroll span with inward edge alignment", () => {
    const homeWindow = selectUsageAxisTickIndices({
      total: 24,
      firstVisible: 0,
      lastVisible: 8,
    })
    expect(homeWindow.map((tick) => tick.index)).toEqual([0, 3, 5, 8])
    expect(homeWindow[0]?.align).toBe("start")
    expect(homeWindow.at(-1)?.align).toBe("end")

    const endWindow = selectUsageAxisTickIndices({
      total: 24,
      firstVisible: 15,
      lastVisible: 23,
    })
    expect(endWindow.map((tick) => tick.index)).toEqual([15, 18, 20, 23])
    expect(endWindow[0]?.align).toBe("start")
    expect(endWindow.at(-1)?.align).toBe("end")

    const narrowWindow = selectUsageAxisTickIndices({
      total: 24,
      firstVisible: 18,
      lastVisible: 23,
      maxTicks: 3,
    })
    expect(narrowWindow.map((tick) => tick.index)).toEqual([18, 21, 23])
    expect(narrowWindow[0]?.align).toBe("start")
    expect(narrowWindow[1]?.align).toBe("center")
    expect(narrowWindow[2]?.align).toBe("end")
  })

  test("EP-07: matchesArtifactTableCell detects multiline third-line matches using shared search terms", () => {
    const multiline = "北岸, 信号稳定\n第二行备注\n需要复核确认"
    expect(matchesArtifactTableCell("复核", multiline, multiline)).toBe(true)
    expect(matchesArtifactTableCell("北岸 复核", multiline, multiline)).toBe(true)
    expect(matchesArtifactTableCell("南岸", multiline, multiline)).toBe(false)
    expect(matchesArtifactTableCell("   ", multiline, multiline)).toBe(false)
  })
})
