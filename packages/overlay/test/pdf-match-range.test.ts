import { expect, test } from "bun:test"
import { PdfMatchRangeError, pdfMatchRange } from "../src/utils/pdf-match-range"

test("PDF match maps to one original text item", () => {
  expect(pdfMatchRange(["北仓", "N08,退款,已处理,0.00"], 2, 3)).toEqual({
    begin: { item: 1, offset: 0 }, end: { item: 1, offset: 3 },
  })
})

test("PDF match spans empty items and exact text boundaries", () => {
  expect(pdfMatchRange(["", "核验", "", "与交接边界", ""], 1, 5)).toEqual({
    begin: { item: 1, offset: 1 }, end: { item: 3, offset: 4 },
  })
  expect(pdfMatchRange(["N07", "", "N08"], 0, 3)).toEqual({
    begin: { item: 0, offset: 0 }, end: { item: 0, offset: 3 },
  })
})

test("PDF match retains supplementary characters in original UTF-16 coordinates", () => {
  expect(pdfMatchRange(["A😀", "核验"], 1, 3)).toEqual({
    begin: { item: 0, offset: 1 }, end: { item: 1, offset: 1 },
  })
})

test("invalid PDF match offsets return the explicit range error contract", () => {
  for (const [start, length] of [[-1, 1], [0, 0], [0.5, 1], [2, 2], [Infinity, 1]]) {
    expect(() => pdfMatchRange(["N08"], start!, length!)).toThrow(PdfMatchRangeError)
  }
})
