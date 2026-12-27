import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"

export const VISION_TOOLKIT_TOOL_IDS = ["vision_inspect"] as const
export const VISION_TOOLKIT_TOOL_ID_SET = new Set<string>(VISION_TOOLKIT_TOOL_IDS)

export const MAX_VISION_IMAGE_DIMENSION = 16_384
export const MAX_VISION_IMAGE_PIXELS = 67_108_864
export const MAX_VISION_COLORS = 16

const VisionErrorCodeSchema = z.enum([
  "VISION_INVALID_ARGUMENT",
  "VISION_COMPARE_PATH_REQUIRED",
  "VISION_UNSUPPORTED_MEDIA",
  "VISION_IMAGE_TOO_LARGE",
  "VISION_DECODE_FAILED",
])
export type VisionErrorCode = z.infer<typeof VisionErrorCodeSchema>

export class VisionToolkitError extends NamedError.create(
  "VisionToolkitError",
  z.object({
    code: VisionErrorCodeSchema,
    message: z.string(),
  }),
) {
  constructor(code: VisionErrorCode, message: string, options?: ErrorOptions) {
    super({ code, message }, options)
    this.message = message
  }

  get code() {
    return this.data.code
  }
}

const VisionInspectCommonFields = {
  filePath: z
    .string()
    .trim()
    .min(1)
    .describe("Raster image path or project attachment locator (reference/baseline image for `diff`)."),
  comparePath: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Candidate raster image path or attachment locator (required when `action` is `diff`)."),
  maxColors: numericInput(z.number().int().min(3).max(MAX_VISION_COLORS))
    .optional()
    .describe(`Max distinct visible RGBA colors by frequency for \`inspect\` (3..${MAX_VISION_COLORS}, default 8).`),
  gridDivisions: numericInput(z.number().int().min(4).max(20))
    .optional()
    .describe("Grid divisions per axis for `grid` (4..20, default 10 -> step 100 in 0..1000 coords)."),
  threshold: numericInput(z.number().min(0).max(1))
    .optional()
    .describe("Perceptual heatmap tolerance 0..1 for `diff` (default 0.1). Both exactChanges and nativeSamples are independent of this threshold."),
}

export const VisionInspectParamsSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z
        .literal("inspect")
        .describe("`inspect`: dimensions, non-background bounds (px + 0..1000), dominant hex palette & WCAG contrast."),
      ...VisionInspectCommonFields,
    })
    .strict(),
  z
    .object({
      action: z.literal("grid").describe("`grid`: overlay 0..1000 + px coordinate ruler grid."),
      ...VisionInspectCommonFields,
    })
    .strict(),
  z
    .object({
      action: z.literal("diff").describe("`diff`: SSIM + pixelmatch score, diff regions (px + 0..1000) & heatmap."),
      ...VisionInspectCommonFields,
      comparePath: z
        .string()
        .trim()
        .min(1)
        .describe("Candidate raster image path or attachment locator (required when `action` is `diff`)."),
    })
    .strict(),
])

export type VisionInspectParams = z.infer<typeof VisionInspectParamsSchema>

export interface NormalizedBox1000 {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface PixelBox {
  x: number
  y: number
  width: number
  height: number
}

export interface DominantColorEntry {
  hex: string
  rgb: readonly [number, number, number]
  alpha: number
  share: number
  relativeLuminance: number
  contrastVsWhite: number
  contrastVsBlack: number
  contrastVsBackground: number | null
  wcagAA: {
    onWhite: boolean
    onBlack: boolean
    onBackground: boolean | null
  }
  wcagAALarge: {
    onWhite: boolean
    onBlack: boolean
    onBackground: boolean | null
  }
}

export interface ImageBounds {
  pixels: PixelBox
  candidatePixels?: PixelBox
  normalized1000: NormalizedBox1000
}

type ChangeRectangle = PixelBox & { referenceRGBA: string; candidateRGBA: string }

export interface DiffRegionEntry extends ImageBounds {
  changedPixels: number
  /** Largest rectangle sharing a single color pair within this cluster. */
  sample?: ChangeRectangle
  /** Other uniform color pairs measured over at least two rows and columns. Partial coverage. */
  additionalSamples?: ChangeRectangle[]
  /** When present, these disjoint rectangles cover all changed points of this cluster. */
  rectangles?: ChangeRectangle[]
}
