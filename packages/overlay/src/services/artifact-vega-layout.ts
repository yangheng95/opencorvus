export const VEGA_COMPACT_LAYOUT_WIDTH = 460
export const VEGA_TITLE_LIMIT_EXPRESSION =
  "containerSize()[0] > 0 ? max(160, containerSize()[0] - 88) : max(160, width)"

const DEFAULT_AXIS_FONT_SIZE = 11
const DEFAULT_PLOT_CHROME_RESERVE_PX = 76
const CATEGORY_LABEL_MIN_GAP_PX = 8
const MIN_HORIZONTAL_LABEL_LIMIT_PX = 28

export interface ResponsiveCategoryAxisLayout {
  key: string
  axisX?: Record<string, unknown>
  axisBand?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function resolveXEncoding(spec: Record<string, unknown>): Record<string, unknown> | undefined {
  const encoding = asRecord(spec.encoding)
  const direct = asRecord(encoding?.x)
  if (direct) return direct
  const layers = Array.isArray(spec.layer) ? spec.layer : undefined
  if (!layers) return undefined
  for (const layer of layers) {
    const layerX = asRecord(asRecord(asRecord(layer)?.encoding)?.x)
    if (layerX) return layerX
  }
  return undefined
}

function estimateLabelWidthPx(label: string, fontSize: number): number {
  let width = 0
  for (const ch of label) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 0x2e7f) width += fontSize * 1.02
    else if (ch >= "A" && ch <= "Z") width += fontSize * 0.72
    else if (ch === "m" || ch === "w" || ch === "M" || ch === "W") width += fontSize * 0.84
    else if (ch === "i" || ch === "l" || ch === "I" || ch === " " || ch === "." || ch === "-") width += fontSize * 0.34
    else width += fontSize * 0.62
  }
  return Math.ceil(width)
}

/**
 * Compute collision-free responsive category X-axis layout config for narrow
 * docked or scaled charts. Preserves explicit horizontal `labelAngle` by
 * bounding per-band `labelLimit` and greedy overlap suppression, and rotates
 * labels cleanly when no explicit angle was authored.
 */
export function resolveResponsiveCategoryAxisLayout(input: {
  spec: Record<string, unknown>
  data: readonly Record<string, unknown>[]
  measuredWidth: number
  containerSized: boolean
  fontSize?: number
}): ResponsiveCategoryAxisLayout {
  if (!input.containerSized || input.measuredWidth <= 0) return { key: "none" }
  const xEncoding = resolveXEncoding(input.spec)
  if (!xEncoding) return { key: "none" }
  const field = typeof xEncoding.field === "string" ? xEncoding.field : ""
  if (!field) return { key: "none" }
  const rawType = typeof xEncoding.type === "string" ? xEncoding.type : ""
  if (rawType === "quantitative" || rawType === "temporal") return { key: "none" }

  const categories = new Set<string>()
  const limit = Math.min(input.data.length, 500)
  let nonStringOnly = rawType === ""
  for (let i = 0; i < limit; i += 1) {
    const value = input.data[i]?.[field]
    if (value === undefined || value === null) continue
    if (typeof value === "string") nonStringOnly = false
    categories.add(String(value))
  }
  if (nonStringOnly || categories.size < 2) return { key: "none" }

  const fontSize = input.fontSize ?? DEFAULT_AXIS_FONT_SIZE
  let maxLabelWidth = 0
  for (const label of categories) {
    const estimated = estimateLabelWidthPx(label, fontSize)
    if (estimated > maxLabelWidth) maxLabelWidth = estimated
  }

  const plotWidth = Math.max(80, input.measuredWidth - DEFAULT_PLOT_CHROME_RESERVE_PX)
  const slotWidth = plotWidth / categories.size
  if (maxLabelWidth + CATEGORY_LABEL_MIN_GAP_PX <= slotWidth) {
    return { key: "fit" }
  }

  const axisSpec = asRecord(xEncoding.axis)
  const hasExplicitAngle = typeof axisSpec?.labelAngle === "number"
  const hasExplicitLimit = typeof axisSpec?.labelLimit === "number"

  if (hasExplicitAngle) {
    const clampedLimit = Math.max(MIN_HORIZONTAL_LABEL_LIMIT_PX, Math.floor(slotWidth) - CATEGORY_LABEL_MIN_GAP_PX)
    const bucketedLimit = Math.max(MIN_HORIZONTAL_LABEL_LIMIT_PX, Math.floor(clampedLimit / 4) * 4)
    const axisBand = {
      ...(hasExplicitLimit ? {} : { labelLimit: bucketedLimit }),
      labelOverlap: "greedy",
      labelSeparation: CATEGORY_LABEL_MIN_GAP_PX,
      labelFlush: true,
      labelBound: true,
    }
    return {
      key: `explicit:${bucketedLimit}`,
      axisX: axisBand,
      axisBand,
    }
  }

  const angle = slotWidth < 44 ? -45 : -35
  const angledLimit = Math.max(64, Math.min(140, Math.floor(input.measuredWidth * 0.3)))
  const axisBand = {
    labelAngle: angle,
    labelAlign: "right",
    labelBaseline: "top",
    ...(hasExplicitLimit ? {} : { labelLimit: angledLimit }),
    labelOverlap: "greedy",
    labelSeparation: 4,
  }
  return {
    key: `angled:${angle}:${Math.floor(angledLimit / 12) * 12}`,
    axisX: axisBand,
    axisBand,
  }
}

export function isCompactVegaLayout(measuredWidth: number, containerSized: boolean): boolean {
  return containerSized && measuredWidth > 0 && measuredWidth < VEGA_COMPACT_LAYOUT_WIDTH
}

export function artifactVegaResponsiveConfig(compact: boolean, containerSized: boolean): {
  title: { frame: "bounds"; limit?: { signal: string } }
  legend?: { orient: "bottom"; direction: "horizontal" }
} {
  return {
    title: containerSized
      ? { frame: "bounds", limit: { signal: VEGA_TITLE_LIMIT_EXPRESSION } }
      : { frame: "bounds" },
    ...(compact ? { legend: { orient: "bottom", direction: "horizontal" } } : {}),
  }
}
