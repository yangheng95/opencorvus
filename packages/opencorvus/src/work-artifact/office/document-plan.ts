import z from "zod"
import {
  DocumentKpiStrip,
  OfficeChartDataLabels,
  ChartReferenceLine,
  ChartTrendline,
  Text,
  DocumentCellText,
  Align,
  Locale,
  DocumentParagraph,
  DocumentSubtitle,
  DocumentCallout,
  DocumentQuote,
  DocumentDivider,
  DocumentRun,
  ParagraphAlign,
  isCjkLocale,
} from "./primitives"
import { officeXmlText } from "../office-xml-text"
import { OfficeColor as HexColor, OfficeMergeRow, OfficeCellStyle, checkOfficeCellStyles } from "../office-table"
import { OfficeChartLabelFields } from "../office-chart"
import { CanonicalUrl } from "../office-source"
import { OFFICE_DOCUMENT_PLAN_LIMITS } from "../profile-registry"
import { workArtifactFilename } from "../filename"
import { OFFICE_DOCUMENT_THEMES } from "../office-themes"

function kpiStripGrid({ items }: z.output<typeof DocumentKpiStrip>) {
  const columns = items.map((item) => item.label)
  const rows = [items.map((item) => item.value)]
  if (items.some((item) => item.note !== undefined)) rows.push(items.map((item) => item.note ?? ""))
  return { columns, rows }
}

function gridCells(grid: { columns: string[]; rows: string[][] }) {
  return grid.columns.length * (1 + grid.rows.length)
}

const DocumentChartLabel = officeXmlText()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[,:;\r\n]/.test(value), "chart labels must not contain comma, colon, semicolon, or newline")
export const DocumentChart = z
  .object({
    kind: z.literal("chart"),
    chart_type: z.enum([
      "column",
      "bar",
      "line",
      "area",
      "pie",
      "doughnut",
      "stackedColumn",
      "percentStackedColumn",
      "stackedBar",
      "stackedArea",
    ]),
    title: officeXmlText().trim().min(1).max(160),
    categories: z.array(DocumentChartLabel).min(1).max(30),
    series: z
      .array(
        z
          .object({
            name: DocumentChartLabel,
            values: z.array(z.number().finite()).min(1).max(30),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    colors: z.array(HexColor).min(1).max(8).optional(),
    legend: z.enum(["none", "top", "bottom", "left", "right"]).optional(),
    data_labels: OfficeChartDataLabels.optional(),
    ...OfficeChartLabelFields,
    axis_title: officeXmlText().trim().min(1).max(100).optional(),
    category_title: officeXmlText().trim().min(1).max(100).optional(),
    axis_min: z.number().finite().optional(),
    axis_max: z.number().finite().optional(),
    major_unit: z.number().finite().positive().optional(),
    disp_units: z.enum(["thousands", "tenThousands", "millions", "billions"]).optional(),
    axis_num_fmt: officeXmlText().trim().min(1).max(64).optional(),
    reference_line: ChartReferenceLine.optional(),
    trendline: ChartTrendline.optional(),
    smooth: z.boolean().optional(),
    markers: z.boolean().optional(),
    width_cm: z.number().finite().min(4).max(24).optional(),
    height_cm: z.number().finite().min(3).max(16).optional(),
    caption: Text.min(1).max(300).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
  .superRefine((chart, ctx) => {
    if (chart.axis_min !== undefined && chart.axis_max !== undefined && chart.axis_min >= chart.axis_max) {
      ctx.addIssue({
        code: "custom",
        path: ["axis_max"],
        message: "chart axis_max must be greater than axis_min",
      })
    }
    for (const series of chart.series) {
      if (series.values.length !== chart.categories.length) {
        ctx.addIssue({
          code: "custom",
          path: ["series"],
          message: `chart series ${series.name} must have one value per category`,
        })
      }
    }
  })
const DocumentPicture = z
  .object({
    kind: z.literal("picture"),
    source_url: CanonicalUrl,
    alt: Text.min(1).max(500),
    caption: Text.min(1).max(300).optional(),
    width_cm: z.number().finite().min(2).max(24).optional(),
    height_cm: z.number().finite().min(1.5).max(20).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
const DocumentPageBreak = z
  .object({
    kind: z.literal("page_break"),
  })
  .strict()
const DocumentToc = z
  .object({
    kind: z.literal("toc"),
    title: Text.min(1).max(120).optional(),
    levels: z.enum(["1-2", "1-3", "1-4"]).optional(),
    hyperlinks: z.boolean().optional(),
    page_numbers: z.boolean().optional(),
  })
  .strict()
const DocumentList = z
  .object({
    kind: z.literal("list"),
    list_type: z.enum(["numbered", "bullet"]),
    items: z.array(Text.min(1)).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.blocks),
  })
  .strict()
const DocumentTableMerge = z
  .object({
    row: OfficeMergeRow,
    col: z.number().int().min(1),
    col_span: z.number().int().min(2).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns),
  })
  .strict()
const DocumentTable = z
  .object({
    kind: z.literal("table"),
    columns: z.array(DocumentCellText.min(1)).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns),
    column_widths_twips: z
      .array(z.number().int().min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.maxColumnWidthTwips))
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns)
      .optional()
      .describe(
        "One positive integer per column in twips (1440 per inch), up to 31680 each. Grids wider than the A4 text area shrink proportionally. Omit for equal columns. Inspect columnWidthsTwips and review rendered pages.",
      ),
    column_alignments: z.array(Align).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns).optional(),
    summary_row: z.boolean().optional(),
    zebra: z.boolean().optional(),
    caption: Text.min(1).max(300).optional(),
    cell_styles: z.array(OfficeCellStyle).max(120).optional(),
    merges: z.array(DocumentTableMerge).max(60).optional(),
    rows: z
      .array(z.array(DocumentCellText).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns))
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.tableRows),
  })
  .strict()
  .superRefine((table, ctx) => {
    if (table.column_widths_twips && table.column_widths_twips.length !== table.columns.length)
      ctx.addIssue({
        code: "custom",
        path: ["column_widths_twips"],
        message: "each table column must have one width in twips",
      })
    if (table.column_alignments && table.column_alignments.length !== table.columns.length)
      ctx.addIssue({
        code: "custom",
        path: ["column_alignments"],
        message: "each table column must have one alignment",
      })
    table.rows.forEach((row, index) => {
      if (row.length !== table.columns.length)
        ctx.addIssue({ code: "custom", path: ["rows", index], message: "each table row must match the column count" })
    })
    checkOfficeCellStyles(table, ctx)
    const totalRows = table.rows.length + 1
    const occupied = new Set<string>()
    table.merges?.forEach((merge, index) => {
      if (merge.row > totalRows || merge.col + merge.col_span - 1 > table.columns.length) {
        ctx.addIssue({
          code: "custom",
          path: ["merges", index],
          message: "table merge span exceeds table grid bounds",
        })
        return
      }
      for (let c = merge.col; c < merge.col + merge.col_span; c++) {
        const key = `${merge.row}:${c}`
        if (occupied.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["merges", index],
            message: "table merges must not overlap in the same row",
          })
          return
        }
        occupied.add(key)
      }
    })
  })
const DocumentHeader = z
  .object({
    text: Text.min(1).max(300),
    align: Align.optional(),
  })
  .strict()
const DocumentFooter = z
  .object({
    text: Text.max(300).optional(),
    align: Align.optional(),
    page_numbers: z.boolean().optional(),
  })
  .strict()
  .superRefine((footer, ctx) => {
    if (!footer.text && !footer.page_numbers) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "footer requires text or page_numbers" })
    }
  })
export const AuthorOfficeDocumentInput = z
  .object({
    profile: z.literal("office.document@1"),
    filename: workArtifactFilename("docx"),
    locale: Locale,
    theme: z.enum(OFFICE_DOCUMENT_THEMES).optional(),
    orientation: z.enum(["portrait", "landscape"]).optional(),
    header: DocumentHeader.optional(),
    footer: DocumentFooter.optional(),
    first_page_different: z.boolean().optional(),
    paragraphs: z
      .array(
        z.discriminatedUnion("kind", [
          DocumentParagraph,
          DocumentSubtitle,
          DocumentCallout,
          DocumentQuote,
          DocumentDivider,
          DocumentKpiStrip,
          DocumentPicture,
          DocumentChart,
          DocumentPageBreak,
          DocumentToc,
          DocumentTable,
          DocumentList,
        ]),
      )
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.blocks)
      .describe(
        "Ordered titles, subtitles, H1-H3 headings, body paragraphs (with optional inline runs), executive callouts, quotes, dividers, page breaks, native TOC, KPI strips, pictures, native charts, native lists, and styled tables. Up to 160 native blocks total.",
      ),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const blocks = plan.paragraphs.reduce((count, block) => {
      if (block.kind === "list") return count + block.items.length
      if (block.kind === "toc") return count + 2
      if (block.kind === "table" && block.caption) return count + 2
      if (block.kind === "picture" && block.caption) return count + 2
      if (block.kind === "chart" && block.caption) return count + 2
      return count + 1
    }, 0)
    if (blocks > OFFICE_DOCUMENT_PLAN_LIMITS.blocks)
      ctx.addIssue({
        code: "custom",
        path: ["paragraphs"],
        message: `document exceeds ${OFFICE_DOCUMENT_PLAN_LIMITS.blocks} native blocks including list items`,
      })
    const cells = plan.paragraphs.reduce(
      (count, block) =>
        count +
        (block.kind === "table" ? gridCells(block) : block.kind === "kpi_strip" ? gridCells(kpiStripGrid(block)) : 0),
      0,
    )
    if (cells > OFFICE_DOCUMENT_PLAN_LIMITS.totalTableCells)
      ctx.addIssue({
        code: "custom",
        path: ["paragraphs"],
        message: `document tables exceed ${OFFICE_DOCUMENT_PLAN_LIMITS.totalTableCells} cells including headers`,
      })
    if (plan.orientation !== "landscape") {
      plan.paragraphs.forEach((block, index) => {
        if (
          block.kind === "chart" &&
          block.width_cm !== undefined &&
          block.width_cm > OFFICE_DOCUMENT_PLAN_LIMITS.portraitChartWidthCm
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["paragraphs", index, "width_cm"],
            message: `portrait document chart width_cm must not exceed ${OFFICE_DOCUMENT_PLAN_LIMITS.portraitChartWidthCm}; set orientation: 'landscape' for wider charts`,
          })
        }
        if (block.kind === "picture" && block.width_cm !== undefined && block.width_cm > 16) {
          ctx.addIssue({
            code: "custom",
            path: ["paragraphs", index, "width_cm"],
            message:
              "portrait document picture width_cm must not exceed 16; set orientation: 'landscape' for wider pictures",
          })
        }
      })
    }
  })

export type DocumentNativeBlock =
  | {
      kind: "paragraph"
      semantic:
        | "title"
        | "subtitle"
        | "heading1"
        | "heading2"
        | "heading3"
        | "paragraph"
        | "callout"
        | "quote"
        | "divider"
        | "caption"
      text: string
      runs?: readonly z.output<typeof DocumentRun>[]
      align?: z.output<typeof ParagraphAlign>
      first_line_indent_pt?: number
      footnote?: string
      page_break_before?: boolean
      callout_tone?: "accent" | "info" | "warn" | "success"
      callout_title?: string
      callout_body?: string
      quote_attribution?: string
      list?: { group: number; type: z.output<typeof DocumentList>["list_type"]; first: boolean }
    }
  | {
      kind: "picture"
      source_url: string
      alt: string
      width_cm?: number
      height_cm?: number
      page_break_before?: boolean
    }
  | Omit<z.output<typeof DocumentChart>, "caption">
  | {
      kind: "page_break"
    }
  | {
      kind: "toc"
      title: string
      levels: "1-2" | "1-3" | "1-4"
      hyperlinks: boolean
      page_numbers: boolean
    }
  | {
      kind: "table"
      variant: "data" | "kpi"
      columns: readonly string[]
      rows: readonly (readonly string[])[]
      column_widths_twips?: readonly number[]
      column_alignments?: readonly z.output<typeof Align>[]
      summary_row?: boolean
      zebra?: boolean
      cell_styles?: readonly z.output<typeof OfficeCellStyle>[]
      merges?: readonly z.output<typeof DocumentTableMerge>[]
      kpi_notes?: readonly (string | undefined)[]
      kpi_tones?: readonly ("positive" | "negative" | "neutral" | "accent" | undefined)[]
    }

const { pageWidthCm, pageHeightCm, portraitChartWidthCm } = OFFICE_DOCUMENT_PLAN_LIMITS
export const sideMarginCm = (pageWidthCm - portraitChartWidthCm) / 2
const twips = (cm: number) => Math.round((cm * 1440) / 2.54)

export function fitDocumentColumnWidths(widths: readonly number[], orientation: "portrait" | "landscape" = "portrait") {
  // Word stores page size and each margin as individually rounded twips.
  const available = twips(orientation === "landscape" ? pageHeightCm : pageWidthCm) - 2 * twips(sideMarginCm)
  const requested = widths.reduce((sum, width) => sum + width, 0)
  if (requested <= available) return widths
  // Round cumulative boundaries and reserve one twip per remaining column.
  let source = 0
  let edge = 0
  return widths.map((width, index) => {
    source += width
    const end = Math.min(
      available - (widths.length - index - 1),
      Math.max(edge + 1, Math.round((source * available) / requested)),
    )
    const fitted = end - edge
    edge = end
    return fitted
  })
}

export function documentNativeBlocks(plan: z.output<typeof AuthorOfficeDocumentInput>): DocumentNativeBlock[] {
  return plan.paragraphs.flatMap<DocumentNativeBlock>((block, group) => {
    if (block.kind === "list") {
      return block.items.map((text, index) => ({
        kind: "paragraph" as const,
        semantic: "paragraph" as const,
        text,
        list: { group, type: block.list_type, first: index === 0 },
      }))
    }
    if (block.kind === "subtitle") {
      return [
        {
          kind: "paragraph",
          semantic: "subtitle",
          text: block.text,
          align: block.align,
          page_break_before: block.page_break_before,
        },
      ]
    }
    if (block.kind === "title" || block.kind === "heading" || block.kind === "paragraph") {
      const semantic = block.kind === "heading" ? (`heading${block.level ?? 1}` as const) : block.kind
      return [
        {
          kind: "paragraph",
          semantic,
          text: block.runs ? block.runs.map((run) => run.text).join("") : block.text!,
          runs: block.runs,
          align: block.align,
          first_line_indent_pt: block.first_line_indent_pt,
          footnote: block.footnote,
          page_break_before: block.page_break_before,
        },
      ]
    }
    if (block.kind === "callout") {
      const fullText = block.title ? `${block.title}\n${block.text}` : block.text
      return [
        {
          kind: "paragraph",
          semantic: "callout",
          text: fullText,
          callout_title: block.title,
          callout_body: block.text,
          callout_tone: block.tone ?? "accent",
          page_break_before: block.page_break_before,
        },
      ]
    }
    if (block.kind === "quote") {
      const fullText = block.attribution ? `${block.text}\n— ${block.attribution}` : block.text
      return [
        {
          kind: "paragraph",
          semantic: "quote",
          text: fullText,
          quote_attribution: block.attribution,
          page_break_before: block.page_break_before,
        },
      ]
    }
    if (block.kind === "divider") {
      return [{ kind: "paragraph", semantic: "divider", text: "" }]
    }
    if (block.kind === "page_break") {
      return [{ kind: "page_break" }]
    }
    if (block.kind === "toc") {
      return [
        {
          kind: "toc",
          title: block.title ?? (isCjkLocale(plan.locale) ? "目录" : "Table of Contents"),
          levels: block.levels ?? "1-3",
          hyperlinks: block.hyperlinks ?? true,
          page_numbers: block.page_numbers ?? true,
        },
      ]
    }
    if (block.kind === "kpi_strip") {
      return [
        {
          kind: "table",
          variant: "kpi",
          ...kpiStripGrid(block),
          kpi_notes: block.items.map((item) => item.note),
          kpi_tones: block.items.map((item) => item.tone),
        },
      ]
    }
    if (block.kind === "picture") {
      const result: DocumentNativeBlock[] = [
        {
          kind: "picture",
          source_url: block.source_url,
          alt: block.alt,
          width_cm: block.width_cm,
          height_cm: block.height_cm,
          page_break_before: block.page_break_before,
        },
      ]
      if (block.caption) {
        result.push({ kind: "paragraph", semantic: "caption", text: block.caption, align: "center" })
      }
      return result
    }
    if (block.kind === "chart") {
      const { caption, ...chart } = block
      const result: DocumentNativeBlock[] = [chart]
      if (caption) result.push({ kind: "paragraph", semantic: "caption", text: caption, align: "center" })
      return result
    }
    if (block.kind === "table") {
      const result: DocumentNativeBlock[] = []
      if (block.caption) {
        result.push({ kind: "paragraph", semantic: "caption", text: block.caption })
      }
      result.push({
        kind: "table",
        variant: "data",
        columns: block.columns,
        rows: block.rows,
        column_widths_twips:
          block.column_widths_twips && fitDocumentColumnWidths(block.column_widths_twips, plan.orientation),
        column_alignments: block.column_alignments,
        summary_row: block.summary_row,
        zebra: block.zebra,
        cell_styles: block.cell_styles,
        merges: block.merges,
      })
      return result
    }
    return []
  })
}
