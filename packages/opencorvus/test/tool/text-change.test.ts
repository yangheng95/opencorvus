import { expect, test } from "bun:test"
import { diffLines } from "diff"
import { toolTextEvidence } from "@opencorvus-ai/transport-protocol"
import { MAX_INLINE_DIFF_CHARS, toolTextChange } from "../../src/tool/text-change"

const padding = "x".repeat(MAX_INLINE_DIFF_CHARS) + "\n"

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
