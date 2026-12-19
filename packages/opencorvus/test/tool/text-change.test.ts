import { expect, test } from "bun:test"
import { applyPatch, diffLines } from "diff"
import { toolTextEvidence } from "@opencorvus-ai/transport-protocol"
import { formattingFeedback, MAX_INLINE_DIFF_CHARS, toolTextChange } from "../../src/tool/text-change"
import { Patch } from "../../src/patch"

const padding = "x".repeat(MAX_INLINE_DIFF_CHARS) + "\n"

test("large disjoint replacements preserve context, logical counts and replayable formatter output", () => {
  const rows = (tag: string) => Array.from({ length: 2000 }, (_, i) => JSON.stringify({ id: i, photo: tag })).join("\n")
  for (const suffix of ["", "\n", "\nend"]) {
    const old = "heading\n" + rows("宽.jpg") + suffix
    const next = "heading\n" + rows("新.jpg") + suffix
    const { comparison, diff } = toolTextChange("ledger", old, next)
    expect(comparison).toMatchObject({ additions: 2000, deletions: 2000, before: old, after: next })
    expect(applyPatch(old, diff)).toBe(next)
    expect(applyPatch(old, formattingFeedback("ledger", old, next))).toBe(next)
  }
})

test("pure insertion and deletion inside identical context retain their correct patch offsets", () => {
  const middle = "a\n".repeat(720)
  for (const prefix of ["", "same\n".repeat(17)]) {
    for (const suffix of ["", "closing"]) {
      const old = prefix + suffix
      const next = prefix + middle + suffix
      expect(applyPatch(old, toolTextChange("book", old, next).diff)).toBe(next)
      expect(applyPatch(next, toolTextChange("book", next, old).diff)).toBe(old)
    }
  }
})

test("scattered rewrites preserve the two full versions and a replayable formatter transformation", () => {
  const a = "initial\nshared\n".repeat(600)
  const b = "revised\nshared\n".repeat(600)
  expect(toolTextChange("ledger", a, b).comparison).toEqual({
    comparisonKind: "text", before: a, after: b, additions: null, deletions: null,
  })
  expect(applyPatch(a, formattingFeedback("ledger", a, b))).toBe(b)
})

test("preflight derives the CRLF replacement without changing the surrounding lines", () => {
  expect(Patch.deriveNewContentsFromContent("x", "first\r\nold\r\nlast\r\n", [
    { old_lines: ["old"], new_lines: ["new", "detail"] },
  ])).toBe("first\r\nnew\r\ndetail\r\nlast\r\n")
})

test("exact whole-line trimming agrees with full changes across inserts, deletions, repeated lines and line endings", () => {
  const versions = ["", "a", "a\n", "a\na\n", "\n", "\r\n", "a\r\n", "a\n🙂\na", "a\n\nb\n"]
  for (const old of versions) for (const next of versions) {
    const before = old + "尾\n"
    const after = next + "尾\n"
    let additions = 0, deletions = 0
    for (const change of diffLines(before, after)) {
      if (change.added) additions += change.count!
      if (change.removed) deletions += change.count!
    }
    const { comparison } = toolTextChange("report", padding + before, padding + after)
    expect(comparison).toMatchObject({ additions, deletions })
  }
})

test("a trailing newline closes a record and a blank final record counts once", () => {
  const text = padding + "第一行\n\n"
  expect(toolTextChange("a", "", text).comparison).toMatchObject({
    additions: 3, deletions: 0, excerpt: { firstLine: 1, beforeLines: 0, afterLines: 3 },
  })
  expect(toolTextChange("a", text, "").comparison).toMatchObject({
    additions: 0, deletions: 3, excerpt: { firstLine: 1, beforeLines: 3, afterLines: 0 },
  })
})

test("a change deep in a long line retains both values and absolute line identity", () => {
  const stem = "first\n" + "a".repeat(MAX_INLINE_DIFF_CHARS)
  const { comparison } = toolTextChange("data.json", stem + "甲\n", stem + "乙\n")
  expect(comparison).toMatchObject({
    additions: 1, deletions: 1,
    excerpt: { firstLine: 2, before: expect.stringContaining("甲"), after: expect.stringContaining("乙") },
  })
  expect(JSON.stringify(comparison).length).toBeLessThan(3000)
})

test("an excerpt clipped inside two supplementary characters preserves the original text between them", () => {
  const left = "m".repeat(511)
  const right = "e".repeat(510)
  const version = (value: string) => "a".repeat(MAX_INLINE_DIFF_CHARS) + "🙂" + left + value + right + "🙂tail"
  const { comparison } = toolTextChange("one", version("甲"), version("乙"))
  expect(comparison).toMatchObject({
    excerpt: { before: "…" + left + "甲" + right + "…", after: "…" + left + "乙" + right + "…" },
  })
})

test("a broad rewrite records unknown deltas and the totals on both sides", () => {
  const { comparison } = toolTextChange("ledger", "a\n".repeat(80000), "b\n".repeat(90000))
  expect(comparison).toMatchObject({
    additions: null, deletions: null,
    excerpt: { firstLine: 1, beforeLines: 80000, afterLines: 90000 },
  })
})

test("empty full versions carry explicit text evidence", () => {
  const { comparison } = toolTextChange("new.txt", "", "")
  expect(toolTextEvidence({ ...comparison, status: "modified" })).toEqual({ kind: "text", before: "", after: "" })
})

test("strict patch errors identify the original file and line including heredoc wrappers", () => {
  for (const [section, line] of [
    ["*** Update File: a.txt\nbad", 5], ["*** Update File: a.txt\n@@\n!bad", 6],
    ["*** Update File: a.txt", 4], ["*** Add File: a.txt\ninvalid", 5],
    ["*** Delete File: a.txt\n*** Unknown: b.txt", 5],
  ] as const) {
    expect(() => Patch.parsePatch(`\n<<'PATCH'\n*** Begin Patch\n${section}\n*** End Patch\nPATCH`))
      .toThrow(`line ${line} (a.txt)`)
  }
})

test("anchored insertions preserve mixed terminators, blank tail records and pure moves", () => {
  const derive = (text: string, body: string) => {
    const { hunks } = Patch.parsePatch(`*** Begin Patch\n*** Update File: a.txt\n${body}\n*** End Patch`)
    if (hunks[0]?.type !== "update") throw new Error("Expected update")
    return Patch.deriveNewContentsFromContent("a.txt", text, hunks[0].chunks)
  }
  expect(derive("start\r\nanchor\nend\n\n\n", "@@ anchor\n+new")).toBe("start\r\nanchor\nnew\nend\n\n\n")
  expect(derive("a\r\nb\nc\r\n\n", "@@\n-b\n+x")).toBe("a\r\nx\nc\r\n\n")
  expect(derive("a\nb\r\nc\nd\r\n", "@@\n+x\n a\n b\n-c\n+y\n d")).toBe("x\na\nb\r\ny\r\nd\r\n")
  expect(derive("a\n\n", "@@\n+end")).toBe("a\n\nend\n")
  expect(derive("first\r\nlast", "*** Move to: b.txt")).toBe("first\r\nlast")
})
