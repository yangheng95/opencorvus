import { expect, test } from "bun:test"
import { AuthorOfficeDocumentInput } from "../../src/work-artifact/office-document"
import { OFFICE_DOCUMENT_PLAN_LIMITS } from "../../src/work-artifact/profile-registry"

test("native list groups preserve ordered literal items alongside text and tables", () => {
  const paragraphs = [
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

test("list items share the existing 60 native block budget with text and tables", () => {
  const input = (items: number) => ({
    profile: "office.document@1",
    filename: "接手步骤.docx",
    paragraphs: [
      { kind: "heading", text: "步骤" },
      { kind: "list", list_type: "numbered", items: Array.from({ length: items }, (_, index) => `核对${index + 1}`) },
      { kind: "table", columns: ["记录"], rows: [["001"]] },
    ],
  })
  expect(AuthorOfficeDocumentInput.parse(input(58)).paragraphs[1]).toMatchObject({
    kind: "list",
    items: Array.from({ length: 58 }, (_, index) => `核对${index + 1}`),
  })
  expect(AuthorOfficeDocumentInput.safeParse(input(59))).toMatchObject({
    success: false,
    error: {
      issues: [
        {
          code: "custom",
          path: ["paragraphs"],
          message: "document exceeds 60 native blocks including list items",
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
  const paragraphs = [{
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
  const paragraphs = [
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
  const paragraphs = [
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
      issues: [{ code: "custom", path: ["paragraphs"], message: "document tables exceed 480 cells including headers" }],
    },
  })
})
