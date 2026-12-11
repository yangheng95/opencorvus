import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { memoryExcerptMarkers, memoryIndexTextV1, memorySourceExcerpt } from "../../src/memory/search-text"

test("the persisted index text retains Latin spelling and bounds each Han code point", () => {
  expect(memoryIndexTextV1("X𠮷野家/café🧮")).toBe("X 𠮷  野  家 /café🧮")
})

test.each([
  ["前文甲 乙 结算🧮café尾文", "结算"],
  ["prefix 🧮𠮷野家 suffix", "𠮷野家"],
  ["Original café receipt.", "CAFE"],
  ["结算", "结算"],
])("projects the complete native match with its original Unicode context: %s", (source, query) => {
  const sqlite = new SQLite(":memory:")
  try {
    sqlite.exec("CREATE VIRTUAL TABLE passage USING fts5(content)")
    sqlite.run("INSERT INTO passage VALUES(?)", [memoryIndexTextV1(source)])
    const markers = memoryExcerptMarkers()
    const statement = sqlite.query<{ text: string }, [string, string, string]>(
      "SELECT highlight(passage,0,?,?) text FROM passage WHERE passage MATCH ?",
    )
    let highlighted: string
    try {
      highlighted = statement.get(markers.start, markers.end, `"${memoryIndexTextV1(query)}"`)!.text
    } finally {
      statement.finalize()
    }
    expect(memorySourceExcerpt(source, highlighted, markers)).toBe(source)
  } finally {
    sqlite.close(true)
  }
})

test("the source context preserves the complete match with an exact bounded original span", () => {
  const source = "x".repeat(100) + "结算" + "y".repeat(100)
  const markers = { start: "<match>", end: "</match>" }
  const highlighted = "x".repeat(100) + markers.start + memoryIndexTextV1("结算") + markers.end + "y".repeat(100)
  expect(memorySourceExcerpt(source, highlighted, markers)).toBe("…" + "x".repeat(80) + "结算" + "y".repeat(80) + "…")
})

test("both source context edges retain whole supplementary Unicode characters", () => {
  const prefix = "🧮" + "x".repeat(79)
  const suffix = "y".repeat(79) + "🧮"
  const source = prefix + "结算" + suffix
  const markers = { start: "<match>", end: "</match>" }
  const highlighted = prefix + markers.start + memoryIndexTextV1("结算") + markers.end + suffix
  expect(memorySourceExcerpt(source, highlighted, markers)).toBe(source)
})

test.each(["different indexed bytes", ""])(
  "an invalid native range returns the explicit integrity error: %s",
  (highlighted) => {
    expect(() => memorySourceExcerpt("原始记录", highlighted, { start: "<match>", end: "</match>" })).toThrow(
      expect.objectContaining({
        name: "MemorySearchExcerptError",
        code: "MEMORY_SEARCH_EXCERPT_MISMATCH",
        message: "Memory search excerpt does not map to its original chunk",
      }),
    )
  },
)

test("a delimiter collision retains the explicit original-content integrity error", () => {
  expect(() =>
    memorySourceExcerpt("raw <match> content", "raw <match> content", { start: "<match>", end: "</match>" }),
  ).toThrow(expect.objectContaining({ name: "MemorySearchExcerptError", code: "MEMORY_SEARCH_EXCERPT_MISMATCH" }))
})

test("keeps exact context window bounds when lone surrogates sit at slice edges", () => {
  const source = "A" + "\uDC00" + "x".repeat(79) + "结算" + "y".repeat(79) + "\uD800" + "Z"
  const markers = { start: "<match>", end: "</match>" }
  const highlighted =
    "A" + "\uDC00" + "x".repeat(79) + markers.start + memoryIndexTextV1("结算") + markers.end + "y".repeat(79) + "\uD800" + "Z"
  expect(memorySourceExcerpt(source, highlighted, markers)).toBe(
    "…" + "\uDC00" + "x".repeat(79) + "结算" + "y".repeat(79) + "\uD800" + "…",
  )
})
