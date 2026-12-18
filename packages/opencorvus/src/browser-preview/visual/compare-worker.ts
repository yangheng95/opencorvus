import { parentPort } from "node:worker_threads"
import { crc32 } from "node:zlib"
import pixelmatch from "pixelmatch"
import { getOptions, ssim } from "ssim.js"
import { analyzeDecodedImage } from "@/vision-toolkit/measurement"
import { PIXELMATCH_RED, summarizeDiffRegions } from "@/vision-toolkit/diff-regions"

export interface InspectionInput {
  width: number
  height: number
  pixels: Uint8Array<ArrayBuffer>
  maxColors: number
}

export type InspectionResult = ReturnType<typeof analyzeDecodedImage>

export interface ComparisonInput {
  width: number
  height: number
  original: Uint8Array<ArrayBuffer>
  rendered: Uint8Array<ArrayBuffer>
  threshold: number
  regionTarget?: { width: number; height: number; pixels: Uint8Array<ArrayBuffer> }
}

export interface ComparisonResult {
  mismatchedPixels: number
  ssimScore: number
  diff: Uint8Array<ArrayBuffer>
  regions?: ReturnType<typeof summarizeDiffRegions>
}

function reflected(index: number, length: number) {
  if (index < 0) return -index - 1
  return index < length ? index : 2 * length - index - 1
}

/**
 * Fuse BT.709 over white with the ssim.js symmetric box filter. Only the
 * centers at multiples of the stride survive the library's downsampling.
 * Round each luminance before the mean, then round the mean for Weber SSIM.
 */
function luminanceImage(src: { width: number; height: number; data: Uint8Array }, stride: number) {
  const width = Math.ceil(src.width / stride)
  const height = Math.ceil(src.height / stride)
  const data = new Uint8ClampedArray(width * height * 4)
  const offset = Math.floor(stride / 2)
  const weight = 1 / (stride * stride)
  const pixels = src.data
  let out = 0
  for (let y = 0; y < src.height; y += stride) {
    for (let x = 0; x < src.width; x += stride) {
      let sum = 0
      for (let dy = 0; dy < stride; dy++) {
        const row = reflected(y + dy - offset, src.height) * src.width
        for (let dx = 0; dx < stride; dx++) {
          const i = 4 * (row + reflected(x + dx - offset, src.width))
          const gray = 0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!
          sum += Math.round(255 + (gray - 255) * (pixels[i + 3]! / 255))
        }
      }
      // The public comparison API reads RGBA even for a gray image.
      data[out] = data[out + 1] = data[out + 2] = Math.round(sum * weight)
      data[out + 3] = 255
      out += 4
    }
  }
  return { width, height, data }
}

// Pixelmatch 6 looks one pixel away when testing an edge, then one
// further when checking the neighbors of an extremum in both images.
const AA_RADIUS = 2

function compareRows({ original, rendered, width, height, threshold }: ComparisonInput, diff: Uint8Array) {
  const stride = width * 4
  const paint = (from: number, to: number) => {
    const start = from * stride, end = to * stride
    return pixelmatch(original.subarray(start, end), rendered.subarray(start, end),
      diff.subarray(start, end), width, to - from, { threshold })
  }

  // A repeat needs context inside both ends and each adjoining call to
  // pixelmatch needs its own overlap. Only split if this saves work.
  const overlap = AA_RADIUS * 2
  const minimum = 2 * overlap + 1
  const repeats: { top: number; bottom: number; period: number }[] = []
  const seen = new Map<number, number>()
  function sameRows(first: number, second: number, rows: number) {
    const a = first * stride, b = second * stride, length = rows * stride
    return Buffer.compare(original.subarray(a, a + length), original.subarray(b, b + length)) === 0 &&
      Buffer.compare(rendered.subarray(a, a + length), rendered.subarray(b, b + length)) === 0
  }
  let start = 0
  for (let y = 0; y + minimum <= height && original !== rendered;) {
    const at = y * stride
    const key = crc32(original.subarray(at, at + stride), crc32(rendered.subarray(at, at + stride)))
    const prior = seen.get(key)
    if (prior === undefined) seen.set(key, y)
    // The row index is only a search hint. Verify all bytes on both sides.
    if (prior === undefined || !sameRows(prior, y, minimum)) {
      y++
      continue
    }
    const period = y - prior
    let end = y + minimum
    while (end < height && sameRows(end - period, end, 1)) end++
    paint(start, y + overlap)
    repeats.push({ top: y + AA_RADIUS, bottom: end - AA_RADIUS, period })
    start = end - overlap
    y = end
  }
  const count = paint(start, height)
  if (!repeats.length) return count
  // Restore after painting both margins. A period may be shorter than the
  // repeated interval, so later rows can depend on earlier copies.
  for (const { top, bottom, period } of repeats) {
    for (let y = top; y < bottom; y++) {
      const source = (y - period) * stride
      diff.copyWithin(y * stride, source, source + stride)
    }
  }
  const words = new Uint32Array(diff.buffer, diff.byteOffset, width * height)
  let marked = 0
  // Only exact opaque red is a mismatch in the default heatmap.
  for (let i = 0; i < words.length; i++) if (words[i] === PIXELMATCH_RED) marked++
  return marked
}

function compare(input: ComparisonInput): ComparisonResult {
  const { original, rendered, width, height, regionTarget } = input
  const diff = new Uint8Array(width * height * 4)
  const mismatchedPixels = compareRows(input, diff)
  const defaults = getOptions()
  const stride = Math.max(1, Math.round(Math.min(width, height) / defaults.maxSize!))
  const reference = luminanceImage({ width, height, data: original }, stride)
  const candidate = rendered === original ? reference : luminanceImage({ width, height, data: rendered }, stride)
  const windowSize = Math.min(defaults.windowSize, reference.width, reference.height)
  const ssimScore = ssim(reference, candidate, { windowSize, downsample: false }).mssim
  const regions = regionTarget && summarizeDiffRegions(input, regionTarget, diff)
  return { mismatchedPixels, ssimScore, diff, regions }
}

const port = parentPort!
port.on("message", (input: ComparisonInput | InspectionInput) => {
  if ("pixels" in input) {
    const { width, height, pixels, maxColors } = input
    // The dedicated transfer belongs to this request, including the sort workspace.
    const data = Buffer.from(pixels.buffer)
    port.postMessage(analyzeDecodedImage({ width, height, data }, maxColors, new Uint32Array(pixels.buffer)))
    return
  }
  const result = compare(input)
  port.postMessage(result, [result.diff.buffer])
})
