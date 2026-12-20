import z from "zod"
import {
  AuthorOfficeSpreadsheetInput,
  stripHex,
  Cell,
  isFormulaCell,
  spreadsheetCellNumberFormat,
  cellFormulaIsCrossSheet,
  spreadsheetCellContent,
  chartSeriesColumns,
} from "./spreadsheet-plan"
import { SPREADSHEET_THEME_PALETTES, safeDataBarColor } from "../office-themes"
import { sheetHeaderRow, spreadsheetBannerHeight } from "./primitives"
import { officeChartLabelProps } from "../office-chart"
import { niceMajorUnit, formatChartReferenceLine } from "./chart-verification"

export function appendSpreadsheetCommands(
  plan: z.output<typeof AuthorOfficeSpreadsheetInput>,
  commands: Array<Record<string, unknown>>,
) {
  const theme = SPREADSHEET_THEME_PALETTES[plan.theme ?? "executive"]
  // Declare every worksheet before writing formulas, including references
  // to sheets later in the plan. Only native evaluation calculates values.
  plan.sheets.forEach((sheet, index) => {
    const headerRow = sheetHeaderRow(sheet)
    const lastColLetter = String.fromCharCode(64 + sheet.columns.length)
    const lastRowNumber = sheet.rows.length + headerRow
    const freezeColLetter = sheet.freeze_columns ? String.fromCharCode(65 + sheet.freeze_columns) : "A"
    const freezeCell =
      sheet.freeze_header || sheet.freeze_columns
        ? `${freezeColLetter}${sheet.freeze_header ? headerRow + 1 : 1}`
        : undefined
    const extraSheetProps: Record<string, string> = {
      ...(freezeCell ? { freeze: freezeCell } : {}),
      ...(sheet.auto_filter ? { autoFilter: `A${headerRow}:${lastColLetter}${lastRowNumber}` } : {}),
      ...(sheet.tab_color ? { tabColor: stripHex(sheet.tab_color) } : {}),
      ...(sheet.show_gridlines === false ? { gridlines: "false" } : {}),
      ...(sheet.print_landscape ? { orientation: "landscape" } : {}),
      ...(sheet.fit_to_page ? { fitToPage: "1x1" } : {}),
      ...(sheet.print_landscape || sheet.fit_to_page ? { printTitleRows: `${headerRow}:${headerRow}` } : {}),
    }
    commands.push(
      index === 0
        ? { command: "set", path: "/Sheet1", props: { name: sheet.name } }
        : { command: "add", parent: "/", type: "sheet", props: { name: sheet.name } },
    )
    if (Object.keys(extraSheetProps).length > 0) {
      commands.push({
        command: "set",
        path: `/${sheet.name}`,
        props: extraSheetProps,
      })
    }
    const approxBannerWidth = (sheet.column_widths ?? []).reduce<number>(
      (sum, w) => sum + (w ?? 14),
      sheet.column_widths ? 0 : sheet.columns.length * 14,
    )
    let bannerRow = 0
    if (sheet.title) {
      bannerRow++
      commands.push({
        command: "set",
        path: `/${sheet.name}/A${bannerRow}`,
        props: {
          value: sheet.title,
          type: "string",
          "font.size": "14pt",
          bold: "true",
          "font.color": theme.summaryColor,
          "alignment.horizontal": "left",
          "alignment.vertical": "center",
          "alignment.wrapText": "true",
          ...(sheet.columns.length > 1 ? { merge: `A${bannerRow}:${lastColLetter}${bannerRow}` } : {}),
          ...(!sheet.subtitle ? { "border.bottom": "thin" } : {}),
        },
      })
      commands.push({
        command: "set",
        path: `/${sheet.name}/row[${bannerRow}]`,
        props: { height: String(spreadsheetBannerHeight("title", sheet.title, approxBannerWidth)) },
      })
    }
    if (sheet.subtitle) {
      bannerRow++
      commands.push({
        command: "set",
        path: `/${sheet.name}/A${bannerRow}`,
        props: {
          value: sheet.subtitle,
          type: "string",
          "font.size": "9.5pt",
          "font.color": "64748B",
          "alignment.horizontal": "left",
          "alignment.vertical": "center",
          "alignment.wrapText": "true",
          ...(sheet.columns.length > 1 ? { merge: `A${bannerRow}:${lastColLetter}${bannerRow}` } : {}),
          "border.bottom": "thin",
        },
      })
      commands.push({
        command: "set",
        path: `/${sheet.name}/row[${bannerRow}]`,
        props: { height: String(spreadsheetBannerHeight("subtitle", sheet.subtitle, approxBannerWidth)) },
      })
    }
  })
  // Populate all literal sources before evaluating any formula, so native
  // persisted caches and text readback agree for forward sheet references.
  for (const formulas of [false, true]) {
    plan.sheets.forEach((sheet) => {
      const headerRow = sheetHeaderRow(sheet)
      const summaryRowSet = new Set(sheet.summary_rows ?? [])
      const sectionRowSet = new Set(sheet.section_rows ?? [])
      const cellStyleMap = new Map((sheet.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]))
      const useZebra = sheet.zebra ?? true
      const useFinColor = sheet.financial_color_coding === true
      const rows: Array<Array<z.output<typeof Cell>>> = [sheet.columns, ...sheet.rows]
      rows.forEach((row, rowIndex) =>
        row.forEach((value, columnIndex) => {
          if (isFormulaCell(value) !== formulas) return
          const isHeader = rowIndex === 0
          const isSummary = !isHeader && summaryRowSet.has(rowIndex)
          const isSection = !isHeader && !isSummary && sectionRowSet.has(rowIndex)
          const customStyle = !isHeader ? cellStyleMap.get(`${rowIndex}:${columnIndex + 1}`) : undefined
          // Row heights alone don't extend the rendered sheet. Materialize
          // its far corner and decorated blanks without storing values.
          const lastCell = rowIndex === sheet.rows.length && columnIndex === sheet.columns.length - 1
          if (value === null && !customStyle && !isSummary && !isSection && !lastCell) return
          const isZebra = value !== null && !isHeader && !isSummary && !isSection && useZebra && rowIndex % 2 === 0
          const numberFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
          const isNumericOrFormula = typeof value === "number" || isFormulaCell(value)
          const baseAlign =
            sheet.column_alignments?.[columnIndex] ?? (isHeader ? undefined : isNumericOrFormula ? "right" : "left")
          // Keep header text left of Excel's right-edge AutoFilter dropdown button.
          const hAlign = isHeader && sheet.auto_filter && baseAlign === "right" ? "left" : baseAlign
          let fontColor: string | undefined
          if (customStyle?.color) {
            fontColor = stripHex(customStyle.color)
          } else if (isHeader) {
            fontColor = theme.headerColor
          } else if (isSummary || isSection) {
            fontColor = theme.summaryColor
          } else if (useFinColor) {
            if (isFormulaCell(value)) {
              fontColor = cellFormulaIsCrossSheet(value) ? theme.crossSheetColor : theme.formulaColor
            } else if (typeof value === "number") {
              fontColor = theme.inputColor
            }
          }
          commands.push({
            command: "set",
            path: `/${sheet.name}/${String.fromCharCode(65 + columnIndex)}${rowIndex + headerRow}`,
            props: {
              ...spreadsheetCellContent(value),
              "font.size": "11pt",
              "alignment.vertical": "center",
              ...(fontColor ? { "font.color": fontColor } : {}),
              ...(isHeader
                ? { bold: "true", fill: theme.headerBg, "border.bottom": "thin" }
                : isSummary
                  ? {
                      bold: String(customStyle?.bold ?? true),
                      fill: customStyle?.fill ? stripHex(customStyle.fill) : theme.summaryBg,
                      "border.top": "thin",
                      "border.bottom": "double",
                    }
                  : isSection
                    ? {
                        bold: String(customStyle?.bold ?? true),
                        fill: customStyle?.fill ? stripHex(customStyle.fill) : theme.zebraBg,
                        "border.top": "thin",
                        "border.bottom": "thin",
                      }
                    : {
                        ...(customStyle?.bold !== undefined ? { bold: String(customStyle.bold) } : {}),
                        ...(customStyle?.fill
                          ? { fill: stripHex(customStyle.fill) }
                          : isZebra
                            ? { fill: theme.zebraBg }
                            : {}),
                      }),
              ...(hAlign ? { "alignment.horizontal": hAlign } : {}),
              ...(sheet.wrap_text ? { "alignment.wrapText": "true" } : {}),
              ...(numberFormat === "General" ? {} : { numberFormat }),
            },
          })
        }),
      )
    })
  }
  plan.sheets.forEach((sheet) => {
    const headerRow = sheetHeaderRow(sheet)
    const summaryRowSet = new Set(sheet.summary_rows ?? [])
    const sectionRowSet = new Set(sheet.section_rows ?? [])
    commands.push({ command: "set", path: `/${sheet.name}/row[${headerRow}]`, props: { height: "26" } })
    for (let dataIdx = 1; dataIdx <= sheet.rows.length; dataIdx++) {
      const isSection = sectionRowSet.has(dataIdx)
      const isSummary = summaryRowSet.has(dataIdx)
      commands.push({
        command: "set",
        path: `/${sheet.name}/row[${headerRow + dataIdx}]`,
        props: { height: isSummary || isSection ? "24" : "22" },
      })
    }
    commands.push({ command: "set", path: `/${sheet.name}`, props: { autofit: "true" } })
    if (!sheet.column_widths) {
      const cjkPattern = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
      sheet.columns.forEach((header, colIdx) => {
        const colFmt = sheet.column_number_formats?.[colIdx] ?? undefined
        let hasCjk = cjkPattern.test(header)
        let hasFormula = false
        let hasNumeric = false
        let maxWeight = [...header].reduce((sum, ch) => sum + (cjkPattern.test(ch) ? 2.15 : 1.1), 0)
        for (const row of sheet.rows) {
          const val = row[colIdx]
          if (typeof val === "string") {
            if (cjkPattern.test(val)) hasCjk = true
            const w = [...val].reduce((sum, ch) => sum + (cjkPattern.test(ch) ? 2.1 : 1.05), 0)
            if (w > maxWeight) maxWeight = w
          } else if (typeof val === "number") {
            hasNumeric = true
            const formattedLen =
              val.toLocaleString("en-US", { maximumFractionDigits: 2 }).length +
              (colFmt?.includes("$") || colFmt?.includes("¥") ? 2 : colFmt?.includes("%") ? 2 : 0)
            if (formattedLen > maxWeight) maxWeight = formattedLen
          } else if (isFormulaCell(val)) {
            hasFormula = true
          }
        }
        const isCurrency = Boolean(colFmt && (colFmt.includes("$") || colFmt.includes("¥")))
        const needsGuard = hasCjk || hasFormula || Boolean(colFmt) || hasNumeric
        if (needsGuard) {
          const filterExtra = sheet.auto_filter ? 3 : 0
          const minFloor = (isCurrency ? 15 : hasFormula || colFmt ? 12 : hasCjk ? 14 : 10) + filterExtra
          const width = Math.min(46, Math.max(minFloor, Math.ceil(maxWeight + 4 + filterExtra)))
          commands.push({
            command: "set",
            path: `/${sheet.name}/col[${String.fromCharCode(65 + colIdx)}]`,
            props: { width: String(width) },
          })
        }
      })
    }
    sheet.column_widths?.forEach((width, column) => {
      if (width === null) return
      commands.push({
        command: "set",
        path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
        props: { width: String(width) },
      })
    })
    for (const rule of sheet.conditional_formats ?? []) {
      if (rule.kind === "databar") {
        commands.push({
          command: "add",
          parent: `/${sheet.name}`,
          type: "conditionalformatting",
          props: {
            type: "databar",
            ref: rule.range,
            color: safeDataBarColor(rule.color ?? theme.databarColor),
          },
        })
      } else if (rule.kind === "colorscale") {
        commands.push({
          command: "add",
          parent: `/${sheet.name}`,
          type: "conditionalformatting",
          props: {
            type: "colorscale",
            ref: rule.range,
            minColor: stripHex(rule.min_color ?? "#FEE2E2"),
            ...(rule.mid_color ? { midColor: stripHex(rule.mid_color) } : {}),
            maxColor: stripHex(rule.max_color ?? "#DCFCE7"),
          },
        })
      } else if (rule.kind === "iconset") {
        commands.push({
          command: "add",
          parent: `/${sheet.name}`,
          type: "iconset",
          props: {
            ref: rule.range,
            iconset: rule.iconset,
            ...(rule.reverse ? { reverse: "true" } : {}),
            ...(rule.show_value === false ? { showValue: "false" } : {}),
          },
        })
      } else {
        commands.push({
          command: "add",
          parent: `/${sheet.name}`,
          type: "conditionalformatting",
          props: {
            type: "cellis",
            ref: rule.range,
            operator: rule.operator,
            value: rule.value,
            ...(rule.value2 ? { value2: rule.value2 } : {}),
            ...(rule.fill ? { fill: stripHex(rule.fill) } : {}),
            ...(rule.color ? { color: stripHex(rule.color) } : {}),
          },
        })
      }
    }
    for (const sparkline of sheet.sparklines ?? []) {
      commands.push({
        command: "add",
        parent: `/${sheet.name}`,
        type: "sparkline",
        props: {
          type: sparkline.type,
          dataRange: sparkline.data_range,
          location: sparkline.location,
          color: `#${stripHex(sparkline.color ?? theme.chartColors[0]!)}`,
          ...(sparkline.negative_color ? { negativeColor: `#${stripHex(sparkline.negative_color)}` } : {}),
          ...(sparkline.markers ? { markers: "true" } : {}),
          ...(sparkline.high_point ? { highPoint: "true" } : {}),
          ...(sparkline.low_point ? { lowPoint: "true" } : {}),
        },
      })
    }
    for (const validation of sheet.validations ?? []) {
      commands.push({
        command: "add",
        parent: `/${sheet.name}`,
        type: "validation",
        props: {
          ref: validation.range,
          type: "list",
          formula1: `"${validation.options.join(",")}"`,
          ...(validation.allow_blank === false ? { allowBlank: "false" } : {}),
        },
      })
    }
    for (const chart of sheet.charts ?? []) {
      const category = String.fromCharCode(64 + chart.category_column)
      const seriesCols = chartSeriesColumns(chart)
      const firstValCol = String.fromCharCode(64 + seriesCols[0]!)
      const lastValCol = String.fromCharCode(64 + seriesCols[seriesCols.length - 1]!)
      const chartStartRow = chart.start_row ?? headerRow + 1
      const resolvedColors = (
        chart.colors ? chart.colors.map(stripHex) : theme.chartColors.slice(0, Math.max(1, seriesCols.length))
      ).join(",")
      const explicitSeriesProps =
        chartStartRow === headerRow + 1
          ? { dataRange: `${firstValCol}${headerRow}:${lastValCol}${chart.end_row}` }
          : Object.fromEntries(
              seriesCols.flatMap((col, seriesIndex) => {
                const colLetter = String.fromCharCode(64 + col)
                return [
                  [`series${seriesIndex + 1}.name`, sheet.columns[col - 1]!],
                  [`series${seriesIndex + 1}.values`, `${colLetter}${chartStartRow}:${colLetter}${chart.end_row}`],
                ]
              }),
            )
      commands.push({
        command: "add",
        parent: `/${sheet.name}`,
        type: "chart",
        props: {
          type: chart.chart_type,
          ...(chart.chart_type === "scatter" ? { scatterStyle: "marker" } : {}),
          title: chart.title,
          "title.lang": plan.locale,
          ...explicitSeriesProps,
          categories: `${category}${chartStartRow}:${category}${chart.end_row}`,
          anchor: chart.anchor,
          colors: resolvedColors,
          gridlines: "E2E8F0:0.5",
          roundedCorners: "true",
          ...(chart.legend ? { legend: chart.legend } : {}),
          ...officeChartLabelProps(chart),
          ...(chart.disp_units ? { dispunits: chart.disp_units } : {}),
          ...(chart.axis_num_fmt ? { axisnumfmt: chart.axis_num_fmt } : {}),
          ...(chart.axis_title ? { axistitle: chart.axis_title } : {}),
          ...(chart.category_title ? { catTitle: chart.category_title } : {}),
          ...(chart.axis_min !== undefined ? { axismin: String(chart.axis_min) } : {}),
          ...(chart.axis_max !== undefined ? { axismax: String(chart.axis_max) } : {}),
          ...(() => {
            const unit = niceMajorUnit(chart.axis_min, chart.axis_max, chart.major_unit)
            return unit ? { majorunit: unit } : {}
          })(),
          ...(chart.reference_line ? { referenceline: formatChartReferenceLine(chart.reference_line) } : {}),
          ...(chart.trendline ? { trendline: chart.trendline } : {}),
          ...(chart.smooth ? { smooth: "true" } : {}),
          ...(chart.markers ? { marker: "circle:5" } : {}),
        },
      })
    }
  })
}
