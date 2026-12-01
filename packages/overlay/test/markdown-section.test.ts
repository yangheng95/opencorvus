import { expect, test } from "bun:test"
import { markdownSectionIndex, markdownSections } from "../src/utils/markdown-section"

test("section fragments locate the corresponding readable heading", () => {
  const labels = ["Navigation notes", "Context", "Summary"]
  expect(markdownSectionIndex(labels, "navigation-notes")).toBe(0)
  expect(markdownSectionIndex(labels, "summary")).toBe(2)
})

test("duplicate labels and authored suffixes follow their document order", () => {
  const labels = ["Summary", "Summary", "Summary-1", "Summary"]
  expect(markdownSectionIndex(labels, "summary-1")).toBe(1)
  expect(markdownSectionIndex(labels, "summary-1-1")).toBe(2)
  expect(markdownSectionIndex(labels, "summary-2")).toBe(3)
})

test("encoded Unicode fragments locate exact labels and repeated chapters", () => {
  const labels = ["Résumé", "中文章节", "中文章节"]
  expect(markdownSectionIndex(labels, "r%C3%A9sum%C3%A9")).toBe(0)
  expect(markdownSectionIndex(labels, "%E4%B8%AD%E6%96%87%E7%AB%A0%E8%8A%82-1")).toBe(2)
})

test("readable nested formatting and literal entity spellings retain distinct labels", () => {
  const labels = ["Nested emphasis", "Literal &amp;", "Guide icon"]
  expect(markdownSectionIndex(labels, "nested-emphasis")).toBe(0)
  expect(markdownSectionIndex(labels, "literal-amp")).toBe(1)
  expect(markdownSectionIndex(labels, "guide-icon")).toBe(2)
})

test("each document starts its own repeated-heading sequence", () => {
  expect(markdownSectionIndex(["Summary", "Summary"], "summary-1")).toBe(1)
  expect(markdownSectionIndex(["Other", "Summary"], "summary")).toBe(1)
})

test("authored spaces in readable code labels retain their own section identity", () => {
  expect(markdownSectionIndex([" A ", "A"], "-a-")).toBe(0)
  expect(markdownSectionIndex([" A ", "A"], "a")).toBe(1)
})

test("the complete section sequence preserves readable labels and duplicate identities", () => {
  expect(markdownSections(["Summary", "Summary", "Summary-1", "Summary"]))
    .toEqual([
      { label: "Summary", fragment: "summary" },
      { label: "Summary", fragment: "summary-1" },
      { label: "Summary-1", fragment: "summary-1-1" },
      { label: "Summary", fragment: "summary-2" },
    ])
})

test("Unicode and original punctuation sections resolve through the same encoded fragment contract", () => {
  const labels = ["核对 CAFÉ-Ω", "核对 CAFÉ-Ω", "最终签收 #6 [终页]+%20", " A "]
  const sections = markdownSections(labels)
  expect(sections).toEqual([
    { label: "核对 CAFÉ-Ω", fragment: "核对-café-ω" },
    { label: "核对 CAFÉ-Ω", fragment: "核对-café-ω-1" },
    { label: "最终签收 #6 [终页]+%20", fragment: "最终签收-6-终页20" },
    { label: " A ", fragment: "-a-" },
  ])
  expect(sections.map((section) => markdownSectionIndex(labels, encodeURIComponent(section.fragment))))
    .toEqual([0, 1, 2, 3])
})

test("each complete section list owns its initial slug sequence", () => {
  expect(markdownSections(["Summary", "Summary"]))
    .toEqual([{ label: "Summary", fragment: "summary" }, { label: "Summary", fragment: "summary-1" }])
  expect(markdownSections(["Other", "Summary"]))
    .toEqual([{ label: "Other", fragment: "other" }, { label: "Summary", fragment: "summary" }])
})
