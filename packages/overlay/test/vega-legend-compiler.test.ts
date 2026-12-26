import { expect, test } from "bun:test"
import { compile, type TopLevelSpec } from "vega-lite"
import { vega } from "vega-embed"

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
