import { Auth } from "@/auth"
import { Message } from "@/session/message"
import { ProviderDiscovery } from "@/provider/discovery"
import { afterAll, expect, test, spyOn } from "bun:test"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { LanguageProtocol, transportTimeouts } from "@/provider/protocol"
import { protocolCapabilities, resolveProtocol } from "@/provider/protocol-resolver"
import { CopilotModels } from "@/plugin/github-copilot/models"
import { ProviderTransform } from "@/provider/transform"
import { resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

test.each(LanguageProtocol.options)("explicit protocol %s selects a concrete adapter", (protocol) => {
  const route = resolveProtocol({ providerID: "fixture", protocol })
  expect(resolveProtocol({ providerID: "fixture", npm: route.npm, modelProtocol: protocol })).toEqual(route)
  expect(route.protocol).toBe(protocol)
})

test.each([
  ["@ai-sdk/openai", "openai-responses"],
  ["@ai-sdk/openai-compatible", "openai-chat"],
  ["@ai-sdk/xai", "openai-responses"],
  ["@ai-sdk/azure", "openai-responses"],
  ["@ai-sdk/amazon-bedrock", "bedrock-converse"],
  ["@ai-sdk/amazon-bedrock/mantle", "openai-responses"],
  ["@ai-sdk/google-vertex", "google-gemini"],
  ["@ai-sdk/google-vertex/anthropic", "anthropic-messages"],
  ["@gitlab/gitlab-ai-provider", "gitlab-agentic"],
])("%s resolves its default endpoint", (npm, protocol) => {
  expect(resolveProtocol({ providerID: "fixture", npm }).protocol).toBe(protocol)
})

test("model, provider, endpoint and legacy declarations resolve in precedence order", () => {
  const providerID = "azure"
  const npm = "@ai-sdk/azure"
  expect(resolveProtocol({ providerID, npm, useCompletionUrls: true }).protocol).toBe("openai-chat")
  expect(resolveProtocol({ providerID, npm, protocol: "openai-responses", useCompletionUrls: true }).protocol).toBe(
    "openai-responses",
  )
  expect(resolveProtocol({ providerID, npm, catalogProtocol: "openai-chat" }).protocol).toBe("openai-chat")
  expect(
    resolveProtocol({ providerID, npm, protocol: "openai-chat", modelProtocol: "openai-responses" }).protocol,
  ).toBe("openai-responses")
  expect(resolveProtocol({ providerID, npm: "@ai-sdk/openai-compatible", protocol: "open-responses" })).toEqual({
    protocol: "open-responses",
    npm: "@ai-sdk/openai",
  })
  expect(
    resolveProtocol({ providerID: "gitlab", npm: "gitlab-ai-provider", modelProtocol: "gitlab-workflow" }).protocol,
  ).toBe("gitlab-workflow")
})

test("configuration projects protocol and media on individual global models", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["wire"],
    provider: {
      wire: {
        api: "https://gateway.invalid",
        protocol: "openai-chat",
        npm: "@ai-sdk/openai",
        models: {
          chat: { modalities: { input: ["image"], output: ["text"] } },
          responses: {
            provider: { protocol: "openai-responses", api: "https://model.invalid" },
            modalities: { input: ["image"], output: ["text"] },
          },
        },
      },
    },
  })
  const { chat, responses } = (await Provider.getProviderGlobal("wire", config)).models
  expect(chat.api.protocol).toBe("openai-chat")
  expect(protocolCapabilities(chat).toolResults.imageTransport).toBe("reference-only")
  expect(responses.api).toMatchObject({ protocol: "openai-responses", url: "https://model.invalid" })
  expect(ProviderTransform.toolResultAttachmentTransport(responses, "image/png")).toEqual({
    contentType: "image-data",
    adapter: "native",
  })
})

test("protocol mismatch and authorization conflicts are typed", () => {
  expect(() => resolveProtocol({ providerID: "xai", npm: "@ai-sdk/xai", protocol: "openai-chat" })).toThrow(
    expect.objectContaining({ code: "PROVIDER_PROTOCOL_UNSUPPORTED" }),
  )
  expect(() =>
    resolveProtocol({ providerID: "openai", authProtocol: "openai-responses", protocol: "openai-chat" }),
  ).toThrow(expect.objectContaining({ code: "PROVIDER_PROTOCOL_AUTH_CONFLICT" }))
})

test("legacy custom providers with saved npm allow cross-protocol model overrides and keep compatible SDKs", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["legacy-anthropic", "legacy-azure"],
    provider: {
      "legacy-anthropic": {
        api: "https://gateway.invalid/v1",
        npm: "@ai-sdk/anthropic",
        models: {
          claude: {},
          gpt: { provider: { protocol: "openai-responses" } },
          gemini: { provider: { protocol: "google-gemini" } },
        },
      },
      "legacy-azure": {
        api: "https://azure-proxy.invalid/openai",
        npm: "@ai-sdk/azure",
        models: {
          chat: { provider: { protocol: "openai-chat" } },
        },
      },
    },
  })
  const legacyAnthropic = (await Provider.getProviderGlobal("legacy-anthropic", config)).models
  expect(legacyAnthropic.claude.api).toMatchObject({ protocol: "anthropic-messages", npm: "@ai-sdk/anthropic" })
  expect(legacyAnthropic.gpt.api).toMatchObject({ protocol: "openai-responses", npm: "@ai-sdk/openai" })
  expect(legacyAnthropic.gemini.api).toMatchObject({ protocol: "google-gemini", npm: "@ai-sdk/google" })
  const legacyAzure = (await Provider.getProviderGlobal("legacy-azure", config)).models
  expect(legacyAzure.chat.api).toMatchObject({ protocol: "openai-chat", npm: "@ai-sdk/azure" })
})

test("phase deadlines use physical protocol and provider ceilings", () => {
  expect(transportTimeouts("custom")).toEqual({ headerMs: 300000, chunkMs: 900000 })
  expect(transportTimeouts("deepseek").headerMs).toBe(600000)
  expect(transportTimeouts("proxy", {}, "google-gemini").headerMs).toBe(600000)
  expect(transportTimeouts("google-ai-plan")).toEqual({ headerMs: 3600000, chunkMs: 3600000 })
  expect(transportTimeouts("alibaba-coding-plan-cn")).toEqual({ headerMs: 60000, chunkMs: 60000 })
  expect(transportTimeouts("custom", { timeout: false, headerTimeout: 55 })).toEqual({ headerMs: 55, chunkMs: 0 })
})

test("Copilot endpoints, prices and unknown metering project independently", async () => {
  const root = "https://copilot.invalid"
  const data = ["/v1/messages", "/responses", "/chat/completions"].map((endpoint, index) => ({
    id: String(index),
    name: "model",
    version: "1",
    model_picker_enabled: true,
    supported_endpoints: [endpoint],
    billing: {
      token_prices: {
        batch_size: 1000,
        default: index === 1 ? { input_price: 3, output_price: 4, cache_read_price: 0.3 } : { unknown: 1 },
      },
    },
    capabilities: {
      family: "fixture",
      limits: { max_output_tokens: 1000, max_prompt_tokens: 2048 },
      supports: { tool_calls: true, vision: true, adaptive_thinking: index === 0 },
    },
  }))
  const { models } = await CopilotModels.get(root, {}, {}, async () => Response.json({ data }))
  expect(Object.values(models).map((model) => model.api)).toEqual([
    { id: "0", npm: "@ai-sdk/anthropic", protocol: "anthropic-messages", url: root + "/v1" },
    { id: "1", npm: "@ai-sdk/openai", protocol: "open-responses", url: root },
    { id: "2", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat", url: root },
  ])
  expect(models["1"].cost).toMatchObject({ available: true, input: 30, output: 40, cache: { read: 3 } })
  expect(models["0"].cost.available).toBe(false)
})

test("SDK reasoning capabilities project the actual physical endpoint", async () => {
  const config = Config.Info.parse({
    provider: {
      efforts: {
        api: "https://unit.invalid/v1",
        models: {
          responses: {
            id: "gpt-6-luna",
            reasoning: true,
            provider: { npm: "@ai-sdk/openai", protocol: "openai-responses" },
          },
          chat: { id: "gpt-6-luna", reasoning: true, provider: { npm: "@ai-sdk/openai", protocol: "openai-chat" } },
          grok: { id: "grok-4", reasoning: true, provider: { npm: "@ai-sdk/xai" } },
          opus: { id: "claude-opus-4-7", reasoning: true, provider: { protocol: "anthropic-messages" } },
          qwen: { id: "qwen3-32b", reasoning: true, provider: { protocol: "openai-chat" } },
        },
      },
    },
    enabled_providers: ["efforts"],
  })
  const models = (await Provider.getProviderGlobal("efforts", config)).models
  expect(models.responses.variants?.max).toMatchObject({ reasoningEffort: "max" })
  expect(models.chat.variants?.xhigh).toEqual({ reasoningEffort: "xhigh" })
  expect(models.grok.variants?.high).toEqual({ reasoningEffort: "high" })
  expect(models.opus.variants?.xhigh).toMatchObject({ thinking: { type: "adaptive" } })
  expect(models.qwen.variants?.high).toEqual({ enable_thinking: true })
})

test("same-protocol replay retains private metadata, while switched and unmarked history projects portable text", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["replay"],
    provider: {
      replay: {
        protocol: "openai-responses",
        api: "https://replay.invalid/v1",
        models: { fixture: {} },
      },
    },
  })
  const model = await Provider.getModelGlobal("replay", "fixture", config)
  const metadata = { openai: { itemId: "msg_wire" } }
  const replay = async (protocol?: LanguageProtocol) =>
    Message.toModelMessages(
      [
        {
          info: {
            id: "msg_source",
            sessionID: "ses_origin",
            providerID: "replay",
            modelID: "fixture",
            protocol,
            role: "assistant",
            author: "chat",
            agent: "chat",
            time: { created: 1 },
            parentID: "msg_user",
            path: { cwd: ".", root: "." },
            cost: 0,
            tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [
            {
              id: "prt_text",
              sessionID: "ses_origin",
              messageID: "msg_source",
              type: "text",
              text: "visible",
              metadata,
            },
          ],
        },
      ],
      model,
    )
  expect(await replay("openai-responses")).toMatchObject([
    { role: "assistant", content: [{ type: "text", text: "visible", providerOptions: metadata }] },
  ])
  for (const protocol of ["openai-chat", undefined] as const) {
    expect(await replay(protocol)).toEqual([{ role: "assistant", content: [{ type: "text", text: "visible" }] }])
  }
})

test("local scans project saved GitLab and Copilot credentials independently of remote availability", async () => {
  const ids = ["github-copilot", "gitlab"]
  const credential = { type: "oauth" as const, access: "fixture", refresh: "fixture", expires: 1 }
  using network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("remote offline"))
  try {
    for (const id of ids) await Auth.set(id, credential)
    const scan = await ProviderDiscovery.scan({
      scope: "global",
      probe: {
        home: import.meta.dir,
        processEnv: {},
        platform: "linux",
        which: () => undefined,
        fetch: async () => new Response("", { status: 503 }),
      },
    })
    for (const providerID of ids) {
      expect(scan.items.find((candidate) => candidate.providerID === providerID)).toMatchObject({
        status: "ready",
        sourceKind: "saved_auth",
      })
      expect(await Auth.get(providerID)).toEqual(credential)
    }
  } finally {
    for (const id of ids) await Auth.remove(id)
  }
})

test("Codex rejects Chat at the model lookup boundary", async () => {
  await Auth.set("openai", { type: "oauth", access: "fixture", refresh: "fixture", expires: Date.now() + 900000 })
  try {
    const config = Config.Info.parse({
      enabled_providers: ["openai"],
      provider: {
        openai: {
          protocol: "openai-chat",
          models: { "gpt-5.4": {} },
        },
      },
    })
    await expect(Provider.getModelGlobal("openai", "gpt-5.4", config)).rejects.toMatchObject({
      code: "PROVIDER_PROTOCOL_AUTH_CONFLICT",
    })
  } finally {
    await Auth.remove("openai")
  }
})

test("GitLab workflow models use the workflow factory under global projection", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["gitlab"],
    provider: { gitlab: { options: { apiKey: "unit" }, models: { "duo-workflow": {} } } },
  })
  const model = await Provider.getModelGlobal("gitlab", "duo-workflow", config)
  expect(model.api).toMatchObject({ protocol: "gitlab-workflow", npm: "gitlab-ai-provider" })
  const language = await Provider.getLanguageGlobal(model, config)
  expect(language).toMatchObject({ modelId: "duo-workflow", provider: expect.stringContaining("workflow") })
})

test("direct Anthropic keeps leading system prompts while OpenAI allows trailing system and gpt-6.1-terra enables native computer", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["anthropic", "openai"],
    provider: {
      anthropic: {
        options: { apiKey: "unit" },
        models: { "claude-sonnet-4-6": { reasoning: true }, "claude-opus-4-7": { reasoning: true } },
      },
      openai: {
        options: { apiKey: "unit" },
        models: {
          "gpt-6.1-terra": {
            tool_call: true,
            modalities: { input: ["text", "image"], output: ["text"] },
          },
        },
      },
    },
  })
  const sonnet = await Provider.getModelGlobal("anthropic", "claude-sonnet-4-6", config)
  const opus = await Provider.getModelGlobal("anthropic", "claude-opus-4-7", config)
  const terra = await Provider.getModelGlobal("openai", "gpt-6.1-terra", config)
  expect(protocolCapabilities(sonnet).supportsTrailingSystemMessage).toBe(false)
  expect(protocolCapabilities(opus).supportsTrailingSystemMessage).toBe(false)
  expect(protocolCapabilities(terra).supportsTrailingSystemMessage).toBe(true)
  expect(protocolCapabilities(terra).tools.nativeComputer).toBe(true)
})

test("Bedrock manual thinking variants bound budgetTokens and sdkOutputBudget preserves total output ceiling", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["amazon-bedrock"],
    provider: {
      "amazon-bedrock": {
        options: { region: "us-east-1" },
        models: {
          "anthropic.claude-sonnet-4-5-20250929-v1:0": {
            reasoning: true,
            limit: { context: 200_000, output: 16_000 },
          },
        },
      },
    },
  })
  const model = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-5-20250929-v1:0", config)
  expect(model.variants?.high).toEqual({ reasoningConfig: { type: "enabled", budgetTokens: 7_999 } })
  expect(model.variants?.max).toEqual({ reasoningConfig: { type: "enabled", budgetTokens: 15_999 } })

  const split = ProviderTransform.sdkOutputBudget(model, 64_000, {
    reasoningConfig: { type: "enabled", budgetTokens: 16_000 },
  })
  expect(split).toEqual({
    maxOutputTokens: 48_000,
    options: { reasoningConfig: { type: "enabled", budgetTokens: 16_000 } },
  })

  const clamped = ProviderTransform.sdkOutputBudget(model, 8_192, {
    reasoningConfig: { type: "enabled", budgetTokens: 16_000 },
  })
  expect(clamped).toEqual({
    maxOutputTokens: 1,
    options: { reasoningConfig: { type: "enabled", budgetTokens: 8_191 } },
  })
})

test("Gemini 3 smallOptions respects model effort capabilities and Qwen3 forced tool choice disables enable_thinking", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["google", "qwen-dash"],
    provider: {
      google: {
        options: { apiKey: "unit" },
        models: {
          "gemini-3.1-pro-preview": { reasoning: true },
          "gemini-3-flash-preview": { reasoning: true },
        },
      },
      "qwen-dash": {
        protocol: "openai-chat",
        api: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        options: { apiKey: "unit" },
        models: {
          "qwen3-32b": { reasoning: true },
        },
      },
    },
  })
  const pro = await Provider.getModelGlobal("google", "gemini-3.1-pro-preview", config)
  const flash = await Provider.getModelGlobal("google", "gemini-3-flash-preview", config)
  const qwen = await Provider.getModelGlobal("qwen-dash", "qwen3-32b", config)
  expect(ProviderTransform.smallOptions(pro)).toEqual({ thinkingConfig: { thinkingLevel: "low" } })
  expect(ProviderTransform.smallOptions(flash)).toEqual({ thinkingConfig: { thinkingLevel: "minimal" } })

  const baseOpts = ProviderTransform.options({ model: qwen, sessionID: "s1" })
  expect(baseOpts.enable_thinking).toBe(true)
  expect(
    ProviderTransform.optionsForToolRequest(qwen, baseOpts, { toolChoice: "required" }).enable_thinking,
  ).toBe(false)
  expect(
    ProviderTransform.optionsForToolRequest(qwen, baseOpts, {
      toolChoice: { type: "tool", toolName: "submit" },
    }).enable_thinking,
  ).toBe(false)
  expect(ProviderTransform.optionsForToolRequest(qwen, baseOpts, { toolChoice: "auto" }).enable_thinking).toBe(true)
})

test("Google AI Ultra projects only eligible catalog entries under both grant identities", async () => {
  for (const providerID of ["google", "google-ai-plan"]) {
    const grant = {
      type: "oauth" as const,
      access: "unit",
      refresh: "unit",
      expires: Date.now() + 600000,
      methodID: "google-ai-plan",
    }
    await Auth.set(providerID, grant)
    try {
      const config = Config.Info.parse({ enabled_providers: [providerID] })
      const model = await Provider.getModelGlobal(providerID, "gemini-flash-lite-latest", config)
      expect(model.api).toMatchObject({ protocol: "google-interactions", npm: "@ai-sdk/google" })
      const language = await Provider.getLanguageGlobal(model, config)
      expect(language).toMatchObject({ provider: expect.stringContaining("interactions") })
      expect(await Auth.get(providerID)).toEqual(grant)
    } finally {
      await Auth.remove(providerID)
    }
  }
})

test("optionsForToolRequest disables manual thinking for Moonshot, Anthropic, and Bedrock under forced tool choice while preserving adaptive mode", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["moonshotai", "anthropic", "amazon-bedrock"],
    provider: {
      moonshotai: {
        options: { apiKey: "unit" },
        models: { "kimi-k2.5": { reasoning: true } },
      },
      anthropic: {
        options: { apiKey: "unit" },
        models: { "claude-sonnet-4-5-20250929": { reasoning: true } },
      },
      "amazon-bedrock": {
        options: { apiKey: "unit" },
        models: { "anthropic.claude-sonnet-4-5-20250929-v1:0": { reasoning: true } },
      },
    },
  })
  const moonshot = await Provider.getModelGlobal("moonshotai", "kimi-k2.5", config)
  const anthropic = await Provider.getModelGlobal("anthropic", "claude-sonnet-4-5-20250929", config)
  const bedrock = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-5-20250929-v1:0", config)

  expect(
    ProviderTransform.optionsForToolRequest(
      moonshot,
      { thinking: { type: "enabled", budget_tokens: 4096 } },
      { toolChoice: "required" },
    ),
  ).toEqual({ thinking: { type: "disabled" } })
  expect(
    ProviderTransform.optionsForToolRequest(
      anthropic,
      { thinking: { type: "enabled", budgetTokens: 8000 } },
      { toolChoice: { type: "tool", toolName: "submit" } },
    ),
  ).toEqual({ thinking: { type: "disabled" } })
  expect(
    ProviderTransform.optionsForToolRequest(
      anthropic,
      { thinking: { type: "adaptive" } },
      { toolChoice: "required" },
    ),
  ).toEqual({ thinking: { type: "adaptive" } })
  expect(
    ProviderTransform.optionsForToolRequest(
      bedrock,
      { reasoningConfig: { type: "enabled", budgetTokens: 4000 } },
      { toolChoice: "required" },
    ),
  ).toEqual({ reasoningConfig: { type: "disabled" } })
  expect(
    ProviderTransform.optionsForToolRequest(
      bedrock,
      { reasoningConfig: { type: "adaptive" } },
      { toolChoice: "required" },
    ),
  ).toEqual({ reasoningConfig: { type: "adaptive" } })
})

test("applyCaching emits cache breakpoints for OpenRouter openai-compatible Claude and Amazon Bedrock Nova", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["openrouter", "amazon-bedrock"],
    provider: {
      openrouter: {
        protocol: "openai-chat",
        api: "https://openrouter.ai/api/v1",
        options: { apiKey: "unit" },
        models: { "anthropic/claude-sonnet-4.5": {} },
      },
      "amazon-bedrock": {
        options: { apiKey: "unit" },
        models: { "amazon.nova-pro-v1:0": {} },
      },
    },
  })
  const openrouterClaude = await Provider.getModelGlobal("openrouter", "anthropic/claude-sonnet-4.5", config)
  const bedrockNova = await Provider.getModelGlobal("amazon-bedrock", "amazon.nova-pro-v1:0", config)

  const sampleMessages = [
    { role: "system" as const, content: "You are helpful." },
    { role: "user" as const, content: [{ type: "text" as const, text: "Inspect quarterly revenue" }] },
  ]

  const orMsgs = await ProviderTransform.message(sampleMessages, openrouterClaude)
  expect(orMsgs[0]?.providerOptions).toMatchObject({
    openaiCompatible: { cache_control: { type: "ephemeral" } },
  })

  const novaMsgs = await ProviderTransform.message(sampleMessages, bedrockNova)
  expect(novaMsgs[0]?.providerOptions).toMatchObject({
    bedrock: { cachePoint: { type: "default" } },
  })
  expect(novaMsgs[1]?.providerOptions).toMatchObject({
    bedrock: { cachePoint: { type: "default" } },
  })
})
