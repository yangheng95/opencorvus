import { createMemo, createSignal, onCleanup } from "solid-js"
import { currentUIScale } from "../../utils/layout-tokens"
import type { RightDockProps } from "./model"

export function feasibleSplitRatioBounds(
  bodyEl: HTMLDivElement | undefined,
  sideBySide: boolean,
): { min: number; max: number } {
  if (!bodyEl) return { min: 0.25, max: 0.75 }
  const rect = bodyEl.getBoundingClientRect()
  const scale = currentUIScale()
  if (sideBySide) {
    const resizerWidth =
      bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-resizer"]')?.getBoundingClientRect().width ?? 1
    const available = rect.width - resizerWidth
    if (!Number.isFinite(available) || available <= 0) return { min: 0.25, max: 0.75 }
    const minTrack = 220 * scale
    const bound = Math.min(0.45, Math.max(0.25, minTrack / available))
    return { min: bound, max: Math.max(bound, 1 - bound) }
  }
  const resizerHeight =
    bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-resizer"]')?.getBoundingClientRect().height ?? 1
  const splitHeaderHeight =
    bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-header"]')?.getBoundingClientRect().height ?? 0
  const available = rect.height - resizerHeight - splitHeaderHeight
  if (!Number.isFinite(available) || available <= 0) return { min: 0.25, max: 0.75 }
  const cssMinTrack = Math.min(available * 0.42, 220 * scale)
  const primaryMin = Math.max(cssMinTrack, measureStackedPaneMinHeight(bodyEl, "primary"))
  const secondaryMin = Math.max(cssMinTrack, measureStackedPaneMinHeight(bodyEl, "secondary") - splitHeaderHeight)
  const lower = Math.min(0.45, Math.max(0.25, primaryMin / available))
  const upper = Math.max(lower, Math.min(0.75, 1 - Math.min(0.45, Math.max(0.25, secondaryMin / available))))
  return { min: lower, max: upper }
}

export function clampStackedSplitRatio(
  rawRatio: number,
  containerHeight: number,
  primaryMinPx: number,
  secondaryMinPx: number,
): number {
  if (!Number.isFinite(rawRatio)) return 0.5
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) {
    return Math.min(0.75, Math.max(0.25, rawRatio))
  }
  const maxMinFraction = 0.45
  const minPrimary = Math.min(maxMinFraction, Math.max(0.25, primaryMinPx / containerHeight))
  const minSecondary = Math.min(maxMinFraction, Math.max(0.25, secondaryMinPx / containerHeight))
  const lower = minPrimary
  const upper = Math.max(lower, 1 - minSecondary)
  return Math.min(upper, Math.max(lower, rawRatio))
}

function measureStackedPaneMinHeight(bodyEl: HTMLDivElement, role: "primary" | "secondary"): number {
  const scale = currentUIScale()
  const readableBodyMin = Math.round(72 * scale)
  const pane = bodyEl.querySelector<HTMLElement>(`.center-workbench-view[data-split-role="${role}"]`)
  if (!pane) return Math.round(120 * scale)
  let chrome = 0
  if (role === "secondary") {
    const splitHeader = bodyEl.querySelector<HTMLElement>('[data-ui="right-dock-split-header"]')
    if (splitHeader) chrome += splitHeader.getBoundingClientRect().height
  }
  for (const selector of [
    ".file-editor-header",
    ".file-editor-text-toolbar",
    ".file-editor-footer",
    ".terminal-panel__toolbar",
  ]) {
    const el = pane.querySelector<HTMLElement>(selector)
    if (el) chrome += el.getBoundingClientRect().height
  }
  return Math.max(Math.round(120 * scale), Math.ceil(chrome + readableBodyMin))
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
  const [splitBounds, setSplitBounds] = createSignal<{ min: number; max: number }>({ min: 0.25, max: 0.75 })
  const effectiveSplitRatio = createMemo(() => {
    const raw = props.splitRatio?.() ?? 0.5
    const bounds = splitBounds()
    return Math.min(bounds.max, Math.max(bounds.min, raw))
  })
  const observeSeparator = (element: HTMLDivElement) => {
    const measure = () => {
      const nextAxis = getComputedStyle(element).getPropertyValue("--right-dock-split-axis").trim() === "x"
      setSideBySide(nextAxis)
      setSplitBounds(feasibleSplitRatioBounds(bodyAccessor(), nextAxis))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const bodyEl = bodyAccessor()
    if (bodyEl) observer.observe(bodyEl)
    measure()
    onCleanup(() => observer.disconnect())
  }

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
      const raw = sideBySide() ? (clientX - rect.left) / rect.width : (clientY - rect.top) / rect.height
      const bounds = feasibleSplitRatioBounds(bodyEl, sideBySide())
      setSplitBounds(bounds)
      const next = Math.min(bounds.max, Math.max(bounds.min, raw))
      props.onSplitRatioChange?.(next)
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
    canDropToSplit, splitTab, sideBySide, splitBounds, effectiveSplitRatio, observeSeparator, handleSplitResizerPointerDown,
    handleTabDragStart, handleTabDragOver, handleTabDrop, clearTabDrag, handleSplitDropZoneDrop,
  }
}
