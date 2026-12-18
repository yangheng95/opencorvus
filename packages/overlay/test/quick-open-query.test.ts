import { describe, expect, test } from "bun:test"
import { parseQuickOpenQuery, rankQuickOpenCandidates } from "../src/utils/quick-open-query"

describe("quick open query parser and ranker", () => {
  test("parses plain queries, :line, :line:col, and #LlineCcol syntax", () => {
    expect(parseQuickOpenQuery("  RightDock.tsx  ")).toEqual({ pathQuery: "RightDock.tsx" })
    expect(parseQuickOpenQuery("src/main.tsx:420")).toEqual({ pathQuery: "src/main.tsx", line: 420 })
    expect(parseQuickOpenQuery("src/main.tsx:420:12")).toEqual({ pathQuery: "src/main.tsx", line: 420, column: 12 })
    expect(parseQuickOpenQuery("packages/overlay/src/App.tsx#L88C5")).toEqual({
      pathQuery: "packages/overlay/src/App.tsx",
      line: 88,
      column: 5,
    })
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
    expect(candidates.map((item) => item.path)).toContain("src/store/right-dock.ts")
  })
})
