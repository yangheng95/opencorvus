import { describe, expect, test } from "bun:test"
import { resolveContextBreakdownUnavailableKey } from "../src/utils/floating-status-telemetry"

describe("Round 20 Overlay pure-logic contracts (DT-04)", () => {
  test("selects truthful context breakdown fallback copy from live connectivity and token usage", () => {
    expect(resolveContextBreakdownUnavailableKey({ connected: true, usedTokens: 0 })).toBe(
      "floating_hud.ctx.no_breakdown_yet",
    )
    expect(resolveContextBreakdownUnavailableKey({ connected: false, usedTokens: 0 })).toBe(
      "floating_hud.ctx.no_breakdown_yet",
    )
    expect(resolveContextBreakdownUnavailableKey({ connected: true, usedTokens: 823 })).toBe(
      "floating_hud.ctx.breakdown_pending",
    )
    expect(resolveContextBreakdownUnavailableKey({ connected: false, usedTokens: 823 })).toBe(
      "floating_hud.ctx.breakdown_unavailable",
    )
  })
})
