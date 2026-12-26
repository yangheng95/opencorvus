import { expect, test } from "bun:test"
import { AuthorOfficeSpreadsheetInput, spreadsheetBannerHeight, verifiedOfficeChartDataSeries } from "../../src/work-artifact/office-document"
import { countStoredExcelFunctions, validateSafeExcelFormula } from "../../src/work-artifact/office-formula-safety"
import { materializeToolExecutionInput } from "../../src/provider/tool-execution-input"

type SpreadsheetPlan = {
  profile: string
  filename: string
  locale?: string
  sheets: Array<{ name: string; columns: string[]; rows: unknown[][] }>
}

test("merged worksheet banners measure soft wraps within each explicit line", () => {
  expect(spreadsheetBannerHeight("title", "晨港", 130)).toBe(28)
  expect(spreadsheetBannerHeight("subtitle", "本批净额 93,264 分\n最高退回率 29.46%", 130)).toBe(38)
  expect(spreadsheetBannerHeight("title", "标题\r\n\r\n签名", 130)).toBe(63)
  expect(spreadsheetBannerHeight("subtitle", "费率".repeat(8) + "\n净额", 28)).toBe(55)
  expect(spreadsheetBannerHeight("subtitle", "运输\n".repeat(25), 130)).toBe(409)
})

function chartPlan() {
  return {
    profile: "office.spreadsheet@1", filename: "类型净额.xlsx", locale: "zh-CN",
    sheets: [{
      name: "类型 O'Brien 汇总", columns: ["类型", "净额"],
      rows: [["普通", 23.65], ["退款", -6], ["免费", 0]],
      charts: [{ chart_type: "column", title: "净额", category_column: 1, value_column: 2, end_row: 4, anchor: "D2:L18" }],
    }],
  }
}

test.each(["column", "line"])("native %s chart plan binds signed and zero source cells with a bounded anchor", (chartType) => {
  const plan = chartPlan()
  plan.sheets[0]!.charts[0]!.chart_type = chartType
  Object.assign(plan.sheets[0]!.charts[0]!, {
    data_labels: "value", data_label_font_size_pt: 12, axis_font_size_pt: 11, data_label_number_format: "#,##0.00",
  })
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

function scatterPlan() {
  const plan = chartPlan()
  plan.sheets[0]!.columns = ["距首事件小时", "金额"]
  plan.sheets[0]!.rows = [[0, -2.5], [0.5, 8], [7, 0], [17.5, 12.5]]
  Object.assign(plan.sheets[0]!.charts[0]!, { chart_type: "scatter", end_row: 5 })
  return plan
}

test.each([0, 1e-7])("native scatter plan retains %s numeric X and signed zero Y source cells", (firstX) => {
  const plan = scatterPlan()
  plan.sheets[0]!.rows[0]![0] = firstX
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each(["0.5", null, true, { formula: { function: "COUNT", column: 2, start_row: 2, end_row: 2 } }])(
  "native scatter reports the literal numeric X coordinate contract for %j",
  (value) => {
    const plan = scatterPlan()
    ;(plan.sheets[0]!.rows[0] as unknown[])[0] = value
    const result = AuthorOfficeSpreadsheetInput.safeParse(plan)
    expect(result.error?.issues).toContainEqual({
      code: "custom", path: ["sheets", 0, "charts", 0, "category_column"],
      message: "scatter X coordinates must be finite literal numeric cells",
    })
  },
)

test("native chart plan reports precise source and anchor input errors", () => {
  for (const [field, value, code] of [
    ["category_column", 3, "custom"], ["value_column", 1, "custom"],
    ["end_row", 5, "custom"], ["anchor", "L18:D2", "custom"],
    ["anchor", "D2:Z202", "custom"],
    ["anchor", "D2", "invalid_format"], ["chart_type", "sunburst", "invalid_value"],
  ] as const) {
    const plan = chartPlan()
    Object.assign(plan.sheets[0]!.charts[0]!, { [field]: value })
    const result = AuthorOfficeSpreadsheetInput.safeParse(plan)
    expect(result.error?.issues.map(({ path, code }) => ({ path, code }))).toContainEqual({
      path: ["sheets", 0, "charts", 0, field], code,
    })
  }
  for (const [column, value, field] of [[0, "", "category_column"], [1, null, "value_column"], [1, "23.65", "value_column"]] as const) {
    const plan = chartPlan()
    const row = plan.sheets[0]!.rows[0] as unknown[]
    row[column] = value
    const result = AuthorOfficeSpreadsheetInput.safeParse(plan)
    expect(result.error?.issues.map(({ path, code }) => ({ path, code }))).toContainEqual({
      path: ["sheets", 0, "charts", 0, field], code: "custom",
    })
  }
})

function numericConditionPlan(operation: string, where: unknown) {
  return {
    profile: "office.spreadsheet@1",
    filename: "阈值核对.xlsx",
    locale: "zh-CN",
    sheets: [
      { name: "汇总", columns: ["统计"], rows: [[{ formula: {
        function: operation, source_sheet: "来源", column: operation === "COUNTA" ? 1 : 3,
        start_row: 2, end_row: 5, where,
      } }]] },
      { name: "来源", columns: ["状态", "阈值", "金额"], rows: [
        ["已结算", 0, 15.2], ["待结算", null, -4.85], ["已结算", 5, 0], ["待结算", -1.15, null],
      ] },
    ],
  }
}

function aggregateFormatPlan(format: unknown) {
  return {
    profile: "office.spreadsheet@1", filename: "混合格式.xlsx", locale: "zh-CN",
    sheets: [
      { name: "明细", columns: ["编号", "金额"], rows: [["A01", 12.45], ["A02", -2.1], ["A03", null]] },
      { name: "汇总", columns: ["项目", "计算结果"], column_number_formats: [null, "0.00"], rows: [
        ["记录数", { formula: { function: "COUNTA", source_sheet: "明细", column: 1, start_row: 2, end_row: 4 }, number_format: format }],
        ["金额合计", { formula: { function: "SUM", source_sheet: "明细", column: 2, start_row: 2, end_row: 4 } }],
      ] },
    ],
  }
}

test.each(["0", "0.00", "0.00;[Red]-0.00;0.00"])("aggregate cell %s format retains the complete original plan and column default", format => {
  const plan = aggregateFormatPlan(format)
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("native red negative column formatting preserves signed, zero and positive numeric data", () => {
  const plan = {
    profile: "office.spreadsheet@1", filename: "退款格式.xlsx", locale: "zh-CN",
    sheets: [{
      name: "明细", columns: ["编号", "金额", "记录数"],
      column_number_formats: [null, "0.00;[Red]-0.00;0.00", "0"],
      rows: [["001", 15.2, 1], ["002", -6, 1], ["003", 0, 1]],
    }],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("Provider null inherits the column format while retaining a real blank source cell", () => {
  const provider = aggregateFormatPlan(null)
  const expected = structuredClone(provider)
  delete (expected.sheets[1]!.rows[0]![1] as { number_format?: unknown }).number_format
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(materializeToolExecutionInput(AuthorOfficeSpreadsheetInput, provider))).toEqual(expected)
})

test("an unsupported aggregate format returns the bounded field error", () => {
  expect(AuthorOfficeSpreadsheetInput.safeParse(aggregateFormatPlan("0.000"))).toMatchObject({
    success: false,
    error: { issues: [{
      code: "invalid_union", path: ["sheets", 1, "rows", 0, 1],
      errors: expect.arrayContaining([expect.arrayContaining([expect.objectContaining({
        code: "invalid_value", path: ["number_format"],
      })])]),
    }] },
  })
})

test("institutional financial model preserves safe expressions, rich formats, styling, conditional formats, and multi-series charts", () => {
  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "2026-financial-model.xlsx",
    locale: "zh-CN",
    theme: "financial" as const,
    sheets: [
      {
        name: "损益预测",
        freeze_header: true,
        auto_filter: true,
        financial_color_coding: true,
        tab_color: "#0F2744",
        summary_rows: [3],
        columns: ["科目", "2025 实际", "2026 预算", "同比增量", "同比增速"],
        column_number_formats: [null, "¥#,##0", "¥#,##0", '¥#,##0.00;[Red]-¥#,##0.00;"-"', "0.0%"] as const,
        column_alignments: ["left" as const, "right" as const, "right" as const, "right" as const, "right" as const],
        column_widths: [20, 16, 16, 18, 14],
        rows: [
          ["云服务收入", 1200000, 1560000, { expr: "C2-B2" }, { expr: "=IFERROR((C2-B2)/B2,0)" }],
          ["企业授权收入", 800000, 960000, { expr: "C3-B3" }, { expr: "IFERROR((C3-B3)/B3,0)" }],
          ["总收入", { expr: "SUM(B2:B3)" }, { expr: "SUM(C2:C3)" }, { expr: "SUM(D2:D3)" }, { expr: "IFERROR((C4-B4)/B4,0)" }],
        ],
        conditional_formats: [
          { kind: "databar" as const, range: "C2:C3", color: "#2563EB" },
          { kind: "cellis" as const, range: "D2:D3", operator: "lessThan" as const, value: "0", fill: "#FEE2E2", color: "#B91C1C" },
        ],
        charts: [
          {
            chart_type: "bar" as const,
            title: "年度收入对比",
            category_column: 1,
            value_columns: [2, 3],
            end_row: 3,
            anchor: "A6:F20",
            legend: "bottom" as const,
            data_labels: true,
            colors: ["#0F2744", "#2563EB"],
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each([
  [{ expr: "'key_xlfn.test'!A2" }, ["expr"]],
  [{ expr: "key_xlfn.test!A2" }, ["expr"]],
  [{ formula: { function: "SUM", source_sheet: "key_xlfn.test", column: 1, start_row: 2, end_row: 2 } }, ["formula", "source_sheet"]],
] as const)("a lossy native worksheet reference reports the affected field: %j", (cell, path) => {
  const result = AuthorOfficeSpreadsheetInput.safeParse({
    profile: "office.spreadsheet@1",
    filename: "引用检查.xlsx",
    sheets: [
      { name: "key_xlfn.test", columns: ["原值"], rows: [[42]] },
      { name: "引用", columns: ["结果"], rows: [[cell]] },
    ],
  })
  expect(result.error?.issues).toContainEqual({
    code: "custom", path: ["sheets", 1, "rows", 0, 0, ...path],
    message: "The native Excel evaluator removes _xlfn. from reference names. Use a worksheet or range reference without this sequence.",
  })
})

test("Excel storage names normalize at call sites and preserve literal prefixes as text operands", () => {
  const source = "'Q1''s _xlfn.MINIFS(表)'!$D$4:$D$18"
  const literal = '"示例 ""_xlfn.MAXIFS("" 与 _xlfn.MINIFS("'
  const operand = '("示例 ""_xlfn"&".MAXIFS("" 与 _xlfn"&".MINIFS(")'
  const args = source + "," + source + ',"<>"'
  const expression = "=IF(C4=0," + literal + ",_xlfn.MAXIFS(" + args + ")-_xlfn.MINIFS(" + args + "))"
  const counts = new Map<string, number>()
  countStoredExcelFunctions(expression, counts)
  expect(Object.fromEntries(counts)).toEqual({ "_xlfn.MINIFS": 1, "_xlfn.MAXIFS": 1 })
  expect(validateSafeExcelFormula(expression)).toEqual({
    ok: true, formula: "IF(C4=0," + operand + ",MAXIFS(" + args + ")-MINIFS(" + args + "))",
  })
  expect(validateSafeExcelFormula("_xlfn._xlws.SORT(_xlfn._xlws.FILTER(A2:B7,B2:B7>0))"))
    .toEqual({ ok: true, formula: "SORT(FILTER(A2:B7,B2:B7>0))" })
  expect(validateSafeExcelFormula("=_xlfn.MAXIFS+_xlfn.XMATCH(A2,B2:B7)"))
    .toEqual({ ok: true, formula: "_xlfn.MAXIFS+XMATCH(A2,B2:B7)" })
})

test.each([
  ['_xlfn.WEBSERVICE("local")', 'formula function "_xlfn.WEBSERVICE" is outside the safe Excel calculation allowlist'],
  ["_xlfn._xlws.MINIFS(B2:B4,A2:A4,1)", 'formula function "_xlfn._xlws.MINIFS" is outside the safe Excel calculation allowlist'],
  ['WEBSERVICE("https://example.com")', "external URLs are outside this profile"],
  ['WEBSERVICE("local-endpoint")', 'formula function "WEBSERVICE" is outside the safe Excel calculation allowlist'],
  ['HYPERLINK("local-doc","click")', 'formula function "HYPERLINK" is outside the safe Excel calculation allowlist'],
  ['INDIRECT("A1")', 'formula function "INDIRECT" is outside the safe Excel calculation allowlist'],
  ["[external.xlsx]Sheet1!A1", "external workbook bracket references are outside this profile"],
  ["SUM(A1:A5", "formula has unbalanced parentheses"],
])("unsafe or malformed expression formula returns its explicit contract error: %s", (expr, message) => {
  const result = AuthorOfficeSpreadsheetInput.safeParse({
    profile: "office.spreadsheet@1",
    filename: "unsafe.xlsx",
    sheets: [{ name: "Sheet1", columns: ["结果"], rows: [[{ expr }]] }],
  })
  expect(result.success).toBe(false)
  expect(result.error?.issues.some((issue) => issue.message.includes(message))).toBe(true)
})

test.each(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"].flatMap(operation =>
  [">", ">=", "=", "<>", "<", "<="].map(compare => ({ operation, compare })),
))("$operation retains its finite numeric $compare condition and original source", ({ operation, compare }) => {
  const plan = numericConditionPlan(operation, { column: 2, compare, value: 0 })
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each([
  { column: 1, equals: "已结算", and: { column: 2, compare: ">", value: 0 } },
  { column: 2, compare: ">", value: 0, and: { column: 1, equals: "已结算" } },
  { column: 2, compare: ">=", value: 0, and: { column: 2, compare: "<", value: 5 } },
  { column: 2, compare: ">=", value: 1e-7 },
  { column: 2, compare: "<=", value: 1e21 },
])("two bounded condition kinds preserve their actual data: %j", where => {
  const plan = numericConditionPlan("SUM", where)
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each(["0", true, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
  "a non-finite-number threshold returns the typed condition error: %s", value => {
    const parsed = AuthorOfficeSpreadsheetInput.safeParse(numericConditionPlan("COUNT", { column: 2, compare: ">", value }))
    expect(parsed).toMatchObject({ success: false, error: { issues: [{
      code: "invalid_union", path: ["sheets", 0, "rows", 0, 0],
    }] } })
  },
)

test.each(["==", "gt", "SUM(A1)"])("an unknown comparator returns the bounded operator contract: %s", compare => {
  const parsed = AuthorOfficeSpreadsheetInput.safeParse(numericConditionPlan("COUNT", { column: 2, compare, value: 0 }))
  expect(parsed).toMatchObject({ success: false, error: { issues: [{
    code: "invalid_union", path: ["sheets", 0, "rows", 0, 0],
  }] } })
})

test.each(["001", true, { formula: { function: "COUNT", column: 2, start_row: 2, end_row: 2 } }])(
  "a numeric condition source retains the literal-number error: %j", source => {
    const plan = numericConditionPlan("COUNT", { column: 2, compare: "=", value: 0 })
    ;(plan.sheets[1]!.rows[1] as unknown[])[1] = source
    expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
      code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula", "where"],
      message: "formula numeric condition range must contain only literal numbers or blanks",
    }] } })
  },
)

test("the second numeric condition reports its actual source column", () => {
  const plan = numericConditionPlan("SUM", { column: 1, equals: "已结算", and: { column: 4, compare: ">", value: 0 } })
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula", "where", "and", "column"],
    message: "formula condition column must belong to the source worksheet",
  }] } })
})

const recordCountPlan = {
  profile: "office.spreadsheet@1",
  filename: "记录计数.xlsx",
  locale: "zh-CN",
  sheets: [
    {
      name: "汇总",
      columns: ["记录总数"],
      rows: [[{ formula: {
        function: "COUNTA", source_sheet: "字面 北'仓", column: 1, start_row: 2, end_row: 8,
        where: { column: 2, equals: "类型 *", and: { column: 3, equals: "已处理" } },
      } }]],
    },
    {
      name: "字面 北'仓",
      columns: ["编号", "类型", "状态"],
      rows: [
        ["N01", "类型 *", "已处理"], [0, "类型 *", "已处理"], [-2.5, "类型 *", "已处理"],
        [false, "类型 *", "已处理"], [true, "类型 *", "已处理"], [null, "类型 *", "已处理"],
        [" ", "其他", "待处理"],
      ],
    },
  ],
}

test("COUNTA retains mixed literal identities, a later named source and both text conditions", () => {
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(recordCountPlan)).toEqual(recordCountPlan)
})

test.each([undefined, { column: 2, equals: "类型 *" }])("COUNTA retains its earlier same-sheet range: %j", (where) => {
  const sheets = [{
    ...recordCountPlan.sheets[1]!,
    rows: [
      ...recordCountPlan.sheets[1]!.rows,
      [{ formula: { function: "COUNTA", column: 1, start_row: 2, end_row: 8, ...(where ? { where } : {}) } }, null, null],
    ],
  }]
  const plan = { ...recordCountPlan, sheets }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each(["", { formula: { function: "COUNTA", column: 2, start_row: 2, end_row: 2 } }])(
  "an unqualified COUNTA source returns its exact literal-range error: %j", (value) => {
    const plan = structuredClone(recordCountPlan)
    ;(plan.sheets[1]!.rows[1] as unknown[])[0] = value
    expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
      code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula"],
      message: "COUNTA range must contain only non-empty literal text, numbers, booleans or blanks",
    }] } })
  },
)

test.each([
  { change: { source_sheet: "字面 北仓" }, field: ["source_sheet"], message: "formula source_sheet must exactly match a declared worksheet name" },
  { change: { end_row: 9 }, field: ["end_row"], message: "formula range must be ordered and within the source worksheet data rows" },
  { change: { source_sheet: "汇总", column: 1 }, field: ["end_row"], message: "formula range must be ordered and within the source worksheet data rows" },
])("COUNTA retains the source boundary error: $message", ({ change, field, message }) => {
  const plan = structuredClone(recordCountPlan)
  Object.assign((plan.sheets[0]!.rows[0]![0] as { formula: Record<string, unknown> }).formula, change)
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula", ...field], message,
  }] } })
})

test("COUNTA Provider null for the optional second condition maps to the same single-condition plan", () => {
  const expected = structuredClone(recordCountPlan)
  const expectedFormula = (expected.sheets[0]!.rows[0]![0] as { formula: { where: Record<string, unknown> } }).formula
  delete expectedFormula.where.and
  const provider = structuredClone(expected)
  ;(provider.sheets[0]!.rows[0]![0] as { formula: { where: Record<string, unknown> } }).formula.where.and = null
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(materializeToolExecutionInput(AuthorOfficeSpreadsheetInput, provider))).toEqual(expected)
})

test.each([
  { column: 1, field: [] },
  { column: 2, field: ["and"] },
])("COUNTA validates the same literal condition columns: $column", ({ column, field }) => {
  const plan = structuredClone(recordCountPlan)
  ;(plan.sheets[1]!.rows[0] as unknown[])[column] = true
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula", "where", ...field],
    message: "formula condition range must contain only literal text or blanks",
  }] } })
})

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
  expect<SpreadsheetPlan>(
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
  expect<SpreadsheetPlan>(
    AuthorOfficeSpreadsheetInput.parse({
      profile: "office.spreadsheet@1",
      filename: "结算.xlsx",
      locale: "zh-CN",
      sheets,
    }),
  ).toEqual({ profile: "office.spreadsheet@1", filename: "结算.xlsx", locale: "zh-CN", sheets })
})

test.each((['AVERAGE', 'MIN', 'MAX'] as const).flatMap((operation) => [
  undefined,
  { column: 1, equals: '含"引号' },
  { column: 1, equals: '含"引号', and: { column: 2, equals: "已结算" } },
].map((where) => ({ operation, where }))))("native numeric aggregates preserve the forward source and literal conditions: %j", ({ operation, where }) => {
  const formula = {
    function: operation,
    source_sheet: "明细 北'仓",
    column: 3,
    start_row: 2,
    end_row: 5,
    ...(where ? { where } : {}),
  }
  const sheets = [
    { name: "汇总", columns: ["数值结果"], column_number_formats: ["0.00"], rows: [[{ formula }]] },
    {
      name: "明细 北'仓",
      columns: ["类型", "状态", "金额"],
      rows: [
        ['含"引号', "已结算", 8.4],
        ['含"引号', "已结算", null],
        ["免费样品", "已结算", 0],
        ["退款", "已处理", -4.2],
      ],
    },
  ]
  expect<SpreadsheetPlan>(
    AuthorOfficeSpreadsheetInput.parse({ profile: "office.spreadsheet@1", filename: "原生数值.xlsx", sheets }),
  ).toEqual({
    profile: "office.spreadsheet@1",
    filename: "原生数值.xlsx",
    locale: "en-US",
    sheets,
  })
})

test.each([
  {
    formula: { function: "SUM", column: 3, start_row: 2, end_row: 2 },
    field: ["column"],
    message: "formula column must belong to the source worksheet",
    source: 15.2,
  },
  {
    formula: { function: "COUNT", column: 1, start_row: 2, end_row: 4 },
    field: ["end_row"],
    message: "formula range must be ordered and within the source worksheet data rows",
    source: 15.2,
  },
  {
    formula: { function: "SUM", column: 1, start_row: 3, end_row: 2 },
    field: ["end_row"],
    message: "formula range must be ordered and within the source worksheet data rows",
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
  expect<SpreadsheetPlan>(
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

test("literal apostrophes retain their original headings, cells and equality predicate", () => {
  const sheets = [{
    name: "原文",
    columns: ["'编号", "金额", "汇总"],
    rows: [
      ["'甲🙂乙", 12.45, null],
      ["''乙", -2.10, null],
      ["'", 0, null],
      ["'=SUM(A1:A2)", null, null],
      [null, null, { formula: { function: "SUM", column: 2, start_row: 2, end_row: 5,
        where: { column: 1, equals: "'甲🙂乙" } } }],
    ],
  }]
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse({
    profile: "office.spreadsheet@1", filename: "原文.xlsx", locale: "zh-CN", sheets,
  })).toEqual({ profile: "office.spreadsheet@1", filename: "原文.xlsx", locale: "zh-CN", sheets })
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
          message: "formula condition column must belong to the source worksheet",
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
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(twoConditionPlan)).toEqual(twoConditionPlan)
})

test("a strict-provider single condition materializes its optional placeholder and preserves literal blanks", () => {
  const single = structuredClone(twoConditionPlan)
  const cell = single.sheets[0]!.rows[2]![3] as { formula: { where: Record<string, unknown> } }
  cell.formula.where = { column: 1, equals: "退款" }
  const provider = structuredClone(single)
  ;(provider.sheets[0]!.rows[2]![3] as { formula: { where: Record<string, unknown> } }).formula.where.and = null
  ;(provider.sheets[0]!.rows[2]![3] as { formula: Record<string, unknown> }).formula.source_sheet = null
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(materializeToolExecutionInput(AuthorOfficeSpreadsheetInput, provider))).toEqual(single)
})

test("a second condition outside the sheet returns its exact column error", () => {
  const plan = structuredClone(twoConditionPlan)
  ;(plan.sheets[0]!.rows[2]![3] as { formula: { where: { and: { column: number } } } }).formula.where.and.column = 5
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 2, 3, "formula", "where", "and", "column"],
    message: "formula condition column must belong to the source worksheet",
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
  expect<SpreadsheetPlan>(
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

test("two-condition extrema use the first through last data rows below the source title and subtitle", () => {
  const plan = {
    profile: "office.spreadsheet@1",
    filename: "门店结算.xlsx",
    locale: "zh-CN",
    sheets: [
      {
        name: "汇总", columns: ["最低金额"],
        rows: [[{ formula: {
          function: "MIN", source_sheet: "流水", column: 3, start_row: 4, end_row: 6,
          where: { column: 1, equals: "虹桥", and: { column: 2, equals: "已核" } },
        } }]],
      },
      {
        name: "流水", title: "门店结算", subtitle: "本月流水", columns: ["门店", "状态", "金额"],
        rows: [["虹桥", "已核", -204.8], ["青浦", "待核", 0], ["昆山", "已核", null]],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("same-sheet numeric criteria read a single titled data row above the formula", () => {
  const plan = {
    profile: "office.spreadsheet@1",
    filename: "零额.xlsx",
    locale: "zh-CN",
    sheets: [{
      name: "流水", title: "复核", columns: ["金额", "数量"],
      rows: [[0, 1], ["合计", { formula: {
        function: "COUNT", column: 2, start_row: 3, end_row: 3, where: { column: 1, compare: "=", value: 0 },
      } }]],
    }],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("a titled sheet reports the second criterion type at the actual first source row", () => {
  const result = AuthorOfficeSpreadsheetInput.safeParse({
    profile: "office.spreadsheet@1",
    filename: "核算.xlsx",
    sheets: [{
      name: "流水", title: "复核", columns: ["金额", "状态"],
      rows: [[2, 7], [3, "已核"], [{ formula: {
        function: "SUM", column: 1, start_row: 3, end_row: 3,
        where: { column: 1, compare: ">", value: 0, and: { column: 2, equals: "已核" } },
      } }, "合计"]],
    }],
  })
  expect(result).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["sheets", 0, "rows", 2, 0, "formula", "where", "and"],
    message: "formula condition range must contain only literal text or blanks",
  }] } })
})

const crossSheetPlan = {
  profile: "office.spreadsheet@1",
  filename: "跨表.xlsx",
  locale: "zh-CN",
  sheets: [
    {
      name: "汇总",
      columns: ["金额", "数值笔数"],
      rows: [
        [
          {
            formula: {
              function: "SUM",
              source_sheet: "明细 北'仓",
              column: 3,
              start_row: 2,
              end_row: 3,
              where: { column: 1, equals: "退款", and: { column: 2, equals: "已处理" } },
            },
          },
          { formula: { function: "COUNT", source_sheet: "明细 北'仓", column: 3, start_row: 2, end_row: 3 } },
        ],
      ],
    },
    {
      name: "明细 北'仓",
      columns: ["类型", "状态", "金额"],
      rows: [
        ["退款", "已处理", -4.85],
        ["退款", null, null],
      ],
    },
  ],
}

test.each([undefined, "核价"])("side-by-side aggregates use literal rows including later entries on %s", (source_sheet) => {
  const total = { formula: {
    function: "SUM", source_sheet, column: 2, start_row: 4, end_row: 7,
    where: { column: 1, equals: "甲" },
  } }
  const sheet = {
    name: "核价", title: "料号核价", subtitle: "入账明细", columns: ["料号", "金额", "分组", "小计"],
    rows: [["甲", 12.3, "甲", total], ["乙", 49.85], [], ["甲", -2.1]],
  }
  const plan = AuthorOfficeSpreadsheetInput.parse({
    profile: "office.spreadsheet@1", filename: "核价.xlsx", sheets: [sheet],
  })
  expect<unknown[][]>(plan.sheets[0]!.rows).toEqual([
    ["甲", 12.3, "甲", total], ["乙", 49.85, null, null], [null, null, null, null], ["甲", -2.1, null, null],
  ])
})

test.each([
  { row: [10, 3, "越界"], field: [], message: "row contains more cells than the declared columns" },
  { row: [10, { formula: { function: "SUM", column: 2, start_row: 2, end_row: 2 } }],
    field: [1, "formula"], message: "formula range must contain only literal numbers or blanks" },
  { row: [10, { formula: { function: "SUM", column: 1, start_row: 2, end_row: 2, where: { column: 2, equals: "甲" } } }],
    field: [1, "formula", "where"], message: "formula condition range must contain only literal text or blanks" },
])("side-by-side layout reports the exact invalid cell or range: $message", ({ row, field, message }) => {
  const result = AuthorOfficeSpreadsheetInput.safeParse({
    profile: "office.spreadsheet@1", filename: "核价.xlsx",
    sheets: [{ name: "核价", columns: ["金额", "小计"], rows: [row] }],
  })
  expect(result.error?.issues).toContainEqual({ code: "custom", path: ["sheets", 0, "rows", 0, ...field], message })
})

test("top-of-sheet aggregates retain an exact later worksheet reference and both source conditions", () => {
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(crossSheetPlan)).toEqual(crossSheetPlan)
})

test("an explicit current worksheet retains its earlier-range contract", () => {
  const plan = structuredClone(twoConditionPlan)
  ;(plan.sheets[0]!.rows[2]![3] as { formula: Record<string, unknown> }).formula.source_sheet = "状态"
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test.each([
  {
    change: { source_sheet: "明细 北仓" },
    field: ["source_sheet"],
    message: "formula source_sheet must exactly match a declared worksheet name",
  },
  {
    change: { source_sheet: "汇总" },
    field: ["column"],
    message: "formula column must belong to the source worksheet",
  },
  {
    change: { source_sheet: "汇总", column: 1 },
    field: ["end_row"],
    message: "formula range must be ordered and within the source worksheet data rows",
  },
  { change: { column: 4 }, field: ["column"], message: "formula column must belong to the source worksheet" },
  {
    change: { end_row: 4 },
    field: ["end_row"],
    message: "formula range must be ordered and within the source worksheet data rows",
  },
  {
    change: { start_row: 3, end_row: 2 },
    field: ["end_row"],
    message: "formula range must be ordered and within the source worksheet data rows",
  },
  {
    change: { where: { column: 4, equals: "退款" } },
    field: ["where", "column"],
    message: "formula condition column must belong to the source worksheet",
  },
  {
    change: { where: { column: 1, equals: "退款", and: { column: 4, equals: "已处理" } } },
    field: ["where", "and", "column"],
    message: "formula condition column must belong to the source worksheet",
  },
])("a cross-sheet source returns its precise field error: $message, $field", ({ change, field, message }) => {
  const plan = structuredClone(crossSheetPlan)
  Object.assign((plan.sheets[0]!.rows[0]![0] as { formula: Record<string, unknown> }).formula, change)
  expect(AuthorOfficeSpreadsheetInput.safeParse(plan)).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "custom",
          path: ["sheets", 0, "rows", 0, 0, "formula", ...field],
          message,
        },
      ],
    },
  })
})

test.each([
  { column: 2, value: "15.20", field: [], message: "formula range must contain only literal numbers or blanks" },
  {
    column: 1,
    value: true,
    field: ["where", "and"],
    message: "formula condition range must contain only literal text or blanks",
  },
  {
    column: 0,
    value: 42,
    field: ["where"],
    message: "formula condition range must contain only literal text or blanks",
  },
  {
    column: 2,
    value: { formula: { function: "SUM", column: 3, start_row: 2, end_row: 2 } },
    field: [],
    message: "formula range must contain only literal numbers or blanks",
  },
])("cross-sheet source values return their literal contract: $message, $value", ({ column, value, field, message }) => {
  const plan = structuredClone(crossSheetPlan)
  ;(plan.sheets[1]!.rows[1] as unknown[])[column] = value
  const parsed = AuthorOfficeSpreadsheetInput.safeParse(plan)
  expect(parsed.success).toBe(false)
  expect<Array<{ code: string; path: PropertyKey[]; message: string }> | undefined>(parsed.error?.issues).toEqual([
    { code: "custom", path: ["sheets", 0, "rows", 0, 0, "formula", ...field], message },
    ...(column === 2 ? [{ code: "custom", path: ["sheets", 0, "rows", 0, 1, "formula"], message }] : []),
  ])
})

test("spreadsheet plan accepts merged title/subtitle banners, print setup, waterfall/combo charts, and pastel databar safety", async () => {
  const { safeDataBarColor } = await import("../../src/work-artifact/office-themes")
  expect(safeDataBarColor("#2563EB")).toBe("B9CDF9")
  expect(safeDataBarColor("#BFDBFE")).toBe("BFDBFE")

  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "executive-board-model.xlsx",
    locale: "zh-CN",
    theme: "financial" as const,
    sheets: [
      {
        name: "区域损益",
        title: "2026 Q4 区域经营损益模型",
        subtitle: "单位：人民币元 · 口径：管理报表审定数",
        show_gridlines: false,
        print_landscape: true,
        fit_to_page: true,
        freeze_header: true,
        auto_filter: true,
        financial_color_coding: true,
        summary_rows: [3],
        columns: ["大区", "Q3 收入", "Q4 收入", "环比增量"],
        column_number_formats: [null, "¥#,##0", "¥#,##0", "¥#,##0"] as const,
        rows: [
          ["华东大区", 12400000, 15800000, { expr: "C4-B4" }],
          ["华北大区", 9800000, 11200000, { expr: "C5-B5" }],
          ["合计", { expr: "SUM(B4:B5)" }, { expr: "SUM(C4:C5)" }, { expr: "C6-B6" }],
        ],
        conditional_formats: [{ kind: "databar" as const, range: "C4:C5" }],
        charts: [
          {
            chart_type: "column" as const,
            title: "Q3 vs Q4 对比",
            category_column: 1,
            value_columns: [2, 3],
            end_row: 5,
            anchor: "A8:E20",
            legend: "bottom" as const,
            disp_units: "tenThousands" as const,
            axis_num_fmt: "#,##0",
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("author office spreadsheet plan accepts iconset conditional formats and sparklines", () => {
  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "regional-dashboard.xlsx",
    locale: "zh-CN",
    theme: "executive" as const,
    sheets: [
      {
        name: "趋势概览",
        tab_color: "#1B365D",
        columns: ["大区", "Q1", "Q2", "Q3", "Q4", "趋势"],
        rows: [
          ["华东大区", 1020, 1180, 1240, 1580, null],
          ["华北大区", 890, 940, 980, 1120, null],
        ],
        conditional_formats: [
          { kind: "iconset" as const, range: "E2:E3", iconset: "3trafficLights1" as const, show_value: true },
        ],
        sparklines: [
          {
            type: "line" as const,
            data_range: "B2:E2",
            location: "F2",
            color: "#2563EB",
            markers: true,
            high_point: true,
            low_point: true,
          },
          {
            type: "column" as const,
            data_range: "B3:E3",
            location: "F3",
            color: "#0F766E",
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("author office spreadsheet plan accepts section_rows, cell_styles, dropdown validations, and stackedColumn charts", () => {
  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "multi-section-model.xlsx",
    locale: "zh-CN",
    theme: "financial" as const,
    sheets: [
      {
        name: "利润拆解",
        columns: ["科目", "情景", "Q3", "Q4"],
        section_rows: [1],
        summary_rows: [4],
        cell_styles: [{ row: 2, col: 4, color: "#15803D", bold: true }],
        validations: [{ range: "B3:B4", options: ["Base", "Bull", "Bear"], allow_blank: false }],
        rows: [
          ["一、核心收入明细", null, null, null],
          ["云订阅收入", "Base", 2340, 2750],
          ["专业服务收入", "Base", 920, 960],
          ["营业总收入", null, { expr: "SUM(C3:C4)" }, { expr: "SUM(D3:D4)" }],
        ],
        charts: [
          {
            chart_type: "stackedColumn" as const,
            title: "季度收入结构",
            category_column: 1,
            value_columns: [3, 4],
            start_row: 3,
            end_row: 4,
            anchor: "F2:L14",
            legend: "bottom" as const,
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("author office spreadsheet plan accepts chart analytics (axis titles, bounds, reference line, trendline, smooth, markers, value_percent)", () => {
  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "analytics-charts.xlsx",
    locale: "zh-CN",
    sheets: [
      {
        name: "经营分析",
        columns: ["季度", "云订阅", "专业服务"],
        rows: [
          ["Q1", 1620, 860],
          ["Q2", 1980, 910],
          ["Q3", 2340, 920],
          ["Q4", 2750, 960],
        ],
        charts: [
          {
            chart_type: "stackedColumn" as const,
            title: "季度收入结构与目标线",
            category_column: 1,
            value_columns: [2, 3],
            end_row: 5,
            anchor: "E2:L16",
            data_labels: "value" as const,
            axis_title: "万元",
            category_title: "季度",
            axis_min: 0,
            axis_max: 4500,
            reference_line: { value: 3000, label: "目标线", color: "#DC2626", dash: "dash" as const },
          },
          {
            chart_type: "line" as const,
            title: "云订阅增长趋势",
            category_column: 1,
            value_column: 2,
            end_row: 5,
            anchor: "E18:L30",
            smooth: true,
            markers: true,
            trendline: "linear" as const,
          },
          {
            chart_type: "doughnut" as const,
            title: "季度分布占比",
            category_column: 1,
            value_column: 2,
            end_row: 5,
            anchor: "M2:S16",
            data_labels: "value_percent" as const,
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("author office spreadsheet plan accepts freeze_columns and chart major_unit", () => {
  const plan = {
    profile: "office.spreadsheet@1" as const,
    filename: "wide-frozen-model.xlsx",
    locale: "zh-CN",
    sheets: [
      {
        name: "宽表模型",
        freeze_header: true,
        freeze_columns: 1,
        columns: ["科目", "Q1", "Q2", "Q3", "Q4"],
        rows: [["综合毛利率", 72.1, 74.8, 76.5, 78.2]],
        charts: [
          {
            chart_type: "line" as const,
            title: "毛利率趋势",
            category_column: 1,
            value_columns: [2, 3, 4, 5],
            end_row: 2,
            anchor: "A5:F16",
            axis_min: 68,
            axis_max: 82,
            major_unit: 2,
          },
        ],
      },
    ],
  }
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
})

test("chart column spellings identify the same series or report the conflicting field", () => {
  const plan = chartPlan()
  const chart = plan.sheets[0]!.charts[0]!
  Object.assign(chart, { value_columns: [2] })
  expect<SpreadsheetPlan>(AuthorOfficeSpreadsheetInput.parse(plan)).toEqual(plan)
  for (const columns of [[1], [2, 3]]) {
    Object.assign(chart, { value_columns: columns })
    const parsed = AuthorOfficeSpreadsheetInput.safeParse(plan)
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({
      code: "custom",
      path: ["sheets", 0, "charts", 0, "value_columns"],
      message: "value_columns must equal [value_column] when both fields are supplied",
    }))
  }
})

test("native chart readback verifies the complete reference line before returning data series", () => {
  const data = { type: "series" as const, format: { name: "Revenue", values: "10,11,12" } }
  const target = { label: "Goal", value: 12 }
  const verify = (...lines: Array<[string, string]>) => verifiedOfficeChartDataSeries({
    path: "/Report/chart[1]", type: "chart", format: {},
    children: [data, ...lines.map(([name, values]) => ({ type: "series" as const, format: { refLine: "true", name, values } }))],
  }, target, 3)
  expect(verify(["Goal", "12,12.0,12"])).toEqual([data])
  expect(() => verify()).toThrow("reference line count differs")
  expect(() => verify(["Goal", "12,12,12"], ["Goal", "12,12,12"])).toThrow("reference line count differs")
  expect(() => verify(["Forecast", "12,12,12"])).toThrow("reference line label differs")
  expect(() => verify(["Goal", "12,11,12"])).toThrow("reference line values differ")
  expect(() => verify(["Goal", "12,12"])).toThrow("reference line values differ")
})
