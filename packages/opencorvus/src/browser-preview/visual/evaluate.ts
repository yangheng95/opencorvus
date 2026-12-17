import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import type { DecodedPNG } from "@/util/pixel-stats"
import type { ComparisonInput, ComparisonResult } from "./compare-worker"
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

// Keep at most one idle thread for repeated measurements. No thread owns
// two requests at once, so cancelling a comparison cannot cancel a peer.
let idleWorker: Worker | undefined

function acquireComparisonWorker() {
  if (idleWorker) {
    const worker = idleWorker
    idleWorker = undefined
    worker.ref()
    return worker
  }
  const worker = new Worker(workerURL("visualComparison"), { env: {} })
  const forget = () => {
    if (idleWorker === worker) idleWorker = undefined
  }
  worker.on("error", forget)
  worker.once("exit", forget)
  return worker
}

async function compareSamples(original: DecodedPNG, rendered: DecodedPNG, threshold: number, signal?: AbortSignal) {
  // Native decoder buffers can be non-transferable. Their callers still
  // own them for content measurements, including views into shared storage.
  const left = new Uint8Array(original.data)
  const right = new Uint8Array(rendered.data)
  const worker = acquireComparisonWorker()
  const result = await new Promise<ComparisonResult>((resolve, reject) => {
    let failure: unknown
    const stop = () => {
      void worker.terminate().catch(error => { failure = error })
    }
    const fail = (error: unknown) => {
      failure = error
      stop()
    }
    const cleanup = () => {
      signal?.removeEventListener("abort", stop)
      worker.off("message", complete)
      worker.off("error", fail)
      worker.off("exit", exit)
    }
    const complete = (message: ComparisonResult) => {
      if (signal?.aborted || failure) return
      cleanup()
      resolve(message)
    }
    const exit = (code: number) => {
      cleanup()
      reject(signal?.aborted ? signal.reason : failure ?? new EvaluateError({
        reason: `Image comparison worker exited before returning a result (code ${code}).`,
      }))
    }
    worker.once("message", complete)
    worker.once("exit", exit)
    worker.once("error", fail)
    signal?.addEventListener("abort", stop, { once: true })
    try {
      worker.postMessage({
        width: original.width, height: original.height, original: left, rendered: right, threshold,
      } satisfies ComparisonInput, [left.buffer, right.buffer])
    } catch (error) {
      fail(error)
    }
  })
  if (idleWorker) await worker.terminate()
  else {
    idleWorker = worker
    worker.unref()
  }
  signal?.throwIfAborted()
  return result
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
  const { mismatchedPixels, ssimScore, diff } = await compareSamples(original, rendered, threshold, signal)
  const diffImage = { width: compWidth, height: compHeight, data: Buffer.from(diff.buffer) }
  const pixelDiffPercent = (mismatchedPixels / totalPixels) * 100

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
