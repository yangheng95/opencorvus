import z from "zod"
import { officeXmlText } from "./office-xml-text"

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
