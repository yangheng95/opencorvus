import z from "zod"
import { OFFICE_SPREADSHEET_PLAN_LIMITS } from "../profile-registry"
import { Text, OfficeNumberFormat, Locale, Align, sheetHeaderRow } from "./primitives"
import { officeXmlText } from "../office-xml-text"
import { OfficeColor as HexColor, OfficeCellStyle, checkOfficeCellStyles } from "../office-table"
import { workArtifactFilename } from "../filename"
import { OFFICE_SPREADSHEET_THEMES } from "../office-themes"
import {
  Cell, isAggregateCell, isFormulaCell, aggregateConditions, SpreadsheetConditionalFormat, SpreadsheetSparkline,
  SpreadsheetValidation, SpreadsheetChart, chartSeriesColumns,
} from "./spreadsheet-components"
export {
  Cell, isAggregateCell, isExpressionCell, isFormulaCell, normalizedExpressionFormula, spreadsheetCellContent,
  spreadsheetCellNumberFormat, stripHex, cellFormulaIsCrossSheet, aggregateFormula, chartSeriesColumns,
  canonicalOfficeChartType,
} from "./spreadsheet-components"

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
