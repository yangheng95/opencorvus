import { availableParallelism } from "node:os"
import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import type { DecodedPNG } from "@/util/pixel-stats"
import { FifoPermitPool, joinAll } from "@/util/queue"
import type { ComparisonInput, ComparisonResult } from "./compare-worker"
import { EvaluateError } from "./errors"

export type EvaluateInput = {
  originalImage: DecodedPNG
  renderedImage: DecodedPNG
  threshold?: number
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

// Each active comparison owns its thread. Reuse completed threads within
// the burst, then retain only one unreferenced thread when the pool drains.
const idleWorkers = new Set<Worker>()

function acquireComparisonWorker() {
  const idle = idleWorkers.values().next().value
  if (idle) {
    idleWorkers.delete(idle)
    idle.ref()
    return idle
  }
  const worker = new Worker(workerURL("visualComparison"), { env: {} })
  const forget = () => { idleWorkers.delete(worker) }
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
  idleWorkers.add(worker)
  worker.unref()
  signal?.throwIfAborted()
  return result
}

// Admit before decoding: waiting on worker creation alone retains both
// full-size input canvases for every queued comparison.
export const VISUAL_COMPARISON_CONCURRENCY = Math.min(4, availableParallelism())
const slots = new FifoPermitPool(VISUAL_COMPARISON_CONCURRENCY)
export type VisualComparison = (input: EvaluateInput) => Promise<EvaluationReport>

export async function withVisualComparison<T>(signal: AbortSignal | undefined, run: (compare: VisualComparison) => Promise<T>) {
  const release = await slots.acquire(signal)
  try {
    signal?.throwIfAborted()
    return await run(input => evaluateVisual(input, signal))
  } finally {
    release()
    if (slots.snapshot.active === 0 && idleWorkers.size > 1) {
      const excess = [...idleWorkers].slice(1)
      for (const worker of excess) idleWorkers.delete(worker)
      await joinAll(excess.map(worker => worker.terminate()))
    }
  }
}

/** Compare oriented color samples at the reference size. Only the publisher encodes a heatmap. */
async function evaluateVisual(input: EvaluateInput, signal?: AbortSignal): Promise<EvaluationReport> {
  const { originalImage: original, threshold = 0.1 } = input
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
