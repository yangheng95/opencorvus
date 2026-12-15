import { describe, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"

function model(input: { providerID: string; id: string; npm: string }): Provider.Model {
  return {
    id: input.id,
    providerID: input.providerID,
    name: input.id,
    limit: { context: 128_000, input: 128_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: true,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: input.id, npm: input.npm },
    options: {},
  } as Provider.Model
}

describe("Provider Tool-call request policy", () => {
  test("preserves parallel OpenAI Tool steps through the canonical provider namespace", () => {
    const openAI = model({ providerID: "openai", id: "gpt-5.6-terra", npm: "@ai-sdk/openai" })
    const options = ProviderTransform.optionsForToolRequest(
      openAI,
      { store: false, parallelToolCalls: true },
      { toolChoice: "auto", activeToolCount: 5 },
    )

    expect(ProviderTransform.providerOptions(openAI, options)).toEqual({
      openai: { store: false, parallelToolCalls: true },
    })
  })

  test("preserves an explicitly parallel non-strict Provider Tool step", () => {
    const anthropic = model({ providerID: "anthropic", id: "claude-sonnet", npm: "@ai-sdk/anthropic" })
    const options = ProviderTransform.optionsForToolRequest(
      anthropic,
      { parallelToolCalls: true },
      { toolChoice: "auto", activeToolCount: 3 },
    )

    expect(ProviderTransform.providerOptions(anthropic, options)).toEqual({
      anthropic: { parallelToolCalls: true },
    })
  })

  test("preserves the configured Azure parallel request across dual Responses namespaces", () => {
    const azure = model({ providerID: "azure", id: "gpt-5.6-terra", npm: "@ai-sdk/azure" })
    const options = ProviderTransform.optionsForToolRequest(
      azure,
      { store: false, parallelToolCalls: true },
      { toolChoice: "auto", activeToolCount: 4 },
    )

    expect(ProviderTransform.providerOptions(azure, options)).toEqual({
      openai: { store: false, parallelToolCalls: true },
      azure: { store: false, parallelToolCalls: true },
    })
  })

  test("retains the required-Tool thinking constraint in the unified request policy", () => {
    const kimi = model({ providerID: "alibaba-cn", id: "kimi-k2.5", npm: "@ai-sdk/openai-compatible" })
    kimi.api.url = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    const options = ProviderTransform.optionsForToolRequest(
      kimi,
      { enable_thinking: true },
      { toolChoice: "required", activeToolCount: 2 },
    )

    expect(ProviderTransform.providerOptions(kimi, options)).toEqual({
      alibabaCn: { enable_thinking: false },
    })
  })

  test("the compatible request and stored tool signature share the adapter's option key", async () => {
    const target = model({ providerID: "team-east_cloud.local", id: "reasoner", npm: "@ai-sdk/openai-compatible" })
    const signature = { thoughtSignature: "saved-signature" }
    const stored = { "team-east_cloud": signature }
    const history: ModelMessage[] = [
      { role: "system", content: "Use the project sources." },
      { role: "user", content: [{ type: "text", text: "Read a" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolName: "read", toolCallId: "call-1", input: { filePath: "a" }, providerOptions: stored }],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolName: "read", toolCallId: "call-1", output: { type: "text", value: "contents" } }],
      },
    ]
    const projected = await ProviderTransform.message(history, target)
    expect(ProviderTransform.providerOptions(target, { reasoningEffort: "low" })).toEqual({
      teamEastCloud: { reasoningEffort: "low" },
    })
    expect(projected[2]).toMatchObject({ content: [{ providerOptions: { teamEastCloud: signature } }] })
    expect(stored).toEqual({ "team-east_cloud": signature })
    expect(projected.filter((message, index) => message === history[index]).map((message) => message.role))
      .toEqual(["system", "user", "tool"])
    expect(await ProviderTransform.message(projected, target)).toBe(projected)
  })
})
