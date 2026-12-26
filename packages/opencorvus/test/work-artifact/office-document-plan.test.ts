import { expect, test } from "bun:test"
import { AuthorOfficeDocumentInput, fitDocumentColumnWidths } from "../../src/work-artifact/office-document"
import { OFFICE_DOCUMENT_PLAN_LIMITS } from "../../src/work-artifact/profile-registry"

test("A4 fixed table grids fit the text area while preserving positive native columns", () => {
  const manifest = [1150, 1550, 1650, 1650, 1400, 1600]
  expect(fitDocumentColumnWidths(manifest)).toEqual(manifest)
  expect(fitDocumentColumnWidths([4000, 8000])).toEqual([3118, 6236])
  expect(fitDocumentColumnWidths([4000, 8000], "landscape")).toEqual([4000, 8000])
  expect(fitDocumentColumnWidths([1, 31680, 1], "landscape")).toEqual([1, 14284, 1])
})

test("native list groups preserve ordered literal items alongside text and tables", () => {
  const paragraphs: ReturnType<typeof AuthorOfficeDocumentInput.parse>["paragraphs"] = [
    { kind: "title", text: "接手步骤" },
    { kind: "list", list_type: "numbered", items: ["1. 原文编号\n第二行\t制表符\\原文", "保留-4.85与0.00"] },
    { kind: "table", columns: ["原始编号"], rows: [["001"]] },
    { kind: "list", list_type: "numbered", items: ["第二组从1起"] },
    { kind: "list", list_type: "bullet", items: ["待核对事项"] },
  ]
  expect(
    AuthorOfficeDocumentInput.parse({
      profile: "office.document@1",
      filename: "接手步骤.docx",
      paragraphs,
    }),
  ).toEqual({ profile: "office.document@1", filename: "接手步骤.docx", locale: "en-US", paragraphs })
})

test("list items share the 160 native block budget with text and tables", () => {
  const input = (items: number) => ({
    profile: "office.document@1",
    filename: "接手步骤.docx",
    paragraphs: [
      { kind: "heading", text: "步骤" },
      { kind: "list", list_type: "numbered", items: Array.from({ length: items }, (_, index) => `核对${index + 1}`) },
      { kind: "table", columns: ["记录"], rows: [["001"]] },
    ],
  })
  expect(AuthorOfficeDocumentInput.parse(input(158)).paragraphs[1]).toMatchObject({
    kind: "list",
    items: Array.from({ length: 158 }, (_, index) => `核对${index + 1}`),
  })
  expect(AuthorOfficeDocumentInput.safeParse(input(159))).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "custom",
          path: ["paragraphs"],
          message: "document exceeds 160 native blocks including list items",
        },
      ],
    },
  })
})

test("an empty native group identifies its required item contract", () => {
  expect(
    AuthorOfficeDocumentInput.safeParse({
      profile: "office.document@1",
      filename: "接手步骤.docx",
      paragraphs: [{ kind: "list", list_type: "bullet", items: [] }],
    }),
  ).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "too_small",
          minimum: 1,
          path: ["paragraphs", 0, "items"],
        },
      ],
    },
  })
})

test("native document widths preserve a complete grid in twips alongside literal cells", () => {
  const paragraphs: ReturnType<typeof AuthorOfficeDocumentInput.parse>["paragraphs"] = [{
    kind: "table", columns: ["检查项", "操作依据", "完成记录"],
    column_widths_twips: [1800, 4904, 1600], rows: [["001", "保留原始金额及符号", ""]],
  }]
  expect(AuthorOfficeDocumentInput.parse({
    profile: "office.document@1", filename: "接手清单.docx", paragraphs,
  })).toEqual({ profile: "office.document@1", filename: "接手清单.docx", locale: "en-US", paragraphs })
})

test("document width count errors identify the complete grid field", () => {
  expect(AuthorOfficeDocumentInput.safeParse({
    profile: "office.document@1", filename: "接手清单.docx",
    paragraphs: [{ kind: "table", columns: ["检查项", "完成记录"], column_widths_twips: [1800], rows: [["001", ""]] }],
  })).toMatchObject({ success: false, error: { issues: [{
    code: "custom", path: ["paragraphs", 0, "column_widths_twips"],
    message: "each table column must have one width in twips",
  }] } })
})

test("document width boundaries and range errors expose the native integer contract", () => {
  const input = (widths: number[]) => ({
    profile: "office.document@1", filename: "接手清单.docx",
    paragraphs: [{ kind: "table", columns: ["检查项", "完成记录"], column_widths_twips: widths, rows: [["001", ""]] }],
  })
  expect(AuthorOfficeDocumentInput.parse(input([1, OFFICE_DOCUMENT_PLAN_LIMITS.maxColumnWidthTwips])).paragraphs[0])
    .toMatchObject({ column_widths_twips: [1, 31680] })
  for (const [width, code] of [[0, "too_small"], [31681, "too_big"], [1.5, "invalid_type"]] as const)
    expect(AuthorOfficeDocumentInput.safeParse(input([1800, width])))
      .toMatchObject({ success: false, error: { issues: [{ code, path: ["paragraphs", 0, "column_widths_twips", 1] }] } })
})

test("the current document plan preserves ordered text and native table literal cells", () => {
  const paragraphs: ReturnType<typeof AuthorOfficeDocumentInput.parse>["paragraphs"] = [
    { kind: "title", text: "逐笔核对" },
    {
      kind: "table",
      columns: ["编号", "原文", "金额"],
      rows: [
        ["001", '逗号,分号;"引号"\n换行\t制表符\\原文', "-4.85"],
        ["N03", "", "0.00"],
      ],
    },
    { kind: "paragraph", text: "两表之间的正文。" },
    { kind: "table", columns: ["记录数", "净额"], rows: [["6", "17.65"]] },
  ]
  expect(
    AuthorOfficeDocumentInput.parse({ profile: "office.document@1", filename: "交接单.docx", paragraphs }),
  ).toEqual({
    profile: "office.document@1",
    filename: "交接单.docx",
    locale: "en-US",
    paragraphs,
  })
})

test("explicit page starts preserve native true and false intent across ordered text kinds", () => {
  const paragraphs: ReturnType<typeof AuthorOfficeDocumentInput.parse>["paragraphs"] = [
    { kind: "title", text: "封面", page_break_before: false },
    { kind: "heading", text: "原始明细", page_break_before: true },
    { kind: "table", columns: ["编号", "金额"], rows: [["001", "0.00"]] },
    { kind: "paragraph", text: "核验与交接边界", page_break_before: true },
  ]
  expect(AuthorOfficeDocumentInput.parse({
    profile: "office.document@1", filename: "三页交接单.docx", locale: "zh-CN", paragraphs,
  })).toEqual({ profile: "office.document@1", filename: "三页交接单.docx", locale: "zh-CN", paragraphs })
})

test("a nonboolean page start returns the explicit field type error", () => {
  expect(AuthorOfficeDocumentInput.safeParse({
    profile: "office.document@1", filename: "交接单.docx",
    paragraphs: [{ kind: "heading", text: "原始明细", page_break_before: "true" }],
  })).toMatchObject({ success: false, error: { issues: [{
    code: "invalid_type", expected: "boolean", path: ["paragraphs", 0, "page_break_before"],
  }] } })
})

test("a rectangular table mismatch returns the exact current row validation contract", () => {
  const parsed = AuthorOfficeDocumentInput.safeParse({
    profile: "office.document@1",
    filename: "交接单.docx",
    paragraphs: [{ kind: "table", columns: ["编号", "金额"], rows: [["001"]] }],
  })
  expect(parsed).toMatchObject({
    success: false,
    error: {
      issues: [
        { code: "custom", path: ["paragraphs", 0, "rows", 0], message: "each table row must match the column count" },
      ],
    },
  })
})

test("the whole-document table budget returns its explicit cell-count validation contract", () => {
  const parsed = AuthorOfficeDocumentInput.safeParse({
    profile: "office.document@1",
    filename: "交接单.docx",
    paragraphs: Array.from({ length: 2 }, () => ({
      kind: "table",
      columns: Array.from({ length: OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns }, (_, index) => `列${index}`),
      rows: Array.from({ length: OFFICE_DOCUMENT_PLAN_LIMITS.tableRows }, () =>
        Array.from({ length: OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns }, () => "原文"),
      ),
    })),
  })
  expect(parsed).toMatchObject({
    success: false,
    error: {
      issues: [{ code: "custom", path: ["paragraphs"], message: "document tables exceed 1500 cells including headers" }],
    },
  })
})

test("rich executive document plan preserves theme, running chrome, semantic blocks, inline runs, and styled tables", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "Q4-executive-review.docx",
    locale: "zh-CN",
    theme: "executive" as const,
    header: { text: "OpenCorvus 内部经营简报", align: "right" as const },
    footer: { text: "机密 · 第 ", align: "center" as const, page_numbers: true },
    paragraphs: [
      { kind: "title" as const, text: "2026 Q4 经营复盘报告" },
      { kind: "subtitle" as const, text: "云服务与智能体产品线 · 财务与运营摘要" },
      {
        kind: "kpi_strip" as const,
        items: [
          { label: "季度净收入", value: "¥4,820 万", note: "同比 +28.4%" },
          { label: "综合毛利率", value: "68.5%", note: "+3.2 pp" },
          { label: "净留存率 (NDR)", value: "124%", note: "行业前 10%" },
        ],
      },
      {
        kind: "callout" as const,
        title: "核心管理结论",
        text: "企业级订阅增速超出预算 14%，建议 Q1 扩大研发与交付团队。",
        tone: "accent" as const,
      },
      { kind: "heading" as const, text: "一、分产品线收入表现", level: 1 as const },
      { kind: "heading" as const, text: "1.1 核心驱动拆解", level: 2 as const },
      {
        kind: "paragraph" as const,
        runs: [
          { text: "重点突破：", bold: true, color: "#0F2744" },
          { text: "旗舰自动化套件复购率提升至 " },
          { text: "94.2%", bold: true, color: "#2563EB" },
          { text: "，接口模块 " },
          { text: "work-artifact@22", code: true },
          { text: " 已全量上线。" },
        ],
      },
      { kind: "quote" as const, text: "清晰的数据口径与可编辑原生交付显著降低了跨部门沟通成本。", attribution: "财务总监" },
      { kind: "divider" as const },
      {
        kind: "table" as const,
        caption: "表 1：Q4 分业务线财务明细",
        columns: ["业务线", "Q3 收入", "Q4 收入", "环比增速"],
        column_alignments: ["left" as const, "right" as const, "right" as const, "right" as const],
        summary_row: true,
        zebra: true,
        rows: [
          ["企业智能体", "¥2,100 万", "¥2,860 万", "+36.2%"],
          ["开发者工具", "¥1,650 万", "¥1,960 万", "+18.8%"],
          ["合计", "¥3,750 万", "¥4,820 万", "+28.5%"],
        ],
      },
      {
        kind: "picture" as const,
        source_url: "/attachment/proj_1/revenue-trend.png",
        alt: "Q4 收入趋势图",
        caption: "图 1：近四个季度收入走势",
        width_cm: 14,
      },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)
})

test("document plan preserves first_page_different, KPI tones, table cell_styles, and native Word chart blocks", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "q4-board-memo.docx",
    locale: "zh-CN",
    theme: "executive" as const,
    first_page_different: true,
    header: { text: "OpenCorvus 经营分析", align: "right" as const },
    footer: { text: "战略分析部", align: "center" as const, page_numbers: true },
    paragraphs: [
      { kind: "title" as const, text: "2026 Q4 董事会简报" },
      {
        kind: "kpi_strip" as const,
        items: [
          { label: "季度营收", value: "¥3,710 万", note: "环比 +20.5%", tone: "positive" as const },
          { label: "交付成本", value: "-11.0%", note: "持续优化", tone: "accent" as const },
        ],
      },
      {
        kind: "table" as const,
        columns: ["大区", "Q4 收入", "环比增速"],
        rows: [
          ["华东大区", "1,580", "+27.4%"],
          ["合计", "3,710", "+20.5%"],
        ],
        summary_row: true,
        cell_styles: [{ row: 1, col: 3, color: "#15803D", bold: true }],
      },
      {
        kind: "chart" as const,
        chart_type: "column" as const,
        title: "2026 季度经常性收入演进（万元）",
        categories: ["Q1", "Q2", "Q3", "Q4"],
        series: [{ name: "ARR", values: [2480, 2890, 3260, 3710] }],
        data_labels: true,
        data_label_font_size_pt: 12,
        axis_font_size_pt: 11,
        data_label_number_format: "#,##0",
        legend: "none" as const,
        width_cm: 14.5,
        height_cm: 7.5,
        caption: "图 1：原生可编辑 Word 柱状图",
      },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)
})

test("author office document plan accepts explicit page breaks and native TOC blocks", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "board-pack.docx",
    locale: "zh-CN",
    first_page_different: true,
    paragraphs: [
      { kind: "title" as const, text: "2026 年度经营复盘" },
      { kind: "page_break" as const },
      { kind: "toc" as const, title: "目录", levels: "1-3" as const, hyperlinks: true, page_numbers: true },
      { kind: "page_break" as const },
      { kind: "heading" as const, level: 1 as const, text: "一、核心增长引擎" },
      { kind: "paragraph" as const, text: "本年度重点拓展企业级订阅收入。" },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)
})

test("author office document plan accepts paragraph footnotes and stacked charts", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "research-brief.docx",
    locale: "zh-CN",
    paragraphs: [
      { kind: "heading" as const, level: 1 as const, text: "一、收入构成分析" },
      {
        kind: "paragraph" as const,
        text: "云订阅收入占比达到 74.2%，成为核心增长引擎。",
        footnote: "数据来源：2026 年度经审计财务报表附注 4。",
      },
      {
        kind: "chart" as const,
        chart_type: "stackedColumn" as const,
        title: "季度收入结构拆分（万元）",
        categories: ["Q1", "Q2", "Q3", "Q4"],
        series: [
          { name: "云订阅", values: [1620, 1980, 2340, 2750] },
          { name: "专业服务", values: [860, 910, 920, 960] },
        ],
        legend: "bottom" as const,
      },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)
})

test("author office document plan accepts landscape orientation and institutional chart analytics", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "landscape-analytics.docx",
    locale: "zh-CN",
    orientation: "landscape" as const,
    paragraphs: [
      { kind: "title" as const, text: "2026 横向宽表与图表分析" },
      {
        kind: "chart" as const,
        chart_type: "stackedColumn" as const,
        title: "季度收入结构与目标线",
        categories: ["Q1", "Q2", "Q3", "Q4"],
        series: [
          { name: "云订阅", values: [1620, 1980, 2340, 2750] },
          { name: "专业服务", values: [860, 910, 920, 960] },
        ],
        data_labels: "value" as const,
        axis_title: "万元",
        category_title: "季度",
        axis_min: 0,
        axis_max: 4500,
        reference_line: { value: 3200, label: "年度季度均值目标", color: "#DC2626", dash: "dash" as const },
        width_cm: 21,
        height_cm: 8.5,
      },
      {
        kind: "chart" as const,
        chart_type: "line" as const,
        title: "毛利率趋势",
        categories: ["Q1", "Q2", "Q3", "Q4"],
        series: [{ name: "毛利率", values: [72.1, 74.5, 76.4, 78.2] }],
        smooth: true,
        markers: true,
        trendline: "linear" as const,
        axis_min: 65,
        axis_max: 85,
      },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)

  const invertedAxis = AuthorOfficeDocumentInput.safeParse({
    ...plan,
    paragraphs: [
      {
        kind: "chart",
        chart_type: "line",
        title: "Invalid bounds",
        categories: ["Q1"],
        series: [{ name: "S1", values: [10] }],
        axis_min: 100,
        axis_max: 50,
      },
    ],
  })
  expect(invertedAxis.success).toBe(false)
  expect(invertedAxis.error?.issues).toEqual([
    { code: "custom", path: ["paragraphs", 0, "axis_max"], message: "chart axis_max must be greater than axis_min" },
  ])
})

test("author office document plan accepts table merges and chart major_unit", () => {
  const plan = {
    profile: "office.document@1" as const,
    filename: "merged-table-ticks.docx",
    locale: "zh-CN",
    paragraphs: [
      {
        kind: "table" as const,
        columns: ["业务模块", "Q3 收入", "Q4 收入"],
        rows: [
          ["核心订阅业务分组", "", ""],
          ["企业云订阅", "¥2,340 万", "¥2,750 万"],
        ],
        merges: [{ row: 2, col: 1, col_span: 3 }],
      },
      {
        kind: "chart" as const,
        chart_type: "line" as const,
        title: "毛利率精细刻度",
        categories: ["Q1", "Q2", "Q3", "Q4"],
        series: [{ name: "毛利率", values: [72.1, 74.8, 76.5, 78.2] }],
        axis_min: 68,
        axis_max: 82,
        major_unit: 2,
      },
    ],
  }
  expect(AuthorOfficeDocumentInput.parse(plan)).toEqual(plan)
})
