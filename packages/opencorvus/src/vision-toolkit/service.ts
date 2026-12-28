import path from "node:path"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { encodeVisualDiff, reserveVisualComparison } from "./comparison"
import { File } from "@/file"
import type { Message } from "@/session/message"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { AttachmentStore } from "@/storage/attachment-store"
import { executionFileBatch, executionFiles, nativeToolFiles } from "@/tool/execution-files"
import { assertExternalDirectory, isSessionOwnedToolOutputTarget } from "@/tool/external-directory"
import { fileSource } from "@/tool/source"
import { Tool } from "@/tool/tool"
import { Filesystem } from "@/util/filesystem"
import { inspectedImageRead, isRasterFormat, rasterSourceKind } from "@/util/image-region"
import { AsyncLruCache } from "@/util/lru-cache"
import { createPreparedImageEntries, MAX_PREPARED_IMAGES } from "@/util/prepared-image-cache"
import {
  MAX_VISION_COLORS,
  MAX_VISION_IMAGE_DIMENSION,
  MAX_VISION_IMAGE_PIXELS,
  VisionToolkitError,
  type VisionInspectParams,
} from "./protocol"

type SharpFactory = typeof import("sharp", { with: { "resolution-mode": "require" } })
let sharpInstance: SharpFactory | undefined

function getSharp(): SharpFactory {
  sharpInstance ??= requireRuntimePackage<SharpFactory>("sharp")
  return sharpInstance
}

export interface VisionToolExecutionResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
  sources?: Message.SourcePayload[]
}

// Byte-identical inputs can have independent names even on a failed decode.
class RasterFailure extends Error {
  constructor(readonly forFile: (name: string) => VisionToolkitError, readonly index: 0 | 1) {
    super("Raster decode failed")
  }
}

async function prepareRaster<T>(
  bytes: Buffer, signal: AbortSignal, index: 0 | 1,
  render: (image: ReturnType<SharpFactory>, width: number, height: number) => Promise<T>,
) {
  const sharp = getSharp()
  try {
    const pipeline = sharp(bytes, { failOn: "error", pages: 1 })
    const meta = await pipeline.metadata()
    signal.throwIfAborted()
    if (!isRasterFormat(meta.format)) {
      throw new RasterFailure(displayName => new VisionToolkitError(
        "VISION_UNSUPPORTED_MEDIA",
        `vision_inspect requires a raster image. Use read to inspect the ${meta.format.toUpperCase()} document ${displayName}.`,
      ), index)
    }
    const orientedWidth = meta.autoOrient?.width ?? meta.width ?? 0
    const orientedHeight = meta.autoOrient?.height ?? meta.height ?? 0
    if (orientedWidth <= 0 || orientedHeight <= 0) {
      throw new RasterFailure(name => new VisionToolkitError("VISION_DECODE_FAILED", `Image ${name} reported invalid zero dimensions.`), index)
    }
    if (
      orientedWidth > MAX_VISION_IMAGE_DIMENSION ||
      orientedHeight > MAX_VISION_IMAGE_DIMENSION ||
      orientedWidth * orientedHeight > MAX_VISION_IMAGE_PIXELS
    ) {
      throw new RasterFailure(displayName => new VisionToolkitError(
        "VISION_IMAGE_TOO_LARGE",
        `Image ${displayName} (${orientedWidth}x${orientedHeight}) exceeds vision_inspect safety budget (${MAX_VISION_IMAGE_DIMENSION}px max edge, ${MAX_VISION_IMAGE_PIXELS} max pixels).`,
      ), index)
    }

    const result = await render(pipeline.autoOrient(), orientedWidth, orientedHeight)
    signal.throwIfAborted()
    return { ...result, format: meta.format, hasAlpha: meta.hasAlpha }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof RasterFailure) throw cause
    throw new RasterFailure(displayName => new VisionToolkitError(
      "VISION_DECODE_FAILED",
      `Failed to decode raster image ${displayName}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    ), index)
  }
}

function decodeRasterImage(bytes: Buffer, signal: AbortSignal, index: 0 | 1 = 0) {
  return prepareRaster(bytes, signal, index, async image => {
    const { data, info } = await image.toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" })
      .toBuffer({ resolveWithObject: true })
    return { bytes: data, width: info.width, height: info.height }
  })
}

function renderGrid(bytes: Buffer, divisions: number, signal: AbortSignal) {
  return prepareRaster(bytes, signal, 0, async (image, width, height) => {
    const { svg, gridTicks } = coordinateGrid(width, height, divisions)
    const buffer = await image.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer()
    return { buffer, width, height, divisions, gridTicks }
  })
}

function unsupportedRasterEntry(filepath: string) {
  return new VisionToolkitError(
    "VISION_UNSUPPORTED_MEDIA",
    `vision_inspect requires a regular raster image file, got directory or special entry: ${filepath}`,
  )
}

// The workspace entry can change between the initial stat and the admitted read.
function rasterFileFailure(filepath: string, signal: AbortSignal, error: unknown): never {
  signal.throwIfAborted()
  const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new File.EntryNotFoundError({ path: filepath, message: `File not found: ${filepath}` })
  }
  if (code === "EISDIR") throw unsupportedRasterEntry(filepath)
  throw error
}

interface RasterInput {
  content: Awaited<ReturnType<typeof AttachmentStore.prepareContent>>
  location: RasterLocation
  signal: AbortSignal
}

async function namedRaster<T>(inputs: [RasterInput, RasterInput?], prepare: () => Promise<T>) {
  try {
    return await prepare()
  } catch (cause) {
    inputs[0].signal.throwIfAborted()
    if (cause instanceof RasterFailure) throw cause.forFile(inputs[cause.index]!.location.displayName)
    throw cause
  }
}

// Readers must each authorize, read and verify the actual bytes. While waiting
// for a measurement they can publish from the same immutable content, keeping
// independent locations, filenames and cancellation signals.
const activeRasters = new Map<string, { content: RasterInput["content"]; readers: number }>()

function retainVerifiedContent(input: RasterInput) {
  const { sha } = input.content
  const key = JSON.stringify([input.location.projectID, sha])
  const entry = activeRasters.get(key) ?? { content: input.content, readers: 0 }
  if (entry.readers++ === 0) activeRasters.set(key, entry)
  input.content = entry.content
  return {
    key, sha,
    [Symbol.dispose]() {
      if (--entry.readers === 0) activeRasters.delete(key)
    },
  }
}

async function measureImage(slot: ComparisonSlot, source: Buffer, signal: AbortSignal) {
  const { width, height, format, hasAlpha, bytes } = await decodeRasterImage(source, signal)
  const analysis = await slot.inspect({ width, height, data: bytes }, MAX_VISION_COLORS, signal)
  return { width, height, format, hasAlpha, analysis }
}

type Inspection = Awaited<ReturnType<typeof measureImage>>
const inspections = new AsyncLruCache<string, Inspection>(MAX_PREPARED_IMAGES.tool)

async function rasterTarget(ctx: Tool.Context, rawPath: string, adapter = executionFiles(ctx)) {
  ctx.abort.throwIfAborted()
  const location = AttachmentStore.resolveReadLocator(rawPath, Instance.project.id, Instance.directory)
  const filepath = location?.path ?? (path.isAbsolute(rawPath) ? rawPath : path.resolve(Instance.directory, rawPath))
  const owned = await isSessionOwnedToolOutputTarget(ctx, filepath)
  await assertExternalDirectory(ctx, filepath)
  const files = owned ? nativeToolFiles : adapter
  return { files, rawPath, filepath, location }
}

async function locateRaster(ctx: Tool.Context, target: Awaited<ReturnType<typeof rasterTarget>>, lockSignal = ctx.abort) {
  ctx.abort.throwIfAborted()
  const { files, rawPath, filepath, location } = target
  // A sibling failure can withdraw a lock wait, but must not mask a real
  // stat error from an earlier input. Only the caller can supersede that.
  const stat = await files.stat(filepath).catch(error => rasterFileFailure(filepath, ctx.abort, error))
  if (!stat.isFile()) throw unsupportedRasterEntry(filepath)
  if (stat.size > AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES) {
    throw new VisionToolkitError(
      "VISION_IMAGE_TOO_LARGE",
      `Image ${path.basename(filepath)} (${stat.size} bytes) exceeds vision_inspect file size limit (${AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES} bytes).`,
    )
  }
  const original = location
    ? await AttachmentStore.readReference(location.projectID, location.name, lockSignal)
    : undefined
  const displayName = original
    ? location?.occurrence?.filename ?? original.filename ?? AttachmentStore.displayFilename(original)
    : path.relative(Instance.worktree, filepath) || path.basename(filepath)
  const declaredMime = original?.mime ?? Filesystem.mimeType(filepath)
  const mediaType = baseMediaType(declaredMime)
  if (!rasterSourceKind(mediaType)) {
    throw new VisionToolkitError(
      "VISION_UNSUPPORTED_MEDIA",
      `vision_inspect requires a raster image (PNG, JPEG, WebP, GIF, AVIF, TIFF, BMP); received ${mediaType} (${displayName}). Use read for SVG or text/document files.`,
    )
  }

  const projectID = Tool.requireExecutionAuthority(ctx).projectID
  return {
    files, filepath, rawPath, displayName, declaredMime, projectID, original,
    sourceProjectID: location?.projectID, occurrence: location?.occurrence,
  }
}

type RasterLocation = Awaited<ReturnType<typeof locateRaster>>

async function locateInputs(ctx: Tool.Context, params: VisionInspectParams) {
  if (params.action !== "diff") return [await locateRaster(ctx, await rasterTarget(ctx, params.filePath))] as const
  const { context, files, join } = executionFileBatch(ctx)
  // Resolve both paths first so a shorter candidate path cannot reach the
  // serial Task file broker ahead of the reference. Lock waits may overlap.
  const [reference, candidate] = await join([
    rasterTarget(ctx, params.filePath, files),
    rasterTarget(ctx, params.comparePath!, files),
  ])
  return join([locateRaster(ctx, reference, context.abort), locateRaster(ctx, candidate, context.abort)])
}

async function readRaster(location: RasterLocation, signal: AbortSignal): Promise<RasterInput> {
  signal.throwIfAborted()
  const { files, filepath, original, displayName } = location
  const bytes = await files
    .readBounded(filepath, AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES, `Image ${displayName}`, signal)
    .catch((error) => {
      if (error instanceof RangeError) {
        throw new VisionToolkitError("VISION_IMAGE_TOO_LARGE", error.message, { cause: error })
      }
      return rasterFileFailure(filepath, signal, error)
    })
  signal.throwIfAborted()
  return { content: await AttachmentStore.prepareContent(bytes, original, signal), location, signal }
}

async function publishRaster(input: RasterInput) {
  const { original, filepath, displayName, rawPath, projectID, declaredMime, sourceProjectID } = input.location
  input.signal.throwIfAborted()
  // Bind the exact input we decoded. The path may already point to the
  // next revision, and neither a grid nor a heatmap is the input image.
  const filename = original ? displayName : path.basename(filepath)
  const source = original && sourceProjectID === projectID
    ? { ...original, filename }
    : await AttachmentStore.write(projectID, input.content, declaredMime, filename, input.signal)
  // A script can consume this receipt before the enclosing tool has committed.
  const occurrence = input.location.occurrence
  const locator = occurrence?.url === source.url && occurrence.locator ? occurrence.locator : source.url
  return {
    displayName,
    snapshot: { filePath: rawPath, source, read: inspectedImageRead(locator, source.mime) },
    sourcePayload: fileSource({
      path: filepath,
      title: displayName,
      provider: "opencorvus-vision-toolkit",
      ...(original ? { origin: "attachment" as const } : {}),
    }),
  }
}

type ComparisonSlot = Awaited<ReturnType<typeof reserveVisualComparison>>

async function compareRasters(
  slot: ComparisonSlot, baseline: Buffer, revision: Buffer, threshold: number, owner: AbortSignal,
) {
  const image = async (bytes: Buffer, index: 0 | 1) => {
    const { bytes: data, width, height } = await decodeRasterImage(bytes, owner, index)
    return { data, width, height }
  }
  const originalImage = await image(baseline, 0)
  const renderedImage = revision === baseline ? originalImage : await image(revision, 1)
  const { diffImage, ...report } = await slot.compare({ originalImage, renderedImage, threshold, includeRegions: true }, owner)
  const buffer = await encodeVisualDiff(diffImage, owner)
  return { report, buffer, width: renderedImage.width, height: renderedImage.height, threshold }
}

type Diagnostic = Awaited<ReturnType<typeof compareRasters | typeof renderGrid>>
const diagnostics = createPreparedImageEntries<Diagnostic>("tool", value => value.buffer.byteLength)

async function prepareDiagnostic(ctx: Tool.Context, params: VisionInspectParams) {
  const signal = ctx.abort
  // Locate before admission so an attachment lock cannot occupy a slot.
  // Read after admission so queued callers never hold full input buffers.
  const [baseline, revision] = await locateInputs(ctx, params)
  const slot = await reserveVisualComparison(signal)
  let reading = true
  async function load<T>(cache: AsyncLruCache<string, T>, key: string, compute: (owner: AbortSignal) => Promise<T>) {
    const shared = cache.get(key, signal)
    if (shared !== undefined) {
      // Joiners need no decoding capacity while waiting for the owner.
      reading = false
      const [value] = await Promise.all([shared, slot.release()])
      return value
    }
    return cache.load(key, async owner => {
      // A surviving reader may still need this slot after the first withdraws.
      reading = false
      try {
        return await compute(owner)
      } finally {
        await slot.release()
      }
    }, signal)
  }
  try {
    const first = await readRaster(baseline, signal)
    using reference = retainVerifiedContent(first)
    const second = revision ? await readRaster(revision, signal) : undefined
    using candidate = second && retainVerifiedContent(second)
    const result = await namedRaster<Inspection | Diagnostic>([first, second], () => {
      if (params.action === "inspect") {
        return load(inspections, reference.key, owner => measureImage(slot, first.content.bytes, owner))
      }
      if (params.action === "grid") {
        const divisions = params.gridDivisions ?? 10
        const key = JSON.stringify(["grid", baseline.projectID, reference.sha, divisions])
        return load(diagnostics, key, owner => renderGrid(first.content.bytes, divisions, owner))
      }
      const threshold = params.threshold ?? 0.1
      const key = JSON.stringify(["diff", baseline.projectID, reference.sha, candidate!.sha, threshold])
      return load(diagnostics, key, owner => compareRasters(slot, first.content.bytes, second!.content.bytes, threshold, owner))
    })
    return { first, second, result }
  } finally {
    if (reading) await slot.release()
  }
}

function coordinateGrid(width: number, height: number, divisions: number) {
  // Round each original boundary independently. Repeating a rounded step
  // would drift on odd dimensions and on grids such as sevenths.
  const scale = (size: number) => Array.from({ length: divisions + 1 }, (_, i) => Math.round(i * size / divisions))
  const gridTicks = { normalized1000: scale(1000), xPixels: scale(width), yPixels: scale(height) }
  const fontSize = Math.max(11, Math.min(16, Math.round(Math.min(width, height) / 48)))
  const boxHeight = fontSize + 6
  const boxWidth = (digits: number) => Math.ceil(digits * fontSize * 0.64) + 10
  const stroke = Math.max(1, Math.round(Math.min(width, height) / 600))
  const lines: string[] = []
  const labels: string[] = []

  // Give the center priority, then fit the nearest distinct marks on both sides.
  const steps = Array.from({ length: divisions - 1 }, (_, i) => i + 1)
    .sort((a, b) => Math.abs(2 * a - divisions) - Math.abs(2 * b - divisions))

  function label(value: string, x: number, y: number, color: string) {
    const w = boxWidth(value.length)
    labels.push(
      `<rect x="${x - w / 2}" y="${y - boxHeight / 2}" width="${w}" height="${boxHeight}" rx="3" fill="#0F172A" fill-opacity=".9" stroke="${color}"/>`,
      `<text x="${x}" y="${y + fontSize * 0.34}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="white">${value}</text>`,
    )
  }

  function axis(horizontal: boolean, pixels: number[], inset: number) {
    const size = horizontal ? width : height
    const cross = horizontal ? height : width
    const pixelWidth = boxWidth(String(size).length + 2)
    const span = horizontal ? pixelWidth : boxHeight
    const near = horizontal ? boxHeight : boxWidth(3)
    const far = horizontal ? boxHeight : pixelWidth
    const opacity = Math.min(1, Math.max(0.35, size / (divisions * 24 * stroke)))
    const marked: number[] = []
    const numbered: number[] = []
    for (const i of steps) {
      const pos = pixels[i]!
      const margin = Math.min(pos, size - pos)
      if (margin < 3 || marked.some(at => Math.abs(at - pos) < 6 * stroke)) continue
      marked.push(pos)
      const middle = i * 2 === divisions
      const color = middle ? "#FF4081" : "#00E5FF"
      const path = horizontal ? `M${pos} 0V${height}` : `M0 ${pos}H${width}`
      const dash = middle ? "" : `stroke-dasharray="${stroke * 4},${stroke * 3}"`
      lines.push(
        `<path d="${path}" stroke="black" stroke-opacity="${0.45 * opacity}" stroke-width="${stroke * 2}"/>`,
        `<path d="${path}" stroke="${color}" stroke-opacity="${middle ? 1 : opacity}" stroke-width="${stroke}" ${dash}/>`,
      )

      // Keep at least half the image free between opposing rulers.
      if (cross < 2 * (near + far + 6) || margin < inset + span / 2 + 2) continue
      if (numbered.some(at => Math.abs(at - pos) < span + 5)) continue
      numbered.push(pos)
      const norm = String(gridTicks.normalized1000[i])
      const px = `${pos}px`
      if (horizontal) {
        label(norm, pos, 3 + near / 2, color)
        label(px, pos, height - 3 - far / 2, color)
      } else {
        label(norm, 3 + near / 2, pos, color)
        label(px, width - 3 - far / 2, pos, color)
      }
    }
    return numbered.length
  }

  const across = axis(true, gridTicks.xPixels, 0)
  axis(false, gridTicks.yPixels, across ? boxHeight + 6 : 0)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${lines.join("")}${labels.join("")}</svg>`
  return { svg, gridTicks }
}

export class VisionToolkitService {
  async execute(params: VisionInspectParams, ctx: Tool.Context): Promise<VisionToolExecutionResult> {
    if (params.action === "diff" && !params.comparePath) {
      throw new VisionToolkitError(
        "VISION_COMPARE_PATH_REQUIRED",
        "vision_inspect action='diff' requires comparePath (the candidate image to compare against filePath).",
      )
    }

    const { first, second, result } = await prepareDiagnostic(ctx, params)
    const { projectID } = first.location
    const primary = await publishRaster(first)
    if ("analysis" in result) {
      const { width, height, format, hasAlpha, analysis } = structuredClone(result)
      const payload = {
        action: "inspect" as const,
        file: primary.displayName,
        snapshots: [{ index: 0, ...primary.snapshot }],
        width,
        height,
        aspectRatio: Number((width / height).toFixed(4)),
        format,
        hasAlpha,
        visibleRatio: analysis.visibleRatio,
        opaqueRatio: analysis.opaqueRatio,
        contentPixelRatio: analysis.contentPixelRatio,
        uniqueColorBuckets: analysis.uniqueColorBuckets,
        background: analysis.background,
        contentBounds: analysis.contentBounds,
        palette: analysis.palette.slice(0, params.maxColors ?? 8),
      }
      return {
        title: `Inspect image ${primary.displayName} (${width}x${height})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        sources: [primary.sourcePayload],
      }
    }

    if ("divisions" in result) {
      const { width, height, divisions } = result
      const stem = path.parse(primary.displayName).name || "image"
      const filename = `${stem}.grid-${divisions}x${divisions}.png`
      const stored = await AttachmentStore.write(projectID, result.buffer, "image/png", filename, ctx.abort)
      const payload = {
        action: "grid" as const,
        file: primary.displayName,
        snapshots: [{ index: 0, ...primary.snapshot }],
        width,
        height,
        gridDivisions: divisions,
        gridTicks: structuredClone(result.gridTicks),
        normalizedStep: Number((1000 / divisions).toFixed(2)),
        pixelStepX: Number((width / divisions).toFixed(2)),
        pixelStepY: Number((height / divisions).toFixed(2)),
        gridImageUrl: stored.url,
        usageHint:
          "Pass snapshots[0].read to read for the original. gridTicks includes both edges. Top/left use normalized1000, bottom/right use xPixels and yPixels. Dense marks are thinned to fit. For exact crops choose distinct pixel boundaries on each axis and subtract start from end for width and height.",
      }
      return {
        title: `Coordinate grid ${primary.displayName} (${divisions}x${divisions})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        attachments: [{ type: "file", mime: stored.mime, filename: stored.filename, url: stored.url }],
        sources: [primary.sourcePayload],
      }
    }

    const candidate = await publishRaster(second!)

    const baseStem = path.parse(primary.displayName).name || "baseline"
    const candStem = path.parse(candidate.displayName).name || "candidate"
    const diffFilename = `${baseStem}-vs-${candStem}.diff.png`
    const storedDiff = await AttachmentStore.write(projectID, result.buffer, "image/png", diffFilename, ctx.abort)

    // No caller receives a mutable object owned by the shared computation.
    const report = structuredClone(result.report)
    const payload = {
      action: "diff" as const,
      snapshots: [{ index: 0, ...primary.snapshot }, { index: 1, ...candidate.snapshot }],
      baseline: {
        file: primary.displayName,
        ...report.comparisonDimensions,
      },
      candidate: {
        file: candidate.displayName,
        width: result.width,
        height: result.height,
      },
      dimensionsMatch: report.dimensionsMatch,
      comparisonDimensions: report.comparisonDimensions,
      threshold: result.threshold,
      overallScore: report.overallScore,
      ssimScore: Number(report.ssimScore.toFixed(4)),
      pixelDiffPercent: Number(report.pixelDiffPercent.toFixed(4)),
      mismatchedPixels: report.mismatchedPixels,
      totalPixels: report.totalPixels,
      ...report.regions,
      diffHeatmapUrl: storedDiff.url,
    }
    const summary = payload.exactChanges
      ? `${payload.exactChanges.changedPixels} changed px`
      : `${payload.mismatchedPixels} marked px after resize`
    return {
      title: `Visual diff ${primary.displayName} vs ${candidate.displayName} (SSIM ${payload.ssimScore}, ${summary})`,
      output: JSON.stringify(payload, null, 2),
      metadata: payload,
      attachments: [{ type: "file", mime: storedDiff.mime, filename: storedDiff.filename, url: storedDiff.url }],
      sources: [primary.sourcePayload, candidate.sourcePayload],
    }
  }
}

let singletonService: VisionToolkitService | undefined

export function getVisionToolkitService(): VisionToolkitService {
  singletonService ??= new VisionToolkitService()
  return singletonService
}

getVisionToolkitService.reset = () => {
  singletonService = undefined
}
