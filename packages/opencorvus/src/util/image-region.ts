import { baseMediaType } from "@opencorvus-ai/util/mime"

export const IMAGE_REGION_SCALE = 1000

/** A generic binary can be probed on an explicit raster request, never inferred as a model image. */
export function rasterSourceKind(mediaType: string) {
  if (mediaType === "application/octet-stream") return "binary"
  // SVG and FlatBuffers schemas (.fbs) retain their text windows.
  if (mediaType.startsWith("image/") && mediaType !== "image/svg+xml" && mediaType !== "image/vnd.fastbidsheet")
    return "image"
}

/** For a previously decoded raster. A generic original keeps its declared
 * media type and needs an explicit region even to view the complete image. */
export function inspectedImageRead(filePath: string, mime: string) {
  return rasterSourceKind(baseMediaType(mime)) === "binary"
    ? { filePath, imageRegion: { x1: 0, y1: 0, x2: IMAGE_REGION_SCALE, y2: IMAGE_REGION_SCALE } }
    : { filePath }
}

/** Some image decoders can also rasterize vector documents. */
export function isRasterFormat(format: string) {
  return format !== "svg" && format !== "pdf"
}

// A read covers every pixel touched by its half-open interval.
export function regionStartPixel(size: number, edge: number) {
  return Math.floor(size * edge / IMAGE_REGION_SCALE)
}

export function regionEndPixel(size: number, edge: number) {
  return Math.ceil(size * edge / IMAGE_REGION_SCALE)
}

/** Encode a nonempty pixel interval for the tightest covering read. */
export function normalizedImageInterval(size: number, start: number, end: number): [number, number] {
  const from = start * IMAGE_REGION_SCALE / size
  const to = end * IMAGE_REGION_SCALE / size
  // Round inward only when the reader's outward rounding recovers the edge.
  const left = regionStartPixel(size, Math.ceil(from)) === start ? Math.ceil(from) : Math.floor(from)
  const right = regionEndPixel(size, Math.floor(to)) === end ? Math.floor(to) : Math.ceil(to)
  if (left < right) return [left, right]

  // A thin mark can straddle one tick. Keep the cheaper adjoining interval.
  const before = start - regionStartPixel(size, left - 1)
  const after = regionEndPixel(size, right + 1) - end
  return before <= after ? [left - 1, right] : [left, right + 1]
}
