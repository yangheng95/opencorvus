import z from "zod"
import { AuthorOfficeDocumentInput, documentNativeBlocks } from "./document-plan"
import { createOfficeRunner, WorkArtifactRuntimeError } from "../office-runtime-base"
import { readOfficeDocumentBody, documentText } from "./native-readback"
import { verifyDocumentCharts, readOfficeDocumentCharts } from "./chart-verification"

export async function verifyDocumentReadback(
  plan: z.output<typeof AuthorOfficeDocumentInput>,
  native: ReturnType<typeof createOfficeRunner>,
  output: string,
  readback: Record<string, unknown>,
) {
  const content = z
    .object({
      elements: z.array(z.object({ type: z.enum(["paragraph", "table"]), path: z.string(), text: z.string() })),
    })
    .parse(readback.data)
  const blocks = documentNativeBlocks(plan)
  const body = await readOfficeDocumentBody(native, output, content.elements)
  const paragraphReadback = new Map(body.paragraphs.map((paragraph) => [paragraph.path, paragraph]))
  const tables = new Map(body.tables.map((table) => [table.path, table]))
  const plannedCharts = blocks.filter((block) => block.kind === "chart")
  if (plannedCharts.length) verifyDocumentCharts(await readOfficeDocumentCharts(native, output), plannedCharts)
  if (
    JSON.stringify(
      content.elements.map((element) =>
        element.type === "table"
          ? { type: "table" }
          : { type: "paragraph", text: paragraphReadback.get(element.path)?.text ?? element.text },
      ),
    ) !==
    JSON.stringify(
      blocks.flatMap((block) =>
        block.kind === "table"
          ? [{ type: "table" }]
          : block.kind === "picture" || block.kind === "chart" || block.kind === "page_break"
            ? [{ type: "paragraph", text: "" }]
            : block.kind === "toc"
              ? [
                  { type: "paragraph", text: documentText(block.title) },
                  { type: "paragraph", text: "Update field to see table of contents" },
                ]
              : [{ type: "paragraph", text: documentText(block.text) }],
      ),
    )
  )
    throw new WorkArtifactRuntimeError("Office document readback does not match the complete ordered block plan", {
      plan: plan.paragraphs,
      actual: content,
    })
  const listGroups = new Map<number, string>()
  let elementCursor = 0
  for (const [index, block] of blocks.entries()) {
    if (block.kind === "toc") {
      elementCursor += 2
      continue
    }
    if (block.kind === "page_break") {
      elementCursor += 1
      continue
    }
    const element = content.elements[elementCursor++]!
    if (block.kind !== "table") {
      const actual = paragraphReadback.get(element.path)!
      if (block.kind === "paragraph" && block.list) {
        const numbering = actual.numbering
        const expected =
          block.list.type === "numbered"
            ? { format: "decimal", style: "ordered" }
            : { format: "bullet", style: "bullet" }
        if (
          !numbering ||
          !/^[1-9][0-9]*$/.test(numbering.numId) ||
          numbering.level !== "0" ||
          numbering.format !== expected.format ||
          numbering.style !== expected.style ||
          numbering.start !== 1 ||
          (block.list.first
            ? [...listGroups.values()].includes(numbering.numId)
            : listGroups.get(block.list.group) !== numbering.numId)
        )
          throw new WorkArtifactRuntimeError(
            `Office document native list differs from the typed group at block ${index + 1}`,
            { path: actual.path, expected, group: block.list, actual: numbering },
          )
        listGroups.set(block.list.group, numbering.numId)
      }
      if (block.page_break_before !== undefined) {
        if (!actual || actual.pageBreakBefore !== block.page_break_before)
          throw new WorkArtifactRuntimeError(
            `Office document paragraph pagination differs from the typed plan at block ${index + 1}`,
            { path: element.path, expected: block.page_break_before, actual },
          )
      }
      continue
    }
    const table = tables.get(element.path)!
    if (
      block.column_widths_twips &&
      JSON.stringify(table.columnWidthsTwips) !== JSON.stringify(block.column_widths_twips)
    )
      throw new WorkArtifactRuntimeError(
        `Office document column widths differ from the typed plan at block ${index + 1}`,
        { expected: block.column_widths_twips, actual: table },
      )
    const rows = [block.columns, ...block.rows]
    const expected = rows.map((row, rowIndex) => {
      const rowMerges = (block.merges ?? []).filter((merge) => merge.row === rowIndex + 1)
      const cells = row
        .filter(
          (_, colIdx) => !rowMerges.some((merge) => colIdx + 1 > merge.col && colIdx + 1 < merge.col + merge.col_span),
        )
        .map(documentText)
      return {
        header: block.variant === "data" && rowIndex === 0,
        keepTogether: true,
        cells,
      }
    })
    if (JSON.stringify(table.rows) !== JSON.stringify(expected))
      throw new WorkArtifactRuntimeError(
        `Office document readback differs from the complete table at block ${index + 1}`,
        { expected, actual: table },
      )
  }
}
