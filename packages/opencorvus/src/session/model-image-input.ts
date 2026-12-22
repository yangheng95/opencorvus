import { availableParallelism } from "node:os"
import z from "zod"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { NamedError } from "@opencorvus-ai/util/error"
import { requireRuntimePackage } from "@/runtime/package-require"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import { FifoPermitPool } from "@/util/queue"
import {
  MAX_MODEL_IMAGE_INPUT_DIMENSION,
  MODEL_IMAGE_INPUT_COMPRESSION_WARNING_RATIO,
  MODEL_IMAGE_INPUT_PIXEL_BUDGET,
  modelImageInputTargetDimensions,
  modelImagePixelSummary,
  modelImagePixelSummarySchema,
  type ModelImagePixelSummary,
} from "./model-image-pixel-summary"

export {
  MAX_MODEL_IMAGE_INPUT_DIMENSION,
  MODEL_IMAGE_INPUT_PIXEL_BUDGET,
  MODEL_IMAGE_INPUT_COMPRESSION_WARNING_RATIO,
  modelImageInputTargetDimensions,
  modelImagePixelSummary,
  modelImagePixelSummarySchema,
  type ModelImagePixelSummary,
} from "./model-image-pixel-summary"

type SharpFactory = typeof import("sharp", { with: { "resolution-mode": "require" } })
let sharpInstance: SharpFactory | undefined

function getSharp(): SharpFactory {
  sharpInstance ??= requireRuntimePackage<SharpFactory>("sharp")
  return sharpInstance
}

interface ImageDimensions {
  width: number
  height: number
  format: "png" | "jpeg" | "webp"
}

interface ModelImageBlankMarginCrop {
  originalWidth: number
  originalHeight: number
  width: number
  height: number
  trimOffsetLeft?: number
  trimOffsetTop?: number
}

interface ModelImageResize {
  inputWidth: number
  inputHeight: number
  width: number
  height: number
  scale: number
  maxDimension: number
  maxPixels: number
}

interface PreparedModelImageInput {
  mime: string
  bytes: Buffer
  dimensions?: ImageDimensions
  crop?: ModelImageBlankMarginCrop
  resize?: ModelImageResize
  note?: string
}

export const ModelImageInputTooLargeError = NamedError.create(
  "ModelImageInputTooLargeError",
  z.object({
    message: z.string(),
    mime: z.string(),
    source: z.string(),
    width: z.number(),
    height: z.number(),
    pixels: z.number().optional(),
    maxDimension: z.number(),
    maxPixels: z.number().optional(),
    originalWidth: z.number().optional(),
    originalHeight: z.number().optional(),
    blankMarginCrop: z
      .object({
        originalWidth: z.number(),
        originalHeight: z.number(),
        width: z.number(),
        height: z.number(),
        trimOffsetLeft: z.number().optional(),
        trimOffsetTop: z.number().optional(),
      })
      .optional(),
  }),
)

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function readModelImageDimensions(bytes: Buffer): ImageDimensions | undefined {
  return readPngDimensions(bytes) ?? readJpegDimensions(bytes) ?? readWebpDimensions(bytes)
}

function assertModelImageInputWithinLimits(input: ModelImageInput, crop?: ModelImageBlankMarginCrop): void {
  if (mediaInputModality(input.mime) !== "image") return
  const dimensions = readModelImageDimensions(input.bytes)
  if (!dimensions) return
  const maxDimension = input.maxDimension ?? MAX_MODEL_IMAGE_INPUT_DIMENSION
  const maxPixels = input.maxPixels ?? MODEL_IMAGE_INPUT_PIXEL_BUDGET
  const pixels = dimensions.width * dimensions.height
  if (dimensions.width <= maxDimension && dimensions.height <= maxDimension && pixels <= maxPixels) return
  const afterCrop = crop ? ` after blank-margin crop from ${crop.originalWidth}x${crop.originalHeight}` : ""
  throw new ModelImageInputTooLargeError({
    mime: input.mime,
    source: input.source,
    width: dimensions.width,
    height: dimensions.height,
    pixels,
    maxDimension,
    maxPixels,
    originalWidth: crop?.originalWidth,
    originalHeight: crop?.originalHeight,
    blankMarginCrop: crop,
    message:
      `Model image input too large: ${input.source} is ${dimensions.width}x${dimensions.height}${afterCrop} ` +
      `(${pixels} pixels, ${input.mime}); max supported dimension is ${maxDimension}px and ` +
      `max model image pixels is ${maxPixels}.`,
  })
}

interface ModelImageInput {
  mime: string
  bytes: Buffer
  source: string
  /** Canonical project URL from verification of these exact bytes in this request. */
  verifiedURL?: string
  /** Existing prepared images still needed later in this projection. */
  needsImage?: (url: string) => boolean
  maxDimension?: number
  maxPixels?: number
}

type PreparationMode = "single" | "tool" | "frame"
type ImageLimits = { maxDimension: number; maxPixels: number }

export async function prepareModelImageInput(input: ModelImageInput, signal?: AbortSignal): Promise<PreparedModelImageInput> {
  const parts = await prepareImageParts(input, "single", signal)
  return parts[0]!
}

export async function prepareModelToolImage(
  input: ModelImageInput & { preserveFrame?: boolean; interactive?: boolean }, signal?: AbortSignal,
): Promise<PreparedModelImageInput[]> {
  // These bytes are already the single canvas issued by the observation.
  // The active control and replay must use precisely the same pixel space.
  if (input.interactive) {
    signal?.throwIfAborted()
    const dimensions = readModelImageDimensions(input.bytes)
    if (!dimensions || input.mime !== `image/${dimensions.format}`) {
      throw new ModelImagePreparationError(input.source, input.mime, new Error("Invalid observation screenshot"))
    }
    return [{ mime: input.mime, bytes: input.bytes, dimensions }]
  }
  return prepareImageParts(input, input.preserveFrame ? "frame" : "tool", signal)
}

const LONG_IMAGE_ASPECT = 4
const TARGET_PANEL_ASPECT = 2
const MAX_IMAGE_PANELS = 4
const PANEL_EDGE_OVERLAP = 0.02

interface ImageRegion { left: number; top: number; width: number; height: number }

function longImageRegions(dimensions: ImageDimensions, scale: number): ImageRegion[] {
  const { width, height } = dimensions
  const length = Math.max(width, height)
  const aspect = length / Math.min(width, height)
  if (aspect < LONG_IMAGE_ASPECT || scale > 1 / MODEL_IMAGE_INPUT_COMPRESSION_WARNING_RATIO) return []
  const count = Math.min(MAX_IMAGE_PANELS, Math.ceil(aspect / TARGET_PANEL_ASPECT))
  const overlap = Math.ceil(length / count * PANEL_EDGE_OVERLAP)
  return Array.from({ length: count }, (_, i) => {
    const start = Math.max(0, Math.floor(i * length / count) - overlap)
    const end = Math.min(length, Math.floor((i + 1) * length / count) + overlap)
    return height > width
      ? { left: 0, top: start, width, height: end - start }
      : { left: start, top: 0, width: end - start, height }
  })
}

// Single views and panel sets compete for the same retained byte budget.
// Never keep a caller's label or the intermediate decoded raster here.
const preparedImages = createPreparedImageCache<Awaited<ReturnType<typeof encodeImageParts>>>(
  "tool",
  ({ parts }) => parts.reduce((sum, part) => sum + part.bytes.length, 0),
)

// Two large results can progress together. Limit each batch before it can
// fill the process queue with work from just one request.
const imageSlots = new FifoPermitPool(Math.min(10, availableParallelism()))
export const MODEL_IMAGE_BATCH_CONCURRENCY = Math.ceil(imageSlots.limit / 2)
const batchSlots = new WeakMap<AbortSignal, FifoPermitPool>()

function withImageSlot<T>(batch: AbortSignal | undefined, owner: AbortSignal | undefined, run: () => Promise<T>) {
  const enter = () => imageSlots.run(() => {
    owner?.throwIfAborted()
    return run()
  }, owner)
  if (!batch) return enter()
  let slots = batchSlots.get(batch)
  if (!slots) {
    slots = new FifoPermitPool(MODEL_IMAGE_BATCH_CONCURRENCY)
    batchSlots.set(batch, slots)
  }
  // The first batch identifies the resource share. The cache owner alone
  // can cancel work still needed by readers in other batches.
  return slots.run(enter, owner)
}

async function prepareImageParts(input: ModelImageInput, mode: PreparationMode, signal?: AbortSignal): Promise<PreparedModelImageInput[]> {
  signal?.throwIfAborted()
  if (mediaInputModality(input.mime) !== "image") {
    return [{ mime: input.mime, bytes: input.bytes }]
  }

  const maxDimension = input.maxDimension ?? MAX_MODEL_IMAGE_INPUT_DIMENSION
  const maxPixels = input.maxPixels ?? MODEL_IMAGE_INPUT_PIXEL_BUDGET
  const allowPanels = mode !== "single"
  const encode = (owner?: AbortSignal) => withImageSlot(signal, owner, () =>
    encodeImageParts(input, mode, { maxDimension, maxPixels }, owner))
  const { verifiedURL, needsImage } = input
  const work = verifiedURL
    ? preparedImages(
        JSON.stringify([verifiedURL, input.mime, mode, maxDimension, maxPixels]), encode, signal,
        needsImage ? cached => !!cached.verifiedURL && needsImage(cached.verifiedURL) : undefined,
      )
    : encode(signal)
  const { parts, dimensions, converted, views } = await work.catch((error: unknown) => {
    signal?.throwIfAborted()
    if (error instanceof ModelImagePreparationError) {
      throw new ModelImagePreparationError(input.source, input.mime, error.cause)
    }
    throw error
  })
  signal?.throwIfAborted()
  const first = parts[0]!
  const { crop, resize } = first
  const width = crop?.originalWidth ?? dimensions.width
  const height = crop?.originalHeight ?? dimensions.height
  const notes: string[] = []
  if (allowPanels) {
    notes.push(`upright ${width}x${height} px`)
    if (converted) notes.push(`converted from ${input.mime} to ${first.mime}`)
    if (parts.length > 1) {
      const direction = dimensions.height > dimensions.width ? "top to bottom" : "left to right"
      notes.push(`${parts.length} overlapping panels, ${direction}`)
    }
  } else if (converted) {
    notes.push(`[model-image-input] Converted ${input.source} from ${input.mime} to image/png ` +
      `(${width}x${height}) for provider input. Original attachment remains unchanged.`)
  }
  if (views.length) {
    const mapping = `upright bounds (zero-based) -> sent WxH: ${views.join(" | ")}`
    notes.push(crop && !allowPanels
      ? `[model-image-input] Cropped blank margins for ${input.source}; upright ${width}x${height} px; ${mapping}`
      : mapping)
  } else if (resize) {
    notes.push(allowPanels
      ? `sent ${resize.width}x${resize.height}`
      : `[model-image-input] Resized ${input.source} for model input: ${resize.inputWidth}x${resize.inputHeight} to ${resize.width}x${resize.height} (${resize.scale.toFixed(4)}x scale, max ${resize.maxDimension}px, pixel budget ${resize.maxPixels}). Original attachment remains unchanged.`)
  }
  if (!notes.length) return parts
  return [{ ...first, note: notes.join(allowPanels ? "; " : "\n") }, ...parts.slice(1)]
}

async function encodeImageParts(
  input: ModelImageInput,
  mode: PreparationMode,
  limits: ImageLimits,
  owner?: AbortSignal,
) {
  // Only codec failures belong to one attachment. Storage integrity, request
  // limits and programming errors outside the decoder retain their contracts.
  const decodeFailure = (cause: unknown): never => {
    owner?.throwIfAborted()
    throw new ModelImagePreparationError(input.verifiedURL ?? input.source, input.mime, cause)
  }
  const normalized = await decodeModelImage(input, mode === "frame", limits, owner).catch(decodeFailure)
  const { bytes, dimensions, crop } = normalized
  const regions = mode !== "single"
    ? longImageRegions(dimensions, modelImageInputTargetDimensions({ ...dimensions, ...limits }).scale)
    : []
  const views: string[] = []
  const parts: PreparedModelImageInput[] = []
  // Process one region at a time so a long document doesn't multiply peak decoder memory.
  for (const region of regions.length ? regions : [undefined]) {
    owner?.throwIfAborted()
    const resized = await resizeForModelInputLimits({
      bytes, ...limits, region, encode: normalized.encode, decodeFailure,
      dimensions: region ? { format: dimensions.format, width: region.width, height: region.height } : dimensions,
    })
    owner?.throwIfAborted()
    const output = resized?.bytes ?? bytes
    const resize = resized?.resize
    assertModelImageInputWithinLimits({ mime: normalized.mime, bytes: output, source: input.verifiedURL ?? input.source, ...limits }, crop)
    const sent = resized?.dimensions ?? dimensions
    if (crop || region) {
      const x = (region?.left ?? 0) - (crop?.trimOffsetLeft ?? 0)
      const y = (region?.top ?? 0) - (crop?.trimOffsetTop ?? 0)
      const { width, height } = region ?? dimensions
      views.push(`x[${x},${x + width}) y[${y},${y + height}) -> ${sent.width}x${sent.height}`)
    }
    parts.push({
      mime: normalized.mime,
      bytes: output,
      dimensions: sent,
      ...(crop ? { crop } : {}),
      ...(resize ? { resize } : {}),
    })
  }
  return { parts, dimensions, views, converted: normalized.converted, verifiedURL: input.verifiedURL }
}

export class ModelImagePreparationError extends Error {
  override readonly name = "ModelImagePreparationError"

  constructor(source: string, mime: string, cause: unknown) {
    super(`[model-image-input] Image unavailable: ${JSON.stringify(source)} (${mime}). The file could not be decoded for model input. No pixels from this file were included.`, { cause })
  }
}

// With exact white, line-art trimming, a single opaque non-white pixel on
// each edge proves the original bounds. Sharp owns every actual crop.
function contentTouchesAllEdges(data: Buffer, info: { width: number; height: number; channels: number }): boolean {
  const { width, height, channels } = info
  if (channels !== 3 && channels !== 4) return false
  const stride = width * channels
  function occupied(start: number, count: number, step: number) {
    for (let index = 0, offset = start; index < count; index++, offset += step) {
      if (channels === 4 && data[offset + 3] !== 255) continue
      if (data[offset] !== 255 || data[offset + 1] !== 255 || data[offset + 2] !== 255) return true
    }
    return false
  }
  return occupied(0, width, channels) && occupied((height - 1) * stride, width, channels) &&
    occupied(0, height, stride) && occupied(stride - channels, height, stride)
}

function opaqueBytes(data: Buffer, channels: 1 | 4) {
  for (let i = channels - 1; i < data.length; i += channels) {
    if (data[i] !== 255) return false
  }
  return true
}

// Each extract can restart a sequential decoder. Bound both the number of
// passes and the temporary buffer (one byte per pixel instead of four).
const MAX_OPACITY_STRIPS = 5

async function originalIsOpaque(
  pipeline: ReturnType<SharpFactory>,
  metadata: { width: number; height: number; depth: string },
  owner?: AbortSignal,
) {
  const { width, height, depth } = metadata
  const rows = Math.floor(4 * MODEL_IMAGE_INPUT_PIXEL_BUDGET / width)
  if (depth !== "uchar" || height > rows * MAX_OPACITY_STRIPS) return (await pipeline.stats()).isOpaque
  for (let top = 0; top < height; top += rows) {
    const alpha = await pipeline.clone()
      .extract({ top, left: 0, width, height: Math.min(rows, height - top) })
      .extractChannel("alpha").raw().toBuffer()
    owner?.throwIfAborted()
    if (!opaqueBytes(alpha, 1)) return false
  }
  return true
}

// Sharp identifies the container but not the WebP bitstream. Walk the padded
// chunks up to the first decoded frame, skipping profiles and alpha payloads.
function losslessWebpFrame(bytes: Buffer): boolean {
  let end = bytes.length
  for (let offset = 12; offset + 8 <= end;) {
    const tag = bytes.toString("latin1", offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const payload = offset + 8
    if (payload + size > end) return false
    if (tag === "VP8L") return true
    if (tag === "VP8 ") return false
    if (tag === "ANMF") {
      // Frame coordinates, duration and flags precede its nested chunks.
      offset = payload + 16
      end = payload + size
    } else {
      offset = payload + size + (size & 1)
    }
  }
  return false
}

type ModelViewEncoder = (view: ReturnType<SharpFactory>) => ReturnType<SharpFactory>

// Select once from the original. A crop, rotation or intermediate resize
// must not discard color detail before the final panel is encoded.
function modelViewEncoder(
  format: ImageDimensions["format"],
  source: Buffer,
  metadata: { channels: number; chromaSubsampling?: string },
): ModelViewEncoder {
  const sampling = metadata.chromaSubsampling
  if (format === "jpeg" && metadata.channels > 1 && (sampling === "4:4:4" || sampling === "4:4:4:4")) {
    return view => view.jpeg({ chromaSubsampling: "4:4:4" })
  }
  if (format === "webp" && losslessWebpFrame(source)) return view => view.webp({ lossless: true, effort: 0 })
  return view => view.toFormat(format)
}

async function decodeModelImage(input: ModelImageInput, preserveFrame: boolean, limits: ImageLimits, owner?: AbortSignal) {
  const pipeline = getSharp()(input.bytes, { failOn: "error", pages: 1 })
  const metadata = await pipeline.metadata()
  owner?.throwIfAborted()
  const original = metadata.format
  const supported = original === "jpeg" || original === "png" || original === "webp"
  const format: ImageDimensions["format"] = supported ? original : "png"
  const encode = modelViewEncoder(format, input.bytes, metadata)
  const mime = `image/${format}`
  const orient = metadata.orientation !== undefined && metadata.orientation > 1 && metadata.orientation <= 8
  const { width, height } = metadata.autoOrient
  const canTrim = !preserveFrame && width >= 3 && height >= 3
  const unchanged = { mime, encode, bytes: input.bytes, dimensions: { format, width, height }, converted: false, crop: undefined }
  // When the final views must decode the original, avoid first encoding and
  // discarding a full-size copy. Inputs sent unchanged still decode below.
  if (supported && !orient && !canTrim && modelImageInputTargetDimensions({ width, height, ...limits }).scale < 1) {
    return unchanged
  }
  let checkOpacity = metadata.hasAlpha
  // Fully decode before reuse. Bound the temporary RGB(A) buffer by the
  // single-image budget and compare only in the original colour space.
  if (supported && !orient && width * height <= MODEL_IMAGE_INPUT_PIXEL_BUDGET &&
      metadata.space === "srgb" && metadata.depth === "uchar" && !metadata.hasProfile) {
    const { data, info } = await pipeline.clone().raw().toBuffer({ resolveWithObject: true })
    owner?.throwIfAborted()
    if (!canTrim || contentTouchesAllEdges(data, info)) return unchanged
    // Opaque white can be the subject on a transparent canvas. A file with
    // an alpha channel can also be an entirely opaque page with white margins.
    if (info.channels === 4) {
      if (!opaqueBytes(data, 4)) return unchanged
      checkOpacity = false
    }
  }
  const upright = orient ? pipeline.clone().autoOrient() : pipeline
  const view = canTrim ? upright.clone().trim({ background: "white", threshold: 0, lineArt: true }) : upright
  const { data, info } = await encode(view).toBuffer({ resolveWithObject: true })
  owner?.throwIfAborted()
  const cropped = info.width !== width || info.height !== height
  let crop: ModelImageBlankMarginCrop | undefined
  if (cropped) {
    // For other formats and oversized inputs, check the original only when
    // trimming would remove pixels. Keep large raw samples out of JS memory.
    if (checkOpacity && !(await originalIsOpaque(pipeline, metadata, owner))) {
      owner?.throwIfAborted()
      if (supported && !orient) return unchanged
      return { ...unchanged, bytes: await encode(upright).toBuffer(), converted: !supported }
    }
    // Sharp trims in stored pixel coordinates before applying EXIF. Swap
    // axes first, then reflect each interval about the upright image edge.
    const orientation = metadata.orientation ?? 1
    const swap = orientation >= 5 && orientation <= 8
    const x = (swap ? info.trimOffsetTop : info.trimOffsetLeft) ?? 0
    const y = (swap ? info.trimOffsetLeft : info.trimOffsetTop) ?? 0
    crop = {
      originalWidth: width,
      originalHeight: height,
      width: info.width,
      height: info.height,
      trimOffsetLeft: [2, 3, 6, 7].includes(orientation) ? info.width - width - x : x,
      trimOffsetTop: [3, 4, 7, 8].includes(orientation) ? info.height - height - y : y,
    }
  }
  return {
    mime, encode, crop, converted: !supported,
    bytes: supported && !orient && !cropped ? input.bytes : data,
    dimensions: { format, width: info.width, height: info.height },
  }
}

async function resizeForModelInputLimits(input: ImageLimits & {
  bytes: Buffer
  encode: ModelViewEncoder
  decodeFailure: (cause: unknown) => never
  region?: ImageRegion
  dimensions: ImageDimensions
}): Promise<{ bytes: Buffer; dimensions: ImageDimensions; resize: ModelImageResize } | undefined> {
  const target = modelImageInputTargetDimensions({
    width: input.dimensions.width,
    height: input.dimensions.height,
    maxDimension: input.maxDimension,
    maxPixels: input.maxPixels,
  })
  if (!input.region && target.width === input.dimensions.width && target.height === input.dimensions.height) return undefined
  const pipeline = getSharp()(input.bytes, { failOn: "error" })
  if (input.region) pipeline.extract(input.region)
  pipeline.resize({ width: target.width, height: target.height, fit: "inside", withoutEnlargement: true })
  const { data, info } = await input.encode(pipeline).toBuffer({ resolveWithObject: true }).catch(input.decodeFailure)
  const dimensions = readModelImageDimensions(data) ?? {
    format: input.dimensions.format,
    width: info.width,
    height: info.height,
  }
  return {
    bytes: data,
    dimensions,
    resize: {
      inputWidth: input.dimensions.width,
      inputHeight: input.dimensions.height,
      width: dimensions.width,
      height: dimensions.height,
      scale: Math.min(dimensions.width / input.dimensions.width, dimensions.height / input.dimensions.height),
      maxDimension: input.maxDimension,
      maxPixels: input.maxPixels,
    },
  }
}

function readPngDimensions(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 24) return undefined
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined
  if (bytes.readUInt32BE(8) !== 13 || bytes.subarray(12, 16).toString("ascii") !== "IHDR") return undefined
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width <= 0 || height <= 0) return undefined
  return { format: "png", width, height }
}

function readJpegDimensions(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) return undefined
    const marker = bytes[offset + 1]
    offset += 2
    if (marker === undefined) return undefined
    if (marker === 0xd8 || marker === 0xd9) continue
    if (offset + 2 > bytes.length) return undefined
    const segmentLength = bytes.readUInt16BE(offset)
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return undefined
    if (isJpegStartOfFrame(marker)) {
      if (segmentLength < 7) return undefined
      const height = bytes.readUInt16BE(offset + 3)
      const width = bytes.readUInt16BE(offset + 5)
      if (width <= 0 || height <= 0) return undefined
      return { format: "jpeg", width, height }
    }
    offset += segmentLength
  }
  return undefined
}

function isJpegStartOfFrame(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  )
}

function readWebpDimensions(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 16) return undefined
  if (bytes.subarray(0, 4).toString("ascii") !== "RIFF" || bytes.subarray(8, 12).toString("ascii") !== "WEBP") {
    return undefined
  }
  const chunk = bytes.subarray(12, 16).toString("ascii")
  if (chunk === "VP8X") {
    if (bytes.length < 30) return undefined
    const width = 1 + bytes.readUIntLE(24, 3)
    const height = 1 + bytes.readUIntLE(27, 3)
    return { format: "webp", width, height }
  }
  if (chunk === "VP8 ") {
    if (bytes.length < 30) return undefined
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined
    const width = bytes.readUInt16LE(26) & 0x3fff
    const height = bytes.readUInt16LE(28) & 0x3fff
    if (width <= 0 || height <= 0) return undefined
    return { format: "webp", width, height }
  }
  if (chunk === "VP8L") {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return undefined
    const b0 = bytes[21]
    const b1 = bytes[22]
    const b2 = bytes[23]
    const b3 = bytes[24]
    const width = 1 + (((b1 & 0x3f) << 8) | b0)
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10))
    return { format: "webp", width, height }
  }
  return undefined
}
