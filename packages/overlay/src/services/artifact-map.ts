import type { InteractiveArtifactPayload } from "./interactive-artifact"

type MapFeatures = Extract<InteractiveArtifactPayload, { renderer: "map@1" }>["geojson"]["features"]

type MapBounds = [[number, number], [number, number]]

/** Fit the occupied longitude arcs, including the full extent of connected geometries. */
export function artifactMapBounds(features: MapFeatures): MapBounds | undefined {
  const intervals: Array<[number, number]> = []
  let south = Infinity
  let north = -Infinity
  const addComponent = (positions: number[][]) => {
    if (!positions.length) return
    let west = Infinity
    let east = -Infinity
    for (const position of positions) {
      west = Math.min(west, position[0]!)
      east = Math.max(east, position[0]!)
      south = Math.min(south, position[1]!)
      north = Math.max(north, position[1]!)
    }
    const width = east - west
    if (width >= 360) {
      intervals.push([-180, 180])
      return
    }
    const start = west >= -180 && west < 180 ? west : ((west + 180) % 360 + 360) % 360 - 180
    const end = start + width
    if (end <= 180) intervals.push([start, end])
    else intervals.push([start, 180], [-180, end - 360])
  }
  for (const { geometry } of features) {
    switch (geometry.type) {
      case "Point": addComponent([geometry.coordinates]); break
      case "MultiPoint": geometry.coordinates.forEach((point) => addComponent([point])); break
      case "LineString": addComponent(geometry.coordinates); break
      case "MultiLineString": geometry.coordinates.forEach(addComponent); break
      case "Polygon": addComponent(geometry.coordinates.flat()); break
      case "MultiPolygon": geometry.coordinates.forEach((polygon) => addComponent(polygon.flat())); break
    }
  }
  if (!intervals.length) return undefined
  intervals.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const interval of intervals) {
    const last = merged.at(-1)
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1])
    else merged.push([...interval])
  }
  // Start with the ordinary west/east extent so equal gaps have a stable choice.
  let west = merged[0]![0]
  let east = merged.at(-1)![1]
  let largestGap = west + 360 - east
  for (let index = 1; index < merged.length; index++) {
    const previous = merged[index - 1]!
    const current = merged[index]!
    const gap = current[0] - previous[1]
    if (gap > largestGap) {
      largestGap = gap
      west = current[0]
      east = previous[1] + 360
    }
  }
  return [[west, south], [east, north]]
}

export function artifactMapPoints(features: MapFeatures): Array<{ feature: MapFeatures[number]; coordinates: [number, number] }> {
  return features.flatMap((feature) => {
    const { geometry } = feature
    const positions = geometry.type === "Point"
      ? [geometry.coordinates]
      : geometry.type === "MultiPoint" ? geometry.coordinates : []
    return positions.map((position) => ({ feature, coordinates: [position[0]!, position[1]!] }))
  })
}

export type LocalMapStyle = {
  version: 8
  sources: Record<string, never>
  layers: Array<{
    id: "opencorvus-local-background"
    type: "background"
    paint: { "background-color": string }
  }>
}

/** Local vector canvas style used when the external geographic basemap is unreachable,
 *  so locally supplied GeoJSON points, polylines, polygons, popups and Fit remain usable. */
export function createLocalMapStyle(backgroundColor: string): LocalMapStyle {
  return {
    version: 8,
    sources: {},
    layers: [
      {
        id: "opencorvus-local-background",
        type: "background",
        paint: { "background-color": backgroundColor },
      },
    ],
  }
}

export type ArtifactMapVectorTheme = {
  marker: string
  casing: string
  palette: string[]
}

/** Keep on-map markers, vector lines, and casings high-contrast across both the light
 *  daytime OpenFreeMap basemap and the theme-surface local fallback canvas. */
export function artifactMapVectorTheme(
  theme: {
    accent: string
    textOnAccent: string
    surface: string
    good: string
    warning: string
    danger: string
    muted: string
  },
  colorScheme: "light" | "dark",
  localBasemap = false,
): ArtifactMapVectorTheme {
  const primary = colorScheme === "dark" ? (localBasemap ? theme.accent : theme.textOnAccent) : theme.accent
  const casing = colorScheme === "dark" ? (localBasemap ? theme.surface : theme.accent) : theme.surface
  return {
    marker: primary,
    casing,
    palette: [primary, theme.good, theme.warning, theme.danger, theme.muted],
  }
}
