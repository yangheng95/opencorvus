import { expect, test } from "bun:test"
import { compile, normalize, type TopLevelSpec } from "vega-lite"
import { vega } from "vega-embed"
import { resolveBottomAxisLayout } from "../src/services/artifact-vega-layout"

// Declarative compiler/parser data contracts; no View, DOM or browser is created.
const spec = (select: { type: "point"; fields: string[]; on?: "click"; clear: "dblclick" | { type: "keydown"; filter: string[] } }): TopLevelSpec => ({
  data: { values: [{ site: "冷库B,南门", time: "2026-12-01T00:00:00Z", temperature: -20.25 }] },
  params: [{ name: "station", select, bind: "legend" }],
  mark: { type: "line", point: true },
  encoding: {
    x: { field: "time", type: "temporal" },
    y: { field: "temperature", type: "quantitative" },
    color: { field: "site", type: "nominal" },
    opacity: { condition: { param: "station", value: 1 }, value: 0.15 },
  },
})

test.each([
  ["dblclick", [{ source: "view", type: "dblclick" }]],
  [{ type: "keydown", filter: ["event.key === 'Escape'"] }, { type: "keydown", filter: ["event.key === 'Escape'"] }],
] as const)("legend selection compiles its explicit %j clear into the native legend signal", (clear, events) => {
  const compiled = compile(spec({ type: "point", fields: ["site"], clear: typeof clear === "string" ? clear : { ...clear, filter: [...clear.filter] } })).spec
  const legend = compiled.signals?.find((signal) => signal.name === "station_site_legend")
  expect(legend?.on?.at(-1)).toEqual({ events: "type" in events ? { ...events, filter: [...events.filter] } : [...events], update: "null" })
  const runtime = vega.parse(compiled, undefined, { ast: true })
  expect(runtime.streams.some((stream) => "type" in stream && stream.type === (typeof clear === "string" ? clear : clear.type))).toBe(true)
})

test("legend selection retains explicit direct selection and clear event streams", () => {
  const compiled = compile(spec({ type: "point", fields: ["site"], on: "click", clear: "dblclick" })).spec
  const tuple = compiled.signals?.find((signal) => signal.name === "station_tuple")
  expect(tuple?.on?.at(-1)).toEqual({ events: [{ source: "view", type: "dblclick" }], update: "null" })
  const runtime = vega.parse(compiled, undefined, { ast: true })
  expect(runtime.streams.some((stream) => "type" in stream && stream.type === "click")).toBe(true)
})

const site = { field: "site", type: "nominal" } as const
const selection = {
  name: "pick",
  select: { type: "point" as const, fields: ["site"], clear: "dblclick" as const },
  bind: "legend" as const,
}
const signed = {
  data: { values: [{ site: "柳岸", count: 0 }, { site: "松桥", count: -6 }] },
  params: [selection],
  encoding: {
    color: site,
    y: { field: "count", type: "quantitative" as const },
    opacity: { condition: { param: "pick", value: 1 }, value: 0.2 },
  },
  layer: [
    { mark: "bar" as const },
    { transform: [{ filter: "datum.count === 0" }], mark: "tick" as const },
  ],
}

test("an explicit bar and zero tick share one legend tuple, store and clear stream", () => {
  const plot = compile(signed).spec
  const runtime = vega.parse(plot, undefined, { ast: true })
  expect(plot.signals?.filter((s) => s.name === "pick_tuple")).toHaveLength(1)
  expect(plot.data?.filter((d) => d.name === "pick_store")).toHaveLength(1)
  expect(runtime.streams.some((s) => "type" in s && s.type === "dblclick")).toBe(true)
})

test("a nested layer can own the legend after a constant reference line", () => {
  const plot = compile({
    data: signed.data, params: [selection],
    layer: [
      { mark: "rule", encoding: { y: { datum: 0 } } },
      { layer: [{ mark: "bar", encoding: { color: site } }, { mark: "tick", encoding: { y: signed.encoding.y } }] },
    ],
  }).spec
  vega.parse(plot, undefined, { ast: true })
  const tuple = plot.signals?.find((s) => s.name === "pick_tuple")
  expect(tuple && "update" in tuple && tuple.update).toContain("pick_site_legend")
})

test("named layers in concatenated views each own their local selection streams", () => {
  const panel = (name: string) => ({ name, encoding: signed.encoding, layer: signed.layer })
  const plot = compile({
    data: signed.data, params: [{ ...selection, views: ["left", "right"] }],
    hconcat: [panel("left"), panel("right")],
  }).spec
  vega.parse(plot, undefined, { ast: true })
  expect(plot.marks?.map((mark) => mark.type === "group"
    ? mark.signals?.filter((s) => s.name === "pick_tuple").length
    : 0)).toEqual([1, 1])
})

test("a layered interval emits one brush and keeps both marks interactive", () => {
  const plot = compile({
    data: signed.data,
    params: [{ name: "range", select: { type: "interval", encodings: ["y"] } }],
    encoding: { x: site, y: signed.encoding.y },
    layer: [{ mark: "line" }, { mark: "point" }],
  }).spec
  vega.parse(plot, undefined, { ast: true })
  expect(plot.signals?.filter((s) => s.name === "range_tuple")).toHaveLength(1)
  expect(plot.marks?.filter((mark) => mark.name === "range_brush")).toHaveLength(1)
  expect(plot.marks?.filter((mark) => mark.interactive === true)).toHaveLength(2)
})

test("signed label geometry reserves bottom padding even for one category and respects authored spacing", () => {
  const one = {
    data: { values: [{ site: "柳岸", count: -4 }] },
    encoding: { x: site, y: signed.encoding.y },
    layer: [
      { mark: "bar" as const },
      { mark: { type: "text" as const, dy: 12, fontSize: 12 }, encoding: { text: signed.encoding.y } },
    ],
  }
  const layout = resolveBottomAxisLayout(normalize(one), 11)
  const compiled = compile({ ...one, config: layout }).spec
  vega.parse(compiled, undefined, { ast: true })
  expect(compiled.config?.axisBottom?.labelPadding).toBe(26)
  const config = { axis: { labelPadding: 18 } }
  const authored = normalize({ ...one, config })
  const merged = vega.mergeConfig<Record<string, unknown>>(resolveBottomAxisLayout(authored, 11), config)
  expect(merged).toEqual(config)
})
