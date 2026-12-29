import { REGISTERED_ICONS, LUCIDE_ICON_NAMES, type IconName } from "../components/ui/Icon"
import { type PaneState, type PaneConfig, PANEL_PANE_CONFIG, renderPaneLayout, bindPaneResize } from "../services/pane"
import { createSignal } from "solid-js"
import {
  createLayoutTokenResolver,
  currentUIScale,
  layoutTokenPx,
  rsiDockGeometry,
  rsiDockResizeBounds,
  type RsiDockResizeBounds,
} from "../utils/layout-tokens"
import { rightDockOpen } from "../store/right-dock"
import { settingsStore, setSettingsStore } from "../store/settings"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { isImeKeyboardEvent } from "../utils/keyboard"
import {
  rsiDockWidth,
  clampRsiDockWidth,
  RSI_DOCK_DEFAULT_WIDTH,
  rsiDockOpen,
  rsiDockExpanded,
  RSI_DOCK_MIN_WIDTH,
  setRsiDockWidth,
} from "../store/rsi-dock"
import { persistMainSettings } from "./diagnostics"
import { disposers, listenerOpts } from "./lifetime"
import { applyZoom } from "../services/theme"

const REGISTERED_ICON_NAMES = new Set<string>(REGISTERED_ICONS)

const LUCIDE_ICON_NAME_SET = new Set<string>(LUCIDE_ICON_NAMES)

const [rightDockCompactSingleValue, setRightDockCompactSingleValue] = createSignal(false)
export const rightDockCompactSingle = rightDockCompactSingleValue

let pendingPaneLayoutState: PaneState | null = null

const [panelInlineSize, setPanelInlineSize] = createSignal(0, { equals: false })
const [narrowSidebarExpanded, setNarrowSidebarExpanded] = createSignal(false)
export { panelInlineSize, setNarrowSidebarExpanded }

export const workspacePaneConfig: PaneConfig = {
  ...PANEL_PANE_CONFIG,
  remainingMinWidth: (tokens = createLayoutTokenResolver()) => {
    const dockMin = rightDockOpen()
      ? tokens.tokenPx("--ui-workbench-panel-min-width") + tokens.tokenPx("--oc-border-width")
      : rsiDockOpen()
        ? Math.round(RSI_DOCK_MIN_WIDTH * currentUIScale()) + tokens.tokenPx("--ui-gap-md")
        : 0
    return tokens.tokenPx("--ui-chat-min-width") + dockMin
  },
}

export function measurePanelInlineSize(): void {
  const width = document.getElementById("panelBody")?.clientWidth
  if (width && width > 0) setPanelInlineSize(width)
}

export function sidebarNeedsReadingSpace(): boolean {
  const width = panelInlineSize()
  if (width <= 0) return false
  const tokens = createLayoutTokenResolver()
  return (
    width <
    tokens.tokenPx("--ui-navigation-width") +
      tokens.tokenPx("--ui-rail-min-width") +
      tokens.tokenPx("--ui-resizer-width") +
      workspacePaneConfig.remainingMinWidth(tokens)
  )
}

export function sidebarCollapsedForLayout(): boolean {
  if (sidebarNeedsReadingSpace()) return !narrowSidebarExpanded()
  return settingsStore.sidebarCollapsed
}

function flushPaneLayout(): void {
  const state = pendingPaneLayoutState
  pendingPaneLayoutState = null
  if (!state) return
  renderPaneLayout(state, workspacePaneConfig)
}

export const renderPaneLayoutOnFrame = createAnimationFrameScheduler(flushPaneLayout)

export function schedulePaneLayout(state: PaneState): void {
  pendingPaneLayoutState = { ...state }
  renderPaneLayoutOnFrame.schedule()
}

export function iconHtmlName(name: string): IconName {
  if (!REGISTERED_ICON_NAMES.has(name)) throw new Error(`Unknown icon "${name}"`)
  return name as IconName
}

export function iconHtmlClassName(name: string, className?: string): string {
  if (LUCIDE_ICON_NAME_SET.has(name)) return className ?? ""
  return ["lucide", `lucide-${name}`, className].filter(Boolean).join(" ")
}

function measureScrollbarGutter(elementIdentifier: string): number {
  const scroll = document.getElementById(elementIdentifier)
  if (!scroll) throw new Error(`Scrollbar gutter measurement requires #${elementIdentifier}.`)
  const gutter = scroll.offsetWidth - scroll.clientWidth
  if (!Number.isFinite(gutter) || gutter < 0) {
    throw new Error(`Scrollbar gutter for #${elementIdentifier} resolved to invalid width: ${gutter}`)
  }
  return gutter
}

function syncScrollbarGutters(): void {
  const rootStyle = document.documentElement.style
  rootStyle.setProperty("--ui-chat-scrollbar-gutter-x", `${measureScrollbarGutter("chatScroll")}px`)
  rootStyle.setProperty("--ui-left-rail-scrollbar-gutter-x", `${measureScrollbarGutter("workLedgerProjectsScroll")}px`)
}

export const syncScrollbarGuttersOnFrame = createAnimationFrameScheduler(syncScrollbarGutters)

function currentRsiDockResizeBounds(scale = currentUIScale()): RsiDockResizeBounds {
  const workspace = document.getElementById("workspaceMain")
  return rsiDockResizeBounds({
    workspaceWidth: workspace?.clientWidth ?? 0,
    scale,
    rightDockMaxPx: layoutTokenPx("--ui-right-dock-max-width"),
    chatMinPx: layoutTokenPx("--ui-chat-min-width"),
    gapMdPx: layoutTokenPx("--ui-gap-md"),
  })
}

function clampReachableRsiDockWidth(raw: number, scale = currentUIScale()): number {
  const bounds = currentRsiDockResizeBounds(scale)
  const base = clampRsiDockWidth(raw, scale)
  return Math.max(bounds.min, Math.min(bounds.max, base))
}

export function renderRsiDockWidth(): void {
  const dock = document.getElementById("rsiDock")
  if (!dock) return
  const scale = currentUIScale()
  const raw = rsiDockWidth()
  const clamped =
    Number.isFinite(raw) && raw > 0
      ? clampReachableRsiDockWidth(raw, scale)
      : clampReachableRsiDockWidth(RSI_DOCK_DEFAULT_WIDTH, scale)
  if (Number.isFinite(raw) && raw > 0) {
    dock.style.setProperty("--rsi-dock-width", `${clamped}px`)
  } else {
    dock.style.removeProperty("--rsi-dock-width")
  }
  renderRsiDockHandleSemanticsOnFrame.schedule()
}

function renderRsiDockHandleSemantics(): void {
  const dock = document.getElementById("rsiDock")
  const handle = document.getElementById("rsiDockResizer")
  if (!dock || !handle) return
  const scale = currentUIScale()
  const bounds = currentRsiDockResizeBounds(scale)
  const geometry = rsiDockGeometry(dock.getBoundingClientRect().width, scale, rsiDockOpen() && !rsiDockExpanded(), bounds)
  document.documentElement.style.setProperty("--rsi-dock-active-offset", `${geometry.offset}px`)
  if (dock.dataset.open !== "true") {
    handle.removeAttribute("aria-valuemin")
    handle.removeAttribute("aria-valuemax")
    handle.removeAttribute("aria-valuenow")
    handle.removeAttribute("aria-disabled")
    return
  }
  handle.setAttribute("aria-valuemin", String(geometry.min))
  handle.setAttribute("aria-valuemax", String(geometry.max))
  handle.setAttribute("aria-valuenow", String(geometry.now))
  if (geometry.resizable) handle.removeAttribute("aria-disabled")
  else handle.setAttribute("aria-disabled", "true")
}

export const renderRsiDockHandleSemanticsOnFrame = createAnimationFrameScheduler(renderRsiDockHandleSemantics)

export function renderRightDockWidth(): void {
  const dock = document.getElementById("rightDock")
  if (!dock) return
  const raw = Number(settingsStore.rightDockWidth)
  if (Number.isFinite(raw) && raw > 0) dock.style.setProperty("--right-dock-width", `${clampRightDockWidth(raw)}px`)
  else dock.style.removeProperty("--right-dock-width")
  renderRightDockHandleSemanticsOnFrame.schedule()
}

function renderRightDockHandleSemantics(): void {
  const dock = document.getElementById("rightDock")
  const handle = document.getElementById("rightDockResizer")
  const workspace = document.getElementById("workspaceMain")
  if (!dock || !handle) return
  if (dock.dataset.open !== "true") {
    setRightDockCompactSingleValue(false)
    if (workspace) workspace.dataset.rightDockCompactSingle = "false"
    handle.removeAttribute("aria-valuemin")
    handle.removeAttribute("aria-valuemax")
    handle.removeAttribute("aria-valuenow")
    return
  }
  const bounds = rightDockResizeBounds()
  const compactSinglePane = Boolean(
    workspace &&
      workspace.clientWidth > 0 &&
      workspace.clientWidth < bounds.min + layoutTokenPx("--ui-chat-min-width") + rightDockResizerWidth(),
  )
  setRightDockCompactSingleValue(compactSinglePane)
  if (workspace) workspace.dataset.rightDockCompactSingle = compactSinglePane ? "true" : "false"
  handle.setAttribute("aria-valuemin", String(Math.round(bounds.min)))
  handle.setAttribute("aria-valuemax", String(Math.round(bounds.max)))
  handle.setAttribute("aria-valuenow", String(Math.round(clampRightDockWidth(dock.getBoundingClientRect().width))))
}

export const renderRightDockHandleSemanticsOnFrame = createAnimationFrameScheduler(renderRightDockHandleSemantics)

export const paneCallbacks = {
  getState: () => ({
    sidebarCollapsed: sidebarCollapsedForLayout(),
    sidebarWidth: settingsStore.sidebarWidth,
  }),
  onWidthsChanged: (sidebarWidth: number | null) => {
    setSettingsStore({
      ...(sidebarWidth != null ? { sidebarWidth } : {}),
    })
    if (sidebarWidth != null) persistMainSettings("settings.persist-pane-width", "sidebarWidth")
  },
}

// ── Right dock width resize ──
// The right dock is resized by dragging `#rightDockResizer`. Width persists to
// `settingsStore.rightDockWidth` and renders through `renderRightDockWidth`.

function rightDockResizerWidth(): number {
  const handle = document.getElementById("rightDockResizer")
  const measured = handle?.getBoundingClientRect().width
  return measured && measured > 0 ? measured : layoutTokenPx("--ui-gap-md")
}

function rightDockResizeBounds(): { min: number; max: number } {
  const workspace = document.getElementById("workspaceMain")
  const min = layoutTokenPx("--ui-workbench-panel-min-width")
  const configuredMax = layoutTokenPx("--ui-right-dock-max-width")
  const conversationMin = layoutTokenPx("--ui-chat-min-width")
  const resizerWidth = rightDockResizerWidth()
  const max = workspace
    ? Math.min(configuredMax, workspace.clientWidth - conversationMin - resizerWidth)
    : configuredMax
  return { min, max: Math.max(max, min) }
}

function clampRightDockWidth(raw: number): number {
  const { min, max } = rightDockResizeBounds()
  return Math.max(min, Math.min(max, raw))
}

function resizeRightDockByKeyboard(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    isImeKeyboardEvent(event) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return
  }
  const dock = document.getElementById("rightDock")
  if (!dock) return
  const step = 24 * currentUIScale()
  let width = dock.getBoundingClientRect().width
  if (event.key === "ArrowLeft") {
    width += step
  } else if (event.key === "ArrowRight") {
    width -= step
  } else if (event.key === "Home") {
    width = layoutTokenPx("--ui-right-dock-max-width")
  } else if (event.key === "End") {
    width = layoutTokenPx("--ui-workbench-panel-min-width")
  } else {
    return
  }
  event.preventDefault()
  setSettingsStore("rightDockWidth", clampRightDockWidth(width))
  renderRightDockWidth()
  persistMainSettings("settings.persist-right-dock-keyboard", "rightDockWidth")
}

export function installDockResize() {
  {
    const observer = new ResizeObserver(() => renderRightDockHandleSemanticsOnFrame.schedule())
    for (const id of ["rightDock", "workspaceMain"]) {
      const element = document.getElementById(id)
      if (element) observer.observe(element)
    }
    disposers.push(() => observer.disconnect())
    const resizer = document.getElementById("rightDockResizer")
    if (resizer) {
      disposers.push(
        bindPaneResize(resizer, () => {
          const dock = document.getElementById("rightDock")
          if (!dock || dock.dataset.open !== "true") return
          const startWidth = dock.getBoundingClientRect().width
          return {
            move(delta) {
              setSettingsStore("rightDockWidth", clampRightDockWidth(startWidth - delta))
              renderRightDockWidth()
            },
            finish: () => persistMainSettings("settings.persist-right-dock-resize", "rightDockWidth"),
          }
        }),
      )
      resizer.addEventListener("keydown", resizeRightDockByKeyboard, listenerOpts)
      resizer.addEventListener(
        "dblclick",
        () => {
          const dock = document.getElementById("rightDock")
          const workspace = document.getElementById("workspaceMain")
          if (!dock || dock.dataset.open !== "true" || !workspace) return
          const defaultWidth = Math.round(396 * currentUIScale())
          const halfWidth = Math.round(workspace.clientWidth * 0.5)
          const currentWidth = Math.round(dock.getBoundingClientRect().width)
          const targetWidth = Math.abs(currentWidth - defaultWidth) < 28 ? halfWidth : defaultWidth
          setSettingsStore("rightDockWidth", clampRightDockWidth(targetWidth))
          renderRightDockWidth()
          persistMainSettings("settings.persist-right-dock-preset", "rightDockWidth")
        },
        listenerOpts,
      )
    }
    const rsiObserver = new ResizeObserver(() => renderRsiDockHandleSemanticsOnFrame.schedule())
    for (const id of ["rsiDock", "workspaceMain"]) {
      const element = document.getElementById(id)
      if (element) rsiObserver.observe(element)
    }
    disposers.push(() => rsiObserver.disconnect())
    const rsiResizer = document.getElementById("rsiDockResizer")
    if (rsiResizer) {
      disposers.push(
        bindPaneResize(rsiResizer, () => {
          const dock = document.getElementById("rsiDock")
          if (!dock || dock.dataset.open !== "true") return
          const scale = currentUIScale()
          if (!currentRsiDockResizeBounds(scale).resizable) return
          const startWidth = dock.getBoundingClientRect().width
          return {
            move(delta) {
              setRsiDockWidth(clampReachableRsiDockWidth(startWidth - delta, currentUIScale()))
              renderRsiDockWidth()
            },
            finish() {},
          }
        }),
      )
      rsiResizer.addEventListener(
        "keydown",
        (event: KeyboardEvent) => {
          if (
            event.defaultPrevented ||
            isImeKeyboardEvent(event) ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return
          }
          const dock = document.getElementById("rsiDock")
          if (!dock || dock.dataset.open !== "true") return
          const scale = currentUIScale()
          const bounds = currentRsiDockResizeBounds(scale)
          if (!bounds.resizable) {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
              event.preventDefault()
            }
            return
          }
          const step = 24 * scale
          let width = dock.getBoundingClientRect().width
          if (event.key === "ArrowLeft") width += step
          else if (event.key === "ArrowRight") width -= step
          else if (event.key === "Home") width = bounds.max
          else if (event.key === "End") width = bounds.min
          else return
          event.preventDefault()
          setRsiDockWidth(clampReachableRsiDockWidth(width, scale))
          renderRsiDockWidth()
        },
        listenerOpts,
      )
      rsiResizer.addEventListener(
        "dblclick",
        () => {
          const dock = document.getElementById("rsiDock")
          const workspace = document.getElementById("workspaceMain")
          if (!dock || dock.dataset.open !== "true" || !workspace) return
          const scale = currentUIScale()
          const bounds = currentRsiDockResizeBounds(scale)
          if (!bounds.resizable) return
          const defaultWidth = Math.round(RSI_DOCK_DEFAULT_WIDTH * scale)
          const halfWidth = Math.round(workspace.clientWidth * 0.56)
          const currentWidth = Math.round(dock.getBoundingClientRect().width)
          const targetWidth = Math.abs(currentWidth - defaultWidth) < 28 ? halfWidth : defaultWidth
          setRsiDockWidth(clampReachableRsiDockWidth(targetWidth, scale))
          renderRsiDockWidth()
        },
        listenerOpts,
      )
    }
  }
  // ── Global event listeners (
}

function applyWindowResize(): void {
  applyZoom(settingsStore.zoom)
  measurePanelInlineSize()
  syncScrollbarGutters()
  schedulePaneLayout(paneCallbacks.getState())
  renderRightDockWidth()
  renderRsiDockWidth()
}

export const applyWindowResizeOnFrame = createAnimationFrameScheduler(applyWindowResize)
