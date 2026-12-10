import { expect, test } from "bun:test"
import { AuthorWorkArtifactInput, PresentationElement } from "../../src/work-artifact/presentation"

test("presentation authoring accepts native tables and rich typography options on text and shapes", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "executive-deck.pptx",
    locale: "zh-CN",
    slides: [
      {
        title: "季度核心指标对比",
        background: "#F8FAFC",
        elements: [
          {
            kind: "text",
            x: 1.8,
            y: 1.2,
            width: 30,
            height: 2,
            text: "2026 Q4 核心区域收入结构",
            font_size: 28,
            color: "#1B3A5C",
            font: "Microsoft YaHei",
            bold: true,
            italic: false,
            line_spacing: 1.2,
            margin_cm: 0.2,
          },
          {
            kind: "shape",
            x: 1.8,
            y: 3.6,
            width: 9.2,
            height: 11.5,
            geometry: "roundRect",
            fill: "#EFF6FF",
            line: "#2563EB",
            text: "华东区增速领跑\n续费率突破 94%\n企业版客单价提升 18%",
            font: "Microsoft YaHei",
            font_size: 16,
            color: "#0F172A",
            align: "left",
            valign: "top",
            list_style: "bullet",
            line_spacing: 1.4,
            margin_cm: 0.45,
            shadow: true,
          },
          {
            kind: "table",
            x: 11.8,
            y: 3.6,
            width: 20,
            height: 11.5,
            columns: ["区域", "Q3 (万元)", "Q4 (万元)", "环比增速"],
            rows: [
              ["华东", "1,240", "1,580", "+27.4%"],
              ["华北", "980", "1,120", "+14.3%"],
              ["华南", "860", "1,010", "+17.4%"],
              ["合计", "3,080", "3,710", "+20.5%"],
            ],
            col_widths_cm: [4.5, 5, 5, 5.5],
            column_alignments: ["left", "right", "right", "right"],
            font: "Microsoft YaHei",
            font_size: 14,
            header_fill: "#1B3A5C",
            header_color: "#FFFFFF",
            body_fill: "#FFFFFF",
            body_color: "#0F172A",
            zebra_fill: "#F1F5F9",
            border_color: "#CBD5E1",
            banded_rows: true,
            summary_row: true,
          },
        ],
      },
    ],
  })

  expect(plan.slides).toHaveLength(1)
  expect(plan.slides[0]!.elements[1]).toMatchObject({
    kind: "shape",
    list_style: "bullet",
    line_spacing: 1.4,
    margin_cm: 0.45,
    shadow: true,
    font: "Microsoft YaHei",
  })
  expect(plan.slides[0]!.elements[2]).toMatchObject({
    kind: "table",
    summary_row: true,
    banded_rows: true,
    col_widths_cm: [4.5, 5, 5, 5.5],
    column_alignments: ["left", "right", "right", "right"],
  })
})

test("presentation table validates row width, col_widths_cm, and column_alignments lengths", () => {
  const result = PresentationElement.safeParse({
    kind: "table",
    x: 2,
    y: 3,
    width: 20,
    height: 10,
    columns: ["区域", "金额"],
    rows: [["华东", "100", "多余列"]],
    col_widths_cm: [10],
    column_alignments: ["left", "right", "center"],
  })
  expect(result.success).toBe(false)
  expect(result.error?.issues.map(({ path, message }) => ({ path, message }))).toEqual([
    { path: ["col_widths_cm"], message: "table col_widths_cm must match the column count" },
    { path: ["column_alignments"], message: "table column_alignments must match the column count" },
    { path: ["rows", 0], message: "each presentation table row must match the column count" },
  ])
})
