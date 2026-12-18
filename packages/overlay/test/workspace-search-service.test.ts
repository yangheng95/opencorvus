import { describe, expect, test } from "bun:test"
import {
  applyPreserveCase,
  buildWorkspaceSearchGlobParam,
  computeWorkspaceTextReplacement,
  consumeWorkspaceSearchRequest,
  groupWorkspaceSearchMatches,
  highlightLineSegments,
  requestWorkspaceSearch,
  splitBraceAwareGlobs,
  utf8ByteOffsetToCodeUnitIndex,
  workspaceSearchRequest,
} from "../src/services/workspace-search"

describe("workspace search service", () => {
  test("converts UTF-8 byte offsets accurately across ASCII, CJK, and emoji characters", () => {
    const line = "你好 😀 needle 结束"
    const needleIndex = line.indexOf("needle")
    const needleStartBytes = new TextEncoder().encode(line.slice(0, needleIndex)).length
    const needleEndBytes = needleStartBytes + "needle".length

    expect(utf8ByteOffsetToCodeUnitIndex(line, needleStartBytes)).toBe(needleIndex)
    expect(utf8ByteOffsetToCodeUnitIndex(line, needleEndBytes)).toBe(needleIndex + "needle".length)

    const segments = highlightLineSegments(line + "\n", [
      { startByte: needleStartBytes, endByte: needleEndBytes, text: "needle" },
    ])
    expect(segments).toEqual([
      { text: "你好 😀 ", matched: false },
      { text: "needle", matched: true },
      { text: " 结束", matched: false },
    ])
  })

  test("groups raw matches by normalized file path and detects limit truncation", () => {
    const raw = [
      {
        path: { text: "src\\app.ts" },
        lines: { text: "const alpha = 1\n" },
        line_number: 3,
        absolute_offset: 20,
        submatches: [{ match: { text: "alpha" }, start: 6, end: 11 }],
      },
      {
        path: { text: "src/app.ts" },
        lines: { text: "return alpha + 1\n" },
        line_number: 9,
        absolute_offset: 80,
        submatches: [{ match: { text: "alpha" }, start: 7, end: 12 }],
      },
      {
        path: { text: "README.md" },
        lines: { text: "alpha overview\n" },
        line_number: 1,
        absolute_offset: 0,
        submatches: [{ match: { text: "alpha" }, start: 0, end: 5 }],
      },
    ]

    const bounded = groupWorkspaceSearchMatches(raw, 2)
    expect(bounded.truncated).toBe(true)
    expect(bounded.totalMatches).toBe(2)
    expect(bounded.fileCount).toBe(1)
    expect(bounded.groups[0]).toMatchObject({
      path: "src/app.ts",
      fileName: "app.ts",
      directory: "src",
    })
    expect(bounded.groups[0]?.matches.map((m) => [m.lineNumber, m.firstColumn])).toEqual([
      [3, 7],
      [9, 8],
    ])

    const full = groupWorkspaceSearchMatches(raw, 10)
    expect(full.truncated).toBe(false)
    expect(full.fileCount).toBe(2)
    expect(full.groups[1]).toMatchObject({ path: "README.md", fileName: "README.md", directory: "" })
  })

  test("splits brace-aware globs and combines include/exclude filters with negation prefixes", () => {
    expect(splitBraceAwareGlobs("src/**/*.{ts,tsx}, !dist/**")).toEqual(["src/**/*.{ts,tsx}", "!dist/**"])
    expect(buildWorkspaceSearchGlobParam("src/**/*.{ts,tsx}", "node_modules/**, !*.snap")).toBe(
      "src/**/*.{ts,tsx},!node_modules/**,!*.snap",
    )
  })

  test("computes literal, whole-word, and regex capture replacements and inline preview segments", () => {
    const literalWholeWord = computeWorkspaceTextReplacement({
      content: "const foo = foobar + foo\n",
      pattern: "foo",
      replacement: "$bar",
      caseSensitive: true,
      regex: false,
      wholeWord: true,
    })
    expect(literalWholeWord).toEqual({
      nextContent: "const $bar = foobar + $bar\n",
      replacementCount: 2,
    })

    const regexReplace = computeWorkspaceTextReplacement({
      content: "item_1 and item_22",
      pattern: "item_(\\d+)",
      replacement: "entry-$1",
      caseSensitive: false,
      regex: true,
      wholeWord: false,
    })
    expect(regexReplace).toEqual({
      nextContent: "entry-1 and entry-22",
      replacementCount: 2,
    })

    const preview = highlightLineSegments(
      "item_42 done\n",
      [{ startByte: 0, endByte: 7, text: "item_42" }],
      {
        replacement: "entry-$1",
        regex: true,
        pattern: "item_(\\d+)",
        caseSensitive: false,
        wholeWord: false,
      },
    )
    expect(preview).toEqual([
      { text: "item_42", matched: true, replacement: "entry-42" },
      { text: " done", matched: false },
    ])
  })

  test("publishes and consumes external workspace search requests", () => {
    requestWorkspaceSearch({ directory: "/repo/demo", includeGlob: "src/**" })
    const req = workspaceSearchRequest()
    expect(req).toMatchObject({ directory: "/repo/demo", includeGlob: "src/**" })
    consumeWorkspaceSearchRequest(req!)
    expect(workspaceSearchRequest()).toBeUndefined()
  })

  test("preserves UPPER, lower, and Title casing during replacement", () => {
    expect(applyPreserveCase("USER", "account")).toBe("ACCOUNT")
    expect(applyPreserveCase("user", "ACCOUNT")).toBe("account")
    expect(applyPreserveCase("User", "account")).toBe("Account")
    expect(applyPreserveCase("uSeR", "account")).toBe("account")

    const replaced = computeWorkspaceTextReplacement({
      content: "USER, User, user",
      pattern: "user",
      replacement: "account",
      caseSensitive: false,
      regex: false,
      preserveCase: true,
    })
    expect(replaced).toEqual({
      nextContent: "ACCOUNT, Account, account",
      replacementCount: 3,
    })
  })
})
