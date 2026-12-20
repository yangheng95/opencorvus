import z from "zod"
import {
  AuthorOfficeSpreadsheetInput,
  chartSeriesColumns,
  canonicalOfficeChartType,
  isAggregateCell,
  aggregateFormula,
  isExpressionCell,
  normalizedExpressionFormula,
  spreadsheetCellNumberFormat,
} from "./spreadsheet-plan"
import { createOfficeRunner, assertCompleteWorkArtifactBatch, WorkArtifactRuntimeError } from "../office-runtime-base"
import { readOfficeWorkbook, readOfficeSpreadsheetSheet } from "./native-readback"
import { sheetHeaderRow } from "./primitives"
import {
  verifiedOfficeChartDataSeries,
  officeChartNumericValuesMatch,
  spreadsheetChartReferenceMatches,
} from "./chart-verification"

export async function verifySpreadsheetReadback(
  plan: z.output<typeof AuthorOfficeSpreadsheetInput>,
  native: ReturnType<typeof createOfficeRunner>,
  output: string,
  readback: Record<string, unknown>,
  numbers: Parameters<typeof readOfficeSpreadsheetSheet>[4],
) {
  const content = z
    .object({
      sheets: z.array(
        z.object({
          name: z.string(),
          rows: z.array(z.object({ row: z.number().int(), cells: z.record(z.string(), z.string()) })),
        }),
      ),
    })
    .parse(readback.data)
  const workbook = await readOfficeWorkbook(native, output, "sheets")
  if (content.sheets.length !== plan.sheets.length || workbook.sheets.length !== plan.sheets.length)
    throw new Error("Office spreadsheet readback does not match the worksheet count")
  for (const [index, sheet] of plan.sheets.entries()) {
    const actual = content.sheets[index]!
    if (actual.name !== sheet.name)
      throw new Error("Office spreadsheet readback does not match the worksheet order and names")
    const headerRow = sheetHeaderRow(sheet)
    const nativeSheet = await readOfficeSpreadsheetSheet(native, output, sheet.name, workbook.sheets[index], numbers)
    const cells = new Map(nativeSheet.cells.map((cell) => [cell.address, cell]))
    if (nativeSheet.charts.length !== (sheet.charts?.length ?? 0))
      throw new Error("Office spreadsheet chart readback differs from the complete plan")
    for (const [chartIndex, planned] of (sheet.charts ?? []).entries()) {
      const chart = nativeSheet.charts[chartIndex]!
      const seriesCols = chartSeriesColumns(planned)
      const dataStartRow = planned.start_row ?? headerRow + 1
      const dataPointCount = planned.end_row - dataStartRow + 1
      const expectedX = Array.from({ length: dataPointCount }, (_, row) => {
        const cell = cells.get(`${String.fromCharCode(64 + planned.category_column)}${row + dataStartRow}`)
        return Number(cell?.computedValue ?? cell?.value)
      })
      const dataSeries = verifiedOfficeChartDataSeries(chart, planned.reference_line, dataPointCount)
      if (
        chart.format.chartType !== canonicalOfficeChartType(planned.chart_type) ||
        chart.format.title !== planned.title ||
        chart.format["title.lang"] !== plan.locale ||
        chart.format.anchor !== planned.anchor ||
        dataSeries.length !== seriesCols.length ||
        (planned.chart_type === "scatter"
          ? chart.format.scatterStyle !== "marker" || !officeChartNumericValuesMatch(chart.format.categories, expectedX)
          : chart.format.categories !==
            sheet.rows
              .slice(dataStartRow - headerRow - 1, dataStartRow - headerRow - 1 + dataPointCount)
              .map((row) => row[planned.category_column - 1])
              .join(","))
      )
        throw new Error(
          `Office spreadsheet chart readback differs from its source cells at sheet ${index + 1} chart ${chartIndex + 1}`,
        )
      for (const [seriesIndex, valueCol] of seriesCols.entries()) {
        const series = dataSeries[seriesIndex]?.format
        const expected = Array.from({ length: dataPointCount }, (_, row) => {
          const cell = cells.get(`${String.fromCharCode(64 + valueCol)}${row + dataStartRow}`)
          return Number(cell?.computedValue ?? cell?.value)
        })
        if (
          series?.name !== sheet.columns[valueCol - 1] ||
          (planned.chart_type === "scatter" && !officeChartNumericValuesMatch(series?.x, expectedX)) ||
          !spreadsheetChartReferenceMatches(
            series?.categoriesRef,
            sheet.name,
            planned.category_column,
            dataStartRow,
            planned.end_row,
          ) ||
          !spreadsheetChartReferenceMatches(series?.valuesRef, sheet.name, valueCol, dataStartRow, planned.end_row) ||
          !officeChartNumericValuesMatch(series?.values, expected)
        )
          throw new Error(
            `Office spreadsheet chart readback differs from its source cells at sheet ${index + 1} chart ${chartIndex + 1}`,
          )
      }
    }
    const columns = (sheet.column_widths ?? []).flatMap((width, column) =>
      width === null
        ? []
        : [
            {
              column,
              width,
              path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
            },
          ],
    )
    // Read the bounded column set from one opened workbook. Repeated
    // native cold starts otherwise consume the operation's total budget.
    const columnBatch = columns.length
      ? await native.json([
          "batch",
          output,
          "--commands",
          JSON.stringify(
            columns.map((column) => ({
              command: "get",
              path: column.path,
              depth: 0,
            })),
          ),
          "--stop-on-error",
          "--json",
        ])
      : undefined
    if (columnBatch) assertCompleteWorkArtifactBatch(columnBatch, columns.length)
    const columnResults = columnBatch
      ? z.object({ results: z.array(z.object({ output: z.unknown() })) }).parse(columnBatch.data).results
      : []
    for (const [position, { column, width: expectedWidth, path: columnPath }] of columns.entries()) {
      const actualColumn = z
        .object({
          results: z
            .array(
              z.object({
                path: z.string(),
                type: z.literal("column"),
                format: z.object({ width: z.number(), customWidth: z.boolean() }),
              }),
            )
            .length(1),
        })
        .parse(columnResults[position]!.output).results[0]!
      if (
        actualColumn.path !== columnPath ||
        actualColumn.format.width !== expectedWidth ||
        actualColumn.format.customWidth !== true
      )
        throw new WorkArtifactRuntimeError(
          `Office spreadsheet column width readback differs from the plan at sheet ${index + 1} column ${column + 1}`,
          {
            expected: { path: columnPath, width: expectedWidth, customWidth: true },
            actual: actualColumn,
          },
        )
    }
    ;[sheet.columns, ...sheet.rows].forEach((row, rowIndex) =>
      row.forEach((value, columnIndex) => {
        const excelRow = rowIndex + headerRow
        const address = `${String.fromCharCode(65 + columnIndex)}${excelRow}`
        const cell = cells.get(address)
        const aggregate = isAggregateCell(value) ? aggregateFormula(value) : undefined
        const expression = isExpressionCell(value) ? normalizedExpressionFormula(value) : undefined
        const formula = aggregate ?? expression
        const expectedFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
        if (aggregate !== undefined) {
          if (
            cell?.formula !== aggregate ||
            cell.evaluated !== true ||
            cell.type !== "Number" ||
            !cell.computedValue?.trim() ||
            !Number.isFinite(Number(cell.computedValue)) ||
            cell.numberFormat !== expectedFormat ||
            (cell.cachedValue !== undefined &&
              (!cell.cachedValue.trim() || Number(cell.cachedValue) !== Number(cell.computedValue)))
          )
            throw new WorkArtifactRuntimeError(
              `Office spreadsheet formula readback differs from the native plan at sheet ${index + 1} cell ${address}`,
              {
                expected: { formula: aggregate, evaluated: true, type: "Number", numberFormat: expectedFormat },
                actual: cell,
              },
            )
        } else if (expression !== undefined) {
          const invalidNumeric =
            cell?.type === "Number" &&
            (!cell.computedValue?.trim() ||
              !Number.isFinite(Number(cell.computedValue)) ||
              (cell.cachedValue !== undefined &&
                (!cell.cachedValue.trim() || Number(cell.cachedValue) !== Number(cell.computedValue))))
          if (
            cell?.formula !== expression ||
            cell.evaluated !== true ||
            cell.type === "Error" ||
            invalidNumeric ||
            (cell.type === "Number" && cell.numberFormat !== expectedFormat)
          )
            throw new WorkArtifactRuntimeError(
              `Office spreadsheet formula readback differs from the native plan at sheet ${index + 1} cell ${address}`,
              {
                expected: { formula: expression, evaluated: true, numberFormat: expectedFormat },
                actual: cell,
              },
            )
        }
        const viewCellText = actual.rows.find((row) => row.row === excelRow)?.cells[address] ?? ""
        if (typeof value === "number") {
          verifySpreadsheetNumber(cell, value, expectedFormat, index + 1, address)
          return
        }
        if (formula !== undefined) return
        const expectedView =
          value === null ? "" : typeof value === "boolean" ? String(value).toUpperCase() : String(value)
        if (viewCellText !== expectedView)
          throw new Error(
            `Office spreadsheet readback differs from the typed plan at sheet ${index + 1} cell ${address}`,
          )
        if (value === null || value === "") return
        const expectedType = typeof value === "boolean" ? "Boolean" : "String"
        const expectedRaw = expectedView
        const literalValueMatches =
          cell?.value === expectedRaw && cell.type === expectedType && cell.numberFormat === expectedFormat
        if (!literalValueMatches)
          throw new WorkArtifactRuntimeError(
            `Office spreadsheet cell readback differs from the typed and formatted plan at sheet ${index + 1} cell ${address}`,
            { expected: { value: expectedRaw, type: expectedType, numberFormat: expectedFormat }, actual: cell },
          )
      }),
    )
  }
}

export function verifySpreadsheetNumber(
  cell: Awaited<ReturnType<typeof readOfficeSpreadsheetSheet>>["cells"][number] | undefined,
  value: number,
  numberFormat: string,
  sheet: number,
  address: string,
) {
  if (
    cell?.type !== "Number" ||
    cell.formula !== undefined ||
    cell.numericValue !== value ||
    cell.numberFormat !== numberFormat
  )
    throw new WorkArtifactRuntimeError(
      `Office spreadsheet numeric readback differs from the typed and formatted plan at sheet ${sheet} cell ${address}`,
      { expected: { value, type: "Number", numberFormat }, actual: cell },
    )
}
