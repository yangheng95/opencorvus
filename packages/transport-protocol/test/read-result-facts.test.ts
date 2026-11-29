import { expect, test } from "bun:test"
import { ReadToolResultFacts } from "../src/index"

test.each([
  { readType: "text", offset: 1, lines: 1, totalLines: 1, startColumn: 1, endColumn: 1999 },
  { readType: "text", offset: 1, lines: 1, totalLines: 1, startColumn: 2000, endColumn: 2005 },
  { readType: "text", offset: 1, lines: 2, totalLines: 4, startColumn: 1, endColumn: 1999 },
  { readType: "text", offset: 2, lines: 1, totalLines: 2 },
  { readType: "directory", offset: 1, lines: 0, totalLines: 0 },
  { readType: "binary", lines: 0, totalLines: 0 },
])("read facts retain the producer's actual populated window: %j", (facts) => {
  expect(ReadToolResultFacts.parse(facts)).toEqual(facts)
})

test.each([
  { readType: "text", offset: 1, lines: 1, totalLines: 1, startColumn: 2000 },
  { readType: "text", offset: 1, lines: 1, totalLines: 1, startColumn: 2000, endColumn: 1999 },
  { readType: "text", offset: 1, lines: 0, totalLines: 0, startColumn: 1, endColumn: 1 },
])("invalid column windows produce the explicit column contract error: %j", (facts) => {
  const result = ReadToolResultFacts.safeParse(facts)
  expect(result.success).toBe(false)
  if (result.success) throw new Error("Expected the column contract error")
  expect(result.error.issues).toEqual([{
    code: "custom", path: [],
    message: "Text columns must describe a populated window with ordered single-line bounds",
  }])
})
