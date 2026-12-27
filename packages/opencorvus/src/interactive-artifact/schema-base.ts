import z from "zod"
import { isoDateTimeSchema } from "@opencorvus-ai/util/iso-date-time"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH, INTERACTIVE_TABLE_LIMITS } from "@opencorvus-ai/util/interactive-artifact-limits"
import { CANDLESTICK_MAX_TIME } from "@opencorvus-ai/util/candlestick-series"

const INTERACTIVE_ARTIFACT_SCHEMA_VERSION = "1" as const
const INTERACTIVE_ARTIFACT_MIN_HEIGHT = 180
const INTERACTIVE_ARTIFACT_MAX_HEIGHT = 720
export const PRESENTATION_NOTES_MAX_CHARACTERS = 50_000

export const JsonScalar = z.union([z.string(), z.number().finite(), z.boolean(), z.null()])

const MAX_JSON_DEPTH = 64

function validateFiniteJsonValue(root: unknown, ctx: z.RefinementCtx) {
  type Frame = { value: unknown; path: (string | number)[]; leaving?: boolean }
  const stack: Frame[] = [{ value: root, path: [] }]
  const ancestors = new Set<object>()
  while (stack.length) {
    const { value, path, leaving } = stack.pop()!
    const issue = (message: string) => ctx.addIssue({ code: "custom", path, message, continue: false })
    if (path.length > MAX_JSON_DEPTH) return issue(`JSON depth exceeds ${MAX_JSON_DEPTH}`)
    if (!path.length && (!value || typeof value !== "object" || Array.isArray(value))) {
      return issue("JSON objects must be plain objects")
    }
    if (value === null || typeof value === "boolean" || typeof value === "string") continue
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return issue("JSON numbers must be finite")
      continue
    }
    if (typeof value !== "object") {
      return issue("JSON values must be string, finite number, boolean, null, array, or plain object")
    }
    if (leaving) {
      ancestors.delete(value)
      continue
    }
    if (ancestors.has(value)) return issue("JSON values must not contain circular references")
    ancestors.add(value)
    stack.push({ value, path, leaving: true })
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], path: [...path, i] })
    } else {
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) return issue("JSON objects must be plain objects")
      for (const [key, entry] of Object.entries(value)) stack.push({ value: entry, path: [...path, key] })
    }
  }
}

// Validate the original own keys, including "__proto__", before projection.
// Unknown preserves the record verbatim and the metadata describes its wire shape.
export const JsonObject = z.unknown().superRefine(validateFiniteJsonValue)
  .meta({ type: "object", additionalProperties: {} }) as z.ZodType<Record<string, unknown>>
export const Sha256Digest = z.string().regex(/^[a-f0-9]{64}$/)
export const StableID = z.string().trim().min(1).max(80)
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export const IsoDateTime = isoDateTimeSchema({ offset: true })

// MIME means Multipurpose Internet Mail Extensions; it declares the stored attachment media type.
export const InteractiveArtifactAttachment = z
  .object({
    sha: Sha256Digest,
    url: z.string().regex(/^\/attachment\/[^/\\?#]+\/[^/\\?#]+$/),
    mime: z.string().trim().min(1).max(160),
    size: z.number().int().nonnegative(),
    filename: z.string().trim().min(1).max(255).optional(),
  })
  .strict()

const InteractiveArtifactCodeLanguage = z.enum([
  "plaintext",
  "css",
  "html",
  "javascript",
  "json",
  "markdown",
  "python",
  "typescript",
])

const InteractiveArtifactPresentationOptions = z
  .object({
    height: z.number().int().min(INTERACTIVE_ARTIFACT_MIN_HEIGHT).max(INTERACTIVE_ARTIFACT_MAX_HEIGHT).optional(),
  })
  .strict()

export const InteractiveArtifactBase = z.object({
  schemaVersion: z.literal(INTERACTIVE_ARTIFACT_SCHEMA_VERSION),
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine(isWellFormedUnicode, { message: "Interactive artifact title must be well-formed Unicode" }),
  presentation: InteractiveArtifactPresentationOptions.optional(),
})

export const InteractiveArtifactDocument = InteractiveArtifactBase.extend({
  renderer: z.literal("document@1"),
  markdown: z.string().min(1),
}).strict()

export const InteractiveArtifactTable = InteractiveArtifactBase.extend({
  renderer: z.literal("table@1"),
  columns: z
    .array(
      z
        .object({
          id: z
            .string()
            .min(1)
            .max(80)
            .refine((value) => value.trim() === value && value.trim().length > 0, {
              message: "table column ID must not be blank or have leading/trailing whitespace",
            }),
          label: z.string().trim().min(1).max(120),
          dataType: z
            .enum(["string", "number", "boolean", "date"])
            .describe(
              "Presentation and sorting hint for this column. Row cells may hold any JsonScalar value, including mixed scalar types or null, and are preserved verbatim.",
            ),
        })
        .strict(),
    )
    .min(1)
    .max(INTERACTIVE_TABLE_LIMITS.columns)
    .refine((columns) => new Set(columns.map((column) => column.id)).size === columns.length, {
      message: "table column IDs must be unique",
    }),
  rows: z
    .array(z.record(z.string(), JsonScalar))
    .max(INTERACTIVE_TABLE_LIMITS.rows)
    .describe("Table rows keyed by declared column IDs. Cell values accept any JsonScalar, including mixed scalar types and null."),
})
  .strict()
  .superRefine((table, ctx) => {
    const columnIDs = new Set(table.columns.map((column) => column.id))
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
      for (const key of Object.keys(table.rows[rowIndex]!)) {
        if (!columnIDs.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["rows", rowIndex, key],
            message: `table row key ${JSON.stringify(key)} does not match any declared column ID`,
          })
        }
      }
    }
  })

export function hasEmbeddedExternalData(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  if (Array.isArray(value)) return value.some(hasEmbeddedExternalData)
  const record = value as Record<string, unknown>
  const data = record.data
  if (data && typeof data === "object" && !Array.isArray(data) && "url" in data) return true
  return Object.values(record).some(hasEmbeddedExternalData)
}

export const InteractiveArtifactChart = InteractiveArtifactBase.extend({
  renderer: z.literal("chart@1"),
  spec: JsonObject.refine((spec) => !hasEmbeddedExternalData(spec), {
    message: "chart spec must not contain external data URLs",
  }),
  data: z.array(z.record(z.string(), JsonScalar)).min(1).max(20_000),
}).strict()

export const InteractiveArtifactDiagram = InteractiveArtifactBase.extend({
  renderer: z.literal("diagram@1"),
  source: z.string().min(1).max(INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH).refine((source) => source.trim().length > 0, {
    message: "diagram source must contain non-whitespace characters",
  }),
}).strict()

export const InteractiveArtifactCode = InteractiveArtifactBase.extend({
  renderer: z.literal("code@1"),
  language: InteractiveArtifactCodeLanguage,
  source: z.string().max(1_000_000),
  filename: z.string().trim().min(1).max(255).optional(),
  editable: z.boolean().default(false),
}).strict()

export const InteractiveArtifactDiff = InteractiveArtifactBase.extend({
  renderer: z.literal("diff@1"),
  language: InteractiveArtifactCodeLanguage,
  original: z.string().max(1_000_000),
  modified: z.string().max(1_000_000),
  originalLabel: z.string().trim().min(1).max(120).optional(),
  modifiedLabel: z.string().trim().min(1).max(120).optional(),
}).strict()

const InteractiveArtifactCandlestickPoint = z
  .object({
    // UTC means Coordinated Universal Time; values use Unix seconds for Lightweight Charts.
    time: z.number().int().positive(),
    // OHLC means Open, High, Low and Close prices for one trading interval.
    open: z.number().finite(),
    high: z.number().finite(),
    low: z.number().finite(),
    close: z.number().finite(),
    volume: z.number().finite().nonnegative().optional(),
  })
  .strict()
  .refine((point) => point.high >= Math.max(point.open, point.close, point.low), {
    message: "candlestick high must be greater than or equal to open, close and low",
    path: ["high"],
  })
  .refine((point) => point.low <= Math.min(point.open, point.close, point.high), {
    message: "candlestick low must be less than or equal to open, close and high",
    path: ["low"],
  })

export const InteractiveArtifactCandlestick = InteractiveArtifactBase.extend({
  renderer: z.literal("candlestick@1"),
  series: InteractiveArtifactCandlestickPoint.array().min(1).max(20_000).describe(
    `Intervals may arrive in any order, but each time must be distinct. Publication requires positive integer Unix-second timestamps no greater than ${CANDLESTICK_MAX_TIME}. The chart renders chronologically; copying and CSV export preserve source order.`,
  ),
}).strict()

export const InteractiveArtifactMedia = InteractiveArtifactBase.extend({
  renderer: z.literal("media@1"),
  kind: z.enum(["image", "audio", "video"]),
  source: InteractiveArtifactAttachment,
  alt: z.string().trim().min(1).max(500),
  caption: z.string().trim().min(1).max(1_000).optional(),
})
  .strict()
  .refine((payload) => payload.source.mime.toLowerCase().startsWith(`${payload.kind}/`), {
    message: "media kind must match attachment MIME",
    path: ["source", "mime"],
  })

export const InteractiveArtifactFilePreview = InteractiveArtifactBase.extend({
  renderer: z.literal("file-preview@1"),
  kind: z.enum(["pdf", "text"]),
  source: InteractiveArtifactAttachment,
})
  .strict()
  .refine(
    (payload) =>
      payload.kind === "pdf"
        ? baseMediaType(payload.source.mime) === "application/pdf"
        : isDecodableText(payload.source.mime, payload.source.filename),
    {
      message: "file preview kind must match attachment MIME",
      path: ["source", "mime"],
    },
  )

// GeoJSON means Geographic JavaScript Object Notation; each geometry keeps its standard coordinate depth.
const GeoJsonPosition = z.array(z.number().finite()).min(2).max(4)
const GeoJsonLine = GeoJsonPosition.array().min(2)
const GeoJsonLinearRing = GeoJsonPosition.array().min(4)
const GeoJsonPolygon = GeoJsonLinearRing.array().min(1)
const GeoJsonGeometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: GeoJsonPosition }).strict(),
  z.object({ type: z.literal("MultiPoint"), coordinates: GeoJsonPosition.array() }).strict(),
  z.object({ type: z.literal("LineString"), coordinates: GeoJsonLine }).strict(),
  z.object({ type: z.literal("MultiLineString"), coordinates: GeoJsonLine.array() }).strict(),
  z.object({ type: z.literal("Polygon"), coordinates: GeoJsonPolygon }).strict(),
  z.object({ type: z.literal("MultiPolygon"), coordinates: GeoJsonPolygon.array() }).strict(),
])

export const InteractiveArtifactMap = InteractiveArtifactBase.extend({
  renderer: z.literal("map@1"),
  geojson: z
    .object({
      type: z.literal("FeatureCollection"),
      features: z
        .array(
          z
            .object({
              type: z.literal("Feature"),
              geometry: GeoJsonGeometry,
              properties: JsonObject,
            })
            .strict(),
        )
        .max(20_000),
    })
    .strict(),
}).strict()

const NotebookOutput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), name: z.enum(["stdout", "stderr"]).optional(), text: z.string() }).strict(),
  z.object({ kind: z.literal("markdown"), markdown: z.string() }).strict(),
  z
    .object({
      kind: z.literal("media"),
      source: InteractiveArtifactAttachment,
      alt: z.string().trim().min(1).max(500),
    })
    .strict(),
])

export const InteractiveArtifactNotebook = InteractiveArtifactBase.extend({
  renderer: z.literal("notebook@1"),
  cells: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("markdown"), markdown: z.string().min(1) }).strict(),
        z
          .object({
            kind: z.literal("code"),
            language: InteractiveArtifactCodeLanguage,
            source: z.string(),
            executionCount: z.number().int().nonnegative().optional(),
            outputs: NotebookOutput.array().max(100).default([]),
          })
          .strict(),
      ]),
    )
    .min(1)
    .max(500),
}).strict()

const PresentationSlide = z
  .object({
    id: StableID,
    title: z.string().trim().min(1).max(160),
    markdown: z.string().max(100_000),
    notes: z.string().max(PRESENTATION_NOTES_MAX_CHARACTERS).optional(),
    image: InteractiveArtifactAttachment.optional(),
    imageAlt: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((slide) => Boolean(slide.image) === Boolean(slide.imageAlt), {
    message: "presentation slide image and imageAlt must be supplied together",
    path: ["image"],
  })
  .refine((slide) => !slide.image || slide.image.mime.toLowerCase().startsWith("image/"), {
    message: "presentation slide attachment must be an image",
    path: ["image", "mime"],
  })

export const InteractiveArtifactPresentation = InteractiveArtifactBase.extend({
  renderer: z.literal("presentation@1"),
  aspectRatio: z.enum(["16:9", "4:3", "1:1"]).default("16:9"),
  slides: PresentationSlide.array()
    .min(1)
    .max(200)
    .refine((slides) => new Set(slides.map((slide) => slide.id)).size === slides.length, {
      message: "presentation slide IDs must be unique",
    }),
}).strict()

const SpreadsheetCellStyle = z
  .object({
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    color: HexColor.optional(),
    background: HexColor.optional(),
    align: z.enum(["left", "center", "right"]).optional(),
  })
  .strict()

const SpreadsheetCellBase = z
  .object({
    address: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,5}$/),
    numberFormat: z.string().trim().min(1).max(80).optional(),
    style: SpreadsheetCellStyle.optional(),
  })
  .strict()

const SpreadsheetCell = z.union([
  SpreadsheetCellBase.extend({ value: JsonScalar }),
  SpreadsheetCellBase.extend({
    formula: z
      .string()
      .regex(/^=[^\r\n]+$/)
      .max(2_000),
    computed: JsonScalar.optional(),
  }),
])

function spreadsheetColumnIndex(address: string): number {
  const letters = address.match(/^[A-Z]+/)?.[0] ?? ""
  return [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)
}

function spreadsheetRowIndex(address: string): number {
  return Number(address.match(/[0-9]+$/)?.[0] ?? 0)
}

const SpreadsheetSheet = z
  .object({
    id: StableID,
    name: z.string().trim().min(1).max(120),
    rowCount: z.number().int().min(1).max(100_000),
    columnCount: z.number().int().min(1).max(1_000),
    frozenRows: z.number().int().nonnegative().max(1_000).default(0),
    frozenColumns: z.number().int().nonnegative().max(100).default(0),
    cells: SpreadsheetCell.array().max(50_000),
  })
  .strict()
  .refine((sheet) => new Set(sheet.cells.map((cell) => cell.address)).size === sheet.cells.length, {
    message: "spreadsheet cell addresses must be unique within a sheet",
    path: ["cells"],
  })
  .refine(
    (sheet) =>
      sheet.cells.every(
        (cell) =>
          spreadsheetRowIndex(cell.address) <= sheet.rowCount &&
          spreadsheetColumnIndex(cell.address) <= sheet.columnCount,
      ),
    {
      message: "spreadsheet cell address exceeds declared sheet bounds",
      path: ["cells"],
    },
  )
  .refine((sheet) => sheet.frozenRows <= sheet.rowCount && sheet.frozenColumns <= sheet.columnCount, {
    message: "spreadsheet frozen panes exceed declared sheet bounds",
    path: ["frozenRows"],
  })

export const InteractiveArtifactSpreadsheet = InteractiveArtifactBase.extend({
  renderer: z.literal("spreadsheet@1"),
  editable: z.boolean().default(false),
  sheets: SpreadsheetSheet.array()
    .min(1)
    .max(32)
    .refine(
      (sheets) =>
        new Set(sheets.map((sheet) => sheet.id)).size === sheets.length &&
        new Set(sheets.map((sheet) => sheet.name)).size === sheets.length,
      {
        message: "spreadsheet sheet IDs and names must be unique",
      },
    ),
}).strict()
