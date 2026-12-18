import { describe, expect, test } from "bun:test"
import {
  buildRichDiffLines,
  buildSplitDiffRows,
  collapseRichDiffLines,
  collapseSplitDiffRows,
  computeInlineHighlightPair,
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
    expect(secondHunkRows[1]?.right).toBeUndefined()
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
})
