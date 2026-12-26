import { createRequire } from "node:module"
import { expect, test } from "bun:test"
import { compile, type TopLevelSpec } from "vega-lite"
import { vega } from "vega-embed"
import {
  artifactVegaResponsiveConfig,
  isCompactVegaLayout,
  VEGA_COMPACT_LAYOUT_WIDTH,
  VEGA_TITLE_LIMIT_EXPRESSION,
} from "../src/services/artifact-vega-layout"

test("isCompactVegaLayout classifies narrow container-sized charts separately from wide or composed charts", () => {
  expect(isCompactVegaLayout(308, true)).toBe(true)
  expect(isCompactVegaLayout(VEGA_COMPACT_LAYOUT_WIDTH - 1, true)).toBe(true)
  expect(isCompactVegaLayout(VEGA_COMPACT_LAYOUT_WIDTH, true)).toBe(false)
  expect(isCompactVegaLayout(720, true)).toBe(false)
  expect(isCompactVegaLayout(0, true)).toBe(false)
  expect(isCompactVegaLayout(308, false)).toBe(false)
})

test("artifactVegaResponsiveConfig prevents narrow Vega-Lite charts with long subtitles from collapsing plot width under AST mode", async () => {
  const responsive = artifactVegaResponsiveConfig(true, true)
  expect(responsive).toEqual({
    title: { frame: "bounds", limit: { signal: VEGA_TITLE_LIMIT_EXPRESSION } },
    legend: { orient: "bottom", direction: "horizontal" },
  })

  const spec: TopLevelSpec = {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    title: {
      text: "R58 Latency Trend — Synthetic",
      subtitle: "Illustrative synthetic percentile measurements across multiple deployment regions for UI layout verification",
    },
    width: 308,
    height: 300,
    data: {
      values: [
        { t: "2026-12-23T08:00:00Z", r: "us-east", v: 42 },
        { t: "2026-12-23T08:20:00Z", r: "us-east", v: 47 },
        { t: "2026-12-23T08:00:00Z", r: "eu-west", v: 58 },
        { t: "2026-12-23T08:20:00Z", r: "eu-west", v: 60 },
      ],
    },
    mark: { type: "line", point: true },
    encoding: {
      x: { field: "t", type: "temporal", title: "Synthetic observation time (UTC)" },
      y: { field: "v", type: "quantitative", title: "Synthetic p95 latency (ms)" },
      color: { field: "r", type: "nominal", title: "Synthetic region" },
    },
    config: vega.mergeConfig(
      {
        autosize: { type: "fit", contains: "padding" },
        title: { anchor: "start", ...responsive.title },
        legend: { ...responsive.legend },
      },
      {},
    ),
  }

  const compiled = compile(spec).spec
  const runtime = vega.parse(compiled, undefined, { ast: true })
  // Resolve the same interpreter that vega-embed loads for AST execution.
  const interpreter: unknown = createRequire(import.meta.resolve("vega-embed"))("vega-interpreter")
  if (!interpreter || typeof interpreter !== "object" || !("expressionInterpreter" in interpreter) ||
    !interpreter.expressionInterpreter || typeof interpreter.expressionInterpreter !== "object")
    throw new Error("Vega expression interpreter unavailable")
  const view = new vega.View(runtime, { renderer: "none", expr: interpreter.expressionInterpreter })
  try {
    await view.runAsync()
    expect(view.width()).toBeGreaterThanOrEqual(200)
    expect(view.height()).toBeGreaterThanOrEqual(120)
  } finally {
    view.finalize()
  }
})

test("wide and author-configured Vega specs preserve bounds framing while allowing explicit author overrides", () => {
  expect(artifactVegaResponsiveConfig(false, true)).toEqual({
    title: { frame: "bounds", limit: { signal: VEGA_TITLE_LIMIT_EXPRESSION } },
  })
  expect(artifactVegaResponsiveConfig(false, false)).toEqual({
    title: { frame: "bounds" },
  })

  const merged = vega.mergeConfig<Record<string, unknown>>(
    artifactVegaResponsiveConfig(true, true),
    { legend: { orient: "right" } },
  )
  expect((merged.legend as Record<string, unknown>).orient).toBe("right")
})
