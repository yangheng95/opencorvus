import { expect, test } from "bun:test"
import { AuthorOfficeSpreadsheetInput } from "../../src/work-artifact/office-document"

test("a numeric-format plan retains signed numbers, zero, text, booleans and blanks", () => {
  const sheets = [
    {
      name: "金额",
      columns: ["编号", "金额", "记录数", "原文", "已复核", "备注"],
      column_number_formats: [null, "0.00", "0", "0.00", "0", null],
      rows: [
        ["001", 15.2, 3, "=1+1", true, null],
        ["002", -6, 2, "0.00", false, ""],
        ["003", 0, 1, "原文", true, "来源"],
      ],
    },
  ]
  expect(
    AuthorOfficeSpreadsheetInput.parse({
      profile: "office.spreadsheet@1",
      filename: "金额.xlsx",
      locale: "zh-CN",
      sheets,
    }),
  ).toEqual({ profile: "office.spreadsheet@1", filename: "金额.xlsx", locale: "zh-CN", sheets })
})

test("a mismatched format list returns its precise column-count error", () => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "金额.xlsx",
      sheets: [{ name: "金额", columns: ["编号", "金额"], rows: [["001", 15.2]], column_number_formats: ["0.00"] }],
    }),
  ).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "custom",
          path: ["sheets", 0, "column_number_formats"],
          message: "column number formats must match the column count",
        },
      ],
    },
  })
})

test("native aggregate cells retain their explicit operation and earlier numeric or blank range", () => {
  const sheets = [
    {
      name: "结算",
      columns: ["金额", "笔数"],
      column_number_formats: ["0.00", "0"],
      rows: [
        [15.2, null],
        [-4.85, null],
        [0, null],
        [null, null],
        [
          { formula: { function: "SUM", column: 1, start_row: 2, end_row: 5 } },
          { formula: { function: "COUNT", column: 1, start_row: 2, end_row: 5 } },
        ],
      ],
    },
  ]
  expect(
    AuthorOfficeSpreadsheetInput.parse({
      profile: "office.spreadsheet@1",
      filename: "结算.xlsx",
      locale: "zh-CN",
      sheets,
    }),
  ).toEqual({ profile: "office.spreadsheet@1", filename: "结算.xlsx", locale: "zh-CN", sheets })
})

test.each([
  {
    formula: { function: "SUM", column: 3, start_row: 2, end_row: 2 },
    field: ["column"],
    message: "formula column must belong to this worksheet",
    source: 15.2,
  },
  {
    formula: { function: "COUNT", column: 1, start_row: 2, end_row: 3 },
    field: ["end_row"],
    message: "formula range must be ordered and strictly above its cell",
    source: 15.2,
  },
  {
    formula: { function: "SUM", column: 1, start_row: 3, end_row: 2 },
    field: ["end_row"],
    message: "formula range must be ordered and strictly above its cell",
    source: 15.2,
  },
  {
    formula: { function: "SUM", column: 1, start_row: 2, end_row: 2 },
    field: [],
    message: "formula range must contain only literal numbers or blanks",
    source: "15.20",
  },
  {
    formula: { function: "COUNT", column: 1, start_row: 2, end_row: 2 },
    field: [],
    message: "formula range must contain only literal numbers or blanks",
    source: true,
  },
])("aggregate range returns its precise field error: $message, $source", ({ formula, field, message, source }) => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "结算.xlsx",
      sheets: [
        {
          name: "结算",
          columns: ["金额", "汇总"],
          rows: [
            [source, null],
            [null, { formula }],
          ],
        },
      ],
    }),
  ).toMatchObject({
    success: false,
    error: { issues: [{ code: "custom", path: ["sheets", 0, "rows", 1, 1, "formula", ...field], message }] },
  })
})

test("a reference to an earlier aggregate returns the literal-range error", () => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "结算.xlsx",
      sheets: [
        {
          name: "结算",
          columns: ["金额"],
          rows: [
            [15.2],
            [{ formula: { function: "SUM", column: 1, start_row: 2, end_row: 2 } }],
            [{ formula: { function: "COUNT", column: 1, start_row: 3, end_row: 3 } }],
          ],
        },
      ],
    }),
  ).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "custom",
          path: ["sheets", 0, "rows", 2, 0, "formula"],
          message: "formula range must contain only literal numbers or blanks",
        },
      ],
    },
  })
})
