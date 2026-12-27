import { beforeAll, describe, expect, test } from "bun:test"
import { computeCandlestickKeyboardRange } from "../src/services/artifact-candlestick"
import { createLocalMapStyle } from "../src/services/artifact-map"
import { renderMarkdown, lexMarkdown } from "../src/utils/markdown"
import { documentOutputTree } from "../src/utils/document-output-tree"
import { displayToolDetail } from "../src/utils/tool"
import { computeContextWindowMetrics } from "../src/utils/floating-status-telemetry"
import { targetUsageActivityBucketIndex } from "../src/utils/format-usage"
import { loadAllLocales } from "../src/utils/i18n"
import { installIconHtmlRenderer } from "../src/utils/icon-html"

beforeAll(async () => {
  await loadAllLocales()
  installIconHtmlRenderer(() => "<svg></svg>")
})

describe("Slices AW-AX overlay pure-logic coherence contracts", () => {
  test("AX-01: computeCandlestickKeyboardRange pans minimally to include off-screen target while preserving zoom span", () => {
    // Zoomed onto middle bars [10, 25] of a 46-bar series; End jumps to 45 keeping span=15 -> [30, 45].
    expect(computeCandlestickKeyboardRange({ from: 10, to: 25 }, 45, 46)).toEqual({ from: 30, to: 45 })
    // Stepping left from visible window [30, 45] to 29 shifts minimally to [29, 44].
    expect(computeCandlestickKeyboardRange({ from: 30, to: 45 }, 29, 46)).toEqual({ from: 29, to: 44 })
    // Jumping Home to 0 keeps span=15 -> [0, 15].
    expect(computeCandlestickKeyboardRange({ from: 30, to: 45 }, 0, 46)).toEqual({ from: 0, to: 15 })
    // Target already inside [10, 25] requires no viewport shift.
    expect(computeCandlestickKeyboardRange({ from: 10, to: 25 }, 18, 46)).toBeNull()
  })

  test("AX-02: createLocalMapStyle produces a valid MapLibre v8 local background style", () => {
    const style = createLocalMapStyle("#141518")
    expect(style).toEqual({
      version: 8,
      sources: {},
      layers: [
        {
          id: "opencorvus-local-background",
          type: "background",
          paint: { "background-color": "#141518" },
        },
      ],
    })
  })

  test("AX-05: shared Markdown renders inline and display KaTeX math while preserving currency, code blocks, and clean document export", () => {
    const sample = [
      "Inline $E=mc^2$ and currency $5 and $10 plus escaped \\$100.",
      "",
      "$$ \\int_0^1 x^2\\,dx = \\frac{1}{3} $$",
      "",
      "```ts",
      "const literal = '$E=mc^2$'",
      "```",
    ].join("\n")

    const html = renderMarkdown(sample)
    expect(html).toContain('class="md-math md-math--inline"')
    expect(html).toContain('data-math-source="E=mc^2"')
    expect(html).toContain('class="md-math md-math--block"')
    expect(html).toContain('class="katex-display"')
    expect(html).toContain("$5 and $10")
    expect(html).toContain("$100")
    expect(html).toContain("&#x27;$E=mc^2$&#x27;")

    // User input stays literal without parsing math expressions.
    const userTokens = lexMarkdown("Run $HOME and $E=mc^2$", true)
    expect(userTokens.every((token) => token.type !== "blockMath")).toBe(true)

    // Document output exports clean formula text rather than duplicated KaTeX MathML+HTML layers.
    const exported = documentOutputTree([{ html }]).output(new Map())
    expect(exported.html).toContain("<code>E=mc^2</code>")
    expect(exported.html).toContain("<code>\\int_0^1 x^2\\,dx = \\frac{1}{3}</code>")
    expect(exported.text).toContain("E=mc^2")
  })

  test("AX-06: displayToolDetail prefers completed title over lingering streaming state.raw JSON", () => {
    const rawPayload = JSON.stringify({
      artifact: {
        schemaVersion: "1",
        title: "Atlas • OHLCV",
        content: { renderer: "candlestick@1", series: Array.from({ length: 46 }, (_, i) => ({ time: 1700000000 + i })) },
      },
    })
    const completed = displayToolDetail(
      "publish_interactive_artifact",
      { artifact: { title: "Atlas • OHLCV" } },
      { status: "completed", title: "Atlas • OHLCV", raw: rawPayload },
    )
    expect(completed).toBe("Atlas • OHLCV")

    const running = displayToolDetail(
      "publish_interactive_artifact",
      { artifact: { title: "Atlas • OHLCV" } },
      { status: "running", raw: rawPayload },
    )
    expect(running).toBe("Atlas • OHLCV")
  })

  test("AX-07: computeContextWindowMetrics omits synthetic zero category rows when composition is unavailable", () => {
    const metrics = computeContextWindowMetrics({
      composition: null,
      prompt: {
        orderKey: "0001",
        model: "ax-local/atlas",
        inputTokens: 4_000,
        cacheReadTokens: 1_448,
        cacheWriteTokens: 0,
      },
      limitTokens: 32_000,
    })
    expect(metrics.hasComposition).toBe(false)
    expect(metrics.usedTokens).toBe(5_448)
    expect(metrics.occupancyPct).toBe(17)
    expect(metrics.categories).toEqual([])
    expect(metrics.barSegments.map((s) => s.key)).toEqual(["used", "free"])
    expect(metrics.freeTokens).toBe(26_552)
  })

  test("AX-09: targetUsageActivityBucketIndex locates the current-day bucket or latest active bucket in annual data", () => {
    const dayMs = 86_400_000
    const jan1 = Date.UTC(2026, 0, 1)
    const buckets = Array.from({ length: 365 }, (_, day) => ({
      start: jan1 + day * dayMs,
      end: jan1 + (day + 1) * dayMs,
      tokens: { total: day === 360 ? 495_704 : 0 },
    }))
    // Current date Dec 27 (index 360) selects bucket 360 directly.
    const dec27Noon = jan1 + 360 * dayMs + 12 * 3_600_000
    expect(targetUsageActivityBucketIndex(buckets, dec27Noon)).toBe(360)
    // Out-of-range clock falls back to the latest active bucket (360).
    expect(targetUsageActivityBucketIndex(buckets, Date.UTC(2027, 0, 5))).toBe(360)
    expect(targetUsageActivityBucketIndex([], dec27Noon)).toBeNull()
  })
})
