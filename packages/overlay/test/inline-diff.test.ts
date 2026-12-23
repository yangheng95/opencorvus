import { describe, expect, test } from "bun:test"
import {
  buildRichDiffLines,
  buildSplitDiffRows,
  collapseRichDiffLines,
  collapseSplitDiffRows,
  computeInlineHighlightPair,
  resolveUnifiedDiffLineCells,
} from "../src/utils/inline-diff"

describe("inline and split diff engine", () => {
  test("computes fine-grained intra-line highlight segments for paired modified lines", () => {
    const pair = computeInlineHighlightPair(
      "const greeting = 'hello world'",
      "const greeting = 'hello OpenCorvus'",
    )
    expect(pair).toBeDefined()
    expect(pair!.before.filter((s) => s.changed).map((s) => s.text).join("")).toBe("world")
    expect(pair!.after.filter((s) => s.changed).map((s) => s.text).join("")).toBe("OpenCorvus")
  })

  test("assigns hunk indices, pairs modified lines, and aligns side-by-side split rows", () => {
    const before = [
      "line 1",
      "const alpha = 1",
      "line 3",
      "line 4",
      "const beta = 2",
      "const gamma = 3",
      "line 7",
    ].join("\n")
    const after = [
      "line 1",
      "const alpha = 10",
      "line 3",
      "line 4",
      "const beta = 20",
      "line 7",
    ].join("\n")

    const built = buildRichDiffLines(before, after)
    expect(built).toBeDefined()
    expect(built!.hunkCount).toBe(2)

    const firstDel = built!.lines.find((line) => line.kind === "del" && line.hunkIndex === 0)
    const firstAdd = built!.lines.find((line) => line.kind === "add" && line.hunkIndex === 0)
    expect(firstDel?.segments?.some((s) => s.changed)).toBe(true)
    expect(firstAdd?.segments?.some((s) => s.changed)).toBe(true)

    const split = buildSplitDiffRows(built!.lines)
    const secondHunkRows = split.filter((row) => row.hunkIndex === 1)
    expect(secondHunkRows).toHaveLength(2)
    expect(secondHunkRows[0]?.left?.text).toBe("const beta = 2")
    expect(secondHunkRows[0]?.right?.text).toBe("const beta = 20")
    expect(secondHunkRows[1]?.left?.text).toBe("const gamma = 3")
    expect(secondHunkRows[1]).toMatchObject({ kind: "change", hunkIndex: 1, left: { kind: "del", left: 6 } })
  })

  test("collapses long unchanged context runs in both unified and split modes", () => {
    const unchanged = Array.from({ length: 14 }, (_, idx) => `ctx ${idx + 1}`)
    const before = [...unchanged, "old line"].join("\n")
    const after = [...unchanged, "new line"].join("\n")

    const built = buildRichDiffLines(before, after)!
    const unified = collapseRichDiffLines(built.lines)
    expect(unified.some((op) => op.kind === "skip" && op.lines.length === 8)).toBe(true)

    const split = collapseSplitDiffRows(buildSplitDiffRows(built.lines))
    expect(split.some((op) => op.kind === "skip" && op.rows.length === 8)).toBe(true)
  })

  test("resolves unified Old and New line cells strictly per side without duplicating deleted lines into New", () => {
    const before = ["export const APP_CONFIG = {", "  timeoutMs: 5000,", "  retries: 2,", "  region: 'us-east',"].join("\n")
    const after = [
      "export const APP_CONFIG = {",
      "  timeoutMs: 15000,",
      "  retries: 5,",
      "  enableMetrics: true,",
      "  region: 'us-east',",
    ].join("\n")

    const built = buildRichDiffLines(before, after)!
    const resolved = built.lines.map((line) => ({
      kind: line.kind,
      ...resolveUnifiedDiffLineCells(line),
    }))

    expect(resolved).toEqual([
      { kind: "context", leftLabel: 1, rightLabel: 1, leftOpenLine: undefined, rightOpenLine: 1 },
      { kind: "del", leftLabel: 2, rightLabel: "", leftOpenLine: 2, rightOpenLine: undefined },
      { kind: "del", leftLabel: 3, rightLabel: "", leftOpenLine: 3, rightOpenLine: undefined },
      { kind: "add", leftLabel: "", rightLabel: 2, leftOpenLine: undefined, rightOpenLine: 2 },
      { kind: "add", leftLabel: "", rightLabel: 3, leftOpenLine: undefined, rightOpenLine: 3 },
      { kind: "add", leftLabel: "", rightLabel: 4, leftOpenLine: undefined, rightOpenLine: 4 },
      { kind: "context", leftLabel: 4, rightLabel: 5, leftOpenLine: undefined, rightOpenLine: 5 },
    ])
  })
})

test.each([
  ["计划今天上线。", "计划明天上线。", "今", "明"],
  ["Now write a report.", "Now write the report.", "a", "the"],
  ["Rate cafe\u0301,\tplease", "Rate cafe\u0300,\tplease", "e\u0301", "e\u0300"],
  ["角色 👩🏽‍💻！", "角色 👨🏻‍💻！", "👩🏽‍💻", "👨🏻‍💻"],
  ["版本： 旧。", "版本： 新。", "旧", "新"],
  ["the proposal", "the proposals", "", "s"],
])("word and grapheme highlights reassemble both original lines: %s", (a, b, before, after) => {
  const pair = computeInlineHighlightPair(a, b)!
  for (const [side, input, changed] of [[pair.before, a, before], [pair.after, b, after]] as const) {
    expect(side.map(s => s.text).join("")).toBe(input)
    expect(side.filter(s => s.changed).map(s => s.text).join("")).toBe(changed)
  }
})

test("long paragraphs preserve common runs on grapheme boundaries and bound the unresolved middle", () => {
  const prefix = "文字 ".repeat(1200), suffix = " done".repeat(500)
  const pair = computeInlineHighlightPair(prefix + "👩‍💻" + suffix, prefix + "👩‍🔧" + suffix)!
  expect(pair.before.map(s => s.text)).toEqual([prefix, "👩‍💻", suffix])
  expect(pair.after.map(s => s.text)).toEqual([prefix, "👩‍🔧", suffix])
  const long = computeInlineHighlightPair(prefix + "a".repeat(2000), prefix + "b".repeat(2000))!
  expect(long.limited).toBe(true)
  expect(long.after).toEqual([{ text: prefix, changed: false }, { text: "b".repeat(2000), changed: true }])
  expect(buildRichDiffLines("a\n".repeat(41), "b\n".repeat(41))?.limited).toBe(true)
})
