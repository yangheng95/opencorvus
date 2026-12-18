import { parentPort } from "node:worker_threads"
import pixelmatch from "pixelmatch"
import { getOptions, ssim } from "ssim.js"
import { analyzeDecodedImage } from "@/vision-toolkit/measurement"
import { summarizeDiffRegions } from "@/vision-toolkit/diff-regions"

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

function compare(input: ComparisonInput): ComparisonResult {
  const { original, rendered, width, height, threshold, regionTarget } = input
  const diff = new Uint8Array(width * height * 4)
  const mismatchedPixels = pixelmatch(original, rendered, diff, width, height, { threshold })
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
