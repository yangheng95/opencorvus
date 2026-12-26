import z from "zod"
import { requireRuntimePackage } from "../runtime/package-require"
import { MAX_MODEL_IMAGE_INPUT_DIMENSION, modelImageInputTargetDimensions } from "../session/model-image-pixel-summary"
import {
  IMAGE_REGION_SCALE,
  isRasterFormat,
  pixelRgbaHex,
  regionEndPixel,
  regionStartPixel,
} from "../util/image-region"
import { MAX_PREPARED_IMAGE_BYTES } from "../util/prepared-image-cache"

const imageEdge = z.number().int().min(0).max(IMAGE_REGION_SCALE)
const imageZoom = z.number().int().positive().max(MAX_MODEL_IMAGE_INPUT_DIMENSION).optional()
const pixelOrigin = z.number().int().nonnegative()
const pixelSize = z.number().int().positive()
export const imageRegion = z
  .union([
    z.strictObject({ x1: imageEdge, y1: imageEdge, x2: imageEdge, y2: imageEdge, zoom: imageZoom }),
    z.strictObject({ x: pixelOrigin, y: pixelOrigin, width: pixelSize, height: pixelSize, zoom: imageZoom }),
  ])
  .describe(
    "Oriented original, top left. Use x1,y1,x2,y2 on 0..1000 axes or x,y,width,height in exact zero-based pixels. A 1x1 crop reports pixelRGBA (#RRGGBBAA) before optional integer zoom.",
  )
  .optional()

export type ImageRegion = NonNullable<z.infer<typeof imageRegion>>

export function checkImageRegion(input: {
  imageRegion?: ImageRegion
  asAttachment?: boolean
  offset?: number
  column?: number
  limit?: number
}) {
  const region = input.imageRegion
  if (!region) return
  if (input.asAttachment || input.offset !== undefined || input.column !== undefined || input.limit !== undefined)
    throw new Error("imageRegion requires an image read without asAttachment or text pagination.")
  if ("x1" in region && (region.x2 <= region.x1 || region.y2 <= region.y1))
    throw new Error("imageRegion requires x1 < x2 and y1 < y2 on the oriented image.")
}

type RegionInfo = { width: number; height: number; hasAlpha: boolean; density?: number; plain: boolean }

export async function openRegionImage(bytes: Buffer, known?: RegionInfo) {
  const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
  try {
    const image = sharp(bytes, { failOn: "error", pages: 1 })
    if (known) return { sharp, image, info: known }
    const meta = await image.metadata()
    if (isRasterFormat(meta.format)) {
      const info = {
        ...meta.autoOrient,
        hasAlpha: meta.hasAlpha,
        density: meta.density,
        plain: !meta.density && meta.space === "srgb" && meta.depth === "uchar" && !meta.hasProfile,
      }
      return { sharp, image, info }
    }
  } catch (cause) {
    throw new Error("imageRegion requires a raster image file.", { cause })
  }
  throw new Error("imageRegion requires a raster image file.")
}

export function planRegion(region: ImageRegion, info: RegionInfo) {
  const { width: sourceWidth, height: sourceHeight } = info
  const left = "x" in region ? region.x : regionStartPixel(sourceWidth, region.x1)
  const top = "y" in region ? region.y : regionStartPixel(sourceHeight, region.y1)
  const width = "width" in region ? region.width : regionEndPixel(sourceWidth, region.x2) - left
  const height = "height" in region ? region.height : regionEndPixel(sourceHeight, region.y2) - top
  if (width > sourceWidth - left || height > sourceHeight - top) {
    return {
      error: `imageRegion pixel rectangle (${left},${top}) ${width}x${height} exceeds the ${sourceWidth}x${sourceHeight} oriented image.`,
    }
  }
  const zoom = region.zoom ?? 1
  const target = modelImageInputTargetDimensions({ width: width * zoom, height: height * zoom })
  const resize = target.width !== width || target.height !== height
  const enlarge = resize && target.width >= width && target.height >= height
  const singlePixel = width === 1 && height === 1
  // Zoom and point samples use oriented sRGB. Other native crops share a
  // window only when that preserves their color and density information.
  const reusable = enlarge || singlePixel || (!resize && info.plain)
  const key = JSON.stringify([left, top, width, height, target.width, target.height])
  return {
    pixels: { sourceWidth, sourceHeight, left, top, width, height },
    target,
    resize,
    enlarge,
    singlePixel,
    reusable,
    key,
  }
}

type RegionPlan = Extract<ReturnType<typeof planRegion>, { key: string }>

// Multiply before dividing so exact boundaries stay aligned when the model
// budget caps zoom. Copy straight RGBA to avoid premultiplying translucent colors.
function magnifyRgba(data: Buffer, width: number, height: number, target: { width: number; height: number }) {
  const source = new Uint32Array(data.buffer, data.byteOffset, width * height)
  const output = new Uint32Array(target.width * target.height)
  const columns = Uint32Array.from({ length: target.width }, (_, x) => Math.floor((x * width) / target.width))
  let previous = -1
  for (let y = 0; y < target.height; y++) {
    const row = Math.floor((y * height) / target.height) * width
    const start = y * target.width
    if (row === previous) {
      output.copyWithin(start, start - target.width, start)
    } else {
      for (let x = 0; x < target.width; x++) output[start + x] = source[row + columns[x]!]!
    }
    previous = row
  }
  return Buffer.from(output.buffer)
}

type RegionGroup<View> = {
  info: RegionInfo
  views: Map<string, View>
  decoded?: { left: number; top: number; width: number; height: number; data: Buffer; channels: 1 | 2 | 3 | 4 }
}

// Charge before decoding a shared window. Concurrent batches share only the
// byte ceiling, never any file data. Reads do not wait for other batches.
let activeRegionBytes = 0
export class RegionBatch<View> {
  readonly groups = new Map<string, RegionGroup<View>>()
  private bytes = 0

  reserve({ width, height }: { width: number; height: number }) {
    const size = width * height * 4
    if (size > MAX_PREPARED_IMAGE_BYTES - activeRegionBytes) return false
    activeRegionBytes += size
    this.bytes += size
    return true
  }

  [Symbol.dispose]() {
    this.groups.clear()
    activeRegionBytes -= this.bytes
    this.bytes = 0
  }
}

function sharedWindow<View>(plan: RegionPlan, group: RegionGroup<View>, later: ImageRegion[]) {
  let { left, top, width, height } = plan.pixels
  let right = left + width,
    bottom = top + height
  let more = false
  for (const region of later) {
    // A later read may see different bytes or dimensions. It validates its
    // own window when it runs, never against this speculative extent.
    const next = planRegion(region, group.info)
    if (!next.reusable || next.key === plan.key || group.views.has(next.key)) continue
    left = Math.min(left, next.pixels.left)
    top = Math.min(top, next.pixels.top)
    right = Math.max(right, next.pixels.left + next.pixels.width)
    bottom = Math.max(bottom, next.pixels.top + next.pixels.height)
    more = true
  }
  if (more) return { left, top, width: right - left, height: bottom - top }
}

export async function renderImageRegion<View>(
  abort: AbortSignal,
  input: Awaited<ReturnType<typeof openRegionImage>>,
  plan: RegionPlan,
  reuse?: { batch: RegionBatch<View>; group: RegionGroup<View>; later: ImageRegion[] },
) {
  abort.throwIfAborted()
  const { pixels, target, resize, enlarge, singlePixel } = plan
  const { left, top, width, height } = pixels
  if (reuse && !reuse.group.decoded) {
    const bounds = sharedWindow(plan, reuse.group, reuse.later)
    if (bounds && reuse.batch.reserve(bounds)) {
      const { data, info } = await input.image
        .autoOrient()
        .extract(bounds)
        .toColourspace("srgb")
        .raw({ depth: "uchar" })
        .toBuffer({ resolveWithObject: true })
      abort.throwIfAborted()
      reuse.group.decoded = { ...bounds, data, channels: info.channels }
    }
  }
  const saved = reuse?.group.decoded
  const x = left - (saved?.left ?? 0),
    y = top - (saved?.top ?? 0)
  let view =
    saved && x >= 0 && y >= 0 && x + width <= saved.width && y + height <= saved.height
      ? input
          .sharp(saved.data, { raw: { width: saved.width, height: saved.height, channels: saved.channels } })
          .extract({ left: x, top: y, width, height })
      : input.image.autoOrient().extract({ left, top, width, height })
  let pixelRGBA: string | undefined
  if (enlarge || singlePixel) {
    const data = await view.toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" }).toBuffer()
    abort.throwIfAborted()
    if (singlePixel) pixelRGBA = pixelRgbaHex(data, 0)
    view = input.sharp(enlarge ? magnifyRgba(data, width, height, target) : data, {
      raw: { width: target.width, height: target.height, channels: 4 },
    })
    if (!input.info.hasAlpha) view.removeAlpha()
    const { density } = input.info
    if (density !== undefined && density >= 1 && density <= 100_000) view.withDensity(density)
  } else if (resize) {
    view.resize(target.width, target.height, { fit: "fill", kernel: "lanczos3" })
  }
  const { data, info } = await view.png().toBuffer({ resolveWithObject: true })
  abort.throwIfAborted()
  return {
    data,
    box: { ...pixels, outputWidth: info.width, outputHeight: info.height, ...(pixelRGBA && { pixelRGBA }) },
  }
}
