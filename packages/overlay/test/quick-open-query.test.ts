import { describe, expect, test } from "bun:test"
import {
  parseQuickOpenQuery,
  rankQuickOpenCandidates,
  splitHighlightSegments,
} from "../src/utils/quick-open-query"

describe("quick open query parser and ranker", () => {
  test("parses plain queries, :line, :line:col, #LlineCcol, active-file :line, and @symbol syntax", () => {
    expect(parseQuickOpenQuery("  RightDock.tsx  ")).toEqual({ mode: "file", pathQuery: "RightDock.tsx" })
    expect(parseQuickOpenQuery("src/main.tsx:420")).toEqual({ mode: "file", pathQuery: "src/main.tsx", line: 420 })
    expect(parseQuickOpenQuery("src/main.tsx:420:12")).toEqual({
      mode: "file",
      pathQuery: "src/main.tsx",
      line: 420,
      column: 12,
    })
    expect(parseQuickOpenQuery("packages/overlay/src/App.tsx#L88C5")).toEqual({
      mode: "file",
      pathQuery: "packages/overlay/src/App.tsx",
      line: 88,
      column: 5,
    })
    expect(parseQuickOpenQuery(":42")).toEqual({ mode: "line", pathQuery: "", line: 42 })
    expect(parseQuickOpenQuery(":42:8")).toEqual({ mode: "line", pathQuery: "", line: 42, column: 8 })
    expect(parseQuickOpenQuery("@renderPane")).toEqual({ mode: "symbol", pathQuery: "", symbolQuery: "renderPane" })
  })

  test("prioritizes open tabs on empty query and deduplicates workspace paths", () => {
    const candidates = rankQuickOpenCandidates({
      query: "",
      openTabs: [
        { tabID: "file:1", path: "src\\components\\RightDock.tsx", dirty: true },
      ],
      workspacePaths: [
        "src/components/",
        "src/components/RightDock.tsx",
        "src/components/App.tsx",
        "README.md",
      ],
    })

    expect(candidates).toEqual([
      {
        path: "src/components/RightDock.tsx",
        fileName: "RightDock.tsx",
        directory: "src/components",
        isOpen: true,
        isDirty: true,
        tabID: "file:1",
      },
      {
        path: "src/components/App.tsx",
        fileName: "App.tsx",
        directory: "src/components",
        isOpen: false,
        isDirty: false,
        tabID: undefined,
      },
      {
        path: "README.md",
        fileName: "README.md",
        directory: "",
        isOpen: false,
        isDirty: false,
        tabID: undefined,
      },
    ])
  })

  test("fuzzy ranks matching files and boosts already-open matches", () => {
    const candidates = rankQuickOpenCandidates({
      query: "rdock",
      openTabs: [{ tabID: "file:2", path: "src/components/RightDock.tsx", dirty: false }],
      workspacePaths: [
        "src/components/RightDock.tsx",
        "src/store/right-dock.ts",
        "src/components/App.tsx",
      ],
    })

    expect(candidates[0]?.path).toBe("src/components/RightDock.tsx")
    expect(candidates[0]?.isOpen).toBe(true)
    expect(candidates[0]?.fileNameMatchIndexes?.length).toBeGreaterThan(0)
    expect(candidates.map((item) => item.path)).toContain("src/store/right-dock.ts")
  })

  test("orders open tabs by MRU recency and splits matched character highlight segments", () => {
    const candidates = rankQuickOpenCandidates({
      query: "",
      openTabs: [
        { tabID: "file:a", path: "src/a.ts", dirty: false },
        { tabID: "file:b", path: "src/b.ts", dirty: false },
        { tabID: "file:c", path: "src/c.ts", dirty: false },
      ],
      recentTabIDs: ["file:c", "file:a"],
      workspacePaths: [],
    })
    expect(candidates.map((item) => item.path)).toEqual(["src/c.ts", "src/a.ts", "src/b.ts"])

    expect(splitHighlightSegments("RightDock.tsx", [0, 5, 6, 7, 8])).toEqual([
      { text: "R", matched: true },
      { text: "ight", matched: false },
      { text: "Dock", matched: true },
      { text: ".tsx", matched: false },
    ])
  })
})
