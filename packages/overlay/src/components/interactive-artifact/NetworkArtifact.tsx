import { displayProperty } from "./preview-lifetime"
import { createRenderer, RendererFailure } from "./RendererFailure"
import { allowsMotion } from "../../utils/motion"
import cytoscape, { type Core } from "cytoscape"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { captureApiAuthority } from "../../services/api"
import {
  artifactNetworkElements,
  artifactNetworkMatchingIDs,
  projectNetworkViewport,
  type ArtifactNetworkPayload,
  type NetworkViewportSize,
} from "../../services/artifact-network"
import { normalizeSearchText } from "../../services/text-search"
import { observeAppliedTheme } from "../../services/theme"
import {
  artifactNetworkPosition,
  conversationArtifactDisplayState,
  setArtifactNetworkPosition,
  setConversationArtifactDisplayState,
  type NetworkReadingPosition,
} from "../../store/conversation-ui"
import { localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { SearchField } from "../ui/SearchField"
import { ArtifactFrame } from "./ArtifactFrame"
import { networkLabelText, readableNetworkLabelFontSize, selectedNetworkNodeStyle } from "./network-style"
import { artifactVisualTheme } from "./theme-color"
import { attachArtifactWheelZoomGuard } from "./wheel-zoom-guard"

const NETWORK_MIN_ZOOM = 0.1
const NETWORK_MAX_ZOOM = 4

export function NetworkArtifact(props: { payload: ArtifactNetworkPayload; stateKey: string }) {
  const renderer = createRenderer()
  let host: HTMLDivElement | undefined
  let graph: Core | undefined
  let stopWheelGuard: (() => void) | undefined
  let stopThemeObserver: (() => void) | undefined
  let resizeObserver: ResizeObserver | undefined
  let resizeFrame = 0
  let initialized = false
  let fittingScope: "all" | "search" | undefined = "all"
  let appliedViewport: NetworkViewportSize | undefined
  let pendingCustomRestore: NetworkReadingPosition | undefined
  const authority = captureApiAuthority()
  const stateKey = props.stateKey
  const filter = () => conversationArtifactDisplayState(props.stateKey)?.query ?? ""
  const setFilter = (query: string) => setConversationArtifactDisplayState(props.stateKey, { query })
  const [selection, setSelection] = createSignal<{ nodes: string[]; edges: string[] }>({ nodes: [], edges: [] })
  const selectedNodes = createMemo(() => {
    const ids = new Set(selection().nodes)
    return props.payload.nodes.filter((node) => ids.has(node.id))
  })
  const selectedEdges = createMemo(() => {
    const ids = new Set(selection().edges)
    return props.payload.edges.filter((edge) => ids.has(edge.id))
  })
  const hasSelection = () => selectedNodes().length + selectedEdges().length > 0
  const selectionLabel = () =>
    t("artifact.network.selected", {
      nodes: new Intl.NumberFormat(localeTag()).format(selectedNodes().length),
      edges: new Intl.NumberFormat(localeTag()).format(selectedEdges().length),
    })
  const query = createMemo(() => normalizeSearchText(filter()))
  const matchingIDs = createMemo(() => artifactNetworkMatchingIDs(props.payload, query()))
  const searchContext = () => {
    const matches = graph?.nodes().filter((node) => matchingIDs().has(node.data("originalID")))
    return matches?.union(matches.connectedEdges()).union(matches.neighborhood("node"))
  }
  const currentGraphViewport = (): NetworkViewportSize | undefined => {
    if (!graph) return undefined
    const width = Math.round(graph.width())
    const height = Math.round(graph.height())
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  const restoreCustomViewport = (saved: NetworkReadingPosition, target: NetworkViewportSize) => {
    if (!graph) return
    if (saved.viewport) {
      graph.viewport(
        projectNetworkViewport({
          pan: saved.pan,
          zoom: saved.zoom,
          from: saved.viewport,
          to: target,
          minZoom: NETWORK_MIN_ZOOM,
          maxZoom: NETWORK_MAX_ZOOM,
        }),
      )
    } else {
      graph.viewport({ pan: saved.pan, zoom: saved.zoom })
    }
    appliedViewport = target
  }
  let appliedLabelFontSize = 12
  const syncReadableLabelFont = (elements: ReturnType<NonNullable<typeof graph>["elements"]>, padding: number) => {
    if (!graph) return
    const targetFontSize = readableNetworkLabelFontSize(graph.zoom())
    if (targetFontSize === appliedLabelFontSize) return
    appliedLabelFontSize = targetFontSize
    graph.style().selector("node").style("font-size", targetFontSize).update()
    // Cytoscape caches rendered labelWidth/labelBounds in rstyle until an
    // uncached bounding-box calculation runs; refresh it before fit/render so
    // larger labels are never clipped to their initial 12px measurement.
    elements.boundingBox({ useCache: false })
    graph.fit(elements, padding)
    graph.forceRender()
  }
  const fitGraph = (scope: "all" | "search", animated = false) => {
    fittingScope = scope
    pendingCustomRestore = undefined
    const viewport = currentGraphViewport()
    if (!graph || !viewport) return
    const elements = scope === "all" ? graph.elements() : searchContext()
    if (!elements?.length) return
    const maxPad = Math.max(12, Math.floor(Math.min(viewport.width, viewport.height) * 0.12))
    const padding = Math.min(scope === "all" ? 28 : 48, maxPad)
    graph.stop()
    if (animated && allowsMotion()) {
      graph.animate({
        fit: { eles: elements, padding },
        duration: 180,
        complete: () => syncReadableLabelFont(elements, padding),
      })
    } else {
      graph.fit(elements, padding)
      syncReadableLabelFont(elements, padding)
    }
    appliedViewport = viewport
  }
  const navigateNode = (direction: 1 | -1) => {
    if (!graph) return
    const matches = graph
      .nodes()
      .filter((node) => matchingIDs().has(node.data("originalID")))
      .toArray()
    if (!matches.length) return
    const current = matches.findIndex((node) => node.selected())
    const next =
      current < 0 ? (direction === 1 ? 0 : matches.length - 1) : (current + direction + matches.length) % matches.length
    graph.batch(() => {
      graph!.elements(":selected").unselect()
      matches[next]!.select()
    })
    fitGraph("search")
  }
  const layoutOptions = (network: Core) => {
    const width = currentGraphViewport()?.width ?? host?.clientWidth ?? 0
    const narrow = width > 0 && width <= 380
    // Breadth-first overlap avoidance measures nodes, not midpoint captions.
    // Keep their spacing when the first mount is in the narrow dock.
    const layered = props.payload.layout === "breadthfirst"
    // Undirected breadth-first puts every maximum-degree node at the root.
    // A split and merge then collapses into a row of overlapping routes.
    // Use directed layers only when every node is reachable from a source.
    const roots = layered && network.edges("[!directed]").empty() ? network.nodes().roots() : undefined
    const directed = roots && roots.nonempty() && roots.union(roots.successors().nodes()).length === network.nodes().length
    const compact = narrow && !(layered && props.payload.edges.some(edge => edge.label))
    return {
      name: props.payload.layout,
      ...(layered ? { directed: !!directed } : {}),
      animate: false,
      fit: true,
      padding: narrow ? 20 : 48,
      avoidOverlap: true,
      nodeDimensionsIncludeLabels: true,
      spacingFactor: compact ? 1.15 : layered ? 2.2 : 1.45,
      ...(props.payload.layout === "cose"
        ? {
            idealEdgeLength: narrow ? 90 : 145,
            nodeRepulsion: narrow ? 8_000 : 16_000,
            componentSpacing: narrow ? 48 : 96,
          }
        : {}),
    }
  }

  const syncNodeLabelPlacement = () => {
    if (!graph) return
    graph.nodes().forEach((node) => {
      const neighbors = node.neighborhood("node")
      if (neighbors.length === 0) {
        node.data("labelAbove", false)
        return
      }
      const y = node.position("y")
      let belowCount = 0
      let aboveCount = 0
      neighbors.forEach((neighbor) => {
        const ny = neighbor.position("y")
        if (ny > y + 8) belowCount += 1
        else if (ny < y - 8) aboveCount += 1
      })
      node.data("labelAbove", belowCount > 0 && aboveCount === 0)
    })
  }

  const applyTheme = () => {
    if (!graph || !host) return
    const theme = artifactVisualTheme(host)
    const groups = [...new Set(props.payload.nodes.map((node) => node.group ?? ""))].sort()
    const groupColors = new Map(groups.map((group, index) => [group, theme.palette[index % theme.palette.length]]))
    graph.nodes().forEach((node) => {
      node.data("themeColor", groupColors.get(String(node.data("group") ?? "")) ?? theme.accent)
      node.data("themeSize", node.degree(false) > 1 ? 36 : 30)
    })
    if (initialized) syncNodeLabelPlacement()
    graph
      .style()
      .selector("node")
      .style({
        label: networkLabelText,
        color: theme.text,
        "background-color": "data(themeColor)",
        "border-color": theme.surface,
        "border-width": "3px",
        width: "data(themeSize)",
        height: "data(themeSize)",
        "text-valign": "bottom",
        "text-margin-y": 9,
        "font-family": theme.font,
        "font-size": appliedLabelFontSize,
        "font-weight": 500,
        "text-background-color": theme.surface,
        "text-background-opacity": 0.96,
        "text-background-padding": "4px",
        "text-background-shape": "roundrectangle",
        "text-wrap": "wrap",
        "text-max-width": "120px",
      })
      .selector("node[?labelAbove]")
      .style({
        "text-valign": "top",
        "text-margin-y": -9,
      })
      .selector("edge")
      .style({
        "line-color": theme.muted,
        "target-arrow-color": theme.muted,
        "target-arrow-shape": "none",
        "curve-style": "bezier",
        "control-point-step-size": 44,
        width: "mapData(weight, 0, 10, 1.2, 3.6)",
        "font-family": theme.font,
        "font-size": 10,
        color: theme.muted,
        "text-wrap": "wrap",
        "text-max-width": "60px",
        "text-margin-y": 0,
        "text-background-color": theme.surface,
        "text-background-opacity": 1,
        "text-background-padding": "4px",
        "text-background-shape": "roundrectangle",
      })
      .selector("edge[label]")
      .style({
        label: networkLabelText,
      })
      .selector("edge[?directed]")
      .style({ "target-arrow-shape": "triangle" })
      .selector(".dimmed")
      .style({ opacity: 0.15 })
      .selector(":selected")
      .style({ opacity: 1 })
      .selector("node:selected")
      .style(selectedNetworkNodeStyle(theme))
      .selector("edge:selected")
      .style({
        "line-color": theme.textStrong,
        "target-arrow-color": theme.textStrong,
        color: theme.textStrong,
        width: 4,
      })
      .update()
    graph.elements().boundingBox({ useCache: false })
  }

  onMount(() =>
    renderer.capture(() => {
      if (!host) return
      const position = artifactNetworkPosition(stateKey, authority)
      fittingScope = position ? position.fittingScope : "all"
      stopWheelGuard = attachArtifactWheelZoomGuard(host)
      graph = cytoscape({
        container: host,
        elements: artifactNetworkElements(props.payload),
        layout: { name: "preset" },
        minZoom: NETWORK_MIN_ZOOM,
        maxZoom: NETWORK_MAX_ZOOM,
        boxSelectionEnabled: true,
      })
      applyTheme()
      graph.on("select unselect", "node, edge", () => {
        const selected = graph!.elements(":selected")
        setSelection({
          nodes: selected.nodes().map((node) => node.data("originalID")),
          edges: selected.edges().map((edge) => edge.data("originalID")),
        })
      })
      graph.on("resize", () => {
        if (fittingScope) fitGraph(fittingScope)
      })
      graph.on("dragpan scrollzoom pinchzoom", () => {
        fittingScope = undefined
        pendingCustomRestore = undefined
        appliedViewport = currentGraphViewport()
      })
      const layout = graph.layout(
        position ? { name: "preset", positions: position.positions, fit: false } : layoutOptions(graph),
      )
      layout.one("layoutstop", () => {
        syncNodeLabelPlacement()
        renderer.ready()
        initialized = true
        if (host) host.dataset.ready = "true"
        if (fittingScope) fitGraph(fittingScope)
        else appliedViewport = currentGraphViewport()
      })
      layout.run()
      if (position) {
        graph
          .elements()
          .filter((element) => position.selected.includes(element.id()))
          .select()
        if (fittingScope) {
          fitGraph(fittingScope)
        } else {
          const initialViewport = currentGraphViewport()
          if (initialViewport) restoreCustomViewport(position, initialViewport)
          else pendingCustomRestore = position
        }
      }
      if (typeof ResizeObserver !== "undefined") {
        let observedWidth = 0
        let observedHeight = 0
        resizeObserver = new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect
          if (!rect || !graph) return
          const nextWidth = Math.round(rect.width)
          const nextHeight = Math.round(rect.height)
          if (nextWidth <= 0 || nextHeight <= 0) return
          if (nextWidth === observedWidth && nextHeight === observedHeight) return
          observedWidth = nextWidth
          observedHeight = nextHeight
          if (resizeFrame) cancelAnimationFrame(resizeFrame)
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0
            if (!graph) return
            const previousViewport = appliedViewport
            // graph.resize() updates Cytoscape's cached bounds and emits "resize",
            // which re-runs fitGraph(fittingScope) when fittingScope is active.
            graph.resize()
            const nextViewport = currentGraphViewport()
            if (!nextViewport) return
            if (fittingScope) {
              appliedViewport = nextViewport
              return
            }
            if (pendingCustomRestore) {
              const saved = pendingCustomRestore
              pendingCustomRestore = undefined
              restoreCustomViewport(saved, nextViewport)
              return
            }
            if (
              previousViewport &&
              (previousViewport.width !== nextViewport.width || previousViewport.height !== nextViewport.height)
            ) {
              graph.viewport(
                projectNetworkViewport({
                  pan: graph.pan(),
                  zoom: graph.zoom(),
                  from: previousViewport,
                  to: nextViewport,
                  minZoom: NETWORK_MIN_ZOOM,
                  maxZoom: NETWORK_MAX_ZOOM,
                }),
              )
            }
            appliedViewport = nextViewport
          })
        })
        resizeObserver.observe(host)
      }
      stopThemeObserver = observeAppliedTheme(applyTheme)

      let restoring = !!position
      createEffect(() => {
        const currentQuery = query()
        matchingIDs()
        if (!graph) return
        graph.stop()
        graph.elements().removeClass("dimmed")
        if (currentQuery) {
          graph.elements().addClass("dimmed")
          searchContext()?.removeClass("dimmed")
        }
        if (restoring) {
          restoring = false
          return
        }
        fitGraph(currentQuery ? "search" : "all", !!currentQuery)
      })
    }),
  )

  onCleanup(() => {
    try {
      if (resizeFrame) cancelAnimationFrame(resizeFrame)
      resizeObserver?.disconnect()
      resizeObserver = undefined
      stopWheelGuard?.()
      stopWheelGuard = undefined
      stopThemeObserver?.()
      if (graph && initialized) {
        graph.stop()
        const viewport = currentGraphViewport()
        setArtifactNetworkPosition(
          stateKey,
          {
            positions: Object.fromEntries(graph.nodes().map((node) => [node.id(), { ...node.position() }])),
            selected: graph.elements(":selected").map((element) => element.id()),
            pan: { ...graph.pan() },
            zoom: graph.zoom(),
            fittingScope,
            ...(viewport ? { viewport } : {}),
          },
          authority,
        )
      }
    } finally {
      graph?.destroy()
      graph = undefined
    }
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Network">
      <RendererFailure state={renderer.state()} title={t("artifact.network.load_failed")} />
      <div class="msg-artifact-network__toolbar">
        <SearchField
          clearable
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          value={filter()}
          placeholder={t("artifact.network.search")}
          size="sm"
          ariaKeyShortcuts="Enter Shift+Enter"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            navigateNode(event.shiftKey ? -1 : 1)
          }}
          onValueChange={setFilter}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!matchingIDs().size}
          aria-label={`${t("artifact.network.previous_node")} (Shift+Enter)`}
          onClick={() => navigateNode(-1)}
        >
          {t("artifact.network.previous_node")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!matchingIDs().size}
          aria-label={`${t("artifact.network.next_node")} (Enter)`}
          onClick={() => navigateNode(1)}
        >
          {t("artifact.network.next_node")}
        </Button>
        <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => fitGraph("all")}>
          {t("artifact.network.fit")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          disabled={!hasSelection()}
          onClick={() => {
            if (!graph) return
            const selected = graph.elements(":selected")
            if (!selected.length) return
            graph.stop()
            fittingScope = undefined
            graph.center(selected)
          }}
        >
          {t("artifact.network.center_selection")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          aria-disabled={!hasSelection()}
          onClick={() => {
            if (hasSelection()) graph?.elements(":selected").unselect()
          }}
        >
          {t("artifact.network.clear_selection")}
        </Button>
        <span role="status">
          {matchingIDs().size
            ? t("artifact.network.matches", {
                count: new Intl.NumberFormat(localeTag()).format(matchingIDs().size),
                total: new Intl.NumberFormat(localeTag()).format(props.payload.nodes.length),
              })
            : t("artifact.network.no_match", {
                total: new Intl.NumberFormat(localeTag()).format(props.payload.nodes.length),
              })}
        </span>
      </div>
      <div
        class="msg-artifact-network"
        role="application"
        aria-label={props.payload.title}
        ref={(element) => {
          host = element
        }}
      />
      <Show when={hasSelection()}>
        <section class="msg-artifact-network__details" aria-label={selectionLabel()} tabIndex={0}>
          <div role="status">{selectionLabel()}</div>
          <For each={selectedNodes()}>
            {(node) => {
              const entries = Object.entries(node.metadata ?? {})
              return (
                <article>
                  <h4>{node.label}</h4>
                  <dl>
                    <div>
                      <dt>{t("artifact.network.node_id")}</dt>
                      <dd>{node.id}</dd>
                    </div>
                    <Show when={node.group}>
                      <div>
                        <dt>{t("artifact.network.group")}</dt>
                        <dd>{node.group}</dd>
                      </div>
                    </Show>
                  </dl>
                  <h5>{t("artifact.network.properties")}</h5>
                  <Show when={entries.length} fallback={<p>{t("artifact.network.no_properties")}</p>}>
                    <dl>
                      <For each={entries}>
                        {([name, value]) => (
                          <div>
                            <dt>{name}</dt>
                            <dd>{displayProperty(value, localeTag())}</dd>
                          </div>
                        )}
                      </For>
                    </dl>
                  </Show>
                </article>
              )
            }}
          </For>
          <For each={selectedEdges()}>
            {(edge) => (
              <article>
                <h4>{edge.label ?? t("artifact.network.edge")}</h4>
                <dl>
                  <div>
                    <dt>{t("artifact.network.edge_id")}</dt>
                    <dd>{edge.id}</dd>
                  </div>
                  <div>
                    <dt>{t("artifact.network.edge_source")}</dt>
                    <dd>{edge.source}</dd>
                  </div>
                  <div>
                    <dt>{t("artifact.network.edge_target")}</dt>
                    <dd>{edge.target}</dd>
                  </div>
                  <div>
                    <dt>{t("artifact.network.direction")}</dt>
                    <dd>{t(edge.directed ? "artifact.network.directed" : "artifact.network.undirected")}</dd>
                  </div>
                  <div>
                    <dt>{t("artifact.network.weight")}</dt>
                    <dd>
                      {edge.weight === undefined
                        ? t("artifact.network.not_declared")
                        : new Intl.NumberFormat(localeTag(), { maximumSignificantDigits: 21 }).format(edge.weight)}
                    </dd>
                  </div>
                </dl>
              </article>
            )}
          </For>
        </section>
      </Show>
    </ArtifactFrame>
  )
}
