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
