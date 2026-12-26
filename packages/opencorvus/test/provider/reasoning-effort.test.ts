import { afterAll, expect, test } from "bun:test"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

test("provider catalog projects physical reasoning levels and Responses emits clean off options", async () => {
  const codex = ["gpt-5.2-codex", "gpt-5.3-codex", "gpt-5.4-codex", "gpt-5.3-codex-spark"]
  const other = ["o1", "o3", "o3-mini", "o4-mini", "custom-reasoner"]
  const models = Object.fromEntries([...codex, ...other, "gpt-5.4"].map(id => [id, { reasoning: true }]))
  for (const npm of ["@ai-sdk/openai", "@ai-sdk/azure"]) {
    const config = Config.Info.parse({
      provider: { efforts: { api: "https://unit.invalid/v1", npm, models } }, enabled_providers: ["efforts"],
    })
    const catalog = (await Provider.getProviderGlobal("efforts", config)).models
    for (const id of codex) expect(Object.keys(catalog[id]!.variants!)).toEqual(["low", "medium", "high", "xhigh"])
    for (const id of other) expect(Object.keys(catalog[id]!.variants!)).toEqual(["low", "medium", "high"])
    const model = catalog["gpt-5.4"]!
    const projected = ProviderTransform.instructionOptions(model, {
      text: "Review", oauth: false, options: { reasoningSummary: "auto", ...model.variants!.none },
    })
    expect(projected).toEqual({ instructions: "Review", options: { reasoningEffort: "none" } })
    const off = { reasoningEffort: "none" }
    expect(ProviderTransform.providerOptions(model, projected.options)).toEqual(
      npm === "@ai-sdk/azure" ? { openai: off, azure: off } : { openai: off },
    )
  }
})

test("compatible chat catalog exposes provider-specific reasoning switches", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["zai", "zhipuai", "bailian"],
    provider: Object.fromEntries(["zai", "zhipuai", "bailian"].map(id => [id, {
      api: id === "bailian" ? "https://dashscope.invalid/v1" : "https://unit.invalid/v1",
      npm: "@ai-sdk/openai-compatible", protocol: "openai-chat", models: { custom: { reasoning: true } },
    }])),
  })
  for (const id of ["zai", "zhipuai", "bailian"]) {
    const model = (await Provider.getProviderGlobal(id, config)).models.custom!
    expect(model.variants).toEqual(id === "bailian"
      ? { none: { enable_thinking: false }, high: { enable_thinking: true } }
      : { none: { thinking: { type: "disabled" } }, high: { thinking: { type: "enabled", clear_thinking: false } } })
  }
})


test("manual reasoning respects the effective wire cap and Bedrock answer allowance", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["amazon-bedrock", "anthropic", "google"],
    provider: {
      "amazon-bedrock": { options: { region: "us-east-1" }, models: {
        "anthropic.claude-sonnet-4-5-20250929-v1:0": { reasoning: true, limit: { context: 200000, output: 32000 } },
      } },
      anthropic: { options: { apiKey: "unit" }, models: {
        "claude-sonnet-4-5-20250929": { reasoning: true, limit: { context: 200000, output: 32000 } },
      } },
      google: { options: { apiKey: "unit" }, models: {
        "gemini-2.5-pro": { reasoning: true, limit: { context: 200000, output: 32000 } },
      } },
    },
  })
  const bedrock = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-5-20250929-v1:0", config)
  const anthropic = await Provider.getModelGlobal("anthropic", "claude-sonnet-4-5-20250929", config)
  const google = await Provider.getModelGlobal("google", "gemini-2.5-pro", config)
  expect([bedrock, anthropic, google].map(model => model.api.protocol))
    .toEqual(["bedrock-converse", "anthropic-messages", "google-gemini"])
  expect(ProviderTransform.variants({ ...bedrock, limit: { ...bedrock.limit, output: 4096 } })).toEqual({
    high: { reasoningConfig: { type: "enabled", budgetTokens: 2047 } },
    max: { reasoningConfig: { type: "enabled", budgetTokens: 3072 } },
  })
  for (const [cap, answer, thinking, gemini] of [
    [1024, 1024, 0, 512], [1025, 1025, 0, 512], [4096, 1024, 3072, 3072], [32000, 16001, 15999, 24576],
  ] as const) {
    const manual = ProviderTransform.sdkOutputBudget(bedrock, cap, bedrock.variants!.high!)
    expect(manual).toEqual({ maxOutputTokens: answer,
      options: thinking ? { reasoningConfig: { type: "enabled", budgetTokens: thinking } } : {} })
    const direct = ProviderTransform.sdkOutputBudget(anthropic, cap, anthropic.variants!.high!)
    expect(direct).toEqual({ maxOutputTokens: cap,
      options: cap === 1024 ? {} : { thinking: { type: "enabled", budgetTokens: Math.min(15999, cap - 1) } } })
    expect(ProviderTransform.sdkOutputBudget(google, cap, google.variants!.max!)).toEqual({
      maxOutputTokens: cap, options: { thinkingConfig: { includeThoughts: true, thinkingBudget: gemini } },
    })
  }
  expect(ProviderTransform.optionsForToolRequest(bedrock, bedrock.variants!.high!, { toolChoice: "required" }))
    .toEqual({ reasoningConfig: { type: "disabled" } })
})

test("compatible off switches clear inherited settings and plain models retain their capability contract", async () => {
  for (const id of ["zai", "zhipuai", "dashscope-test"]) {
    const config = Config.Info.parse({ enabled_providers: [id], provider: { [id]: {
      npm: "@ai-sdk/openai-compatible", api: "https://unit.invalid/v1", protocol: "openai-chat",
      models: {
        plain: { reasoning: false, variants: { custom: { reasoningEffort: "high" } } },
        [id === "dashscope-test" ? "qwen3-test" : "reasoner"]: { reasoning: true },
      },
    } } })
    const catalog = (await Provider.getProviderGlobal(id, config)).models
    const base = (model: Provider.Model) => ProviderTransform.options({ model, sessionID: "reasoning", providerOptions: {} })
    expect(catalog.plain).toMatchObject({ capabilities: { reasoning: false }, variants: {} })
    expect(base(catalog.plain!)).toEqual({})
    const model = catalog[id === "dashscope-test" ? "qwen3-test" : "reasoner"]!
    if (id === "dashscope-test") {
      expect(ProviderTransform.optionsForToolRequest(model, base(model), { toolChoice: "required" }))
        .toMatchObject({ enable_thinking: false })
    } else {
      const options = { ...base(model), clear_thinking: false, thinking: { type: "disabled", clear_thinking: false } }
      expect(ProviderTransform.instructionOptions(model, { text: "Review", oauth: false, options }).options)
        .toEqual({ thinking: { type: "disabled" } })
    }
  }
})
