import { describe, expect, test } from "bun:test"
import { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import { ContextBudget } from "@/session/context-budget"
import { SessionLoop } from "@/session/loop"

const model = { limit: { context: 1_050_000, input: 922_000, output: 128_000 } } as Provider.Model

describe("configured compaction context window", () => {
  test("uses the full catalog model window by default and compacts before its threshold", () => {
    const budget = ContextBudget.forRequest({ config: Config.Info.parse({}), model })
    expect(ContextBudget.capacity({ config: Config.Info.parse({}), model })).toEqual({
      status: "known",
      tokens: 922_000,
      hasExplicitCap: false,
    })
    expect(budget).toEqual({
      usableBudget: 922_000,
      auto: true,
      threshold: 0.9,
      limit: 829_800,
      hasExplicitCap: false,
    })
    expect(ContextBudget.preserveRecent({ config: Config.Info.parse({}), model })).toBe(230_500)
    expect(
      SessionLoop.predictiveCompactionDecision({
        ...budget,
        totalTokensEst: 840_000,
        systemTokensEst: 5_000,
        toolSchemaTokensEst: 5_000,
        messagePayloadTokensEst: 830_000,
        mediaTokensEst: 0,
        toolSchemaBudgetRatio: 0.5,
      }),
    ).toEqual({ kind: "compact" })
  })

  test("bounds default output reservation so reasoning models with large output caps retain usable prompt space", () => {
    // 64k context + 64k max output used to compute 0 usable tokens; now reserves min(64k, 32k, 25% of 64k) = 16k -> 48k usable.
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({}),
        model: { limit: { context: 64_000, output: 64_000 } } as Provider.Model,
      }),
    ).toEqual({ status: "known", tokens: 48_000, hasExplicitCap: false })
    // 128k context + 64k max output reserves 32k -> 96k usable.
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({}),
        model: { limit: { context: 128_000, output: 64_000 } } as Provider.Model,
      }),
    ).toEqual({ status: "known", tokens: 96_000, hasExplicitCap: false })
  })

  test("accepts an explicit window ceiling intersected with model and output capacity", () => {
    const config = Config.Info.parse({ compaction: { max_context_tokens: 512_000 } })
    expect(ContextBudget.capacity({ config, model })).toEqual({
      status: "known",
      tokens: 512_000,
      hasExplicitCap: true,
    })
    expect(ContextBudget.forRequest({ config, model })).toEqual({
      usableBudget: 512_000,
      auto: true,
      threshold: 0.9,
      limit: 460_800,
      hasExplicitCap: true,
    })
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({ compaction: { max_context_tokens: 2_000_000 } }),
        model,
      }),
    ).toEqual({ status: "known", tokens: 922_000, hasExplicitCap: true })
    expect(
      ContextBudget.capacity({
        config,
        model: { limit: { context: 200_000, input: 190_000, output: 40_000 } } as Provider.Model,
        effectiveOutputTokens: 30_000,
      }),
    ).toEqual({ status: "known", tokens: 170_000, hasExplicitCap: true })
  })

  test("bounds requested recent retention and falls back to 256k only when model capacity is unknown", () => {
    const config = Config.Info.parse({ compaction: { preserve_recent_tokens: 900_000 } })
    expect(ContextBudget.preserveRecent({ config, model })).toBe(829_800)
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({}),
        model: { limit: { context: 0, output: 8_000 } } as Provider.Model,
      }),
    ).toEqual({ status: "known", tokens: 256_000, hasExplicitCap: false })
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({ compaction: { auto: false } }),
        model,
      }),
    ).toEqual({ status: "known", tokens: 922_000, hasExplicitCap: false })
  })

  test("uses the first whole token at the threshold even for fractional or rounded products", () => {
    const budget = (max_context_tokens: number, threshold: number) => ContextBudget.forRequest({
      config: Config.Info.parse({ compaction: { max_context_tokens, threshold } }), model,
    })
    expect(budget(100_000, 0.55).limit).toBe(55_000)
    expect(budget(100_001, 0.90).limit).toBe(90_001)
  })

  test("validates a positive whole-token ceiling", () => {
    for (const [value, code] of [
      [0, "too_small"],
      [1.5, "invalid_type"],
    ] as const) {
      const result = Config.Info.safeParse({ compaction: { max_context_tokens: value } })
      if (result.success) throw new Error("Expected a configuration validation error")
      expect(result.error.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ code, path: ["compaction", "max_context_tokens"] })]),
      )
    }
  })
})
