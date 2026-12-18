import { describe, expect, test } from "bun:test"
import {
  groupWorkspaceSearchMatches,
  highlightLineSegments,
  utf8ByteOffsetToCodeUnitIndex,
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
})
