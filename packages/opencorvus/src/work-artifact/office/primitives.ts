import z from "zod"
import { OfficeSourceInput } from "../office-source"
import { officeXmlText } from "../office-xml-text"
import { OfficeColor as HexColor } from "../office-table"
import { OFFICE_DOCUMENT_PLAN_LIMITS } from "../profile-registry"

export function isCjkLocale(locale: string): boolean {
  return /^(?:zh|ja|ko)(?:-|$)/i.test(locale)
}

export function sheetHeaderRow(sheet: { title?: string; subtitle?: string }): number {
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

export const Profile = OfficeSourceInput.shape.profile.extract(["office.document@1", "office.spreadsheet@1"])
export const Digest = z.string().regex(/^[a-f0-9]{64}$/)
export const Text = officeXmlText().max(8_000)
export const OfficeNumberFormat = z.enum([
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
export const Locale = z
  .string()
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)
  .default("en-US")
export const Align = z.enum(["left", "center", "right"])
export const ParagraphAlign = z.enum(["left", "center", "right", "justify"])
export const DocumentRun = z
  .object({
    text: Text.min(1),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    color: HexColor.optional(),
    code: z.boolean().optional(),
  })
  .strict()
export const DocumentParagraph = z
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
      ctx.addIssue({
        code: "custom",
        path: ["runs"],
        message: "runs text concatenation must match text when both are supplied",
      })
    }
    if (block.level !== undefined && block.kind !== "heading") {
      ctx.addIssue({ code: "custom", path: ["level"], message: "heading level is supported only on heading blocks" })
    }
  })
export const DocumentSubtitle = z
  .object({
    kind: z.literal("subtitle"),
    text: Text.min(1),
    align: ParagraphAlign.optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
export const DocumentCallout = z
  .object({
    kind: z.literal("callout"),
    title: Text.min(1).max(200).optional(),
    text: Text.min(1),
    tone: z.enum(["accent", "info", "warn", "success"]).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
export const DocumentQuote = z
  .object({
    kind: z.literal("quote"),
    text: Text.min(1),
    attribution: Text.min(1).max(200).optional(),
    page_break_before: z.boolean().optional(),
  })
  .strict()
export const DocumentDivider = z
  .object({
    kind: z.literal("divider"),
  })
  .strict()
export const DocumentCellText = Text.max(OFFICE_DOCUMENT_PLAN_LIMITS.cellCharacters)
export const DocumentKpiStrip = z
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
export const ChartReferenceLine = z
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

export const ChartTrendline = z.enum(["linear", "exponential", "logarithmic", "polynomial", "power", "movingAvg"])
export const OfficeChartDataLabels = z.union([z.boolean(), z.enum(["value", "percent", "value_percent"])])
