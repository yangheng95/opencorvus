import { expect, test } from "bun:test"
import { AuthorOfficeDocumentInput, AuthorOfficeSpreadsheetInput } from "../../src/work-artifact/office-document"
import { AuthorWorkArtifactInput } from "../../src/work-artifact/presentation"
import { officeXmlText } from "../../src/work-artifact/office-xml-text"

const xmlMessage = "text must use valid XML characters"
const softBreakMessage = "text must use valid XML characters or native soft breaks"
const valid = "甲🙂𠀀\uD7FF\uE000\uFFFD\u{1FFFE}\u{10FFFF}<>&\"'\t\n\r乙"
const textElement = (text: string) => ({
  kind: "text",
  x: 1,
  y: 1,
  width: 25,
  height: 3,
  text,
  font_size: 20,
  color: "#000000",
})
const chart = () => ({
  kind: "chart",
  x: 1,
  y: 5,
  width: 25,
  height: 12,
  chart_type: "column",
  title: "核对",
  categories: ["原文"],
  series: [{ name: "数值", values: [1] }],
  colors: ["#224466"],
})
const presentation = (element: unknown) => ({
  profile: "office.presentation@1",
  filename: "核对.pptx",
  slides: [{ title: "核对", elements: [element] }],
})
const document = (text: string) => ({
  profile: "office.document@1",
  filename: "核对.docx",
  paragraphs: [{ kind: "paragraph", text }],
})
const spreadsheet = (text: string) => ({
  profile: "office.spreadsheet@1",
  filename: "核对.xlsx",
  sheets: [{ name: "原文", columns: ["文本"], rows: [[text]] }],
})

test("XML scalar boundaries and original characters retain their complete value", () => {
  expect(officeXmlText().parse(valid)).toBe(valid)
  expect(officeXmlText().parse("")).toBe("")
  expect(AuthorOfficeDocumentInput.parse(document(valid)).paragraphs[0]).toEqual({ kind: "paragraph", text: valid })
  expect(AuthorOfficeSpreadsheetInput.parse(spreadsheet(valid)).sheets[0].rows).toEqual([[valid]])
  expect(AuthorWorkArtifactInput.parse(presentation(textElement(valid))).slides[0].elements[0]).toMatchObject({
    text: valid,
  })
})

test("PowerPoint text and shapes preserve native soft breaks", () => {
  const text = "甲\u000b乙"
  expect(officeXmlText({ allowSoftBreak: true }).parse(text)).toBe(text)
  expect(AuthorWorkArtifactInput.parse(presentation(textElement(text))).slides[0].elements[0]).toMatchObject({ text })
  expect(
    AuthorWorkArtifactInput.parse(
      presentation({
        kind: "shape",
        x: 1,
        y: 1,
        width: 25,
        height: 3,
        geometry: "rect",
        fill: "#FFFFFF",
        text,
      }),
    ).slides[0].elements[0],
  ).toMatchObject({ text })
})

function fieldErrors(issues: import("zod").core.$ZodIssue[], prefix: PropertyKey[] = []): unknown[] {
  return issues.flatMap((issue) => {
    const path = [...prefix, ...issue.path]
    return issue.code === "invalid_union"
      ? issue.errors.flatMap((branch) => fieldErrors(branch, path))
      : [{ code: issue.code, path, message: issue.message }]
  })
}

for (const [label, text] of [
  ["FFFE", "A\uFFFEB"],
  ["FFFF", "A\uFFFFB"],
  ["unpaired high surrogate", "A\uD800B"],
  ["unpaired low surrogate", "A\uDC00B"],
  ["broken surrogate pair", "A\uD800X\uDC00B"],
  ["control", "A\u0001B"],
] as const) {
  test(`${label} returns the XML character error`, () => {
    const parsed = officeXmlText().safeParse(text)
    expect(parsed.error?.issues).toEqual([{ code: "custom", path: [], message: xmlMessage }])
  })
  for (const [label, schema, raw, path, message] of [
    ["document paragraph", AuthorOfficeDocumentInput, document(text), ["paragraphs", 0, "text"], xmlMessage],
    [
      "document table heading",
      AuthorOfficeDocumentInput,
      {
        ...document("原文"),
        paragraphs: [{ kind: "table", columns: [text], rows: [["原文"]] }],
      },
      ["paragraphs", 0, "columns", 0],
      xmlMessage,
    ],
    [
      "document table cell",
      AuthorOfficeDocumentInput,
      {
        ...document("原文"),
        paragraphs: [{ kind: "table", columns: ["原文"], rows: [[text]] }],
      },
      ["paragraphs", 0, "rows", 0, 0],
      xmlMessage,
    ],
    ["spreadsheet cell", AuthorOfficeSpreadsheetInput, spreadsheet(text), ["sheets", 0, "rows", 0, 0], xmlMessage],
    [
      "spreadsheet heading",
      AuthorOfficeSpreadsheetInput,
      {
        ...spreadsheet("原文"),
        sheets: [{ name: "原文", columns: [text], rows: [["原文"]] }],
      },
      ["sheets", 0, "columns", 0],
      xmlMessage,
    ],
    [
      "worksheet name",
      AuthorOfficeSpreadsheetInput,
      {
        ...spreadsheet("原文"),
        sheets: [{ name: text, columns: ["原文"], rows: [["原文"]] }],
      },
      ["sheets", 0, "name"],
      xmlMessage,
    ],
    [
      "presentation text",
      AuthorWorkArtifactInput,
      presentation(textElement(text)),
      ["slides", 0, "elements", 0, "text"],
      softBreakMessage,
    ],
    [
      "shape text",
      AuthorWorkArtifactInput,
      presentation({ kind: "shape", x: 1, y: 1, width: 25, height: 3, geometry: "rect", fill: "#FFFFFF", text }),
      ["slides", 0, "elements", 0, "text"],
      softBreakMessage,
    ],
    [
      "presentation font",
      AuthorWorkArtifactInput,
      presentation({ ...textElement("原文"), font: text }),
      ["slides", 0, "elements", 0, "font"],
      xmlMessage,
    ],
    [
      "picture alternative",
      AuthorWorkArtifactInput,
      presentation({
        kind: "picture",
        x: 1,
        y: 1,
        width: 10,
        height: 10,
        source_url: "/attachment/project/image.png",
        alt: text,
      }),
      ["slides", 0, "elements", 0, "alt"],
      xmlMessage,
    ],
    [
      "chart title",
      AuthorWorkArtifactInput,
      presentation({ ...chart(), title: text }),
      ["slides", 0, "elements", 0, "title"],
      xmlMessage,
    ],
    [
      "chart category",
      AuthorWorkArtifactInput,
      presentation({ ...chart(), categories: [text] }),
      ["slides", 0, "elements", 0, "categories", 0],
      xmlMessage,
    ],
    [
      "chart series",
      AuthorWorkArtifactInput,
      presentation({ ...chart(), series: [{ name: text, values: [1] }] }),
      ["slides", 0, "elements", 0, "series", 0, "name"],
      xmlMessage,
    ],
    [
      "chart number format",
      AuthorWorkArtifactInput,
      presentation({ ...chart(), data_label_number_format: text }),
      ["slides", 0, "elements", 0, "data_label_number_format"],
      xmlMessage,
    ],
  ] as const) {
    test(`${label} reports its original field path for ${JSON.stringify(text)}`, () => {
      const parsed = schema.safeParse(raw)
      expect(fieldErrors(parsed.error?.issues ?? [])).toContainEqual({ code: "custom", path, message })
    })
  }
}

test("every XML control boundary returns its declared input error", () => {
  for (let point = 0; point < 0x20; point++) {
    if (point === 0x09 || point === 0x0a || point === 0x0d) continue
    const text = `甲${String.fromCodePoint(point)}乙`
    expect(officeXmlText().safeParse(text).error?.issues).toEqual([{ code: "custom", path: [], message: xmlMessage }])
    if (point === 0x0b) expect(officeXmlText({ allowSoftBreak: true }).parse(text)).toBe(text)
    else
      expect(officeXmlText({ allowSoftBreak: true }).safeParse(text).error?.issues).toEqual([
        { code: "custom", path: [], message: softBreakMessage },
      ])
  }
})

test("formula references and both text predicates return their exact field errors", () => {
  const text = "A\uFFFEB"
  const formula = { function: "SUM", column: 2, start_row: 2, end_row: 2 }
  const cases = [
    [{ ...formula, source_sheet: text }, ["source_sheet"]],
    [{ ...formula, where: { column: 1, equals: text } }, ["where", "equals"]],
    [
      { ...formula, where: { column: 1, equals: "原文", and: { column: 1, equals: text } } },
      ["where", "and", "equals"],
    ],
  ] as const
  for (const [expression, path] of cases) {
    const parsed = AuthorOfficeSpreadsheetInput.safeParse({
      profile: "office.spreadsheet@1",
      filename: "核对.xlsx",
      sheets: [
        {
          name: "原文",
          columns: ["种类", "金额"],
          rows: [
            ["原文", 1],
            ["合计", { formula: expression }],
          ],
        },
      ],
    })
    expect(fieldErrors(parsed.error?.issues ?? [])).toContainEqual({
      code: "custom",
      path: ["sheets", 0, "rows", 1, 1, "formula", ...path],
      message: xmlMessage,
    })
  }
})

test("Word and Excel retain their strict XML soft-break error", () => {
  for (const [schema, raw, path] of [
    [AuthorOfficeDocumentInput, document("甲\u000b乙"), ["paragraphs", 0, "text"]],
    [AuthorOfficeSpreadsheetInput, spreadsheet("甲\u000b乙"), ["sheets", 0, "rows", 0, 0]],
  ] as const) {
    const parsed = schema.safeParse(raw)
    expect(fieldErrors(parsed.error?.issues ?? [])).toContainEqual({ code: "custom", path, message: xmlMessage })
  }
})
