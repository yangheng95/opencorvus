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
