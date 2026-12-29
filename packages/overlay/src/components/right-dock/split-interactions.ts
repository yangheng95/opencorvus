import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { MIN_SPLIT_RATIO, MAX_SPLIT_RATIO, SPLIT_RATIO_PRECISION, quantizeSplitRatio } from "../../store/right-dock"
import { currentUIScale } from "../../utils/layout-tokens"
import type { RightDockProps } from "./model"

export type SplitRatioBounds = {
  readonly min: number
  readonly max: number
  readonly availablePx: number
}

function quantizeSplitMinBound(raw: number): number {
  return Math.min(0.5, Math.max(MIN_SPLIT_RATIO, Math.ceil(raw * SPLIT_RATIO_PRECISION) / SPLIT_RATIO_PRECISION))
}

function quantizeSplitMaxBound(min: number, raw: number): number {
  return Math.max(min, Math.min(MAX_SPLIT_RATIO, Math.floor(raw * SPLIT_RATIO_PRECISION) / SPLIT_RATIO_PRECISION))
}

export function clampStackedSplitRatio(
  rawRatio: number,
  containerHeight: number,
  primaryMinPx: number,
  secondaryMinPx: number,
): number {
  if (!Number.isFinite(rawRatio)) return 0.5
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) {
    return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, rawRatio))
  }
  const minPrimary = Math.min(0.5, Math.max(MIN_SPLIT_RATIO, primaryMinPx / containerHeight))
  const minSecondary = Math.min(0.5, Math.max(MIN_SPLIT_RATIO, secondaryMinPx / containerHeight))
  const lower = minPrimary
  const upper = Math.max(lower, 1 - minSecondary)
  return Math.min(upper, Math.max(lower, rawRatio))
}

/**
 * Derive the exact physically reachable split fraction bounds from the CSS
 * grid's available flexible track space and track minima (matching
 * workspace.08-split-controls.css), so pointer drag, keyboard arrows, stored
 * ratio, and ARIA value attributes all share one source of truth.
 */
export function computePhysicalSplitBounds(
  bodyEl: HTMLDivElement | undefined,
  isSideBySide: boolean,
): SplitRatioBounds {
  if (!bodyEl) return { min: MIN_SPLIT_RATIO, max: MAX_SPLIT_RATIO, availablePx: 0 }
  const rect = bodyEl.getBoundingClientRect()
  const scale = currentUIScale()
  const resizer = bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-resizer"]')
  if (isSideBySide) {
    const totalWidth = rect.width
    const resizerWidth = resizer ? resizer.getBoundingClientRect().width : 1
    const available = totalWidth - resizerWidth
    if (!Number.isFinite(available) || available <= 0) {
      return { min: MIN_SPLIT_RATIO, max: MAX_SPLIT_RATIO, availablePx: 0 }
    }
    const trackMin = 220 * scale
    const min = quantizeSplitMinBound(trackMin / available)
    const max = quantizeSplitMaxBound(min, 1 - trackMin / available)
    return { min, max, availablePx: available }
  }
  const totalHeight = rect.height
  const resizerHeight = resizer ? resizer.getBoundingClientRect().height : 1
  const splitHeader = bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-header"]')
  const headerHeight = splitHeader ? splitHeader.getBoundingClientRect().height : 0
  const available = totalHeight - resizerHeight - headerHeight
  if (!Number.isFinite(available) || available <= 0) {
    return { min: MIN_SPLIT_RATIO, max: MAX_SPLIT_RATIO, availablePx: 0 }
  }
  // Must match CSS: minmax(min(42%, calc(220px * var(--ui-scale))), var(--right-dock-split-*-fr))
  const cssTrackMin = Math.min(0.42 * totalHeight, 220 * scale)
  const min = quantizeSplitMinBound(cssTrackMin / available)
  const max = quantizeSplitMaxBound(min, 1 - cssTrackMin / available)
  return { min, max, availablePx: available }
}

export function clampSplitRatioToBounds(rawRatio: number, bounds: SplitRatioBounds): number {
  const quantized = Number.isFinite(rawRatio) ? quantizeSplitRatio(rawRatio) : 0.5
  return Math.min(bounds.max, Math.max(bounds.min, quantized))
}

export function createSplitInteractions(
  props: RightDockProps,
  bodyAccessor: () => HTMLDivElement | undefined,
  onReorderedFocusedTab?: (tabID: string) => void,
) {
  const [draggingTabID, setDraggingTabID] = createSignal<string | null>(null)
  let dragFocusedTabID: string | null = null
  const [dropIndicator, setDropIndicator] = createSignal<{ tabID: string; position: "before" | "after" } | null>(null)
  const [splitDropHover, setSplitDropHover] = createSignal(false)
  const [splitDragging, setSplitDragging] = createSignal(false)
  const canDropToSplit = createMemo(() => Boolean(draggingTabID() && props.onSplitTab && props.tabs().length >= 2))

  const splitTab = createMemo(() => {
    const splitID = props.splitTabID?.()
    if (!splitID || splitID === props.active()) return null
    return props.tabs().find((item) => item.id === splitID) ?? null
  })

  // The container query is the single source for the grid and separator axis.
  const [sideBySide, setSideBySide] = createSignal(false)
  const [splitBounds, setSplitBounds] = createSignal<SplitRatioBounds>({
    min: MIN_SPLIT_RATIO,
    max: MAX_SPLIT_RATIO,
    availablePx: 0,
  })
  const measureBounds = () => {
    const bodyEl = bodyAccessor()
    const next = computePhysicalSplitBounds(bodyEl, sideBySide())
    setSplitBounds((prev) =>
      Math.abs(prev.min - next.min) < 0.0005 &&
      Math.abs(prev.max - next.max) < 0.0005 &&
      Math.abs(prev.availablePx - next.availablePx) < 0.5
        ? prev
        : next,
    )
    return next
  }
  const effectiveSplitRatio = createMemo(() =>
    clampSplitRatioToBounds(props.splitRatio?.() ?? 0.5, splitBounds()),
  )
  const setBoundedSplitRatio = (rawRatio: number) => {
    const bounds = measureBounds()
    const clamped = clampSplitRatioToBounds(rawRatio, bounds)
    props.onSplitRatioChange?.(clamped)
  }
  const observeSeparator = (element: HTMLDivElement) => {
    const measure = () => {
      setSideBySide(getComputedStyle(element).getPropertyValue("--right-dock-split-axis").trim() === "x")
      measureBounds()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const bodyEl = bodyAccessor()
    if (bodyEl) {
      observer.observe(bodyEl)
      const splitHeader = bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-header"]')
      if (splitHeader) observer.observe(splitHeader)
    }
    measure()
    onCleanup(() => observer.disconnect())
  }
  createEffect(() => {
    if (!splitTab()) return
    const bounds = splitBounds()
    const stored = props.splitRatio?.()
    if (stored === undefined || bounds.availablePx <= 0) return
    const clamped = clampSplitRatioToBounds(stored, bounds)
    if (Math.abs(clamped - stored) > 0.001) {
      props.onSplitRatioChange?.(clamped)
    }
  })

  let finishSplitDrag: (() => void) | undefined
  onCleanup(() => finishSplitDrag?.())

  function handleSplitResizerPointerDown(event: PointerEvent) {
    const bodyEl = bodyAccessor()
    if (finishSplitDrag || event.button !== 0 || !bodyEl || !props.onSplitRatioChange) return
    event.preventDefault()
    const target = event.currentTarget as HTMLElement
    const { pointerId } = event
    target.setPointerCapture(pointerId)
    setSplitDragging(true)
    const updateFromPointer = (clientX: number, clientY: number) => {
      const rect = bodyEl.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const bounds = measureBounds()
      const raw = sideBySide()
        ? (clientX - rect.left) / (bounds.availablePx > 0 ? bounds.availablePx : rect.width)
        : (clientY - rect.top) / (bounds.availablePx > 0 ? bounds.availablePx : rect.height)
      props.onSplitRatioChange?.(clampSplitRatioToBounds(raw, bounds))
    }
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const finish = () => {
      controller.abort()
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
      finishSplitDrag = undefined
      setSplitDragging(false)
    }
    finishSplitDrag = finish
    const endPointer = (event: PointerEvent) => {
      if (event.pointerId === pointerId) finish()
    }
    window.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerId === pointerId) updateFromPointer(event.clientX, event.clientY)
      },
      options,
    )
    window.addEventListener("pointerup", endPointer, options)
    window.addEventListener("pointercancel", endPointer, options)
    target.addEventListener("lostpointercapture", endPointer, options)
    window.addEventListener("blur", finish, options)
  }

  function handleTabDragStart(event: DragEvent, tabID: string): void {
    setDraggingTabID(tabID)
    const activeEl = document.activeElement
    const activeTabID = activeEl instanceof Element
      ? activeEl.closest<HTMLElement>(".right-dock-tab-shell")?.dataset.tab
      : undefined
    dragFocusedTabID = activeTabID === tabID ? tabID : null
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move"
      event.dataTransfer.setData("text/plain", tabID)
    }
  }

  function handleTabDragOver(event: DragEvent, tabID: string): void {
    const sourceID = draggingTabID()
    if (!sourceID || sourceID === tabID) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const position: "before" | "after" = event.clientX < rect.left + rect.width / 2 ? "before" : "after"
    const current = dropIndicator()
    if (!current || current.tabID !== tabID || current.position !== position) {
      setDropIndicator({ tabID, position })
    }
  }

  function handleTabDrop(event: DragEvent, targetID: string): void {
    event.preventDefault()
    const sourceID = draggingTabID()
    const focusedSource = dragFocusedTabID
    const indicator = dropIndicator()
    setDraggingTabID(null)
    dragFocusedTabID = null
    setDropIndicator(null)
    if (!sourceID || sourceID === targetID) return
    props.onReorderTab(sourceID, targetID, indicator?.tabID === targetID ? indicator.position : "before")
    if (focusedSource === sourceID) onReorderedFocusedTab?.(sourceID)
  }

  function clearTabDrag(): void {
    setDraggingTabID(null)
    dragFocusedTabID = null
    setDropIndicator(null)
    setSplitDropHover(false)
  }

  function handleSplitDropZoneDrop(event: DragEvent): void {
    event.preventDefault()
    event.stopPropagation()
    const sourceID = draggingTabID() || event.dataTransfer?.getData("text/plain")?.trim() || null
    clearTabDrag()
    if (!sourceID || !props.onSplitTab) return
    const openList = props.tabs()
    if (openList.length < 2 || !openList.some((tab) => tab.id === sourceID)) return
    if (sourceID === props.active()) {
      if (splitTab()) {
        props.onSwapSplit?.()
        return
      }
      const fallbackPrimary = openList.find((tab) => tab.id !== sourceID)
      if (!fallbackPrimary) return
      props.onSelect(fallbackPrimary.id)
      props.onSplitTab(sourceID)
      return
    }
    props.onSplitTab(sourceID)
  }

  return {
    draggingTabID, dropIndicator, setDropIndicator, splitDropHover, setSplitDropHover, splitDragging,
    canDropToSplit, splitTab, sideBySide, splitBounds, effectiveSplitRatio, setBoundedSplitRatio,
    observeSeparator, handleSplitResizerPointerDown,
    handleTabDragStart, handleTabDragOver, handleTabDrop, clearTabDrag, handleSplitDropZoneDrop,
  }
}
