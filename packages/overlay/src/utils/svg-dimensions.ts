import type { ImagePreviewSize } from "./image-preview-scale"

const SVG_OPEN_TAG_RE = /<svg\b([^>]*)>/i
const ATTR_RE = /\b(viewBox|width|height)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi

function parseNumericSvgLength(raw: string | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.endsWith("%")) return null
  const match = /^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i.exec(trimmed)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Resolve intrinsic pixel dimensions from an SVG document's root `<svg>` tag.
 * Prefers explicit positive non-percentage `width`/`height` attributes, falling
 * back to `viewBox` width and height so viewBox-only SVGs never collapse to
 * Chromium's 300×150 default replaced-element size.
 */
export function parseSvgIntrinsicSize(svgMarkup: string): ImagePreviewSize | null {
  const tagMatch = SVG_OPEN_TAG_RE.exec(svgMarkup)
  if (!tagMatch) return null
  const attrs = tagMatch[1] ?? ""
  let widthAttr: string | undefined
  let heightAttr: string | undefined
  let viewBoxAttr: string | undefined
  ATTR_RE.lastIndex = 0
  for (let match = ATTR_RE.exec(attrs); match; match = ATTR_RE.exec(attrs)) {
    const key = match[1]!.toLowerCase()
    const val = match[2] ?? match[3] ?? ""
    if (key === "width") widthAttr = val
    else if (key === "height") heightAttr = val
    else if (key === "viewbox") viewBoxAttr = val
  }
  const explicitWidth = parseNumericSvgLength(widthAttr)
  const explicitHeight = parseNumericSvgLength(heightAttr)
  if (explicitWidth && explicitHeight) {
    return { width: Math.round(explicitWidth), height: Math.round(explicitHeight) }
  }
  if (!viewBoxAttr) return null
  const parts = viewBoxAttr
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null
  const vbWidth = parts[2]!
  const vbHeight = parts[3]!
  if (vbWidth <= 0 || vbHeight <= 0) return null
  return { width: Math.round(vbWidth), height: Math.round(vbHeight) }
}

export function isSvgImageSource(input: { src?: string; alt?: string; title?: string; mime?: string }): boolean {
  if (input.mime?.toLowerCase().includes("svg")) return true
  if (input.src && /^data:image\/svg\+xml/i.test(input.src)) return true
  const candidates = [input.src, input.title, input.alt]
  return candidates.some((value) => Boolean(value && /\.svg(?:$|[?#\s·])/i.test(value)))
}
