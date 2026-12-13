import { expect, test } from "bun:test"
import { officeChartLabelProps, officeChartValueLabels } from "../../src/work-artifact/office-chart"
import { PresentationElement } from "../../src/work-artifact/presentation"

function chart(chart_type: "bar" | "column" | "pie", data_label_position: string, data_labels = "value") {
  return {
    kind: "chart", x: 2, y: 3, width: 20, height: 12, chart_type,
    title: "Signed settlement amounts", categories: ["Orders", "Refunds", "Samples"],
    series: [{ name: "Amount", values: [23.65, -6, 0] }], colors: ["#A8DADC"],
    data_labels, data_label_position, data_label_number_format: "0.00",
  }
}

for (const type of ["bar", "column"] as const) {
  for (const position of ["outsideEnd", "insideEnd", "insideBase", "center"] as const) {
    test(`${type} authoring retains the explicit native ${position} label placement`, () => {
      const parsed = PresentationElement.parse(chart(type, position))
      expect(parsed).toMatchObject({ kind: "chart", chart_type: type, data_label_position: position,
        data_label_number_format: "0.00", series: [{ name: "Amount", values: [23.65, -6, 0] }] })
    })
  }
}

test("Office labels preserve native contrast, explicit precision and tick size", () => {
  expect(officeChartLabelProps({ chart_type: "pie", data_labels: true, data_label_font_size_pt: 14 })).toEqual({
    dataLabels: "percent", labelfont: "14:FFFFFF",
  })
  expect(officeChartLabelProps({ chart_type: "stackedColumn", data_labels: "value_percent" })).toEqual({
    dataLabels: "value,percent", labelfont: "9:FFFFFF", tickLabelPos: "low",
  })
  expect(officeChartLabelProps({
    chart_type: "bar", data_labels: true, axis_font_size_pt: 11,
    data_label_font_size_pt: 12, data_label_number_format: "#,##0.00",
  })).toEqual({
    dataLabels: "value", labelPos: "outsideEnd", "labelFont.size": "12", tickLabelPos: "low",
    "dataLabels.numFmt": "#,##0.00", axisFont: "11",
  })
  expect(officeChartLabelProps({ chart_type: "line", data_labels: false, axis_font_size_pt: 12 }))
    .toEqual({ axisFont: "12" })
})

test("bar and column ticks stay on the plot edge even without data labels", () => {
  for (const chart_type of ["column", "bar", "stackedColumn", "percentStackedColumn", "stackedBar"]) {
    expect(officeChartLabelProps({ chart_type, data_labels: false })).toEqual({ tickLabelPos: "low" })
  }
})

test("multi-section Office chart labels use signed native series values and their own format color", () => {
  const chart = {
    path: "/结算复核/chart[1]", type: "chart" as const,
    format: { dataLabels: "value", "dataLabels.numFmt": "#,##0.00;[Red]-#,##0.00;0.00" },
    children: [{ type: "series" as const, format: { values: "1144.4,-117.3,0" } }],
  }
  expect(officeChartValueLabels([chart])).toEqual([{
    path: "/结算复核/chart[1]",
    singleSeries: true,
    labels: [
      { value: 1144.4, text: "1,144.40", color: null },
      { value: -117.3, text: "-117.30", color: "red" },
      { value: 0, text: "0.00", color: null },
    ],
  }])
})

test("a label position on another chart type returns the declared field error", () => {
  const parsed = PresentationElement.safeParse(chart("pie", "center"))
  expect(parsed.error?.issues.map(({ code, path, message }) => ({ code, path, message }))).toEqual([
    { code: "custom", path: ["data_label_position"], message: "data_label_position is supported for bar and column charts" },
  ])
})

test("a label position with disabled labels returns the declared field error", () => {
  const parsed = PresentationElement.safeParse(chart("column", "insideEnd", "none"))
  expect(parsed.error?.issues.map(({ code, path, message }) => ({ code, path, message }))).toEqual([
    { code: "custom", path: ["data_label_position"], message: "data_label_position requires enabled data_labels" },
  ])
})
