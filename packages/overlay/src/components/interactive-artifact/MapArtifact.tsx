import { displayProperty } from "./preview-lifetime"
import { createRenderer, RendererFailure } from "./RendererFailure"
import * as maplibregl from "maplibre-gl"
import type { GeoJSONSource, LngLatLike } from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import maplibreWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import mapBasemap from "../../config/map-basemap.json"
import { captureApiAuthority } from "../../services/api"
import { artifactMapBounds, artifactMapPoints, artifactMapVectorTheme, createLocalMapStyle } from "../../services/artifact-map"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { appliedColorScheme, observeAppliedTheme, themeColor } from "../../services/theme"
import { artifactMapPosition, setArtifactMapPosition } from "../../store/conversation-ui"
import { formatErrorDetails } from "../../utils/error-details"
import { localeTag, t } from "../../utils/i18n"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { ArtifactFrame } from "./ArtifactFrame"
import { artifactVisualTheme, requiredThemeColor } from "./theme-color"
import { attachArtifactWheelZoomGuard } from "./wheel-zoom-guard"

type MapPayload = Extract<InteractiveArtifactPayload, { renderer: "map@1" }>
type MapFeature = MapPayload["geojson"]["features"][number]

maplibregl.setWorkerUrl(maplibreWorker)

const LINE_GEOMETRIES = new Set(["LineString", "MultiLineString", "Polygon", "MultiPolygon"])

function featureLabel(feature: MapFeature): string | undefined {
  return Object.values(feature.properties).find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  )
}

function featureDetails(feature: MapFeature, coordinates?: [number, number]): HTMLDListElement {
  const details = document.createElement("dl")
  details.className = "msg-artifact-map-properties"
  details.tabIndex = 0
  if (coordinates) {
    const coordinateLabel = document.createElement("dt")
    coordinateLabel.className = "msg-artifact-map-coordinates-label"
    coordinateLabel.textContent = t("artifact.map.coordinates")
    const coordinateValue = document.createElement("dd")
    coordinateValue.textContent = displayProperty(coordinates, localeTag())
    details.append(coordinateLabel, coordinateValue)
  }
  for (const [name, value] of Object.entries(feature.properties)) {
    const term = document.createElement("dt")
    term.textContent = name
    const definition = document.createElement("dd")
    definition.textContent = displayProperty(value, localeTag())
    details.append(term, definition)
  }
  return details
}

function syncPopupLocale(popup: maplibregl.Popup | undefined, label: string): void {
  if (!popup?.isOpen()) return
  const element = popup.getElement()
  element.setAttribute("aria-label", label)
  const coordinates = element.querySelector<HTMLElement>(".msg-artifact-map-coordinates-label")
  if (coordinates) coordinates.textContent = t("artifact.map.coordinates")
  const close = element.querySelector<HTMLButtonElement>(".maplibregl-popup-close-button")
  if (close) {
    close.removeAttribute("title")
    close.setAttribute("aria-label", t("artifact.map.close_details"))
  }
}

export function MapArtifact(props: { payload: MapPayload; stateKey: string }) {
  const renderer = createRenderer()
  const ready = () => renderer.state().status === "ready" && !!map
  const [basemapUnavailable, setBasemapUnavailable] = createSignal<unknown>(undefined)
  let host: HTMLDivElement | undefined
  let map: maplibregl.Map | undefined
  let stopThemeObserver: (() => void) | undefined
  let resizeObserver: ResizeObserver | undefined
  let activeDetail: { popup: maplibregl.Popup; label: () => string } | undefined
  let fitted = true
  let fitting = false
  let resizing = false
  let usingLocalBasemap = false
  const markers: maplibregl.Marker[] = []
  const bounds = artifactMapBounds(props.payload.geojson.features)
  const points = artifactMapPoints(props.payload.geojson.features)
  const lineFeatures = props.payload.geojson.features.filter((feature) => LINE_GEOMETRIES.has(feature.geometry.type))
  const lineLabel = (feature: MapFeature, index: number) =>
    featureLabel(feature) ||
    t("artifact.map.series", {
      index: new Intl.NumberFormat(localeTag()).format(index + 1),
    })
  const fitMap = () => {
    if (!map || !bounds || !host) return
    fitted = true
    const rect = host.getBoundingClientRect()
    const base =
      rect.width > 0 && rect.height > 0
        ? Math.min(36, Math.max(16, Math.floor(Math.min(rect.width, rect.height) * 0.1)))
        : 36
    const shell = host.closest<HTMLElement>(".msg-artifact-map-shell") ?? host.parentElement
    const topOverlays = [
      ...(shell ? Array.from(shell.querySelectorAll<HTMLElement>(".msg-artifact-map-fit")) : []),
      ...Array.from(host.querySelectorAll<HTMLElement>(".maplibregl-ctrl-top-left, .maplibregl-ctrl-top-right")),
    ]
    const bottomOverlays = [
      ...(shell ? Array.from(shell.querySelectorAll<HTMLElement>(".msg-artifact-map-legend")) : []),
      ...Array.from(host.querySelectorAll<HTMLElement>(".maplibregl-ctrl-bottom-left, .maplibregl-ctrl-bottom-right")),
    ]
    let topOverlayClearance = 0
    for (const el of topOverlays) {
      const er = el.getBoundingClientRect()
      if (er.width > 0 && er.height > 0 && er.bottom > rect.top) {
        topOverlayClearance = Math.max(topOverlayClearance, Math.ceil(er.bottom - rect.top))
      }
    }
    let bottomOverlayClearance = 0
    for (const el of bottomOverlays) {
      const er = el.getBoundingClientRect()
      if (er.width > 0 && er.height > 0 && er.top < rect.bottom) {
        bottomOverlayClearance = Math.max(bottomOverlayClearance, Math.ceil(rect.bottom - er.top))
      }
    }
    const maxTop = rect.height > 0 ? Math.floor(rect.height * 0.44) : 112
    const maxBottom = rect.height > 0 ? Math.floor(rect.height * 0.36) : 88
    const maxHorizontal = rect.width > 0 ? Math.floor(rect.width * 0.32) : 48
    // Default MapLibre teardrop pins extend ~41px upward from their anchor coordinate;
    // measure real floating controls (Fit button, zoom controls, legend, wrapped attribution)
    // so diagonal end pins never sit underneath overlays at narrow dock widths.
    const padding = {
      top: Math.min(maxTop, Math.max(52, base + 24, topOverlayClearance + 46)),
      bottom: Math.min(maxBottom, Math.max(usingLocalBasemap ? 38 : 44, base + 14, bottomOverlayClearance + 14)),
      left: Math.min(maxHorizontal, Math.max(24, base)),
      right: Math.min(maxHorizontal, Math.max(24, base)),
    }
    map.stop()
    fitting = true
    try {
      map.fitBounds(bounds, { padding, maxZoom: 12, duration: 0 })
    } finally {
      fitting = false
    }
  }
  const mapLocale = () => ({
    "Map.Title": t("artifact.map.canvas", { title: props.payload.title }),
    "Marker.Title": t("artifact.map.point"),
    "NavigationControl.ZoomIn": t("artifact.map.zoom_in"),
    "NavigationControl.ZoomOut": t("artifact.map.zoom_out"),
    "AttributionControl.ToggleAttribution": t("artifact.map.toggle_attribution"),
    "Popup.Close": t("artifact.map.close_details"),
  })
  createEffect(() => {
    const labels = mapLocale()
    if (!map) return
    map.getCanvas().setAttribute("aria-label", labels["Map.Title"])
    for (const [selector, label] of [
      [".maplibregl-ctrl-zoom-in", labels["NavigationControl.ZoomIn"]],
      [".maplibregl-ctrl-zoom-out", labels["NavigationControl.ZoomOut"]],
      [".maplibregl-ctrl-attrib-button", labels["AttributionControl.ToggleAttribution"]],
    ] as const) {
      const element = map.getContainer().querySelector<HTMLElement>(selector)
      if (!element) continue
      element.removeAttribute("title")
      element.setAttribute("aria-label", label)
    }
    markers.forEach((marker, index) => {
      const label = featureLabel(points[index]!.feature) ?? labels["Marker.Title"]
      marker.getElement().setAttribute("aria-label", label)
    })
    if (activeDetail) syncPopupLocale(activeDetail.popup, activeDetail.label())
  })

  const detailPopup = (
    feature: MapFeature,
    target: HTMLElement,
    label: () => string,
    coordinates?: [number, number],
  ) => {
    const popup = new maplibregl.Popup({
      className: "msg-artifact-map-popup",
      maxWidth: "min(calc(420px * var(--ui-scale)), calc(100cqw - 2 * var(--ui-gap-lg)))",
    })
    popup.on("open", () => {
      if (activeDetail?.popup !== popup) activeDetail?.popup.remove()
      activeDetail = { popup, label }
      popup.setDOMContent(featureDetails(feature, coordinates))
      syncPopupLocale(popup, label())
      const element = popup.getElement()
      element.setAttribute("role", "dialog")
      element.onkeydown = (event) => {
        if (event.defaultPrevented || !isPlainEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        popup.remove()
        target.focus()
      }
      const close = element.querySelector<HTMLButtonElement>(".maplibregl-popup-close-button")
      if (close) close.onclick = () => target.focus()
    })
    popup.on("close", () => {
      if (activeDetail?.popup === popup) activeDetail = undefined
    })
    return popup
  }

  const openLineDetails = (feature: MapFeature, target: HTMLElement) => {
    const bounds = artifactMapBounds([feature])
    if (!map || !bounds) return
    const center = new maplibregl.LngLatBounds(bounds).getCenter()
    map.easeTo({ center, duration: 0 })
    detailPopup(feature, target, () => lineLabel(feature, lineFeatures.indexOf(feature)))
      .setLngLat(center)
      .addTo(map)
  }

  const themedGeoJson = (palette: string[]): GeoJSON.FeatureCollection => {
    let lineIndex = 0
    return {
      type: "FeatureCollection",
      features: props.payload.geojson.features.map((feature) => {
        if (!LINE_GEOMETRIES.has(feature.geometry.type)) return feature as GeoJSON.Feature
        const color = palette[lineIndex % palette.length]
        lineIndex += 1
        return {
          ...feature,
          properties: { ...feature.properties, __opencorvusMapColor: color },
        } as GeoJSON.Feature
      }),
    }
  }

  const renderMarkers = (color: string) => {
    const openIndex = markers.findIndex((marker) => marker.getPopup()?.isOpen())
    markers.splice(0).forEach((marker) => marker.remove())
    if (!map) return
    points.forEach(({ feature, coordinates }) => {
      const label = () => featureLabel(feature) ?? t("artifact.map.point")
      const marker = new maplibregl.Marker({ color }).setLngLat(coordinates).addTo(map!)
      marker.setPopup(detailPopup(feature, marker.getElement(), label, coordinates))
      marker.getElement().setAttribute("aria-label", label())
      markers.push(marker)
    })
    if (openIndex >= 0) markers[openIndex]?.togglePopup()
  }

  onMount(() => {
    if (!host) return
    const owner = { id: props.stateKey, authority: captureApiAuthority() }
    const position = artifactMapPosition(owner.id, owner.authority)
    const stopWheelGuard = attachArtifactWheelZoomGuard(host)
    const styleAbort = new AbortController()
    fitted = position ? Boolean(position.fitted) : true
    let initialized = false
    let disposed = false
    let lastWidth = Math.round(host.getBoundingClientRect().width)
    let lastHeight = Math.round(host.getBoundingClientRect().height)

    const teardownMapInstance = () => {
      stopThemeObserver?.()
      stopThemeObserver = undefined
      resizeObserver?.disconnect()
      resizeObserver = undefined
      activeDetail?.popup.remove()
      activeDetail = undefined
      markers.splice(0).forEach((marker) => marker.remove())
      map?.remove()
      map = undefined
    }

    onCleanup(() => {
      disposed = true
      styleAbort.abort()
      stopWheelGuard()
      try {
        if (map && initialized) {
          const center = map.getCenter()
          setArtifactMapPosition(
            owner.id,
            {
              center: [center.lng, center.lat],
              zoom: map.getZoom(),
              bearing: map.getBearing(),
              pitch: map.getPitch(),
              roll: map.getRoll(),
              padding: { ...map.getPadding() },
              fitted,
            },
            owner.authority,
          )
        }
      } finally {
        teardownMapInstance()
      }
    })

    const readVectorTheme = (element: Element) => {
      const visual = artifactVisualTheme(element)
      return artifactMapVectorTheme(
        { ...visual, textOnAccent: requiredThemeColor(element, "--text-on-accent") },
        appliedColorScheme(),
        usingLocalBasemap,
      )
    }

    const mountMap = (
      style: maplibregl.StyleSpecification,
      localFallback: boolean,
      fallbackCause?: unknown,
    ) => {
      renderer.capture(() => {
        if (disposed || !host) return
        teardownMapInstance()
        initialized = false
        usingLocalBasemap = localFallback
        setBasemapUnavailable(fallbackCause)
        const initialTheme = readVectorTheme(host)
        const currentMap = new maplibregl.Map({
          container: host,
          style,
          center: [0, 0] as LngLatLike,
          zoom: 0,
          trackResize: false,
          attributionControl: localFallback ? false : mapBasemap.attributionControl,
          locale: mapLocale(),
        })
        map = currentMap
        currentMap.on("error", (event) => {
          if (disposed || map !== currentMap) return
          if (!initialized && !localFallback && host) {
            mountMap(
              createLocalMapStyle(themeColor(host, "--surface-inset")),
              true,
              event.error ?? new Error("External geographic basemap failed to load."),
            )
            return
          }
          if (initialized) {
            setBasemapUnavailable((prev) => prev ?? (event.error ?? true))
            return
          }
          renderer.fail(event.error)
        })
        currentMap.on("webglcontextlost", (event) => {
          if (map === currentMap) renderer.fail(event.originalEvent)
        })
        currentMap.on("movestart", (event) => {
          if (initialized && !fitting && !resizing && event.originalEvent) fitted = false
        })
        currentMap.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right")
        resizeObserver = new ResizeObserver(() => {
          if (!map || map !== currentMap || !host) return
          resizing = true
          try {
            currentMap.resize()
          } finally {
            resizing = false
          }
          const rect = host.getBoundingClientRect()
          const width = Math.round(rect.width)
          const height = Math.round(rect.height)
          if (initialized && fitted && width > 0 && height > 0 && (width !== lastWidth || height !== lastHeight)) {
            lastWidth = width
            lastHeight = height
            fitMap()
          }
        })
        resizeObserver.observe(host)
        currentMap.on("load", () =>
          renderer.capture(() => {
            if (disposed || !map || map !== currentMap) return
            currentMap.addSource("artifact", {
              type: "geojson",
              data: themedGeoJson(initialTheme.palette),
              generateId: true,
            })
            currentMap.addLayer({
              id: "artifact-fill",
              type: "fill",
              source: "artifact",
              filter: ["==", ["geometry-type"], "Polygon"],
              paint: { "fill-color": ["get", "__opencorvusMapColor"], "fill-opacity": 0.24 },
            })
            currentMap.addLayer({
              id: "artifact-line-casing",
              type: "line",
              source: "artifact",
              filter: [
                "in",
                ["geometry-type"],
                ["literal", ["LineString", "MultiLineString", "Polygon", "MultiPolygon"]],
              ],
              paint: { "line-color": initialTheme.casing, "line-opacity": 0.9, "line-width": 7 },
            })
            currentMap.addLayer({
              id: "artifact-line",
              type: "line",
              source: "artifact",
              filter: [
                "in",
                ["geometry-type"],
                ["literal", ["LineString", "MultiLineString", "Polygon", "MultiPolygon"]],
              ],
              paint: { "line-color": ["get", "__opencorvusMapColor"], "line-opacity": 0.94, "line-width": 4 },
            })
            const detailLayers = ["artifact-line", "artifact-line-casing", "artifact-fill"]
            currentMap.on("click", detailLayers, (event) => {
              const target = event.originalEvent.target
              if (target instanceof Element && target.closest(".maplibregl-marker, .maplibregl-popup")) return
              const index = event.features?.[0]?.id
              const feature = typeof index === "number" ? props.payload.geojson.features[index] : undefined
              if (!map || !feature) return
              detailPopup(feature, map.getCanvas(), () => lineLabel(feature, lineFeatures.indexOf(feature)))
                .setLngLat(event.lngLat)
                .addTo(map)
            })
            currentMap.on("mouseenter", detailLayers, () => {
              if (map) map.getCanvas().style.cursor = "pointer"
            })
            currentMap.on("mouseleave", detailLayers, () => {
              if (map) map.getCanvas().style.cursor = ""
            })
            renderMarkers(initialTheme.marker)
            stopThemeObserver = observeAppliedTheme(() => {
              if (!map || map !== currentMap || !host) return
              const theme = readVectorTheme(host)
              if (usingLocalBasemap && currentMap.getLayer("opencorvus-local-background")) {
                currentMap.setPaintProperty(
                  "opencorvus-local-background",
                  "background-color",
                  themeColor(host, "--surface-inset"),
                )
              }
              ;(currentMap.getSource("artifact") as GeoJSONSource | undefined)?.setData(themedGeoJson(theme.palette))
              currentMap.setPaintProperty("artifact-line-casing", "line-color", theme.casing)
              renderMarkers(theme.marker)
              if (initialized && fitted) fitMap()
            })
            if (position && !position.fitted) {
              fitted = false
              fitting = true
              try {
                currentMap.jumpTo(position)
              } finally {
                fitting = false
              }
            } else {
              fitMap()
            }
            if (host) {
              const rect = host.getBoundingClientRect()
              lastWidth = Math.round(rect.width)
              lastHeight = Math.round(rect.height)
            }
            initialized = true
            currentMap.once("idle", () => {
              if (disposed || map !== currentMap) return
              if (fitted) fitMap()
              renderer.ready()
              if (host && !renderer.failed()) host.dataset.ready = "true"
            })
          }),
        )
      })
    }

    void (async () => {
      try {
        const response = await fetch(mapBasemap.styleUrl, { signal: styleAbort.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status} loading ${mapBasemap.styleUrl}`)
        const style = (await response.json()) as maplibregl.StyleSpecification
        if (disposed || !host) return
        mountMap(style, false)
      } catch (error) {
        if (disposed || styleAbort.signal.aborted || !host) return
        mountMap(createLocalMapStyle(themeColor(host, "--surface-inset")), true, error)
      }
    })()
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Map">
      <RendererFailure state={renderer.state()} title={t("artifact.map.load_failed")} />
      <Show when={!renderer.failed() && basemapUnavailable()}>
        {(cause) => (
          <Feedback
            class="msg-artifact-render-error"
            tone="warning"
            details={formatErrorDetails(cause()) || undefined}
          >
            {t("artifact.map.basemap_unavailable")}
          </Feedback>
        )}
      </Show>
      <div class="msg-artifact-map-shell">
        <Button
          class="msg-artifact-map-fit"
          variant="outline"
          tone="neutral"
          size="sm"
          disabled={!bounds || !ready()}
          onClick={() => { if (ready()) fitMap() }}
        >
          {t(renderer.failed() ? "artifact.map.load_failed" : ready() ? "artifact.map.fit_data" : "common.loading")}
        </Button>
        <div
          class="msg-artifact-map"
          ref={(element) => {
            host = element
          }}
        />
        <div class="msg-artifact-map-legend">
          <For each={lineFeatures}>
            {(feature, index) => (
              <button
                type="button"
                class="msg-artifact-map-legend-item"
                aria-label={t("artifact.map.inspect_feature", { name: lineLabel(feature, index()) })}
                disabled={!ready()}
                onClick={(event) => { if (ready()) openLineDetails(feature, event.currentTarget) }}
              >
                <span class="msg-artifact-map-legend-swatch" aria-hidden="true" />
                <span>{lineLabel(feature, index())}</span>
              </button>
            )}
          </For>
        </div>
      </div>
    </ArtifactFrame>
  )
}
