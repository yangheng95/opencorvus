import moment from "moment/dist/moment.js"
import type { DataGroup, DataItem, MomentConstructor1 } from "vis-timeline"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

type TimelinePayload = Extract<InteractiveArtifactPayload, { renderer: "timeline@1" }>

export function artifactTimelineData(
  payload: Pick<TimelinePayload, "items" | "groups">,
  ungroupedLabel: string,
): { items: DataItem[]; groups: DataGroup[] } {
  const groupID = (id: string) => `group:${id}`
  const ungroupedID = "ungrouped"
  const hasUngrouped = payload.groups.length > 0 && payload.items.some((item) =>
    item.group === undefined && item.kind !== "background",
  )
  const groups: DataGroup[] = payload.groups.map((group) => ({ id: groupID(group.id), content: group.label }))
  if (hasUngrouped) groups.push({ id: ungroupedID, content: ungroupedLabel })
  const items: DataItem[] = payload.items.map((item) => ({
    id: item.id,
    content: item.content,
    group: item.group !== undefined ? groupID(item.group) : hasUngrouped && item.kind !== "background" ? ungroupedID : undefined,
    start: item.start,
    ...("end" in item ? { end: item.end } : {}),
    type: item.kind,
    style: item.color ? `--timeline-item-color:${item.color}` : undefined,
  }))
  return { items, groups }
}

export type TimelineFittedItem = {
  start: number
  end?: number
  kind: "point" | "range" | "box" | "background"
  pixelWidth: number
}

const SINGLE_INSTANT_SPAN_MS = 24 * 60 * 60 * 1000

/**
 * Compute a timeline viewport window that frames both item timestamps and the
 * rendered pixel footprint of point/box labels so right-most milestone text is
 * not clipped off the edge of inline or narrow Right Dock views.
 */
export function computeFittedTimelineWindow(input: {
  items: TimelineFittedItem[]
  canvasWidth: number
  paddingPx?: number
  viewport?: { start: number; end: number }
}): { start: number; end: number } | undefined {
  const viewport =
    input.viewport &&
    Number.isFinite(input.viewport.start) &&
    Number.isFinite(input.viewport.end) &&
    input.viewport.end > input.viewport.start
      ? input.viewport
      : undefined
  const active = input.items.filter(
    (item) =>
      item.kind !== "background" &&
      Number.isFinite(item.start) &&
      (!viewport || (item.start >= viewport.start && item.start <= viewport.end)),
  )
  if (!active.length && !viewport) return undefined

  const width = Math.max(input.canvasWidth, 1)
  const pad = Math.min(Math.max(input.paddingPx ?? 16, 0), Math.floor(width * 0.1))
  const maxPointRightPx = width * 0.62
  const maxBoxHalfPx = width * 0.32

  type Constraint = { time: number; frac: number }
  const leftConstraints: Constraint[] = []
  const rightConstraints: Constraint[] = []
  let minTime = Infinity
  let maxTime = -Infinity

  if (viewport) {
    minTime = viewport.start
    maxTime = viewport.end
    leftConstraints.push({ time: viewport.start, frac: pad / width })
    rightConstraints.push({ time: viewport.end, frac: pad / width })
  }

  for (const item of active) {
    const start = item.start
    const end = item.end !== undefined && Number.isFinite(item.end) && item.end > start ? item.end : start
    if (start < minTime) minTime = start
    if (end > maxTime) maxTime = end

    const renderedPx = Number.isFinite(item.pixelWidth) && item.pixelWidth > 0 ? item.pixelWidth : 0
    if (item.kind === "point") {
      const rightPx = Math.min(renderedPx, maxPointRightPx)
      leftConstraints.push({ time: start, frac: pad / width })
      rightConstraints.push({ time: start, frac: (pad + rightPx) / width })
    } else if (item.kind === "box") {
      const halfPx = Math.min(renderedPx / 2, maxBoxHalfPx)
      leftConstraints.push({ time: start, frac: (pad + halfPx) / width })
      rightConstraints.push({ time: start, frac: (pad + halfPx) / width })
    } else {
      leftConstraints.push({ time: start, frac: pad / width })
      rightConstraints.push({ time: end, frac: pad / width })
    }
  }

  const baseSpan = maxTime - minTime
  if (baseSpan <= 0) {
    const maxRightFrac = rightConstraints.reduce((acc, c) => Math.max(acc, c.frac), pad / width)
    const maxLeftFrac = leftConstraints.reduce((acc, c) => Math.max(acc, c.frac), pad / width)
    const anchorFrac = Math.min(Math.max(maxLeftFrac + 0.05, 0.5 - (maxRightFrac - maxLeftFrac) / 2), 1 - maxRightFrac)
    const start = minTime - SINGLE_INSTANT_SPAN_MS * anchorFrac
    return { start, end: start + SINGLE_INSTANT_SPAN_MS }
  }

  const minUsableFraction = 0.15
  let span = baseSpan / Math.max(1 - (2 * pad) / width, minUsableFraction)

  // Collapse identical-fraction left constraints to their earliest timestamp so
  // solving all left/right pairs remains fast even on large timelines.
  const tightLeft = new Map<number, number>()
  for (const c of leftConstraints) {
    const prev = tightLeft.get(c.frac)
    if (prev === undefined || c.time < prev) tightLeft.set(c.frac, c.time)
  }
  const tightRight = new Map<number, number>()
  for (const c of rightConstraints) {
    const prev = tightRight.get(c.frac)
    if (prev === undefined || c.time > prev) tightRight.set(c.frac, c.time)
  }

  for (const [leftFrac, leftTime] of tightLeft) {
    for (const [rightFrac, rightTime] of tightRight) {
      const delta = rightTime - leftTime
      if (delta <= 0) continue
      const available = Math.max(1 - leftFrac - rightFrac, minUsableFraction)
      const needed = delta / available
      if (needed > span) span = needed
    }
  }

  let minWindowStart = -Infinity
  let maxWindowStart = Infinity
  for (const [leftFrac, leftTime] of tightLeft) {
    maxWindowStart = Math.min(maxWindowStart, leftTime - leftFrac * span)
  }
  for (const [rightFrac, rightTime] of tightRight) {
    minWindowStart = Math.max(minWindowStart, rightTime - (1 - rightFrac) * span)
  }

  const windowStart =
    minWindowStart <= maxWindowStart ? (minWindowStart + maxWindowStart) / 2 : maxWindowStart
  return { start: windowStart, end: windowStart + span }
}

/**
 * Compute a pan-only window (preserving current zoom span) that frames both
 * the selected timeline item timestamp and its rendered label footprint inside
 * the center canvas so right-extending point labels are never clipped.
 */
export function computeRevealTimelineWindow(input: {
  currentStart: number
  currentEnd: number
  itemStart: number
  itemEnd?: number
  kind: TimelineFittedItem["kind"]
  pixelWidth: number
  canvasWidth: number
  paddingPx?: number
  preserveVisibleWindow?: boolean
}): { start: number; end: number } | undefined {
  const { currentStart, currentEnd, itemStart, itemEnd, kind, pixelWidth, canvasWidth } = input
  if (
    !Number.isFinite(currentStart) ||
    !Number.isFinite(currentEnd) ||
    currentEnd <= currentStart ||
    !Number.isFinite(itemStart) ||
    !Number.isFinite(canvasWidth) ||
    canvasWidth <= 0
  ) {
    return undefined
  }
  const span = currentEnd - currentStart
  const msPerPx = span / canvasWidth
  const pad = Math.min(Math.max(input.paddingPx ?? 16, 0), Math.floor(canvasWidth * 0.1))
  const usablePx = Math.max(canvasWidth - 2 * pad, 1)
  const measuredPx = Number.isFinite(pixelWidth) && pixelWidth > 0 ? pixelWidth : 0

  let visualStart = itemStart
  let visualEnd = itemStart
  if (kind === "point") {
    const rightPx = Math.min(measuredPx, usablePx)
    visualEnd = itemStart + rightPx * msPerPx
  } else if (kind === "box") {
    const halfPx = Math.min(measuredPx / 2, usablePx / 2)
    visualStart = itemStart - halfPx * msPerPx
    visualEnd = itemStart + halfPx * msPerPx
  } else {
    const rangeEnd = itemEnd !== undefined && Number.isFinite(itemEnd) && itemEnd > itemStart ? itemEnd : itemStart
    const labelEnd = itemStart + Math.min(measuredPx, usablePx) * msPerPx
    visualEnd = Math.max(rangeEnd, labelEnd)
  }

  const padMs = pad * msPerPx
  if (
    input.preserveVisibleWindow &&
    visualStart >= currentStart + padMs &&
    visualEnd <= currentEnd - padMs
  ) {
    return undefined
  }

  const visualSpan = visualEnd - visualStart
  const maxContentSpan = span - 2 * padMs
  const nextStart =
    visualSpan <= maxContentSpan
      ? (visualStart + visualEnd) / 2 - span / 2
      : visualStart - padMs
  return { start: nextStart, end: nextStart + span }
}

export type TimelineAxisScale = "minute" | "hour" | "day" | "week" | "month" | "year"

const TIMELINE_AXIS_CANDIDATES: ReadonlyArray<{ scale: TimelineAxisScale; step: number; ms: number }> = [
  { scale: "minute", step: 1, ms: 60_000 },
  { scale: "minute", step: 5, ms: 5 * 60_000 },
  { scale: "minute", step: 15, ms: 15 * 60_000 },
  { scale: "minute", step: 30, ms: 30 * 60_000 },
  { scale: "hour", step: 1, ms: 3_600_000 },
  { scale: "hour", step: 2, ms: 2 * 3_600_000 },
  { scale: "hour", step: 3, ms: 3 * 3_600_000 },
  { scale: "hour", step: 6, ms: 6 * 3_600_000 },
  { scale: "hour", step: 12, ms: 12 * 3_600_000 },
  { scale: "day", step: 1, ms: 86_400_000 },
  { scale: "day", step: 2, ms: 2 * 86_400_000 },
  { scale: "day", step: 3, ms: 3 * 86_400_000 },
  { scale: "day", step: 5, ms: 5 * 86_400_000 },
  { scale: "week", step: 1, ms: 7 * 86_400_000 },
  { scale: "week", step: 2, ms: 14 * 86_400_000 },
  { scale: "month", step: 1, ms: 30 * 86_400_000 },
  { scale: "month", step: 2, ms: 60 * 86_400_000 },
  { scale: "month", step: 3, ms: 90 * 86_400_000 },
  { scale: "month", step: 6, ms: 180 * 86_400_000 },
  { scale: "year", step: 1, ms: 365 * 86_400_000 },
  { scale: "year", step: 2, ms: 2 * 365 * 86_400_000 },
  { scale: "year", step: 5, ms: 5 * 365 * 86_400_000 },
]

const MIN_TIMELINE_TICK_PX = 48

export function timelineAxisSampleLabel(scale: TimelineAxisScale, locale: string): string {
  const isZh = locale === "zh-CN" || locale.toLowerCase().startsWith("zh")
  switch (scale) {
    case "minute":
    case "hour":
      return "23:59"
    case "day":
      return isZh ? "30日" : "30"
    case "week":
      return isZh ? "第52周" : "52"
    case "month":
      return isZh ? "12月" : "Dec"
    case "year":
      return isZh ? "2026年" : "2026"
  }
}

export function timelineAxisMajorIntervalMs(scale: TimelineAxisScale): number | undefined {
  switch (scale) {
    case "minute":
    case "hour":
      return 86_400_000
    case "day":
    case "week":
      return 28 * 86_400_000
    case "month":
      return 365 * 86_400_000
    case "year":
      return undefined
  }
}

export function timelineAxisMajorSampleLabel(scale: TimelineAxisScale, locale: string): string {
  const isZh = locale === "zh-CN" || locale.toLowerCase().startsWith("zh")
  switch (scale) {
    case "minute":
    case "hour":
      return isZh ? "12月30日 周三" : "Wed 30 Dec"
    case "day":
    case "week":
      return isZh ? "2026年12月" : "Dec 2026"
    case "month":
      return isZh ? "2026年" : "2026"
    case "year":
      return ""
  }
}

/**
 * Derive a readable vis-timeline `{ scale, step }` for the active time window
 * and center canvas width so narrow docks keep month/day context instead of
 * collapsing a multi-day range onto a year-only month scale, and scaled
 * localized minor and major tick labels never collide.
 */
export function computeReadableTimelineAxis(
  spanMs: number,
  canvasWidth: number,
  minTickPx?: number | ((scale: TimelineAxisScale) => number),
  minMajorTickPx?: number | ((scale: TimelineAxisScale) => number),
): { scale: TimelineAxisScale; step: number } | undefined {
  if (!Number.isFinite(spanMs) || spanMs <= 0 || !Number.isFinite(canvasWidth) || canvasWidth <= 0) return undefined
  for (const candidate of TIMELINE_AXIS_CANDIDATES) {
    const requested = typeof minTickPx === "function" ? minTickPx(candidate.scale) : (minTickPx ?? MIN_TIMELINE_TICK_PX)
    const threshold = Math.max(MIN_TIMELINE_TICK_PX, Number.isFinite(requested) ? requested : MIN_TIMELINE_TICK_PX)
    if ((candidate.ms / spanMs) * canvasWidth < threshold) continue
    const majorIntervalMs = timelineAxisMajorIntervalMs(candidate.scale)
    if (majorIntervalMs !== undefined && minMajorTickPx !== undefined) {
      const requestedMajor = typeof minMajorTickPx === "function" ? minMajorTickPx(candidate.scale) : minMajorTickPx
      if (Number.isFinite(requestedMajor) && requestedMajor > 0) {
        if ((majorIntervalMs / spanMs) * canvasWidth < requestedMajor) continue
      }
    }
    return { scale: candidate.scale, step: candidate.step }
  }
  return undefined
}

/**
 * Determine whether a rendered vis-timeline axis label extends outside its
 * visible top/bottom axis panel viewport and would be clipped into partial
 * characters (such as `:00` or a truncated month/day prefix).
 */
export function timelineAxisLabelClipped(
  labelRect: { left: number; right: number },
  panelRect: { left: number; right: number },
  tolerancePx = 1,
): boolean {
  if (
    !Number.isFinite(labelRect.left) ||
    !Number.isFinite(labelRect.right) ||
    !Number.isFinite(panelRect.left) ||
    !Number.isFinite(panelRect.right) ||
    panelRect.right <= panelRect.left
  ) {
    return false
  }
  return labelRect.left < panelRect.left - tolerancePx || labelRect.right > panelRect.right + tolerancePx
}

// Moment locale modules register globally; keep the existing default while
// supplying each timeline with its own explicitly localized date instances.
const defaultLocale = moment.locale()
await import("moment/dist/locale/zh-cn.js")
moment.locale(defaultLocale)

function createArtifactTimelineAxisFormat(locale: string) {
  if (locale === "zh-CN" || locale.toLowerCase().startsWith("zh")) {
    return {
      minorLabels: {
        millisecond: "SSS",
        second: "s秒",
        minute: "HH:mm",
        hour: "HH:mm",
        weekday: "M月D日 ddd",
        day: "D日",
        week: "第w周",
        month: "M月",
        year: "YYYY年",
      },
      majorLabels: {
        millisecond: "HH:mm:ss",
        second: "M月D日 HH:mm",
        minute: "M月D日 ddd",
        hour: "M月D日 ddd",
        weekday: "YYYY年M月",
        day: "YYYY年M月",
        week: "YYYY年M月",
        month: "YYYY年",
        year: "",
      },
    }
  }
  return {
    minorLabels: {
      millisecond: "SSS",
      second: "s",
      minute: "HH:mm",
      hour: "HH:mm",
      weekday: "ddd D",
      day: "D",
      week: "w",
      month: "MMM",
      year: "YYYY",
    },
    majorLabels: {
      millisecond: "HH:mm:ss",
      second: "D MMM HH:mm",
      minute: "ddd D MMM",
      hour: "ddd D MMM",
      weekday: "MMM YYYY",
      day: "MMM YYYY",
      week: "MMM YYYY",
      month: "YYYY",
      year: "",
    },
  }
}

export function createArtifactTimelinePresentation(locale: string) {
  const dateLocale = locale === "zh-CN" || locale.toLowerCase().startsWith("zh") ? "zh-cn" : "en"
  const createMoment: MomentConstructor1 = (input, format, strict) => moment(input, format, strict).locale(dateLocale)
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long" })
  return {
    moment: createMoment,
    format: createArtifactTimelineAxisFormat(locale),
    timeZone: dates.resolvedOptions().timeZone,
    formatDateTime: (value: string) => dates.format(Date.parse(value)),
  }
}
