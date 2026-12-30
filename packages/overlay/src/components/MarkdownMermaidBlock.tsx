import { INTERACTIVE_DIAGRAM_MAX_SOURCE_LENGTH } from "@opencorvus-ai/util/interactive-artifact-limits"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { appliedColorScheme, observeAppliedTheme } from "../services/theme"
import { t } from "../utils/i18n"
import { randomUUID } from "../utils/random-id"
import { artifactVisualTheme } from "./interactive-artifact/theme-color"
import { mermaidPieThemeVariables, mermaidThemeCSS } from "./interactive-artifact/diagram-theme"
import { Button } from "./ui/Button"

let mermaidPromise: Promise<typeof import("mermaid").default> | undefined
function loadMermaid() {
  mermaidPromise ??= import("mermaid").then((mod) => mod.default)
  return mermaidPromise
}

/**
 * Lazily renders fenced `mermaid` code blocks in Markdown documents and chat
 * messages into theme-aware SVG diagrams while preserving raw source fallback
 * during streaming, syntax errors, or explicit Source toggle.
 */
export function MarkdownMermaidBlock(props: {
  source: string
  streaming?: boolean
  preElement: HTMLElement | null
}) {
  let stageRef: HTMLDivElement | undefined
  const [view, setView] = createSignal<"diagram" | "source">("diagram")
  const [rendered, setRendered] = createSignal(false)
  let generation = 0
  const activeRenderHosts = new Set<HTMLDivElement>()

  const cleanupRenderHost = (host?: HTMLDivElement) => {
    if (host) {
      activeRenderHosts.delete(host)
      host.remove()
      return
    }
    for (const node of activeRenderHosts) node.remove()
    activeRenderHosts.clear()
  }

  const syncPreVisibility = () => {
    if (!props.preElement) return
    props.preElement.hidden = view() === "diagram" && rendered()
  }

  createEffect(() => {
    syncPreVisibility()
  })

  onCleanup(() => {
    generation += 1
    cleanupRenderHost()
    if (props.preElement) props.preElement.hidden = false
  })

  createEffect(() => {
    const source = props.source.trim()
    const streaming = Boolean(props.streaming)
    if (!source || streaming) {
      setRendered(false)
      return
    }

    let disposed = false
    const renderDiagram = () => {
      const stage = stageRef
      if (disposed || !stage || !stage.isConnected) return
      const run = ++generation
      const dark = appliedColorScheme() === "dark"
      const visualTheme = artifactVisualTheme(stage)
      void loadMermaid()
        .then((mermaid) => {
          if (disposed || run !== generation || !stage.isConnected) return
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
          const id = `md-mermaid-${randomUUID().replaceAll("-", "")}`
          return mermaid
            .render(id, source, renderHost)
            .then(({ svg, bindFunctions }) => {
              if (disposed || run !== generation || !stage.isConnected) return
              stage.innerHTML = svg
              bindFunctions?.(stage)
              const svgEl = stage.querySelector("svg")
              if (svgEl) {
                setRendered(true)
              } else {
                stage.replaceChildren()
                setRendered(false)
              }
            })
            .catch(() => {
              if (disposed || run !== generation) return
              stage.replaceChildren()
              setRendered(false)
            })
            .finally(() => {
              cleanupRenderHost(renderHost)
            })
        })
        .catch(() => {
          if (disposed || run !== generation) return
          setRendered(false)
        })
    }

    renderDiagram()
    const stopTheme = observeAppliedTheme(renderDiagram)
    onCleanup(() => {
      disposed = true
      stopTheme()
    })
  })

  return (
    <div class="md-mermaid" data-ui="markdown-mermaid-block" data-rendered={rendered() ? "true" : "false"}>
      <Show when={rendered()}>
        <div class="md-mermaid__bar">
          <Button
            type="button"
            variant="ghost"
            size="mini"
            tone="neutral"
            data-ui="markdown-mermaid-toggle"
            aria-pressed={view() === "source"}
            onClick={() => setView((current) => (current === "diagram" ? "source" : "diagram"))}
          >
            {t(view() === "diagram" ? "file_editor.view_source" : "file_editor.view_preview")}
          </Button>
        </div>
      </Show>
      <div
        ref={(el) => {
          stageRef = el
        }}
        class="md-mermaid__stage"
        data-ui="markdown-mermaid-diagram"
        hidden={view() !== "diagram" || !rendered()}
      />
    </div>
  )
}
