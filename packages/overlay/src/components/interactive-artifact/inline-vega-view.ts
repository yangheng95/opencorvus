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
import { localeTag, sanitizeLocale, t } from "../../utils/i18n"
import { hasBlockingModalLayer, isReadingViewportVisible, topLayerPortalMount } from "../../utils/top-layer"
import { captureApiAuthority } from "../../services/api-state"
import { artifactVegaInteractionChanges, artifactVegaInteractionState, artifactVegaReadingState } from "../../services/artifact-vega-state"
import {
  artifactVegaResponsiveConfig,
  isCompactVegaLayout,
  resolveResponsiveCategoryAxisLayout,
  resolveResponsiveLegendLayout,
  type ResponsiveCategoryAxisLayout,
  type ResponsiveLegendLayout,
} from "../../services/artifact-vega-layout"
import { artifactVegaPosition, setArtifactVegaPosition } from "../../store/conversation-ui"

type Size = { width: number; height: number }

function artifactVegaConfig(
  theme: ArtifactVisualTheme,
  label: string,
  containerSized: boolean,
  compact: boolean,
  axisLayout: ResponsiveCategoryAxisLayout,
  legendLayout: ResponsiveLegendLayout,
  source: Record<string, unknown> = {},
): Record<string, unknown> {
  const locale = sanitizeLocale(localeTag())
  const responsive = artifactVegaResponsiveConfig(compact, containerSized)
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
      labelFontSize: 11,
      labelPadding: 8,
      tickColor: theme.border,
      tickSize: 4,
      titleColor: theme.muted,
      titleFont: theme.font,
      titleFontSize: 11,
      titleFontWeight: 500,
      titlePadding: 12,
    },
    ...(axisLayout.axisX ? { axisX: axisLayout.axisX } : {}),
    ...(axisLayout.axisBand ? { axisBand: axisLayout.axisBand } : {}),
    legend: {
      labelColor: theme.muted,
      labelFont: theme.font,
      labelFontSize: 11,
      symbolSize: 70,
      titleColor: theme.textStrong,
      titleFont: theme.font,
      titleFontSize: 11,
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
      fontSize: 14,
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
  onViewChange?: (view: Result["view"] | undefined) => void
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
  let disposed = false
  let repaint = true
  let running = false
  let pending = false
  let frame: number | undefined
  let resize: ResizeObserver | undefined
  let intersection: IntersectionObserver | undefined
  let stopTheme: (() => void) | undefined
  let stopActionsEscape: (() => void) | undefined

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
      const nextCompact = isCompactVegaLayout(measured.width, containerSized)
      const nextAxisLayout = resolveResponsiveCategoryAxisLayout({
        spec: nextSource,
        data: nextData,
        measuredWidth: measured.width,
        containerSized,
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
        legendLayoutKey !== nextLegendLayout.key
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
        input.error("")
        input.onViewChange?.(current.view)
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
    }
  })
  onCleanup(() => {
    disposed = true
    pending = false
    if (frame !== undefined) cancelAnimationFrame(frame)
    resize?.disconnect()
    intersection?.disconnect()
    stopTheme?.()
    stopActionsEscape?.()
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
