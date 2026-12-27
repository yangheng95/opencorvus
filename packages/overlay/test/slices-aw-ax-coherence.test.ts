import { describe, expect, test } from "bun:test"
import { renderMarkdown, lexMarkdown } from "../src/utils/markdown"
import { documentOutputTree } from "../src/utils/document-output-tree"
import { computeContextWindowMetrics } from "../src/utils/floating-status-telemetry"
import { targetUsageActivityBucketIndex } from "../src/utils/format-usage"

describe("Slices AW-AX overlay pure-logic coherence contracts", () => {
  test("AX-05: authored Markdown round-trips through the lexer and document text preserves formulas", () => {
    const authored = "Run $HOME and $E=mc^2$"
    expect(lexMarkdown(authored, true).map((token) => token.raw).join("")).toBe(authored)

    const html = renderMarkdown("Inline $E=mc^2$.\n\n$$ \\int_0^1 x^2\\,dx = \\frac{1}{3} $$")
    const { text } = documentOutputTree([{ html }]).output(new Map())
    expect(text).toContain("E=mc^2")
    expect(text).toContain("\\int_0^1 x^2\\,dx = \\frac{1}{3}")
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
