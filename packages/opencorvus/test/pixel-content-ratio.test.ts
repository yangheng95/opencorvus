/**
 * Blank-crop detection reads `contentPixelRatio`, which used to be
 * `nonWhiteDensity`: a pixel counted as content whenever `max(r,g,b) < 250`.
 * That hard-codes white as the only background, so a dark-themed page scored
 * 1.0 whether it rendered correctly or rendered as a solid black failure — the
 * metric carried no information exactly where this repository's own artifacts
 * are theme-aware. The ratio is now measured against each crop's own modal
 * colour, so it means the same thing on any background.
 */
import { describe, expect, test } from "bun:test"
import { PNG } from "pngjs"
import { pixelStatistics } from "../src/util/pixel-stats"

type Rgba = [number, number, number, number]

function image(width: number, height: number, paint: (x: number, y: number) => Rgba) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y)
      const index = (y * width + x) * 4
      png.data[index] = r
      png.data[index + 1] = g
      png.data[index + 2] = b
      png.data[index + 3] = a
    }
  }
  return { width: png.width, height: png.height, data: png.data }
}

const WHITE: Rgba = [255, 255, 255, 255]
const NEAR_BLACK: Rgba = [16, 18, 20, 255]
const INK: Rgba = [20, 22, 24, 255]
const PALE_INK: Rgba = [235, 236, 238, 255]

/** A solid field with a text-like band across its middle third. */
function withBand(background: Rgba, foreground: Rgba) {
  return image(40, 30, (_x, y) => (y >= 10 && y < 20 ? foreground : background))
}

describe("content pixel ratio", () => {
  test("reports zero for a solid crop on any background", () => {
    expect(pixelStatistics(image(20, 20, () => WHITE)).contentPixelRatio).toBe(0)
    expect(pixelStatistics(image(20, 20, () => NEAR_BLACK)).contentPixelRatio).toBe(0)
  })

  test("reports the same content share for a light and a dark rendering of one layout", () => {
    const light = pixelStatistics(withBand(WHITE, INK)).contentPixelRatio
    const dark = pixelStatistics(withBand(NEAR_BLACK, PALE_INK)).contentPixelRatio

    expect(light).toBeCloseTo(1 / 3, 5)
    expect(dark).toBeCloseTo(1 / 3, 5)
  })

  test("separates a dark page that rendered from a dark page that came back blank", () => {
    const rendered = pixelStatistics(withBand(NEAR_BLACK, PALE_INK)).contentPixelRatio
    const blank = pixelStatistics(image(40, 30, () => NEAR_BLACK)).contentPixelRatio

    // The blank-crop rule in acceptance compares source >= 0.002 against
    // implementation <= 0.0001; the old white-relative metric returned 1.0 for
    // both of these and could never separate them.
    expect(rendered).toBeGreaterThan(0.002)
    expect(blank).toBeLessThanOrEqual(0.0001)
  })

  test("absorbs quantization noise rather than counting it as content", () => {
    const dithered = image(40, 30, (x, y) => {
      const jitter = ((x + y) % 3) - 1 // -1, 0, +1 per channel
      return [250 + jitter, 250 + jitter, 250 + jitter, 255]
    })
    expect(pixelStatistics(dithered).contentPixelRatio).toBe(0)
    // The colour-bucket count still sees the crop as effectively one colour.
    expect(pixelStatistics(dithered).colors.length).toBeLessThanOrEqual(2)
  })

  test("treats fully transparent pixels as background and an empty crop as no content", () => {
    expect(pixelStatistics(image(10, 10, () => [0, 0, 0, 0])).contentPixelRatio).toBe(0)
    expect(pixelStatistics(image(10, 10, () => WHITE), { x: 0, y: 0, width: 0, height: 0 }).contentPixelRatio).toBe(0)
  })

  test("honours the region window", () => {
    const banded = withBand(WHITE, INK)
    expect(pixelStatistics(banded, { x: 0, y: 0, width: 40, height: 10 }).contentPixelRatio).toBe(0)
    expect(pixelStatistics(banded, { x: 0, y: 10, width: 40, height: 10 }).contentPixelRatio).toBe(0)
  })

  test("a window measures alpha differences against its own visible background", () => {
    const pane = image(60, 40, (x, y) => {
      if (x < 20 || x >= 40 || y < 10 || y >= 30) return [19, 34, 73, 255]
      return [19, 34, 73, x < 25 ? 255 : 64]
    })
    const stats = pixelStatistics(pane, { x: 20, y: 10, width: 20, height: 20 })
    expect(stats.background).toEqual({ rgb: [19, 34, 73], alpha: 64 })
    expect(stats.colors).toHaveLength(1)
    expect(stats.bounds).toEqual({ x: 20, y: 10, width: 5, height: 20 })
    expect(stats.contentPixelRatio).toBe(0.25)
  })

  test("alpha uses the same strict tolerance as color and the dominant color's own samples", () => {
    const alphas = [88, 112, 112, 112, 137]
    const stats = pixelStatistics(image(9, 1, x => x < 5 ? [20, 22, 24, alphas[x]!] : [244, 245, 246, 255]))
    expect(stats.background).toEqual({ rgb: [20, 22, 24], alpha: 112 })
    expect(stats.bounds).toEqual({ x: 4, y: 0, width: 5, height: 1 })
    expect(stats.contentPixelRatio).toBe(5 / 9)
  })

  test("snaps fractional region coordinates to integer pixels and guards invalid regions and truncated buffers", () => {
    const banded = withBand(WHITE, INK)
    const fractionalRatio = pixelStatistics(banded, { x: 0.4, y: 0.4, width: 39.2, height: 29.2 }).contentPixelRatio
    expect(fractionalRatio).toBeCloseTo(1 / 3, 5)

    expect(pixelStatistics(banded, { x: Number.NaN, y: 0, width: 40, height: 30 }).contentPixelRatio).toBe(0)
    expect(pixelStatistics(banded, { x: 1.5, y: 1.5, width: 0, height: 10 }).contentPixelRatio).toBe(0)

    const truncated = { width: 10, height: 10, data: Buffer.from([255, 0, 0, 255, 255, 0]) }
    expect(pixelStatistics(truncated).contentPixelRatio).toBe(0)
    expect(pixelStatistics(truncated).colors.length).toBe(1)
  })
})
