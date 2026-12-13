import z from "zod"
import { format, formatColor } from "numfmt"
import { officeXmlText } from "./office-xml-text"

export const NativeOfficeChart = z.object({
  path: z.string(),
  type: z.literal("chart"),
  format: z.record(z.string(), z.unknown()),
  children: z.array(z.object({
    type: z.literal("series"),
    format: z.record(z.string(), z.unknown()),
  }).passthrough()),
}).passthrough()

// OfficeCLI's SVG writer counts digits across all sections of an Excel
// number format. Use the native series for both precision and sign selection.
export function officeChartValueLabels(charts: z.output<typeof NativeOfficeChart>[]) {
  return charts.filter(chart => chart.format.dataLabels && chart.format.dataLabels !== "none").map(chart => {
    const pattern = chart.format["dataLabels.numFmt"]
    const labels: Array<{ value: number; text: string; color: string | null }> = []
    const series = chart.children.filter(item => item.format.refLine !== "true")
    if (chart.format.dataLabels === "value" && typeof pattern === "string" && pattern.includes(";")) {
      for (const item of series) {
        const values = item.format.values
        if (typeof values !== "string") continue
        for (const raw of values.split(",")) {
          const value = Number(raw)
          if (!raw.trim() || !Number.isFinite(value)) continue
          const color = formatColor(pattern, value)
          labels.push({ value, text: format(pattern, value), color: typeof color === "string" ? color : null })
        }
      }
    }
    return { path: chart.path, singleSeries: series.length === 1, labels }
  })
}

export async function officePreviewCharts(html: string, query: () => Promise<Record<string, unknown>>) {
  if (!html.includes('class="chart-data-label"')) return []
  const { matches, results } = z.object({
    matches: z.number().int().nonnegative(),
    results: z.array(NativeOfficeChart),
  }).parse((await query()).data)
  if (matches !== results.length) throw new Error("OfficeCLI returned an incomplete chart inventory")
  return officeChartValueLabels(results)
}

export const OfficeChartLabelFields = {
  data_label_font_size_pt: z.number().finite().min(8).max(72)
    .describe("Native chart data-label font size in points. Inspect rendered labels for readability.")
    .optional(),
  axis_font_size_pt: z.number().finite().min(8).max(72)
    .describe("Native category and value axis tick-label font size in points.")
    .optional(),
  data_label_number_format: officeXmlText()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "Native OOXML data-label number format, for example 0.00 for exact two-decimal amounts. Automatic labels may round or abbreviate values; inspect the rendered labels.",
    )
    .optional(),
}

type ChartLabels = z.output<z.ZodObject<typeof OfficeChartLabelFields>> & {
  chart_type: string
  data_labels?: boolean | "none" | "value" | "percent" | "value_percent" | "category"
  data_label_position?: string
}

export function officeChartLabelProps(chart: ChartLabels): Record<string, string> {
  const { chart_type: type, data_labels: labels, data_label_font_size_pt: size } = chart
  const props: Record<string, string> = {}
  if (chart.axis_font_size_pt !== undefined) props.axisFont = String(chart.axis_font_size_pt)
  // Categories next to the zero axis overlap negative bars and their outside
  // labels. Keep tick text at the plot edge when the series crosses zero.
  if (["column", "bar", "stackedColumn", "percentStackedColumn", "stackedBar"].includes(type)) {
    props.tickLabelPos = "low"
  }
  if (!labels) return props

  const circular = type === "pie" || type === "doughnut"
  props.dataLabels = labels === true
    ? (circular ? "percent" : "value")
    : labels === "value_percent" ? "value,percent" : labels
  if (labels === "none") return props
  if (chart.data_label_number_format) props["dataLabels.numFmt"] = chart.data_label_number_format
  if (chart.data_label_position) props["dataLabels.position"] = chart.data_label_position

  if (circular || type === "stackedColumn" || type === "percentStackedColumn" || type === "stackedBar") {
    props.labelfont = `${size ?? 9}:FFFFFF`
  } else {
    if (type === "column" || type === "bar") {
      if (!chart.data_label_position) props.labelPos = "outsideEnd"
      if (size === undefined) props.labelfont = "9:334155"
    }
    if (size !== undefined) props["labelFont.size"] = String(size)
  }
  return props
}
