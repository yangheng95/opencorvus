import { OFFICE_PROFILE_LIMITS } from "@/work-artifact/profile-registry"
import { officeXmlText } from "./office-xml-text"
import z from "zod"
import { OfficeColor as Color, OfficeMergeRow, OfficeCellStyle, checkOfficeCellStyles } from "./office-table"
import { CanonicalUrl, OfficeSourceInput } from "./office-source"
import { OfficeChartLabelFields } from "./office-chart"
import { workArtifactFilename } from "./filename"
import { PRESENTATION_NOTES_MAX_CHARACTERS } from "@/interactive-artifact/schema"
import { RuntimeReceiptIdentity, OfficeRendererIdentity } from "./office-runtime-base"
import { AttachmentStore } from "@/storage/attachment-store"

// PPTX means PowerPoint Open XML Presentation.
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const MAX_PRESENTATION_BYTES = OFFICE_PROFILE_LIMITS.inputBytes
const MAX_RECEIPT_BYTES = 1024 * 1024
// PowerPoint stores lengths as integer English Metric Units (EMU).
const EMU_PER_CM = 360_000
const SLIDE_HEIGHT_CM = 19.05
const NATIVE_SLIDE_WIDTH_CM = (SLIDE_HEIGHT_CM * 16) / 9
const SLIDE_WIDTH_CM = Number(NATIVE_SLIDE_WIDTH_CM.toFixed(3))

function emu(cm: number) {
  return Math.round(cm * EMU_PER_CM)
}

const SafeText = officeXmlText({ allowSoftBreak: true }).max(8_000)
const NonEmptySafeText = officeXmlText({ allowSoftBreak: true }).trim().min(1).max(8_000)
const Position = z.number().finite().nonnegative()
const Dimension = z.number().finite().positive()
const PresentationTextFontSize = z
  .number()
  .finite()
  .min(8)
  .max(72)
  .describe(
    "Text font size in points (72pt = 2.54cm); frame coordinates and dimensions are centimeters. Reserve the full font line pitch plus default 0.127cm top/bottom insets, and 0.254cm left/right insets. Include explicit line breaks and width-driven wrapping. With Microsoft YaHei, a 32pt single line needs about 1.75cm height and 21pt two lines about 2.25cm before extra layout breathing room. Inspect the actual render.",
  )
const BaseElement = z.object({
  x: Position.describe(`Horizontal position in centimeters from the left edge of the ${SLIDE_WIDTH_CM}cm slide`),
  y: Position.describe(`Vertical position in centimeters from the top edge of the ${SLIDE_HEIGHT_CM}cm slide`),
  width: Dimension.describe(`Element width in centimeters within the ${SLIDE_WIDTH_CM}cm slide`),
  height: Dimension.describe(`Element height in centimeters within the ${SLIDE_HEIGHT_CM}cm slide`),
})

const PresentationRun = z
  .object({
    text: SafeText.min(1).describe(
      "Literal inline text. Keep spaces between words, amounts and operators across styled runs.",
    ),
    font: officeXmlText().trim().min(1).max(120).optional(),
    font_size: PresentationTextFontSize.optional(),
    color: Color.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
  })
  .strict()

const PresentationParagraph = z
  .object({
    text: NonEmptySafeText.optional(),
    runs: z.array(PresentationRun).min(1).max(30).optional(),
    font: officeXmlText().trim().min(1).max(120).optional(),
    font_size: PresentationTextFontSize.optional(),
    color: Color.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    align: z.enum(["left", "center", "right", "justify"]).optional(),
    list_style: z.enum(["none", "bullet", "numbered"]).optional(),
    line_spacing: z.number().finite().min(0.8).max(3).optional(),
    space_before_pt: z.number().finite().min(0).max(72).optional(),
    space_after_pt: z.number().finite().min(0).max(72).optional(),
  })
  .strict()
  .superRefine((paragraph, ctx) => {
    if (paragraph.runs ? !paragraph.runs.some((run) => run.text.trim()) : !paragraph.text) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "paragraph requires text or runs" })
    }
  })

const GradientSpec = z
  .string()
  .regex(/^[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}(?:-(?:360|[12]?\d{1,2}|3[0-5]\d))?$/)
  .describe("Two-stop linear gradient as HEX1-HEX2 or HEX1-HEX2-ANGLE (e.g. '0F2744-1E3A5F-135')")

const TextElement = BaseElement.extend({
  kind: z.literal("text"),
  text: NonEmptySafeText.optional(),
  paragraphs: z.array(PresentationParagraph).min(1).max(40).optional(),
  font_size: PresentationTextFontSize,
  color: Color,
  font: officeXmlText().trim().min(1).max(120).default("Arial"),
  bold: z.boolean().default(false),
  italic: z.boolean().optional(),
  align: z.enum(["left", "center", "right", "justify"]).default("left"),
  valign: z.enum(["top", "middle", "bottom"]).default("top"),
  fill: z.union([Color, z.literal("none")]).default("none"),
  gradient: GradientSpec.optional(),
  line: z.union([Color, z.literal("none")]).default("none"),
  line_width_pt: z.number().finite().min(0.25).max(12).optional(),
  line_dash: z.enum(["solid", "dash", "dot", "dashDot"]).optional(),
  geometry: z.enum(["rect", "roundRect", "ellipse", "triangle", "diamond", "rightArrow"]).default("rect"),
  corner_radius: z.number().int().min(0).max(50_000).optional(),
  list_style: z.enum(["bullet", "numbered"]).optional(),
  line_spacing: z.number().finite().min(0.8).max(3).optional(),
  margin_cm: z.number().finite().min(0).max(2).optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
  shadow: z.boolean().optional(),
})
  .strict()
  .superRefine((element, ctx) => {
    if (!element.text && (!element.paragraphs || element.paragraphs.length === 0)) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "text element requires text or paragraphs" })
    }
  })

const ShapeElement = BaseElement.extend({
  kind: z.literal("shape"),
  geometry: z.enum(["rect", "roundRect", "ellipse", "triangle", "diamond", "rightArrow"]),
  corner_radius: z.number().int().min(0).max(50_000).optional(),
  fill: z.union([Color, z.literal("none")]),
  gradient: GradientSpec.optional(),
  line: z.union([Color, z.literal("none")]).default("none"),
  line_width_pt: z.number().finite().min(0.25).max(12).optional(),
  line_dash: z.enum(["solid", "dash", "dot", "dashDot"]).optional(),
  opacity: z.number().finite().min(0).max(1).default(1),
  text: SafeText.optional(),
  paragraphs: z.array(PresentationParagraph).min(1).max(40).optional(),
  font: officeXmlText().trim().min(1).max(120).optional(),
  font_size: PresentationTextFontSize.default(18),
  color: Color.default("#111827"),
  bold: z.boolean().default(false),
  italic: z.boolean().optional(),
  align: z.enum(["left", "center", "right", "justify"]).default("center"),
  valign: z.enum(["top", "middle", "bottom"]).default("middle"),
  list_style: z.enum(["bullet", "numbered"]).optional(),
  line_spacing: z.number().finite().min(0.8).max(3).optional(),
  margin_cm: z.number().finite().min(0).max(2).optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
  shadow: z.boolean().optional(),
}).strict()

const TableCellMerge = z
  .object({
    row: OfficeMergeRow,
    col: z.number().int().min(1),
    col_span: z.number().int().min(2).max(12).optional(),
    row_span: z.number().int().min(2).max(21).optional(),
  })
  .strict()
  .superRefine((merge, ctx) => {
    if (merge.col_span === undefined && merge.row_span === undefined) {
      ctx.addIssue({ code: "custom", path: ["col_span"], message: "merge requires col_span or row_span" })
    }
  })

const TableElement = BaseElement.extend({
  kind: z.literal("table"),
  columns: z.array(NonEmptySafeText.max(200)).min(1).max(12),
  rows: z
    .array(z.array(SafeText.max(600)).min(1).max(12))
    .min(1)
    .max(20),
  col_widths_cm: z.array(Dimension).min(1).max(12).optional(),
  column_alignments: z
    .array(z.enum(["left", "center", "right"]))
    .min(1)
    .max(12)
    .optional(),
  font: officeXmlText().trim().min(1).max(120).optional(),
  font_size: PresentationTextFontSize.optional(),
  header_fill: Color.optional(),
  header_color: Color.optional(),
  body_fill: Color.optional(),
  body_color: Color.optional(),
  zebra_fill: Color.optional(),
  border_color: Color.optional(),
  banded_rows: z.boolean().optional(),
  summary_row: z.boolean().optional(),
  padding_cm: z.number().finite().min(0.05).max(1).optional(),
  cell_styles: z.array(OfficeCellStyle).max(120).optional(),
  merges: z.array(TableCellMerge).max(40).optional(),
}).strict()

const PictureElement = BaseElement.extend({
  kind: z.literal("picture"),
  source_url: CanonicalUrl,
  alt: officeXmlText().trim().min(1).max(500),
  crop: z
    .string()
    .regex(/^\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?){0,3}$/)
    .optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
}).strict()

const ChartLabel = officeXmlText()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[,:;\r\n]/.test(value), "chart labels must not contain comma, colon, semicolon, or newline")

const DEFAULT_PRESENTATION_CHART_COLORS = ["#1B365D", "#2563EB", "#0F766E", "#D97706", "#64748B", "#7C3AED"] as const

const ChartElement = BaseElement.extend({
  kind: z.literal("chart"),
  chart_type: z.enum([
    "bar",
    "column",
    "line",
    "pie",
    "doughnut",
    "area",
    "scatter",
    "waterfall",
    "combo",
    "radar",
    "stackedColumn",
    "percentStackedColumn",
    "stackedBar",
    "stackedArea",
  ]),
  title: officeXmlText().trim().min(1).max(200),
  categories: z.array(ChartLabel).min(1).max(40),
  series: z
    .array(
      z
        .object({
          name: ChartLabel,
          values: z.array(z.number().finite()).min(1).max(40),
        })
        .strict(),
    )
    .min(1)
    .max(12),
  colors: z.array(Color).min(1).max(12).optional(),
  legend: z.enum(["none", "top", "bottom", "left", "right"]).default("bottom"),
  data_labels: z.enum(["none", "value", "percent", "value_percent", "category"]).default("none"),
  data_label_position: z
    .enum(["outsideEnd", "insideEnd", "insideBase", "center"])
    .describe(
      "Native bar/column label placement. Requires enabled data_labels; omit for other chart types. Inside positions can separate negative-value labels from category labels; inspect the fresh render.",
    )
    .optional(),
  ...OfficeChartLabelFields,
  disp_units: z.enum(["thousands", "tenThousands", "millions", "billions"]).optional(),
  axis_num_fmt: officeXmlText().trim().min(1).max(64).optional(),
  axis_title: officeXmlText().trim().min(1).max(100).optional(),
  category_title: officeXmlText().trim().min(1).max(100).optional(),
  axis_min: z.number().finite().optional(),
  axis_max: z.number().finite().optional(),
  major_unit: z.number().finite().positive().optional(),
  reference_line: z
    .object({
      value: z.number().finite(),
      label: officeXmlText()
        .trim()
        .min(1)
        .max(60)
        .refine((v) => !v.includes(":"), "reference_line label must not contain ':'")
        .optional(),
      color: Color.optional(),
      dash: z.enum(["solid", "dash", "dot"]).optional(),
    })
    .strict()
    .optional(),
  trendline: z.enum(["linear", "exponential", "logarithmic", "polynomial", "power", "movingAvg"]).optional(),
  smooth: z.boolean().optional(),
  markers: z.boolean().optional(),
}).strict()

const ConnectorElement = BaseElement.extend({
  kind: z.literal("connector"),
  shape: z.enum(["straight", "elbow", "curve"]).default("straight"),
  color: Color.default("#64748B"),
  line_width_pt: z.number().finite().min(0.5).max(8).default(1.75),
  line_dash: z.enum(["solid", "dash", "dot", "dashDot"]).optional(),
  head_end: z.enum(["none", "triangle", "arrow", "stealth", "diamond", "oval"]).optional(),
  tail_end: z.enum(["none", "triangle", "arrow", "stealth", "diamond", "oval"]).optional(),
  text: SafeText.optional(),
}).strict()

export const PresentationElement = z
  .discriminatedUnion("kind", [TextElement, ShapeElement, PictureElement, ChartElement, TableElement, ConnectorElement])
  .superRefine((element, ctx) => {
    if (
      emu(element.x + element.width) > emu(SLIDE_WIDTH_CM) ||
      emu(element.y + element.height) > emu(SLIDE_HEIGHT_CM)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `element must stay inside the ${SLIDE_WIDTH_CM}cm x ${SLIDE_HEIGHT_CM}cm slide`,
      })
    }
    if (element.kind === "table") {
      if (element.col_widths_cm && element.col_widths_cm.length !== element.columns.length) {
        ctx.addIssue({
          code: "custom",
          path: ["col_widths_cm"],
          message: "table col_widths_cm must match the column count",
        })
      }
      if (element.column_alignments && element.column_alignments.length !== element.columns.length) {
        ctx.addIssue({
          code: "custom",
          path: ["column_alignments"],
          message: "table column_alignments must match the column count",
        })
      }
      element.rows.forEach((row, index) => {
        if (row.length !== element.columns.length) {
          ctx.addIssue({
            code: "custom",
            path: ["rows", index],
            message: "each presentation table row must match the column count",
          })
        }
      })
      checkOfficeCellStyles(element, ctx)
      element.merges?.forEach((merge, index) => {
        const totalRows = element.rows.length + 1
        if (
          merge.row > totalRows ||
          merge.col > element.columns.length ||
          merge.col + (merge.col_span ?? 1) - 1 > element.columns.length ||
          merge.row + (merge.row_span ?? 1) - 1 > totalRows
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["merges", index],
            message: "table merge span exceeds table grid bounds",
          })
        }
      })
    }
    if (element.kind === "chart") {
      if (element.axis_min !== undefined && element.axis_max !== undefined && element.axis_min >= element.axis_max) {
        ctx.addIssue({
          code: "custom",
          path: ["axis_max"],
          message: "chart axis_max must be greater than axis_min",
        })
      }
      if (element.data_label_position !== undefined) {
        if (element.chart_type !== "bar" && element.chart_type !== "column") {
          ctx.addIssue({
            code: "custom",
            path: ["data_label_position"],
            message: "data_label_position is supported for bar and column charts",
          })
        } else if (element.data_labels === "none") {
          ctx.addIssue({
            code: "custom",
            path: ["data_label_position"],
            message: "data_label_position requires enabled data_labels",
          })
        }
      }
      for (const series of element.series) {
        if (series.values.length !== element.categories.length) {
          ctx.addIssue({
            code: "custom",
            path: ["series"],
            message: `chart series ${series.name} must have one value per category`,
          })
        }
      }
      if (element.colors && element.colors.length < element.series.length) {
        ctx.addIssue({
          code: "custom",
          path: ["colors"],
          message: "chart colors must cover every series",
        })
      }
    }
  })

const PresentationTheme = z
  .object({
    heading_font: officeXmlText().trim().min(1).max(120).optional(),
    body_font: officeXmlText().trim().min(1).max(120).optional(),
    heading_font_ea: officeXmlText().trim().min(1).max(120).optional(),
    body_font_ea: officeXmlText().trim().min(1).max(120).optional(),
  })
  .strict()

const PresentationFooter = z
  .object({
    text: officeXmlText().trim().min(1).max(200).optional(),
    page_numbers: z.boolean().optional(),
    color: Color.optional(),
    skip_first_slide: z.boolean().optional(),
  })
  .strict()
  .superRefine((footer, ctx) => {
    if (!footer.text && !footer.page_numbers) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "footer requires text or page_numbers" })
    }
  })

export const AuthorWorkArtifactInput = z
  .object({
    profile: z.literal("office.presentation@1"),
    filename: workArtifactFilename("pptx"),
    locale: z
      .string()
      .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)
      .default("en-US"),
    aspect_ratio: z.literal("16:9").default("16:9"),
    theme: PresentationTheme.optional(),
    footer: PresentationFooter.optional(),
    slides: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(160),
            background: Color.default("#FFFFFF"),
            background_gradient: GradientSpec.optional(),
            notes: officeXmlText().max(PRESENTATION_NOTES_MAX_CHARACTERS).optional(),
            elements: z.array(PresentationElement).max(80),
          })
          .strict(),
      )
      .min(1)
      .max(OFFICE_PROFILE_LIMITS.pagesOrFrames),
  })
  .strict()
export type AuthorWorkArtifactInput = z.output<typeof AuthorWorkArtifactInput>

const PresentationSourceInput = OfficeSourceInput.extend({ profile: z.literal("office.presentation@1") })

const RenderReference = z
  .object({
    slide: z.number().int().positive(),
    sha: z.string().regex(/^[a-f0-9]{64}$/),
    url: CanonicalUrl,
    mime: z.literal("image/png"),
    size: z.number().int().positive(),
    filename: z.string().trim().min(1),
  })
  .strict()

const ValidationReceiptPayload = z
  .object({
    schema_version: z.literal(2),
    profile: z.literal("office.presentation@1"),
    source_url: CanonicalUrl,
    source_sha: z.string().regex(/^[a-f0-9]{64}$/),
    runtime: RuntimeReceiptIdentity,
    renderer: OfficeRendererIdentity,
    resource_usage: z
      .object({
        input_bytes: z.number().int().nonnegative(),
        runtime_output_bytes: z.number().int().nonnegative(),
        render_bytes: z.number().int().nonnegative(),
        wall_clock_ms: z.number().int().positive(),
      })
      .strict(),
    renders: z
      .array(
        z
          .object({
            slide: z.number().int().positive(),
            sha: z.string().regex(/^[a-f0-9]{64}$/),
            url: CanonicalUrl,
          })
          .strict(),
      )
      .min(1)
      .max(OFFICE_PROFILE_LIMITS.pagesOrFrames),
  })
  .strict()

export const WorkArtifactValidationReceiptPayload = ValidationReceiptPayload
export type WorkArtifactValidationReceiptPayload = z.output<typeof WorkArtifactValidationReceiptPayload>
type WorkArtifactValidationReceipt = {
  reference: AttachmentStore.Reference
  payload: WorkArtifactValidationReceiptPayload
}

export const DeliverWorkArtifactInput = z
  .object({
    profile: z.literal("office.presentation@1"),
    title: z.string().trim().min(1).max(160),
    source_url: CanonicalUrl,
    validation_receipt_url: CanonicalUrl,
    validation_receipt_sha: z.string().regex(/^[a-f0-9]{64}$/),
    slides: z
      .array(
        z
          .object({
            slide: z.number().int().positive(),
            title: z.string().trim().min(1).max(160),
            markdown: z.string().max(100_000).default(""),
          })
          .strict(),
      )
      .min(1)
      .max(OFFICE_PROFILE_LIMITS.pagesOrFrames),
  })
  .strict()
  .superRefine((value, ctx) => {
    value.slides.forEach((slide, index) => {
      if (slide.slide !== index + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", index],
          message: "slides must be contiguous and use a 1-based index",
        })
      }
    })
  })

export {
  NATIVE_SLIDE_WIDTH_CM,
  DEFAULT_PRESENTATION_CHART_COLORS,
  PresentationSourceInput,
  PPTX_MIME,
  MAX_PRESENTATION_BYTES,
  RenderReference,
  type WorkArtifactValidationReceipt,
  ValidationReceiptPayload,
  MAX_RECEIPT_BYTES,
}
