import z from "zod"
import { OFFICE_SPREADSHEET_PLAN_LIMITS } from "../profile-registry"
import { Text, OfficeNumberFormat, OfficeChartDataLabels, ChartReferenceLine, ChartTrendline } from "./primitives"
import { officeXmlText } from "../office-xml-text"
import { validateSafeExcelFormula, excelTextLiteral } from "../office-formula-safety"
import { OfficeColor as HexColor } from "../office-table"
import { OfficeChartLabelFields } from "../office-chart"
import { DocumentChart } from "./document-plan"

const TextEqualityCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal text or blanks, over the same start_row/end_row range."),
    equals: Text.min(1)
      .max(120)
      .describe("Literal text equality, ignoring case. Spaces, quotes, *, ? and ~ remain literal characters."),
  })
  .strict()
const NumericComparisonCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal numbers or blanks, over the same start_row/end_row range."),
    compare: z
      .enum([">", ">=", "=", "<>", "<", "<="])
      .describe("Native numeric comparison; a blank never matches, including =0."),
    value: z
      .number()
      .finite()
      .describe("Finite numeric threshold. Text, booleans and formula expressions are not numbers."),
  })
  .strict()
const AggregateCondition = z.union([TextEqualityCondition, NumericComparisonCondition])
const AdditionalCondition = AggregateCondition.optional().describe(
  "A second literal text equality or numeric comparison; both conditions must match the same row.",
)
const AggregateWhere = z.union([
  TextEqualityCondition.extend({ and: AdditionalCondition }),
  NumericComparisonCondition.extend({ and: AdditionalCondition }),
])
// Function names and text operands are already serialized when this check
// runs. Any remaining reserved sequence would change the referenced name.
const nativeReferenceIssue =
  "The native Excel evaluator removes _xlfn. from reference names. Use a worksheet or range reference without this sequence."
function preservesExcelReference(value: string) {
  return !value.includes("_xlfn.")
}

const AggregateCell = z
  .object({
    formula: z
      .object({
        function: z.enum(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"]),
        source_sheet: officeXmlText()
          .min(1)
          .max(31)
          .refine(preservesExcelReference, nativeReferenceIssue)
          .optional()
          .describe("Exact declared worksheet name, including case. Omit to use the current worksheet."),
        column: z
          .number()
          .int()
          .min(1)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
          .describe(
            "One-based source column: 1=A, 2=B, 3=C. SUM/COUNT/AVERAGE/MIN/MAX require literal numbers or blanks. AVERAGE includes zero and skips blanks; it requires at least one matching numeric value. MIN/MAX include zero and negatives, skip blanks, and return native zero for an empty numeric selection. Conditional MIN/MAX use FILTER and require Excel 2021+/Microsoft 365 for client recalculation. COUNTA accepts non-empty literal text, numbers, booleans or blanks; empty text and formula sources are outside this profile.",
          ),
        start_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3),
        end_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3)
          .describe(
            "Inclusive Excel row within the source sheet's data. Same-sheet ranges can be beside or below the aggregate. All source and condition cells must be literals or blanks.",
          ),
        where: AggregateWhere.optional(),
      })
      .strict(),
    number_format: OfficeNumberFormat.optional().describe(
      "Display format for this aggregate cell: 0 for integers, 0.00 for two decimals, or 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00. Overrides its column number format; omit to inherit the column format. Keeps the formula and computed precision unchanged.",
    ),
  })
  .strict()
const ExpressionCell = z
  .object({
    expr: officeXmlText()
      .trim()
      .min(1)
      .max(1_000)
      .describe(
        "Pure native Excel calculation formula (with or without leading =), e.g. 'C2-B2', 'IFERROR((C2-B2)/B2,0)', 'SUM(D2:D20)', or 'SUMIFS(...)'. Supports arithmetic, financial, statistical, lookup, text, and date functions plus intra-workbook sheet references; rejects external links and unsafe functions.",
      ),
    number_format: OfficeNumberFormat.optional(),
  })
  .strict()
  .superRefine((cell, ctx) => {
    const checked = validateSafeExcelFormula(cell.expr)
    if (!checked.ok) {
      ctx.addIssue({ code: "custom", path: ["expr"], message: checked.message })
    } else if (!preservesExcelReference(checked.formula)) {
      ctx.addIssue({ code: "custom", path: ["expr"], message: nativeReferenceIssue })
    }
  })

export const Cell = z.union([Text, z.number().finite(), z.boolean(), z.null(), AggregateCell, ExpressionCell])

export function isAggregateCell(value: z.output<typeof Cell>): value is z.output<typeof AggregateCell> {
  return typeof value === "object" && value !== null && "formula" in value
}

export function isExpressionCell(value: z.output<typeof Cell>): value is z.output<typeof ExpressionCell> {
  return typeof value === "object" && value !== null && "expr" in value
}

export function isFormulaCell(
  value: z.output<typeof Cell>,
): value is z.output<typeof AggregateCell> | z.output<typeof ExpressionCell> {
  return isAggregateCell(value) || isExpressionCell(value)
}

export function normalizedExpressionFormula(cell: z.output<typeof ExpressionCell>): string {
  const checked = validateSafeExcelFormula(cell.expr)
  if (!checked.ok) throw new Error(checked.message)
  return checked.formula
}

export function spreadsheetCellContent(value: z.output<typeof Cell>): Record<string, string> {
  if (value === null) return {}
  if (isAggregateCell(value)) return { formula: aggregateFormula(value) }
  if (isExpressionCell(value)) return { formula: normalizedExpressionFormula(value) }
  return {
    // OfficeCLI consumes one leading apostrophe as its literal-text prefix.
    value: typeof value === "string" && value.startsWith("'") ? "'" + value : String(value),
    type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string",
  }
}

export function spreadsheetCellNumberFormat(
  value: z.output<typeof Cell>,
  columnFormat: z.output<typeof OfficeNumberFormat> | null | undefined,
) {
  if (isFormulaCell(value)) return value.number_format ?? columnFormat ?? "General"
  return typeof value === "number" ? (columnFormat ?? "General") : "General"
}

export function stripHex(color: string): string {
  return color.startsWith("#") ? color.slice(1).toUpperCase() : color.toUpperCase()
}

export function cellFormulaIsCrossSheet(
  value: z.output<typeof AggregateCell> | z.output<typeof ExpressionCell>,
): boolean {
  if (isAggregateCell(value)) return value.formula.source_sheet !== undefined
  return /!/.test(normalizedExpressionFormula(value))
}

export function aggregateConditions(formula: z.output<typeof AggregateCell>["formula"]) {
  const where = formula.where
  return where ? [where, ...(where.and ? [where.and] : [])] : []
}

export function aggregateFormula(value: z.output<typeof AggregateCell>): string {
  const { function: operation, source_sheet, column, start_row, end_row } = value.formula
  const prefix = source_sheet === undefined ? "" : `'${source_sheet.replaceAll("'", "''")}'!`
  const conditions = aggregateConditions(value.formula)
  const reference = (sourceColumn: number, asRange = false) => {
    const letter = String.fromCharCode(64 + sourceColumn)
    const start = `${prefix}${letter}${start_row}`
    // Scalar conversions need a cell value for a conditional one-cell source.
    // Range consumers retain the source's blank identity, including FILTER input.
    return !asRange && conditions.length > 0 && start_row === end_row ? start : `${start}:${letter}${end_row}`
  }
  const range = reference(column, true)
  if (conditions.length === 0) return `${operation}(${range})`
  const values = reference(column)
  const selection = conditions
    .map((condition) => {
      const matchRange = reference(condition.column)
      if ("compare" in condition) {
        return `N(ISNUMBER(${matchRange}))*N(${matchRange}${condition.compare}${condition.value})`
      }
      return `N(${matchRange}=${excelTextLiteral(condition.equals)})`
    })
    .join("*")
  // Native conversions preserve blank positions and distinguish numeric counts
  // from non-empty literal counts. The native engine does all arithmetic.
  const numericMask = `N(ISNUMBER(${values}))`
  if (operation === "MIN" || operation === "MAX") return `${operation}(FILTER(${range},${selection}*${numericMask},0))`
  // Arithmetic on the numeric range preserves its shape. Some spreadsheet
  // evaluators implicitly intersect a bare range passed to N at its first cell.
  const conversion =
    operation === "SUM" || operation === "AVERAGE"
      ? `(${values}+0)`
      : operation === "COUNT"
        ? numericMask
        : `N(NOT(ISBLANK(${values})))`
  const result = `SUMPRODUCT(${selection}*${conversion})`
  return operation === "AVERAGE" ? `${result}/SUMPRODUCT(${selection}*${numericMask})` : result
}
const SpreadsheetRangeRef = z
  .string()
  .regex(/^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/)
  .superRefine((value, ctx) => {
    const match = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(value)
    if (!match) return
    const fromColumn = match[1]!.charCodeAt(0) - 64
    const toColumn = match[3]!.charCodeAt(0) - 64
    const fromRow = Number(match[2])
    const toRow = Number(match[4])
    if (
      fromColumn > toColumn ||
      fromRow > toRow ||
      toColumn > OFFICE_SPREADSHEET_PLAN_LIMITS.columns ||
      toRow > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3
    )
      ctx.addIssue({ code: "custom", message: "range must be a forward cell rectangle within the worksheet plan grid" })
  })

export const SpreadsheetConditionalFormat = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("databar"),
      range: SpreadsheetRangeRef,
      color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("colorscale"),
      range: SpreadsheetRangeRef,
      min_color: HexColor.optional(),
      mid_color: HexColor.optional(),
      max_color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("cellis"),
      range: SpreadsheetRangeRef,
      operator: z.enum([
        "greaterThan",
        "lessThan",
        "greaterThanOrEqual",
        "lessThanOrEqual",
        "equal",
        "notEqual",
        "between",
      ]),
      value: officeXmlText().trim().min(1).max(120),
      value2: officeXmlText().trim().min(1).max(120).optional(),
      fill: HexColor.optional(),
      color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("iconset"),
      range: SpreadsheetRangeRef,
      iconset: z.enum(["3arrows", "3trafficLights1", "3flags", "3symbols", "4arrows", "5rating"]),
      reverse: z.boolean().optional(),
      show_value: z.boolean().optional(),
    })
    .strict(),
])

const SpreadsheetCellRef = z
  .string()
  .regex(/^([A-Z])([1-9][0-9]*)$/)
  .superRefine((value, ctx) => {
    const match = /^([A-Z])([1-9][0-9]*)$/.exec(value)
    if (!match) return
    const col = match[1]!.charCodeAt(0) - 64
    const row = Number(match[2])
    if (col > OFFICE_SPREADSHEET_PLAN_LIMITS.columns || row > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3) {
      ctx.addIssue({ code: "custom", message: "cell reference must be within the worksheet plan grid" })
    }
  })

export const SpreadsheetSparkline = z
  .object({
    type: z.enum(["line", "column", "winloss"]).default("line"),
    data_range: SpreadsheetRangeRef,
    location: SpreadsheetCellRef,
    color: HexColor.optional(),
    negative_color: HexColor.optional(),
    markers: z.boolean().optional(),
    high_point: z.boolean().optional(),
    low_point: z.boolean().optional(),
  })
  .strict()

const SpreadsheetChartAnchor = z
  .string()
  .regex(/^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/)
  .superRefine((value, ctx) => {
    const match = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(value)
    if (!match) return
    const fromColumn = match[1]!.charCodeAt(0) - 64
    const toColumn = match[3]!.charCodeAt(0) - 64
    const fromRow = Number(match[2])
    const toRow = Number(match[4])
    if (
      fromColumn >= toColumn ||
      fromRow >= toRow ||
      toColumn > OFFICE_SPREADSHEET_PLAN_LIMITS.columns ||
      toRow > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3
    )
      ctx.addIssue({
        code: "custom",
        message: "chart anchor must be a forward rectangle within the worksheet plan grid",
      })
  })

const SpreadsheetValidationOption = officeXmlText()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !/[",\r\n]/.test(value), "validation dropdown option must not contain quotes, commas, or newlines")

export const SpreadsheetValidation = z
  .object({
    range: SpreadsheetRangeRef,
    options: z.array(SpreadsheetValidationOption).min(1).max(30),
    allow_blank: z.boolean().optional(),
  })
  .strict()
  .superRefine((validation, ctx) => {
    if (validation.options.join(",").length > 250) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "validation dropdown list exceeds Excel's 250-character inline list limit",
      })
    }
  })

export const SpreadsheetChart = z
  .object({
    chart_type: z.enum([
      "column",
      "bar",
      "line",
      "area",
      "pie",
      "doughnut",
      "scatter",
      "waterfall",
      "combo",
      "radar",
      "stackedColumn",
      "percentStackedColumn",
      "stackedBar",
      "stackedArea",
    ]),
    title: officeXmlText().trim().min(1).max(160),
    category_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
    value_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns).optional(),
    value_columns: z
      .array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns))
      .min(1)
      .max(12)
      .optional(),
    start_row: z
      .number()
      .int()
      .min(2)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3)
      .optional(),
    end_row: z
      .number()
      .int()
      .min(2)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3),
    anchor: SpreadsheetChartAnchor,
    legend: z.enum(["none", "top", "bottom", "left", "right"]).optional(),
    data_labels: OfficeChartDataLabels.optional(),
    ...OfficeChartLabelFields,
    colors: z.array(HexColor).min(1).max(12).optional(),
    disp_units: z.enum(["thousands", "tenThousands", "millions", "billions"]).optional(),
    axis_num_fmt: officeXmlText().trim().min(1).max(64).optional(),
    axis_title: officeXmlText().trim().min(1).max(100).optional(),
    category_title: officeXmlText().trim().min(1).max(100).optional(),
    axis_min: z.number().finite().optional(),
    axis_max: z.number().finite().optional(),
    major_unit: z.number().finite().positive().optional(),
    reference_line: ChartReferenceLine.optional(),
    trendline: ChartTrendline.optional(),
    smooth: z.boolean().optional(),
    markers: z.boolean().optional(),
  })
  .strict()
  .superRefine((chart, ctx) => {
    if (chart.axis_min !== undefined && chart.axis_max !== undefined && chart.axis_min >= chart.axis_max) {
      ctx.addIssue({ code: "custom", path: ["axis_max"], message: "chart axis_max must be greater than axis_min" })
    }
    if (chart.value_column === undefined && (!chart.value_columns || chart.value_columns.length === 0)) {
      ctx.addIssue({ code: "custom", path: ["value_column"], message: "chart requires value_column or value_columns" })
    }
    if (chart.value_columns) {
      if (
        chart.value_column !== undefined &&
        (chart.value_columns.length !== 1 || chart.value_columns[0] !== chart.value_column)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["value_columns"],
          message: "value_columns must equal [value_column] when both fields are supplied",
        })
      }
      if (chart.chart_type === "scatter" && chart.value_columns.length > 1) {
        ctx.addIssue({
          code: "custom",
          path: ["value_columns"],
          message: "scatter chart accepts a single value column",
        })
      }
      for (let i = 1; i < chart.value_columns.length; i++) {
        if (chart.value_columns[i]! !== chart.value_columns[i - 1]! + 1) {
          ctx.addIssue({
            code: "custom",
            path: ["value_columns"],
            message: "multi-series value_columns must be contiguous ascending one-based column indices",
          })
          break
        }
      }
    }
  })

export function chartSeriesColumns(chart: z.output<typeof SpreadsheetChart>): readonly number[] {
  return chart.value_columns ?? (chart.value_column !== undefined ? [chart.value_column] : [])
}

export function canonicalOfficeChartType(
  chartType: z.output<typeof SpreadsheetChart | typeof DocumentChart>["chart_type"],
): string {
  switch (chartType) {
    case "stackedColumn":
      return "column_stacked"
    case "percentStackedColumn":
      return "column_percentStacked"
    case "stackedBar":
      return "bar_stacked"
    case "stackedArea":
      return "area_stacked"
    default:
      return chartType
  }
}
