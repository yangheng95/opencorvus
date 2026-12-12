import z from "zod"
import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { NamedError } from "@opencorvus-ai/util/error"
import { requireRuntimePackage } from "@/runtime/package-require"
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

const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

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
  maxDimension?: number
  maxPixels?: number
}

export async function prepareModelImageInput(input: ModelImageInput): Promise<PreparedModelImageInput> {
  const parts = await prepareImageParts(input, false)
  return parts[0]!
}

export function prepareModelToolImage(input: ModelImageInput): Promise<PreparedModelImageInput[]> {
  return prepareImageParts(input, true)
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

async function prepareImageParts(input: ModelImageInput, allowPanels: boolean): Promise<PreparedModelImageInput[]> {
  if (mediaInputModality(input.mime) !== "image") {
    return [{ mime: input.mime, bytes: input.bytes }]
  }

  const normalized = await normalizeModelImageFormat(input)
  const originalDimensions = readModelImageDimensions(normalized.bytes)
  if (!originalDimensions) {
    assertModelImageInputWithinLimits({ ...input, mime: normalized.mime, bytes: normalized.bytes })
    return [{
      mime: normalized.mime,
      bytes: normalized.bytes,
      ...(normalized.note ? { note: normalized.note } : {}),
    }]
  }

  const processed = await orientAndTrim({
    mime: normalized.mime,
    bytes: normalized.bytes,
    originalDimensions,
  })
  const bytes = processed?.bytes ?? normalized.bytes
  const dimensions = readModelImageDimensions(bytes) ?? originalDimensions
  const crop = processed?.crop
  const maxDimension = input.maxDimension ?? MAX_MODEL_IMAGE_INPUT_DIMENSION
  const maxPixels = input.maxPixels ?? MODEL_IMAGE_INPUT_PIXEL_BUDGET
  const limits = { maxDimension, maxPixels }
  const regions = allowPanels
    ? longImageRegions(dimensions, modelImageInputTargetDimensions({ ...dimensions, ...limits }).scale)
    : []
  const notes: string[] = []
  if (normalized.note) notes.push(normalized.note)
  if (crop) {
    notes.push(
      `[model-image-input] Cropped blank margins for ${input.source}: original ${crop.originalWidth}x${crop.originalHeight}, model input ${crop.width}x${crop.height}. Original attachment remains unchanged.`,
    )
  }
  if (regions.length) {
    const direction = dimensions.height > dimensions.width ? "top to bottom" : "left to right"
    notes.push(`[model-image-input] ${input.source}: ${regions.length} overlapping panels, ${direction}, from one original. Adjacent edges repeat.`)
  }
  const parts: PreparedModelImageInput[] = []
  // Process one region at a time so a long document doesn't multiply peak decoder memory.
  for (const region of regions.length ? regions : [undefined]) {
    const resized = await resizeForModelInputLimits({
      mime: normalized.mime, bytes, source: input.source, ...limits, region,
      dimensions: region ? { format: dimensions.format, width: region.width, height: region.height } : dimensions,
    })
    const output = resized?.bytes ?? bytes
    const resize = resized?.resize
    assertModelImageInputWithinLimits({ mime: normalized.mime, bytes: output, source: input.source, ...limits }, crop)
    if (resize && !region) {
      notes.push(
        `[model-image-input] Resized ${input.source} for model input: ${resize.inputWidth}x${resize.inputHeight} to ${resize.width}x${resize.height} (${resize.scale.toFixed(4)}x scale, max ${resize.maxDimension}px, pixel budget ${resize.maxPixels}). Original attachment remains unchanged.`,
      )
    }
    parts.push({
      mime: normalized.mime,
      bytes: output,
      dimensions: resized?.dimensions ?? dimensions,
      ...(crop ? { crop } : {}),
      ...(resize ? { resize } : {}),
      ...(parts.length === 0 && notes.length ? { note: notes.join("\n") } : {}),
    })
  }
  return parts
}

async function normalizeModelImageFormat(input: {
  mime: string
  bytes: Buffer
  source: string
}): Promise<{ mime: string; bytes: Buffer; note?: string }> {
  const mime = baseMediaType(input.mime)
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp") {
    return { mime, bytes: input.bytes }
  }
  if (mime === "image/jpg") return { mime: "image/jpeg", bytes: input.bytes }

  const { data, info } = await sharp(input.bytes, { failOn: "error", pages: 1 })
    .autoOrient()
    .png()
    .toBuffer({ resolveWithObject: true })
  return {
    mime: "image/png",
    bytes: data,
    note:
      `[model-image-input] Converted ${input.source} from ${input.mime} to image/png ` +
      `(${info.width}x${info.height}) for provider input. Original attachment remains unchanged.`,
  }
}

async function orientAndTrim(input: {
  mime: string
  bytes: Buffer
  originalDimensions: ImageDimensions
}): Promise<{ bytes: Buffer; crop?: ModelImageBlankMarginCrop } | undefined> {
  const encoder = encoderForMime(input.mime)
  if (!encoder) return undefined
  const pipeline = sharp(input.bytes, { failOn: "error" })
  const metadata = await pipeline.metadata()
  const orient = metadata.orientation !== undefined && metadata.orientation > 1 && metadata.orientation <= 8
  const { width, height } = orient ? metadata.autoOrient : input.originalDimensions
  const trim = width >= 3 && height >= 3
  if (!orient && !trim) return undefined
  if (orient) pipeline.autoOrient()
  // A solid first row or column can be data. Keep thin marks and trim only pure white.
  if (trim) pipeline.trim({ background: "white", threshold: 0, lineArt: true })
  const { data, info } = await encoder(pipeline).toBuffer({ resolveWithObject: true })
  if (info.width <= 0 || info.height <= 0) return undefined
  // Mirroring and 180-degree turns change the pixels even when both dimensions stay the same.
  if (info.width === width && info.height === height) return orient ? { bytes: data } : undefined
  return {
    bytes: data,
    crop: {
      originalWidth: width,
      originalHeight: height,
      width: info.width,
      height: info.height,
      // Sharp's trim offsets are in the stored pixel coordinates.
      ...(!orient && typeof info.trimOffsetLeft === "number" ? { trimOffsetLeft: info.trimOffsetLeft } : {}),
      ...(!orient && typeof info.trimOffsetTop === "number" ? { trimOffsetTop: info.trimOffsetTop } : {}),
    },
  }
}

type SharpPipeline = ReturnType<typeof sharp>

function encoderForMime(mime: string): ((image: SharpPipeline) => SharpPipeline) | undefined {
  const normalized = baseMediaType(mime)
  switch (normalized) {
    case "image/png":
      return (image) => image.png()
    case "image/jpeg":
    case "image/jpg":
      return (image) => image.jpeg()
    case "image/webp":
      return (image) => image.webp()
    default:
      return undefined
  }
}

async function resizeForModelInputLimits(input: {
  mime: string
  bytes: Buffer
  region?: ImageRegion
  dimensions: ImageDimensions
  source: string
  maxDimension: number
  maxPixels: number
}): Promise<{ bytes: Buffer; dimensions: ImageDimensions; resize: ModelImageResize } | undefined> {
  const target = modelImageInputTargetDimensions({
    width: input.dimensions.width,
    height: input.dimensions.height,
    maxDimension: input.maxDimension,
    maxPixels: input.maxPixels,
  })
  if (!input.region && target.width === input.dimensions.width && target.height === input.dimensions.height) return undefined
  const encoder = encoderForMime(input.mime)
  if (!encoder) {
    throw new ModelImageInputTooLargeError({
      mime: input.mime,
      source: input.source,
      width: input.dimensions.width,
      height: input.dimensions.height,
      pixels: input.dimensions.width * input.dimensions.height,
      maxDimension: input.maxDimension,
      maxPixels: input.maxPixels,
      message:
        `Model image input too large: ${input.dimensions.width}x${input.dimensions.height} ` +
        `(${input.dimensions.width * input.dimensions.height} pixels, ${input.mime}); encoder unavailable for resize.`,
    })
  }
  const pipeline = sharp(input.bytes, { failOn: "error" })
  if (input.region) pipeline.extract(input.region)
  const { data, info } = await encoder(
    pipeline.resize({
      width: target.width,
      height: target.height,
      fit: "inside",
      withoutEnlargement: true,
    }),
  ).toBuffer({ resolveWithObject: true })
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
