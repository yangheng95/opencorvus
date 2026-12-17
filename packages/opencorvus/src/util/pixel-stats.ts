/**
 * Raster diagnostics and region comparison use the same background and
 * visibility rules.
 */
import { PNG } from "pngjs"

export interface DecodedPNG {
  width: number
  height: number
  /** RGBA 连续字节，长度 = width * height * 4。 */
  data: Buffer
}

export function decodePNGBuffer(buf: Buffer): Promise<DecodedPNG> {
  return new Promise<DecodedPNG>((resolve, reject) => {
    const png = new PNG()
    png.parse(buf, (err, parsed) => {
      if (err) reject(err)
      else resolve({ width: parsed.width, height: parsed.height, data: parsed.data })
    })
  })
}

const BACKGROUND_TOLERANCE = 24
const MIN_VISIBLE_ALPHA = 16

type PixelWindow = { x: number; y: number; width: number; height: number }

function pixelWindow(img: DecodedPNG, region?: PixelWindow) {
  if (!Number.isSafeInteger(img.width) || !Number.isSafeInteger(img.height) || img.width <= 0 || img.height <= 0) {
    return
  }
  if (!region) return { x0: 0, y0: 0, x1: img.width, y1: img.height }
  const { x, y, width, height } = region
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return
  const x0 = Math.max(0, Math.floor(x))
  const y0 = Math.max(0, Math.floor(y))
  const x1 = Math.min(img.width, Math.ceil(x + width))
  const y1 = Math.min(img.height, Math.ceil(y + height))
  if (x1 > x0 && y1 > y0) return { x0, y0, x1, y1 }
}

type ColorBucket = { count: number; r: number; g: number; b: number }

/** Group visible samples by the top four bits of each channel. The modal
 * group's measured mean is the background for both bounds and density. */
export function pixelStatistics(img: DecodedPNG, region?: PixelWindow) {
  const window = pixelWindow(img, region)
  const empty = { contentPixelRatio: 0, bounds: null, opaquePixels: 0, colors: [] }
  if (!window) return empty
  const { x0, y0, x1, y1 } = window
  const { data, width } = img
  const buckets = new Map<number, ColorBucket>()
  let total = 0
  let opaquePixels = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      if (i + 3 >= data.length) break
      total++
      if (data[i + 3] < MIN_VISIBLE_ALPHA) continue
      opaquePixels++
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      const bucket = buckets.get(key)
      if (bucket) {
        bucket.count++
        bucket.r += r
        bucket.g += g
        bucket.b += b
      } else {
        buckets.set(key, { count: 1, r, g, b })
      }
    }
  }
  if (opaquePixels === 0) return empty
  const colors = [...buckets.values()].sort((a, b) => b.count - a.count).map(({ count, r, g, b }) => ({
    count,
    rgb: [Math.round(r / count), Math.round(g / count), Math.round(b / count)] as const,
  }))
  const [red, green, blue] = colors[0]!.rgb
  let minX = x1, minY = y1, maxX = -1, maxY = -1
  let content = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      if (i + 3 >= data.length) break
      if (data[i + 3] < MIN_VISIBLE_ALPHA) continue
      const distance = Math.max(Math.abs(data[i] - red), Math.abs(data[i + 1] - green), Math.abs(data[i + 2] - blue))
      if (distance <= BACKGROUND_TOLERANCE) continue
      content++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  const bounds = content ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null
  return { colors, opaquePixels, contentPixelRatio: content / total, bounds }
}
