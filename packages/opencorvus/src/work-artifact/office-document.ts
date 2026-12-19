import { AttachmentStore } from "@/storage/attachment-store"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { workArtifactFilename } from "./filename"
import { officeXmlText } from "./office-xml-text"
import { NativeOfficeChart, OfficeChartLabelFields, officeChartLabelProps, officePreviewCharts } from "./office-chart"
import { CanonicalUrl, OfficeSourceInput, officeDisplaySource } from "./office-source"
import { checkOfficeCellStyles, OfficeCellStyle, OfficeColor as HexColor, OfficeMergeRow } from "./office-table"
import { reviewedWorkArtifactRenders } from "./reviewed-renders"
import {
  OFFICE_DOCUMENT_PLAN_LIMITS,
  OFFICE_SPREADSHEET_PLAN_LIMITS,
  WorkArtifactProfileRegistry,
} from "./profile-registry"
import {
  defaultWorkArtifactPresentationDependencies,
  inspectOfficePackage,
  parseWorkArtifactRuntimeJson,
  assertCompleteWorkArtifactBatch,
  assertZeroWorkArtifactRuntimeIssueCount,
  assertWorkArtifactRuntimeIssues,
  projectID,
  readBoundedFile,
  requireOperationBudget,
  RuntimeReceiptIdentity,
  stagePicture,
  withOfficeWorkspace,
  WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
  WorkArtifactRuntimeError,
  type WorkArtifactPresentationDependencies,
} from "./presentation"
import { renderOfficeHtml } from "./office-html-render"
import { excelTextLiteral, validateSafeExcelFormula } from "./office-formula-safety"
import {
  DOCUMENT_THEME_PALETTES,
  OFFICE_DOCUMENT_THEMES,
  OFFICE_SPREADSHEET_THEMES,
  SPREADSHEET_THEME_PALETTES,
  safeDataBarColor,
} from "./office-themes"

function isCjkLocale(locale: string): boolean {
  return /^(?:zh|ja|ko)(?:-|$)/i.test(locale)
}

function sheetHeaderRow(sheet: { title?: string; subtitle?: string }): number {
  return 1 + (sheet.title ? 1 : 0) + (sheet.subtitle ? 1 : 0)
}

const cjkBannerPattern = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/

/** Merged rows do not auto-fit in Excel. Allocate each explicit line its
 * own wrap budget, including blank lines, within Excel's 409-point limit. */
export function spreadsheetBannerHeight(kind: "title" | "subtitle", text: string, width: number) {
  const title = kind === "title"
  const lineWidth = title ? Math.max(22, width * 0.78) : Math.max(28, width * 1.05)
  let lines = 0
  for (const line of text.split(/\r\n|[\r\n]/)) {
    let weight = 0
    for (const character of line) weight += cjkBannerPattern.test(character) ? 2 : 1
    lines += Math.max(1, Math.ceil(weight / lineWidth))
  }
  if (lines === 1) return title ? 28 : 22
  return Math.min(409, title ? lines * 21 : lines * 17 + 4)
}

const Profile = OfficeSourceInput.shape.profile.extract(["office.document@1", "office.spreadsheet@1"])
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
const Text = officeXmlText().max(8_000)
const OfficeNumberFormat = z.enum([
  "0",
  "0.00",
  "0.00;[Red]-0.00;0.00",
  "#,##0",
  "#,##0.00",
  "#,##0.00;[Red]-#,##0.00;0.00",
  "0.0%",
  "0.00%",
  "0.0%;[Red]-0.0%;0.0%",
  "$#,##0",
  "$#,##0.00",
  '$#,##0;[Red]-$#,##0;"-"',
  '$#,##0.00;[Red]-$#,##0.00;"-"',
  "¥#,##0",
  "¥#,##0.00",
  '¥#,##0;[Red]-¥#,##0;"-"',
  '¥#,##0.00;[Red]-¥#,##0.00;"-"',
  "yyyy-mm-dd",
])
const Locale = z
  .string()
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)
  .default("en-US")
const Align = z.enum(["left", "center", "right"])
const ParagraphAlign = z.enum(["left", "center", "right", "justify"])
const DocumentRun = z
  .object({
    text: Text.min(1),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    color: HexColor.optional(),
    code: z.boolean().optional(),
  })
  .strict()
const DocumentParagraph = z
  .object({
    kind: z.enum(["title", "heading", "paragraph"]),
    text: Text.min(1).optional(),
    runs: z.array(DocumentRun).min(1).max(60).optional(),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    align: ParagraphAlign.optional(),
    first_line_indent_pt: z.number().finite().min(0).max(72).optional(),
    footnote: Text.min(1).max(600).optional(),
    page_break_before: z
      .boolean()
      .optional()
      .describe(
        "Start this text block on a new physical page using the native paragraph property. Use at section starts after existing content; true on the first block creates a leading blank page in the qualified preview.",
      ),
  })
  .strict()
  .superRefine((block, ctx) => {
    if (!block.text && !block.runs) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "text or runs is required for a paragraph block" })
    }
    if (block.runs && block.kind !== "paragraph") {
      ctx.addIssue({ code: "custom", path: ["runs"], message: "inline runs are supported only on paragraph blocks" })
    }
    if (block.runs && block.text && block.runs.map((run) => run.text).join("") !== block.text) {
      ctx.addIssue({ code: "custom", path: ["runs"], message: "runs text concatenation must match text when both are supplied" })
    }
    if (block.level !== undefined && block.kind !== "heading") {
      ctx.addIssue({ code: "custom", path: ["level"], message: "heading level is supported only on heading blocks" })
    }
  })
const DocumentSubtitle = z
  .object({
    kind: z.literal("subtitle"),
    text: Text.min(1),
    align: ParagraphAlign.optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
const DocumentCallout = z
  .object({
    kind: z.literal("callout"),
    title: Text.min(1).max(200).optional(),
    text: Text.min(1),
    tone: z.enum(["accent", "info", "warn", "success"]).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
const DocumentQuote = z
  .object({
    kind: z.literal("quote"),
    text: Text.min(1),
    attribution: Text.min(1).max(200).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
const DocumentDivider = z
  .object({
    kind: z.literal("divider"),
  })
  .strict()
const DocumentCellText = Text.max(OFFICE_DOCUMENT_PLAN_LIMITS.cellCharacters)
const DocumentKpiStrip = z
  .object({
    kind: z.literal("kpi_strip"),
    items: z
      .array(
        z
          .object({
            label: DocumentCellText.min(1).max(80),
            value: DocumentCellText.min(1).max(80),
            note: DocumentCellText.min(1).max(120).optional(),
            tone: z.enum(["positive", "negative", "neutral", "accent"]).optional(),
          })
          .strict(),
      )
      .min(2)
      .max(4),
  })
  .strict()
const ChartReferenceLine = z
  .object({
    value: z.number().finite(),
    label: officeXmlText()
      .trim()
      .min(1)
      .max(60)
      .refine((v) => !v.includes(":"), "reference_line label must not contain ':'")
      .optional(),
    color: HexColor.optional(),
    dash: z.enum(["solid", "dash", "dot"]).optional(),
  })
  .strict()

const ChartTrendline = z.enum(["linear", "exponential", "logarithmic", "polynomial", "power", "movingAvg"])
const OfficeChartDataLabels = z.union([z.boolean(), z.enum(["value", "percent", "value_percent"])])

function formatChartReferenceLine(ref: z.output<typeof ChartReferenceLine>): string {
  const color = stripHex(ref.color ?? "#DC2626")
  const dash = ref.dash ?? "dash"
  if (ref.label) return `${ref.value}:${color}:${ref.label}:${dash}`
  return `${ref.value}:${color}::${dash}`
}

function niceMajorUnit(min: number | undefined, max: number | undefined, explicit?: number): string | undefined {
  if (explicit !== undefined) return String(explicit)
  if (min === undefined || max === undefined) return undefined
  const span = max - min
  if (!Number.isFinite(span) || span <= 0) return undefined
  const rough = span / 5
  const mag = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / mag
  const step = norm <= 1.2 ? 1 : norm <= 2.8 ? 2 : norm <= 6.5 ? 5 : 10
  const unit = Number((step * mag).toPrecision(12))
  return unit > 0 ? String(unit) : undefined
}

const DocumentChartLabel = officeXmlText()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[,:;\r\n]/.test(value), "chart labels must not contain comma, colon, semicolon, or newline")
const DocumentChart = z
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
        (block.kind === "table"
          ? (block.rows.length + 1) * block.columns.length
          : block.kind === "kpi_strip"
            ? block.items.length * 2
            : 0),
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
        if (block.kind === "chart" && block.width_cm !== undefined && block.width_cm > OFFICE_DOCUMENT_PLAN_LIMITS.portraitChartWidthCm) {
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
            message: "portrait document picture width_cm must not exceed 16; set orientation: 'landscape' for wider pictures",
          })
        }
      })
    }
  })

type DocumentNativeBlock =
  | {
      kind: "paragraph"
      semantic: "title" | "subtitle" | "heading1" | "heading2" | "heading3" | "paragraph" | "callout" | "quote" | "divider" | "caption"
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
const sideMarginCm = (pageWidthCm - portraitChartWidthCm) / 2
const twips = (cm: number) => Math.round(cm * 1440 / 2.54)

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
    const end = Math.min(available - (widths.length - index - 1), Math.max(edge + 1, Math.round(source * available / requested)))
    const fitted = end - edge
    edge = end
    return fitted
  })
}

function documentNativeBlocks(plan: z.output<typeof AuthorOfficeDocumentInput>): DocumentNativeBlock[] {
  return plan.paragraphs.flatMap<DocumentNativeBlock>((block, group) => {
    if (block.kind === "list") {
      return block.items.map((text, index) => ({
        kind: "paragraph" as const,
        semantic: "paragraph" as const,
        text,
        list: { group, type: block.list_type, first: index === 0 },
      }))
    }
    if (block.kind === "title") {
      return [{ kind: "paragraph", semantic: "title", text: block.text!, align: block.align, page_break_before: block.page_break_before }]
    }
    if (block.kind === "subtitle") {
      return [{ kind: "paragraph", semantic: "subtitle", text: block.text, align: block.align, page_break_before: block.page_break_before }]
    }
    if (block.kind === "heading") {
      const level = block.level ?? 1
      return [{
        kind: "paragraph",
        semantic: level === 2 ? "heading2" : level === 3 ? "heading3" : "heading1",
        text: block.text!,
        align: block.align,
        footnote: block.footnote,
        page_break_before: block.page_break_before,
      }]
    }
    if (block.kind === "paragraph") {
      const text = block.runs ? block.runs.map((run) => run.text).join("") : block.text!
      return [{
        kind: "paragraph",
        semantic: "paragraph",
        text,
        runs: block.runs,
        align: block.align,
        first_line_indent_pt: block.first_line_indent_pt,
        footnote: block.footnote,
        page_break_before: block.page_break_before,
      }]
    }
    if (block.kind === "callout") {
      const fullText = block.title ? `${block.title}\n${block.text}` : block.text
      return [{
        kind: "paragraph",
        semantic: "callout",
        text: fullText,
        callout_title: block.title,
        callout_body: block.text,
        callout_tone: block.tone ?? "accent",
        page_break_before: block.page_break_before,
      }]
    }
    if (block.kind === "quote") {
      const fullText = block.attribution ? `${block.text}\n— ${block.attribution}` : block.text
      return [{
        kind: "paragraph",
        semantic: "quote",
        text: fullText,
        quote_attribution: block.attribution,
        page_break_before: block.page_break_before,
      }]
    }
    if (block.kind === "divider") {
      return [{ kind: "paragraph", semantic: "divider", text: "" }]
    }
    if (block.kind === "page_break") {
      return [{ kind: "page_break" }]
    }
    if (block.kind === "toc") {
      return [{
        kind: "toc",
        title: block.title ?? (isCjkLocale(plan.locale) ? "目录" : "Table of Contents"),
        levels: block.levels ?? "1-3",
        hyperlinks: block.hyperlinks ?? true,
        page_numbers: block.page_numbers ?? true,
      }]
    }
    if (block.kind === "kpi_strip") {
      const hasNotes = block.items.some((item) => item.note !== undefined)
      return [{
        kind: "table",
        variant: "kpi",
        columns: block.items.map((item) => item.label),
        rows: hasNotes
          ? [block.items.map((item) => item.value), block.items.map((item) => item.note ?? "")]
          : [block.items.map((item) => item.value)],
        kpi_notes: block.items.map((item) => item.note),
        kpi_tones: block.items.map((item) => item.tone),
      }]
    }
    if (block.kind === "picture") {
      const result: DocumentNativeBlock[] = [{
        kind: "picture",
        source_url: block.source_url,
        alt: block.alt,
        width_cm: block.width_cm,
        height_cm: block.height_cm,
        page_break_before: block.page_break_before,
      }]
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
        column_widths_twips: block.column_widths_twips && fitDocumentColumnWidths(block.column_widths_twips, plan.orientation),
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
const TextEqualityCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal text or blanks, over the same start_row/end_row range."),
    equals: Text.min(1)
      .max(120)
      .describe("Literal text equality, ignoring case. Spaces, quotes, *, ? and ~ remain literal characters."),
  })
  .strict()
const NumericComparisonCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal numbers or blanks, over the same start_row/end_row range."),
    compare: z
      .enum([">", ">=", "=", "<>", "<", "<="])
      .describe("Native numeric comparison; a blank never matches, including =0."),
    value: z.number().finite().describe("Finite numeric threshold. Text, booleans and formula expressions are not numbers."),
  })
  .strict()
const AggregateCondition = z.union([TextEqualityCondition, NumericComparisonCondition])
const AdditionalCondition = AggregateCondition.optional().describe(
  "A second literal text equality or numeric comparison; both conditions must match the same row.",
)
const AggregateWhere = z.union([
  TextEqualityCondition.extend({ and: AdditionalCondition }),
  NumericComparisonCondition.extend({ and: AdditionalCondition }),
])
// Function names and text operands are already serialized when this check
// runs. Any remaining reserved sequence would change the referenced name.
const nativeReferenceIssue = "The native Excel evaluator removes _xlfn. from reference names. Use a worksheet or range reference without this sequence."
function preservesExcelReference(value: string) {
  return !value.includes("_xlfn.")
}

const AggregateCell = z
  .object({
    formula: z
      .object({
        function: z.enum(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"]),
        source_sheet: officeXmlText()
          .min(1)
          .max(31)
          .refine(preservesExcelReference, nativeReferenceIssue)
          .optional()
          .describe("Exact declared worksheet name, including case. Omit to use the current worksheet."),
        column: z
          .number()
          .int()
          .min(1)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
          .describe(
            "One-based source column: 1=A, 2=B, 3=C. SUM/COUNT/AVERAGE/MIN/MAX require literal numbers or blanks. AVERAGE includes zero and skips blanks; it requires at least one matching numeric value. MIN/MAX include zero and negatives, skip blanks, and return native zero for an empty numeric selection. Conditional MIN/MAX use FILTER and require Excel 2021+/Microsoft 365 for client recalculation. COUNTA accepts non-empty literal text, numbers, booleans or blanks; empty text and formula sources are outside this profile.",
          ),
        start_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3),
        end_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3)
          .describe(
            "Inclusive Excel row within the source sheet's data. Same-sheet ranges can be beside or below the aggregate. All source and condition cells must be literals or blanks.",
          ),
        where: AggregateWhere.optional(),
      })
      .strict(),
    number_format: OfficeNumberFormat.optional().describe(
      "Display format for this aggregate cell: 0 for integers, 0.00 for two decimals, or 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00. Overrides its column number format; omit to inherit the column format. Keeps the formula and computed precision unchanged.",
    ),
  })
  .strict()
const ExpressionCell = z
  .object({
    expr: officeXmlText()
      .trim()
      .min(1)
      .max(1_000)
      .describe(
        "Pure native Excel calculation formula (with or without leading =), e.g. 'C2-B2', 'IFERROR((C2-B2)/B2,0)', 'SUM(D2:D20)', or 'SUMIFS(...)'. Supports arithmetic, financial, statistical, lookup, text, and date functions plus intra-workbook sheet references; rejects external links and unsafe functions.",
      ),
    number_format: OfficeNumberFormat.optional(),
  })
  .strict()
  .superRefine((cell, ctx) => {
    const checked = validateSafeExcelFormula(cell.expr)
    if (!checked.ok) {
      ctx.addIssue({ code: "custom", path: ["expr"], message: checked.message })
    } else if (!preservesExcelReference(checked.formula)) {
      ctx.addIssue({ code: "custom", path: ["expr"], message: nativeReferenceIssue })
    }
  })

const Cell = z.union([Text, z.number().finite(), z.boolean(), z.null(), AggregateCell, ExpressionCell])

function isAggregateCell(value: z.output<typeof Cell>): value is z.output<typeof AggregateCell> {
  return typeof value === "object" && value !== null && "formula" in value
}

function isExpressionCell(value: z.output<typeof Cell>): value is z.output<typeof ExpressionCell> {
  return typeof value === "object" && value !== null && "expr" in value
}

function isFormulaCell(value: z.output<typeof Cell>): value is z.output<typeof AggregateCell> | z.output<typeof ExpressionCell> {
  return isAggregateCell(value) || isExpressionCell(value)
}

function normalizedExpressionFormula(cell: z.output<typeof ExpressionCell>): string {
  const checked = validateSafeExcelFormula(cell.expr)
  if (!checked.ok) throw new Error(checked.message)
  return checked.formula
}

function spreadsheetCellContent(value: z.output<typeof Cell>): Record<string, string> {
  if (value === null) return {}
  if (isAggregateCell(value)) return { formula: aggregateFormula(value) }
  if (isExpressionCell(value)) return { formula: normalizedExpressionFormula(value) }
  return {
    // OfficeCLI consumes one leading apostrophe as its literal-text prefix.
    value: typeof value === "string" && value.startsWith("'") ? "'" + value : String(value),
    type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string",
  }
}

function spreadsheetCellNumberFormat(
  value: z.output<typeof Cell>,
  columnFormat: z.output<typeof OfficeNumberFormat> | null | undefined,
) {
  if (isFormulaCell(value)) return value.number_format ?? columnFormat ?? "General"
  return typeof value === "number" ? columnFormat ?? "General" : "General"
}

function stripHex(color: string): string {
  return color.startsWith("#") ? color.slice(1).toUpperCase() : color.toUpperCase()
}

function cellFormulaIsCrossSheet(value: z.output<typeof AggregateCell> | z.output<typeof ExpressionCell>): boolean {
  if (isAggregateCell(value)) return value.formula.source_sheet !== undefined
  return /!/.test(normalizedExpressionFormula(value))
}

function aggregateConditions(formula: z.output<typeof AggregateCell>["formula"]) {
  const where = formula.where
  return where ? [where, ...(where.and ? [where.and] : [])] : []
}

function aggregateFormula(value: z.output<typeof AggregateCell>): string {
  const { function: operation, source_sheet, column, start_row, end_row } = value.formula
  const prefix = source_sheet === undefined ? "" : `'${source_sheet.replaceAll("'", "''")}'!`
  const conditions = aggregateConditions(value.formula)
  const reference = (sourceColumn: number, asRange = false) => {
    const letter = String.fromCharCode(64 + sourceColumn)
    const start = `${prefix}${letter}${start_row}`
    // Scalar conversions need a cell value for a conditional one-cell source.
    // Range consumers retain the source's blank identity, including FILTER input.
    return !asRange && conditions.length > 0 && start_row === end_row ? start : `${start}:${letter}${end_row}`
  }
  const range = reference(column, true)
  if (conditions.length === 0) return `${operation}(${range})`
  const values = reference(column)
  const selection = conditions
    .map((condition) => {
      const matchRange = reference(condition.column)
      if ("compare" in condition) {
        return `N(ISNUMBER(${matchRange}))*N(${matchRange}${condition.compare}${condition.value})`
      }
      return `N(${matchRange}=${excelTextLiteral(condition.equals)})`
    })
    .join("*")
  // Native conversions preserve blank positions and distinguish numeric counts
  // from non-empty literal counts. The native engine does all arithmetic.
  const numericMask = `N(ISNUMBER(${values}))`
  if (operation === "MIN" || operation === "MAX") return `${operation}(FILTER(${range},${selection}*${numericMask},0))`
  // Arithmetic on the numeric range preserves its shape. Some spreadsheet
  // evaluators implicitly intersect a bare range passed to N at its first cell.
  const conversion =
    operation === "SUM" || operation === "AVERAGE"
      ? `(${values}+0)`
      : operation === "COUNT"
        ? numericMask
        : `N(NOT(ISBLANK(${values})))`
  const result = `SUMPRODUCT(${selection}*${conversion})`
  return operation === "AVERAGE" ? `${result}/SUMPRODUCT(${selection}*${numericMask})` : result
}
const SpreadsheetRangeRef = z.string().regex(/^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/).superRefine((value, ctx) => {
  const match = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(value)
  if (!match) return
  const fromColumn = match[1]!.charCodeAt(0) - 64
  const toColumn = match[3]!.charCodeAt(0) - 64
  const fromRow = Number(match[2])
  const toRow = Number(match[4])
  if (fromColumn > toColumn || fromRow > toRow || toColumn > OFFICE_SPREADSHEET_PLAN_LIMITS.columns || toRow > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3)
    ctx.addIssue({ code: "custom", message: "range must be a forward cell rectangle within the worksheet plan grid" })
})

const SpreadsheetConditionalFormat = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("databar"),
      range: SpreadsheetRangeRef,
      color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("colorscale"),
      range: SpreadsheetRangeRef,
      min_color: HexColor.optional(),
      mid_color: HexColor.optional(),
      max_color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("cellis"),
      range: SpreadsheetRangeRef,
      operator: z.enum([
        "greaterThan",
        "lessThan",
        "greaterThanOrEqual",
        "lessThanOrEqual",
        "equal",
        "notEqual",
        "between",
      ]),
      value: officeXmlText().trim().min(1).max(120),
      value2: officeXmlText().trim().min(1).max(120).optional(),
      fill: HexColor.optional(),
      color: HexColor.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("iconset"),
      range: SpreadsheetRangeRef,
      iconset: z.enum(["3arrows", "3trafficLights1", "3flags", "3symbols", "4arrows", "5rating"]),
      reverse: z.boolean().optional(),
      show_value: z.boolean().optional(),
    })
    .strict(),
])

const SpreadsheetCellRef = z
  .string()
  .regex(/^([A-Z])([1-9][0-9]*)$/)
  .superRefine((value, ctx) => {
    const match = /^([A-Z])([1-9][0-9]*)$/.exec(value)
    if (!match) return
    const col = match[1]!.charCodeAt(0) - 64
    const row = Number(match[2])
    if (col > OFFICE_SPREADSHEET_PLAN_LIMITS.columns || row > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3) {
      ctx.addIssue({ code: "custom", message: "cell reference must be within the worksheet plan grid" })
    }
  })

const SpreadsheetSparkline = z
  .object({
    type: z.enum(["line", "column", "winloss"]).default("line"),
    data_range: SpreadsheetRangeRef,
    location: SpreadsheetCellRef,
    color: HexColor.optional(),
    negative_color: HexColor.optional(),
    markers: z.boolean().optional(),
    high_point: z.boolean().optional(),
    low_point: z.boolean().optional(),
  })
  .strict()

const SpreadsheetChartAnchor = z.string().regex(/^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/).superRefine((value, ctx) => {
  const match = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(value)
  if (!match) return
  const fromColumn = match[1]!.charCodeAt(0) - 64
  const toColumn = match[3]!.charCodeAt(0) - 64
  const fromRow = Number(match[2])
  const toRow = Number(match[4])
  if (fromColumn >= toColumn || fromRow >= toRow || toColumn > OFFICE_SPREADSHEET_PLAN_LIMITS.columns || toRow > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3)
    ctx.addIssue({ code: "custom", message: "chart anchor must be a forward rectangle within the worksheet plan grid" })
})

const SpreadsheetValidationOption = officeXmlText()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !/[",\r\n]/.test(value), "validation dropdown option must not contain quotes, commas, or newlines")

const SpreadsheetValidation = z
  .object({
    range: SpreadsheetRangeRef,
    options: z.array(SpreadsheetValidationOption).min(1).max(30),
    allow_blank: z.boolean().optional(),
  })
  .strict()
  .superRefine((validation, ctx) => {
    if (validation.options.join(",").length > 250) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "validation dropdown list exceeds Excel's 250-character inline list limit",
      })
    }
  })

const SpreadsheetChart = z
  .object({
    chart_type: z.enum([
      "column",
      "bar",
      "line",
      "area",
      "pie",
      "doughnut",
      "scatter",
      "waterfall",
      "combo",
      "radar",
      "stackedColumn",
      "percentStackedColumn",
      "stackedBar",
      "stackedArea",
    ]),
    title: officeXmlText().trim().min(1).max(160),
    category_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
    value_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns).optional(),
    value_columns: z.array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)).min(1).max(12).optional(),
    start_row: z.number().int().min(2).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3).optional(),
    end_row: z.number().int().min(2).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 3),
    anchor: SpreadsheetChartAnchor,
    legend: z.enum(["none", "top", "bottom", "left", "right"]).optional(),
    data_labels: OfficeChartDataLabels.optional(),
    ...OfficeChartLabelFields,
    colors: z.array(HexColor).min(1).max(12).optional(),
    disp_units: z.enum(["thousands", "tenThousands", "millions", "billions"]).optional(),
    axis_num_fmt: officeXmlText().trim().min(1).max(64).optional(),
    axis_title: officeXmlText().trim().min(1).max(100).optional(),
    category_title: officeXmlText().trim().min(1).max(100).optional(),
    axis_min: z.number().finite().optional(),
    axis_max: z.number().finite().optional(),
    major_unit: z.number().finite().positive().optional(),
    reference_line: ChartReferenceLine.optional(),
    trendline: ChartTrendline.optional(),
    smooth: z.boolean().optional(),
    markers: z.boolean().optional(),
  })
  .strict()
  .superRefine((chart, ctx) => {
    if (chart.axis_min !== undefined && chart.axis_max !== undefined && chart.axis_min >= chart.axis_max) {
      ctx.addIssue({ code: "custom", path: ["axis_max"], message: "chart axis_max must be greater than axis_min" })
    }
    if (chart.value_column === undefined && (!chart.value_columns || chart.value_columns.length === 0)) {
      ctx.addIssue({ code: "custom", path: ["value_column"], message: "chart requires value_column or value_columns" })
    }
    if (chart.value_columns) {
      if (chart.value_column !== undefined &&
          (chart.value_columns.length !== 1 || chart.value_columns[0] !== chart.value_column)) {
        ctx.addIssue({
          code: "custom",
          path: ["value_columns"],
          message: "value_columns must equal [value_column] when both fields are supplied",
        })
      }
      if (chart.chart_type === "scatter" && chart.value_columns.length > 1) {
        ctx.addIssue({ code: "custom", path: ["value_columns"], message: "scatter chart accepts a single value column" })
      }
      for (let i = 1; i < chart.value_columns.length; i++) {
        if (chart.value_columns[i]! !== chart.value_columns[i - 1]! + 1) {
          ctx.addIssue({
            code: "custom",
            path: ["value_columns"],
            message: "multi-series value_columns must be contiguous ascending one-based column indices",
          })
          break
        }
      }
    }
  })

function chartSeriesColumns(chart: z.output<typeof SpreadsheetChart>): readonly number[] {
  return chart.value_columns ?? (chart.value_column !== undefined ? [chart.value_column] : [])
}

function canonicalOfficeChartType(chartType: z.output<typeof SpreadsheetChart | typeof DocumentChart>["chart_type"]): string {
  switch (chartType) {
    case "stackedColumn":
      return "column_stacked"
    case "percentStackedColumn":
      return "column_percentStacked"
    case "stackedBar":
      return "bar_stacked"
    case "stackedArea":
      return "area_stacked"
    default:
      return chartType
  }
}

export const AuthorOfficeSpreadsheetInput = z
  .object({
    profile: z.literal("office.spreadsheet@1"),
    filename: workArtifactFilename("xlsx"),
    locale: Locale,
    theme: z.enum(OFFICE_SPREADSHEET_THEMES).optional(),
    sheets: z
      .array(
        z
          .object({
            name: officeXmlText()
              .trim()
              .min(1)
              .max(31)
              .refine(
                (value) => !/[\[\]:*?/\\\u0000-\u001f]/.test(value) && !/^'|'$/.test(value),
                "sheet name must be an Excel tab name",
              ),
            columns: z.array(Text.min(1).max(120)).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
            rows: z
              .array(z.array(Cell).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns))
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)
              .describe("Data rows in column order. Omitted trailing cells are blank. Use null for interior blanks and [] for a blank row."),
            charts: z.array(SpreadsheetChart).max(OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet).optional()
              .describe("Native editable charts (column, bar, line, area, pie, doughnut, scatter) bound to this sheet's cells. Supports single value_column or contiguous multi-series value_columns, optional legend, data_labels, and colors."),
            column_number_formats: z
              .array(OfficeNumberFormat.nullable())
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column using any of the 16 qualified integer, decimal, thousands, percentage, USD/CNY currency, red-negative, or yyyy-mm-dd formats, or null for General.",
              ),
            column_widths: z
              .array(
                z
                  .number()
                  .finite()
                  .min(OFFICE_SPREADSHEET_PLAN_LIMITS.minColumnWidth)
                  .max(OFFICE_SPREADSHEET_PLAN_LIMITS.maxColumnWidth)
                  .nullable(),
              )
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column: native Excel character width from 1 to 80, or null to retain native autofit. Use explicit widths to fit formatted amounts, then review the actual render.",
              ),
            column_alignments: z.array(Align).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns).optional(),
            freeze_header: z.boolean().optional(),
            freeze_columns: z.number().int().min(1).max(6).optional(),
            auto_filter: z.boolean().optional(),
            summary_rows: z.array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)).max(20).optional(),
            section_rows: z.array(z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows)).max(30).optional(),
            cell_styles: z.array(OfficeCellStyle).max(200).optional(),
            validations: z.array(SpreadsheetValidation).max(16).optional(),
            zebra: z.boolean().optional(),
            wrap_text: z.boolean().optional(),
            tab_color: HexColor.optional(),
            financial_color_coding: z.boolean().optional(),
            conditional_formats: z.array(SpreadsheetConditionalFormat).max(8).optional(),
            sparklines: z.array(SpreadsheetSparkline).max(20).optional(),
            title: Text.min(1).max(200).optional(),
            subtitle: Text.min(1).max(300).optional(),
            show_gridlines: z.boolean().optional(),
            print_landscape: z.boolean().optional(),
            fit_to_page: z.boolean().optional(),
          })
          .strict()
          .overwrite((sheet) => ({
            ...sheet,
            rows: sheet.rows.map((row) => {
              const missing = sheet.columns.length - row.length
              return missing > 0 ? row.concat(Array<null>(missing).fill(null)) : row
            }),
          }))
          .superRefine((sheet, ctx) => {
            const headerRow = sheetHeaderRow(sheet)
            if (sheet.column_number_formats && sheet.column_number_formats.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_number_formats"],
                message: "column number formats must match the column count",
              })
            if (sheet.column_widths && sheet.column_widths.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_widths"],
                message: "column widths must match the column count",
              })
            if (sheet.column_alignments && sheet.column_alignments.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_alignments"],
                message: "column alignments must match the column count",
              })
            if (sheet.freeze_columns !== undefined && sheet.freeze_columns >= sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["freeze_columns"],
                message: "freeze_columns must be less than the worksheet column count",
              })
            if (sheet.summary_rows?.some((rowNum) => rowNum > sheet.rows.length))
              ctx.addIssue({
                code: "custom",
                path: ["summary_rows"],
                message: "summary_rows indices must be within the sheet data rows",
              })
            if (sheet.section_rows?.some((rowNum) => rowNum > sheet.rows.length))
              ctx.addIssue({
                code: "custom",
                path: ["section_rows"],
                message: "section_rows indices must be within the sheet data rows",
              })
            checkOfficeCellStyles(sheet, ctx)
            sheet.rows.forEach((row, index) => {
              if (row.length > sheet.columns.length) {
                ctx.addIssue({ code: "custom", path: ["rows", index], message: "row contains more cells than the declared columns" })
              }
            })
            sheet.charts?.forEach((chart, index) => {
              const field = ["charts", index]
              const seriesCols = chartSeriesColumns(chart)
              const valueField = chart.value_columns ? "value_columns" : "value_column"
              if (chart.category_column > sheet.columns.length)
                ctx.addIssue({ code: "custom", path: [...field, "category_column"], message: "chart column must belong to this worksheet" })
              for (const col of seriesCols) {
                if (col > sheet.columns.length) {
                  ctx.addIssue({ code: "custom", path: [...field, valueField], message: "chart column must belong to this worksheet" })
                  break
                }
                if (col === chart.category_column) {
                  ctx.addIssue({ code: "custom", path: [...field, valueField], message: "chart values and categories must use distinct columns" })
                  break
                }
              }
              const anchorMatch = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(chart.anchor)
              if (anchorMatch && Number(anchorMatch[4]) > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + headerRow)
                ctx.addIssue({ code: "custom", path: [...field, "anchor"], message: "chart anchor must be a forward rectangle within the worksheet plan grid" })
              const chartStartRow = chart.start_row ?? headerRow + 1
              if (chartStartRow <= headerRow || chartStartRow > sheet.rows.length + headerRow || chartStartRow > chart.end_row)
                ctx.addIssue({ code: "custom", path: [...field, "start_row"], message: "chart start row must be within data rows and not exceed end row" })
              if (chart.end_row <= headerRow || chart.end_row > sheet.rows.length + headerRow)
                ctx.addIssue({ code: "custom", path: [...field, "end_row"], message: "chart end row must belong to this worksheet" })
              for (const row of sheet.rows.slice(Math.max(0, chartStartRow - headerRow - 1), Math.max(0, chart.end_row - headerRow))) {
                const category = row[chart.category_column - 1]
                if (chart.chart_type === "scatter" ? typeof category !== "number" || !Number.isFinite(category) : typeof category !== "string" || category.length === 0)
                  ctx.addIssue({ code: "custom", path: [...field, "category_column"], message: chart.chart_type === "scatter" ? "scatter X coordinates must be finite literal numeric cells" : "chart categories must be nonempty literal text cells" })
                for (const col of seriesCols) {
                  const value = row[col - 1]
                  if (value === undefined || (typeof value !== "number" && !isFormulaCell(value))) {
                    ctx.addIssue({ code: "custom", path: [...field, valueField], message: "chart values must be numeric cells or native aggregate cells" })
                    break
                  }
                }
              }
            })
          }),
      )
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.sheets),
  })
  .strict()
  .superRefine((plan, ctx) => {
    if (new Set(plan.sheets.map((sheet) => sheet.name.toLowerCase())).size !== plan.sheets.length)
      ctx.addIssue({ code: "custom", path: ["sheets"], message: "sheet names must be unique" })
    plan.sheets.forEach((sheet, sheetIndex) => {
      sheet.rows.forEach((row, index) => {
        if (row.length !== sheet.columns.length) return
        row.forEach((value, columnIndex) => {
          if (!isAggregateCell(value)) return
          const formula = value.formula
          const field = ["sheets", sheetIndex, "rows", index, columnIndex, "formula"]
          const source =
            formula.source_sheet === undefined
              ? sheet
              : plan.sheets.find((candidate) => candidate.name === formula.source_sheet)
          if (!source) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "source_sheet"],
              message: "formula source_sheet must exactly match a declared worksheet name",
            })
            return
          }
          if (formula.column > source.columns.length) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "column"],
              message: "formula column must belong to the source worksheet",
            })
            return
          }
          const sourceHeaderRow = sheetHeaderRow(source)
          // Literal inputs are written across the whole workbook before any
          // formula. Check the actual referenced cells below, independent of layout.
          if (
            formula.start_row < sourceHeaderRow + 1 ||
            formula.end_row < formula.start_row ||
            formula.end_row > source.rows.length + sourceHeaderRow
          ) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "end_row"],
              message: "formula range must be ordered and within the source worksheet data rows",
            })
            return
          }
          const conditions = aggregateConditions(formula)
          const invalidColumn = conditions.findIndex((condition) => condition.column > source.columns.length)
          if (invalidColumn >= 0) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "where", ...(invalidColumn === 1 ? ["and"] : []), "column"],
              message: "formula condition column must belong to the source worksheet",
            })
            return
          }
          for (let sourceRow = formula.start_row; sourceRow <= formula.end_row; sourceRow++) {
            const dataRow = source.rows[sourceRow - sourceHeaderRow - 1]
            const literal = dataRow?.[formula.column - 1]
            const validSource =
              formula.function === "COUNTA"
                ? literal === null ||
                  typeof literal === "number" ||
                  typeof literal === "boolean" ||
                  (typeof literal === "string" && literal.length > 0)
                : literal === null || typeof literal === "number"
            if (!validSource) {
              ctx.addIssue({
                code: "custom",
                path: field,
                message:
                  formula.function === "COUNTA"
                    ? "COUNTA range must contain only non-empty literal text, numbers, booleans or blanks"
                    : "formula range must contain only literal numbers or blanks",
              })
              break
            }
            const invalidMatch = conditions.findIndex((condition) => {
              const match = dataRow?.[condition.column - 1]
              return match !== null && typeof match !== ("compare" in condition ? "number" : "string")
            })
            if (invalidMatch >= 0) {
              ctx.addIssue({
                code: "custom",
                path: [...field, "where", ...(invalidMatch === 1 ? ["and"] : [])],
                message:
                  "compare" in conditions[invalidMatch]!
                    ? "formula numeric condition range must contain only literal numbers or blanks"
                    : "formula condition range must contain only literal text or blanks",
              })
              break
            }
          }
        })
      })
    })
  })
/** Compare the resolved source, leaving the caller's explicit formula spelling
 * intact for execution, storage and native readback. Parsing owns a fresh plan. */
export function spreadsheetAuthorComparisonInput(input: unknown) {
  const plan = AuthorOfficeSpreadsheetInput.safeParse(input)
  if (!plan.success) return
  for (const sheet of plan.data.sheets) {
    for (const row of sheet.rows) {
      for (const cell of row) {
        if (isAggregateCell(cell) && cell.formula.source_sheet === sheet.name) delete cell.formula.source_sheet
      }
    }
  }
  return plan.data
}

export const AuthorOfficeInput = z.discriminatedUnion("profile", [
  AuthorOfficeDocumentInput,
  AuthorOfficeSpreadsheetInput,
])
const InspectOfficeInput = OfficeSourceInput.extend({ profile: Profile })
export const DeliverOfficeInput = z
  .object({
    profile: Profile,
    title: z.string().trim().min(1).max(160),
    source_url: CanonicalUrl,
    validation_receipt_url: CanonicalUrl,
    validation_receipt_sha: Digest,
  })
  .strict()
const ReviewRender = z.object({ page: z.number().int().positive(), url: CanonicalUrl, sha: Digest }).strict()
export const OfficeValidationReceiptPayload = z
  .object({
    schema_version: z.literal(1),
    profile: Profile,
    source_url: CanonicalUrl,
    source_sha: Digest,
    runtime: RuntimeReceiptIdentity,
    renderer: z
      .object({
        id: z.literal("officecli-html-browser@1"),
        version: z.string().min(1),
        playwright_version: z.string().min(1),
        node_version: z.string().min(1),
      })
      .strict(),
    resource_usage: z
      .object({
        input_bytes: z.number().int().nonnegative(),
        runtime_output_bytes: z.number().int().nonnegative(),
        render_bytes: z.number().int().nonnegative(),
        wall_clock_ms: z.number().int().positive(),
      })
      .strict(),
    renders: z.array(ReviewRender).min(1).max(40),
    preview: z.object({ url: CanonicalUrl, sha: Digest }).strict(),
  })
  .strict()
type Operation = {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
  deadline?: number
}
function format(profile: z.output<typeof Profile>) {
  return profile === "office.document@1" ? ("docx" as const) : ("xlsx" as const)
}
function mime(profile: z.output<typeof Profile>) {
  return WorkArtifactProfileRegistry.require(profile).mimeTypes[0]!
}

function documentText(text: string) {
  return text.replace(/\r\n?|\v/g, "\n")
}

function runner(input: Operation, directory: string, deadline: number, outputLimit: number, wallClockMs: number) {
  let bytes = 0
  return {
    get bytes() {
      return bytes
    },
    async run(args: string[]) {
      const maxOutputBytes = outputLimit - bytes
      if (maxOutputBytes < 1) throw new Error(`Work Artifact operation output exceeded ${outputLimit} bytes`)
      const result = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runOfficeCli({
        executionAuthority: input.executionAuthority,
        args,
        cwd: directory,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, wallClockMs, input.abort),
        maxOutputBytes,
      })
      bytes += result.stdout.byteLength + result.stderr.byteLength
      if (bytes > outputLimit) throw new Error(`Work Artifact operation output exceeded ${outputLimit} bytes`)
      requireOperationBudget(deadline, wallClockMs, input.abort)
      return result
    },
    async json(args: string[]) {
      return parseWorkArtifactRuntimeJson((await this.run(args)).stdout, "OfficeCLI")
    },
  }
}

const NativeWorkbook = z.object({
  path: z.literal("/"),
  type: z.literal("workbook"),
  format: z.object({ "workbook.date1904": z.boolean().optional() }),
  children: z.array(z.unknown()),
})

async function readOfficeWorkbook(native: ReturnType<typeof runner>, filename: string, scope: "dates" | "sheets") {
  // One root read keeps all sheets and their chart inventories on the same
  // workbook revision. Validation only needs the date system.
  const result = await native.json(["get", filename, "/", ...(scope === "sheets" ? ["--depth", "3"] : []), "--json"])
  const workbook = z.object({ results: z.array(NativeWorkbook).length(1) }).parse(result.data).results[0]!
  // OfficeCLI omits the flag for Excel's default 1900 date system.
  return { dateSystem: workbook.format["workbook.date1904"] === true ? "1904" : "1900", sheets: workbook.children }
}

const NativeSheet = z.object({
  type: z.literal("sheet"),
  path: z.string(),
  children: z.array(
    z.union([
      z.object({
        type: z.literal("row"),
        children: z.array(
          z.object({
            type: z.literal("cell"),
            path: z.string(),
            text: z.string(),
            format: z.object({
              type: z.string(),
              numberformat: z.string().optional(),
              formula: z.string().optional(),
              computedValue: z.string().optional(),
              cachedValue: z.string().optional(),
              evaluated: z.boolean().optional(),
            }),
          }),
        ),
      }),
      z.object({ type: z.literal("chart"), path: z.string() }),
      z.object({ type: z.string(), path: z.string().optional() }).passthrough(),
    ]),
  ),
})

async function readOfficeSpreadsheetSheet(
  native: ReturnType<typeof runner>,
  filename: string,
  sheetName: string,
  node: unknown,
) {
  const sheet = NativeSheet.parse(node)
  if (sheet.path !== `/${sheetName}`) throw new Error("Office spreadsheet returned a different worksheet identity")
  const cells = sheet.children.flatMap((row) =>
    row.type === "row" && "children" in row && Array.isArray(row.children)
      ? row.children.map((cell) => ({
          address: cell.path.slice(`/${sheetName}/`.length),
          value: cell.text,
          type: cell.format.type,
          numberFormat: cell.format.numberformat ?? "General",
          ...(cell.format.formula !== undefined
            ? {
                formula: cell.format.formula,
                computedValue: cell.format.computedValue,
                cachedValue: cell.format.cachedValue,
                evaluated: cell.format.evaluated,
              }
            : {}),
        }))
      : [],
  )
  const paths = sheet.children
    .filter((node): node is { type: "chart"; path: string } => node.type === "chart" && typeof node.path === "string")
    .map((node) => node.path)
  if (paths.length > OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet)
    throw new Error("Office spreadsheet chart inventory exceeds the profile limit")
  const charts: z.output<typeof NativeOfficeChart>[] = []
  for (const [index, chartPath] of paths.entries()) {
    if (chartPath !== `/${sheetName}/chart[${index + 1}]`)
      throw new Error("Office spreadsheet returned an invalid chart inventory")
    const read = await native.json(["get", filename, chartPath, "--json"])
    const chart = z.object({ results: z.array(NativeOfficeChart).length(1) }).parse(read.data).results[0]!
    if (chart.path !== chartPath) throw new Error("Office spreadsheet returned an invalid chart path")
    charts.push(chart)
  }
  return { cells, charts }
}

function officeChartNumericValuesMatch(value: unknown, expected: readonly number[]) {
  if (typeof value !== "string") return false
  const values = value.split(",")
  return values.length === expected.length && expected.every((item, row) =>
    Number.isFinite(item) && values[row]!.trim().length > 0 && Number(values[row]) === item,
  )
}

export function verifiedOfficeChartDataSeries(
  chart: z.output<typeof NativeOfficeChart>,
  line: z.output<typeof ChartReferenceLine> | undefined,
  pointCount: number,
) {
  const refs = chart.children.filter(child => child.format.refLine === "true")
  if (refs.length !== (line ? 1 : 0)) {
    throw new WorkArtifactRuntimeError(`Office chart reference line count differs at ${chart.path}`, {
      expected: line ? 1 : 0, actual: refs.length,
    })
  }
  if (line) {
    const { name, values } = refs[0]!.format
    if (line.label !== undefined && name !== line.label) {
      throw new WorkArtifactRuntimeError(`Office chart reference line label differs at ${chart.path}`, {
        expected: line.label, actual: name,
      })
    }
    if (!officeChartNumericValuesMatch(values, Array.from({ length: pointCount }, () => line.value))) {
      throw new WorkArtifactRuntimeError(`Office chart reference line values differ at ${chart.path}`, {
        expected: line.value, pointCount, actual: values,
      })
    }
  }
  return chart.children.filter(child => child.format.refLine !== "true")
}

function spreadsheetChartReferenceMatches(value: unknown, sheetName: string, column: number, startRow: number, endRow: number) {
  if (typeof value !== "string") return false
  const match = /^(?:'((?:[^']|'')+)'|([^!']+))!\$([A-Z])\$([1-9][0-9]*):\$([A-Z])\$([1-9][0-9]*)$/.exec(value)
  if (!match) return false
  const sheet = match[1] === undefined ? match[2] : match[1].replaceAll("''", "'")
  const letter = String.fromCharCode(64 + column)
  return sheet === sheetName && match[3] === letter && match[5] === letter && Number(match[4]) === startRow && Number(match[6]) === endRow
}

async function readOfficeDocumentCharts(native: ReturnType<typeof runner>, filename: string) {
  const query = await native.json(["query", filename, "chart", "--json"])
  const { matches, results } = z.object({
    matches: z.number().int().nonnegative(),
    results: z.array(NativeOfficeChart),
  }).parse(query.data)
  if (matches !== results.length || results.some((chart, index) => chart.path !== `/chart[${index + 1}]`))
    throw new WorkArtifactRuntimeError("Office document returned an invalid chart inventory", {
      matches, paths: results.map((chart) => chart.path),
    })
  return results
}

function verifyDocumentCharts(
  charts: z.output<typeof NativeOfficeChart>[],
  planned: Extract<DocumentNativeBlock, { kind: "chart" }>[],
) {
  if (charts.length !== planned.length)
    throw new WorkArtifactRuntimeError("Office document chart count differs from the typed plan", {
      expected: planned.length, actual: charts.length,
    })
  for (const [index, expected] of planned.entries()) {
    const chart = charts[index]!
    const series = verifiedOfficeChartDataSeries(chart, expected.reference_line, expected.categories.length)
    if (
      chart.format.chartType !== canonicalOfficeChartType(expected.chart_type) ||
      chart.format.title !== expected.title ||
      chart.format.categories !== expected.categories.join(",") ||
      series.length !== expected.series.length ||
      expected.series.some(({ name, values }, i) =>
        series[i]!.format.name !== name || !officeChartNumericValuesMatch(series[i]!.format.values, values)
      )
    )
      throw new WorkArtifactRuntimeError(`Office document chart differs from the typed plan at ${chart.path}`, {
        expected, actual: chart,
      })
  }
}

async function readOfficeDocumentBody(
  native: ReturnType<typeof runner>,
  filename: string,
  elements: readonly { type: string; path: string }[],
) {
  const paths = elements.filter((element) => element.type === "table").map((element) => element.path)
  // Depth four includes the cell paragraphs of every table in a single read.
  const result = await native.json(["get", filename, "/body", "--depth", paths.length ? "4" : "1", "--json"])
  const body = z.object({
    results: z.array(z.object({
      type: z.literal("body"),
      children: z.array(z.object({ type: z.string(), path: z.string() }).passthrough()),
    })).length(1),
  }).parse(result.data).results[0]!
  const tables = body.children.filter((node) => node.type === "table").map(parseOfficeDocumentTable)
  if (tables.length !== paths.length || tables.some((table, index) => table.path !== paths[index]))
    throw new WorkArtifactRuntimeError("Office document table order differs from the text view", {
      paths, actual: tables.map((table) => table.path),
    })
  const Paragraph = z.object({
    path: z.string(),
    text: z.string().optional(),
    format: z
      .object({
        pageBreakBefore: z.boolean().optional(),
        numId: z.string().optional(),
        numLevel: z.string().optional(),
        numFmt: z.string().optional(),
        listStyle: z.string().optional(),
        start: z.number().int().optional(),
      })
      .optional(),
  })
  const paragraphs = body.children
    .filter((child) => child.type === "paragraph")
    .map((child) => Paragraph.parse(child))
    .map((paragraph) => ({
      path: paragraph.path,
      text: documentText(paragraph.text ?? ""),
      pageBreakBefore: paragraph.format?.pageBreakBefore ?? false,
      ...(paragraph.format?.numId === undefined
        ? {}
        : {
            numbering: {
              numId: paragraph.format.numId,
              level: paragraph.format.numLevel,
              format: paragraph.format.numFmt,
              style: paragraph.format.listStyle,
              start: paragraph.format.start,
            },
          }),
    }))
  return { paragraphs, tables }
}

function parseOfficeDocumentTable(node: unknown) {
  const table = z
    .object({
      path: z.string(),
      type: z.literal("table"),
      format: z.object({ rows: z.string(), cols: z.string(), colWidths: z.string() }),
      children: z.array(
        z.object({
          type: z.literal("row"),
          format: z.object({ header: z.boolean().optional(), cantSplit: z.boolean().optional() }).optional(),
          children: z.array(
            z.object({
              type: z.literal("cell"),
              format: z.object({ colspan: z.number().int().min(1).optional() }).optional(),
              children: z.array(z.object({ type: z.literal("paragraph"), text: z.string() })),
            }),
          ),
        }),
      ),
    })
    .parse(node)
  const tablePath = table.path
  const rows = table.children.map((row) => ({
    header: row.format?.header ?? false,
    keepTogether: row.format?.cantSplit ?? false,
    cells: row.children.map((cell) => cell.children.map((paragraph) => documentText(paragraph.text)).join("\n")),
  }))
  const rowLogicalCols = table.children.map((row) =>
    row.children.reduce((sum, cell) => sum + (cell.format?.colspan ?? 1), 0),
  )
  if (String(rows.length) !== table.format.rows || rowLogicalCols.some((cols) => String(cols) !== table.format.cols))
    throw new WorkArtifactRuntimeError(
      `Office document table readback has inconsistent native dimensions at ${tablePath}`,
      { table },
    )
  const columnWidthsTwips = table.format.colWidths.split(",").map((width) => {
    const match = /^(\d+)dxa$/.exec(width)
    return match ? Number(match[1]) : NaN
  })
  if (
    columnWidthsTwips.length !== Number(table.format.cols) ||
    columnWidthsTwips.some((width) => !Number.isSafeInteger(width) || width < 0)
  )
    throw new WorkArtifactRuntimeError(
      `Office document table readback has an invalid native column grid at ${tablePath}`,
      { table },
    )
  return { path: tablePath, columns: Number(table.format.cols), columnWidthsTwips, rows }
}

export async function authorOfficeArtifact(input: Operation) {
  const plan = AuthorOfficeInput.parse(input.raw),
    profile = WorkArtifactProfileRegistry.require(plan.profile)
  const deadline = performance.now() + profile.limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = runner(input, directory, deadline, profile.limits.outputBytes, profile.limits.wallClockMs)
      const output = path.join(directory, `candidate.${format(plan.profile)}`)
      await native.json(["create", output, "--type", format(plan.profile), "--locale", plan.locale, "--json"])
      const commands: Array<Record<string, unknown>> = []
      if (plan.profile === "office.document@1") {
        const theme = DOCUMENT_THEME_PALETTES[plan.theme ?? "executive"]
        const cjkLocale = isCjkLocale(plan.locale)
        const blocks = documentNativeBlocks(plan)
        const neededStyles = new Set<string>(["BodyModern"])
        for (const block of blocks) {
          if (block.kind === "picture" || block.kind === "chart") {
            neededStyles.add("Figure")
            continue
          }
          if (block.kind !== "paragraph") continue
          if (block.semantic === "title") neededStyles.add("Title")
          else if (block.semantic === "subtitle") neededStyles.add("Subtitle")
          else if (block.semantic === "heading1") neededStyles.add("Heading1")
          else if (block.semantic === "heading2") neededStyles.add("Heading2")
          else if (block.semantic === "heading3") neededStyles.add("Heading3")
          else if (block.semantic === "callout") neededStyles.add("Callout")
          else if (block.semantic === "quote") neededStyles.add("Quote")
          else if (block.semantic === "caption") neededStyles.add("Caption")
          else if (block.semantic === "divider") neededStyles.add("Divider")
        }
        const rootSectionProps: Record<string, string> = {
          marginLeft: `${sideMarginCm}cm`,
          marginRight: `${sideMarginCm}cm`,
          ...(plan.first_page_different ? { titlePage: "true" } : {}),
          ...(plan.orientation === "landscape" ? { orientation: "landscape" } : {}),
        }
        commands.push({ command: "set", path: "/", props: rootSectionProps })
        for (const style of neededStyles) {
          commands.push({
            command: "add",
            parent: "/styles",
            type: "style",
            props: { id: style, type: "paragraph", basedOn: "Normal" },
          })
        }
        if (plan.header) {
          commands.push({
            command: "add",
            parent: "/",
            type: "header",
            props: {
              text: documentText(plan.header.text).replaceAll("\n", " "),
              align: plan.header.align ?? "right",
              size: "9pt",
              color: theme.mutedColor,
            },
          })
        }
        if (plan.footer) {
          const rawFooterText = plan.footer.text ? documentText(plan.footer.text).replaceAll("\n", " ").trimEnd() : undefined
          const footerText =
            rawFooterText && plan.footer.page_numbers
              ? `${rawFooterText} · `
              : rawFooterText
          commands.push({
            command: "add",
            parent: "/",
            type: "footer",
            props: {
              ...(footerText ? { text: footerText } : {}),
              align: plan.footer.align ?? "center",
              size: "9pt",
              color: theme.mutedColor,
              ...(plan.footer.page_numbers ? { field: "page" } : {}),
            },
          })
        }
        let tableIndex = 0
        let bodyParagraphIndex = 0
        let pictureIndex = 0
        let pictureInputBytes = 0
        for (const block of blocks) {
          if (block.kind === "table") {
            const tablePath = `/body/tbl[${++tableIndex}]`
            const rows = [block.columns, ...block.rows]
            if (block.variant === "kpi") {
              commands.push({
                command: "add",
                parent: "/body",
                type: "table",
                props: {
                  rows: String(rows.length),
                  cols: String(block.columns.length),
                  width: "100%",
                  layout: "fixed",
                  padding: "110",
                  "border.top": `single;12;${theme.accentRuleColor}`,
                  "border.bottom": `single;6;${theme.tableBorderColor}`,
                  "border.horizontal": "none",
                  "border.vertical": `single;12;FFFFFF`,
                  "border.left": "none",
                  "border.right": "none",
                },
              })
              rows.forEach((row, rowIndex) => {
                const rowPath = `${tablePath}/tr[${rowIndex + 1}]`
                commands.push({ command: "set", path: rowPath, props: { cantSplit: "true" } })
                const isLabelRow = rowIndex === 0
                const isValueRow = rowIndex === 1
                row.forEach((text, columnIndex) => {
                  const cellPath = `${rowPath}/tc[${columnIndex + 1}]`
                  const tone = block.kpi_tones?.[columnIndex]
                  const noteColor =
                    tone === "positive"
                      ? theme.positiveColor
                      : tone === "negative"
                        ? theme.negativeColor
                        : tone === "accent"
                          ? theme.accentRuleColor
                          : theme.mutedColor
                  const noteBold = !isLabelRow && !isValueRow && (tone === "positive" || tone === "negative" || tone === "accent")
                  commands.push({ command: "set", path: cellPath, props: { shd: theme.kpiCardBg } })
                  commands.push({
                    command: "set",
                    path: `${cellPath}/p[1]`,
                    props: {
                      text: documentText(text).replaceAll("\n", "\v"),
                      size: isValueRow ? "17pt" : isLabelRow ? "9pt" : "9.5pt",
                      bold: String(isValueRow || noteBold),
                      color: isLabelRow ? theme.kpiLabelColor : isValueRow ? theme.kpiValueColor : noteColor,
                      align: "center",
                      firstLineIndent: "0pt",
                      spaceBefore: isLabelRow ? "6pt" : isValueRow ? "2pt" : "1pt",
                      spaceAfter: isLabelRow ? "2pt" : isValueRow ? "2pt" : "6pt",
                    },
                  })
                })
              })
              continue
            }
            const useZebra = block.zebra ?? true
            commands.push({
              command: "add",
              parent: "/body",
              type: "table",
              props: {
                rows: String(rows.length),
                cols: String(block.columns.length),
                width: "100%",
                layout: "fixed",
                padding: "100",
                "border.top": `single;8;${theme.tableHeaderBorderColor}`,
                "border.bottom": `single;8;${theme.tableHeaderBorderColor}`,
                "border.horizontal": `single;4;${theme.tableBorderColor}`,
                "border.left": "none",
                "border.right": "none",
                "border.vertical": "none",
                ...(block.column_widths_twips ? { colWidths: block.column_widths_twips.join(",") } : {}),
              },
            })
            const cellStyleMap = new Map(
              (block.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]),
            )
            rows.forEach((row, rowIndex) => {
              const rowPath = `${tablePath}/tr[${rowIndex + 1}]`
              const isHeader = rowIndex === 0
              const isSummary = block.summary_row === true && rowIndex === rows.length - 1
              const isZebra = !isHeader && !isSummary && useZebra && rowIndex % 2 === 0
              commands.push({
                command: "set",
                path: rowPath,
                props: { cantSplit: "true", ...(isHeader ? { header: "true" } : {}) },
              })
              row.forEach((text, columnIndex) => {
                const cellPath = `${rowPath}/tc[${columnIndex + 1}]`
                const align = block.column_alignments?.[columnIndex]
                const customStyle = !isHeader ? cellStyleMap.get(`${rowIndex}:${columnIndex + 1}`) : undefined
                commands.push({
                  command: "set",
                  path: `${cellPath}/p[1]`,
                  props: {
                    text: documentText(text).replaceAll("\n", "\v"),
                    size: "10.5pt",
                    bold: String(customStyle?.bold ?? (isHeader || isSummary)),
                    color: customStyle?.color ? stripHex(customStyle.color) : isHeader ? theme.tableHeaderColor : theme.bodyColor,
                    ...(align ? { align } : {}),
                    firstLineIndent: "0pt",
                    spaceAfter: "0pt",
                  },
                })
                const cellProps: Record<string, string> = { valign: "center" }
                if (isHeader) {
                  cellProps.shd = theme.tableHeaderBg
                } else if (isSummary) {
                  cellProps.shd = customStyle?.fill ? stripHex(customStyle.fill) : theme.tableSummaryBg
                  cellProps["border.top"] = `single;6;${theme.tableHeaderBorderColor}`
                } else if (customStyle?.fill) {
                  cellProps.shd = stripHex(customStyle.fill)
                } else if (isZebra) {
                  cellProps.shd = theme.tableZebraBg
                }
                commands.push({ command: "set", path: cellPath, props: cellProps })
              })
              const rowMerges = (block.merges ?? [])
                .filter((merge) => merge.row === rowIndex + 1)
                .toSorted((a, b) => b.col - a.col)
              for (const merge of rowMerges) {
                commands.push({
                  command: "set",
                  path: `${rowPath}/tc[${merge.col}]`,
                  props: { colspan: String(merge.col_span) },
                })
              }
            })
            continue
          }
          bodyParagraphIndex++
          if (block.kind === "page_break") {
            commands.push({
              command: "add",
              parent: "/body",
              type: "pagebreak",
              props: {},
            })
            continue
          }
          if (block.kind === "toc") {
            bodyParagraphIndex++
            commands.push({
              command: "add",
              parent: "/body",
              type: "toc",
              props: {
                title: block.title,
                levels: block.levels,
                hyperlinks: String(block.hyperlinks),
                pageNumbers: String(block.page_numbers),
              },
            })
            continue
          }
          if (block.kind === "chart") {
            const chartColors = (block.colors ? block.colors.map(stripHex) : theme.chartColors.slice(0, Math.max(1, block.series.length))).join(",")
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: "",
                style: "Figure",
                align: "center",
                firstLineIndent: "0pt",
                spaceBefore: "8pt",
                spaceAfter: "4pt",
                ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
              },
            })
            commands.push({
              command: "add",
              parent: `/body/p[${bodyParagraphIndex}]`,
              type: "chart",
              props: {
                chartType: block.chart_type,
                title: block.title,
                categories: block.categories.join(","),
                data: block.series.map((series) => `${series.name}:${series.values.join(",")}`).join(";"),
                colors: chartColors,
                width: `${block.width_cm ?? (plan.orientation === "landscape" ? 21 : 14.5)}cm`,
                height: `${block.height_cm ?? 7.8}cm`,
                legend: block.legend ?? (block.series.length > 1 ? "bottom" : "none"),
                ...officeChartLabelProps(block),
                ...(block.axis_title ? { axistitle: block.axis_title } : {}),
                ...(block.category_title ? { catTitle: block.category_title } : {}),
                ...(block.axis_min !== undefined ? { axismin: String(block.axis_min) } : {}),
                ...(block.axis_max !== undefined ? { axismax: String(block.axis_max) } : {}),
                ...(() => {
                  const unit = niceMajorUnit(block.axis_min, block.axis_max, block.major_unit)
                  return unit ? { majorunit: unit } : {}
                })(),
                ...(block.disp_units ? { dispunits: block.disp_units } : {}),
                ...(block.axis_num_fmt ? { axisnumfmt: block.axis_num_fmt } : {}),
                ...(block.reference_line ? { referenceline: formatChartReferenceLine(block.reference_line) } : {}),
                ...(block.trendline ? { trendline: block.trendline } : {}),
                ...(block.smooth ? { smooth: "true" } : {}),
                ...(block.markers ? { marker: "circle:5" } : {}),
                gridlines: "E2E8F0:0.5",
                roundedcorners: "true",
              },
            })
            continue
          }
          if (block.kind === "picture") {
            const staged = await stagePicture({
              projectID: currentProjectID,
              sourceUrl: block.source_url,
              directory,
              index: ++pictureIndex,
              maxBytes: profile.limits.inputBytes - pictureInputBytes,
            })
            pictureInputBytes += staged.bytes
            if (pictureInputBytes > profile.limits.inputBytes) {
              throw new Error(`document picture inputs exceed ${profile.limits.inputBytes} bytes`)
            }
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: "",
                style: "Figure",
                align: "center",
                firstLineIndent: "0pt",
                spaceBefore: "8pt",
                spaceAfter: "4pt",
                ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
              },
            })
            commands.push({
              command: "add",
              parent: `/body/p[${bodyParagraphIndex}]`,
              type: "picture",
              props: {
                src: staged.destination,
                alt: block.alt,
                width: `${block.width_cm ?? 14}cm`,
                ...(block.height_cm !== undefined ? { height: `${block.height_cm}cm` } : {}),
              },
            })
            continue
          }
          if (block.semantic === "divider") {
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: "",
                style: "Divider",
                firstLineIndent: "0pt",
                spaceBefore: "6pt",
                spaceAfter: "10pt",
                "pbdr.bottom": `single;6;${theme.dividerColor}`,
              },
            })
            continue
          }
          if (block.semantic === "callout") {
            const tone = block.callout_tone ?? "accent"
            const bg =
              tone === "info"
                ? theme.calloutInfoBg
                : tone === "warn"
                  ? theme.calloutWarnBg
                  : tone === "success"
                    ? theme.calloutSuccessBg
                    : theme.calloutBg
            const borderColor =
              tone === "info"
                ? theme.calloutInfoBorder
                : tone === "warn"
                  ? theme.calloutWarnBorder
                  : tone === "success"
                    ? theme.calloutSuccessBorder
                    : theme.calloutBorder
            if (block.callout_title && block.callout_body !== undefined) {
              commands.push({
                command: "add",
                parent: "/body",
                type: "p",
                props: {
                  text: documentText(block.callout_title).replaceAll("\n", "\v"),
                  style: "Callout",
                  size: "10.5pt",
                  bold: "true",
                  color: borderColor,
                  fill: bg,
                  "pbdr.left": `single;24;${borderColor};12`,
                  "pbdr.top": `single;6;${bg};8`,
                  "pbdr.bottom": `single;6;${bg};8`,
                  "pbdr.right": `single;6;${bg};12`,
                  indent: "8pt",
                  rightIndent: "8pt",
                  firstLineIndent: "0pt",
                  spaceBefore: "10pt",
                  spaceAfter: "14pt",
                  lineSpacing: "1.42",
                  ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
                },
              })
              commands.push({
                command: "add",
                parent: `/body/p[${bodyParagraphIndex}]`,
                type: "run",
                props: {
                  text: `\v${documentText(block.callout_body).replaceAll("\n", "\v")}`,
                  size: "10.5pt",
                  bold: "false",
                  color: theme.bodyColor,
                },
              })
            } else {
              commands.push({
                command: "add",
                parent: "/body",
                type: "p",
                props: {
                  text: documentText(block.text).replaceAll("\n", "\v"),
                  style: "Callout",
                  size: "10.5pt",
                  color: theme.bodyColor,
                  fill: bg,
                  "pbdr.left": `single;24;${borderColor};12`,
                  "pbdr.top": `single;6;${bg};8`,
                  "pbdr.bottom": `single;6;${bg};8`,
                  "pbdr.right": `single;6;${bg};12`,
                  indent: "8pt",
                  rightIndent: "8pt",
                  firstLineIndent: "0pt",
                  spaceBefore: "10pt",
                  spaceAfter: "14pt",
                  lineSpacing: "1.42",
                  ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
                },
              })
            }
            if (block.footnote) {
              commands.push({
                command: "add",
                parent: `/body/p[${bodyParagraphIndex}]`,
                type: "footnote",
                props: { text: documentText(block.footnote) },
              })
            }
            continue
          }
          if (block.semantic === "quote") {
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: documentText(block.text).replaceAll("\n", "\v"),
                style: "Quote",
                size: "10.5pt",
                italic: String(!cjkLocale),
                color: theme.mutedColor,
                fill: theme.quoteBg,
                "pbdr.left": `single;18;${theme.quoteBorder};10`,
                "pbdr.top": `single;6;${theme.quoteBg};6`,
                "pbdr.bottom": `single;6;${theme.quoteBg};6`,
                "pbdr.right": `single;6;${theme.quoteBg};10`,
                indent: "10pt",
                rightIndent: "10pt",
                firstLineIndent: "0pt",
                spaceBefore: "8pt",
                spaceAfter: "12pt",
                lineSpacing: "1.38",
                ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
              },
            })
            continue
          }
          if (block.semantic === "subtitle") {
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: documentText(block.text).replaceAll("\n", "\v"),
                style: "Subtitle",
                size: "11.5pt",
                color: theme.mutedColor,
                firstLineIndent: "0pt",
                spaceBefore: "0pt",
                spaceAfter: "14pt",
                "pbdr.bottom": `single;6;${theme.dividerColor}`,
                keepNext: "true",
                keepLines: "true",
                ...(block.align ? { align: block.align } : {}),
                ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
              },
            })
            continue
          }
          if (block.semantic === "caption") {
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: documentText(block.text).replaceAll("\n", "\v"),
                style: "Caption",
                size: "9.5pt",
                italic: String(!cjkLocale),
                color: theme.mutedColor,
                firstLineIndent: "0pt",
                spaceBefore: "2pt",
                spaceAfter: "10pt",
                ...(block.align ? { align: block.align } : {}),
              },
            })
            continue
          }
          if (block.runs && block.runs.length > 0) {
            const [firstRun, ...restRuns] = block.runs
            commands.push({
              command: "add",
              parent: "/body",
              type: "p",
              props: {
                text: documentText(firstRun!.text).replaceAll("\n", "\v"),
                style: "BodyModern",
                size: firstRun!.code ? "10pt" : "11pt",
                bold: String(firstRun!.bold ?? false),
                italic: String(firstRun!.italic ?? false),
                color: firstRun!.color ? stripHex(firstRun!.color) : theme.bodyColor,
                ...(firstRun!.code ? { font: "Consolas", shd: "F1F5F9" } : {}),
                spaceAfter: "8pt",
                lineSpacing: "1.32",
                firstLineIndent: `${block.first_line_indent_pt ?? 0}pt`,
                ...(block.align ? { align: block.align } : {}),
                ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
              },
            })
            for (const run of restRuns) {
              commands.push({
                command: "add",
                parent: `/body/p[${bodyParagraphIndex}]`,
                type: "run",
                props: {
                  text: documentText(run.text).replaceAll("\n", "\v"),
                  size: run.code ? "10pt" : "11pt",
                  bold: String(run.bold ?? false),
                  italic: String(run.italic ?? false),
                  color: run.color ? stripHex(run.color) : theme.bodyColor,
                  ...(run.code ? { font: "Consolas", shading: "F1F5F9" } : {}),
                },
              })
            }
            if (block.footnote) {
              commands.push({
                command: "add",
                parent: `/body/p[${bodyParagraphIndex}]`,
                type: "footnote",
                props: { text: documentText(block.footnote) },
              })
            }
            continue
          }
          const isHeadingLike =
            block.semantic === "title" ||
            block.semantic === "heading1" ||
            block.semantic === "heading2" ||
            block.semantic === "heading3"
          const style =
            block.semantic === "title"
              ? "Title"
              : block.semantic === "heading1"
                ? "Heading1"
                : block.semantic === "heading2"
                  ? "Heading2"
                  : block.semantic === "heading3"
                    ? "Heading3"
                    : block.list
                      ? "Normal"
                      : "BodyModern"
          const size =
            block.semantic === "title"
              ? "22pt"
              : block.semantic === "heading1"
                ? "15.5pt"
                : block.semantic === "heading2"
                  ? "13pt"
                  : block.semantic === "heading3"
                    ? "11.5pt"
                    : "11pt"
          const color =
            block.semantic === "title"
              ? theme.titleColor
              : block.semantic === "heading1"
                ? theme.heading1Color
                : block.semantic === "heading2"
                  ? theme.heading2Color
                  : block.semantic === "heading3"
                    ? theme.heading3Color
                    : theme.bodyColor
          const props: Record<string, string> = {
            text: documentText(block.text).replaceAll("\n", "\v"),
            style,
            size,
            color,
            spaceBefore:
              block.semantic === "heading1"
                ? "14pt"
                : block.semantic === "heading2"
                  ? "10pt"
                  : block.semantic === "heading3"
                    ? "8pt"
                    : "0pt",
            spaceAfter:
              block.semantic === "title"
                ? "8pt"
                : block.semantic === "heading1"
                  ? "8pt"
                  : block.semantic === "heading2" || block.semantic === "heading3"
                    ? "6pt"
                    : block.list
                      ? "4pt"
                      : "8pt",
            lineSpacing: isHeadingLike ? "1.2" : "1.32",
            ...(block.semantic === "heading1" && theme.id !== "minimal"
              ? { "pbdr.bottom": `single;6;${theme.accentRuleColor}` }
              : {}),
            ...(block.list
              ? {
                  listStyle: block.list.type,
                  ...(block.list.first ? { start: "1" } : {}),
                }
              : { firstLineIndent: `${block.first_line_indent_pt ?? 0}pt` }),
            bold: String(isHeadingLike),
            ...(block.align ? { align: block.align } : {}),
            ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
            ...(isHeadingLike ? { keepNext: "true", keepLines: "true" } : {}),
          }
          commands.push({ command: "add", parent: "/body", type: "p", props })
          if (block.footnote) {
            commands.push({
              command: "add",
              parent: `/body/p[${bodyParagraphIndex}]`,
              type: "footnote",
              props: { text: documentText(block.footnote) },
            })
          }
        }
      } else {
        const theme = SPREADSHEET_THEME_PALETTES[plan.theme ?? "executive"]
        // Declare every worksheet before writing formulas, including references
        // to sheets later in the plan. Only native evaluation calculates values.
        plan.sheets.forEach((sheet, index) => {
          const headerRow = sheetHeaderRow(sheet)
          const lastColLetter = String.fromCharCode(64 + sheet.columns.length)
          const lastRowNumber = sheet.rows.length + headerRow
          const freezeColLetter = sheet.freeze_columns ? String.fromCharCode(65 + sheet.freeze_columns) : "A"
          const freezeCell =
            sheet.freeze_header || sheet.freeze_columns
              ? `${freezeColLetter}${sheet.freeze_header ? headerRow + 1 : 1}`
              : undefined
          const extraSheetProps: Record<string, string> = {
            ...(freezeCell ? { freeze: freezeCell } : {}),
            ...(sheet.auto_filter ? { autoFilter: `A${headerRow}:${lastColLetter}${lastRowNumber}` } : {}),
            ...(sheet.tab_color ? { tabColor: stripHex(sheet.tab_color) } : {}),
            ...(sheet.show_gridlines === false ? { gridlines: "false" } : {}),
            ...(sheet.print_landscape ? { orientation: "landscape" } : {}),
            ...(sheet.fit_to_page ? { fitToPage: "1x1" } : {}),
            ...(sheet.print_landscape || sheet.fit_to_page ? { printTitleRows: `${headerRow}:${headerRow}` } : {}),
          }
          commands.push(
            index === 0
              ? { command: "set", path: "/Sheet1", props: { name: sheet.name } }
              : { command: "add", parent: "/", type: "sheet", props: { name: sheet.name } },
          )
          if (Object.keys(extraSheetProps).length > 0) {
            commands.push({
              command: "set",
              path: `/${sheet.name}`,
              props: extraSheetProps,
            })
          }
          const approxBannerWidth = (sheet.column_widths ?? []).reduce<number>(
            (sum, w) => sum + (w ?? 14),
            sheet.column_widths ? 0 : sheet.columns.length * 14,
          )
          let bannerRow = 0
          if (sheet.title) {
            bannerRow++
            commands.push({
              command: "set",
              path: `/${sheet.name}/A${bannerRow}`,
              props: {
                value: sheet.title,
                type: "string",
                "font.size": "14pt",
                bold: "true",
                "font.color": theme.summaryColor,
                "alignment.horizontal": "left",
                "alignment.vertical": "center",
                "alignment.wrapText": "true",
                ...(sheet.columns.length > 1 ? { merge: `A${bannerRow}:${lastColLetter}${bannerRow}` } : {}),
                ...(!sheet.subtitle ? { "border.bottom": "thin" } : {}),
              },
            })
            commands.push({
              command: "set",
              path: `/${sheet.name}/row[${bannerRow}]`,
              props: { height: String(spreadsheetBannerHeight("title", sheet.title, approxBannerWidth)) },
            })
          }
          if (sheet.subtitle) {
            bannerRow++
            commands.push({
              command: "set",
              path: `/${sheet.name}/A${bannerRow}`,
              props: {
                value: sheet.subtitle,
                type: "string",
                "font.size": "9.5pt",
                "font.color": "64748B",
                "alignment.horizontal": "left",
                "alignment.vertical": "center",
                "alignment.wrapText": "true",
                ...(sheet.columns.length > 1 ? { merge: `A${bannerRow}:${lastColLetter}${bannerRow}` } : {}),
                "border.bottom": "thin",
              },
            })
            commands.push({
              command: "set",
              path: `/${sheet.name}/row[${bannerRow}]`,
              props: { height: String(spreadsheetBannerHeight("subtitle", sheet.subtitle, approxBannerWidth)) },
            })
          }
        })
        // Populate all literal sources before evaluating any formula, so native
        // persisted caches and text readback agree for forward sheet references.
        for (const formulas of [false, true]) {
          plan.sheets.forEach((sheet) => {
            const headerRow = sheetHeaderRow(sheet)
            const summaryRowSet = new Set(sheet.summary_rows ?? [])
            const sectionRowSet = new Set(sheet.section_rows ?? [])
            const cellStyleMap = new Map(
              (sheet.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]),
            )
            const useZebra = sheet.zebra ?? true
            const useFinColor = sheet.financial_color_coding === true
            const rows: Array<Array<z.output<typeof Cell>>> = [sheet.columns, ...sheet.rows]
            rows.forEach((row, rowIndex) =>
              row.forEach((value, columnIndex) => {
                if (isFormulaCell(value) !== formulas) return
                const isHeader = rowIndex === 0
                const isSummary = !isHeader && summaryRowSet.has(rowIndex)
                const isSection = !isHeader && !isSummary && sectionRowSet.has(rowIndex)
                const customStyle = !isHeader ? cellStyleMap.get(`${rowIndex}:${columnIndex + 1}`) : undefined
                // Row heights alone don't extend the rendered sheet. Materialize
                // its far corner and decorated blanks without storing values.
                const lastCell = rowIndex === sheet.rows.length && columnIndex === sheet.columns.length - 1
                if (value === null && !customStyle && !isSummary && !isSection && !lastCell) return
                const isZebra = value !== null && !isHeader && !isSummary && !isSection && useZebra && rowIndex % 2 === 0
                const numberFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
                const isNumericOrFormula = typeof value === "number" || isFormulaCell(value)
                const baseAlign =
                  sheet.column_alignments?.[columnIndex] ?? (isHeader ? undefined : isNumericOrFormula ? "right" : "left")
                // Keep header text left of Excel's right-edge AutoFilter dropdown button.
                const hAlign = isHeader && sheet.auto_filter && baseAlign === "right" ? "left" : baseAlign
                let fontColor: string | undefined
                if (customStyle?.color) {
                  fontColor = stripHex(customStyle.color)
                } else if (isHeader) {
                  fontColor = theme.headerColor
                } else if (isSummary || isSection) {
                  fontColor = theme.summaryColor
                } else if (useFinColor) {
                  if (isFormulaCell(value)) {
                    fontColor = cellFormulaIsCrossSheet(value) ? theme.crossSheetColor : theme.formulaColor
                  } else if (typeof value === "number") {
                    fontColor = theme.inputColor
                  }
                }
                commands.push({
                  command: "set",
                  path: `/${sheet.name}/${String.fromCharCode(65 + columnIndex)}${rowIndex + headerRow}`,
                  props: {
                    ...spreadsheetCellContent(value),
                    "font.size": "11pt",
                    "alignment.vertical": "center",
                    ...(fontColor ? { "font.color": fontColor } : {}),
                    ...(isHeader
                      ? { bold: "true", fill: theme.headerBg, "border.bottom": "thin" }
                      : isSummary
                        ? {
                            bold: String(customStyle?.bold ?? true),
                            fill: customStyle?.fill ? stripHex(customStyle.fill) : theme.summaryBg,
                            "border.top": "thin",
                            "border.bottom": "double",
                          }
                        : isSection
                          ? {
                              bold: String(customStyle?.bold ?? true),
                              fill: customStyle?.fill ? stripHex(customStyle.fill) : theme.zebraBg,
                              "border.top": "thin",
                              "border.bottom": "thin",
                            }
                          : {
                              ...(customStyle?.bold !== undefined ? { bold: String(customStyle.bold) } : {}),
                              ...(customStyle?.fill
                                ? { fill: stripHex(customStyle.fill) }
                                : isZebra
                                  ? { fill: theme.zebraBg }
                                  : {}),
                            }),
                    ...(hAlign ? { "alignment.horizontal": hAlign } : {}),
                    ...(sheet.wrap_text ? { "alignment.wrapText": "true" } : {}),
                    ...(numberFormat === "General" ? {} : { numberFormat }),
                  },
                })
              }),
            )
          })
        }
        plan.sheets.forEach((sheet) => {
          const headerRow = sheetHeaderRow(sheet)
          const summaryRowSet = new Set(sheet.summary_rows ?? [])
          const sectionRowSet = new Set(sheet.section_rows ?? [])
          commands.push({ command: "set", path: `/${sheet.name}/row[${headerRow}]`, props: { height: "26" } })
          for (let dataIdx = 1; dataIdx <= sheet.rows.length; dataIdx++) {
            const isSection = sectionRowSet.has(dataIdx)
            const isSummary = summaryRowSet.has(dataIdx)
            commands.push({
              command: "set",
              path: `/${sheet.name}/row[${headerRow + dataIdx}]`,
              props: { height: isSummary || isSection ? "24" : "22" },
            })
          }
          commands.push({ command: "set", path: `/${sheet.name}`, props: { autofit: "true" } })
          if (!sheet.column_widths) {
            const cjkPattern = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
            sheet.columns.forEach((header, colIdx) => {
              const colFmt = sheet.column_number_formats?.[colIdx] ?? undefined
              let hasCjk = cjkPattern.test(header)
              let hasFormula = false
              let hasNumeric = false
              let maxWeight = [...header].reduce((sum, ch) => sum + (cjkPattern.test(ch) ? 2.15 : 1.1), 0)
              for (const row of sheet.rows) {
                const val = row[colIdx]
                if (typeof val === "string") {
                  if (cjkPattern.test(val)) hasCjk = true
                  const w = [...val].reduce((sum, ch) => sum + (cjkPattern.test(ch) ? 2.1 : 1.05), 0)
                  if (w > maxWeight) maxWeight = w
                } else if (typeof val === "number") {
                  hasNumeric = true
                  const formattedLen = val.toLocaleString("en-US", { maximumFractionDigits: 2 }).length + (colFmt?.includes("$") || colFmt?.includes("¥") ? 2 : colFmt?.includes("%") ? 2 : 0)
                  if (formattedLen > maxWeight) maxWeight = formattedLen
                } else if (isFormulaCell(val)) {
                  hasFormula = true
                }
              }
              const isCurrency = Boolean(colFmt && (colFmt.includes("$") || colFmt.includes("¥")))
              const needsGuard = hasCjk || hasFormula || Boolean(colFmt) || hasNumeric
              if (needsGuard) {
                const filterExtra = sheet.auto_filter ? 3 : 0
                const minFloor = (isCurrency ? 15 : hasFormula || colFmt ? 12 : hasCjk ? 14 : 10) + filterExtra
                const width = Math.min(46, Math.max(minFloor, Math.ceil(maxWeight + 4 + filterExtra)))
                commands.push({
                  command: "set",
                  path: `/${sheet.name}/col[${String.fromCharCode(65 + colIdx)}]`,
                  props: { width: String(width) },
                })
              }
            })
          }
          sheet.column_widths?.forEach((width, column) => {
            if (width === null) return
            commands.push({
              command: "set",
              path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
              props: { width: String(width) },
            })
          })
          for (const rule of sheet.conditional_formats ?? []) {
            if (rule.kind === "databar") {
              commands.push({
                command: "add",
                parent: `/${sheet.name}`,
                type: "conditionalformatting",
                props: {
                  type: "databar",
                  ref: rule.range,
                  color: safeDataBarColor(rule.color ?? theme.databarColor),
                },
              })
            } else if (rule.kind === "colorscale") {
              commands.push({
                command: "add",
                parent: `/${sheet.name}`,
                type: "conditionalformatting",
                props: {
                  type: "colorscale",
                  ref: rule.range,
                  minColor: stripHex(rule.min_color ?? "#FEE2E2"),
                  ...(rule.mid_color ? { midColor: stripHex(rule.mid_color) } : {}),
                  maxColor: stripHex(rule.max_color ?? "#DCFCE7"),
                },
              })
            } else if (rule.kind === "iconset") {
              commands.push({
                command: "add",
                parent: `/${sheet.name}`,
                type: "iconset",
                props: {
                  ref: rule.range,
                  iconset: rule.iconset,
                  ...(rule.reverse ? { reverse: "true" } : {}),
                  ...(rule.show_value === false ? { showValue: "false" } : {}),
                },
              })
            } else {
              commands.push({
                command: "add",
                parent: `/${sheet.name}`,
                type: "conditionalformatting",
                props: {
                  type: "cellis",
                  ref: rule.range,
                  operator: rule.operator,
                  value: rule.value,
                  ...(rule.value2 ? { value2: rule.value2 } : {}),
                  ...(rule.fill ? { fill: stripHex(rule.fill) } : {}),
                  ...(rule.color ? { color: stripHex(rule.color) } : {}),
                },
              })
            }
          }
          for (const sparkline of sheet.sparklines ?? []) {
            commands.push({
              command: "add",
              parent: `/${sheet.name}`,
              type: "sparkline",
              props: {
                type: sparkline.type,
                dataRange: sparkline.data_range,
                location: sparkline.location,
                color: `#${stripHex(sparkline.color ?? theme.chartColors[0]!)}`,
                ...(sparkline.negative_color ? { negativeColor: `#${stripHex(sparkline.negative_color)}` } : {}),
                ...(sparkline.markers ? { markers: "true" } : {}),
                ...(sparkline.high_point ? { highPoint: "true" } : {}),
                ...(sparkline.low_point ? { lowPoint: "true" } : {}),
              },
            })
          }
          for (const validation of sheet.validations ?? []) {
            commands.push({
              command: "add",
              parent: `/${sheet.name}`,
              type: "validation",
              props: {
                ref: validation.range,
                type: "list",
                formula1: `"${validation.options.join(",")}"`,
                ...(validation.allow_blank === false ? { allowBlank: "false" } : {}),
              },
            })
          }
          for (const chart of sheet.charts ?? []) {
            const category = String.fromCharCode(64 + chart.category_column)
            const seriesCols = chartSeriesColumns(chart)
            const firstValCol = String.fromCharCode(64 + seriesCols[0]!)
            const lastValCol = String.fromCharCode(64 + seriesCols[seriesCols.length - 1]!)
            const chartStartRow = chart.start_row ?? headerRow + 1
            const resolvedColors = (
              chart.colors ? chart.colors.map(stripHex) : theme.chartColors.slice(0, Math.max(1, seriesCols.length))
            ).join(",")
            const explicitSeriesProps =
              chartStartRow === headerRow + 1
                ? { dataRange: `${firstValCol}${headerRow}:${lastValCol}${chart.end_row}` }
                : Object.fromEntries(
                    seriesCols.flatMap((col, seriesIndex) => {
                      const colLetter = String.fromCharCode(64 + col)
                      return [
                        [`series${seriesIndex + 1}.name`, sheet.columns[col - 1]!],
                        [`series${seriesIndex + 1}.values`, `${colLetter}${chartStartRow}:${colLetter}${chart.end_row}`],
                      ]
                    }),
                  )
            commands.push({
              command: "add",
              parent: `/${sheet.name}`,
              type: "chart",
              props: {
                type: chart.chart_type,
                ...(chart.chart_type === "scatter" ? { scatterStyle: "marker" } : {}),
                title: chart.title,
                "title.lang": plan.locale,
                ...explicitSeriesProps,
                categories: `${category}${chartStartRow}:${category}${chart.end_row}`,
                anchor: chart.anchor,
                colors: resolvedColors,
                gridlines: "E2E8F0:0.5",
                roundedCorners: "true",
                ...(chart.legend ? { legend: chart.legend } : {}),
                ...officeChartLabelProps(chart),
                ...(chart.disp_units ? { dispunits: chart.disp_units } : {}),
                ...(chart.axis_num_fmt ? { axisnumfmt: chart.axis_num_fmt } : {}),
                ...(chart.axis_title ? { axistitle: chart.axis_title } : {}),
                ...(chart.category_title ? { catTitle: chart.category_title } : {}),
                ...(chart.axis_min !== undefined ? { axismin: String(chart.axis_min) } : {}),
                ...(chart.axis_max !== undefined ? { axismax: String(chart.axis_max) } : {}),
                ...(() => {
                  const unit = niceMajorUnit(chart.axis_min, chart.axis_max, chart.major_unit)
                  return unit ? { majorunit: unit } : {}
                })(),
                ...(chart.reference_line ? { referenceline: formatChartReferenceLine(chart.reference_line) } : {}),
                ...(chart.trendline ? { trendline: chart.trendline } : {}),
                ...(chart.smooth ? { smooth: "true" } : {}),
                ...(chart.markers ? { marker: "circle:5" } : {}),
              },
            })
          }
        })
      }
      const batch = path.join(directory, "authoring.json")
      await fs.writeFile(batch, JSON.stringify(commands), { flag: "wx", mode: 0o600 })
      // This new file is private to the operation. Publish the complete result
      // only after every command, package inspection and content readback pass.
      assertCompleteWorkArtifactBatch(
        await native.json(["batch", output, "--input", batch, "--stop-on-error", "--json"]),
        commands.length,
      )
      const bytes = await readBoundedFile(output, profile.limits.inputBytes, "authored Office file")
      await inspectOfficePackage(bytes, format(plan.profile), {
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort),
      })
      const readback = await native.json(["view", output, "text", "--json"])
      if (plan.profile === "office.document@1") {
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
          throw new WorkArtifactRuntimeError(
            "Office document readback does not match the complete ordered block plan",
            { plan: plan.paragraphs, actual: content },
          )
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
              .filter((_, colIdx) => !rowMerges.some((merge) => colIdx + 1 > merge.col && colIdx + 1 < merge.col + merge.col_span))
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
      } else {
        const content = z
          .object({
            sheets: z.array(
              z.object({
                name: z.string(),
                rows: z.array(z.object({ row: z.number().int(), cells: z.record(z.string(), z.string()) })),
              }),
            ),
          })
          .parse(readback.data)
        const workbook = await readOfficeWorkbook(native, output, "sheets")
        if (content.sheets.length !== plan.sheets.length || workbook.sheets.length !== plan.sheets.length)
          throw new Error("Office spreadsheet readback does not match the worksheet count")
        for (const [index, sheet] of plan.sheets.entries()) {
          const actual = content.sheets[index]!
          if (actual.name !== sheet.name)
            throw new Error("Office spreadsheet readback does not match the worksheet order and names")
          const headerRow = sheetHeaderRow(sheet)
          const nativeSheet = await readOfficeSpreadsheetSheet(native, output, sheet.name, workbook.sheets[index])
          const cells = new Map(nativeSheet.cells.map((cell) => [cell.address, cell]))
          if (nativeSheet.charts.length !== (sheet.charts?.length ?? 0))
            throw new Error("Office spreadsheet chart readback differs from the complete plan")
          for (const [chartIndex, planned] of (sheet.charts ?? []).entries()) {
            const chart = nativeSheet.charts[chartIndex]!
            const seriesCols = chartSeriesColumns(planned)
            const dataStartRow = planned.start_row ?? headerRow + 1
            const dataPointCount = planned.end_row - dataStartRow + 1
            const expectedX = Array.from({ length: dataPointCount }, (_, row) => {
              const cell = cells.get(`${String.fromCharCode(64 + planned.category_column)}${row + dataStartRow}`)
              return Number(cell?.computedValue ?? cell?.value)
            })
            const dataSeries = verifiedOfficeChartDataSeries(chart, planned.reference_line, dataPointCount)
            if (
              chart.format.chartType !== canonicalOfficeChartType(planned.chart_type) ||
              chart.format.title !== planned.title ||
              chart.format["title.lang"] !== plan.locale ||
              chart.format.anchor !== planned.anchor ||
              dataSeries.length !== seriesCols.length ||
              (planned.chart_type === "scatter"
                ? chart.format.scatterStyle !== "marker" ||
                  !officeChartNumericValuesMatch(chart.format.categories, expectedX)
                : chart.format.categories !==
                  sheet.rows
                    .slice(dataStartRow - headerRow - 1, dataStartRow - headerRow - 1 + dataPointCount)
                    .map((row) => row[planned.category_column - 1])
                    .join(","))
            )
              throw new Error(
                `Office spreadsheet chart readback differs from its source cells at sheet ${index + 1} chart ${chartIndex + 1}`,
              )
            for (const [seriesIndex, valueCol] of seriesCols.entries()) {
              const series = dataSeries[seriesIndex]?.format
              const expected = Array.from({ length: dataPointCount }, (_, row) => {
                const cell = cells.get(`${String.fromCharCode(64 + valueCol)}${row + dataStartRow}`)
                return Number(cell?.computedValue ?? cell?.value)
              })
              if (
                series?.name !== sheet.columns[valueCol - 1] ||
                (planned.chart_type === "scatter" && !officeChartNumericValuesMatch(series?.x, expectedX)) ||
                !spreadsheetChartReferenceMatches(
                  series?.categoriesRef,
                  sheet.name,
                  planned.category_column,
                  dataStartRow,
                  planned.end_row,
                ) ||
                !spreadsheetChartReferenceMatches(series?.valuesRef, sheet.name, valueCol, dataStartRow, planned.end_row) ||
                !officeChartNumericValuesMatch(series?.values, expected)
              )
                throw new Error(
                  `Office spreadsheet chart readback differs from its source cells at sheet ${index + 1} chart ${chartIndex + 1}`,
                )
            }
          }
          const columns = (sheet.column_widths ?? []).flatMap((width, column) => width === null ? [] : [{
            column, width, path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
          }])
          // Read the bounded column set from one opened workbook. Repeated
          // native cold starts otherwise consume the operation's total budget.
          const columnBatch = columns.length ? await native.json([
            "batch", output, "--commands", JSON.stringify(columns.map(column => ({
              command: "get", path: column.path, depth: 0,
            }))), "--stop-on-error", "--json",
          ]) : undefined
          if (columnBatch) assertCompleteWorkArtifactBatch(columnBatch, columns.length)
          const columnResults = columnBatch
            ? z.object({ results: z.array(z.object({ output: z.unknown() })) }).parse(columnBatch.data).results
            : []
          for (const [position, { column, width: expectedWidth, path: columnPath }] of columns.entries()) {
            const actualColumn = z
              .object({
                results: z
                  .array(
                    z.object({
                      path: z.string(),
                      type: z.literal("column"),
                      format: z.object({ width: z.number(), customWidth: z.boolean() }),
                    }),
                  )
                  .length(1),
              })
              .parse(columnResults[position]!.output).results[0]!
            if (
              actualColumn.path !== columnPath ||
              actualColumn.format.width !== expectedWidth ||
              actualColumn.format.customWidth !== true
            )
              throw new WorkArtifactRuntimeError(
                `Office spreadsheet column width readback differs from the plan at sheet ${index + 1} column ${column + 1}`,
                {
                  expected: { path: columnPath, width: expectedWidth, customWidth: true },
                  actual: actualColumn,
                },
              )
          }
          ;[sheet.columns, ...sheet.rows].forEach((row, rowIndex) =>
            row.forEach((value, columnIndex) => {
              const excelRow = rowIndex + headerRow
              const address = `${String.fromCharCode(65 + columnIndex)}${excelRow}`
              const cell = cells.get(address)
              const aggregate = isAggregateCell(value) ? aggregateFormula(value) : undefined
              const expression = isExpressionCell(value) ? normalizedExpressionFormula(value) : undefined
              const formula = aggregate ?? expression
              const expectedFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
              if (aggregate !== undefined) {
                if (
                  cell?.formula !== aggregate ||
                  cell.evaluated !== true ||
                  cell.type !== "Number" ||
                  !cell.computedValue?.trim() ||
                  !Number.isFinite(Number(cell.computedValue)) ||
                  cell.numberFormat !== expectedFormat ||
                  (cell.cachedValue !== undefined &&
                    (!cell.cachedValue.trim() || Number(cell.cachedValue) !== Number(cell.computedValue)))
                )
                  throw new WorkArtifactRuntimeError(
                    `Office spreadsheet formula readback differs from the native plan at sheet ${index + 1} cell ${address}`,
                    {
                      expected: { formula: aggregate, evaluated: true, type: "Number", numberFormat: expectedFormat },
                      actual: cell,
                    },
                  )
              } else if (expression !== undefined) {
                const invalidNumeric =
                  cell?.type === "Number" &&
                  (!cell.computedValue?.trim() ||
                    !Number.isFinite(Number(cell.computedValue)) ||
                    (cell.cachedValue !== undefined &&
                      (!cell.cachedValue.trim() || Number(cell.cachedValue) !== Number(cell.computedValue))))
                if (
                  cell?.formula !== expression ||
                  cell.evaluated !== true ||
                  cell.type === "Error" ||
                  invalidNumeric ||
                  (cell.type === "Number" && cell.numberFormat !== expectedFormat)
                )
                  throw new WorkArtifactRuntimeError(
                    `Office spreadsheet formula readback differs from the native plan at sheet ${index + 1} cell ${address}`,
                    {
                      expected: { formula: expression, evaluated: true, numberFormat: expectedFormat },
                      actual: cell,
                    },
                  )
              }
              const viewCellText = actual.rows.find((row) => row.row === excelRow)?.cells[address] ?? ""
              const expectedView =
                formula !== undefined
                  ? cell!.value
                  : value === null
                    ? ""
                    : typeof value === "boolean"
                      ? String(value).toUpperCase()
                      : typeof value === "number" && expectedFormat !== "General"
                        ? cell?.value ?? String(value)
                        : String(value)
              if (viewCellText !== expectedView)
                throw new Error(
                  `Office spreadsheet readback differs from the typed plan at sheet ${index + 1} cell ${address}`,
                )
              if (value === null || value === "" || formula !== undefined) return
              const expectedType =
                typeof value === "number"
                  ? "Number"
                  : typeof value === "boolean"
                    ? "Boolean"
                    : "String"
              const expectedRaw = typeof value === "boolean" ? String(value).toUpperCase() : String(value)
              const literalValueMatches =
                typeof value === "number" && expectedFormat !== "General"
                  ? cell?.type === "Number" && cell.numberFormat === expectedFormat
                  : cell?.value === expectedRaw && cell.type === expectedType && cell.numberFormat === expectedFormat
              if (!literalValueMatches)
                throw new WorkArtifactRuntimeError(
                  `Office spreadsheet cell readback differs from the typed and formatted plan at sheet ${index + 1} cell ${address}`,
                  { expected: { value: expectedRaw, type: expectedType, numberFormat: expectedFormat }, actual: cell },
                )
            }),
          )
        }
      }
      const reference = await AttachmentStore.write(currentProjectID, bytes, mime(plan.profile), plan.filename)
      requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort)
      return { reference }
    },
  )
}

export async function inspectOfficeArtifact(input: Operation) {
  const parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = performance.now() + limits.wallClockMs
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: projectID(input.extra),
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const inspected = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    abort: input.abort,
    timeoutMs: limits.parserWallClockMs,
  })
  const content = await withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: projectID(input.extra) },
    async (directory) => {
      const sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { flag: "wx", mode: 0o600 })
      const native = runner(input, directory, deadline, limits.outputBytes, limits.wallClockMs)
      const content = await native.json(["view", sourcePath, "text", "--json"])
      if (parsed.profile === "office.document@1") {
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        const body = await readOfficeDocumentBody(native, sourcePath, elements)
        const charts = await readOfficeDocumentCharts(native, sourcePath)
        return { ...content, data: { ...(content.data as Record<string, unknown>), ...body, charts } }
      }
      const { dateSystem, sheets: nodes } = await readOfficeWorkbook(native, sourcePath, "sheets")
      const data = z.object({ sheets: z.array(z.object({ name: z.string() }).passthrough()) }).parse(content.data)
      if (data.sheets.length !== nodes.length) throw new Error("Office workbook and text view differ in worksheet count")
      const sheets: Array<{
        name: string
      } & Awaited<ReturnType<typeof readOfficeSpreadsheetSheet>>> = []
      for (const [index, sheet] of data.sheets.entries())
        sheets.push({ ...sheet, ...await readOfficeSpreadsheetSheet(native, sourcePath, sheet.name, nodes[index]) })
      return { ...content, data: { ...(content.data as Record<string, unknown>), dateSystem, sheets } }
    },
  )
  return {
    source: officeDisplaySource(snapshot.reference, parsed.source_filename),
    content,
    inspection: {
      entryCount: inspected.entryCount,
      uncompressedBytes: inspected.uncompressedBytes,
      ...(parsed.profile === "office.spreadsheet@1"
        ? { sheetCount: inspected.unitCount, storedFunctionCounts: inspected.storedFunctionCounts }
        : {}),
    },
  }
}

export async function validateOfficeArtifact(input: Operation) {
  const started = performance.now(),
    parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? started + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const source = officeDisplaySource(snapshot.reference, parsed.source_filename)
  const inspection = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = runner(input, directory, deadline, limits.outputBytes, limits.wallClockMs),
        sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { flag: "wx", mode: 0o600 })
      if (parsed.profile === "office.spreadsheet@1") {
        const { dateSystem } = await readOfficeWorkbook(native, sourcePath, "dates")
        if (dateSystem === "1904") {
          throw new WorkArtifactRuntimeError(
            "Office XLSX previews require the 1900 date system; inspection preserves original cells and dateSystem",
            { code: "unsupported_preview_date_system", dateSystem, supportedDateSystem: "1900" },
          )
        }
      }
      const validation = await native.json(["validate", sourcePath, "--json"])
      assertZeroWorkArtifactRuntimeIssueCount(validation, "OfficeCLI validation")
      const issues = await native.json(["view", sourcePath, "issues", "--json"])
      assertWorkArtifactRuntimeIssues(issues, "OfficeCLI issue inspection")
      let documentTables: ReturnType<typeof parseOfficeDocumentTable>[] = []
      let firstPageDifferent = false
      if (parsed.profile === "office.document@1") {
        const rootInfo = await native.json(["get", sourcePath, "/", "--json"])
        const rootFormat = (rootInfo.data as { results?: Array<{ format?: { titlePage?: boolean } }> } | undefined)
          ?.results?.[0]?.format
        firstPageDifferent = rootFormat?.titlePage === true
        const content = await native.json(["view", sourcePath, "text", "--json"])
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        if (elements.some((element) => element.type === "table"))
          documentTables = (await readOfficeDocumentBody(native, sourcePath, elements)).tables
      }
      const html = (await native.run(["view", sourcePath, "html"])).stdout.toString("utf8")
      const chartLabels = await officePreviewCharts(html, () => native.json(["query", sourcePath, "chart", "--json"]))
      const rendered = await renderOfficeHtml({
        html, chartLabels,
        ...(parsed.profile === "office.document@1"
          ? { format: "docx" as const, documentTables, firstPageDifferent }
          : { format: "xlsx" as const }),
        directory,
        executionAuthority: input.executionAuthority,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxBytes: limits.outputBytes - native.bytes,
        maxUnits: limits.pagesOrFrames,
      })
      if (parsed.profile === "office.spreadsheet@1" && rendered.renders.length !== inspection.unitCount)
        throw new Error("Office render does not cover every worksheet")
      let renderBytes = 0
      const renders: Array<AttachmentStore.Reference & { page: number }> = []
      for (const [index, render] of rendered.renders.entries()) {
        const bytes = await readBoundedFile(
          path.join(directory, render.name),
          limits.outputBytes - native.bytes - renderBytes,
          "Office rendered page",
        )
        if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
          throw new Error("Office rendered page is not PNG")
        renderBytes += bytes.byteLength
        const reference = await AttachmentStore.write(
          currentProjectID,
          bytes,
          "image/png",
          `${format(parsed.profile)}-page-${index + 1}.png`,
        )
        renders.push({ page: index + 1, ...reference })
      }
      const pdf = await readBoundedFile(
        path.join(directory, "office-preview.pdf"),
        limits.outputBytes - native.bytes - renderBytes,
        "Office preview PDF",
      )
      if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Office derived preview is not PDF")
      renderBytes += pdf.byteLength
      const preview = await AttachmentStore.write(
        currentProjectID,
        pdf,
        "application/pdf",
        `${path.parse(source.filename ?? "office").name}-preview.pdf`,
      )
      const runtime = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runtimeIdentity()
      const resourceUsage = {
        input_bytes: snapshot.bytes.byteLength,
        runtime_output_bytes: native.bytes,
        render_bytes: renderBytes,
        wall_clock_ms: Math.max(1, Math.ceil(performance.now() - started)),
      }
      const payload = OfficeValidationReceiptPayload.parse({
        schema_version: 1,
        profile: parsed.profile,
        source_url: snapshot.reference.url,
        source_sha: snapshot.reference.sha,
        runtime: {
          id: runtime.id,
          version: runtime.version,
          lock_revision: runtime.lockRevision,
          package_sha: runtime.packageSha,
        },
        renderer: {
          id: "officecli-html-browser@1",
          version: rendered.version,
          playwright_version: rendered.playwright_version,
          node_version: rendered.node_version,
        },
        resource_usage: resourceUsage,
        renders: renders.map(({ page, sha, url }) => ({ page, sha, url })),
        preview: { url: preview.url, sha: preview.sha },
      })
      const reference = await AttachmentStore.write(
        currentProjectID,
        Buffer.from(JSON.stringify(payload)),
        WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
        "work-artifact-validation-receipt.json",
      )
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        source,
        inspection,
        validation,
        issues,
        renders,
        preview,
        resourceUsage,
        receipt: { reference, payload },
      }
    },
  )
}

export async function prepareOfficeDeliverable(input: Operation & { sourceFilename?: string }) {
  const parsed = DeliverOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? performance.now() + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  const receipt = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.validation_receipt_url,
    mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    maxBytes: 1024 * 1024,
  })
  if (receipt.reference.sha !== parsed.validation_receipt_sha)
    throw new Error("validation receipt attachment digest mismatch")
  const payload = OfficeValidationReceiptPayload.parse(JSON.parse(receipt.bytes.toString("utf8")))
  if (payload.profile !== parsed.profile || payload.source_url !== parsed.source_url)
    throw new Error("Office receipt does not bind the requested source and profile")
  const validated = await validateOfficeArtifact({
    ...input,
    raw: { profile: parsed.profile, source_url: parsed.source_url, source_filename: input.sourceFilename },
    deadline,
  })
  if (
    payload.source_sha !== validated.source.sha ||
    JSON.stringify(payload.runtime) !== JSON.stringify(validated.receipt.payload.runtime) ||
    JSON.stringify(payload.renderer) !== JSON.stringify(validated.receipt.payload.renderer) ||
    payload.renders.length !== validated.renders.length
  )
    throw new Error("Office receipt does not bind the final source, runtime and complete render")
  for (const [index, reference] of [...payload.renders, payload.preview].entries()) {
    const original = await AttachmentStore.readVerifiedReference({
      projectID: currentProjectID,
      url: reference.url,
      mime: index < payload.renders.length ? "image/png" : "application/pdf",
      maxBytes: limits.outputBytes,
    })
    if (original.reference.sha !== reference.sha) throw new Error("Office receipt review attachment digest mismatch")
  }
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const renders = reviewedWorkArtifactRenders(payload.renders, validated.renders)
  return { ...validated, renders, parsed, priorReceiptPayload: payload }
}
