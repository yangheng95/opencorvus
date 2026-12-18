import * as nativeFs from "node:fs/promises"
import path from "node:path"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { encodeVisualDiff, withVisualComparison, withVisualInspection } from "@/browser-preview/visual/evaluate"
import { File } from "@/file"
import type { Message } from "@/session/message"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { AttachmentStore } from "@/storage/attachment-store"
import { executionFiles } from "@/tool/execution-files"
import { assertExternalDirectory, isSessionOwnedToolOutputTarget } from "@/tool/external-directory"
import { fileSource } from "@/tool/source"
import { Tool } from "@/tool/tool"
import { awaitWithAbort } from "@/util/abort"
import { Filesystem } from "@/util/filesystem"
import { inspectedImageRead, isRasterFormat, rasterSourceKind } from "@/util/image-region"
import { LruCache } from "@/util/lru-cache"
import type { DecodedPNG } from "@/util/pixel-stats"
import { imageBounds, type ImageSize } from "./measurement"
import { MAX_PREPARED_IMAGES } from "@/util/prepared-image-cache"
import {
  MAX_VISION_COLORS,
  MAX_VISION_IMAGE_DIMENSION,
  MAX_VISION_IMAGE_PIXELS,
  VisionToolkitError,
  type DiffRegionEntry,
  type PixelBox,
  type VisionInspectParams,
} from "./protocol"

type SharpFactory = typeof import("sharp", { with: { "resolution-mode": "require" } })
let sharpInstance: SharpFactory | undefined

function getSharp(): SharpFactory {
  sharpInstance ??= requireRuntimePackage<SharpFactory>("sharp")
  return sharpInstance
}

const DIFF_CLUSTER_CELL_PX = 32
const MAX_REPORTED_DIFF_REGIONS = 12

export interface VisionToolExecutionResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
  sources?: Message.SourcePayload[]
}

// Byte-identical inputs can have independent names even on a failed decode.
class RasterFailure extends Error {
  constructor(readonly forFile: (name: string) => VisionToolkitError) {
    super("Raster decode failed")
  }
}

async function decodeRasterImage(bytes: Buffer, output: "rgba" | "png", signal: AbortSignal) {
  const sharp = getSharp()
  try {
    const pipeline = sharp(bytes, { failOn: "error", pages: 1 })
    const meta = await pipeline.metadata()
    signal.throwIfAborted()
    if (!isRasterFormat(meta.format)) {
      throw new RasterFailure(displayName => new VisionToolkitError(
        "VISION_UNSUPPORTED_MEDIA",
        `vision_inspect requires a raster image. Use read to inspect the ${meta.format.toUpperCase()} document ${displayName}.`,
      ))
    }
    const orientedWidth = meta.autoOrient?.width ?? meta.width ?? 0
    const orientedHeight = meta.autoOrient?.height ?? meta.height ?? 0
    if (orientedWidth <= 0 || orientedHeight <= 0) {
      throw new RasterFailure(name => new VisionToolkitError("VISION_DECODE_FAILED", `Image ${name} reported invalid zero dimensions.`))
    }
    if (
      orientedWidth > MAX_VISION_IMAGE_DIMENSION ||
      orientedHeight > MAX_VISION_IMAGE_DIMENSION ||
      orientedWidth * orientedHeight > MAX_VISION_IMAGE_PIXELS
    ) {
      throw new RasterFailure(displayName => new VisionToolkitError(
        "VISION_IMAGE_TOO_LARGE",
        `Image ${displayName} (${orientedWidth}x${orientedHeight}) exceeds vision_inspect safety budget (${MAX_VISION_IMAGE_DIMENSION}px max edge, ${MAX_VISION_IMAGE_PIXELS} max pixels).`,
      ))
    }

    pipeline.autoOrient()
    // Inspection and comparison consume pixels. Only the grid compositor needs an upright PNG.
    const image = output === "rgba"
      ? pipeline.toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" })
      : pipeline.png()
    const { data, info } = await image.toBuffer({ resolveWithObject: true })
    signal.throwIfAborted()
    return { bytes: data, width: info.width, height: info.height, format: meta.format, hasAlpha: meta.hasAlpha }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof RasterFailure) throw cause
    throw new RasterFailure(displayName => new VisionToolkitError(
      "VISION_DECODE_FAILED",
      `Failed to decode raster image ${displayName}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    ))
  }
}

function resolveAttachmentPath(raw: string): ReturnType<typeof AttachmentStore.resolveReadLocator> {
  if (!raw) return undefined
  const located = AttachmentStore.resolveReadLocator(raw, Instance.project.id)
  if (located) return located
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(Instance.directory, raw)
  const stored = AttachmentStore.nameFromAbsolutePath(Instance.project.id, absolute)
  if (!stored) return undefined
  const canonical = AttachmentStore.resolveAbsolute(stored.projectID, stored.name)
  return canonical ? { path: canonical, ...stored } : undefined
}

function isMissingFileError(error: unknown): boolean {
  const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
  return code === "ENOENT" || code === "ENOTDIR"
}

interface RasterInput {
  bytes: Buffer
  location: RasterLocation
  signal: AbortSignal
}

function preparePng(input: RasterInput) {
  return decodeRasterImage(input.bytes, "png", input.signal)
}

async function namedRaster<T>(input: RasterInput, prepare: (input: RasterInput) => Promise<T>) {
  try {
    return await prepare(input)
  } catch (cause) {
    input.signal.throwIfAborted()
    if (cause instanceof RasterFailure) throw cause.forFile(input.location.displayName)
    throw cause
  }
}

function measureImage(source: Buffer, signal: AbortSignal) {
  return withVisualInspection(signal, async inspect => {
    const { width, height, format, hasAlpha, bytes } = await decodeRasterImage(source, "rgba", signal)
    const analysis = await inspect({ width, height, data: bytes }, MAX_VISION_COLORS)
    return { width, height, format, hasAlpha, analysis }
  })
}

type Inspection = Awaited<ReturnType<typeof measureImage>>
const inspections = new LruCache<string, Inspection>(MAX_PREPARED_IMAGES.tool)
const measuring = new Map<string, { owner: AbortController; result: Promise<Inspection>; readers: number }>()

async function prepareInspection(input: RasterInput) {
  input.signal.throwIfAborted()
  const { projectID, original, declaredMime } = input.location
  const sha = original?.sha ?? AttachmentStore.describe(projectID, input.bytes, declaredMime).reference.sha
  const key = JSON.stringify([projectID, sha])
  const cached = inspections.get(key)
  if (cached) return structuredClone(cached)

  let job = measuring.get(key)
  if (!job) {
    const owner = new AbortController()
    const result = measureImage(input.bytes, owner.signal).then(report => {
      owner.signal.throwIfAborted()
      inspections.set(key, report)
      return report
    }).finally(() => {
      if (measuring.get(key)?.owner === owner) measuring.delete(key)
    })
    job = { owner, result, readers: 0 }
    measuring.set(key, job)
  }
  job.readers++
  try {
    const report = await awaitWithAbort(job.result, input.signal)
    input.signal.throwIfAborted()
    return structuredClone(report)
  } finally {
    job.readers--
    if (job.readers === 0 && measuring.get(key) === job) {
      // A retry must not attach to a retiring worker. Only its last reader
      // waits for physical cleanup, preserving the caller's own stop reason.
      measuring.delete(key)
      job.owner.abort(input.signal.reason)
      await Promise.allSettled([job.result])
    }
  }
}

async function locateRaster(ctx: Tool.Context, rawPath: string) {
  ctx.abort.throwIfAborted()
  const location = resolveAttachmentPath(rawPath)
  const filepath = location?.path ?? (path.isAbsolute(rawPath) ? rawPath : path.resolve(Instance.directory, rawPath))
  const owned = await isSessionOwnedToolOutputTarget(ctx, filepath)
  await assertExternalDirectory(ctx, filepath)
  const adapter = executionFiles(ctx)
  const files = owned ? (nativeFs as unknown as ReturnType<typeof executionFiles>) : adapter
  const stat = await files.stat(filepath).catch((error) => {
    if (isMissingFileError(error)) return undefined
    throw error
  })
  if (!stat) {
    throw new File.EntryNotFoundError({ path: filepath, message: `File not found: ${filepath}` })
  }
  if (!stat.isFile()) {
    throw new VisionToolkitError(
      "VISION_UNSUPPORTED_MEDIA",
      `vision_inspect requires a regular raster image file, got directory or special entry: ${filepath}`,
    )
  }
  const original = location
    ? await AttachmentStore.readReference(location.projectID, location.name, ctx.abort)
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

async function readRaster(location: RasterLocation, signal: AbortSignal): Promise<RasterInput> {
  signal.throwIfAborted()
  const { files, filepath, original } = location
  const bytes = await files.readFile(filepath)
  signal.throwIfAborted()
  if (original) AttachmentStore.createContentVerifier(original).finish(bytes)
  return { bytes, location, signal }
}

async function publishRaster(input: RasterInput) {
  const { original, filepath, displayName, rawPath, projectID, declaredMime, sourceProjectID } = input.location
  input.signal.throwIfAborted()
  // Bind the exact input we decoded. The path may already point to the
  // next revision, and neither a grid nor a heatmap is the input image.
  const filename = original ? displayName : path.basename(filepath)
  const source = original && sourceProjectID === projectID
    ? { ...original, filename }
    : await AttachmentStore.write(projectID, input.bytes, declaredMime, filename, input.signal)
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

async function loadRasterImage<T>(ctx: Tool.Context, rawPath: string, prepare: (input: RasterInput) => Promise<T>) {
  const location = await locateRaster(ctx, rawPath)
  const input = await readRaster(location, ctx.abort)
  const image = await namedRaster(input, prepare)
  return { ...image, ...await publishRaster(input) }
}

async function prepareComparisonImage(location: RasterLocation, signal: AbortSignal) {
  const input = await readRaster(location, signal)
  const { bytes: data, width, height } = await namedRaster(input, sample => decodeRasterImage(sample.bytes, "rgba", sample.signal))
  return { image: { data, width, height }, source: { input, width, height } }
}

export function buildCoordinateGridSvg(width: number, height: number, divisions: number): string {
  const fontSize = Math.max(11, Math.min(16, Math.round(Math.min(width, height) / 48)))
  const stroke = Math.max(1, Math.round(Math.min(width, height) / 600))
  const elements: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  ]

  for (let step = 1; step < divisions; step++) {
    const norm = Math.round((step / divisions) * 1000)
    const x = Math.round((step / divisions) * width)
    const y = Math.round((step / divisions) * height)
    const isMid = step * 2 === divisions
    const color = isMid ? "#FF4081" : "#00E5FF"
    const dash = isMid ? "" : ` stroke-dasharray="${stroke * 4},${stroke * 3}"`

    // Dual-stroke halo guarantees legibility over both pure white and pure black UI screenshots.
    elements.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="rgba(0,0,0,0.62)" stroke-width="${stroke * 2.5}"/>`,
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${color}" stroke-width="${stroke}"${dash}/>`,
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="rgba(0,0,0,0.62)" stroke-width="${stroke * 2.5}"/>`,
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${color}" stroke-width="${stroke}"${dash}/>`,
    )

    const topLabel = `${norm}`
    const topBoxW = Math.max(28, topLabel.length * Math.round(fontSize * 0.66) + 10)
    const topBoxH = fontSize + 6
    const topX = Math.max(2, Math.min(width - topBoxW - 2, x - Math.round(topBoxW / 2)))
    elements.push(
      `<rect x="${topX}" y="3" width="${topBoxW}" height="${topBoxH}" rx="3" fill="rgba(15,23,42,0.88)" stroke="${color}" stroke-width="1"/>`,
      `<text x="${topX + Math.round(topBoxW / 2)}" y="${3 + fontSize}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="#FFFFFF">${topLabel}</text>`,
    )

    const leftLabel = `${norm}`
    const leftBoxW = Math.max(28, leftLabel.length * Math.round(fontSize * 0.66) + 10)
    const leftBoxH = fontSize + 6
    const leftY = Math.max(topBoxH + 6, Math.min(height - leftBoxH - 2, y - Math.round(leftBoxH / 2)))
    elements.push(
      `<rect x="3" y="${leftY}" width="${leftBoxW}" height="${leftBoxH}" rx="3" fill="rgba(15,23,42,0.88)" stroke="${color}" stroke-width="1"/>`,
      `<text x="${3 + Math.round(leftBoxW / 2)}" y="${leftY + fontSize}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="#FFFFFF">${leftLabel}</text>`,
    )

    const pxXLabel = `${x}px`
    const pxXBoxW = Math.max(36, pxXLabel.length * Math.round(fontSize * 0.64) + 10)
    const botX = Math.max(2, Math.min(width - pxXBoxW - 2, x - Math.round(pxXBoxW / 2)))
    const botY = Math.max(3, height - topBoxH - 3)
    elements.push(
      `<rect x="${botX}" y="${botY}" width="${pxXBoxW}" height="${topBoxH}" rx="3" fill="rgba(15,23,42,0.84)"/>`,
      `<text x="${botX + Math.round(pxXBoxW / 2)}" y="${botY + fontSize}" text-anchor="middle" font-family="monospace" font-size="${Math.max(10, fontSize - 1)}" fill="#E2E8F0">${pxXLabel}</text>`,
    )

    const pxYLabel = `${y}px`
    const pxYBoxW = Math.max(36, pxYLabel.length * Math.round(fontSize * 0.64) + 10)
    const rightX = Math.max(3, width - pxYBoxW - 3)
    elements.push(
      `<rect x="${rightX}" y="${leftY}" width="${pxYBoxW}" height="${leftBoxH}" rx="3" fill="rgba(15,23,42,0.84)"/>`,
      `<text x="${rightX + Math.round(pxYBoxW / 2)}" y="${leftY + fontSize}" text-anchor="middle" font-family="monospace" font-size="${Math.max(10, fontSize - 1)}" fill="#E2E8F0">${pxYLabel}</text>`,
    )
  }

  elements.push("</svg>")
  return elements.join("")
}

function clusterDiffRegions(diffImage: DecodedPNG) {
  const { width, height, data } = diffImage
  if (width <= 0 || height <= 0) return []
  const cols = Math.ceil(width / DIFF_CLUSTER_CELL_PX)
  const rows = Math.ceil(height / DIFF_CLUSTER_CELL_PX)
  const cellCounts = new Int32Array(cols * rows)
  const cellMinX = new Int32Array(cols * rows).fill(width)
  const cellMinY = new Int32Array(cols * rows).fill(height)
  const cellMaxX = new Int32Array(cols * rows).fill(-1)
  const cellMaxY = new Int32Array(cols * rows).fill(-1)

  for (let y = 0; y < height; y++) {
    const rowOffset = Math.floor(y / DIFF_CLUSTER_CELL_PX) * cols
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      // pixelmatch default diffColor is pure red (255, 0, 0, 255); AA is yellow (255, 255, 0) and unchanged is gray.
      if (data[idx] === 255 && data[idx + 1] === 0 && data[idx + 2] === 0) {
        const cell = rowOffset + Math.floor(x / DIFF_CLUSTER_CELL_PX)
        cellCounts[cell]! += 1
        if (x < cellMinX[cell]!) cellMinX[cell] = x
        if (y < cellMinY[cell]!) cellMinY[cell] = y
        if (x > cellMaxX[cell]!) cellMaxX[cell] = x
        if (y > cellMaxY[cell]!) cellMaxY[cell] = y
      }
    }
  }

  const visited = new Uint8Array(cols * rows)
  const regions: Pick<DiffRegionEntry, "pixels" | "changedPixels">[] = []
  const queue: number[] = []

  for (let start = 0; start < cellCounts.length; start++) {
    if (cellCounts[start] === 0 || visited[start]) continue
    visited[start] = 1
    queue.length = 0
    queue.push(start)

    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1
    let changedPixels = 0

    while (queue.length > 0) {
      const curr = queue.pop()!
      changedPixels += cellCounts[curr]!
      if (cellMinX[curr]! < minX) minX = cellMinX[curr]!
      if (cellMinY[curr]! < minY) minY = cellMinY[curr]!
      if (cellMaxX[curr]! > maxX) maxX = cellMaxX[curr]!
      if (cellMaxY[curr]! > maxY) maxY = cellMaxY[curr]!

      const cr = Math.floor(curr / cols)
      const cc = curr % cols
      for (let dr = -1; dr <= 1; dr++) {
        const nr = cr + dr
        if (nr < 0 || nr >= rows) continue
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const nc = cc + dc
          if (nc < 0 || nc >= cols) continue
          const next = nr * cols + nc
          if (!visited[next] && cellCounts[next]! > 0) {
            visited[next] = 1
            queue.push(next)
          }
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const pixels: PixelBox = {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      }
      regions.push({ pixels, changedPixels })
    }
  }

  return regions.sort((a, b) => b.changedPixels - a.changedPixels)
}

function summarizeDiffRegions(image: DecodedPNG, candidate: ImageSize) {
  const regions = clusterDiffRegions(image)
  const diffRegionCount = regions.length
  const diffRegions = regions.slice(0, MAX_REPORTED_DIFF_REGIONS).map(({ pixels, changedPixels }) => ({
    ...imageBounds(pixels, image, candidate), changedPixels,
  }))
  const count = diffRegionCount - diffRegions.length
  if (!count) return { diffRegionCount, diffRegions, remainingDiffRegions: null }

  // The enclosing box can also contain gaps and already listed regions.
  // Only the omitted clusters contribute to its changed sample count.
  let x = image.width, y = image.height, right = 0, bottom = 0, changedPixels = 0
  for (let i = diffRegions.length; i < diffRegionCount; i++) {
    const region = regions[i]!
    const box = region.pixels
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
    changedPixels += region.changedPixels
  }
  const pixels = { x, y, width: right - x, height: bottom - y }
  const bounds = imageBounds(pixels, image, candidate)
  return { diffRegionCount, diffRegions, remainingDiffRegions: { count, changedPixels, bounds } }
}

export class VisionToolkitService {
  async execute(params: VisionInspectParams, ctx: Tool.Context): Promise<VisionToolExecutionResult> {
    if (params.action === "diff" && !params.comparePath) {
      throw new VisionToolkitError(
        "VISION_COMPARE_PATH_REQUIRED",
        "vision_inspect action='diff' requires comparePath (the candidate image to compare against filePath).",
      )
    }

    if (params.action === "inspect") {
      const primary = await loadRasterImage(ctx, params.filePath, prepareInspection)
      const { analysis } = primary
      const payload = {
        action: "inspect" as const,
        file: primary.displayName,
        snapshots: [{ index: 0, ...primary.snapshot }],
        width: primary.width,
        height: primary.height,
        aspectRatio: Number((primary.width / primary.height).toFixed(4)),
        format: primary.format,
        hasAlpha: primary.hasAlpha,
        visibleRatio: analysis.visibleRatio,
        opaqueRatio: analysis.opaqueRatio,
        contentPixelRatio: analysis.contentPixelRatio,
        uniqueColorBuckets: analysis.uniqueColorBuckets,
        background: analysis.background,
        contentBounds: analysis.contentBounds,
        palette: analysis.palette.slice(0, params.maxColors ?? 8),
      }
      return {
        title: `Inspect image ${primary.displayName} (${primary.width}x${primary.height})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        sources: [primary.sourcePayload],
      }
    }

    const projectID = Tool.requireExecutionAuthority(ctx).projectID
    if (params.action === "grid") {
      const primary = await loadRasterImage(ctx, params.filePath, preparePng)
      const divisions = params.gridDivisions ?? 10
      const svg = buildCoordinateGridSvg(primary.width, primary.height, divisions)
      const griddedBuffer = await getSharp()(primary.bytes, { failOn: "error" })
        .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
        .png()
        .toBuffer()
      ctx.abort.throwIfAborted()
      const stem = path.parse(primary.displayName).name || "image"
      const filename = `${stem}.grid-${divisions}x${divisions}.png`
      const stored = await AttachmentStore.write(projectID, griddedBuffer, "image/png", filename, ctx.abort)
      const payload = {
        action: "grid" as const,
        file: primary.displayName,
        snapshots: [{ index: 0, ...primary.snapshot }],
        width: primary.width,
        height: primary.height,
        gridDivisions: divisions,
        normalizedStep: Number((1000 / divisions).toFixed(2)),
        pixelStepX: Number((primary.width / divisions).toFixed(2)),
        pixelStepY: Number((primary.height / divisions).toFixed(2)),
        gridImageUrl: stored.url,
        usageHint:
          "Pass snapshots[0].read to read for the inspected original. For a crop, set its imageRegion using the top/left 0..1000 labels. Bottom/right labels are oriented pixels.",
      }
      return {
        title: `Coordinate grid ${primary.displayName} (${divisions}x${divisions})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        attachments: [{ type: "file", mime: stored.mime, filename: stored.filename, url: stored.url }],
        sources: [primary.sourcePayload],
      }
    }

    const threshold = params.threshold ?? 0.1
    // Attachment metadata and publication can wait on a file lock. Keep
    // those waits outside the shared comparison slots.
    const baseline = await locateRaster(ctx, params.filePath)
    const revision = await locateRaster(ctx, params.comparePath!)
    const { first, second, report, regions, diffBuffer } = await withVisualComparison(ctx.abort, async compare => {
      const { image: originalImage, source: first } = await prepareComparisonImage(baseline, ctx.abort)
      const { image: renderedImage, source: second } = await prepareComparisonImage(revision, ctx.abort)
      const { diffImage, ...report } = await compare({ originalImage, renderedImage, threshold })
      const regions = summarizeDiffRegions(diffImage, second)
      const diffBuffer = await encodeVisualDiff(diffImage, ctx.abort)
      return { first, second, report, regions, diffBuffer }
    })
    const primary = await publishRaster(first.input)
    const candidate = await publishRaster(second.input)

    const baseStem = path.parse(primary.displayName).name || "baseline"
    const candStem = path.parse(candidate.displayName).name || "candidate"
    const diffFilename = `${baseStem}-vs-${candStem}.diff.png`
    const storedDiff = await AttachmentStore.write(projectID, diffBuffer, "image/png", diffFilename, ctx.abort)

    const payload = {
      action: "diff" as const,
      snapshots: [{ index: 0, ...primary.snapshot }, { index: 1, ...candidate.snapshot }],
      baseline: {
        file: primary.displayName,
        width: first.width,
        height: first.height,
      },
      candidate: {
        file: candidate.displayName,
        width: second.width,
        height: second.height,
      },
      dimensionsMatch: report.dimensionsMatch,
      comparisonDimensions: report.comparisonDimensions,
      threshold,
      overallScore: report.overallScore,
      ssimScore: Number(report.ssimScore.toFixed(4)),
      pixelDiffPercent: Number(report.pixelDiffPercent.toFixed(4)),
      mismatchedPixels: report.mismatchedPixels,
      totalPixels: report.totalPixels,
      ...regions,
      diffHeatmapUrl: storedDiff.url,
    }
    return {
      title: `Visual diff ${primary.displayName} vs ${candidate.displayName} (SSIM ${payload.ssimScore}, diff ${payload.pixelDiffPercent}%)`,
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
