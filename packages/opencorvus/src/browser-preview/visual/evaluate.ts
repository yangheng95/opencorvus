import { availableParallelism } from "node:os"
import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import { requireRuntimePackage } from "@/runtime/package-require"
import type { DecodedPNG } from "@/util/pixel-stats"
import { FifoPermitPool, joinAll } from "@/util/queue"
import type { ComparisonInput, ComparisonResult, InspectionInput, InspectionResult } from "./compare-worker"
import { EvaluateError } from "./errors"

export type EvaluateInput = {
  originalImage: DecodedPNG
  renderedImage: DecodedPNG
  threshold?: number
  includeRegions?: boolean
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
  regions?: ComparisonResult["regions"]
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

// Each active computation owns its thread. Reuse completed threads within
// the burst, then retain only one unreferenced thread when the pool drains.
const idleWorkers = new Set<Worker>()

function acquireVisualWorker() {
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

function computeVisual(input: ComparisonInput, signal?: AbortSignal): Promise<ComparisonResult>
function computeVisual(input: InspectionInput, signal?: AbortSignal): Promise<InspectionResult>
async function computeVisual(input: ComparisonInput | InspectionInput, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const worker = acquireVisualWorker()
  const result = await new Promise<ComparisonResult | InspectionResult>((resolve, reject) => {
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
    const complete = (message: ComparisonResult | InspectionResult) => {
      if (signal?.aborted || failure) return
      cleanup()
      resolve(message)
    }
    const exit = (code: number) => {
      cleanup()
      reject(signal?.aborted ? signal.reason : failure ?? new EvaluateError({
        reason: `Visual worker exited before returning a result (code ${code}).`,
      }))
    }
    worker.once("message", complete)
    worker.once("exit", exit)
    worker.once("error", fail)
    signal?.addEventListener("abort", stop, { once: true })
    try {
      const buffers = "pixels" in input ? [input.pixels.buffer] : [input.original.buffer, input.rendered.buffer]
      if ("regionTarget" in input && input.regionTarget) buffers.push(input.regionTarget.pixels.buffer)
      worker.postMessage(input, [...new Set(buffers)])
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
// full-size input canvases for every queued image request.
export const VISUAL_COMPARISON_CONCURRENCY = Math.min(4, availableParallelism())
const slots = new FifoPermitPool(VISUAL_COMPARISON_CONCURRENCY)
export type VisualComparison = (input: EvaluateInput) => Promise<EvaluationReport>
type VisualInspection = (image: DecodedPNG, maxColors: number) => Promise<InspectionResult>

export function withVisualComparison<T>(signal: AbortSignal | undefined, run: (compare: VisualComparison) => Promise<T>) {
  return withVisualSlot(signal, () => run(input => evaluateVisual(input, signal)))
}

export function withVisualInspection<T>(signal: AbortSignal | undefined, run: (inspect: VisualInspection) => Promise<T>) {
  return withVisualSlot(signal, () => run((image, maxColors) => inspectVisual(image, maxColors, signal)))
}

async function inspectVisual(image: DecodedPNG, maxColors: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  checkRaster(image)
  return computeVisual({
    width: image.width, height: image.height, pixels: new Uint8Array(image.data), maxColors,
  }, signal)
}

async function withVisualSlot<T>(signal: AbortSignal | undefined, run: () => Promise<T>) {
  const release = await acquireVisualSlot(signal)
  try {
    signal?.throwIfAborted()
    return await run()
  } finally {
    await release()
  }
}

/** A verified input can join an active measurement or start its own. Transfer
 * the reservation to new work only, through its actual physical settlement. */
export async function reserveVisualComparison(signal: AbortSignal) {
  const release = await acquireVisualSlot(signal)
  return { release, inspect: inspectVisual, compare: evaluateVisual }
}

async function acquireVisualSlot(signal?: AbortSignal) {
  const release = await slots.acquire(signal)
  return async () => {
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
  // Decoder buffers can be non-transferable or views into caller-owned storage.
  const reference = new Uint8Array(original.data)
  const aligned = rendered.data === original.data ? reference : new Uint8Array(rendered.data)
  const { mismatchedPixels, ssimScore, diff, regions } = await computeVisual({
    width: compWidth, height: compHeight, threshold,
    regionTarget: input.includeRegions ? {
      width: input.renderedImage.width, height: input.renderedImage.height,
      pixels: dimensionsMatch ? aligned : new Uint8Array(input.renderedImage.data),
    } : undefined,
    original: reference, rendered: aligned,
  }, signal)
  if (input.includeRegions && !regions) throw new EvaluateError({ reason: "Visual worker returned an incomplete region report." })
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
    ...(regions && { regions }),
  }
}

type TrueSizeRegionVisualReport = {
  overallScore: number
  ssimScore: number
  pixelDiffPercent: number
  dimensionsMatch: boolean
  mismatchedPixels: number
  totalPixels: number
  diffImage?: DecodedPNG
  sourceSize: Pick<DecodedPNG, "width" | "height">
  implementationSize: Pick<DecodedPNG, "width" | "height">
}

export async function evaluateTrueSizeRegionVisual(input: {
  sourceCrop: DecodedPNG
  implementationCrop: DecodedPNG
  compare: VisualComparison
}): Promise<TrueSizeRegionVisualReport> {
  const sourceSize = { width: input.sourceCrop.width, height: input.sourceCrop.height }
  const implementationSize = { width: input.implementationCrop.width, height: input.implementationCrop.height }
  if (sourceSize.width === implementationSize.width && sourceSize.height === implementationSize.height) {
    const report = await input.compare({
      originalImage: input.sourceCrop,
      renderedImage: input.implementationCrop,
    })
    return {
      overallScore: report.overallScore,
      ssimScore: report.ssimScore,
      pixelDiffPercent: report.pixelDiffPercent,
      dimensionsMatch: report.dimensionsMatch,
      mismatchedPixels: report.mismatchedPixels,
      totalPixels: report.totalPixels,
      diffImage: report.diffImage,
      sourceSize,
      implementationSize,
    }
  }
  const totalPixels =
    Math.max(sourceSize.width, implementationSize.width) * Math.max(sourceSize.height, implementationSize.height)
  return {
    overallScore: 0,
    ssimScore: 0,
    pixelDiffPercent: 100,
    dimensionsMatch: false,
    mismatchedPixels: totalPixels,
    totalPixels,
    sourceSize,
    implementationSize,
  }
}
