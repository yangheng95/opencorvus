/**
 * Visual evaluation — quantitative similarity between a design reference and
 * a rendered screenshot.
 *
 * This module is an atomic tool: it takes two images (data URL or file path),
 * produces a score and a diff-image data URL. No chaining, no context, no side
 * effects beyond reading the input files when paths are supplied.
 *
 * Scoring:
 *   overallScore = round(ssim * 50 + (100 - pixelDiff%) * 0.5)
 *   – SSIM on ITU-R BT.709 grayscale
 *   – pixelmatch with threshold 0.1
 *   – dimension mismatch penalty proportional to area-ratio (min 5)
 *
 * The rendered image is always resized to the design's dimensions so that
 * missing or extra rendered area is penalised, not silently cropped.
 */

import { readFileSync, existsSync } from "node:fs"
import { PNG } from "pngjs"
import pixelmatch from "pixelmatch"
import { getOptions, ssim } from "ssim.js"
import z from "zod"
import { requireRuntimePackage } from "@/runtime/package-require"

import { EvaluateError } from "./errors"

// ─── Boundary schemas ────────────────────────────────────────────────────

const EvaluateInputSchema = z.object({
  /** Design reference — data URL or file path. */
  originalImage: z.string(),
  /** Rendered screenshot — data URL or file path. */
  renderedImage: z.string(),
  /** Optional pixelmatch per-channel sensitivity in [0, 1] (default 0.1). */
  threshold: z.number().min(0).max(1).optional(),
})
export type EvaluateInput = z.infer<typeof EvaluateInputSchema>

const EvaluationReportSchema = z.object({
  overallScore: z.number(),
  ssimScore: z.number(),
  pixelDiffPercent: z.number(),
  dimensionsMatch: z.boolean(),
  comparisonDimensions: z.object({ width: z.number(), height: z.number() }),
  diffImageDataUrl: z.string(),
  mismatchedPixels: z.number(),
  totalPixels: z.number(),
})
export type EvaluationReport = z.infer<typeof EvaluationReportSchema>

// SSIM means Structural Similarity Index Measure. Frontend replica visual
// comparison tool results pass only above this threshold; equality is failure.
export const WEBPAGE_REFERENCE_COMPARISON_SSIM_PASS_THRESHOLD = 0.95

export function isEvaluationReportPassing(
  report: Pick<EvaluationReport, "ssimScore">,
  threshold = WEBPAGE_REFERENCE_COMPARISON_SSIM_PASS_THRESHOLD,
): boolean {
  return report.ssimScore > threshold
}

// ─── Internal helpers ────────────────────────────────────────────────────

/** Decode a PNG from data URL or file path. */
function decodePng(input: string): PNG {
  let buffer: Buffer

  if (input.startsWith("data:image/png;base64,")) {
    buffer = Buffer.from(input.slice("data:image/png;base64,".length), "base64")
  } else if (input.startsWith("data:image/")) {
    const commaIdx = input.indexOf(",")
    if (commaIdx === -1) throw new EvaluateError({ reason: "invalid data URL format" })
    buffer = Buffer.from(input.slice(commaIdx + 1), "base64")
  } else if (existsSync(input)) {
    buffer = readFileSync(input) as Buffer
  } else {
    throw new EvaluateError({
      reason: `cannot decode image: not a data URL or valid file path (${input.slice(0, 60)}…)`,
    })
  }

  return PNG.sync.read(buffer)
}

type Raster = Pick<PNG, "data" | "width" | "height">

async function resizePng(src: Raster, width: number, height: number): Promise<Raster> {
  const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
  const data = await sharp(src.data, { raw: { width: src.width, height: src.height, channels: 4 } })
    .resize(width, height, { fit: "fill", kernel: "linear" })
    .raw()
    .toBuffer()
  return { width, height, data }
}

function reflected(index: number, length: number) {
  if (index < 0) return -index - 1
  return index < length ? index : 2 * length - index - 1
}

/**
 * Fuse BT.709 over white with the ssim.js symmetric box filter. Only the
 * centers at multiples of the stride survive the library's downsampling.
 * Round each luminance before the mean, then round the mean for Weber SSIM.
 */
function luminanceImage(src: Raster, stride: number) {
  const width = Math.ceil(src.width / stride)
  const height = Math.ceil(src.height / stride)
  const data = new Uint8ClampedArray(width * height * 4)
  const offset = Math.floor(stride / 2)
  const weight = 1 / (stride * stride)
  const pixels = src.data
  let out = 0
  for (let y = 0; y < src.height; y += stride) {
    for (let x = 0; x < src.width; x += stride) {
      let sum = 0
      for (let dy = 0; dy < stride; dy++) {
        const row = reflected(y + dy - offset, src.height) * src.width
        for (let dx = 0; dx < stride; dx++) {
          const i = 4 * (row + reflected(x + dx - offset, src.width))
          const gray = 0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!
          sum += Math.round(255 + (gray - 255) * (pixels[i + 3]! / 255))
        }
      }
      // The public comparison API reads RGBA even for a gray image.
      data[out] = data[out + 1] = data[out + 2] = Math.round(sum * weight)
      data[out + 3] = 255
      out += 4
    }
  }
  return { width, height, data }
}

// ─── Public API ──────────────────────────────────────────────────────────

/** Compare a design screenshot to a rendered screenshot — returns an `EvaluationReport`. */
export async function evaluateVisual(input: EvaluateInput): Promise<EvaluationReport> {
  const parsed = EvaluateInputSchema.parse(input)

  const original = decodePng(parsed.originalImage)
  let rendered: Raster = decodePng(parsed.renderedImage)

  const dimensionsMatch = original.width === rendered.width && original.height === rendered.height
  const originalRenderedArea = rendered.width * rendered.height
  const compWidth = original.width
  const compHeight = original.height

  if (!dimensionsMatch) {
    rendered = await resizePng(rendered, compWidth, compHeight)
  }

  const totalPixels = compWidth * compHeight
  const diffPng = new PNG({ width: compWidth, height: compHeight })
  const mismatchedPixels = pixelmatch(
    original.data as unknown as Uint8Array,
    rendered.data as unknown as Uint8Array,
    diffPng.data as unknown as Uint8Array,
    compWidth,
    compHeight,
    { threshold: parsed.threshold ?? 0.1 },
  )
  const pixelDiffPercent = totalPixels > 0 ? (mismatchedPixels / totalPixels) * 100 : 100

  const diffBuffer = PNG.sync.write(diffPng)
  const diffImageDataUrl = `data:image/png;base64,${diffBuffer.toString("base64")}`

  const defaults = getOptions()
  const stride = Math.max(1, Math.round(Math.min(compWidth, compHeight) / defaults.maxSize!))
  const reference = luminanceImage(original, stride)
  const candidate = luminanceImage(rendered, stride)
  const windowSize = Math.min(defaults.windowSize, reference.width, reference.height)
  const ssimScore = ssim(reference, candidate, { windowSize, downsample: false }).mssim

  let overallScore = Math.round(ssimScore * 50 + (100 - pixelDiffPercent) * 0.5)

  if (!dimensionsMatch) {
    const designArea = compWidth * compHeight
    const areaRatio = Math.min(designArea, originalRenderedArea) / Math.max(designArea, originalRenderedArea)
    const penalty = Math.round((1 - areaRatio) * 20)
    overallScore = Math.max(0, overallScore - Math.max(penalty, 5))
  }

  overallScore = Math.max(0, Math.min(100, overallScore))

  return {
    overallScore,
    ssimScore,
    pixelDiffPercent,
    dimensionsMatch,
    comparisonDimensions: { width: compWidth, height: compHeight },
    diffImageDataUrl,
    mismatchedPixels,
    totalPixels,
  }
}
