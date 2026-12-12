import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { requireTask } from "@/engine/store"
import { sessionBelongsToTask, type SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { Process } from "@/util/process"
import { NamedError } from "@opencorvus-ai/util/error"
import { isCompiledBinaryRuntime } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import { OFFICE_PRESENTATION_PROFILE_LIMITS, WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import z from "zod"
import {
  officeCliRuntimeIdentity,
  officeCliRuntime,
  parseWorkArtifactRuntimeLock,
  WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH,
  type WorkArtifactRuntimeLock,
} from "./runtime/runtime-lock"
import { verifyWorkArtifactTargetPackageManifest } from "./runtime/package-manifest"
import { resolveWorkArtifactRuntimeLocation } from "./runtime/location"
import { workArtifactFilename } from "./filename"
import { officeXmlText } from "./office-xml-text"
import { CanonicalUrl, OfficeSourceInput } from "./office-source"
import { checkOfficeCellStyles, OfficeCellStyle, OfficeColor as Color, OfficeMergeRow } from "./office-table"
import { PRESENTATION_NOTES_MAX_CHARACTERS } from "@/interactive-artifact/schema"
import { reviewedWorkArtifactRenders } from "./reviewed-renders"
import { renderOfficeHtml } from "./office-html-render"

// PPTX means PowerPoint Open XML Presentation.
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const MAX_PRESENTATION_BYTES = OFFICE_PRESENTATION_PROFILE_LIMITS.inputBytes
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_RECEIPT_BYTES = 1024 * 1024
const MAX_ZIP_ENTRIES = 2_000
const MAX_UNCOMPRESSED_BYTES = 120 * 1024 * 1024
const MAX_XML_PART_BYTES = 8 * 1024 * 1024
export const OFFICECLI_INACTIVITY_TIMEOUT_MS = 45_000
export const WORK_ARTIFACT_VALIDATION_RECEIPT_MIME = "application/vnd.opencorvus.work-artifact-validation-receipt+json"
// PowerPoint stores lengths as integer English Metric Units (EMU).
const EMU_PER_CM = 360_000
const SLIDE_HEIGHT_CM = 19.05
const NATIVE_SLIDE_WIDTH_CM = (SLIDE_HEIGHT_CM * 16) / 9
const SLIDE_WIDTH_CM = Number(NATIVE_SLIDE_WIDTH_CM.toFixed(3))

function emu(cm: number) {
  return Math.round(cm * EMU_PER_CM)
}

export function requireOperationBudget(deadline: number, wallClockMs: number, abort?: AbortSignal): number {
  if (abort?.aborted) throw new Error("Work Artifact operation was cancelled")
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) throw new Error(`Work Artifact operation exceeded ${wallClockMs}ms`)
  return remaining
}

export async function readBoundedFile(filename: string, maxBytes: number, label: string): Promise<Buffer> {
  const info = await fs.stat(filename)
  if (!info.isFile()) throw new Error(`${label} is not a regular file`)
  if (info.size > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`)
  const bytes = await fs.readFile(filename)
  if (bytes.byteLength > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`)
  return bytes
}
const MAX_IMAGE_DIMENSION = 10_000
const MAX_IMAGE_PIXELS = 40_000_000
const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
let windowsUserSid: Promise<string> | undefined

function windowsSystemExecutable(name: "whoami.exe" | "icacls.exe"): string {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
  if (!systemRoot) throw new Error(`Windows ${name} requires the SystemRoot runtime fact`)
  return path.join(systemRoot, "System32", name)
}

async function currentWindowsUserSid(): Promise<string> {
  if (!windowsUserSid) {
    windowsUserSid = Process.runHost([windowsSystemExecutable("whoami.exe"), "/user", "/fo", "csv", "/nh"], {
      timeoutMs: 10_000,
    }).then((result) => {
      const sid = result.stdout.toString("utf8").match(/S-\d-(?:\d+-)+\d+/)?.[0]
      if (!sid) throw new Error("Unable to resolve the current Windows user SID for Work Artifact ACL isolation")
      return sid
    })
  }
  return windowsUserSid
}

export async function secureWorkArtifactPrivateDirectory(directory: string): Promise<void> {
  if (process.platform !== "win32") {
    await fs.chmod(directory, 0o700)
    return
  }
  const sid = await currentWindowsUserSid()
  await Process.runHost(
    [windowsSystemExecutable("icacls.exe"), directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
    { timeoutMs: 10_000 },
  )
}

const SafeText = officeXmlText({ allowSoftBreak: true }).max(8_000)
const NonEmptySafeText = officeXmlText({ allowSoftBreak: true })
  .trim()
  .min(1)
  .max(8_000)
const Position = z.number().finite().nonnegative()
const Dimension = z.number().finite().positive()
const PresentationTextFontSize = z.number().finite().min(8).max(72).describe(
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
    text: SafeText.min(1).describe("Literal inline text. Keep spaces between words, amounts and operators across styled runs."),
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
    if (paragraph.runs ? !paragraph.runs.some(run => run.text.trim()) : !paragraph.text) {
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
  rows: z.array(z.array(SafeText.max(600)).min(1).max(12)).min(1).max(20),
  col_widths_cm: z.array(Dimension).min(1).max(12).optional(),
  column_alignments: z.array(z.enum(["left", "center", "right"])).min(1).max(12).optional(),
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
  data_label_position: z.enum(["outsideEnd", "insideEnd", "insideBase", "center"])
    .describe("Native bar/column label placement. Requires enabled data_labels; omit for other chart types. Inside positions can separate negative-value labels from category labels; inspect the fresh render.")
    .optional(),
  data_label_font_size_pt: z.number().finite().min(8).max(72)
    .describe("Native chart data-label font size in points. Inspect rendered labels for readability.")
    .optional(),
  axis_font_size_pt: z.number().finite().min(8).max(72)
    .describe("Native category and value axis tick-label font size in points.")
    .optional(),
  data_label_number_format: officeXmlText()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "Native OOXML data-label number format, for example 0.00 for exact two-decimal amounts. Automatic labels may round or abbreviate values; inspect the rendered labels.",
    )
    .optional(),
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
    if (emu(element.x + element.width) > emu(SLIDE_WIDTH_CM) ||
        emu(element.y + element.height) > emu(SLIDE_HEIGHT_CM)) {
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
          ctx.addIssue({ code: "custom", path: ["data_label_position"],
            message: "data_label_position is supported for bar and column charts" })
        } else if (element.data_labels === "none") {
          ctx.addIssue({ code: "custom", path: ["data_label_position"],
            message: "data_label_position requires enabled data_labels" })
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
      .max(OFFICE_PRESENTATION_PROFILE_LIMITS.pagesOrFrames),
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

export const RuntimeReceiptIdentity = z
  .object({
    id: z.literal("officecli"),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    lock_revision: z.string().regex(/^[a-f0-9]{64}$/),
    package_sha: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

const ValidationReceiptPayload = z
  .object({
    schema_version: z.literal(1),
    profile: z.literal("office.presentation@1"),
    source_url: CanonicalUrl,
    source_sha: z.string().regex(/^[a-f0-9]{64}$/),
    runtime: RuntimeReceiptIdentity,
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
      .max(OFFICE_PRESENTATION_PROFILE_LIMITS.pagesOrFrames),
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
      .max(OFFICE_PRESENTATION_PROFILE_LIMITS.pagesOrFrames),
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

type OfficeCliCommand = {
  command: "add"
  parent: string
  type: "slide" | "shape" | "picture" | "chart" | "table" | "connector" | "paragraph" | "run"
  props: Record<string, string>
} | {
  command: "set"
  path: string
  props: Record<string, string>
}

export type OfficeCliRunner = (input: {
  executionAuthority: SessionExecutionAuthority
  args: string[]
  cwd: string
  abort: AbortSignal
  timeoutMs?: number
  maxOutputBytes?: number
  onSpawned?: Process.RunOptions["onSpawned"]
}) => Promise<Process.Result>

type WorkArtifactPresentationRuntimeIdentity = {
  id: "officecli"
  label: string
  version: string
  lockRevision: string
  packageSha: string
}

export type WorkArtifactPresentationDependencies = {
  officeCliPath(): Promise<string>
  runtimeIdentity(): Promise<WorkArtifactPresentationRuntimeIdentity>
  runOfficeCli: OfficeCliRunner
}

export async function prepareWorkArtifactRuntimeEnvironment(cwd: string): Promise<NodeJS.ProcessEnv> {
  const configuration = path.join(cwd, ".officecli-config")
  const cache = path.join(cwd, ".officecli-cache")
  const temporary = path.join(cwd, ".officecli-temp")
  await Promise.all([
    fs.mkdir(configuration, { recursive: true, mode: 0o700 }),
    fs.mkdir(cache, { recursive: true, mode: 0o700 }),
    fs.mkdir(temporary, { recursive: true, mode: 0o700 }),
  ])
  if (process.platform !== "win32") {
    await Promise.all([configuration, cache, temporary].map((directory) => fs.chmod(directory, 0o700)))
  }
  return {
    OFFICECLI_NO_AUTO_RESIDENT: "1",
    OFFICECLI_SKIP_UPDATE: "1",
    OFFICECLI_RESIDENT_FLUSH: "each",
    APPDATA: configuration,
    LOCALAPPDATA: cache,
    XDG_CONFIG_HOME: configuration,
    XDG_CACHE_HOME: cache,
    DOTNET_CLI_HOME: cache,
    HOME: configuration,
    USERPROFILE: configuration,
    TMP: temporary,
    TEMP: temporary,
    TMPDIR: temporary,
    DOTNET_BUNDLE_EXTRACT_BASE_DIR: path.join(cache, "dotnet-bundle"),
  }
}

let verifiedOfficeRuntime:
  | Promise<{ executable: string; identity: WorkArtifactPresentationRuntimeIdentity; lock: WorkArtifactRuntimeLock }>
  | undefined

async function verifyOfficeCliRuntime(): Promise<{
  executable: string
  identity: WorkArtifactPresentationRuntimeIdentity
  lock: WorkArtifactRuntimeLock
}> {
  if (verifiedOfficeRuntime) return verifiedOfficeRuntime
  verifiedOfficeRuntime = (async () => {
    const { root, target, sourceLock } = await resolveWorkArtifactRuntimeLocation()
    const executable = path.join(root, "bin", target.os === "win32" ? "officecli.exe" : "officecli")
    const info = await fs.stat(executable).catch(() => undefined)
    if (!info?.isFile()) {
      const hint = sourceLock ? " Run bun run --cwd packages/opencorvus prepare:work-artifacts first." : ""
      throw new Error(`OfficeCLI runtime is unavailable: ${executable}.${hint}`)
    }
    if (process.platform !== "win32" && (info.mode & 0o111) !== 0o111) {
      throw new Error(`Packaged OfficeCLI runtime is not executable: ${executable}`)
    }
    const lock = sourceLock ?? parseWorkArtifactRuntimeLock(
      JSON.parse(await fs.readFile(path.join(root, ...WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH.split("/")), "utf8")),
    )
    const manifest = await verifyWorkArtifactTargetPackageManifest({ root, target, lock })
    const runtime = officeCliRuntime(lock)
    const asset = runtime.assets.find(
      (candidate) => candidate.os === target.os && candidate.arch === target.arch && candidate.abi === target.abi,
    )
    if (!asset) {
      throw new Error(`Packaged OfficeCLI runtime lock has no asset for ${process.platform}-${process.arch}`)
    }
    const packaged = manifest.files.find(
      (file) => file.path === `bin/${process.platform === "win32" ? "officecli.exe" : "officecli"}`,
    )
    if (!packaged || packaged.kind !== "executable")
      throw new Error("Work Artifact target package manifest omits OfficeCLI")
    const identity = officeCliRuntimeIdentity(lock)
    return {
      executable,
      lock,
      identity: {
        ...identity,
        packageSha: packaged.sha256,
      },
    }
  })()
  return verifiedOfficeRuntime
}

export function createOfficeCliRunner(officeCliPath: () => Promise<string>): OfficeCliRunner {
  return async (input) => {
    const executable = await officeCliPath()
    const command = [executable, ...input.args]
    const options = {
      abort: input.abort,
      env: await prepareWorkArtifactRuntimeEnvironment(input.cwd),
      inactivityTimeoutMs: OFFICECLI_INACTIVITY_TIMEOUT_MS,
      inactivityTimeoutMessage: `OfficeCLI was inactive for ${OFFICECLI_INACTIVITY_TIMEOUT_MS}ms`,
      onSpawned: input.onSpawned,
      timeoutMs: input.timeoutMs ?? WorkArtifactProfileRegistry.require("office.presentation@1").limits.wallClockMs,
      maxOutputBytes:
        input.maxOutputBytes ?? WorkArtifactProfileRegistry.require("office.presentation@1").limits.outputBytes,
    }
    try {
      return await (input.executionAuthority.kind === "task"
        ? Process.runTask({ taskID: input.executionAuthority.taskID, cwd: input.cwd }, command, options)
        : Process.runHost(command, { ...options, cwd: input.cwd }))
    } catch (error) {
      if (error instanceof Process.RunFailedError)
        throw new WorkArtifactRuntimeError(
          `OfficeCLI ${input.args[0]} failed`,
          { exit_code: error.code, stdout: error.stdout.toString("utf8"), stderr: error.stderr.toString("utf8") },
          error,
        )
      throw error
    }
  }
}

export const defaultWorkArtifactPresentationDependencies: WorkArtifactPresentationDependencies = {
  async officeCliPath() {
    return (await verifyOfficeCliRuntime()).executable
  },
  async runtimeIdentity() {
    return (await verifyOfficeCliRuntime()).identity
  },
  runOfficeCli: createOfficeCliRunner(() => defaultWorkArtifactPresentationDependencies.officeCliPath()),
}

export function projectID(ctxExtra?: Record<string, unknown>): string {
  return typeof ctxExtra?.projectID === "string" ? ctxExtra.projectID : Instance.project.id
}

export function workArtifactWorkspaceRoot(input: {
  executionAuthority: SessionExecutionAuthority
  projectRoot: string
}): string {
  return input.executionAuthority.kind === "task"
    ? ProjectRuntimePaths.taskWorkArtifactRuntimeRoot(input.projectRoot, input.executionAuthority.taskID)
    : ProjectRuntimePaths.rootSessionWorkArtifactRuntimeRoot(input.projectRoot, input.executionAuthority.sessionID)
}

export async function withOfficeWorkspace<T>(
  input: { executionAuthority: SessionExecutionAuthority; projectID: string },
  fn: (directory: string) => Promise<T>,
): Promise<T> {
  const authority = input.executionAuthority
  if (authority.projectID !== input.projectID || authority.projectID !== Instance.project.id) {
    throw new Error(`Work Artifact execution project identity does not match ${input.projectID}`)
  }
  let projectRoot = Instance.project.worktree
  if (authority.kind === "task") {
    const task = requireTask(authority.taskID)
    if (task.project_id !== input.projectID || !sessionBelongsToTask(authority.sessionID, authority.taskID)) {
      throw new Error(`Work Artifact Task ${authority.taskID} execution identity is inconsistent`)
    }
    projectRoot = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: input.projectID })
  } else {
    const session = await Session.get(authority.sessionID)
    if (
      session.projectID !== input.projectID ||
      path.resolve(session.directory) !== path.resolve(authority.directory)
    ) {
      throw new Error(`Work Artifact conversation ${authority.sessionID} execution identity is inconsistent`)
    }
  }
  const root = workArtifactWorkspaceRoot({ executionAuthority: authority, projectRoot })
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  await secureWorkArtifactPrivateDirectory(root)
  const directory = await fs.mkdtemp(path.join(root, ".work-artifact-"))
  await secureWorkArtifactPrivateDirectory(directory)
  try {
    return await fn(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}

function cm(value: number): string {
  return `${value}cm`
}

function stripColor(value: string): string {
  return value.startsWith("#") ? value.slice(1) : value
}

async function assertSafeImageBytes(bytes: Buffer, label: string): Promise<void> {
  const metadata = await sharp(bytes, {
    animated: true,
    limitInputPixels: MAX_IMAGE_PIXELS,
    failOn: "warning",
  })
    .metadata()
    .catch((error) => {
      throw new Error(`${label} could not be decoded safely`, { cause: error })
    })
  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  const pages = metadata.pages ?? 1
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new Error(
      `${label} dimensions ${width}x${height} exceed ${MAX_IMAGE_DIMENSION}px or ${MAX_IMAGE_PIXELS} pixels`,
    )
  }
  if (pages !== 1) throw new Error(`${label} must be a single-frame image, found ${pages} frames`)
}

export async function assertWorkArtifactRenderPng(bytes: Buffer, label: string): Promise<void> {
  if (
    bytes.byteLength < 8 ||
    !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    throw new Error(`${label} is not a PNG`)
  }
  const metadata = await sharp(bytes, { animated: true, limitInputPixels: MAX_IMAGE_PIXELS, failOn: "warning" })
    .metadata()
    .catch((error) => {
      throw new Error(`${label} could not be decoded safely`, { cause: error })
    })
  if (metadata.pages !== undefined && metadata.pages !== 1) throw new Error(`${label} must be single-frame`)
  if (metadata.width !== 1280 || metadata.height !== 720) {
    throw new Error(`${label} must be exactly 1280x720, received ${metadata.width ?? 0}x${metadata.height ?? 0}`)
  }
}

export async function stagePicture(input: {
  projectID: string
  sourceUrl: string
  directory: string
  index: number
  maxBytes: number
}): Promise<{ destination: string; bytes: number }> {
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: input.projectID,
    url: input.sourceUrl,
    maxBytes: Math.min(MAX_IMAGE_BYTES, input.maxBytes),
  })
  const { reference, bytes } = snapshot
  const extension = new Map([
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["image/gif", "gif"],
  ]).get(reference.mime)
  if (!extension) throw new Error(`presentation picture MIME is unsupported: ${reference.mime}`)
  if (reference.size > MAX_IMAGE_BYTES) throw new Error(`presentation picture exceeds ${MAX_IMAGE_BYTES} bytes`)
  const validImage =
    (reference.mime === "image/png" &&
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (reference.mime === "image/jpeg" && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
    (reference.mime === "image/gif" && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) ||
    (reference.mime === "image/webp" &&
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP")
  if (!validImage) throw new Error(`presentation picture bytes do not match declared MIME: ${reference.mime}`)
  await assertSafeImageBytes(bytes, "presentation picture")
  const destination = path.join(input.directory, `picture-${input.index}.${extension}`)
  await fs.writeFile(destination, bytes, { flag: "wx", mode: 0o600 })
  return { destination, bytes: bytes.byteLength }
}

function roundRectAdjValue(widthCm: number, heightCm: number, explicit?: number): string {
  if (explicit !== undefined) return `adj:val ${explicit}`
  const minEdge = Math.max(0.5, Math.min(widthCm, heightCm))
  const computed = Math.max(1500, Math.min(10_000, Math.round((0.32 / minEdge) * 100_000)))
  return `adj:val ${computed}`
}

async function authorCommands(
  input: AuthorWorkArtifactInput,
  directory: string,
  currentProjectID: string,
): Promise<OfficeCliCommand[]> {
  const commands: OfficeCliCommand[] = []
  if (input.theme) {
    const themeProps: Record<string, string> = {
      ...(input.theme.heading_font ? { headingFont: input.theme.heading_font } : {}),
      ...(input.theme.body_font ? { bodyFont: input.theme.body_font } : {}),
      ...(input.theme.heading_font_ea ? { "headingFont.ea": input.theme.heading_font_ea } : {}),
      ...(input.theme.body_font_ea ? { "bodyFont.ea": input.theme.body_font_ea } : {}),
    }
    if (Object.keys(themeProps).length > 0) {
      commands.push({ command: "set", path: "/theme", props: themeProps })
    }
  }
  let pictureIndex = 0
  let pictureInputBytes = 0
  for (const [slideIndex, slide] of input.slides.entries()) {
    commands.push({
      command: "add",
      parent: "/",
      type: "slide",
      props: {
        layout: "Blank",
        background: slide.background_gradient ?? stripColor(slide.background),
      },
    })
    const parent = `/slide[${slideIndex + 1}]`
    if (slide.notes !== undefined) {
      commands.push(
        { command: "set", path: parent, props: { notes: presentationNotesText(slide.notes) } },
        { command: "set", path: `${parent}/notes`, props: { lang: input.locale } },
      )
    }
    let tableIndex = 0
    let shapeIndex = 0
    for (const element of slide.elements) {
      // The public width rounds the 16:9 canvas up by 120 EMU. Anchor
      // right-aligned elements at the native edge without stretching images.
      const width = Math.min(element.width, NATIVE_SLIDE_WIDTH_CM)
      const base = {
        x: cm(Math.min(element.x, NATIVE_SLIDE_WIDTH_CM - width)),
        y: cm(element.y),
        width: cm(width),
        height: cm(element.height),
      }
      if (element.kind === "table") {
        const tableNum = ++tableIndex
        const allRows = [element.columns, ...element.rows]
        const headerFill = stripColor(element.header_fill ?? "#1B3A5C")
        const headerColor = stripColor(element.header_color ?? "#FFFFFF")
        const bodyFill = stripColor(element.body_fill ?? "#FFFFFF")
        const bodyColor = stripColor(element.body_color ?? "#1F2937")
        const zebraFill = stripColor(element.zebra_fill ?? "#F8FAFC")
        const borderColor = stripColor(element.border_color ?? "#E2E8F0")
        const fontSize = element.font_size ?? 13
        const banded = element.banded_rows ?? true
        const cellPadding = cm(element.padding_cm ?? 0.22)
        const cellStyleMap = new Map(
          (element.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]),
        )
        commands.push({
          command: "add",
          parent,
          type: "table",
          props: {
            ...base,
            rows: String(allRows.length),
            cols: String(element.columns.length),
            headerFill,
            bodyFill,
            bandedRows: String(banded),
            ...(element.col_widths_cm ? { colWidths: element.col_widths_cm.map(cm).join(",") } : {}),
            "border.top": `1pt solid ${headerFill}`,
            "border.bottom": `1pt solid ${headerFill}`,
            "border.horizontal": `0.5pt solid ${borderColor}`,
            "border.left": "none",
            "border.right": "none",
            "border.vertical": "none",
          },
        })
        const tablePath = `${parent}/table[${tableNum}]`
        allRows.forEach((row, rowIndex) => {
          const isHeader = rowIndex === 0
          const isSummary = element.summary_row === true && rowIndex === allRows.length - 1
          const defaultCellFill = isHeader
            ? headerFill
            : isSummary
              ? zebraFill
              : banded && rowIndex % 2 === 0
                ? zebraFill
                : bodyFill
          row.forEach((cellText, colIndex) => {
            const custom = !isHeader ? cellStyleMap.get(`${rowIndex}:${colIndex + 1}`) : undefined
            commands.push({
              command: "set",
              path: `${tablePath}/tr[${rowIndex + 1}]/tc[${colIndex + 1}]`,
              props: {
                text: cellText,
                size: `${fontSize}pt`,
                bold: String(custom?.bold ?? (isHeader || isSummary)),
                color: custom?.color ? stripColor(custom.color) : isHeader ? headerColor : bodyColor,
                fill: custom?.fill ? stripColor(custom.fill) : defaultCellFill,
                align: element.column_alignments?.[colIndex] ?? "left",
                valign: "middle",
                padding: cellPadding,
                ...(element.font ? { font: element.font } : {}),
                ...(isSummary ? { "border.top": `1pt solid ${headerFill}` } : {}),
              },
            })
          })
        })
        for (const merge of element.merges ?? []) {
          commands.push({
            command: "set",
            path: `${tablePath}/tr[${merge.row}]/tc[${merge.col}]`,
            props: {
              ...(merge.col_span ? { colspan: String(merge.col_span) } : {}),
              ...(merge.row_span ? { rowspan: String(merge.row_span) } : {}),
            },
          })
        }
        continue
      }
      if (element.kind === "picture") {
        const staged = await stagePicture({
          projectID: currentProjectID,
          sourceUrl: element.source_url,
          directory,
          index: ++pictureIndex,
          maxBytes: OFFICE_PRESENTATION_PROFILE_LIMITS.inputBytes - pictureInputBytes,
        })
        pictureInputBytes += staged.bytes
        if (pictureInputBytes > OFFICE_PRESENTATION_PROFILE_LIMITS.inputBytes) {
          throw new Error(`presentation picture inputs exceed ${OFFICE_PRESENTATION_PROFILE_LIMITS.inputBytes} bytes`)
        }
        commands.push({
          command: "add",
          parent,
          type: "picture",
          props: {
            ...base,
            src: staged.destination,
            alt: element.alt,
            ...(element.crop ? { crop: element.crop } : {}),
            ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
          },
        })
        continue
      }
      if (element.kind === "connector") {
        commands.push({
          command: "add",
          parent,
          type: "connector",
          props: {
            ...base,
            shape: element.shape,
            color: element.color,
            lineWidth: `${element.line_width_pt}pt`,
            ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
            ...(element.head_end ? { headEnd: element.head_end } : {}),
            ...(element.tail_end ? { tailEnd: element.tail_end } : {}),
            ...(element.text ? { text: element.text } : {}),
          },
        })
        continue
      }
      if (element.kind === "chart") {
        const resolvedColors = (
          element.colors ??
          Array.from(
            { length: element.series.length },
            (_, idx) => DEFAULT_PRESENTATION_CHART_COLORS[idx % DEFAULT_PRESENTATION_CHART_COLORS.length]!,
          )
        ).map(stripColor)
        const resolvedDataLabels =
          element.data_labels === "value_percent" ? "value,percent" : element.data_labels
        const isInsideFill =
          element.chart_type === "stackedColumn" ||
          element.chart_type === "percentStackedColumn" ||
          element.chart_type === "stackedBar" ||
          element.chart_type === "pie" ||
          element.chart_type === "doughnut"
        const autoLabelStyle: Record<string, string> =
          element.data_labels === "none"
            ? {}
            : isInsideFill
              ? { labelfont: `${element.data_label_font_size_pt ?? 9}:FFFFFF` }
              : element.chart_type === "column" || element.chart_type === "bar"
                ? {
                    ...(element.data_label_position ? {} : { labelPos: "outsideEnd" }),
                    ...(element.data_label_font_size_pt === undefined ? { labelfont: "9:334155" } : {}),
                  }
                : {}
        const refLineProp = element.reference_line
          ? (() => {
              const color = stripColor(element.reference_line.color ?? "#DC2626")
              const dash = element.reference_line.dash ?? "dash"
              return element.reference_line.label
                ? `${element.reference_line.value}:${color}:${element.reference_line.label}:${dash}`
                : `${element.reference_line.value}:${color}::${dash}`
            })()
          : undefined
        const majorUnitProp = (() => {
          if (element.major_unit !== undefined) return String(element.major_unit)
          if (element.axis_min === undefined || element.axis_max === undefined) return undefined
          const span = element.axis_max - element.axis_min
          if (!Number.isFinite(span) || span <= 0) return undefined
          const rough = span / 5
          const mag = Math.pow(10, Math.floor(Math.log10(rough)))
          const norm = rough / mag
          const step = norm <= 1.2 ? 1 : norm <= 2.8 ? 2 : norm <= 6.5 ? 5 : 10
          const unit = Number((step * mag).toPrecision(12))
          return unit > 0 ? String(unit) : undefined
        })()
        commands.push({
          command: "add",
          parent,
          type: "chart",
          props: {
            ...base,
            chartType: element.chart_type,
            title: element.title,
            categories: element.categories.join(","),
            data: element.series.map((series) => `${series.name}:${series.values.join(",")}`).join(";"),
            colors: resolvedColors.join(","),
            legend: element.legend,
            dataLabels: resolvedDataLabels,
            ...autoLabelStyle,
            gridlines: "E2E8F0:0.5",
            roundedCorners: "true",
            ...(element.data_label_position ? { "dataLabels.position": element.data_label_position } : {}),
            ...(element.data_label_number_format ? { "dataLabels.numFmt": element.data_label_number_format } : {}),
            ...(!isInsideFill && element.data_label_font_size_pt !== undefined
              ? { "labelFont.size": String(element.data_label_font_size_pt) }
              : {}),
            ...(element.axis_font_size_pt !== undefined ? { axisFont: String(element.axis_font_size_pt) } : {}),
            ...(element.disp_units ? { dispunits: element.disp_units } : {}),
            ...(element.axis_num_fmt ? { axisnumfmt: element.axis_num_fmt } : {}),
            ...(element.axis_title ? { axistitle: element.axis_title } : {}),
            ...(element.category_title ? { catTitle: element.category_title } : {}),
            ...(element.axis_min !== undefined ? { axismin: String(element.axis_min) } : {}),
            ...(element.axis_max !== undefined ? { axismax: String(element.axis_max) } : {}),
            ...(majorUnitProp ? { majorunit: majorUnitProp } : {}),
            ...(refLineProp ? { referenceline: refLineProp } : {}),
            ...(element.trendline ? { trendline: element.trendline } : {}),
            ...(element.smooth ? { smooth: "true" } : {}),
            ...(element.markers ? { marker: "circle:5" } : {}),
          },
        })
        continue
      }
      const currentShapeNum = ++shapeIndex
      const shapePath = `${parent}/shape[${currentShapeNum}]`
      const lineValue =
        element.line === "none"
          ? "none"
          : element.line_width_pt !== undefined
            ? `${stripColor(element.line)}:${element.line_width_pt}`
            : stripColor(element.line)
      const roundRectAdj =
        element.geometry === "roundRect" ? roundRectAdjValue(element.width, element.height, element.corner_radius) : undefined
      if (element.paragraphs && element.paragraphs.length > 0) {
        const [firstPara, ...restParas] = element.paragraphs
        const firstRuns = firstPara!.runs
        const seedText = firstRuns ? firstRuns[0]!.text : firstPara!.text!
        const seedFont = (firstRuns ? firstRuns[0]!.font : undefined) ?? firstPara!.font ?? element.font
        const seedSize = (firstRuns ? firstRuns[0]!.font_size : undefined) ?? firstPara!.font_size ?? element.font_size
        const seedColor = (firstRuns ? firstRuns[0]!.color : undefined) ?? firstPara!.color ?? element.color
        const seedBold = (firstRuns ? firstRuns[0]!.bold : undefined) ?? firstPara!.bold ?? element.bold
        const seedItalic = (firstRuns ? firstRuns[0]!.italic : undefined) ?? firstPara!.italic ?? element.italic
        const firstList = firstPara!.list_style
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            ...base,
            geometry: element.geometry,
            ...(roundRectAdj ? { adj: roundRectAdj } : {}),
            ...(element.gradient
              ? { gradient: element.gradient }
              : { fill: element.fill === "none" ? "none" : stripColor(element.fill) }),
            line: lineValue,
            ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
            ...(element.kind === "shape" ? { opacity: String(element.opacity) } : {}),
            text: seedText,
            size: String(seedSize),
            color: stripColor(seedColor),
            bold: String(seedBold),
            ...(seedItalic !== undefined ? { italic: String(seedItalic) } : {}),
            align: firstPara!.align ?? element.align,
            valign: element.valign,
            ...(seedFont ? { font: seedFont } : {}),
            ...(firstList && firstList !== "none" ? { list: firstList === "numbered" ? "numbered" : "bullet" } : {}),
            ...(firstPara!.line_spacing !== undefined
              ? { lineSpacing: `${firstPara!.line_spacing}x` }
              : element.line_spacing !== undefined
                ? { lineSpacing: `${element.line_spacing}x` }
                : {}),
            ...(element.margin_cm !== undefined ? { margin: cm(element.margin_cm) } : {}),
            ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
            ...(element.shadow ? { shadow: "CBD5E1" } : {}),
          },
        })
        if (firstPara!.space_before_pt !== undefined || firstPara!.space_after_pt !== undefined) {
          commands.push({
            command: "set",
            path: `${shapePath}/p[1]`,
            props: {
              ...(firstPara!.space_before_pt !== undefined ? { spaceBefore: `${firstPara!.space_before_pt}pt` } : {}),
              ...(firstPara!.space_after_pt !== undefined ? { spaceAfter: `${firstPara!.space_after_pt}pt` } : {}),
            },
          })
        }
        if (firstRuns && firstRuns.length > 1) {
          for (const run of firstRuns.slice(1)) {
            commands.push({
              command: "add",
              parent: `${shapePath}/p[1]`,
              type: "run",
              props: {
                text: run.text,
                size: `${run.font_size ?? firstPara!.font_size ?? element.font_size}pt`,
                color: stripColor(run.color ?? firstPara!.color ?? element.color),
                bold: String(run.bold ?? firstPara!.bold ?? element.bold),
                ...(run.italic !== undefined ? { italic: String(run.italic) } : {}),
                ...((run.font ?? firstPara!.font ?? element.font) ? { font: (run.font ?? firstPara!.font ?? element.font)! } : {}),
              },
            })
          }
        }
        restParas.forEach((para, idx) => {
          const paraNum = idx + 2
          const paraRuns = para.runs
          const pText = paraRuns ? paraRuns[0]!.text : para.text!
          const pFont = (paraRuns ? paraRuns[0]!.font : undefined) ?? para.font ?? element.font
          const pSize = (paraRuns ? paraRuns[0]!.font_size : undefined) ?? para.font_size ?? element.font_size
          const pColor = (paraRuns ? paraRuns[0]!.color : undefined) ?? para.color ?? element.color
          const pBold = (paraRuns ? paraRuns[0]!.bold : undefined) ?? para.bold ?? element.bold
          const pItalic = (paraRuns ? paraRuns[0]!.italic : undefined) ?? para.italic ?? element.italic
          const pList = para.list_style
          const pLineSpacing = para.line_spacing ?? element.line_spacing
          commands.push({
            command: "add",
            parent: shapePath,
            type: "paragraph",
            props: {
              text: pText,
              size: `${pSize}pt`,
              color: stripColor(pColor),
              bold: String(pBold),
              ...(pItalic !== undefined ? { italic: String(pItalic) } : {}),
              align: para.align ?? element.align,
              ...(pFont ? { font: pFont } : {}),
              ...(pList && pList !== "none" ? { list: pList === "numbered" ? "numbered" : "bullet" } : {}),
              ...(pLineSpacing !== undefined ? { lineSpacing: `${pLineSpacing}x` } : {}),
              ...(para.space_before_pt !== undefined ? { spaceBefore: `${para.space_before_pt}pt` } : {}),
              ...(para.space_after_pt !== undefined ? { spaceAfter: `${para.space_after_pt}pt` } : {}),
            },
          })
          if (paraRuns && paraRuns.length > 1) {
            for (const run of paraRuns.slice(1)) {
              commands.push({
                command: "add",
                parent: `${shapePath}/p[${paraNum}]`,
                type: "run",
                props: {
                  text: run.text,
                  size: `${run.font_size ?? para.font_size ?? element.font_size}pt`,
                  color: stripColor(run.color ?? para.color ?? element.color),
                  bold: String(run.bold ?? para.bold ?? element.bold),
                  ...(run.italic !== undefined ? { italic: String(run.italic) } : {}),
                  ...((run.font ?? para.font ?? element.font) ? { font: (run.font ?? para.font ?? element.font)! } : {}),
                },
              })
            }
          }
        })
        continue
      }
      commands.push({
        command: "add",
        parent,
        type: "shape",
        props: {
          ...base,
          geometry: element.geometry,
          ...(roundRectAdj ? { adj: roundRectAdj } : {}),
          ...(element.gradient
            ? { gradient: element.gradient }
            : { fill: element.fill === "none" ? "none" : stripColor(element.fill) }),
          line: lineValue,
          ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
          ...(element.kind === "shape" ? { opacity: String(element.opacity) } : {}),
          ...(element.text ? { text: element.text } : {}),
          size: String(element.font_size),
          color: stripColor(element.color),
          bold: String(element.bold),
          ...(element.italic !== undefined ? { italic: String(element.italic) } : {}),
          align: element.align,
          valign: element.valign,
          ...(element.font ? { font: element.font } : {}),
          ...(element.list_style ? { list: element.list_style === "numbered" ? "numbered" : "bullet" } : {}),
          ...(element.line_spacing !== undefined ? { lineSpacing: `${element.line_spacing}x` } : {}),
          ...(element.margin_cm !== undefined ? { margin: cm(element.margin_cm) } : {}),
          ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
          ...(element.shadow ? { shadow: "CBD5E1" } : {}),
        },
      })
    }
    if (input.footer && !(input.footer.skip_first_slide && slideIndex === 0)) {
      const footerColor = stripColor(input.footer.color ?? "#64748B")
      const footerFont = input.theme?.body_font_ea ?? input.theme?.body_font ?? "Arial"
      commands.push({
        command: "add",
        parent,
        type: "shape",
        props: {
          x: "1.5cm",
          y: "17.95cm",
          width: "30.867cm",
          height: "0.03cm",
          geometry: "rect",
          fill: "E2E8F0",
          line: "none",
        },
      })
      if (input.footer.text) {
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            x: "1.5cm",
            y: "18.12cm",
            width: "24cm",
            height: "0.7cm",
            geometry: "rect",
            fill: "none",
            line: "none",
            text: input.footer.text,
            font: footerFont,
            size: "9.5",
            color: footerColor,
            align: "left",
            valign: "middle",
          },
        })
      }
      if (input.footer.page_numbers) {
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            x: "27.5cm",
            y: "18.12cm",
            width: "4.867cm",
            height: "0.7cm",
            geometry: "rect",
            fill: "none",
            line: "none",
            text: `${slideIndex + 1} / ${input.slides.length}`,
            font: footerFont,
            size: "9.5",
            color: footerColor,
            align: "right",
            valign: "middle",
          },
        })
      }
    }
  }
  return commands
}

const WorkArtifactErrorData = z.object({ message: z.string(), evidence: z.unknown() })

function workArtifactErrorMessage(label: string, evidence: unknown): string {
  const detail = JSON.stringify(evidence ?? null)
  return `${label}: ${detail.length > 4096 ? `${detail.slice(0, 4096)}…` : detail}`
}

export class WorkArtifactRuntimeError extends NamedError.create("WorkArtifactRuntimeError", WorkArtifactErrorData) {
  constructor(label: string, evidence: Readonly<Record<string, unknown>>, cause?: unknown) {
    super({ message: workArtifactErrorMessage(label, evidence), evidence }, { cause })
  }
}

export function parseWorkArtifactRuntimeJson(stdout: Uint8Array, label: string): Record<string, unknown> {
  if (stdout.length > 2 * 1024 * 1024) throw new Error(`${label} returned excessive JSON output`)
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(stdout).toString("utf8"))
  } catch (error) {
    throw new Error(`${label} returned invalid JSON`, { cause: error })
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} returned a non-object`)
  const record = value as Record<string, unknown>
  if (record.success !== true) throw new WorkArtifactRuntimeError(`${label} did not report success`, record)
  return record
}

function parseJsonResult(result: Process.Result, label: string): Record<string, unknown> {
  return parseWorkArtifactRuntimeJson(result.stdout, label)
}

export class WorkArtifactBatchError extends NamedError.create("WorkArtifactBatchError", WorkArtifactErrorData) {
  constructor(evidence: unknown) {
    super({
      message: workArtifactErrorMessage("OfficeCLI batch did not complete the entire authoring plan", evidence),
      evidence: evidence ?? null,
    })
  }
}

export function assertCompleteWorkArtifactBatch(result: Record<string, unknown>, expectedCommands: number): void {
  const parsed = z
    .object({
      results: z.array(z.object({ index: z.number().int(), success: z.boolean() })),
      summary: z.object({
        total: z.number().int(),
        executed: z.number().int(),
        succeeded: z.number().int(),
        failed: z.number().int(),
        skipped: z.number().int(),
      }),
    })
    .safeParse(result.data)
  if (!parsed.success) throw new WorkArtifactBatchError(result.data)
  const { results, summary } = parsed.data
  if (
    summary.total !== expectedCommands ||
    summary.executed !== expectedCommands ||
    summary.succeeded !== expectedCommands ||
    summary.failed !== 0 ||
    summary.skipped !== 0 ||
    results.length !== expectedCommands ||
    results.some((result, index) => result.index !== index || result.success !== true)
  )
    throw new WorkArtifactBatchError(result.data)
}

function workArtifactRuntimeIssueError(result: Record<string, unknown>, label: string): Error {
  return new WorkArtifactRuntimeError(`${label} reported Office issues`, { report: result.data ?? null })
}

export function assertZeroWorkArtifactRuntimeIssueCount(result: Record<string, unknown>, label: string): void {
  const data = result.data
  if (!data || typeof data !== "object" || Array.isArray(data) || (data as Record<string, unknown>).count !== 0)
    throw workArtifactRuntimeIssueError(result, label)
}

// The pinned OfficeCLI DocumentIssue protocol uses Error=0, Warning=1, Info=2.
// Information remains visible in the original Tool result for editorial review.
const WorkArtifactRuntimeIssueReport = z
  .object({
    count: z.number().int().nonnegative(),
    issues: z.array(z.object({ severity: z.union([z.literal(0), z.literal(1), z.literal(2)]) }).passthrough()),
  })
  .passthrough()

export function assertWorkArtifactRuntimeIssues(result: Record<string, unknown>, label: string) {
  const parsed = WorkArtifactRuntimeIssueReport.safeParse(result.data)
  if (
    !parsed.success ||
    parsed.data.count !== parsed.data.issues.length ||
    parsed.data.issues.some((issue) => issue.severity !== 2)
  )
    throw workArtifactRuntimeIssueError(result, label)
  return parsed.data
}

function presentationNotesText(text: string | undefined): string {
  return text?.replace(/\r\n?/g, "\n") ?? ""
}

function presentationRunner(
  input: {
    executionAuthority: SessionExecutionAuthority
    abort: AbortSignal
    dependencies?: WorkArtifactPresentationDependencies
  },
  directory: string,
  deadline: number,
  limits: { outputBytes: number; wallClockMs: number },
) {
  let bytes = 0
  return {
    get bytes() { return bytes },
    async run(args: string[]) {
      const maxOutputBytes = limits.outputBytes - bytes
      if (maxOutputBytes < 1) throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
      const result = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runOfficeCli({
        executionAuthority: input.executionAuthority,
        args,
        cwd: directory,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxOutputBytes,
      })
      bytes += result.stdout.byteLength + result.stderr.byteLength
      if (bytes > limits.outputBytes) throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
      return result
    },
  }
}

const presentationNotesPath = /^\/slide\[([1-9][0-9]*)\]\/notes$/

const PresentationCell = z.object({ type: z.literal("tc"), path: z.string(), text: officeXmlText({ allowSoftBreak: true }) })
const PresentationNote = z.object({
  path: z.string().regex(presentationNotesPath),
  type: z.literal("notes"),
  text: officeXmlText().max(PRESENTATION_NOTES_MAX_CHARACTERS),
})

// The depth-two root ends at table rows. Join the native cell texts by
// address without loading raw formatting XML for every run on every slide.
function populatePresentationRows(content: Record<string, unknown>, cells: Map<string, z.infer<typeof PresentationCell>>) {
  const roots = z.object({ results: z.array(z.unknown()) }).parse(content.data).results
  function visit(node: unknown) {
    if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) return
    if ("type" in node && node.type === "tr") {
      const { path, childCount } = z.object({ path: z.string(), childCount: z.number().int().nonnegative() }).parse(node)
      if (childCount > cells.size) throw new Error(`OfficeCLI returned incomplete table row ${path}`)
      node.children = Array.from({ length: childCount }, (_, index) => {
        const address = `${path}/tc[${index + 1}]`
        const cell = cells.get(address)
        if (!cell) throw new Error(`OfficeCLI omitted table cell ${address}`)
        cells.delete(address)
        return cell
      })
      return
    }
    node.children.forEach(visit)
  }
  roots.forEach(visit)
  if (cells.size) throw new Error("OfficeCLI returned cells outside the presentation table inventory")
}

async function readPresentationText(
  run: (args: string[]) => Promise<Process.Result>,
  sourcePath: string,
  slideCount: number,
  content?: Record<string, unknown>,
) {
  const selector = content ? "notes,tc" : "notes"
  const native = parseJsonResult(await run(["query", sourcePath, selector, "--json"]), "OfficeCLI presentation text")
  const { data } = z.object({
    data: z.object({
      matches: z.number().int().nonnegative(),
      results: z.array(z.discriminatedUnion("type", [PresentationNote, PresentationCell])),
    }),
  }).parse(native)
  if (data.matches !== data.results.length)
    throw new Error("OfficeCLI presentation text returned an incomplete inventory")
  const cells = new Map<string, z.infer<typeof PresentationCell>>()
  const notes = Array<string>(slideCount).fill("")
  const seen = new Set<number>()
  for (const result of data.results) {
    if (result.type === "tc") {
      if (!content || cells.has(result.path)) throw new Error(`OfficeCLI returned unexpected table cell ${result.path}`)
      cells.set(result.path, result)
      continue
    }
    const index = Number(result.path.match(presentationNotesPath)![1]) - 1
    if (index >= slideCount || seen.has(index))
      throw new Error("OfficeCLI presentation notes returned an invalid slide inventory")
    seen.add(index)
    notes[index] = result.text
  }
  if (content) populatePresentationRows(content, cells)
  return notes
}

export async function authorWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
}): Promise<{ reference: AttachmentStore.Reference; slideTitles: string[] }> {
  const operationStartedAt = performance.now()
  const parsed = AuthorWorkArtifactInput.parse(input.raw)
  const dependencies = input.dependencies ?? defaultWorkArtifactPresentationDependencies
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const currentProjectID = projectID(input.extra)
  const deadline = operationStartedAt + limits.wallClockMs
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const runner = presentationRunner(input, directory, deadline, limits)
      const run = runner.run
      await dependencies.officeCliPath()
      const outputPath = path.join(directory, parsed.filename)
      const created = await run(["create", outputPath, "--type", "pptx", "--locale", parsed.locale, "--json"])
      parseJsonResult(created, "OfficeCLI create")
      const batchPath = path.join(directory, "authoring.json")
      const commands = await authorCommands(parsed, directory, currentProjectID)
      await fs.writeFile(batchPath, JSON.stringify(commands), {
        flag: "wx",
        mode: 0o600,
      })
      const batched = await run(["batch", outputPath, "--input", batchPath, "--stop-on-error", "--json"])
      assertCompleteWorkArtifactBatch(parseJsonResult(batched, "OfficeCLI batch"), commands.length)
      if (parsed.slides.some((slide) => slide.notes !== undefined)) {
        const notes = await readPresentationText(run, outputPath, parsed.slides.length)
        if (notes.some((note, index) => note !== presentationNotesText(parsed.slides[index]!.notes)))
          throw new Error("OfficeCLI presentation notes do not match the authored slide notes")
      }
      const bytes = await readBoundedFile(outputPath, MAX_PRESENTATION_BYTES, "authored presentation")
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      if (bytes.byteLength > MAX_PRESENTATION_BYTES) {
        throw new Error(`authored presentation exceeds ${MAX_PRESENTATION_BYTES} bytes`)
      }
      const remainingMs = requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      await inspectPptxPackage(bytes, { abort: input.abort, timeoutMs: remainingMs })
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const reference = await AttachmentStore.write(currentProjectID, bytes, PPTX_MIME, parsed.filename)
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        reference,
        slideTitles: parsed.slides.map((slide) => slide.title),
      }
    },
  )
}

type PptxInspection = {
  slideCount: number
  entryCount: number
  uncompressedBytes: number
}

function isSupportedCreatedPptxPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "ppt/presentation.xml" ||
    name === "ppt/_rels/presentation.xml.rels" ||
    name === "ppt/tableStyles.xml" ||
    /^ppt\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/slideMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideMasters\/_rels\/slideMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slideLayouts\/slideLayout[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slideLayouts\/_rels\/slideLayout[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/slides\/slide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/_rels\/slide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesSlides\/notesSlide[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesSlides\/_rels\/notesSlide[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/notesMaster[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/notesMasters\/_rels\/notesMaster[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/notesMasters\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^ppt\/slides\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^ppt\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
    /^ppt\/media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name)
  )
}

function isSupportedCreatedWorkbookPart(name: string): boolean {
  return (
    name === "[Content_Types].xml" ||
    name === "_rels/.rels" ||
    /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
    name === "xl/workbook.xml" ||
    name === "xl/_rels/workbook.xml.rels" ||
    name === "xl/styles.xml" ||
    name === "xl/sharedStrings.xml" ||
    name === "xl/calcChain.xml" ||
    /^xl\/metadata[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/drawing[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/drawings\/_rels\/drawing[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/(?:drawings\/)?charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
    /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/.test(name) ||
    /^xl\/worksheets\/_rels\/sheet[1-9][0-9]*\.xml\.rels$/.test(name)
  )
}

type ReadableZipEntry = {
  filename: string
  encrypted?: boolean
  uncompressedSize: number
  getData?: (writer: { writable: WritableStream<Uint8Array> }) => Promise<unknown>
}

async function readZipEntryBounded(input: {
  entry: ReadableZipEntry
  name: string
  entryLimit: number
  addExpandedBytes: (bytes: number) => void
}): Promise<Buffer> {
  if (!input.entry.getData) throw new Error(`ZIP entry cannot be read: ${input.name}`)
  const chunks: Buffer[] = []
  let entryBytes = 0
  await input.entry.getData({
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        entryBytes += chunk.byteLength
        if (entryBytes > input.entryLimit)
          throw new Error(`part ${input.name} exceeds ${input.entryLimit} actual bytes`)
        input.addExpandedBytes(chunk.byteLength)
        chunks.push(Buffer.from(chunk))
      },
    }),
  })
  return Buffer.concat(chunks, entryBytes)
}

async function inspectEmbeddedWorkbook(bytes: Buffer, addExpandedBytes: (bytes: number) => void): Promise<void> {
  const reader = new ZipReader(new Uint8ArrayReader(Uint8Array.from(bytes)))
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`embedded workbook entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalized = new Set<string>()
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((part) => part === "." || part === "..")
      ) {
        throw new Error(`embedded workbook contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name) || normalized.has(name.toLowerCase()))
        throw new Error(`embedded workbook contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      normalized.add(name.toLowerCase())
      if (entry.encrypted) throw new Error(`embedded workbook contains an encrypted ZIP entry: ${name}`)
      if (!isSupportedCreatedWorkbookPart(name))
        throw new Error(`embedded workbook contains an unsupported create-only OOXML part: ${name}`)
      const data = await readZipEntryBounded({
        entry,
        name: `embedded workbook/${name}`,
        entryLimit: MAX_XML_PART_BYTES,
        addExpandedBytes,
      })
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
      if (/<!DOCTYPE|<!ENTITY/i.test(text))
        throw new Error(`embedded workbook contains a document type or entity declaration: ${name}`)
      if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
        throw new Error(`embedded workbook contains an external package relationship: ${name}`)
      }
      if (/macroEnabled|vbaProject|activeX|oleObject/i.test(text)) {
        throw new Error(`embedded workbook declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
      }
    }
    for (const required of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"]) {
      if (!names.has(required)) throw new Error(`embedded workbook is missing required package entry: ${required}`)
    }
  } finally {
    await reader.close()
  }
}

type OfficePackageInspection = { unitCount: number; entryCount: number; uncompressedBytes: number }

export async function inspectOfficePackageUnsafe(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
): Promise<OfficePackageInspection> {
  if (bytes.byteLength > MAX_PRESENTATION_BYTES)
    throw new Error(`Office package exceeds ${MAX_PRESENTATION_BYTES} bytes`)
  // Copy into a zero-offset Uint8Array because Buffer instances may expose a
  // pooled backing ArrayBuffer that contains unrelated bytes outside the view.
  const reader = new ZipReader(new Uint8ArrayReader(Uint8Array.from(bytes)))
  try {
    const entries = await reader.getEntries()
    if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Office package entry count ${entries.length} is outside the supported range`)
    }
    const names = new Set<string>()
    const normalizedNames = new Set<string>()
    let uncompressedBytes = 0
    for (const entry of entries) {
      const name = entry.filename
      if (
        !name ||
        name.includes("\\") ||
        name.startsWith("/") ||
        name.split("/").some((segment) => segment === "." || segment === "..")
      ) {
        throw new Error(`Office package contains an unsafe ZIP entry: ${JSON.stringify(name)}`)
      }
      if (names.has(name)) throw new Error(`Office package contains a duplicate ZIP entry: ${name}`)
      names.add(name)
      const normalizedName = name.toLowerCase()
      if (normalizedNames.has(normalizedName)) {
        throw new Error(`Office package contains a case-insensitive duplicate ZIP entry: ${name}`)
      }
      normalizedNames.add(normalizedName)
      if (entry.encrypted) throw new Error(`Office package contains an encrypted ZIP entry: ${name}`)
      const supportedPart =
        format === "pptx"
          ? isSupportedCreatedPptxPart(name)
          : format === "xlsx"
            ? isSupportedCreatedWorkbookPart(name)
            : name === "[Content_Types].xml" ||
              name === "_rels/.rels" ||
              /^docProps\/(?:app|core|custom)\.xml$/.test(name) ||
              /^word\/(?:document|styles|settings|fontTable|webSettings|numbering|footnotes)\.xml$/.test(name) ||
              /^word\/(?:header|footer)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/_rels\/(?:(?:header|footer)[1-9][0-9]*|footnotes)\.xml\.rels$/.test(name) ||
              /^word\/theme\/theme[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/(?:chart|style|colors)[1-9][0-9]*\.xml$/.test(name) ||
              /^word\/charts\/_rels\/chart[1-9][0-9]*\.xml\.rels$/.test(name) ||
              /^word\/embeddings\/[A-Za-z0-9][A-Za-z0-9._-]*\.xlsx$/i.test(name) ||
              /^(?:word\/)?media\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp)$/i.test(name) ||
              name === "word/_rels/document.xml.rels"
      if (!supportedPart) {
        throw new Error(`Office package contains an unsupported create-only OOXML part: ${name}`)
      }
      if (entry.uncompressedSize > MAX_UNCOMPRESSED_BYTES - uncompressedBytes) {
        throw new Error(`Office package uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
      }
      const entryLimit = /\.(xml|rels)$/i.test(name)
        ? MAX_XML_PART_BYTES
        : /^(?:ppt\/|word\/)?media\//.test(name)
          ? MAX_IMAGE_BYTES
          : MAX_UNCOMPRESSED_BYTES
      const addExpandedBytes = (count: number) => {
        uncompressedBytes += count
        if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new Error(`Office package actual uncompressed content exceeds ${MAX_UNCOMPRESSED_BYTES} bytes`)
        }
      }
      const data = await readZipEntryBounded({ entry, name: `Office package/${name}`, entryLimit, addExpandedBytes })
      if (/\.(xml|rels)$/i.test(name)) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
        if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
          throw new Error(`Office package contains a document type or entity declaration: ${name}`)
        }
        if (/\.rels$/i.test(name) && /TargetMode\s*=\s*["']External["']/i.test(text)) {
          throw new Error(`Office package contains an external package relationship: ${name}`)
        }
        if (
          (name === "[Content_Types].xml" || /\.rels$/i.test(name)) &&
          /macroEnabled|vbaProject|activeX|oleObject/i.test(text)
        ) {
          throw new Error(`Office package declares unsupported executable, macro, OLE, or ActiveX content: ${name}`)
        }
      }
      if (/^(?:ppt\/|word\/)?media\//.test(name)) {
        await assertSafeImageBytes(data, `Office package media part ${name}`)
      }
      if (/^(?:ppt|word)\/embeddings\/.+\.xlsx$/i.test(name)) {
        await inspectEmbeddedWorkbook(data, addExpandedBytes)
      }
    }
    for (const required of [
      "[Content_Types].xml",
      "_rels/.rels",
      format === "pptx" ? "ppt/presentation.xml" : format === "docx" ? "word/document.xml" : "xl/workbook.xml",
    ]) {
      if (!names.has(required)) throw new Error(`Office package is missing required package entry: ${required}`)
    }
    const unitCount =
      format === "docx"
        ? 1
        : [...names].filter((name) =>
            (format === "pptx"
              ? /^ppt\/slides\/slide[1-9][0-9]*\.xml$/
              : /^xl\/worksheets\/sheet[1-9][0-9]*\.xml$/
            ).test(name),
          ).length
    if (unitCount === 0 || unitCount > OFFICE_PRESENTATION_PROFILE_LIMITS.pagesOrFrames) {
      throw new Error(`Office package unit count ${unitCount} is unsupported`)
    }
    return { unitCount, entryCount: entries.length, uncompressedBytes }
  } finally {
    await reader.close()
  }
}

export async function inspectPptxPackage(
  bytes: Buffer,
  options: { abort?: AbortSignal; timeoutMs?: number } = {},
): Promise<PptxInspection> {
  const { unitCount, ...inspection } = await inspectOfficePackage(bytes, "pptx", options)
  return { ...inspection, slideCount: unitCount }
}

export async function inspectOfficePackage(
  bytes: Buffer,
  format: "pptx" | "docx" | "xlsx",
  options: { abort?: AbortSignal; timeoutMs?: number } = {},
): Promise<OfficePackageInspection> {
  const timeoutMs = Math.min(
    options.timeoutMs ?? OFFICE_PRESENTATION_PROFILE_LIMITS.parserWallClockMs,
    OFFICE_PRESENTATION_PROFILE_LIMITS.parserWallClockMs,
  )
  if (options.abort?.aborted) throw new Error("Work Artifact Office package inspection was cancelled")
  const command = isCompiledBinaryRuntime()
    ? [process.execPath]
    : [process.execPath, fileURLToPath(new URL("./presentation-inspector-process.ts", import.meta.url))]
  const result = await Process.runHost(command, {
    abort: options.abort,
    env: { OPENCORVUS_INTERNAL_WORK_ARTIFACT_INSPECTOR: "1", OPENCORVUS_INTERNAL_WORK_ARTIFACT_FORMAT: format },
    timeoutMs,
    maxOutputBytes: 1024 * 1024,
    input: (async function* () {
      yield bytes
    })(),
  }).catch((error) => {
    if (error instanceof Error && error.message.includes(`timed out after ${timeoutMs}ms`)) {
      throw new Error(`Work Artifact Office package inspection exceeded ${timeoutMs}ms`, { cause: error })
    }
    throw error
  })
  const response = z
    .object({
      ok: z.boolean(),
      value: z.object({ unitCount: z.number(), entryCount: z.number(), uncompressedBytes: z.number() }).optional(),
      error: z.string().optional(),
    })
    .parse(JSON.parse(result.stdout.toString("utf8")))
  if (!response.ok || !response.value) throw new Error(response.error ?? "Office package inspection failed")
  return response.value
}

export async function inspectWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
}): Promise<{ source: AttachmentStore.Reference; inspection: PptxInspection; content: Record<string, unknown>; notes: string[] }> {
  const startedAt = performance.now()
  const parsed = PresentationSourceInput.parse(input.raw)
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = startedAt + limits.wallClockMs
  const currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: OFFICE_PRESENTATION_PROFILE_LIMITS.inputBytes,
  })
  const inspection = await inspectPptxPackage(snapshot.bytes, {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  const inspected = await withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const sourcePath = path.join(directory, "candidate.pptx")
      await fs.writeFile(sourcePath, snapshot.bytes, { flag: "wx", mode: 0o600 })
      const runner = presentationRunner(input, directory, deadline, limits)
      const content = parseJsonResult(
        await runner.run(["get", sourcePath, "/", "--depth", "2", "--json"]),
        "OfficeCLI presentation content inspection",
      )
      const notes = await readPresentationText(runner.run, sourcePath, inspection.slideCount, content)
      return { content, notes }
    },
  )
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  return {
    source: snapshot.reference,
    inspection,
    ...inspected,
  }
}

async function createValidationReceipt(input: {
  projectID: string
  sourceUrl: string
  sourceSha: string
  runtime: WorkArtifactPresentationRuntimeIdentity
  renders: z.output<typeof RenderReference>[]
  resourceUsage: WorkArtifactValidationReceiptPayload["resource_usage"]
}): Promise<WorkArtifactValidationReceipt> {
  const payload = ValidationReceiptPayload.parse({
    schema_version: 1,
    profile: "office.presentation@1",
    source_url: input.sourceUrl,
    source_sha: input.sourceSha,
    runtime: {
      id: input.runtime.id,
      version: input.runtime.version,
      lock_revision: input.runtime.lockRevision,
      package_sha: input.runtime.packageSha,
    },
    resource_usage: input.resourceUsage,
    renders: input.renders.map((render) => ({ slide: render.slide, sha: render.sha, url: render.url })),
  })
  const bytes = Buffer.from(JSON.stringify(payload), "utf8")
  const reference = await AttachmentStore.write(
    input.projectID,
    bytes,
    WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    "work-artifact-validation-receipt.json",
  )
  return { reference, payload }
}

export async function validateWorkArtifactPresentation(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
  deadline?: number
}): Promise<{
  source: AttachmentStore.Reference
  inspection: PptxInspection
  validation: Record<string, unknown>
  issues: Record<string, unknown>
  notes: string[]
  renders: z.output<typeof RenderReference>[]
  resourceUsage: WorkArtifactValidationReceiptPayload["resource_usage"]
  receipt: WorkArtifactValidationReceipt
}> {
  const operationStartedAt = performance.now()
  const parsed = PresentationSourceInput.parse(input.raw)
  const dependencies = input.dependencies ?? defaultWorkArtifactPresentationDependencies
  const operationLimits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const operationDeadline = input.deadline ?? operationStartedAt + operationLimits.wallClockMs
  const currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: operationLimits.inputBytes,
  })
  const { reference: source, bytes: sourceBytes } = snapshot
  const inspectionBudgetMs = Math.floor(operationDeadline - performance.now())
  if (inspectionBudgetMs <= 0) throw new Error(`Work Artifact operation exceeded ${operationLimits.wallClockMs}ms`)
  const inspection = await inspectPptxPackage(sourceBytes, {
    abort: input.abort,
    timeoutMs: inspectionBudgetMs,
  })
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const startedAt = operationStartedAt
      const limits = operationLimits
      const deadline = operationDeadline
      let renderBytes = 0
      await dependencies.officeCliPath()
      const sourcePath = path.join(directory, source.filename ?? "presentation.pptx")
      await fs.writeFile(sourcePath, sourceBytes, { flag: "wx", mode: 0o600 })
      const runner = presentationRunner(input, directory, deadline, limits)
      const run = runner.run
      const validation = parseJsonResult(await run(["validate", sourcePath, "--json"]), "OfficeCLI validate")
      assertZeroWorkArtifactRuntimeIssueCount(validation, "OfficeCLI validation")
      const issues = parseJsonResult(await run(["view", sourcePath, "issues", "--json"]), "OfficeCLI issues")
      assertWorkArtifactRuntimeIssues(issues, "OfficeCLI issue inspection")
      const notes = await readPresentationText(run, sourcePath, inspection.slideCount)
      const html = await run(["view", sourcePath, "html"])
      const rendered = await renderOfficeHtml({
        html: html.stdout.toString("utf8"),
        format: "pptx",
        directory,
        executionAuthority: input.executionAuthority,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxBytes: limits.outputBytes - runner.bytes,
        maxUnits: limits.pagesOrFrames,
      })
      if (rendered.renders.length !== inspection.slideCount)
        throw new Error("Office render does not cover every presentation slide")
      const renders: z.output<typeof RenderReference>[] = []
      for (const [index, render] of rendered.renders.entries()) {
        const slide = index + 1
        const bytes = await readBoundedFile(
          path.join(directory, render.name),
          limits.outputBytes - runner.bytes - renderBytes,
          "Office rendered slide",
        )
        requireOperationBudget(deadline, limits.wallClockMs, input.abort)
        renderBytes += bytes.byteLength
        if (runner.bytes + renderBytes > limits.outputBytes) {
          throw new Error(`Work Artifact operation output exceeded ${limits.outputBytes} bytes`)
        }
        await assertWorkArtifactRenderPng(bytes, `OfficeCLI rendered slide ${slide}`)
        const reference = await AttachmentStore.write(currentProjectID, bytes, "image/png", `slide-${slide}.png`)
        requireOperationBudget(deadline, limits.wallClockMs, input.abort)
        renders.push(RenderReference.parse({ slide, ...reference }))
      }
      const runtime = await dependencies.runtimeIdentity()
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      const resourceUsage = {
        input_bytes: sourceBytes.byteLength,
        runtime_output_bytes: runner.bytes,
        render_bytes: renderBytes,
        wall_clock_ms: Math.max(1, Math.ceil(performance.now() - startedAt)),
      }
      const receipt = await createValidationReceipt({
        projectID: currentProjectID,
        sourceUrl: source.url,
        sourceSha: source.sha,
        runtime,
        renders,
        resourceUsage,
      })
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        source,
        inspection,
        validation,
        issues,
        notes,
        renders,
        resourceUsage,
        receipt,
      }
    },
  )
}

async function requireValidationReceipt(input: {
  projectID: string
  url: string
  sha: string
}): Promise<WorkArtifactValidationReceipt> {
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: input.projectID,
    url: input.url,
    mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    maxBytes: MAX_RECEIPT_BYTES,
  })
  const { reference, bytes } = snapshot
  if (reference.sha !== input.sha) throw new Error("validation receipt attachment digest mismatch")
  const payload = ValidationReceiptPayload.parse(JSON.parse(bytes.toString("utf8")))
  return { reference, payload }
}

export async function prepareWorkArtifactPresentationDeliverable(input: {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
  deadline?: number
}): Promise<{
  parsed: z.output<typeof DeliverWorkArtifactInput>
  source: AttachmentStore.Reference
  renders: AttachmentStore.Reference[]
  receipt: WorkArtifactValidationReceipt
  priorReceiptPayload: WorkArtifactValidationReceiptPayload
  notes: string[]
}> {
  const startedAt = performance.now()
  const parsed = DeliverWorkArtifactInput.parse(input.raw)
  const limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? startedAt + limits.wallClockMs
  const currentProjectID = projectID(input.extra)
  const receipt = await requireValidationReceipt({
    projectID: currentProjectID,
    url: parsed.validation_receipt_url,
    sha: parsed.validation_receipt_sha,
  })
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: PPTX_MIME,
    maxBytes: limits.inputBytes,
  })
  const { reference: source, bytes } = snapshot
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const digest = createHash("sha256").update(bytes).digest("hex")
  if (
    source.url !== receipt.payload.source_url ||
    source.sha !== receipt.payload.source_sha ||
    digest !== receipt.payload.source_sha
  ) {
    throw new Error("PPTX digest does not match the validation receipt candidate")
  }
  const inspection = await inspectPptxPackage(bytes, {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  if (inspection.slideCount !== parsed.slides.length) {
    throw new Error(
      `PPTX has ${inspection.slideCount} slides but delivery supplied ${parsed.slides.length} slide records`,
    )
  }
  const runtime = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runtimeIdentity()
  if (
    receipt.payload.profile !== parsed.profile ||
    receipt.payload.runtime.id !== runtime.id ||
    receipt.payload.runtime.version !== runtime.version ||
    receipt.payload.runtime.lock_revision !== runtime.lockRevision ||
    receipt.payload.runtime.package_sha !== runtime.packageSha
  ) {
    throw new Error("validation receipt does not bind the current qualified Work Artifact runtime")
  }
  if (
    receipt.payload.renders.length !== parsed.slides.length ||
    receipt.payload.renders.some((render, index) => render.slide !== index + 1)
  ) {
    throw new Error("validation receipt renders do not bind the complete reviewed presentation")
  }
  const validated = await validateWorkArtifactPresentation({
    raw: { profile: "office.presentation@1", source_url: source.url },
    executionAuthority: input.executionAuthority,
    abort: input.abort,
    extra: input.extra,
    dependencies: input.dependencies,
    deadline,
  })
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  if (validated.source.sha !== source.sha || validated.inspection.slideCount !== inspection.slideCount) {
    throw new Error("final OfficeCLI validation did not bind to the requested PPTX candidate")
  }
  const renders = await Promise.all(
    validated.renders.map((render) =>
      AttachmentStore.requireReference({
        projectID: currentProjectID,
        url: render.url,
        mime: "image/png",
      }),
    ),
  )
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  for (const priorRender of receipt.payload.renders) {
    const reference = await AttachmentStore.requireReference({
      projectID: currentProjectID,
      url: priorRender.url,
      mime: "image/png",
    })
    if (reference.sha !== priorRender.sha)
      throw new Error(`validation receipt render digest mismatch for slide ${priorRender.slide}`)
    requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  }
  return {
    parsed,
    source,
    renders: reviewedWorkArtifactRenders(receipt.payload.renders, renders),
    receipt: validated.receipt,
    priorReceiptPayload: receipt.payload,
    notes: validated.notes,
  }
}
