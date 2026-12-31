const VEGA_COMPACT_LAYOUT_WIDTH = 460
const VEGA_TITLE_LIMIT_EXPRESSION =
  "containerSize()[0] > 0 ? max(160, containerSize()[0] - 88) : max(160, width)"

const DEFAULT_AXIS_FONT_SIZE = 11
export const DEFAULT_AXIS_LABEL_PADDING = 8
const DEFAULT_TITLE_FONT_SIZE = 14
const DEFAULT_PLOT_CHROME_RESERVE_PX = 76
const CATEGORY_LABEL_MIN_GAP_PX = 8
const MIN_HORIZONTAL_LABEL_LIMIT_PX = 28

export interface ScaledVegaTypography {
  scale: number
  axisLabel: number
  axisTitle: number
  legendLabel: number
  legendTitle: number
  title: number
  labelSeparation: number
}

export function resolveScaledVegaTypography(rawScale: number): ScaledVegaTypography {
  const scale = Number.isFinite(rawScale) ? Math.min(1.6, Math.max(0.85, rawScale)) : 1
  return {
    scale,
    axisLabel: Math.round(DEFAULT_AXIS_FONT_SIZE * scale),
    axisTitle: Math.round(DEFAULT_AXIS_FONT_SIZE * scale),
    legendLabel: Math.round(DEFAULT_AXIS_FONT_SIZE * scale),
    legendTitle: Math.round(DEFAULT_AXIS_FONT_SIZE * scale),
    title: Math.round(DEFAULT_TITLE_FONT_SIZE * scale),
    labelSeparation: Math.max(6, Math.round(CATEGORY_LABEL_MIN_GAP_PX * scale)),
  }
}

export function resolveBaseVegaAxisPolicy(rawScale: number): Record<string, unknown> {
  const typography = resolveScaledVegaTypography(rawScale)
  return {
    labelFontSize: typography.axisLabel,
    labelOverlap: "greedy",
    labelSeparation: typography.labelSeparation,
    labelFlush: false,
    titleFontSize: typography.axisTitle,
  }
}

const LEGEND_CHANNELS = ["color", "fill", "stroke", "shape", "size", "opacity", "strokeDash"] as const
const LEGEND_PLOT_INSET_PX = 92
const LEGEND_NO_AXIS_INSET_PX = 24
const LEGEND_SYMBOL_RESERVE_PX = 24
const LEGEND_COLUMN_PADDING_PX = 10
const LEGEND_ROW_PADDING_PX = 4
const MIN_LEGEND_AVAILABLE_WIDTH_PX = 96
const MIN_LEGEND_LABEL_LIMIT_PX = 48

export interface ResponsiveCategoryAxisLayout {
  key: string
  axisX?: Record<string, unknown>
  axisBand?: Record<string, unknown>
}

export interface ResponsiveLegendLayout {
  key: string
  legend?: {
    columns: number
    columnPadding: number
    rowPadding: number
    labelLimit: number
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

// A filtered minimum can land on the bottom axis even when the original data
// left a margin. Use inherited encodings from Vega-Lite's normalized layers.
export function resolveBottomAxisLayout(normalized: unknown, fontSize: number) {
  const plot = asRecord(normalized)
  const config = asRecord(plot?.config)
  if (!Array.isArray(plot?.layer) || asRecord(config?.axis)?.labelPadding !== undefined) return {}
  const textHeight = asRecord(config?.text)?.fontSize
  let extra = 0
  const visit = (layer: unknown): void => {
    const unit = asRecord(layer)
    if (Array.isArray(unit?.layer)) return unit.layer.forEach(visit)
    const mark = asRecord(unit?.mark)
    if (mark?.type !== "text" || typeof mark.dy !== "number" || mark.dy <= 0) return
    const encoding = asRecord(unit?.encoding)
    const x = asRecord(encoding?.x)
    if (x?.type !== "ordinal" && x?.type !== "nominal") return
    if (asRecord(encoding?.y)?.type !== "quantitative") return
    const size = mark.fontSize ?? textHeight
    const height = typeof size === "number" ? size : fontSize
    const below = mark.baseline === "top" ? height : mark.baseline === "bottom" ? 0 : height / 2
    extra = Math.max(extra, mark.dy + below)
  }
  visit(plot)
  return extra > 0 ? { axisBottom: { labelPadding: DEFAULT_AXIS_LABEL_PADDING + Math.ceil(extra) } } : {}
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
  const hasExplicitOverlap = axisSpec?.labelOverlap !== undefined

  if (hasExplicitAngle) {
    const clampedLimit = Math.max(MIN_HORIZONTAL_LABEL_LIMIT_PX, Math.floor(slotWidth) - CATEGORY_LABEL_MIN_GAP_PX)
    const bucketedLimit = Math.max(MIN_HORIZONTAL_LABEL_LIMIT_PX, Math.floor(clampedLimit / 4) * 4)
    const axisBand: Record<string, unknown> = {
      ...(hasExplicitLimit ? {} : { labelLimit: bucketedLimit }),
      ...(hasExplicitOverlap ? {} : { labelOverlap: "greedy" }),
      labelSeparation: CATEGORY_LABEL_MIN_GAP_PX,
      labelFlush: true,
      labelBound: true,
    }
    return {
      key: `explicit:${bucketedLimit}:${String(hasExplicitOverlap)}`,
      axisX: axisBand,
      axisBand,
    }
  }

  // Vega's greedy overlap check evaluates rotated text via axis-aligned
  // bounding boxes, which falsely hides non-overlapping diagonal labels on
  // narrow category charts. Pick the shallowest rotation whose true
  // perpendicular clearance keeps every bar's label readable, and only fall
  // back to greedy thinning when even vertical labels would collide.
  const comfortablePerpendicularPx = fontSize + 8
  const tightVerticalPx = fontSize + 6
  let angle = -90
  let labelBaseline: "top" | "middle" = "middle"
  let labelOverlap: false | "greedy" = "greedy"
  if (slotWidth * Math.sin((35 * Math.PI) / 180) >= comfortablePerpendicularPx) {
    angle = -35
    labelBaseline = "top"
    labelOverlap = false
  } else if (slotWidth * Math.sin((45 * Math.PI) / 180) >= comfortablePerpendicularPx) {
    angle = -45
    labelBaseline = "top"
    labelOverlap = false
  } else if (slotWidth * Math.sin((60 * Math.PI) / 180) >= comfortablePerpendicularPx) {
    angle = -60
    labelBaseline = "top"
    labelOverlap = false
  } else if (slotWidth >= tightVerticalPx) {
    angle = -90
    labelBaseline = "middle"
    labelOverlap = false
  }

  const angledLimit = Math.max(64, Math.min(140, Math.floor(input.measuredWidth * 0.3)))
  const axisBand: Record<string, unknown> = {
    labelAngle: angle,
    labelAlign: "right",
    labelBaseline,
    ...(hasExplicitLimit ? {} : { labelLimit: angledLimit }),
    ...(hasExplicitOverlap ? {} : { labelOverlap }),
    ...(labelOverlap === "greedy" ? { labelSeparation: 4 } : {}),
  }
  return {
    key: `angled:${angle}:${String(labelOverlap)}:${Math.floor(angledLimit / 12) * 12}`,
    axisX: axisBand,
    axisBand,
  }
}

export function isCompactVegaLayout(measuredWidth: number, containerSized: boolean): boolean {
  return containerSized && measuredWidth > 0 && measuredWidth < VEGA_COMPACT_LAYOUT_WIDTH
}

function collectEncodingMaps(spec: Record<string, unknown>): Record<string, unknown>[] {
  const maps: Record<string, unknown>[] = []
  const top = asRecord(spec.encoding)
  if (top) maps.push(top)
  const layers = Array.isArray(spec.layer) ? spec.layer : undefined
  if (layers) {
    for (const layer of layers) {
      const layerEncoding = asRecord(asRecord(layer)?.encoding)
      if (layerEncoding) maps.push(layerEncoding)
    }
  }
  return maps
}

function hasVisibleYAxis(encodingMaps: readonly Record<string, unknown>[]): boolean {
  for (const encoding of encodingMaps) {
    const y = asRecord(encoding.y)
    if (y && y.axis !== null && y.axis !== false) return true
  }
  return false
}

function addPrimitiveLabels(target: Set<string>, values: unknown): void {
  if (!Array.isArray(values)) return
  for (const item of values) {
    if (item === undefined || item === null || typeof item === "object") continue
    target.add(String(item))
  }
}

function addFieldLabels(
  target: Set<string>,
  rows: readonly unknown[],
  field: string,
): { sawStringOrBool: boolean } {
  let sawStringOrBool = false
  const limit = Math.min(rows.length, 500)
  for (let i = 0; i < limit; i += 1) {
    const row = asRecord(rows[i])
    if (!row) continue
    const value = row[field]
    if (value === undefined || value === null || typeof value === "object") continue
    if (typeof value === "string" || typeof value === "boolean") sawStringOrBool = true
    target.add(String(value))
  }
  return { sawStringOrBool }
}

function isHorizontalLegendOrient(orient: string | undefined): boolean {
  return (
    orient === "bottom" ||
    orient === "top" ||
    orient === "bottom-left" ||
    orient === "bottom-right" ||
    orient === "top-left" ||
    orient === "top-right"
  )
}

/**
 * Compute wrapping column count and label width limit for horizontal discrete
 * legends in narrow docked or compact Vega-Lite charts so labels stay inside
 * the SVG bounds both on screen and in exported PNG/SVG images.
 */
export function resolveResponsiveLegendLayout(input: {
  spec: Record<string, unknown>
  data: readonly Record<string, unknown>[]
  measuredWidth: number
  containerSized: boolean
  compact: boolean
  fontSize?: number
}): ResponsiveLegendLayout {
  if (!input.containerSized || input.measuredWidth <= 0) return { key: "none" }
  const encodingMaps = collectEncodingMaps(input.spec)
  if (encodingMaps.length === 0) return { key: "none" }

  const specLegendConfig = asRecord(asRecord(input.spec.config)?.legend)
  if (typeof specLegendConfig?.columns === "number") return { key: "none" }
  const configOrient = typeof specLegendConfig?.orient === "string" ? specLegendConfig.orient : undefined
  const configDirection = typeof specLegendConfig?.direction === "string" ? specLegendConfig.direction : undefined

  const specDataValues = Array.isArray(asRecord(input.spec.data)?.values)
    ? (asRecord(input.spec.data)?.values as unknown[])
    : []
  const leftInset = hasVisibleYAxis(encodingMaps) ? LEGEND_PLOT_INSET_PX : LEGEND_NO_AXIS_INSET_PX
  const availableWidth = Math.max(MIN_LEGEND_AVAILABLE_WIDTH_PX, Math.floor(input.measuredWidth - leftInset))
  const fontSize = input.fontSize ?? DEFAULT_AXIS_FONT_SIZE

  let needsWrap = false
  let worstColumns = Number.POSITIVE_INFINITY
  let worstLabelLimit = Number.POSITIVE_INFINITY

  for (const encoding of encodingMaps) {
    for (const channel of LEGEND_CHANNELS) {
      const channelSpec = asRecord(encoding[channel])
      if (!channelSpec) continue
      if (channelSpec.legend === null || channelSpec.legend === false) continue
      const rawType = typeof channelSpec.type === "string" ? channelSpec.type : ""
      if (rawType === "quantitative" || rawType === "temporal") continue

      const legendSpec = asRecord(channelSpec.legend)
      if (typeof legendSpec?.columns === "number") continue

      const explicitOrient = typeof legendSpec?.orient === "string" ? legendSpec.orient : configOrient
      const explicitDirection = typeof legendSpec?.direction === "string" ? legendSpec.direction : configDirection
      if (explicitOrient === "left" || explicitOrient === "right" || explicitDirection === "vertical") continue
      const horizontal =
        input.compact || explicitDirection === "horizontal" || isHorizontalLegendOrient(explicitOrient)
      if (!horizontal) continue

      const labels = new Set<string>()
      const scaleDomain = asRecord(channelSpec.scale)?.domain
      const explicitDomain = Array.isArray(scaleDomain)
      const explicitValues = Array.isArray(legendSpec?.values)
      addPrimitiveLabels(labels, scaleDomain)
      addPrimitiveLabels(labels, legendSpec?.values)

      const field = typeof channelSpec.field === "string" ? channelSpec.field : ""
      let sawStringOrBool = false
      if (field) {
        if (addFieldLabels(labels, input.data, field).sawStringOrBool) sawStringOrBool = true
        if (specDataValues.length > 0 && addFieldLabels(labels, specDataValues, field).sawStringOrBool) {
          sawStringOrBool = true
        }
      }

      if (labels.size === 0) continue
      if (rawType === "" && !sawStringOrBool && !explicitDomain && !explicitValues) continue

      let maxLabelWidth = 0
      for (const label of labels) {
        const estimated = estimateLabelWidthPx(label, fontSize)
        if (estimated > maxLabelWidth) maxLabelWidth = estimated
      }

      const estimatedItemWidth = LEGEND_SYMBOL_RESERVE_PX + Math.ceil(maxLabelWidth * 1.12)
      const singleRowWidth =
        labels.size * estimatedItemWidth + Math.max(0, labels.size - 1) * LEGEND_COLUMN_PADDING_PX
      if (singleRowWidth <= availableWidth) continue

      needsWrap = true
      const fitColumns = Math.max(
        1,
        Math.min(
          labels.size,
          Math.floor((availableWidth + LEGEND_COLUMN_PADDING_PX) / (estimatedItemWidth + LEGEND_COLUMN_PADDING_PX)),
        ),
      )
      const slotWidth = Math.floor((availableWidth - (fitColumns - 1) * LEGEND_COLUMN_PADDING_PX) / fitColumns)
      const rawLimit = Math.max(MIN_LEGEND_LABEL_LIMIT_PX, slotWidth - LEGEND_SYMBOL_RESERVE_PX)
      const bucketedLimit = Math.max(MIN_LEGEND_LABEL_LIMIT_PX, Math.floor(rawLimit / 8) * 8)
      if (fitColumns < worstColumns) worstColumns = fitColumns
      if (bucketedLimit < worstLabelLimit) worstLabelLimit = bucketedLimit
    }
  }

  if (!needsWrap || !Number.isFinite(worstColumns) || !Number.isFinite(worstLabelLimit)) {
    return { key: "none" }
  }

  return {
    key: `wrap:${worstColumns}:${worstLabelLimit}`,
    legend: {
      columns: worstColumns,
      columnPadding: LEGEND_COLUMN_PADDING_PX,
      rowPadding: LEGEND_ROW_PADDING_PX,
      labelLimit: worstLabelLimit,
    },
  }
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
