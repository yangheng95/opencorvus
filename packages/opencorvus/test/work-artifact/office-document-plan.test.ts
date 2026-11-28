import { expect, test } from "bun:test"
import { AuthorOfficeDocumentInput } from "../../src/work-artifact/office-document"
import { OFFICE_DOCUMENT_PLAN_LIMITS } from "../../src/work-artifact/profile-registry"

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
