import { aggregateBilling } from "@/session/usage-cost"
import { describe, expect, test } from "bun:test"
import type { LanguageModelUsage } from "ai"

import type { Provider } from "../../src/provider/provider"
import { mergeModelCost } from "../../src/provider/provider-declarations"
import { Session } from "../../src/session"

function model(input: { available: boolean; npm?: string; protocol?: Provider.Model["api"]["protocol"] }): Provider.Model {
  return {
    id: "usage-model",
    providerID: "usage-provider",
    name: "Usage Model",
    api: {
      id: "usage-model",
      npm: input.npm ?? "@ai-sdk/openai",
      protocol: input.protocol ?? "openai-responses",
      url: "https://provider.test/v1",
    },
    status: "active",
    headers: {},
    options: {},
    cost: {
      available: input.available,
      input: 1,
      output: 2,
      cache: { read: 0.1, write: 1.25 },
    },
    limit: { context: 1_000_000, output: 64_000 },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "2026-08-11",
  }
}

function usage(input?: Partial<LanguageModelUsage>): LanguageModelUsage {
  return {
    inputTokens: 1_000,
    inputTokenDetails: {
      noCacheTokens: 780,
      cacheReadTokens: 200,
      cacheWriteTokens: 20,
    },
    outputTokens: 300,
    outputTokenDetails: {
      textTokens: 220,
      reasoningTokens: 80,
    },
    totalTokens: 1_300,
    raw: undefined,
    ...input,
  }
}

describe("Provider-neutral usage normalization", () => {
  test("Responses usage retains native measured counts and the request-time rate", () => {
    const raw = {
      input_tokens: 1000, output_tokens: 300, total_tokens: 1300,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 20 },
      output_tokens_details: { reasoning_tokens: 80 },
    }
    for (const protocol of ["openai-responses", "open-responses"] as const) {
      const priced = model({ available: true, protocol })
      const measured = Session.getUsage({ model: priced, usage: usage({ raw }) })
      expect(measured.billing).toEqual({ status: "priced" })
      expect(measured.tokens.total).toBe(1300)
      expect(measured.cost).toBeCloseTo(0.001425, 10)
      expect(Session.getUsage({ model: model({ available: false, protocol }), usage: usage({ raw }) }).billing)
        .toEqual({ status: "unpriced" })
      for (const invalid of [{ input_tokens: 999 }, { output_tokens: -1 }, { total_tokens: 1200 }]) {
        const uncertain = Session.getUsage({ model: priced, usage: usage({ raw: { ...raw, ...invalid } }) })
        expect({ tokens: uncertain.tokens.total, status: uncertain.billing?.status ?? "unknown" })
          .toEqual({ tokens: 1300, status: "unknown" })
      }
    }
  })

  test("only uniform steps certify a single assistant billing status in either order", () => {
    const priced = Session.getUsage({ model: model({ available: true }), usage: usage() })
    const unpriced = Session.getUsage({ model: model({ available: false }), usage: usage() })
    const mixed = aggregateBilling(unpriced, priced.billing)
    expect({
      complete: aggregateBilling(priced, priced.billing),
      none: aggregateBilling(unpriced, unpriced.billing),
      mixed: mixed,
      reversed: aggregateBilling(priced, unpriced.billing),
      continued: aggregateBilling({ billing: mixed, tokens: unpriced.tokens }, priced.billing),
      steps: [unpriced.billing, priced.billing],
    }).toEqual({
      complete: { status: "priced" }, none: { status: "unpriced" },
      mixed: undefined, reversed: undefined, continued: undefined,
      steps: [{ status: "unpriced" }, { status: "priced" }],
    })
  })

  test("projects AI SDK 7 token details and charges every output token exactly once", () => {
    expect(
      Session.getUsage({
        model: model({ available: true }),
        usage: usage(),
      }),
    ).toEqual({
      billing: { status: "priced" },
      cost: 0.001425,
      tokens: {
        total: 1_300,
        input: 780,
        output: 220,
        reasoning: 80,
        cache: { read: 200, write: 20 },
      },
    })
  })

  test("keeps measured usage while exposing an unpriced Provider model", () => {
    expect(
      Session.getUsage({
        model: model({ available: false, npm: "@ai-sdk/openai-compatible" }),
        usage: usage({
          inputTokens: 120,
          inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 0 },
          outputTokens: 30,
          outputTokenDetails: { textTokens: 30, reasoningTokens: 0 },
          totalTokens: 150,
        }),
      }),
    ).toEqual({
      billing: { status: "unpriced" },
      cost: 0.000162,
      tokens: {
        total: 150,
        input: 100,
        output: 30,
        reasoning: 0,
        cache: { read: 20, write: 0 },
      },
    })
  })

  test("uses normalized component totals when an Anthropic-family adapter omits a provider total", () => {
    expect(
      Session.getUsage({
        model: model({ available: true, npm: "@ai-sdk/anthropic" }),
        usage: usage({ totalTokens: undefined }),
      }).tokens,
    ).toEqual({
      total: 1_300,
      input: 780,
      output: 220,
      reasoning: 80,
      cache: { read: 200, write: 20 },
    })
  })

  test("uses the request-time over-200K rate without double-charging reasoning output", () => {
    const priced = model({ available: true, npm: "@ai-sdk/anthropic" })
    priced.cost.experimentalOver200K = {
      input: 2,
      output: 4,
      cache: { read: 0.2, write: 0.5 },
    }

    expect(
      Session.getUsage({
        model: priced,
        usage: usage({
          inputTokens: 250_000,
          inputTokenDetails: { noCacheTokens: 210_000, cacheReadTokens: 30_000, cacheWriteTokens: 10_000 },
          outputTokens: 1_000,
          outputTokenDetails: { textTokens: 800, reasoningTokens: 200 },
          totalTokens: 251_000,
        }),
      }),
    ).toEqual({
      billing: { status: "priced" },
      cost: 0.435,
      tokens: {
        total: 251_000,
        input: 210_000,
        output: 800,
        reasoning: 200,
        cache: { read: 30_000, write: 10_000 },
      },
    })
  })

  test("includes cache-write input when selecting the over-200K price tier", () => {
    const priced = model({ available: true, npm: "@ai-sdk/anthropic" })
    priced.cost.experimentalOver200K = {
      input: 2,
      output: 4,
      cache: { read: 0.2, write: 0.5 },
    }

    expect(
      Session.getUsage({
        model: priced,
        usage: usage({
          inputTokens: 211_000,
          inputTokenDetails: { noCacheTokens: 190_000, cacheReadTokens: 1_000, cacheWriteTokens: 20_000 },
          outputTokens: 1_000,
          outputTokenDetails: { textTokens: 1_000, reasoningTokens: 0 },
          totalTokens: 212_000,
        }),
      }).cost,
    ).toBe(0.3942)
  })

  test("prices Anthropic 1-hour cache writes at 2x base input while keeping 5-minute writes at standard cache write rate", () => {
    const priced = model({ available: true, npm: "@ai-sdk/anthropic" })
    priced.cost.input = 3
    priced.cost.output = 15
    priced.cost.cache = { read: 0.3, write: 3.75 }

    const fromRaw = Session.getUsage({
      model: priced,
      usage: usage({
        inputTokens: 1_000_000,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        outputTokens: 0,
        outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
        raw: {
          cache_creation: {
            ephemeral_1h_input_tokens: 600_000,
            ephemeral_5m_input_tokens: 400_000,
          },
        },
      }),
    })
    // 0.6M * ($3 * 2) + 0.4M * $3.75 = $3.60 + $1.50 = $5.10
    expect(fromRaw.cost).toBe(5.1)
    expect(fromRaw.tokens.cache.write).toBe(1_000_000)

    const fromIterations = Session.getUsage({
      model: priced,
      usage: usage({
        inputTokens: 1_000_000,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        outputTokens: 0,
        outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
      }),
      metadata: {
        anthropic: {
          usage: {
            iterations: [
              { cacheCreation: { ephemeral1hInputTokens: 250_000, ephemeral5mInputTokens: 250_000 } },
              { cacheCreation: { ephemeral1hInputTokens: 250_000, ephemeral5mInputTokens: 250_000 } },
            ],
          },
        },
      },
    })
    // 0.5M * $6 + 0.5M * $3.75 = $3.00 + $1.875 = $4.875
    expect(fromIterations.cost).toBe(4.875)
    expect(fromIterations.tokens.cache.write).toBe(1_000_000)
  })

  test("Wave 6 usage accounting: Gemini Interactions tool-use tokens, Anthropic/Bedrock 1h metadata shapes, unpriced missing cache rates, and invalid negative/NaN usage", () => {
    // W6A-19: Gemini Interactions includes raw total_tool_use_tokens in uncached input and total
    const interactionsModel = model({ available: true, npm: "@ai-sdk/google", protocol: "google-interactions" })
    interactionsModel.cost = { available: true, input: 1, output: 3, cache: { read: 0.1, write: 0 } }
    const interactionsReceipt = Session.getUsage({
      model: interactionsModel,
      usage: usage({
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 70, cacheReadTokens: 30, cacheWriteTokens: 0 },
        outputTokens: 15,
        outputTokenDetails: { textTokens: 10, reasoningTokens: 5 },
        totalTokens: 115,
        raw: {
          total_input_tokens: 100,
          total_cached_tokens: 30,
          total_tool_use_tokens: 40,
          total_output_tokens: 10,
          total_thought_tokens: 5,
          total_tokens: 155,
        },
      }),
    })
    expect(interactionsReceipt.tokens).toEqual({
      total: 155,
      input: 110,
      output: 10,
      reasoning: 5,
      cache: { read: 30, write: 0 },
    })
    expect(interactionsReceipt.cost).toBeCloseTo(0.000158, 9)

    // W6A-20: Anthropic SDK providerMetadata.anthropic.iterations[] (excluding advisor) and Bedrock cacheDetails[]
    const anthropicModel = model({ available: true, npm: "@ai-sdk/anthropic", protocol: "anthropic-messages" })
    anthropicModel.cost = { available: true, input: 3, output: 15, cache: { read: 0.3, write: 3.75 } }
    const fromSdkIterations = Session.getUsage({
      model: anthropicModel,
      usage: usage({
        inputTokens: 1_000_000,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        outputTokens: 1,
        outputTokenDetails: { textTokens: 1, reasoningTokens: 0 },
      }),
      metadata: {
        anthropic: {
          iterations: [
            { type: "message", cacheCreation: { ephemeral1hInputTokens: 500_000, ephemeral5mInputTokens: 500_000 } },
            { type: "advisor", cacheCreation: { ephemeral1hInputTokens: 500_000, ephemeral5mInputTokens: 0 } },
          ],
        },
      },
    })
    expect(fromSdkIterations.cost).toBe(4.875015)

    const bedrockModel = model({ available: true, npm: "@ai-sdk/amazon-bedrock", protocol: "bedrock-converse" })
    bedrockModel.cost = { available: true, input: 3, output: 15, cache: { read: 0.3, write: 3.75 } }
    const fromBedrockDetails = Session.getUsage({
      model: bedrockModel,
      usage: usage({
        inputTokens: 1_000_000,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        outputTokens: 0,
        outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
      }),
      metadata: {
        bedrock: {
          usage: {
            cacheDetails: [
              { ttl: "1h", inputTokens: 500_000 },
              { ttl: "5m", inputTokens: 500_000 },
            ],
          },
        },
      },
    })
    expect(fromBedrockDetails.cost).toBe(4.875)

    // W6A-21: mergeModelCost marks omitted cache_write as unavailable -> unpriced when cache writes are consumed; explicit 0 remains priced
    const novaModel = model({ available: true, npm: "@ai-sdk/amazon-bedrock", protocol: "bedrock-converse" })
    novaModel.cost = mergeModelCost(undefined, { input: 0.8, output: 3.2, cache_read: 0.2 })
    expect(
      Session.getUsage({
        model: novaModel,
        usage: usage({
          inputTokens: 2048,
          totalTokens: 2058,
          inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 2048 },
          outputTokens: 10,
          outputTokenDetails: { textTokens: 10, reasoningTokens: 0 },
        }),
      }).billing,
    ).toEqual({ status: "unpriced" })

    const explicitZeroModel = model({ available: true, npm: "@ai-sdk/amazon-bedrock", protocol: "bedrock-converse" })
    explicitZeroModel.cost = mergeModelCost(undefined, { input: 0.8, output: 3.2, cache_read: 0, cache_write: 0 })
    expect(
      Session.getUsage({
        model: explicitZeroModel,
        usage: usage({
          inputTokens: 2048,
          totalTokens: 2058,
          inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 2048 },
          outputTokens: 10,
          outputTokenDetails: { textTokens: 10, reasoningTokens: 0 },
        }),
      }).billing,
    ).toEqual({ status: "priced" })

    // W6A-22: inconsistent negative sub-counts or NaN totalTokens produce undefined billing (invalid accounting evidence)
    const chatModel = model({ available: true, npm: "@ai-sdk/openai", protocol: "openai-chat" })
    expect(
      Session.getUsage({
        model: chatModel,
        usage: usage({
          inputTokens: 100,
          inputTokenDetails: { noCacheTokens: 112, cacheReadTokens: -12, cacheWriteTokens: 0 },
          outputTokens: 10,
          outputTokenDetails: { textTokens: 15, reasoningTokens: -5 },
          totalTokens: 110,
        }),
      }).billing,
    ).toBeUndefined()
    expect(
      Session.getUsage({
        model: chatModel,
        usage: usage({
          inputTokens: 100,
          outputTokens: 10,
          totalTokens: Number.NaN,
        }),
      }).billing,
    ).toBeUndefined()
  })
})
