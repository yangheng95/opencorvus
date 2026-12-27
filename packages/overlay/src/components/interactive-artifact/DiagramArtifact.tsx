import mermaid from "mermaid"
import { INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH } from "@opencorvus-ai/util/interactive-artifact-limits"
import { Show, createSignal, onCleanup, onMount } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { ArtifactFrame } from "./ArtifactFrame"
import { randomUUID } from "../../utils/random-id"
import { artifactVisualTheme } from "./theme-color"
import { mermaidPieThemeVariables } from "./diagram-theme"
import { artifactExports, artifactLabelFilename, type ArtifactExport } from "../../services/artifact-export"
import { t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { captureApiAuthority } from "../../services/api"
import { artifactDiagramPosition, setArtifactDiagramPosition } from "../../store/conversation-ui"

type DiagramPayload = Extract<InteractiveArtifactPayload, { renderer: "diagram@1" }>

const MIN_READABLE_DIAGRAM_LABEL_PX = 11
const DEFAULT_DIAGRAM_LABEL_PX = 16

export function DiagramArtifact(props: { payload: DiagramPayload; stateKey: string }) {
  let viewport: HTMLDivElement | undefined
  let canvas: HTMLDivElement | undefined
  let stopThemeObserver: (() => void) | undefined
  let renderGeneration = 0
  let viewportFrame: number | undefined
  let restoreObserver: ResizeObserver | undefined
  let viewportWidthObserver: ResizeObserver | undefined
  let activeRenderHost: HTMLDivElement | undefined

  const cleanupRenderHost = (host?: HTMLDivElement) => {
    const target = host ?? activeRenderHost
    if (!target) return
    if (activeRenderHost === target) activeRenderHost = undefined
    target.remove()
  }
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  let position = artifactDiagramPosition(owner.id, owner.authority)
  const [error, setError] = createSignal("")
  const [renderedSVG, setRenderedSVG] = createSignal<SVGSVGElement>()
  const [naturalSize, setNaturalSize] = createSignal(position?.naturalSize ?? false)
  const [viewportInnerWidth, setViewportInnerWidth] = createSignal(0)
  const [labelFontPx, setLabelFontPx] = createSignal(DEFAULT_DIAGRAM_LABEL_PX)
  const dimensions = () => {
    const box = renderedSVG()?.viewBox.baseVal
    if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height }
  }
  const displayMetrics = () => {
    const size = dimensions()
    if (!size) return undefined
    if (naturalSize()) {
      return { explicit: true, width: size.width, height: size.height }
    }
    const baseFont = labelFontPx()
    const minScale = baseFont > 0 ? Math.min(1, MIN_READABLE_DIAGRAM_LABEL_PX / baseFont) : 1
    const minReadableWidth = Math.min(size.width, Math.ceil(size.width * minScale))
    const innerWidth = viewportInnerWidth()
    if (innerWidth > 0 && innerWidth < minReadableWidth) {
      return {
        explicit: true,
        width: minReadableWidth,
        height: Math.round(size.height * (minReadableWidth / size.width)),
      }
    }
    return { explicit: false, width: size.width, height: size.height }
  }
  const measureViewportInnerWidth = () => {
    if (!viewport) return
    const style = getComputedStyle(viewport)
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
    const inner = Math.max(0, Math.floor(viewport.clientWidth - padX))
    setViewportInnerWidth(inner)
  }

  const restoreViewport = () => {
    if (!position || !viewport || !renderedSVG()) return
    if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
    const target = viewport
    const generation = renderGeneration
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = undefined
      if (!position || target !== viewport || !target.isConnected || generation !== renderGeneration) return
      if (target.clientWidth <= 0 || target.clientHeight <= 0) return
      target.scrollTo({ left: position.left, top: position.top })
      position = undefined
      restoreObserver?.disconnect()
    })
  }

  const toggleSize = () => {
    position = undefined
    restoreObserver?.disconnect()
    if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
    viewportFrame = undefined
    const natural = !naturalSize()
    setNaturalSize(natural)
    if (!natural || !viewport) return
    const target = viewport
    const generation = renderGeneration
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = undefined
      if (target !== viewport || !target.isConnected || generation !== renderGeneration || !naturalSize()) return
      target.scrollTo({ left: Math.max(0, (target.scrollWidth - target.clientWidth) / 2), top: 0 })
    })
  }

  const exportFiles = (): ArtifactExport[] => {
    const files = artifactExports(props.payload)
    const svg = renderedSVG()
    const size = dimensions()
    if (!svg || !size) return files
    const exported = svg.cloneNode(true) as SVGSVGElement
    exported.setAttribute("width", String(size.width))
    exported.setAttribute("height", String(size.height))
    exported.style.removeProperty("max-width")
    const background = getComputedStyle(svg).backgroundColor
    const color = background === "rgba(0, 0, 0, 0)"
      ? getComputedStyle(viewport!).backgroundColor
      : background
    const box = svg.viewBox.baseVal
    const backdrop = document.createElementNS(svg.namespaceURI, "rect")
    backdrop.setAttribute("x", String(box.x))
    backdrop.setAttribute("y", String(box.y))
    backdrop.setAttribute("width", String(size.width))
    backdrop.setAttribute("height", String(size.height))
    backdrop.setAttribute("style", `fill: ${color}; stroke: none;`)
    exported.style.backgroundColor = "transparent"
    exported.prepend(backdrop)
    files.push({
      filename: `${artifactLabelFilename(props.payload.title)}.svg`,
      mime: "image/svg+xml;charset=utf-8",
      text: new XMLSerializer().serializeToString(exported),
    })
    return files
  }

  const render = () => {
    if (!viewport || !canvas) return
    const generation = ++renderGeneration
    setError("")
    const dark = appliedColorScheme() === "dark"
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      maxTextSize: INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH,
      htmlLabels: false,
      theme: dark ? "dark" : "neutral",
      themeVariables: { ...mermaidPieThemeVariables(dark) },
      fontFamily: artifactVisualTheme(viewport).font,
      flowchart: { useMaxWidth: true },
    })
    cleanupRenderHost()
    const renderHost = document.createElement("div")
    renderHost.setAttribute("aria-hidden", "true")
    renderHost.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden;pointer-events:none;overflow:hidden;"
    document.body.appendChild(renderHost)
    activeRenderHost = renderHost
    const id = `artifact-diagram-${randomUUID().replaceAll("-", "")}`
    void mermaid
      .render(id, props.payload.source, renderHost)
      .then(({ svg, bindFunctions }) => {
        if (!canvas || generation !== renderGeneration) return
        canvas.innerHTML = svg
        bindFunctions?.(canvas)
        const svgEl = canvas.querySelector("svg") ?? undefined
        setRenderedSVG(svgEl)
        const sampleLabel = svgEl?.querySelector("text, tspan")
        const measuredFont = sampleLabel ? parseFloat(getComputedStyle(sampleLabel).fontSize) : Number.NaN
        setLabelFontPx(Number.isFinite(measuredFont) && measuredFont > 0 ? measuredFont : DEFAULT_DIAGRAM_LABEL_PX)
        measureViewportInnerWidth()
        restoreViewport()
      })
      .catch((reason: unknown) => {
        if (generation !== renderGeneration) return
        setRenderedSVG(undefined)
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        cleanupRenderHost(renderHost)
      })
  }

  onMount(() => {
    if (viewport) {
      measureViewportInnerWidth()
      viewportWidthObserver = new ResizeObserver(measureViewportInnerWidth)
      viewportWidthObserver.observe(viewport)
    }
    if (position && viewport) {
      restoreObserver = new ResizeObserver(restoreViewport)
      restoreObserver.observe(viewport)
    }
    stopThemeObserver = observeAppliedTheme(render)
  })

  onCleanup(() => {
    if (viewport && renderedSVG()) {
      setArtifactDiagramPosition(owner.id, position ?? {
        naturalSize: naturalSize(), left: viewport.scrollLeft, top: viewport.scrollTop,
      }, owner.authority)
    }
    renderGeneration += 1
    cleanupRenderHost()
    if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
    stopThemeObserver?.()
    restoreObserver?.disconnect()
    viewportWidthObserver?.disconnect()
  })

  return (
    <ArtifactFrame
      payload={props.payload}
      title={props.payload.title}
      kind="Diagram"
      exportFiles={exportFiles}
      copyText={() => props.payload.source}
      headerActions={
        <Show when={dimensions()}>
          <Button variant="ghost" size="sm" tone="neutral" onClick={toggleSize}>
            {naturalSize() ? t("artifact.diagram.fit_view") : t("artifact.diagram.actual_size")}
          </Button>
        </Show>
      }
    >
      <Show when={!error()} fallback={
        <Feedback class="msg-artifact-render-error" tone="error" title={t("chat.artifacts.render_failed")} details={error()}>
          {t("chat.artifacts.render_failed_hint")}
        </Feedback>
      }>
        <div
          class="msg-artifact-diagram"
          role="region"
          aria-label={props.payload.title}
          tabIndex={0}
          data-natural-size={displayMetrics()?.explicit ? "true" : undefined}
          style={{
            "--diagram-natural-width": displayMetrics() ? `${displayMetrics()!.width}px` : undefined,
            "--diagram-natural-height": displayMetrics() ? `${displayMetrics()!.height}px` : undefined,
          }}
          ref={(element) => {
            viewport = element
          }}
        >
          <Show when={!renderedSVG()}>
            <div class="msg-artifact-diagram__loading" role="status">{t("common.loading")}</div>
          </Show>
          <div
            class="msg-artifact-diagram__canvas"
            ref={(element) => {
              canvas = element
            }}
          />
        </div>
      </Show>
    </ArtifactFrame>
  )
}
