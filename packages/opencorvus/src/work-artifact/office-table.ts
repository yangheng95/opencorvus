import z from "zod"

export const OfficeColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/)

export const OfficeCellStyle = z
  .object({
    row: z.number().int().min(1).describe("1-based index into rows. The first data row is 1. Exclude column headers and titles."),
    col: z.number().int().min(1).describe("1-based index into columns."),
    color: OfficeColor.optional(),
    fill: OfficeColor.optional(),
    bold: z.boolean().optional(),
  })
  .strict()

export const OfficeMergeRow = z.number().int().min(1).describe("1-based physical table row. Header is 1, first data row is 2.")

export function checkOfficeCellStyles(
  table: { columns: readonly unknown[]; rows: readonly unknown[]; cell_styles?: readonly z.output<typeof OfficeCellStyle>[] },
  ctx: z.RefinementCtx,
) {
  table.cell_styles?.forEach((style, index) => {
    if (style.row > table.rows.length) {
      ctx.addIssue({
        code: "custom",
        path: ["cell_styles", index, "row"],
        message: `Style row ${style.row} exceeds ${table.rows.length} data rows. Count from 1, excluding the header.`,
      })
    }
    if (style.col > table.columns.length) {
      ctx.addIssue({
        code: "custom",
        path: ["cell_styles", index, "col"],
        message: `Style column ${style.col} exceeds ${table.columns.length} columns. Count from 1.`,
      })
    }
  })
}
