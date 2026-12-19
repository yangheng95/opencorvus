import { expect, test } from "bun:test"
import { compareLineEndings, comparisonParts, textComparisonCounts } from "../src/utils/text-comparison"

test("complete disjoint blocks have exact statistics and preserve matching lines on both ends", () => {
  const before = "head\n" + "A\n".repeat(2000) + "tail"
  const after = "head\n" + "B\n".repeat(2100) + "tail"
  expect(textComparisonCounts(before, after)).toEqual({ additions: 2100, deletions: 2000 })
  const parts = comparisonParts(before, after)!
  expect(parts.map(part => part.count)).toEqual([1, 2000, 2100, 1])
  expect(parts.filter(part => !part.added).map(part => part.value).join("")).toBe(before)
  expect(parts.filter(part => !part.removed).map(part => part.value).join("")).toBe(after)
})

test("overlapping scattered replacements report unknown deltas beyond the alignment budget", () => {
  expect(textComparisonCounts("a\nkeep\n".repeat(600), "b\nkeep\n".repeat(600)))
    .toEqual({ additions: null, deletions: null })
})

test("groups consecutive lines with the same ending change", () => {
  const before = "Manifest\nPallets: 12\nReceived\n"
  const after = "Manifest\r\nPallets: 12\r\nReceived\r\n"

  expect(compareLineEndings(before, after)).toEqual([
    { firstLine: 1, lastLine: 3, before: "\n", after: "\r\n" },
  ])
  expect(textComparisonCounts(before, after)).toEqual({ additions: 3, deletions: 3 })
})

test("reports exact affected lines when separator formats are mixed", () => {
  expect(compareLineEndings("A\r\nB\nC\rD\n", "A\rB\nC\r\nD")).toEqual([
    { firstLine: 1, lastLine: 1, before: "\r\n", after: "\r" },
    { firstLine: 3, lastLine: 3, before: "\r", after: "\r\n" },
    { firstLine: 4, lastLine: 4, before: "\n", after: null },
  ])
})

test("reports an added ending on the same last line", () => {
  expect(compareLineEndings("Checklist\nEnd", "Checklist\nEnd\n")).toEqual([
    { firstLine: 2, lastLine: 2, before: null, after: "\n" },
  ])
})

test("ranges consume actual mixed separators, including a bare CR and an unterminated last line", () => {
  const before = "a\r\nold\rb\nend", after = "a\r\nnew\r\nb\nend"
  const parts = comparisonParts(before, after)!
  expect(parts[1].left).toEqual({ from: 3, to: 7, line: 2, count: 1, text: "old\r" })
  expect(parts[2].right).toEqual({ from: 3, to: 8, line: 2, count: 1, text: "new\r\n" })
  expect(parts.at(-1)!.left).toEqual({ from: 7, to: 12, line: 3, count: 2, text: "b\nend" })
  expect(parts.at(-1)!.right).toEqual({ from: 8, to: 13, line: 3, count: 2, text: "b\nend" })
})

test("whitespace alignment keeps independent source offsets", () => {
  const parts = comparisonParts("  a\nold", "a\nnew", { ignoreWhitespace: true })!
  expect(parts[0].left.text).toBe("  a\n")
  expect(parts[0].right.text).toBe("a\n")
  expect([parts[1].left.from, parts[2].right.from]).toEqual([4, 2])
})
