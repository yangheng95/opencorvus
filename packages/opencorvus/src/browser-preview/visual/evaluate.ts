import pixelmatch from "pixelmatch"
import { getOptions, ssim } from "ssim.js"
import { requireRuntimePackage } from "@/runtime/package-require"
import type { DecodedPNG } from "@/util/pixel-stats"
import { EvaluateError } from "./errors"

export type EvaluateInput = {
  originalImage: DecodedPNG
  renderedImage: DecodedPNG
  threshold?: number
  signal?: AbortSignal
}

export type EvaluationReport = {
  overallScore: number
  ssimScore: number
  pixelDiffPercent: number
  dimensionsMatch: boolean
  comparisonDimensions: { width: number; height: number }
  diffImage: DecodedPNG
  mismatchedPixels: number
  totalPixels: number
}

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

function checkRaster({ width, height, data }: DecodedPNG) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
    data.byteLength !== width * height * 4) {
    throw new EvaluateError({ reason: "Visual comparison requires four channels per pixel and positive integer dimensions." })
  }
}

export async function encodeVisualDiff(image: DecodedPNG, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
  const bytes = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .png()
    .toBuffer()
  signal?.throwIfAborted()
  return bytes
}

async function resizePng(src: DecodedPNG, width: number, height: number): Promise<DecodedPNG> {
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
function luminanceImage(src: DecodedPNG, stride: number) {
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

/** Compare oriented color samples at the reference size. Only the publisher encodes a heatmap. */
export async function evaluateVisual(input: EvaluateInput): Promise<EvaluationReport> {
  const { originalImage: original, threshold = 0.1, signal } = input
  let rendered = input.renderedImage
  signal?.throwIfAborted()
  checkRaster(original)
  checkRaster(rendered)
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new EvaluateError({ reason: "Visual comparison threshold must be in [0, 1]." })
  }

  const dimensionsMatch = original.width === rendered.width && original.height === rendered.height
  const originalRenderedArea = rendered.width * rendered.height
  const compWidth = original.width
  const compHeight = original.height

  if (!dimensionsMatch) {
    rendered = await resizePng(rendered, compWidth, compHeight)
    signal?.throwIfAborted()
  }

  const totalPixels = compWidth * compHeight
  const diffImage = { width: compWidth, height: compHeight, data: Buffer.alloc(totalPixels * 4) }
  const mismatchedPixels = pixelmatch(
    original.data,
    rendered.data,
    diffImage.data,
    compWidth,
    compHeight,
    { threshold },
  )
  const pixelDiffPercent = totalPixels > 0 ? (mismatchedPixels / totalPixels) * 100 : 100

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
    diffImage,
    mismatchedPixels,
    totalPixels,
  }
}
