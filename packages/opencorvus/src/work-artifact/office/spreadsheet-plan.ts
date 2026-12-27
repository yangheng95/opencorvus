import z from "zod"
import { OFFICE_SPREADSHEET_PLAN_LIMITS } from "../profile-registry"
import {
  Text,
  OfficeNumberFormat,
  OfficeChartDataLabels,
  ChartReferenceLine,
  ChartTrendline,
  Locale,
  Align,
  sheetHeaderRow,
} from "./primitives"
import { officeXmlText } from "../office-xml-text"
import { validateSafeExcelFormula, excelTextLiteral } from "../office-formula-safety"
import { OfficeColor as HexColor, OfficeCellStyle, checkOfficeCellStyles } from "../office-table"
import { OfficeChartLabelFields } from "../office-chart"
import { DocumentChart } from "./document-plan"
import { workArtifactFilename } from "../filename"
import { OFFICE_SPREADSHEET_THEMES } from "../office-themes"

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

function aggregateConditions(formula: z.output<typeof AggregateCell>["formula"]) {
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

const SpreadsheetConditionalFormat = z.discriminatedUnion("kind", [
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

const SpreadsheetSparkline = z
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

const SpreadsheetValidation = z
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

const SpreadsheetChart = z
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

export const AuthorOfficeSpreadsheetInput = z
  .object({
    profile: z.literal("office.spreadsheet@1"),
    filename: workArtifactFilename("xlsx"),
    locale: Locale,
    theme: z.enum(OFFICE_SPREADSHEET_THEMES).optional(),
    sheets: z
      .array(
        z
          .object({
            name: officeXmlText()
              .trim()
              .min(1)
              .max(31)
              .refine(
                (value) => !/[\[\]:*?/\\\u0000-\u001f]/.test(value) && !/^'|'$/.test(value),
                "sheet name must be an Excel tab name",
              ),
            columns: z.array(Text.min(1).max(120)).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
            rows: z
              .array(z.array(Cell).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns))
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)
              .describe(
                "Data rows in column order. Omitted trailing cells are blank. Use null for interior blanks and [] for a blank row.",
              ),
            charts: z
              .array(SpreadsheetChart)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet)
              .optional()
              .describe(
                "Native editable charts (column, bar, line, area, pie, doughnut, scatter) bound to this sheet's cells. Supports single value_column or contiguous multi-series value_columns, optional legend, data_labels, and colors.",
              ),
            column_number_formats: z
              .array(OfficeNumberFormat.nullable())
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column using any of the 16 qualified integer, decimal, thousands, percentage, USD/CNY currency, red-negative, or yyyy-mm-dd formats, or null for General.",
              ),
            column_widths: z
              .array(
                z
                  .number()
                  .finite()
                  .min(OFFICE_SPREADSHEET_PLAN_LIMITS.minColumnWidth)
                  .max(OFFICE_SPREADSHEET_PLAN_LIMITS.maxColumnWidth)
                  .nullable(),
              )
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column: native Excel character width from 1 to 80, or null to retain native autofit. Use explicit widths to fit formatted amounts, then review the actual render.",
              ),
            column_alignments: z.array(Align).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns).optional(),
            freeze_header: z.boolean().optional(),
            freeze_columns: z.number().int().min(1).max(6).optional(),
            auto_filter: z.boolean().optional(),
            summary_rows: z.array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)).max(20).optional(),
            section_rows: z.array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)).max(30).optional(),
            cell_styles: z.array(OfficeCellStyle).max(200).optional(),
            validations: z.array(SpreadsheetValidation).max(16).optional(),
            zebra: z.boolean().optional(),
            wrap_text: z.boolean().optional(),
            tab_color: HexColor.optional(),
            financial_color_coding: z.boolean().optional(),
            conditional_formats: z.array(SpreadsheetConditionalFormat).max(8).optional(),
            sparklines: z.array(SpreadsheetSparkline).max(20).optional(),
            title: Text.min(1).max(200).optional(),
            subtitle: Text.min(1).max(300).optional(),
            show_gridlines: z.boolean().optional(),
            print_landscape: z.boolean().optional(),
            fit_to_page: z.boolean().optional(),
          })
          .strict()
          .overwrite((sheet) => ({
            ...sheet,
            rows: sheet.rows.map((row) => {
              const missing = sheet.columns.length - row.length
              return missing > 0 ? row.concat(Array<null>(missing).fill(null)) : row
            }),
          }))
          .superRefine((sheet, ctx) => {
            const headerRow = sheetHeaderRow(sheet)
            if (sheet.column_number_formats && sheet.column_number_formats.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_number_formats"],
                message: "column number formats must match the column count",
              })
            if (sheet.column_widths && sheet.column_widths.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_widths"],
                message: "column widths must match the column count",
              })
            if (sheet.column_alignments && sheet.column_alignments.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_alignments"],
                message: "column alignments must match the column count",
              })
            if (sheet.freeze_columns !== undefined && sheet.freeze_columns >= sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["freeze_columns"],
                message: "freeze_columns must be less than the worksheet column count",
              })
            if (sheet.summary_rows?.some((rowNum) => rowNum > sheet.rows.length))
              ctx.addIssue({
                code: "custom",
                path: ["summary_rows"],
                message: "summary_rows indices must be within the sheet data rows",
              })
            if (sheet.section_rows?.some((rowNum) => rowNum > sheet.rows.length))
              ctx.addIssue({
                code: "custom",
                path: ["section_rows"],
                message: "section_rows indices must be within the sheet data rows",
              })
            checkOfficeCellStyles(sheet, ctx)
            sheet.rows.forEach((row, index) => {
              if (row.length > sheet.columns.length) {
                ctx.addIssue({
                  code: "custom",
                  path: ["rows", index],
                  message: "row contains more cells than the declared columns",
                })
              }
            })
            sheet.charts?.forEach((chart, index) => {
              const field = ["charts", index]
              const seriesCols = chartSeriesColumns(chart)
              const valueField = chart.value_columns ? "value_columns" : "value_column"
              if (chart.category_column > sheet.columns.length)
                ctx.addIssue({
                  code: "custom",
                  path: [...field, "category_column"],
                  message: "chart column must belong to this worksheet",
                })
              for (const col of seriesCols) {
                if (col > sheet.columns.length) {
                  ctx.addIssue({
                    code: "custom",
                    path: [...field, valueField],
                    message: "chart column must belong to this worksheet",
                  })
                  break
                }
                if (col === chart.category_column) {
                  ctx.addIssue({
                    code: "custom",
                    path: [...field, valueField],
                    message: "chart values and categories must use distinct columns",
                  })
                  break
                }
              }
              const anchorMatch = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(chart.anchor)
              if (anchorMatch && Number(anchorMatch[4]) > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + headerRow)
                ctx.addIssue({
                  code: "custom",
                  path: [...field, "anchor"],
                  message: "chart anchor must be a forward rectangle within the worksheet plan grid",
                })
              const chartStartRow = chart.start_row ?? headerRow + 1
              if (
                chartStartRow <= headerRow ||
                chartStartRow > sheet.rows.length + headerRow ||
                chartStartRow > chart.end_row
              )
                ctx.addIssue({
                  code: "custom",
                  path: [...field, "start_row"],
                  message: "chart start row must be within data rows and not exceed end row",
                })
              if (chart.end_row <= headerRow || chart.end_row > sheet.rows.length + headerRow)
                ctx.addIssue({
                  code: "custom",
                  path: [...field, "end_row"],
                  message: "chart end row must belong to this worksheet",
                })
              for (const row of sheet.rows.slice(
                Math.max(0, chartStartRow - headerRow - 1),
                Math.max(0, chart.end_row - headerRow),
              )) {
                const category = row[chart.category_column - 1]
                if (
                  chart.chart_type === "scatter"
                    ? typeof category !== "number" || !Number.isFinite(category)
                    : typeof category !== "string" || category.length === 0
                )
                  ctx.addIssue({
                    code: "custom",
                    path: [...field, "category_column"],
                    message:
                      chart.chart_type === "scatter"
                        ? "scatter X coordinates must be finite literal numeric cells"
                        : "chart categories must be nonempty literal text cells",
                  })
                for (const col of seriesCols) {
                  const value = row[col - 1]
                  if (value === undefined || (typeof value !== "number" && !isFormulaCell(value))) {
                    ctx.addIssue({
                      code: "custom",
                      path: [...field, valueField],
                      message: "chart values must be numeric cells or native aggregate cells",
                    })
                    break
                  }
                }
              }
            })
          }),
      )
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.sheets),
  })
  .strict()
  .superRefine((plan, ctx) => {
    if (new Set(plan.sheets.map((sheet) => sheet.name.toLowerCase())).size !== plan.sheets.length)
      ctx.addIssue({ code: "custom", path: ["sheets"], message: "sheet names must be unique" })
    plan.sheets.forEach((sheet, sheetIndex) => {
      sheet.rows.forEach((row, index) => {
        if (row.length !== sheet.columns.length) return
        row.forEach((value, columnIndex) => {
          if (!isAggregateCell(value)) return
          const formula = value.formula
          const field = ["sheets", sheetIndex, "rows", index, columnIndex, "formula"]
          const source =
            formula.source_sheet === undefined
              ? sheet
              : plan.sheets.find((candidate) => candidate.name === formula.source_sheet)
          if (!source) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "source_sheet"],
              message: "formula source_sheet must exactly match a declared worksheet name",
            })
            return
          }
          if (formula.column > source.columns.length) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "column"],
              message: "formula column must belong to the source worksheet",
            })
            return
          }
          const sourceHeaderRow = sheetHeaderRow(source)
          // Literal inputs are written across the whole workbook before any
          // formula. Check the actual referenced cells below, independent of layout.
          if (
            formula.start_row < sourceHeaderRow + 1 ||
            formula.end_row < formula.start_row ||
            formula.end_row > source.rows.length + sourceHeaderRow
          ) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "end_row"],
              message: "formula range must be ordered and within the source worksheet data rows",
            })
            return
          }
          const conditions = aggregateConditions(formula)
          const invalidColumn = conditions.findIndex((condition) => condition.column > source.columns.length)
          if (invalidColumn >= 0) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "where", ...(invalidColumn === 1 ? ["and"] : []), "column"],
              message: "formula condition column must belong to the source worksheet",
            })
            return
          }
          let selectedNumber = false
          for (let sourceRow = formula.start_row; sourceRow <= formula.end_row; sourceRow++) {
            const dataRow = source.rows[sourceRow - sourceHeaderRow - 1]
            const literal = dataRow?.[formula.column - 1]
            const validSource =
              formula.function === "COUNTA"
                ? literal === null ||
                  typeof literal === "number" ||
                  typeof literal === "boolean" ||
                  (typeof literal === "string" && literal.length > 0)
                : literal === null || typeof literal === "number"
            if (!validSource) {
              ctx.addIssue({
                code: "custom",
                path: field,
                message:
                  formula.function === "COUNTA"
                    ? "COUNTA range must contain only non-empty literal text, numbers, booleans or blanks"
                    : "formula range must contain only literal numbers or blanks",
              })
              return
            }
            const invalidMatch = conditions.findIndex((condition) => {
              const match = dataRow?.[condition.column - 1]
              return match !== null && typeof match !== ("compare" in condition ? "number" : "string")
            })
            if (invalidMatch >= 0) {
              ctx.addIssue({
                code: "custom",
                path: [...field, "where", ...(invalidMatch === 1 ? ["and"] : [])],
                message:
                  "compare" in conditions[invalidMatch]!
                    ? "formula numeric condition range must contain only literal numbers or blanks"
                    : "formula condition range must contain only literal text or blanks",
              })
              return
            }
            if (formula.function === "AVERAGE" && typeof literal === "number" && conditions.every(condition => {
              const match = dataRow?.[condition.column - 1]
              if ("equals" in condition) {
                return typeof match === "string" && match.toUpperCase() === condition.equals.toUpperCase()
              }
              if (typeof match !== "number") return false
              switch (condition.compare) {
                case "=": return match === condition.value
                case "<>": return match !== condition.value
                case ">": return match > condition.value
                case ">=": return match >= condition.value
                case "<": return match < condition.value
                case "<=": return match <= condition.value
              }
            })) selectedNumber = true
          }
          if (formula.function === "AVERAGE" && !selectedNumber) {
            ctx.addIssue({ code: "custom", path: field, message: "AVERAGE requires at least one matching numeric cell" })
          }
        })
      })
    })
  })
/** Compare the resolved source, leaving the caller's explicit formula spelling
 * intact for execution, storage and native readback. Parsing owns a fresh plan. */
export function spreadsheetAuthorComparisonInput(input: unknown) {
  const plan = AuthorOfficeSpreadsheetInput.safeParse(input)
  if (!plan.success) return
  for (const sheet of plan.data.sheets) {
    for (const row of sheet.rows) {
      for (const cell of row) {
        if (isAggregateCell(cell) && cell.formula.source_sheet === sheet.name) delete cell.formula.source_sheet
      }
    }
  }
  return plan.data
}
