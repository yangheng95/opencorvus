import { expect, test } from "bun:test"
import { docxOutline } from "../src/utils/docx-outline"

const heading = (outlineLevel: number, paragraphId?: string) => ({
  type: "paragraph", outlineLevel, paragraphId,
  runs: [{ type: "text", text: "第" }, { type: "field", fallbackText: "一章" }],
})
const run = (path: number[], paragraphId?: string, storyInstance = "body") => ({
  source: { story: "body" as const, storyInstance, path }, paragraphId, text: "一",
})
const yieldBatch = async () => {}

test("uses the first main body page and retains repeated heading labels and missing ids", async () => {
  const body = [heading(0, "first"), { type: "table" }, heading(8), heading(9), heading(1, "end")]
  const pages = [[run([2], undefined, "parse-error"), run([1, 0], "end"), run([0], "first")],
    [run([0], "first"), run([2])], [run([], "end")]]
  expect(await docxOutline(body, pages.length, async i => pages[i], () => true, yieldBatch)).toEqual([
    { index: 0, level: 1, page: 0, title: "第一章" },
    { index: 2, level: 9, page: 1, title: "第一章" },
    { index: 4, level: 2, page: 2, title: "第一章" },
  ])
})

test("contradictory evidence and unresolved headings carry explicit state", async () => {
  const body = [heading(2, "one"), heading(1, "two"), heading(1)]
  expect(await docxOutline(body, 1, async () => [run([1], "one")], () => true, yieldBatch)).toEqual([
    { index: 0, level: 3, title: "第一章", ambiguous: true },
    { index: 1, level: 2, title: "第一章", ambiguous: true },
    { index: 2, level: 2, title: "第一章" },
  ])
})

test("retiring between page batches produces a stale layout error", async () => {
  let current = true
  await expect(docxOutline([heading(0)], 5, async () => [], () => current, async () => { current = false }))
    .rejects.toThrow("stale-layout")
})
