/**
 * Pure keyboard mark-inspection helpers for Vega / Vega-Lite interactive charts.
 * Extracts visual mark items and tooltip fields from the rendered Vega scenegraph
 * so keyboard navigation exposes the exact same datum values as pointer hover.
 */

export interface ChartSceneBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface ChartKeyboardPoint {
  index: number
  /** Coordinates relative to the rendered SVG/Canvas top-left corner. */
  localX: number
  localY: number
  box: ChartSceneBox
  /** Viewport coordinates for placing Vega's native tooltip handler. */
  clientX: number
  clientY: number
  tooltipFields: Record<string, string>
  rawTooltip: unknown
  rawItem: unknown
  label: string
}

interface SceneBoundsLike {
  x1?: unknown
  y1?: unknown
  x2?: unknown
  y2?: unknown
}

interface SceneMarkLike {
  marktype?: unknown
  role?: unknown
  interactive?: unknown
  items?: unknown
}

interface SceneItemLike {
  x?: unknown
  y?: unknown
  datum?: unknown
  tooltip?: unknown
  bounds?: SceneBoundsLike
  mark?: SceneMarkLike
  items?: unknown
}

const DATA_MARK_TYPES = new Set(["rect", "symbol", "arc", "area", "rule", "trail", "line"])
const SKIPPED_MARK_ROLES = new Set([
  "axis",
  "axis-domain",
  "axis-grid",
  "axis-label",
  "axis-tick",
  "axis-title",
  "legend",
  "legend-band",
  "legend-entry",
  "legend-gradient",
  "legend-label",
  "legend-symbol",
  "legend-title",
  "title",
  "title-subtitle",
  "title-text",
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date))
}

function formatScalarValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === "string") return value
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined
  if (typeof value === "boolean") return String(value)
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : undefined
  return undefined
}

export function extractVegaTooltipFields(tooltipValue: unknown, datum: unknown): Record<string, string> {
  const fields: Record<string, string> = {}
  if (isPlainRecord(tooltipValue)) {
    for (const [key, value] of Object.entries(tooltipValue)) {
      const formatted = formatScalarValue(value)
      if (formatted !== undefined) fields[key] = formatted
    }
    if (Object.keys(fields).length > 0) return fields
  } else {
    const scalar = formatScalarValue(tooltipValue)
    if (scalar !== undefined && scalar.trim().length > 0) {
      return { Value: scalar }
    }
  }
  if (isPlainRecord(datum)) {
    for (const [key, value] of Object.entries(datum)) {
      if (key.startsWith("_")) continue
      const formatted = formatScalarValue(value)
      if (formatted !== undefined) fields[key] = formatted
    }
  }
  return fields
}

export function formatChartPointLabel(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([key, value]) => `${key}: ${value}`)
    .join(", ")
}

export function resolveNextChartPointIndex(current: number, total: number, key: string): number | undefined {
  if (total <= 0) return undefined
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % total
    case "ArrowLeft":
    case "ArrowUp":
      return current < 0 ? total - 1 : (current - 1 + total) % total
    case "Home":
      return 0
    case "End":
      return total - 1
    default:
      return undefined
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function validBounds(bounds: SceneBoundsLike | undefined): ChartSceneBox | undefined {
  if (!bounds) return undefined
  const x1 = finiteNumber(bounds.x1)
  const y1 = finiteNumber(bounds.y1)
  const x2 = finiteNumber(bounds.x2)
  const y2 = finiteNumber(bounds.y2)
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return undefined
  if (x2 < x1 || y2 < y1) return undefined
  return { x1, y1, x2, y2 }
}

/**
 * Walk a Vega scenegraph root and return interactive data marks in visual
 * left-to-right, top-to-bottom reading order.
 */
export function extractScenegraphMarkPoints(
  root: unknown,
  origin: { left: number; top: number; paddingLeft?: number; paddingTop?: number },
): ChartKeyboardPoint[] {
  const padLeft = origin.paddingLeft ?? 0
  const padTop = origin.paddingTop ?? 0
  const collected: Array<Omit<ChartKeyboardPoint, "index">> = []

  const visitGroup = (group: SceneItemLike | undefined, offsetX: number, offsetY: number) => {
    if (!group || !Array.isArray(group.items)) return
    const gx = offsetX + (finiteNumber(group.x) ?? 0)
    const gy = offsetY + (finiteNumber(group.y) ?? 0)
    for (const childMark of group.items) {
      visitMark(childMark as SceneMarkLike, gx, gy)
    }
  }

  const visitMark = (mark: SceneMarkLike | undefined, offsetX: number, offsetY: number) => {
    if (!mark || !Array.isArray(mark.items)) return
    const role = typeof mark.role === "string" ? mark.role : ""
    const marktype = typeof mark.marktype === "string" ? mark.marktype : ""
    if (SKIPPED_MARK_ROLES.has(role)) return

    if (marktype === "group") {
      for (const rawGroup of mark.items) {
        visitGroup(rawGroup as SceneItemLike, offsetX, offsetY)
      }
      return
    }

    // Vega's view.scenegraph().root is a SceneGroup item (whose mark.marktype
    // is "group" and whose items are child SceneMarks) rather than a SceneMark.
    if (!marktype) {
      visitGroup(mark as unknown as SceneItemLike, offsetX, offsetY)
      return
    }

    if (role === "frame" || role === "scope") return
    if (mark.interactive === false) return
    if (role !== "mark" && !DATA_MARK_TYPES.has(marktype)) return

    for (const rawItem of mark.items) {
      const item = rawItem as SceneItemLike
      if (!item) continue
      const tooltipFields = extractVegaTooltipFields(item.tooltip, item.datum)
      if (Object.keys(tooltipFields).length === 0) continue

      const rawBox = validBounds(item.bounds)
      const ix = finiteNumber(item.x)
      const iy = finiteNumber(item.y)
      const box: ChartSceneBox | undefined = rawBox
        ? {
            x1: rawBox.x1 + offsetX + padLeft,
            y1: rawBox.y1 + offsetY + padTop,
            x2: rawBox.x2 + offsetX + padLeft,
            y2: rawBox.y2 + offsetY + padTop,
          }
        : ix !== undefined && iy !== undefined
          ? {
              x1: ix + offsetX + padLeft - 4,
              y1: iy + offsetY + padTop - 4,
              x2: ix + offsetX + padLeft + 4,
              y2: iy + offsetY + padTop + 4,
            }
          : undefined
      if (!box) continue

      const localX = (box.x1 + box.x2) / 2
      const localY = box.y1 + Math.min(18, (box.y2 - box.y1) * 0.25)
      collected.push({
        localX,
        localY,
        box,
        clientX: origin.left + localX,
        clientY: origin.top + localY,
        tooltipFields,
        rawTooltip: item.tooltip,
        rawItem,
        label: formatChartPointLabel(tooltipFields),
      })
    }
  }

  visitMark(root as SceneMarkLike | undefined, 0, 0)
  collected.sort((a, b) => {
    const dx = a.localX - b.localX
    if (Math.abs(dx) > 2) return dx
    return a.localY - b.localY
  })
  return collected.map((point, index) => ({ ...point, index }))
}
