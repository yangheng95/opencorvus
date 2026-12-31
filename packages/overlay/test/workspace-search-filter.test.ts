import { describe, expect, test } from "bun:test"
import { type WorkspaceSearchFileGroup } from "../src/services/workspace-search"
import { isGlobalMemoryDraftDirty } from "../src/services/project-memory"
import {
  excludedLinesForFile,
  filterWorkspaceSearchGroups,
  formatWorkspaceSearchResultsForCopy,
  retainDismissedSearchRows,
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
    const dismissedMatch = new Set([searchMatchKey("src/a.ts", 2, "C:/repo")])
    const afterSingleDismiss = filterWorkspaceSearchGroups(groups, {
      directory: "C:/repo",
      dismissedFiles: new Set(),
      dismissedMatchKeys: dismissedMatch,
    })
    expect(afterSingleDismiss[0]?.matches.map((m) => m.lineNumber)).toEqual([5])
    expect(afterSingleDismiss).toHaveLength(2)

    const openOnly = filterWorkspaceSearchGroups(groups, {
      directory: "C:/repo",
      dismissedFiles: new Set(),
      dismissedMatchKeys: new Set(),
      openEditorPaths: ["src\\b.ts"],
      openEditorsOnly: true,
    })
    expect(openOnly.map((g) => g.path)).toEqual(["src/b.ts"])
  })

  test("a refreshed replacement scope keeps an unchanged exclusion and exposes new content at a dismissed position", () => {
    const directory = "C:/repo"
    const [first, second] = groups
    const excluded = first!.matches[1]!
    const changed = { ...second!.matches[0]!, lineText: "export const foo = 7" }
    const refreshed = [{ ...first!, matches: [excluded] }, { ...second!, matches: [changed] }]
    const dismissed = new Map([
      [searchMatchKey("src\\a.ts", 5, directory), excluded.lineText],
      [searchMatchKey("src/b.ts", 1, directory), second!.matches[0]!.lineText],
    ])
    const retained = retainDismissedSearchRows(dismissed, refreshed, directory)
    const dismissedMatchKeys = new Set(retained.keys())
    expect(excludedLinesForFile("src/a.ts", dismissedMatchKeys, directory)).toEqual(new Set([5]))
    expect(filterWorkspaceSearchGroups(refreshed, { directory, dismissedFiles: new Set(), dismissedMatchKeys }))
      .toEqual([refreshed[1]!])
  })

  test("POSIX editor filtering and excluded rows preserve literal backslashes", () => {
    const directory = "/repo"
    const path = "src\\a.ts"
    const inputs = [groups[0]!, { ...groups[0]!, path, matches: groups[0]!.matches.map((row) => ({ ...row, path })) }]
    const dismissedMatchKeys = new Set([searchMatchKey(path, 2, directory), searchMatchKey("src/a.ts", 5, directory)])
    const visible = filterWorkspaceSearchGroups(inputs, {
      directory, dismissedFiles: new Set(), dismissedMatchKeys, openEditorsOnly: true, openEditorPaths: [path],
    })
    expect(visible.map((item) => [item.path, item.matches.map((row) => row.lineNumber)])).toEqual([[path, [5]]])
    expect(excludedLinesForFile(path, dismissedMatchKeys, directory)).toEqual(new Set([2]))
    expect(excludedLinesForFile("src/a.ts", dismissedMatchKeys, directory)).toEqual(new Set([5]))
  })

  test("formats visible results for clipboard copy", () => {
    expect(formatWorkspaceSearchResultsForCopy(groups)).toBe(
      [
        "src/a.ts:2: const alpha = foo",
        "src/a.ts:5: return foo + 1",
        "src/b.ts:1: export const foo = 2",
      ].join("\n"),
    )
  })

  test("validateWorkspaceSearchRegex catches malformed regexes and permits valid ripgrep flags", () => {
    expect(validateWorkspaceSearchRegex("[unclosed", false)).toBeNull()
    expect(validateWorkspaceSearchRegex("   ", true)).toBeNull()
    expect(validateWorkspaceSearchRegex("export\\s+function", true)).toBeNull()
    expect(validateWorkspaceSearchRegex("(?i)export\\s+(?m:^foo)", true)).toBeNull()
    expect(validateWorkspaceSearchRegex("\\p{L}+", true)).toBeNull()
    expect(validateWorkspaceSearchRegex("[unclosed", true)).toBeString()
    expect(validateWorkspaceSearchRegex("(unclosed", true)).toBeString()
    expect(validateWorkspaceSearchRegex("*leading-quantifier", true)).toBeString()
  })

  test("isGlobalMemoryDraftDirty ignores unchanged and blank whitespace-only edits", () => {
    expect(isGlobalMemoryDraftDirty("", "")).toBe(false)
    expect(isGlobalMemoryDraftDirty("   \n\t  ", "")).toBe(false)
    expect(isGlobalMemoryDraftDirty("- Rule 1", "")).toBe(true)
    expect(isGlobalMemoryDraftDirty("- Rule 1", "- Rule 1")).toBe(false)
    expect(isGlobalMemoryDraftDirty("- Rule 1\n- Rule 2", "- Rule 1")).toBe(true)
    expect(isGlobalMemoryDraftDirty("", "- Rule 1")).toBe(true)
  })
})
