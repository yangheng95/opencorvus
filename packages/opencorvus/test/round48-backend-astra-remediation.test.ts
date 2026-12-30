import { describe, expect, test } from "bun:test"
import { ProviderTransform } from "@/provider/transform"
import { Recurrence } from "@/scheduler/recurrence"
import { sliceUtf16 } from "@/util/utf8"
import type { Provider } from "@/provider/provider"

describe("Round 48 backend Astra remediation contracts (GK/GL)", () => {
  test("GK-01: sdkOutputBudget subtracts Anthropic thinking budget from additive maxOutputTokens", () => {
    const anthropicModel = {
      id: "claude-3-7-sonnet",
      providerID: "gkanth",
      api: {
        id: "claude-3-7-sonnet",
        url: "http://127.0.0.1:19261/v1",
        npm: "@ai-sdk/anthropic",
        protocol: "anthropic-messages",
      },
      name: "Claude 3.7 Sonnet",
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: { input: 1, output: 2, cache: { read: 0, write: 0 }, available: true },
      limit: { context: 200_000, output: 2048 },
      status: "active",
      options: {},
      headers: {},
      release_date: "2026-01-01",
    } as unknown as Provider.Model

    const high = ProviderTransform.sdkOutputBudget(anthropicModel, 2048, {
      thinking: { type: "enabled", budgetTokens: 1024 },
    })
    expect(high.maxOutputTokens).toBe(1024)
    expect((high.options.thinking as { budgetTokens: number }).budgetTokens).toBe(1024)

    const max = ProviderTransform.sdkOutputBudget(anthropicModel, 2048, {
      thinking: { type: "enabled", budgetTokens: 4000 },
    })
    const budget = (max.options.thinking as { budgetTokens: number }).budgetTokens
    expect(budget).toBeLessThan(2048)
    expect(max.maxOutputTokens + budget).toBe(2048)
  })

  test("GL-02: sliceUtf16 never splits trailing emoji surrogate pairs at 120 or 500 code units", () => {
    const raw = `${"x".repeat(499)}🌍 unsupported`
    const sliced500 = sliceUtf16(raw, 500)
    expect(sliced500.length).toBeLessThanOrEqual(500)
    expect(sliced500.isWellFormed()).toBe(true)

    const reason = `provider_request_rejected: ${"a".repeat(92)}🌍 tail`
    const sliced120 = sliceUtf16(reason, 120)
    expect(sliced120.length).toBeLessThanOrEqual(120)
    expect(sliced120.isWellFormed()).toBe(true)
  })

  test("GL-03: explicit spring-forward RDATE is accepted for recurrence expansion while invalid DTSTART stays rejected", () => {
    const rule =
      "DTSTART:20270301T090000Z\nRRULE:FREQ=DAILY;COUNT=1\nEXDATE:20270301T090000Z\nRDATE;TZID=America/New_York:20270314T023000"
    const normalized = Recurrence.normalize(rule)
    expect(normalized).toContain("RDATE")

    expect(() =>
      Recurrence.normalize("DTSTART;TZID=America/New_York:20270314T023000\nRRULE:FREQ=DAILY;COUNT=1"),
    ).toThrow(/Nonexistent local DTSTART/)
  })
})
