import { expect, test } from "bun:test"
import { AuthorOfficeSpreadsheetInput } from "../../src/work-artifact/office-document"
import { materializeToolExecutionInput } from "../../src/provider/tool-execution-input"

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

test("a text equality condition retains spaces, quotes and wildcard characters as literal input", () => {
  const sheets = [
    {
      name: "分类",
      columns: ["类型", "金额", "汇总"],
      rows: [
        [' 退款*?~" ', -4.85, null],
        [null, 0, null],
        [
          null,
          null,
          {
            formula: {
              function: "SUM",
              column: 2,
              start_row: 2,
              end_row: 3,
              where: { column: 1, equals: ' 退款*?~" ' },
            },
          },
        ],
      ],
    },
  ]
  expect(
    AuthorOfficeSpreadsheetInput.parse({
      profile: "office.spreadsheet@1",
      filename: "分类.xlsx",
      locale: "zh-CN",
      sheets,
    }),
  ).toEqual({
    profile: "office.spreadsheet@1",
    filename: "分类.xlsx",
    locale: "zh-CN",
    sheets,
  })
})

test("an out-of-sheet condition column returns its precise field error", () => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "分类.xlsx",
      sheets: [
        {
          name: "分类",
          columns: ["类型", "金额", "汇总"],
          rows: [
            ["退款", -4.85, null],
            [
              null,
              null,
              {
                formula: { function: "SUM", column: 2, start_row: 2, end_row: 2, where: { column: 4, equals: "退款" } },
              },
            ],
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
          path: ["sheets", 0, "rows", 1, 2, "formula", "where", "column"],
          message: "formula condition column must belong to this worksheet",
        },
      ],
    },
  })
})

test.each([15.2, true])("a numeric or boolean condition source returns the literal-text range error: %s", (source) => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "分类.xlsx",
      sheets: [
        {
          name: "分类",
          columns: ["类型", "金额", "汇总"],
          rows: [
            [source, -4.85, null],
            [
              null,
              null,
              {
                formula: {
                  function: "COUNT",
                  column: 2,
                  start_row: 2,
                  end_row: 2,
                  where: { column: 1, equals: "退款" },
                },
              },
            ],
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
          path: ["sheets", 0, "rows", 1, 2, "formula", "where"],
          message: "formula condition range must contain only literal text or blanks",
        },
      ],
    },
  })
})

test("a formula in the condition range returns the literal-text range error", () => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "分类.xlsx",
      sheets: [
        {
          name: "分类",
          columns: ["类型", "金额", "汇总"],
          rows: [
            ["退款", -4.85, null],
            [{ formula: { function: "COUNT", column: 2, start_row: 2, end_row: 2 } }, 0, null],
            [
              null,
              null,
              {
                formula: {
                  function: "COUNT",
                  column: 2,
                  start_row: 2,
                  end_row: 3,
                  where: { column: 1, equals: "退款" },
                },
              },
            ],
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
          path: ["sheets", 0, "rows", 2, 2, "formula", "where"],
          message: "formula condition range must contain only literal text or blanks",
        },
      ],
    },
  })
})

const twoConditionPlan = {
  profile: "office.spreadsheet@1",
  filename: "状态结算.xlsx",
  locale: "zh-CN",
  sheets: [{
    name: "状态", columns: ["类型", "状态", "金额", "汇总"],
    rows: [
      ["退款", "已处理", -4.85, null],
      ["退款", null, 0, null],
      [null, null, null, { formula: {
        function: "SUM", column: 3, start_row: 2, end_row: 3,
        where: { column: 1, equals: "退款", and: { column: 2, equals: "已处理" } },
      } }],
    ],
  }],
}

test("two same-row text conditions retain their complete typed plan and literal blank inputs", () => {
  expect(AuthorOfficeSpreadsheetInput.parse(twoConditionPlan)).toEqual(twoConditionPlan)
})

test("a strict-provider single condition materializes its optional placeholder and preserves literal blanks", () => {
  const single = structuredClone(twoConditionPlan)
  const cell = single.sheets[0]!.rows[2]![3] as { formula: { where: Record<string, unknown> } }
  cell.formula.where = { column: 1, equals: "退款" }
  const provider = structuredClone(single)
  ;(provider.sheets[0]!.rows[2]![3] as { formula: { where: Record<string, unknown> } }).formula.where.and = null
  expect(AuthorOfficeSpreadsheetInput.parse(materializeToolExecutionInput(AuthorOfficeSpreadsheetInput, provider))).toEqual(single)
})

test("a second condition outside the sheet returns its exact column error", () => {
  const plan = structuredClone(twoConditionPlan)
  ;(plan.sheets[0]!.rows[2]![3] as { formula: { where: { and: { column: number } } } }).formula.where.and.column = 5
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 2, 3, "formula", "where", "and", "column"],
    message: "formula condition column must belong to this worksheet",
  }] } })
})

test.each([42, true])("a second condition with a non-text source returns its exact range error: %s", (value) => {
  const plan = structuredClone(twoConditionPlan)
  ;(plan.sheets[0]!.rows[1] as unknown[])[1] = value
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 2, 3, "formula", "where", "and"],
    message: "formula condition range must contain only literal text or blanks",
  }] } })
})

test("explicit native column widths retain fractional values and automatic columns", () => {
  const sheets = [
    {
      name: "金额",
      columns: ["金额", "类别", "备注"],
      rows: [[2048, "普通订单", null]],
      column_widths: [12.5, null, 80],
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

test("a mismatched width list returns its precise column-count error", () => {
  expect(
    AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "金额.xlsx",
      sheets: [{ name: "金额", columns: ["金额", "备注"], rows: [[2048, null]], column_widths: [12] }],
    }),
  ).toMatchObject({
    success: false,
    error: {
      issues: [
        { code: "custom", path: ["sheets", 0, "column_widths"], message: "column widths must match the column count" },
      ],
    },
  })
})

test.each([
  { width: 0.5, code: "too_small", boundary: "minimum", value: 1 },
  { width: 81, code: "too_big", boundary: "maximum", value: 80 },
])(
  "native width outside the qualified range returns the precise numeric boundary: $width",
  ({ width, code, boundary, value }) => {
    expect(
      AuthorOfficeSpreadsheetInput.safeParse({
        profile: "office.spreadsheet@1",
        filename: "金额.xlsx",
        sheets: [{ name: "金额", columns: ["金额"], rows: [[2048]], column_widths: [width] }],
      }),
    ).toMatchObject({
      success: false,
      error: { issues: [{ code, path: ["sheets", 0, "column_widths", 0], [boundary]: value, inclusive: true }] },
    })
  },
)
