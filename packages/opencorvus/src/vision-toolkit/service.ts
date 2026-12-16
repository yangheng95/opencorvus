import * as nativeFs from "node:fs/promises"
import path from "node:path"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { evaluateVisual } from "@/browser-preview/visual/evaluate"
import { File } from "@/file"
import type { Message } from "@/session/message"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { AttachmentStore } from "@/storage/attachment-store"
import { executionFiles } from "@/tool/execution-files"
import { assertExternalDirectory, isSessionOwnedToolOutputTarget } from "@/tool/external-directory"
import { fileSource } from "@/tool/source"
import { Tool } from "@/tool/tool"
import { Filesystem } from "@/util/filesystem"
import { contentPixelRatio, decodePNGBuffer, uniqueColorBucketCount, type DecodedPNG } from "@/util/pixel-stats"
import {
  MAX_VISION_IMAGE_DIMENSION,
  MAX_VISION_IMAGE_PIXELS,
  VisionToolkitError,
  type DiffRegionEntry,
  type DominantColorEntry,
  type NormalizedBox1000,
  type PixelBox,
  type VisionInspectParams,
} from "./protocol"

type SharpFactory = typeof import("sharp", { with: { "resolution-mode": "require" } })
let sharpInstance: SharpFactory | undefined

function getSharp(): SharpFactory {
  sharpInstance ??= requireRuntimePackage<SharpFactory>("sharp")
  return sharpInstance
}

const BACKGROUND_TOLERANCE = 24
const DIFF_CLUSTER_CELL_PX = 32
const MAX_REPORTED_DIFF_REGIONS = 12

export interface VisionToolExecutionResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
  sources?: Message.SourcePayload[]
}

interface LoadedRasterImage {
  filepath: string
  displayName: string
  format: string
  hasAlpha: boolean
  pngBuffer: Buffer
  decoded: DecodedPNG
  sourcePayload: Message.SourcePayload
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

async function loadRasterImage(ctx: Tool.Context, rawPath: string): Promise<LoadedRasterImage> {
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
  if (mediaType === "image/svg+xml" || (mediaType && !mediaType.startsWith("image/") && mediaType !== "application/octet-stream")) {
    throw new VisionToolkitError(
      "VISION_UNSUPPORTED_MEDIA",
      `vision_inspect requires a raster image (PNG, JPEG, WebP, GIF, AVIF, TIFF, BMP); received ${mediaType} (${displayName}). Use read for SVG or text/document files.`,
    )
  }

  const rawBytes = Buffer.from(await files.readFile(filepath))
  ctx.abort.throwIfAborted()
  if (original) {
    AttachmentStore.createContentVerifier(original).finish(rawBytes)
  }

  const sharp = getSharp()
  let meta: Awaited<ReturnType<ReturnType<SharpFactory>["metadata"]>>
  try {
    meta = await sharp(rawBytes, { failOn: "error", pages: 1 }).metadata()
  } catch (cause) {
    throw new VisionToolkitError(
      "VISION_DECODE_FAILED",
      `Failed to decode raster image ${displayName}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
  }
  if (meta.format === "svg") {
    throw new VisionToolkitError(
      "VISION_UNSUPPORTED_MEDIA",
      `vision_inspect requires a raster image; ${displayName} is an SVG vector document. Use read to inspect SVG markup.`,
    )
  }
  const orientedWidth = meta.autoOrient?.width ?? meta.width ?? 0
  const orientedHeight = meta.autoOrient?.height ?? meta.height ?? 0
  if (orientedWidth <= 0 || orientedHeight <= 0) {
    throw new VisionToolkitError("VISION_DECODE_FAILED", `Image ${displayName} reported invalid zero dimensions.`)
  }
  if (
    orientedWidth > MAX_VISION_IMAGE_DIMENSION ||
    orientedHeight > MAX_VISION_IMAGE_DIMENSION ||
    orientedWidth * orientedHeight > MAX_VISION_IMAGE_PIXELS
  ) {
    throw new VisionToolkitError(
      "VISION_IMAGE_TOO_LARGE",
      `Image ${displayName} (${orientedWidth}x${orientedHeight}) exceeds vision_inspect safety budget (${MAX_VISION_IMAGE_DIMENSION}px max edge, ${MAX_VISION_IMAGE_PIXELS} max pixels).`,
    )
  }

  const pngBuffer = await sharp(rawBytes, { failOn: "error", pages: 1 }).autoOrient().png().toBuffer()
  ctx.abort.throwIfAborted()
  const decoded = await decodePNGBuffer(pngBuffer)

  return {
    filepath,
    displayName,
    format: meta.format ?? "png",
    hasAlpha: Boolean(meta.hasAlpha),
    pngBuffer,
    decoded,
    sourcePayload: fileSource({
      path: filepath,
      title: displayName,
      provider: "opencorvus-vision-toolkit",
      ...(original ? { origin: "attachment" as const } : {}),
    }),
  }
}

function srgbChannelToLinear(channel8: number): number {
  const s = channel8 / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function computeRelativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b)
}

export function computeContrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2))
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("")}`.toUpperCase()
}

export function pixelBoxToNormalized1000(box: PixelBox, imageWidth: number, imageHeight: number): NormalizedBox1000 {
  const x1 = Math.max(0, Math.min(999, Math.floor((box.x / imageWidth) * 1000)))
  const y1 = Math.max(0, Math.min(999, Math.floor((box.y / imageHeight) * 1000)))
  const x2 = Math.max(x1 + 1, Math.min(1000, Math.ceil(((box.x + box.width) / imageWidth) * 1000)))
  const y2 = Math.max(y1 + 1, Math.min(1000, Math.ceil(((box.y + box.height) / imageHeight) * 1000)))
  return { x1, y1, x2, y2 }
}

export function analyzeDecodedImage(
  decoded: DecodedPNG,
  maxColors: number,
): {
  transparentPixels: number
  opaqueRatio: number
  background: { hex: string; rgb: readonly [number, number, number]; relativeLuminance: number } | null
  contentBounds: { pixels: PixelBox; normalized1000: NormalizedBox1000 } | null
  palette: DominantColorEntry[]
} {
  const totalPixels = decoded.width * decoded.height
  const buckets = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>()
  let transparentPixels = 0

  for (let i = 0; i + 3 < decoded.data.length; i += 4) {
    const a = decoded.data[i + 3]!
    if (a < 16) {
      transparentPixels += 1
      continue
    }
    const r = decoded.data[i]!
    const g = decoded.data[i + 1]!
    const b = decoded.data[i + 2]!
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { count: 0, sumR: 0, sumG: 0, sumB: 0 }
      buckets.set(key, bucket)
    }
    bucket.count += 1
    bucket.sumR += r
    bucket.sumG += g
    bucket.sumB += b
  }

  const opaquePixels = totalPixels - transparentPixels
  const opaqueRatio = totalPixels > 0 ? Number((opaquePixels / totalPixels).toFixed(4)) : 0
  if (buckets.size === 0 || opaquePixels <= 0) {
    return {
      transparentPixels,
      opaqueRatio,
      background: null,
      contentBounds: null,
      palette: [],
    }
  }

  const sortedBuckets = [...buckets.values()].sort((a, b) => b.count - a.count)
  const modal = sortedBuckets[0]!
  const bgR = Math.round(modal.sumR / modal.count)
  const bgG = Math.round(modal.sumG / modal.count)
  const bgB = Math.round(modal.sumB / modal.count)
  const bgLuminance = computeRelativeLuminance(bgR, bgG, bgB)

  let minX = decoded.width
  let minY = decoded.height
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < decoded.height; y++) {
    for (let x = 0; x < decoded.width; x++) {
      const idx = (y * decoded.width + x) * 4
      if (decoded.data[idx + 3]! < 16) continue
      const dist = Math.max(
        Math.abs(decoded.data[idx]! - bgR),
        Math.abs(decoded.data[idx + 1]! - bgG),
        Math.abs(decoded.data[idx + 2]! - bgB),
      )
      if (dist > BACKGROUND_TOLERANCE) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
    }
  }

  const contentBounds =
    maxX >= minX && maxY >= minY
      ? (() => {
          const pixels: PixelBox = {
            x: minX,
            y: minY,
            width: maxX - minX + 1,
            height: maxY - minY + 1,
          }
          return {
            pixels,
            normalized1000: pixelBoxToNormalized1000(pixels, decoded.width, decoded.height),
          }
        })()
      : null

  const palette: DominantColorEntry[] = sortedBuckets.slice(0, maxColors).map((bucket) => {
    const r = Math.round(bucket.sumR / bucket.count)
    const g = Math.round(bucket.sumG / bucket.count)
    const b = Math.round(bucket.sumB / bucket.count)
    const lum = computeRelativeLuminance(r, g, b)
    const contrastVsWhite = computeContrastRatio(lum, 1)
    const contrastVsBlack = computeContrastRatio(lum, 0)
    const contrastVsBackground = computeContrastRatio(lum, bgLuminance)
    return {
      hex: rgbToHex(r, g, b),
      rgb: [r, g, b] as const,
      share: Number((bucket.count / opaquePixels).toFixed(4)),
      relativeLuminance: Number(lum.toFixed(4)),
      contrastVsWhite,
      contrastVsBlack,
      contrastVsBackground,
      wcagAA: {
        onWhite: contrastVsWhite >= 4.5,
        onBlack: contrastVsBlack >= 4.5,
        onBackground: contrastVsBackground >= 4.5,
      },
      wcagAALarge: {
        onWhite: contrastVsWhite >= 3,
        onBlack: contrastVsBlack >= 3,
        onBackground: contrastVsBackground >= 3,
      },
    }
  })

  return {
    transparentPixels,
    opaqueRatio,
    background: {
      hex: rgbToHex(bgR, bgG, bgB),
      rgb: [bgR, bgG, bgB] as const,
      relativeLuminance: Number(bgLuminance.toFixed(4)),
    },
    contentBounds,
    palette,
  }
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

export function clusterDiffRegions(diffImage: DecodedPNG): DiffRegionEntry[] {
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
  const regions: DiffRegionEntry[] = []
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
      regions.push({
        pixels,
        normalized1000: pixelBoxToNormalized1000(pixels, width, height),
        changedPixels,
      })
    }
  }

  return regions.sort((a, b) => b.changedPixels - a.changedPixels).slice(0, MAX_REPORTED_DIFF_REGIONS)
}

export class VisionToolkitService {
  async execute(params: VisionInspectParams, ctx: Tool.Context): Promise<VisionToolExecutionResult> {
    if (params.action === "diff" && !params.comparePath) {
      throw new VisionToolkitError(
        "VISION_COMPARE_PATH_REQUIRED",
        "vision_inspect action='diff' requires comparePath (the candidate image to compare against filePath).",
      )
    }

    const primary = await loadRasterImage(ctx, params.filePath)
    const projectID = Tool.requireExecutionAuthority(ctx).projectID

    if (params.action === "inspect") {
      const maxColors = params.maxColors ?? 8
      const analysis = analyzeDecodedImage(primary.decoded, maxColors)
      const ratio = Number(contentPixelRatio(primary.decoded).toFixed(4))
      const colorBuckets = uniqueColorBucketCount(primary.decoded)
      const payload = {
        action: "inspect" as const,
        file: primary.displayName,
        width: primary.decoded.width,
        height: primary.decoded.height,
        aspectRatio: Number((primary.decoded.width / primary.decoded.height).toFixed(4)),
        format: primary.format,
        hasAlpha: primary.hasAlpha,
        opaqueRatio: analysis.opaqueRatio,
        contentPixelRatio: ratio,
        uniqueColorBuckets: colorBuckets,
        background: analysis.background,
        contentBounds: analysis.contentBounds,
        palette: analysis.palette,
      }
      return {
        title: `Inspect image ${primary.displayName} (${primary.decoded.width}x${primary.decoded.height})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        sources: [primary.sourcePayload],
      }
    }

    if (params.action === "grid") {
      const divisions = params.gridDivisions ?? 10
      const svg = buildCoordinateGridSvg(primary.decoded.width, primary.decoded.height, divisions)
      const griddedBuffer = await getSharp()(primary.pngBuffer, { failOn: "error" })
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
        width: primary.decoded.width,
        height: primary.decoded.height,
        gridDivisions: divisions,
        normalizedStep: Number((1000 / divisions).toFixed(2)),
        pixelStepX: Number((primary.decoded.width / divisions).toFixed(2)),
        pixelStepY: Number((primary.decoded.height / divisions).toFixed(2)),
        gridImageUrl: stored.url,
        usageHint:
          "Top/left labels are 0..1000 normalized coordinates directly usable in read({ filePath, imageRegion: { x1, y1, x2, y2, zoom } }); bottom/right labels are oriented pixels.",
      }
      return {
        title: `Coordinate grid ${primary.displayName} (${divisions}x${divisions})`,
        output: JSON.stringify(payload, null, 2),
        metadata: payload,
        attachments: [{ type: "file", mime: stored.mime, filename: stored.filename, url: stored.url }],
        sources: [primary.sourcePayload],
      }
    }

    const candidate = await loadRasterImage(ctx, params.comparePath!)
    const threshold = params.threshold ?? 0.1
    const report = await evaluateVisual({
      originalImage: `data:image/png;base64,${primary.pngBuffer.toString("base64")}`,
      renderedImage: `data:image/png;base64,${candidate.pngBuffer.toString("base64")}`,
      threshold,
    })
    ctx.abort.throwIfAborted()

    const diffBase64 = report.diffImageDataUrl.slice("data:image/png;base64,".length)
    const diffBuffer = Buffer.from(diffBase64, "base64")
    const decodedDiff = await decodePNGBuffer(diffBuffer)
    const diffRegions = clusterDiffRegions(decodedDiff)

    const baseStem = path.parse(primary.displayName).name || "baseline"
    const candStem = path.parse(candidate.displayName).name || "candidate"
    const diffFilename = `${baseStem}-vs-${candStem}.diff.png`
    const storedDiff = await AttachmentStore.write(projectID, diffBuffer, "image/png", diffFilename, ctx.abort)

    const payload = {
      action: "diff" as const,
      baseline: {
        file: primary.displayName,
        width: primary.decoded.width,
        height: primary.decoded.height,
      },
      candidate: {
        file: candidate.displayName,
        width: candidate.decoded.width,
        height: candidate.decoded.height,
      },
      dimensionsMatch: report.dimensionsMatch,
      comparisonDimensions: report.comparisonDimensions,
      threshold,
      overallScore: report.overallScore,
      ssimScore: Number(report.ssimScore.toFixed(4)),
      pixelDiffPercent: Number(report.pixelDiffPercent.toFixed(4)),
      mismatchedPixels: report.mismatchedPixels,
      totalPixels: report.totalPixels,
      diffRegionCount: diffRegions.length,
      diffRegions,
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
