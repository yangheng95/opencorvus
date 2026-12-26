import { expect, test } from "bun:test"
import { SearchQuery } from "@codemirror/search"
import { EditorState } from "@codemirror/state"

const document = "Overview: Sapphire.\nActual endpoint: Ruby\nBoundary marker: Quartz.\nLookaround pair\ncrosses its real line.\n"

test.each([
  { pattern: "Quartz(?=\\.)", range: [59, 65] },
  { pattern: "(?<=\\nActual endpoint: )Ruby", range: [37, 41] },
  { pattern: "Ruby$", range: [37, 41] },
  { pattern: "pair\\ncrosses", range: [78, 90] },
])("returns the real document range for $pattern", ({ pattern, range }) => {
  const state = EditorState.create({ doc: document })
  const match = new SearchQuery({ search: pattern, regexp: true }).getCursor(state).next().value
  expect([match.from, match.to]).toEqual([...range])
})

test("keeps real lookahead context outside a UTF-16 cursor range", () => {
  const state = EditorState.create({ doc: "🐦 Quartz.\nNext" })
  const lookahead = new SearchQuery({ search: "Quartz(?=\\.\\nNext)", regexp: true }).getCursor(state, 3, 9).next()
  const zeroWidth = new SearchQuery({ search: "(?=\\nNext)", regexp: true }).getCursor(state, 3, 10).next()

  expect([lookahead.value.from, lookahead.value.to]).toEqual([3, 9])
  expect([zeroWidth.value.from, zeroWidth.value.to]).toEqual([10, 10])
})
