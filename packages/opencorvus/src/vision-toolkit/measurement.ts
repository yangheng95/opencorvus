import { normalizedImageInterval } from "@/util/image-region"
import { pixelStatistics, visiblePalette, type DecodedPNG } from "@/util/pixel-stats"
import type { DominantColorEntry, ImageBounds, NormalizedBox1000, PixelBox } from "./protocol"

function srgbChannelToLinear(channel8: number): number {
  const s = channel8 / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function computeRelativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b)
}

function computeContrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  // WCAG thresholds apply before any display rounding.
  return (lighter + 0.05) / (darker + 0.05)
}

function rgbToHex(r: number, g: number, b: number, alpha = 255): string {
  const channels = alpha === 255 ? [r, g, b] : [r, g, b, alpha]
  return `#${channels.map(c => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase()
}

// Project both edges before rounding. Rounding a width independently would
// lose the final sample when the start lies between two candidate pixels.
function candidateInterval(start: number, length: number, reference: number, size: number) {
  return {
    size,
    start: Math.floor(start * size / reference),
    end: Math.ceil((start + length) * size / reference),
  }
}

export type ImageSize = Pick<DecodedPNG, "width" | "height">

export function imageBounds(pixels: PixelBox, image: ImageSize, candidate?: ImageSize): ImageBounds {
  const { x, y, width, height } = pixels
  const scaled = candidate && (candidate.width !== image.width || candidate.height !== image.height)
  const horizontal = scaled ? candidateInterval(x, width, image.width, candidate.width) : undefined
  const vertical = scaled ? candidateInterval(y, height, image.height, candidate.height) : undefined
  const [x1, x2] = normalizedImageInterval(image.width, x, x + width, horizontal)
  const [y1, y2] = normalizedImageInterval(image.height, y, y + height, vertical)
  const normalized1000: NormalizedBox1000 = { x1, y1, x2, y2 }
  if (!horizontal || !vertical) return { pixels, normalized1000 }
  return {
    pixels, normalized1000,
    candidatePixels: {
      x: horizontal.start, y: vertical.start,
      width: horizontal.end - horizontal.start, height: vertical.end - vertical.start,
    },
  }
}

export function analyzeDecodedImage(decoded: DecodedPNG, maxColors: number, scratch?: Uint32Array) {
  const { colors, background: bg, visiblePixels, opaquePixels, contentPixelRatio, bounds } = pixelStatistics(decoded)
  const totalPixels = decoded.width * decoded.height
  const swatches = visiblePalette(decoded, maxColors, scratch ?? new Uint32Array(totalPixels), visiblePixels === opaquePixels)
  const background = bg ? {
    ...bg, hex: rgbToHex(...bg.rgb, bg.alpha), relativeLuminance: computeRelativeLuminance(...bg.rgb),
  } : null
  const palette: DominantColorEntry[] = swatches.map(({ count, rgb, alpha }) => {
    const lum = computeRelativeLuminance(...rgb)
    // Composite onto each opaque backing in sRGB before linearizing for WCAG.
    const contrastOn = (base: typeof rgb, baseLum: number) => {
      if (alpha === 255) return computeContrastRatio(lum, baseLum)
      const channel = (i: 0 | 1 | 2) => (rgb[i] * alpha + base[i] * (255 - alpha)) / 255
      return computeContrastRatio(computeRelativeLuminance(channel(0), channel(1), channel(2)), baseLum)
    }
    const contrastVsWhite = contrastOn([255, 255, 255], 1)
    const contrastVsBlack = contrastOn([0, 0, 0], 0)
    const contrastVsBackground = background?.alpha === 255 ? contrastOn(background.rgb, background.relativeLuminance) : null
    return {
      hex: rgbToHex(...rgb, alpha),
      rgb,
      alpha,
      share: count / visiblePixels,
      relativeLuminance: Number(lum.toFixed(4)),
      contrastVsWhite,
      contrastVsBlack,
      contrastVsBackground,
      wcagAA: {
        onWhite: contrastVsWhite >= 4.5,
        onBlack: contrastVsBlack >= 4.5,
        onBackground: contrastVsBackground === null ? null : contrastVsBackground >= 4.5,
      },
      wcagAALarge: {
        onWhite: contrastVsWhite >= 3,
        onBlack: contrastVsBlack >= 3,
        onBackground: contrastVsBackground === null ? null : contrastVsBackground >= 3,
      },
    }
  })

  return {
    transparentPixels: totalPixels - visiblePixels,
    visibleRatio: totalPixels ? visiblePixels / totalPixels : 0,
    opaqueRatio: totalPixels ? opaquePixels / totalPixels : 0,
    contentPixelRatio,
    uniqueColorBuckets: colors.length,
    background: background && { ...background, relativeLuminance: Number(background.relativeLuminance.toFixed(4)) },
    contentBounds: bounds ? imageBounds(bounds, decoded) : null,
    palette,
  }
}
