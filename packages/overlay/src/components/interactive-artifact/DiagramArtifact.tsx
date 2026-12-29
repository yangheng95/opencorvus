import mermaid from "mermaid"
import { INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH } from "@opencorvus-ai/util/interactive-artifact-limits"
import { Show, createSignal, onCleanup, onMount } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { ArtifactFrame } from "./ArtifactFrame"
import { randomUUID } from "../../utils/random-id"
import { artifactVisualTheme } from "./theme-color"
import { mermaidPieThemeVariables, mermaidThemeCSS } from "./diagram-theme"
import {
  captureDiagramScrollAnchor,
  resolveDiagramDisplayMetrics,
  resolveDiagramResizeScroll,
  type DiagramScrollAnchor,
} from "./diagram-layout"
import { artifactExports, artifactLabelFilename, type ArtifactExport } from "../../services/artifact-export"
import { t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { captureApiAuthority } from "../../services/api"
import { artifactDiagramPosition, setArtifactDiagramPosition } from "../../store/conversation-ui"

type DiagramPayload = Extract<InteractiveArtifactPayload, { renderer: "diagram@1" }>

export function DiagramArtifact(props: { payload: DiagramPayload; stateKey: string }) {
  let viewport: HTMLDivElement | undefined
  let canvas: HTMLDivElement | undefined
  let stopThemeObserver: (() => void) | undefined
  let renderGeneration = 0
  let viewportFrame: number | undefined
  let resizeFrame: number | undefined
  let viewportObserver: ResizeObserver | undefined
  const activeRenderHosts = new Set<HTMLDivElement>()
  let scrollAnchor: DiagramScrollAnchor | undefined
  let lastViewportSize: { width: number; height: number } | undefined
  let applyingResizeAnchor = false

  const cleanupRenderHost = (host?: HTMLDivElement) => {
    if (host) {
      activeRenderHosts.delete(host)
      host.remove()
      return
    }
    for (const current of activeRenderHosts) current.remove()
    activeRenderHosts.clear()
  }
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  let position = artifactDiagramPosition(owner.id, owner.authority)
  const [error, setError] = createSignal("")
  const [renderedSVG, setRenderedSVG] = createSignal<SVGSVGElement>()
  const [naturalSize, setNaturalSize] = createSignal(position?.naturalSize ?? false)
  const dimensions = () => {
    const box = renderedSVG()?.viewBox.baseVal
    if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height }
  }
  const displayMetrics = () =>
    resolveDiagramDisplayMetrics({
      naturalSize: naturalSize(),
      dimensions: dimensions(),
    })

  const updateAnchorFromViewport = (target: HTMLDivElement) => {
    if (!naturalSize() || !renderedSVG() || target.clientWidth <= 0 || target.clientHeight <= 0) return
    scrollAnchor = captureDiagramScrollAnchor({
      scrollLeft: target.scrollLeft,
      scrollTop: target.scrollTop,
      clientWidth: target.clientWidth,
      clientHeight: target.clientHeight,
      scrollWidth: target.scrollWidth,
      scrollHeight: target.scrollHeight,
    })
  }

  const restoreViewport = () => {
    if (!viewport || !renderedSVG()) return
    const target = viewport
    if (position) {
      if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
      const generation = renderGeneration
      viewportFrame = requestAnimationFrame(() => {
        viewportFrame = undefined
        if (!position || target !== viewport || !target.isConnected || generation !== renderGeneration) return
        if (target.clientWidth <= 0 || target.clientHeight <= 0) return
        applyingResizeAnchor = true
        target.scrollTo({ left: position.left, top: position.top })
        position = undefined
        lastViewportSize = { width: target.clientWidth, height: target.clientHeight }
        updateAnchorFromViewport(target)
        requestAnimationFrame(() => {
          applyingResizeAnchor = false
        })
      })
      return
    }
    if (target.clientWidth <= 0 || target.clientHeight <= 0) return
    const nextSize = { width: target.clientWidth, height: target.clientHeight }
    const resized =
      lastViewportSize !== undefined &&
      (Math.abs(nextSize.width - lastViewportSize.width) > 2 || Math.abs(nextSize.height - lastViewportSize.height) > 2)
    lastViewportSize = nextSize
    if (!resized) {
      if (naturalSize() && !scrollAnchor) updateAnchorFromViewport(target)
      return
    }
    if (!naturalSize() || !scrollAnchor) return
    const anchor = scrollAnchor
    if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
    const generation = renderGeneration
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = undefined
      if (target !== viewport || !target.isConnected || generation !== renderGeneration || !naturalSize()) return
      if (target.clientWidth <= 0 || target.clientHeight <= 0) return
      const nextScroll = resolveDiagramResizeScroll({
        anchor,
        clientWidth: target.clientWidth,
        clientHeight: target.clientHeight,
        scrollWidth: target.scrollWidth,
        scrollHeight: target.scrollHeight,
      })
      applyingResizeAnchor = true
      target.scrollTo({ left: nextScroll.left, top: nextScroll.top })
      lastViewportSize = { width: target.clientWidth, height: target.clientHeight }
      requestAnimationFrame(() => {
        applyingResizeAnchor = false
      })
    })
  }

  const toggleSize = () => {
    position = undefined
    scrollAnchor = undefined
    if (viewportFrame !== undefined) cancelAnimationFrame(viewportFrame)
    if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
    viewportFrame = undefined
    resizeFrame = undefined
    const natural = !naturalSize()
    setNaturalSize(natural)
    if (!viewport) return
    const target = viewport
    const generation = renderGeneration
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = undefined
      if (target !== viewport || !target.isConnected || generation !== renderGeneration || naturalSize() !== natural) {
        return
      }
      applyingResizeAnchor = true
      if (natural) {
        target.scrollTo({ left: Math.max(0, (target.scrollWidth - target.clientWidth) / 2), top: 0 })
        lastViewportSize = { width: target.clientWidth, height: target.clientHeight }
        updateAnchorFromViewport(target)
      } else {
        target.scrollTo({ left: 0, top: 0 })
        lastViewportSize = { width: target.clientWidth, height: target.clientHeight }
      }
      requestAnimationFrame(() => {
        applyingResizeAnchor = false
      })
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
    const visualTheme = artifactVisualTheme(viewport)
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      maxTextSize: INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH,
      htmlLabels: false,
      theme: dark ? "dark" : "neutral",
      themeVariables: {
        ...mermaidPieThemeVariables(dark),
        edgeLabelBackground: visualTheme.surface,
      },
      themeCSS: mermaidThemeCSS(visualTheme.surface),
      fontFamily: visualTheme.font,
      flowchart: { useMaxWidth: true },
    })
    const renderHost = document.createElement("div")
    renderHost.setAttribute("aria-hidden", "true")
    renderHost.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden;pointer-events:none;overflow:hidden;"
    document.body.appendChild(renderHost)
    activeRenderHosts.add(renderHost)
    const id = `artifact-diagram-${randomUUID().replaceAll("-", "")}`
    void mermaid
      .render(id, props.payload.source, renderHost)
      .then(({ svg, bindFunctions }) => {
        if (!canvas || generation !== renderGeneration) return
        canvas.innerHTML = svg
        bindFunctions?.(canvas)
        const svgEl = canvas.querySelector("svg") ?? undefined
        setRenderedSVG(svgEl)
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
    const target = viewport
    const onScroll = () => {
      if (!target || applyingResizeAnchor || !naturalSize()) return
      if (!lastViewportSize) {
        lastViewportSize = { width: target.clientWidth, height: target.clientHeight }
      }
      // Ignore layout-driven scroll clamping emitted while viewport dimensions are changing.
      if (
        Math.abs(target.clientWidth - lastViewportSize.width) > 2 ||
        Math.abs(target.clientHeight - lastViewportSize.height) > 2
      ) {
        return
      }
      updateAnchorFromViewport(target)
    }
    if (target) {
      target.addEventListener("scroll", onScroll, { passive: true })
      viewportObserver = new ResizeObserver(restoreViewport)
      viewportObserver.observe(target)
    }
    stopThemeObserver = observeAppliedTheme(render)
    onCleanup(() => {
      target?.removeEventListener("scroll", onScroll)
    })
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
    if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
    stopThemeObserver?.()
    viewportObserver?.disconnect()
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
