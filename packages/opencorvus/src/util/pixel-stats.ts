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

function colorKey(r: number, g: number, b: number) {
  return ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
}

// A same-color mark can skew the mean opacity far enough to classify the
// whole field as content. Take the upper median within the dominant RGB bucket.
function backgroundAlpha(
  { data, width }: DecodedPNG,
  { x0, y0, x1, y1 }: NonNullable<ReturnType<typeof pixelWindow>>,
  dominant: { count: number; rgb: readonly [number, number, number] },
) {
  const key = colorKey(...dominant.rgb)
  const counts = new Uint32Array(256)
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      if (i + 3 >= data.length) break
      const alpha = data[i + 3]
      if (alpha >= MIN_VISIBLE_ALPHA && colorKey(data[i], data[i + 1], data[i + 2]) === key) counts[alpha]!++
    }
  }
  let middle = Math.floor(dominant.count / 2)
  for (let alpha = MIN_VISIBLE_ALPHA; alpha < 255; alpha++) {
    middle -= counts[alpha]!
    if (middle < 0) return alpha
  }
  return 255
}

/** A transparent surround makes the visible silhouette the content.
 * Otherwise measure color and opacity against the most common color bucket. */
export function pixelStatistics(img: DecodedPNG, region?: PixelWindow) {
  const window = pixelWindow(img, region)
  const empty = { contentPixelRatio: 0, bounds: null, background: null, visiblePixels: 0, opaquePixels: 0, colors: [] }
  if (!window) return empty
  const { x0, y0, x1, y1 } = window
  const { data, width } = img
  const buckets = new Map<number, ColorBucket>()
  let total = 0
  let clearBorder = 0
  let visiblePixels = 0
  let opaquePixels = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      if (i + 3 >= data.length) break
      total++
      const alpha = data[i + 3]
      if (alpha < MIN_VISIBLE_ALPHA) {
        if (x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1) clearBorder++
        continue
      }
      visiblePixels++
      if (alpha === 255) opaquePixels++
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const key = colorKey(r, g, b)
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
  if (visiblePixels === 0) return empty
  const colors = [...buckets.values()].sort((a, b) => b.count - a.count).map(({ count, r, g, b }) => ({
    count,
    rgb: [Math.round(r / count), Math.round(g / count), Math.round(b / count)] as const,
  }))
  // Count corners once, including a one-pixel-wide row or column.
  const w = x1 - x0
  const h = y1 - y0
  const border = w === 1 || h === 1 ? w * h : 2 * (w + h - 2)
  const dominant = colors[0]!
  const background = clearBorder * 2 > border ? null : {
    rgb: dominant.rgb,
    alpha: opaquePixels === visiblePixels ? 255 : backgroundAlpha(img, window, dominant),
  }
  let minX = x1, minY = y1, maxX = -1, maxY = -1
  let content = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      if (i + 3 >= data.length) break
      if (data[i + 3] < MIN_VISIBLE_ALPHA) continue
      if (background) {
        const distance = Math.max(
          Math.abs(data[i] - background.rgb[0]),
          Math.abs(data[i + 1] - background.rgb[1]),
          Math.abs(data[i + 2] - background.rgb[2]),
          Math.abs(data[i + 3] - background.alpha),
        )
        if (distance <= BACKGROUND_TOLERANCE) continue
      }
      content++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  const bounds = content ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null
  return { colors, background, visiblePixels, opaquePixels, contentPixelRatio: content / total, bounds }
}

/** Count exact visible RGBA samples with bounded output. The scratch space
 * may alias the start of a private RGBA decode. Each packed word replaces
 * one or more pixels already consumed, so it never overwrites unread data. */
export function visiblePalette(img: DecodedPNG, limit: number, scratch: Uint32Array, allVisibleOpaque: boolean) {
  if (limit <= 0) return []
  const { data } = img
  const end = Math.min(img.width * img.height * 4, data.length)
  if (scratch.length < Math.floor(end / 4)) throw new RangeError("Palette workspace is smaller than the image")
  // Pack each word as RGB | alpha index | run length minus one. An ordered
  // index preserves exact alpha and tie order while leaving as many bits
  // as possible for runs (eight for opaque images, zero for >128 alphas).
  const index = new Uint8Array(256)
  const alphas: number[] = []
  if (allVisibleOpaque) {
    alphas.push(255)
  } else {
    for (let i = 3; i < end; i += 4) index[data[i]] = 1
    for (let a = MIN_VISIBLE_ALPHA; a <= 255; a++) {
      if (!index[a]) continue
      index[a] = alphas.length
      alphas.push(a)
    }
  }
  if (!alphas.length) return []
  const alphaBits = Math.ceil(Math.log2(alphas.length))
  const runBits = 8 - alphaBits
  const runMask = (1 << runBits) - 1
  let length = 0, previous = -1, run = 0
  for (let i = 0; i + 3 < end; i += 4) {
    const alpha = data[i + 3]
    if (alpha < MIN_VISIBLE_ALPHA) continue
    const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
    const rgba = ((rgb << alphaBits) | index[alpha]!) >>> 0
    if (previous === rgba && run <= runMask) {
      run++
      continue
    }
    if (run) scratch[length++] = (previous << runBits) | (run - 1)
    previous = rgba
    run = 1
  }
  if (run) scratch[length++] = (previous << runBits) | (run - 1)

  const samples = scratch.subarray(0, length).sort()
  const top: { value: number; count: number }[] = []
  for (let i = 0; i < samples.length;) {
    const value = samples[i]! >>> runBits
    let count = 0
    do {
      count += (samples[i++]! & runMask) + 1
    } while (i < samples.length && (samples[i]! >>> runBits) === value)
    if (top.length === limit && count <= top[limit - 1]!.count) continue
    let position = top.length
    while (position > 0 && count > top[position - 1]!.count) position--
    top.splice(position, 0, { value, count })
    if (top.length > limit) top.pop()
  }
  const alphaMask = (1 << alphaBits) - 1
  return top.map(({ value, count }) => {
    const rgb = value >>> alphaBits
    return {
      count,
      rgb: [rgb >>> 16, (rgb >>> 8) & 255, rgb & 255] as const,
      alpha: alphas[value & alphaMask]!,
    }
  })
}
