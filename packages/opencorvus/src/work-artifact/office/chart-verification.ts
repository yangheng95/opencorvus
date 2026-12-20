import z from "zod"
import { ChartReferenceLine } from "./primitives"
import { stripHex, canonicalOfficeChartType } from "./spreadsheet-plan"
import { NativeOfficeChart } from "../office-chart"
import { WorkArtifactRuntimeError, createOfficeRunner } from "../office-runtime-base"
import { type DocumentNativeBlock } from "./document-plan"

export function formatChartReferenceLine(ref: z.output<typeof ChartReferenceLine>): string {
  const color = stripHex(ref.color ?? "#DC2626")
  const dash = ref.dash ?? "dash"
  if (ref.label) return `${ref.value}:${color}:${ref.label}:${dash}`
  return `${ref.value}:${color}::${dash}`
}

export function niceMajorUnit(min: number | undefined, max: number | undefined, explicit?: number): string | undefined {
  if (explicit !== undefined) return String(explicit)
  if (min === undefined || max === undefined) return undefined
  const span = max - min
  if (!Number.isFinite(span) || span <= 0) return undefined
  const rough = span / 5
  const mag = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / mag
  const step = norm <= 1.2 ? 1 : norm <= 2.8 ? 2 : norm <= 6.5 ? 5 : 10
  const unit = Number((step * mag).toPrecision(12))
  return unit > 0 ? String(unit) : undefined
}

export function officeChartNumericValuesMatch(value: unknown, expected: readonly number[]) {
  if (typeof value !== "string") return false
  const values = value.split(",")
  return (
    values.length === expected.length &&
    expected.every(
      (item, row) => Number.isFinite(item) && values[row]!.trim().length > 0 && Number(values[row]) === item,
    )
  )
}

export function verifiedOfficeChartDataSeries(
  chart: z.output<typeof NativeOfficeChart>,
  line: z.output<typeof ChartReferenceLine> | undefined,
  pointCount: number,
) {
  const refs = chart.children.filter((child) => child.format.refLine === "true")
  if (refs.length !== (line ? 1 : 0)) {
    throw new WorkArtifactRuntimeError(`Office chart reference line count differs at ${chart.path}`, {
      expected: line ? 1 : 0,
      actual: refs.length,
    })
  }
  if (line) {
    const { name, values } = refs[0]!.format
    if (line.label !== undefined && name !== line.label) {
      throw new WorkArtifactRuntimeError(`Office chart reference line label differs at ${chart.path}`, {
        expected: line.label,
        actual: name,
      })
    }
    if (
      !officeChartNumericValuesMatch(
        values,
        Array.from({ length: pointCount }, () => line.value),
      )
    ) {
      throw new WorkArtifactRuntimeError(`Office chart reference line values differ at ${chart.path}`, {
        expected: line.value,
        pointCount,
        actual: values,
      })
    }
  }
  return chart.children.filter((child) => child.format.refLine !== "true")
}

export function spreadsheetChartReferenceMatches(
  value: unknown,
  sheetName: string,
  column: number,
  startRow: number,
  endRow: number,
) {
  if (typeof value !== "string") return false
  const match = /^(?:'((?:[^']|'')+)'|([^!']+))!\$([A-Z])\$([1-9][0-9]*):\$([A-Z])\$([1-9][0-9]*)$/.exec(value)
  if (!match) return false
  const sheet = match[1] === undefined ? match[2] : match[1].replaceAll("''", "'")
  const letter = String.fromCharCode(64 + column)
  return (
    sheet === sheetName &&
    match[3] === letter &&
    match[5] === letter &&
    Number(match[4]) === startRow &&
    Number(match[6]) === endRow
  )
}

export async function readOfficeDocumentCharts(native: ReturnType<typeof createOfficeRunner>, filename: string) {
  const query = await native.json(["query", filename, "chart", "--json"])
  const { matches, results } = z
    .object({
      matches: z.number().int().nonnegative(),
      results: z.array(NativeOfficeChart),
    })
    .parse(query.data)
  if (matches !== results.length || results.some((chart, index) => chart.path !== `/chart[${index + 1}]`))
    throw new WorkArtifactRuntimeError("Office document returned an invalid chart inventory", {
      matches,
      paths: results.map((chart) => chart.path),
    })
  return results
}

export function verifyDocumentCharts(
  charts: z.output<typeof NativeOfficeChart>[],
  planned: Extract<DocumentNativeBlock, { kind: "chart" }>[],
) {
  if (charts.length !== planned.length)
    throw new WorkArtifactRuntimeError("Office document chart count differs from the typed plan", {
      expected: planned.length,
      actual: charts.length,
    })
  for (const [index, expected] of planned.entries()) {
    const chart = charts[index]!
    const series = verifiedOfficeChartDataSeries(chart, expected.reference_line, expected.categories.length)
    if (
      chart.format.chartType !== canonicalOfficeChartType(expected.chart_type) ||
      chart.format.title !== expected.title ||
      chart.format.categories !== expected.categories.join(",") ||
      series.length !== expected.series.length ||
      expected.series.some(
        ({ name, values }, i) =>
          series[i]!.format.name !== name || !officeChartNumericValuesMatch(series[i]!.format.values, values),
      )
    )
      throw new WorkArtifactRuntimeError(`Office document chart differs from the typed plan at ${chart.path}`, {
        expected,
        actual: chart,
      })
  }
}
