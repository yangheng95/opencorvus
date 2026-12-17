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

/**
 * Consume the private decoded pixels after pixelmatch. Its white background
 * also applies to BT.709 luminance. ssim.js reads RGBA even for gray images.
 */
function luminanceImage({ data, width, height }: Raster) {
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!
    const visible = Math.round(255 + (gray - 255) * (data[i + 3]! / 255))
    data[i] = data[i + 1] = data[i + 2] = visible
    data[i + 3] = 255
  }
  return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) }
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

  const windowSize = Math.min(getOptions().windowSize, compWidth, compHeight)
  const ssimScore = ssim(luminanceImage(original), luminanceImage(rendered), { windowSize }).mssim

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
