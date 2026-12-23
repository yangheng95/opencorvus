import { expect, test } from "bun:test"
import { artifactMapBounds, artifactMapPoints, artifactMapVectorTheme } from "../src/services/artifact-map"

type MapFeature = Parameters<typeof artifactMapBounds>[0][number]
const feature = (geometry: MapFeature["geometry"]): MapFeature => ({ type: "Feature", geometry, properties: {} })

test("map bounds cover ordinary point and multi-point locations and all latitudes", () => {
  expect(artifactMapBounds([
    feature({ type: "Point", coordinates: [121.46, 31.23, 8] }),
    feature({ type: "MultiPoint", coordinates: [[121.48, 31.25], [121.50, 31.23, 10, 20]] }),
  ])).toStrictEqual([[121.46, 31.23], [121.5, 31.25]])
  expect(artifactMapBounds([feature({ type: "MultiPoint", coordinates: [[-75, 40], [-73, 42]] })])).toStrictEqual([[-75, 40], [-73, 42]])
})

test("map bounds put nearby stations on both sides of the antimeridian in one view", () => {
  const features = [[178.5, 10], [179.2, 11], [-179.7, 10.5], [-178.9, 9.8], [179.8, 10.2]]
    .map((coordinates) => feature({ type: "Point", coordinates }))
  expect(artifactMapBounds(features)).toStrictEqual([[178.5, 9.8], [181.1, 11]])
  expect(artifactMapBounds([feature({ type: "MultiPoint", coordinates: [[177, -20], [-178, -16]] })])).toStrictEqual([[177, -20], [182, -16]])
})

test("map bounds retain the full longitude coverage of connected lines and polygons", () => {
  expect(artifactMapBounds([feature({ type: "LineString", coordinates: [[-170, 10], [170, 20]] })])).toStrictEqual([[-170, 10], [170, 20]])
  expect(artifactMapBounds([feature({ type: "Polygon", coordinates: [[[-170, 10], [170, 10], [170, 20], [-170, 10]]] })])).toStrictEqual([[-170, 10], [170, 20]])
  expect(artifactMapBounds([
    feature({ type: "LineString", coordinates: [[-170, 10], [170, 20]] }),
    feature({ type: "Point", coordinates: [175, 30] }),
  ])).toStrictEqual([[-170, 10], [175, 30]])
})

test("map bounds fit cut multi-lines and multi-polygons across the antimeridian", () => {
  expect(artifactMapBounds([feature({ type: "MultiLineString", coordinates: [[[170, 45], [180, 45]], [[-180, 45], [-170, 45]]] })])).toStrictEqual([[170, 45], [190, 45]])
  expect(artifactMapBounds([feature({ type: "MultiPolygon", coordinates: [
    [[[180, 40], [180, 50], [170, 50], [170, 40], [180, 40]]],
    [[[-170, 40], [-170, 50], [-180, 50], [-180, 40], [-170, 40]]],
  ] })])).toStrictEqual([[170, 40], [190, 50]])
})

test("map bounds represent single positions, tied arcs, whole-world coverage and equivalent worlds", () => {
  expect(artifactMapBounds([feature({ type: "Point", coordinates: [12, 34] })])).toStrictEqual([[12, 34], [12, 34]])
  expect(artifactMapBounds([feature({ type: "MultiPoint", coordinates: [[-90, 0], [90, 0]] })])).toStrictEqual([[-90, 0], [90, 0]])
  expect(artifactMapBounds([feature({ type: "LineString", coordinates: [[-180, -10], [180, 10]] })])).toStrictEqual([[-180, -10], [180, 10]])
  expect(artifactMapBounds([feature({ type: "LineString", coordinates: [[540, -10], [550, 10]] })])).toStrictEqual([[-180, -10], [-170, 10]])
})

test("map point projection retains single and multi-point coordinates with their source features", () => {
  const point = { type: "Feature" as const, geometry: { type: "Point" as const, coordinates: [121.46, 31.23, 8] }, properties: { name: "Single" } }
  const multi = { type: "Feature" as const, geometry: { type: "MultiPoint" as const, coordinates: [[121.48, 31.25], [121.50, 31.23, 10, 20]] }, properties: { name: "Multiple" } }
  const line = { type: "Feature" as const, geometry: { type: "LineString" as const, coordinates: [[121.46, 31.23], [121.48, 31.25]] }, properties: { name: "Connection" } }
  const points = artifactMapPoints([point, multi, line])
  expect(points).toStrictEqual([
    { feature: point, coordinates: [121.46, 31.23] },
    { feature: multi, coordinates: [121.48, 31.25] },
    { feature: multi, coordinates: [121.50, 31.23] },
  ])
  expect(points.map((entry) => entry.feature === multi ? "multiple" : "single")).toEqual(["single", "multiple", "multiple"])
})

test("map vector theme keeps high-contrast dark markers and light casings over the daytime basemap in both themes", () => {
  const light = artifactMapVectorTheme(
    { accent: "#111111", textOnAccent: "#ffffff", surface: "#ffffff", good: "#16a34a", warning: "#d97706", danger: "#dc2626", muted: "#6b7280" },
    "light",
  )
  expect(light).toEqual({
    marker: "#111111",
    casing: "#ffffff",
    palette: ["#111111", "#16a34a", "#d97706", "#dc2626", "#6b7280"],
  })
  const dark = artifactMapVectorTheme(
    { accent: "#ffffff", textOnAccent: "#111111", surface: "#171717", good: "#4ade80", warning: "#fbbf24", danger: "#f87171", muted: "#9ca3af" },
    "dark",
  )
  expect(dark).toEqual({
    marker: "#111111",
    casing: "#ffffff",
    palette: ["#111111", "#4ade80", "#fbbf24", "#f87171", "#9ca3af"],
  })
})
