const IMAGE_PREVIEW_MIN_SCALE = 0.02
const IMAGE_PREVIEW_MAX_SCALE = 8
const IMAGE_PREVIEW_LONG_IMAGE_ASPECT_RATIO_MULTIPLIER = 1.4
const MAX_IMAGE_COPY_EDGE_PX = 8192

export function isSvgImageMime(mime: string): boolean {
  return /^image\/svg\+xml\b/i.test(mime.trim())
}

export function resolveImageCopyDimensions(
  naturalWidth: number,
  naturalHeight: number,
  fallback?: { width: number; height: number },
): ImagePreviewSize | null {
  const rawWidth = Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : fallback?.width ?? 0
  const rawHeight = Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : fallback?.height ?? 0
  if (!(rawWidth > 0) || !(rawHeight > 0)) return null
  const scale = Math.min(1, MAX_IMAGE_COPY_EDGE_PX / Math.max(rawWidth, rawHeight))
  return {
    width: Math.max(1, Math.round(rawWidth * scale)),
    height: Math.max(1, Math.round(rawHeight * scale)),
  }
}

export interface ImagePreviewSize {
  width: number
  height: number
}

export type ImagePreviewRotation = 0 | 90 | 180 | 270

/** Position within the available travel, so the first and last rows stay reachable at any size. */
export function imageScrollProgress(offset: number, travel: number, previous?: number): number {
  if (travel <= 0) return previous ?? 0.5
  // Scroll offsets can be fractional even though layout dimensions are rounded.
  if (offset < 1 && offset < travel / 2) return 0
  if (travel - offset < 1 && offset > travel / 2) return 1
  // Do not accumulate scroll rounding errors on successive changes of resolution.
  if (previous !== undefined && Math.abs(offset - previous * travel) < 1) return previous
  return offset / travel
}

export function orientedImagePreviewSize(size: ImagePreviewSize, rotation: ImagePreviewRotation): ImagePreviewSize {
  return rotation === 90 || rotation === 270 ? { width: size.height, height: size.width } : size
}

export function clampImagePreviewScale(value: number): number {
  return Math.min(IMAGE_PREVIEW_MAX_SCALE, Math.max(IMAGE_PREVIEW_MIN_SCALE, Number.isFinite(value) ? value : 1))
}

export function calculateImagePreviewFitScale(imageSize: ImagePreviewSize, viewportSize: ImagePreviewSize): number {
  if (imageSize.width <= 0 || imageSize.height <= 0 || viewportSize.width <= 0 || viewportSize.height <= 0) return 1
  return clampImagePreviewScale(
    Math.min(1, viewportSize.width / imageSize.width, viewportSize.height / imageSize.height),
  )
}

export function calculateImagePreviewWidthScale(imageSize: ImagePreviewSize, viewportSize: ImagePreviewSize): number {
  if (imageSize.width <= 0 || viewportSize.width <= 0) return 1
  return clampImagePreviewScale(Math.min(1, viewportSize.width / imageSize.width))
}

export function calculateImagePreviewOpenScale(imageSize: ImagePreviewSize, viewportSize: ImagePreviewSize): number {
  if (imageSize.width <= 0 || imageSize.height <= 0 || viewportSize.width <= 0 || viewportSize.height <= 0) return 1

  const imageAspectRatio = imageSize.height / imageSize.width
  const viewportAspectRatio = viewportSize.height / viewportSize.width
  // A wide canvas must not turn a square image into a scrolling document.
  if (imageAspectRatio > Math.max(1, viewportAspectRatio) * IMAGE_PREVIEW_LONG_IMAGE_ASPECT_RATIO_MULTIPLIER) {
    return calculateImagePreviewWidthScale(imageSize, viewportSize)
  }

  return calculateImagePreviewFitScale(imageSize, viewportSize)
}
