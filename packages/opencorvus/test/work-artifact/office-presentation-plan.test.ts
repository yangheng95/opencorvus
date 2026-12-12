import { expect, test } from "bun:test"
import { AuthorWorkArtifactInput, PresentationElement } from "../../src/work-artifact/presentation"

test("a full-height square can end exactly at the declared right edge of the widescreen slide", () => {
  const cover = {
    kind: "picture", source_url: "/attachment/project/port.png",
    x: 14.817, y: 0, width: 19.05, height: 19.05, alt: "Morning at the port",
  }
  expect(PresentationElement.parse(cover)).toMatchObject(cover)
  for (const outside of [{ x: 14.818 }, { y: 0.001 }]) {
    const result = PresentationElement.safeParse({ ...cover, ...outside })
    expect(result.error?.issues).toMatchObject([
      { code: "custom", message: "element must stay inside the 33.867cm x 19.05cm slide" },
    ])
  }
})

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

test("table styles count data rows independently from the physical header used by merges", () => {
  const result = PresentationElement.safeParse({
    kind: "table", x: 2, y: 3, width: 20, height: 10,
    columns: ["站点", "金额"], rows: [["山南", "4332"], ["赣北", "3527"]],
    cell_styles: [{ row: 3, col: 1, bold: true }],
  })
  expect(result.error?.issues).toMatchObject([{
    code: "custom", path: ["cell_styles", 0, "row"],
    message: "Style row 3 exceeds 2 data rows. Count from 1, excluding the header.",
  }])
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

test("presentation authoring accepts deck theme/footer, adaptive roundRect corner_radius, multi-paragraph rich runs, gradient, and table cell_styles", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "q4-board-deck-v2.pptx",
    locale: "zh-CN",
    theme: {
      heading_font: "Segoe UI",
      body_font: "Segoe UI",
      heading_font_ea: "Microsoft YaHei",
      body_font_ea: "Microsoft YaHei",
    },
    footer: {
      text: "OpenCorvus 经营分析部 · 内部审阅",
      page_numbers: true,
      skip_first_slide: false,
    },
    slides: [
      {
        title: "2026 Q4 核心经营业绩与区域结构",
        background: "#F8FAFC",
        elements: [
          {
            kind: "shape",
            x: 1.6,
            y: 3.8,
            width: 10.6,
            height: 12.6,
            geometry: "roundRect",
            corner_radius: 3200,
            fill: "#FFFFFF",
            line: "#E2E8F0",
            line_width_pt: 0.75,
            valign: "top",
            margin_cm: 0.5,
            shadow: true,
            font: "Microsoft YaHei",
            font_size: 13.5,
            color: "#334155",
            align: "left",
            paragraphs: [
              { text: "核心增长驱动力", font_size: 15, bold: true, color: "#0F2744", list_style: "none", space_after_pt: 10 },
              {
                list_style: "bullet",
                line_spacing: 1.3,
                space_after_pt: 8,
                runs: [
                  { text: "华东大区标杆扩容带动 " },
                  { text: "+27.4%", bold: true, color: "#15803D" },
                  { text: " 环比增速" },
                ],
              },
            ],
          },
          {
            kind: "table",
            x: 13.0,
            y: 3.8,
            width: 19.2,
            height: 10.5,
            columns: ["大区", "Q4 收入", "环比增速"],
            rows: [
              ["华东大区", "¥1,580 万", "+27.4%"],
              ["合计", "¥3,710 万", "+20.5%"],
            ],
            padding_cm: 0.24,
            summary_row: true,
            cell_styles: [{ row: 1, col: 3, color: "#15803D", bold: true }],
          },
        ],
      },
    ],
  })
  expect(plan.theme?.heading_font_ea).toBe("Microsoft YaHei")
  expect(plan.footer?.page_numbers).toBe(true)
  expect(plan.slides[0]!.elements[0]).toMatchObject({ kind: "shape", corner_radius: 3200, line_width_pt: 0.75 })
  const shape = plan.slides[0]!.elements[0]!
  if (shape.kind !== "shape") throw new Error("Expected the narrative shape")
  expect(shape.paragraphs![1]!.runs!.map((run) => run.text).join("")).toBe("华东大区标杆扩容带动 +27.4% 环比增速")
})

test("presentation plan accepts gradient slide backgrounds, native connectors, and extended charts without explicit colors", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "strategy-flow.pptx",
    locale: "zh-CN",
    slides: [
      {
        title: "架构演进与收入瀑布",
        background_gradient: "0F172A-1E3A8A-135",
        elements: [
          {
            kind: "connector",
            shape: "straight",
            x: 8.5,
            y: 5.0,
            width: 3.0,
            height: 0.06,
            color: "#60A5FA",
            line_width_pt: 2,
            tail_end: "triangle",
            text: "同步",
          },
          {
            kind: "chart",
            chart_type: "waterfall",
            title: "季度净增拆解",
            categories: ["期初", "新签", "增购", "流失", "期末"],
            series: [{ name: "ARR", values: [2480, 920, 460, -150, 3710] }],
            legend: "none",
            data_labels: "value",
            disp_units: "thousands",
            axis_num_fmt: "#,##0",
            x: 13.0,
            y: 3.0,
            width: 18.5,
            height: 12.0,
          },
        ],
      },
    ],
  })
  expect(plan.slides[0]!.background_gradient).toBe("0F172A-1E3A8A-135")
  expect(plan.slides[0]!.elements[0]).toMatchObject({ kind: "connector", shape: "straight", tail_end: "triangle" })
  expect(plan.slides[0]!.elements[1]).toMatchObject({ kind: "chart", chart_type: "waterfall", disp_units: "thousands" })
})

test("presentation plan accepts dashed shapes, merged table cells, and stacked charts", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "stacked-merge.pptx",
    locale: "zh-CN",
    slides: [
      {
        title: "收入结构与区域矩阵",
        elements: [
          {
            kind: "shape",
            geometry: "roundRect",
            x: 1.5,
            y: 2.5,
            width: 14.0,
            height: 12.0,
            fill: "#F8FAFC",
            line: "#94A3B8",
            line_width_pt: 1,
            line_dash: "dash",
          },
          {
            kind: "table",
            x: 2.0,
            y: 3.0,
            width: 13.0,
            height: 6.0,
            columns: ["大区", "Q3", "Q4"],
            rows: [
              ["核心增长区", "2,220", "2,700"],
              ["华东", "1,240", "1,580"],
            ],
            merges: [{ row: 2, col: 1, col_span: 2 }],
          },
          {
            kind: "chart",
            chart_type: "stackedColumn",
            title: "季度产品收入结构",
            categories: ["Q1", "Q2", "Q3", "Q4"],
            series: [
              { name: "云订阅", values: [1620, 1980, 2340, 2750] },
              { name: "专业服务", values: [860, 910, 920, 960] },
            ],
            x: 16.5,
            y: 2.5,
            width: 15.8,
            height: 12.0,
          },
        ],
      },
    ],
  })
  expect(plan.slides[0]!.elements[0]).toMatchObject({ kind: "shape", line_dash: "dash" })
  expect(plan.slides[0]!.elements[1]).toMatchObject({ kind: "table", merges: [{ row: 2, col: 1, col_span: 2 }] })
  expect(plan.slides[0]!.elements[2]).toMatchObject({ kind: "chart", chart_type: "stackedColumn" })
})

test("presentation plan accepts chart analytics (axis titles, bounds, reference line, trendline, smooth, markers, value_percent)", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "analytics-deck.pptx",
    locale: "zh-CN",
    slides: [
      {
        title: "收入结构与目标达成分析",
        elements: [
          {
            kind: "chart",
            chart_type: "stackedColumn",
            title: "季度收入结构（万元）",
            categories: ["Q1", "Q2", "Q3", "Q4"],
            series: [
              { name: "云订阅", values: [1620, 1980, 2340, 2750] },
              { name: "专业服务", values: [860, 910, 920, 960] },
            ],
            data_labels: "value",
            axis_title: "收入（万元）",
            category_title: "季度",
            axis_min: 0,
            axis_max: 4500,
            reference_line: { value: 3000, label: "季度目标线", color: "#DC2626", dash: "dash" },
            x: 1.5,
            y: 2.6,
            width: 16.0,
            height: 13.5,
          },
          {
            kind: "chart",
            chart_type: "doughnut",
            title: "Q4 收入结构占比",
            categories: ["云订阅", "专业服务"],
            series: [{ name: "Q4", values: [2750, 960] }],
            data_labels: "value_percent",
            x: 18.2,
            y: 2.6,
            width: 14.0,
            height: 13.5,
          },
        ],
      },
    ],
  })
  expect(plan.slides[0]!.elements[0]).toMatchObject({
    kind: "chart",
    axis_title: "收入（万元）",
    category_title: "季度",
    axis_min: 0,
    axis_max: 4500,
    reference_line: { value: 3000, label: "季度目标线", color: "#DC2626", dash: "dash" },
  })
  expect(plan.slides[0]!.elements[1]).toMatchObject({ kind: "chart", data_labels: "value_percent" })
})

test("presentation plan accepts shape/text rotation and chart major_unit", () => {
  const plan = AuthorWorkArtifactInput.parse({
    profile: "office.presentation@1",
    filename: "rotated-badge-ticks.pptx",
    locale: "zh-CN",
    slides: [
      {
        title: "毛利率精细刻度与旋转角标",
        elements: [
          {
            kind: "shape",
            geometry: "roundRect",
            x: 24.0,
            y: 1.2,
            width: 6.5,
            height: 1.4,
            fill: "#DCFCE7",
            color: "#15803D",
            bold: true,
            font_size: 13,
            text: "FY26 历史新高",
            rotation: -6,
          },
          {
            kind: "chart",
            chart_type: "line",
            title: "毛利率季度趋势 (%)",
            categories: ["Q1", "Q2", "Q3", "Q4"],
            series: [{ name: "毛利率", values: [72.1, 74.8, 76.5, 78.2] }],
            axis_min: 68,
            axis_max: 82,
            major_unit: 2,
            smooth: true,
            markers: true,
            x: 2.0,
            y: 3.0,
            width: 28.0,
            height: 13.0,
          },
        ],
      },
    ],
  })
  expect(plan.slides[0]!.elements[0]).toMatchObject({ kind: "shape", rotation: -6 })
  expect(plan.slides[0]!.elements[1]).toMatchObject({ kind: "chart", major_unit: 2 })
})
