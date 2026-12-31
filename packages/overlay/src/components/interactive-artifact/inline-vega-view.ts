import vegaEmbed, { vega, type Result } from "vega-embed"
import { normalize, type TopLevelSpec } from "vega-lite"
import { createEffect, createUniqueId, onCleanup, onMount } from "solid-js"
import { observeAppliedTheme } from "../../services/theme"
import {
  artifactVegaCountTitle,
  artifactVegaLocale,
  localizeVegaSpecTitles,
} from "../../services/artifact-vega-locale"
import { artifactLabelFilename } from "../../services/artifact-export"
import { artifactVisualTheme, type ArtifactVisualTheme } from "./theme-color"
import { INLINE_VEGA_EMBED_OPTIONS } from "./vega-embed-policy"
import { LocalizedVegaView } from "./localized-vega-view"
import {
  extractScenegraphMarkPoints,
  resolveNextChartPointIndex,
  type ChartKeyboardPoint,
} from "./chart-keyboard"
import { localeTag, sanitizeLocale, t } from "../../utils/i18n"
import { hasBlockingModalLayer, isReadingViewportVisible, topLayerPortalMount } from "../../utils/top-layer"
import { captureApiAuthority } from "../../services/api-state"
import { artifactVegaInteractionChanges, artifactVegaInteractionState, artifactVegaReadingState } from "../../services/artifact-vega-state"
import {
  artifactVegaResponsiveConfig,
  DEFAULT_AXIS_LABEL_PADDING,
  isCompactVegaLayout,
  resolveBaseVegaAxisPolicy,
  resolveBottomAxisLayout,
  resolveResponsiveCategoryAxisLayout,
  resolveResponsiveLegendLayout,
  resolveScaledVegaTypography,
  type ResponsiveCategoryAxisLayout,
  type ResponsiveLegendLayout,
} from "../../services/artifact-vega-layout"
import { currentUIScale } from "../../utils/layout-tokens"
import { artifactVegaPosition, setArtifactVegaPosition } from "../../store/conversation-ui"

type Size = { width: number; height: number }

function artifactVegaConfig(
  theme: ArtifactVisualTheme,
  label: string,
  containerSized: boolean,
  compact: boolean,
  axisLayout: ResponsiveCategoryAxisLayout,
  legendLayout: ResponsiveLegendLayout,
  normalized: unknown,
  uiScale: number,
  source: Record<string, unknown> = {},
): Record<string, unknown> {
  const locale = sanitizeLocale(localeTag())
  const responsive = artifactVegaResponsiveConfig(compact, containerSized)
  const typography = resolveScaledVegaTypography(uiScale)
  const baseAxisPolicy = resolveBaseVegaAxisPolicy(uiScale)
  const defaults = {
    description: label,
    countTitle: artifactVegaCountTitle(locale),
    locale: artifactVegaLocale(locale),
    autosize: containerSized
      ? { type: "fit", contains: "padding" }
      : { type: "pad", contains: "padding", resize: true },
    background: theme.surface,
    font: theme.font,
    range: { category: theme.palette },
    axis: {
      domain: false,
      gridColor: theme.border,
      gridOpacity: 0.58,
      labelColor: theme.muted,
      labelFont: theme.font,
      ...baseAxisPolicy,
      labelPadding: DEFAULT_AXIS_LABEL_PADDING,
      tickColor: theme.border,
      tickSize: 4,
      titleColor: theme.muted,
      titleFont: theme.font,
      titleFontWeight: 500,
      titlePadding: 12,
    },
    ...(axisLayout.axisX ? { axisX: axisLayout.axisX } : {}),
    ...resolveBottomAxisLayout(normalized, typography.axisLabel),
    ...(axisLayout.axisBand ? { axisBand: axisLayout.axisBand } : {}),
    legend: {
      labelColor: theme.muted,
      labelFont: theme.font,
      labelFontSize: typography.legendLabel,
      symbolSize: 70,
      titleColor: theme.textStrong,
      titleFont: theme.font,
      titleFontSize: typography.legendTitle,
      titleFontWeight: 600,
      ...responsive.legend,
      ...legendLayout.legend,
    },
    mark: { color: theme.accent },
    line: { strokeWidth: 2.5 },
    point: { filled: true, size: 64, color: theme.accent, opacity: 0.9 },
    circle: { color: theme.accent, opacity: 0.9 },
    square: { color: theme.accent, opacity: 0.9 },
    bar: { cornerRadiusTopLeft: 4, cornerRadiusTopRight: 4 },
    text: { color: theme.text },
    title: {
      anchor: "start",
      color: theme.textStrong,
      subtitleColor: theme.muted,
      font: theme.font,
      fontSize: typography.title,
      fontWeight: 600,
      offset: 14,
      ...responsive.title,
    },
    view: { stroke: "transparent" },
  }
  return vega.mergeConfig<Record<string, unknown>>(defaults, source)
}

export function vegaEscapeOwner(input: { menuTarget: boolean; visible: boolean; blocked: boolean }) {
  return input.menuTarget && input.visible && !input.blocked ? "menu" : "foreground"
}

/** One native View owns interaction; layout only updates its existing dataflow. */
export function createInlineVegaView(input: {
  stateKey: string
  host: () => HTMLDivElement | undefined
  observed: () => Element | undefined
  source: () => Record<string, unknown>
  label: () => string
  data: () => Record<string, unknown>[]
  measure: () => Size
  error: (message: string) => void
  ready?: (host: HTMLElement, ready: boolean) => void
  actions?: false
  onViewChange?: (view: LocalizedVegaView | undefined) => void
}) {
  const owner = { id: input.stateKey, authority: captureApiAuthority() }
  let position = artifactVegaPosition(owner.id, owner.authority)
  let currentReady = false
  const tooltipID = `artifact-vega-tooltip-${createUniqueId()}`
  let tooltip: HTMLDivElement | undefined
  let tooltipOwner: Element | null | undefined
  let current: Result | undefined
  let source: Record<string, unknown> | undefined
  let data: Record<string, unknown>[] | undefined
  let size: Size | undefined
  let compactLayout: boolean | undefined
  let axisLayoutKey: string | undefined
  let legendLayoutKey: string | undefined
  let appliedScale: number | undefined
  let scaleObserver: MutationObserver | undefined
  let disposed = false
  let repaint = true
  let running = false
  let pending = false
  let frame: number | undefined
  let resize: ResizeObserver | undefined
  let intersection: IntersectionObserver | undefined
  let stopTheme: (() => void) | undefined
  let stopActionsEscape: (() => void) | undefined
  let stopKeyboardInspect: (() => void) | undefined
  let keyboardIndex = -1
  let keyboardHighlight: HTMLDivElement | undefined
  let keyboardStatus: HTMLDivElement | undefined

  type VegaTooltipHandler = (handler: unknown, event: MouseEvent, item: unknown, value: unknown) => void
  type InspectableVegaView = {
    tooltip?: () => VegaTooltipHandler | undefined
    scenegraph?: () => { root?: unknown } | undefined
    origin?: () => number[] | undefined
    padding?: () => number | { left?: number; top?: number } | undefined
  }

  function inspectableView(): InspectableVegaView | undefined {
    return current?.view as unknown as InspectableVegaView | undefined
  }

  function ensureKeyboardChrome(host: HTMLDivElement) {
    host.tabIndex = 0
    host.setAttribute("role", "region")
    host.setAttribute("aria-label", input.label())
    if (!keyboardHighlight || keyboardHighlight.parentElement !== host) {
      keyboardHighlight = host.ownerDocument.createElement("div")
      keyboardHighlight.className = "msg-artifact-vega__kbd-highlight"
      keyboardHighlight.dataset.ui = "vega-keyboard-highlight"
      keyboardHighlight.setAttribute("aria-hidden", "true")
      keyboardHighlight.hidden = true
      host.appendChild(keyboardHighlight)
    }
    if (!keyboardStatus || keyboardStatus.parentElement !== host) {
      keyboardStatus = host.ownerDocument.createElement("div")
      keyboardStatus.className = "msg-artifact-vega__kbd-status"
      keyboardStatus.setAttribute("role", "status")
      keyboardStatus.setAttribute("aria-live", "polite")
      keyboardStatus.dataset.ui = "vega-keyboard-status"
      host.appendChild(keyboardStatus)
    }
  }

  function currentMarkPoints(host: HTMLDivElement): { points: ChartKeyboardPoint[]; surfaceRect: DOMRect } | undefined {
    if (!current || !currentReady) return undefined
    const view = inspectableView()
    const surface = host.querySelector<Element>("svg, canvas")
    if (!surface) return undefined
    const surfaceRect = surface.getBoundingClientRect()
    if (surfaceRect.width <= 0 || surfaceRect.height <= 0) return undefined
    const pad = typeof view?.padding === "function" ? view.padding() : undefined
    const paddingLeft = typeof pad === "number" ? pad : typeof pad?.left === "number" ? pad.left : 0
    const paddingTop = typeof pad === "number" ? pad : typeof pad?.top === "number" ? pad.top : 0
    const viewOrigin = typeof view?.origin === "function" ? view.origin() : undefined
    const originX = Array.isArray(viewOrigin) && typeof viewOrigin[0] === "number" && Number.isFinite(viewOrigin[0]) ? viewOrigin[0] : 0
    const originY = Array.isArray(viewOrigin) && typeof viewOrigin[1] === "number" && Number.isFinite(viewOrigin[1]) ? viewOrigin[1] : 0
    const scene = typeof view?.scenegraph === "function" ? view.scenegraph() : undefined
    const root = scene && typeof scene === "object" && "root" in scene ? scene.root : scene
    const points = extractScenegraphMarkPoints(root, {
      left: surfaceRect.left,
      top: surfaceRect.top,
      paddingLeft: originX + paddingLeft,
      paddingTop: originY + paddingTop,
    })
    return { points, surfaceRect }
  }

  function hideKeyboardPoint() {
    keyboardIndex = -1
    if (keyboardHighlight) keyboardHighlight.hidden = true
    if (keyboardStatus) keyboardStatus.textContent = ""
    const view = inspectableView()
    const handler = typeof view?.tooltip === "function" ? view.tooltip() : undefined
    if (handler) {
      handler(view, new MouseEvent("mousemove", { clientX: 0, clientY: 0 }), null, null)
    }
  }

  function showKeyboardPoint(host: HTMLDivElement, index: number): boolean {
    const resolved = currentMarkPoints(host)
    if (!resolved || resolved.points.length === 0) {
      hideKeyboardPoint()
      return false
    }
    const clamped = Math.max(0, Math.min(index, resolved.points.length - 1))
    const point = resolved.points[clamped]!
    keyboardIndex = clamped
    ensureKeyboardChrome(host)
    mountTooltip()
    const hostRect = host.getBoundingClientRect()
    if (keyboardHighlight) {
      const boxLeft = resolved.surfaceRect.left - hostRect.left + host.scrollLeft + point.box.x1
      const boxTop = resolved.surfaceRect.top - hostRect.top + host.scrollTop + point.box.y1
      const boxWidth = Math.max(8, point.box.x2 - point.box.x1)
      const boxHeight = Math.max(8, point.box.y2 - point.box.y1)
      keyboardHighlight.style.left = `${Math.round(boxLeft)}px`
      keyboardHighlight.style.top = `${Math.round(boxTop)}px`
      keyboardHighlight.style.width = `${Math.round(boxWidth)}px`
      keyboardHighlight.style.height = `${Math.round(boxHeight)}px`
      keyboardHighlight.hidden = false
    }
    if (keyboardStatus) {
      keyboardStatus.textContent = point.label
    }
    const view = inspectableView()
    const handler = typeof view?.tooltip === "function" ? view.tooltip() : undefined
    if (handler) {
      const synthetic = new MouseEvent("mousemove", {
        bubbles: false,
        clientX: Math.round(point.clientX),
        clientY: Math.round(point.clientY),
      })
      handler(view, synthetic, point.rawItem, point.rawTooltip ?? point.tooltipFields)
    }
    return true
  }

  function mountTooltip() {
    const host = input.host()
    if (!host || !tooltip) return
    const mount = topLayerPortalMount(host) ?? host.ownerDocument.body
    if (tooltip.parentElement !== mount) mount.appendChild(tooltip)
  }

  function removeTooltip() {
    // A late embed/finalize can recreate this ID after its owner unmounts.
    tooltip?.ownerDocument.getElementById(tooltipID)?.remove()
  }

  function schedule() {
    if (disposed) return
    pending = true
    if (running || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      void update()
    })
  }

  async function update() {
    if (disposed || running || !pending) return
    pending = false
    const host = input.host()
    if (!host) return
    const measured = input.measure()
    if (measured.width <= 0 || measured.height <= 0) return
    size = measured
    if (!tooltip) {
      tooltip = host.ownerDocument.createElement("div")
      tooltip.id = tooltipID
      tooltip.className = "vg-tooltip"
      // Native Vega Tooltip uses viewport coordinates. Escape inline layout
      // containment while keeping expanded details in their current top layer.
      tooltipOwner = host.closest(".msg-artifact")
      tooltipOwner?.addEventListener("toggle", mountTooltip)
      mountTooltip()
    }
    const nextSource = input.source(), nextData = input.data()
    running = true
    try {
      // Only unit/layer plots support container dimensions. A composed plot's
      // width/height signals can belong to its children (including their brushes).
      const normalized = normalize(nextSource as unknown as TopLevelSpec)
      const containerSized = "mark" in normalized || "layer" in normalized
      const nextScale = currentUIScale()
      const nextTypography = resolveScaledVegaTypography(nextScale)
      const nextCompact = isCompactVegaLayout(measured.width, containerSized)
      const nextAxisLayout = resolveResponsiveCategoryAxisLayout({
        spec: nextSource,
        data: nextData,
        measuredWidth: measured.width,
        containerSized,
        fontSize: nextTypography.axisLabel,
      })
      const nextLegendLayout = resolveResponsiveLegendLayout({
        spec: nextSource,
        data: nextData,
        measuredWidth: measured.width,
        containerSized,
        compact: nextCompact,
      })
      if (
        !current ||
        repaint ||
        source !== nextSource ||
        data !== nextData ||
        compactLayout !== nextCompact ||
        axisLayoutKey !== nextAxisLayout.key ||
        legendLayoutKey !== nextLegendLayout.key ||
        appliedScale !== nextTypography.scale
      ) {
        const state = current && source === nextSource && data === nextData
          ? artifactVegaInteractionState(current)
          : artifactVegaReadingState(position, nextSource, nextData)
        repaint = false
        currentReady = false
        current?.finalize()
        current = undefined
        input.onViewChange?.(undefined)
        input.ready?.(host, false)
        host.replaceChildren()
        const config = nextSource.config
        const localizedSource = localizeVegaSpecTitles(nextSource, sanitizeLocale(localeTag()))
        const next = await vegaEmbed(host, {
          ...localizedSource,
          data: { values: nextData },
          ...(containerSized ? {
            width: nextSource.width ?? measured.width,
            height: nextSource.height ?? measured.height,
          } : {}),
          config: artifactVegaConfig(
            artifactVisualTheme(host),
            input.label(),
            containerSized,
            nextCompact,
            nextAxisLayout,
            nextLegendLayout,
            normalized,
            nextTypography.scale,
            config && typeof config === "object" && !Array.isArray(config) ? config as Record<string, unknown> : {},
          ),
        } as unknown as Parameters<typeof vegaEmbed>[1], {
          ...INLINE_VEGA_EMBED_OPTIONS,
          ...(input.actions === false ? { actions: false, forceActionsMenu: false } : {}),
          downloadFileName: artifactLabelFilename(input.label()),
          viewClass: LocalizedVegaView,
          tooltip: { ...INLINE_VEGA_EMBED_OPTIONS.tooltip, id: tooltipID },
          i18n: {
            CLICK_TO_VIEW_ACTIONS: t("artifact.chart.actions"),
            SVG_ACTION: t("artifact.chart.save_svg"),
            PNG_ACTION: t("artifact.chart.save_png"),
          },
        })
        if (disposed) {
          next.finalize()
          return
        }
        current = next
        position = undefined
        source = nextSource
        data = nextData
        compactLayout = nextCompact
        axisLayoutKey = nextAxisLayout.key
        legendLayoutKey = nextLegendLayout.key
        appliedScale = nextTypography.scale
        if (state) {
          current.view.setState(artifactVegaInteractionChanges(state, current.view.getState()))
          await current.view.runAsync()
        }
      }
      // A pending layout may have changed while the renderer was loading.
      size = input.measure()
      if (size.width <= 0 || size.height <= 0) return
      if (containerSized && (nextSource.width === undefined || nextSource.width === "container")) current.view.width(size.width)
      if (containerSized && (nextSource.height === undefined || nextSource.height === "container")) current.view.height(size.height)
      await current.view.resize().runAsync()
      if (!disposed) {
        currentReady = true
        ensureKeyboardChrome(host)
        if (keyboardIndex >= 0 && host.ownerDocument.activeElement === host) {
          showKeyboardPoint(host, keyboardIndex)
        } else {
          hideKeyboardPoint()
        }
        input.error("")
        input.onViewChange?.(current.view instanceof LocalizedVegaView ? current.view : undefined)
        input.ready?.(host, true)
      }
    } catch (reason) {
      currentReady = false
      current?.finalize()
      current = undefined
      input.onViewChange?.(undefined)
      if (!disposed) input.error(reason instanceof Error ? reason.message : String(reason))
    } finally {
      running = false
      if (disposed) removeTooltip()
      if (pending) schedule()
    }
  }

  createEffect(() => {
    input.source()
    input.data()
    schedule()
  })
  createEffect(() => {
    localeTag()
    input.label()
    repaint = true
    schedule()
  })
  onMount(() => {
    stopTheme = observeAppliedTheme(() => {
      repaint = true
      schedule()
    })
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
      scaleObserver = new MutationObserver(() => {
        const nextScale = resolveScaledVegaTypography(currentUIScale()).scale
        if (appliedScale !== undefined && nextScale !== appliedScale) {
          repaint = true
          schedule()
        }
      })
      scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] })
    }
    resize = new ResizeObserver(() => {
      const next = input.measure()
      if (!size || Math.abs(next.width - size.width) > 2 || Math.abs(next.height - size.height) > 2) schedule()
    })
    const observed = input.observed()
    if (observed) resize.observe(observed)
    intersection = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) schedule()
    })
    const host = input.host()
    if (host) {
      intersection.observe(host)
      const doc = host.ownerDocument
      const onEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        const openDetails = host.querySelector<HTMLDetailsElement>("details[open]")
        const enclosingWorkspace = host.closest("[data-artifact-workspace]:popover-open")
        if (!openDetails || vegaEscapeOwner({
          menuTarget: event.composedPath().includes(openDetails),
          visible: isReadingViewportVisible(host),
          blocked: hasBlockingModalLayer(doc, enclosingWorkspace),
        }) !== "menu") return
        event.preventDefault()
        event.stopPropagation()
        openDetails.open = false
        openDetails.querySelector<HTMLElement>("summary")?.focus()
      }
      host.addEventListener("keydown", onEscape)
      stopActionsEscape = () => host.removeEventListener("keydown", onEscape)
      const onChartKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
        if (event.target !== host) return
        if (event.key === "Escape") {
          if (keyboardIndex >= 0) {
            event.preventDefault()
            event.stopPropagation()
            hideKeyboardPoint()
          }
          return
        }
        const resolved = currentMarkPoints(host)
        if (!resolved || resolved.points.length === 0) return
        const nextIndex = resolveNextChartPointIndex(keyboardIndex, resolved.points.length, event.key)
        if (nextIndex === undefined) return
        event.preventDefault()
        event.stopPropagation()
        showKeyboardPoint(host, nextIndex)
      }
      const onChartFocus = () => {
        if (!currentReady) return
        if (host.matches(":focus-visible")) {
          showKeyboardPoint(host, keyboardIndex >= 0 ? keyboardIndex : 0)
        }
      }
      const onChartBlur = () => hideKeyboardPoint()
      const onChartPointerMove = () => {
        if (keyboardIndex >= 0) {
          keyboardIndex = -1
          if (keyboardHighlight) keyboardHighlight.hidden = true
        }
      }
      const onAncestorScroll = () => {
        if (keyboardIndex >= 0) hideKeyboardPoint()
      }
      host.addEventListener("keydown", onChartKeyDown)
      host.addEventListener("focus", onChartFocus)
      host.addEventListener("blur", onChartBlur)
      host.addEventListener("pointermove", onChartPointerMove)
      window.addEventListener("scroll", onAncestorScroll, true)
      stopKeyboardInspect = () => {
        host.removeEventListener("keydown", onChartKeyDown)
        host.removeEventListener("focus", onChartFocus)
        host.removeEventListener("blur", onChartBlur)
        host.removeEventListener("pointermove", onChartPointerMove)
        window.removeEventListener("scroll", onAncestorScroll, true)
      }
    }
  })
  onCleanup(() => {
    disposed = true
    pending = false
    if (frame !== undefined) cancelAnimationFrame(frame)
    resize?.disconnect()
    intersection?.disconnect()
    scaleObserver?.disconnect()
    stopTheme?.()
    stopActionsEscape?.()
    stopKeyboardInspect?.()
    hideKeyboardPoint()
    tooltipOwner?.removeEventListener("toggle", mountTooltip)
    if (currentReady && current && source && data) {
      setArtifactVegaPosition(owner.id, { source, data, state: artifactVegaInteractionState(current) }, owner.authority)
    }
    current?.finalize()
    current = undefined
    input.onViewChange?.(undefined)
    removeTooltip()
  })
}
