import { describe, expect, test } from "bun:test"
import { computeWorkspaceTextReplacement, type WorkspaceSearchFileGroup } from "../src/services/workspace-search"
import {
  excludedLinesForFile,
  filterWorkspaceSearchGroups,
  formatWorkspaceSearchResultsForCopy,
  searchMatchKey,
  validateWorkspaceSearchRegex,
} from "../src/utils/workspace-search-filter"

describe("workspace-search-filter", () => {
  const groups: WorkspaceSearchFileGroup[] = [
    {
      path: "src/a.ts",
      fileName: "a.ts",
      directory: "src",
      matches: [
        { path: "src/a.ts", lineNumber: 2, lineText: "const alpha = foo", submatches: [], firstColumn: 15 },
        { path: "src/a.ts", lineNumber: 5, lineText: "return foo + 1", submatches: [], firstColumn: 8 },
      ],
    },
    {
      path: "src/b.ts",
      fileName: "b.ts",
      directory: "src",
      matches: [
        { path: "src/b.ts", lineNumber: 1, lineText: "export const foo = 2", submatches: [], firstColumn: 14 },
      ],
    },
  ]

  test("filters dismissed individual matches, files, and open editors only", () => {
    const dismissedMatch = new Set([searchMatchKey("src/a.ts", 2)])
    const afterSingleDismiss = filterWorkspaceSearchGroups(groups, {
      dismissedFiles: new Set(),
      dismissedMatchKeys: dismissedMatch,
    })
    expect(afterSingleDismiss[0]?.matches.map((m) => m.lineNumber)).toEqual([5])
    expect(afterSingleDismiss).toHaveLength(2)

    const openOnly = filterWorkspaceSearchGroups(groups, {
      dismissedFiles: new Set(),
      dismissedMatchKeys: new Set(),
      openEditorPaths: ["src\\b.ts"],
      openEditorsOnly: true,
    })
    expect(openOnly.map((g) => g.path)).toEqual(["src/b.ts"])
  })

  test("skips excluded lines during workspace replacement while preserving CRLF line endings", () => {
    const content = "line1 foo\r\nline2 foo\r\nline3 foo\r\n"
    const excluded = excludedLinesForFile("src/a.ts", new Set([searchMatchKey("src/a.ts", 2)]))
    expect(excluded).toEqual(new Set([2]))

    const result = computeWorkspaceTextReplacement({
      content,
      pattern: "foo",
      replacement: "bar",
      caseSensitive: true,
      regex: false,
      excludedLines: excluded,
    })
    expect(result.replacementCount).toBe(2)
    expect(result.nextContent).toBe("line1 bar\r\nline2 foo\r\nline3 bar\r\n")
  })

  test("validates regex patterns and formats visible results for clipboard copy", () => {
    expect(validateWorkspaceSearchRegex("foo(", false)).toBeNull()
    expect(validateWorkspaceSearchRegex("foo\\d+", true)).toBeNull()
    const regexErr = validateWorkspaceSearchRegex("foo(", true)
    expect(regexErr).toBeString()
    expect(regexErr?.startsWith("Invalid regular expression:")).toBe(false)

    expect(formatWorkspaceSearchResultsForCopy(groups)).toBe(
      [
        "src/a.ts:2: const alpha = foo",
        "src/a.ts:5: return foo + 1",
        "src/b.ts:1: export const foo = 2",
      ].join("\n"),
    )
  })
})
