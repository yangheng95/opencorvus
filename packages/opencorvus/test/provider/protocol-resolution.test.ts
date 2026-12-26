import { Auth } from "@/auth"
import { Message } from "@/session/message"
import { ProviderDiscovery } from "@/provider/discovery"
import { afterAll, expect, test, spyOn } from "bun:test"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { LanguageProtocol, transportTimeouts } from "@/provider/protocol"
import { protocolCapabilities, resolveProtocol, supportsExplicitPromptCaching } from "@/provider/protocol-resolver"
import { composeSystemPrompt } from "@/session/prompt-assembler"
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
] satisfies [string, LanguageProtocol][])("%s resolves its default endpoint", (npm, protocol) => {
  expect(resolveProtocol({ providerID: "fixture", npm }).protocol).toBe(protocol)
})

test("model, provider and endpoint declarations resolve in precedence order", () => {
  const providerID = "azure"
  const npm = "@ai-sdk/azure"
  const legacy = { useCompletionUrls: true }
  expect(resolveProtocol({ providerID, npm, ...legacy, catalogProtocol: "openai-responses" }).protocol).toBe("openai-responses")
  expect(resolveProtocol({ providerID, npm, protocol: "openai-responses", ...legacy }).protocol).toBe(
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
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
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
        fetch: Object.assign(async () => new Response("", { status: 503 }), { preconnect: fetch.preconnect }),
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
  expect(model.variants?.max).toEqual({ reasoningConfig: { type: "enabled", budgetTokens: 14_976 } })

  expect(ProviderTransform.sdkOutputBudget(model, 1, {
    reasoningConfig: { type: "enabled", budgetTokens: 1024 }, trace: true,
  })).toEqual({ maxOutputTokens: 1, options: { trace: true } })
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
    maxOutputTokens: 1_024,
    options: { reasoningConfig: { type: "enabled", budgetTokens: 7_168 } },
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

test("Wave 6 caching, volatile turn-instructions, xAI/Gemini Interactions stateless store, and Bedrock compacted reasoning replay", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["xai", "xai-alias", "google", "amazon-bedrock"],
    provider: {
      xai: {
        options: { apiKey: "unit" },
        models: { "grok-4": { reasoning: true } },
      },
      "xai-alias": {
        npm: "@ai-sdk/xai",
        protocol: "openai-responses",
        api: "https://api.x.ai/v1",
        options: { apiKey: "unit" },
        models: { "grok-4": { reasoning: true } },
      },
      google: {
        options: { apiKey: "unit" },
        models: { "gemini-flash-lite-latest": { reasoning: true, provider: { protocol: "google-interactions" } } },
      },
      "amazon-bedrock": {
        options: { apiKey: "unit" },
        models: {
          "anthropic.claude-v2": {},
          "amazon.nova-premier-v1:0": {},
          "amazon.nova-2-lite-v1:0": {},
          "anthropic.claude-sonnet-4-5-20250929-v1:0": { reasoning: true },
        },
      },
    },
  })

  // W6A-18: xAI Responses and Gemini Interactions default to stateless store: false, and aliased @ai-sdk/xai uses xai namespace
  const xai = await Provider.getModelGlobal("xai", "grok-4", config)
  const xaiAlias = await Provider.getModelGlobal("xai-alias", "grok-4", config)
  const interactions = await Provider.getModelGlobal("google", "gemini-flash-lite-latest", config)
  expect(ProviderTransform.options({ model: xai, sessionID: "s1" })).toMatchObject({ store: false })
  expect(ProviderTransform.smallOptions(xai)).toMatchObject({ store: false })
  expect(ProviderTransform.providerOptions(xaiAlias, { store: false })).toEqual({ xai: { store: false } })
  expect(ProviderTransform.options({ model: interactions, sessionID: "s1" })).toMatchObject({
    store: false,
    thinkingSummaries: "auto",
  })
  expect(ProviderTransform.smallOptions(interactions)).toEqual({ store: false, thinkingLevel: "low" })

  // W6A-07: Bedrock explicit cache eligibility excludes claude-v2 & nova-premier while admitting nova-2-lite & claude-sonnet-4.5
  const claudeV2 = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-v2", config)
  const novaPremier = await Provider.getModelGlobal("amazon-bedrock", "amazon.nova-premier-v1:0", config)
  const nova2Lite = await Provider.getModelGlobal("amazon-bedrock", "amazon.nova-2-lite-v1:0", config)
  const bedrockClaude = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-5-20250929-v1:0", config)
  expect(supportsExplicitPromptCaching(claudeV2)).toBe(false)
  expect(supportsExplicitPromptCaching(novaPremier)).toBe(false)
  expect(supportsExplicitPromptCaching(nova2Lite)).toBe(true)
  expect(supportsExplicitPromptCaching(bedrockClaude)).toBe(true)

  // W6A-06: applyCaching respects 4-breakpoint budget when messages already contain part-level cachePoint markers
  const preMarked = await ProviderTransform.message(
    [
      { role: "system", content: "Stable system" },
      { role: "system", content: "Volatile system" },
      {
        role: "user",
        content: [{ type: "text", text: "First", providerOptions: { bedrock: { cachePoint: { type: "default" } } } }],
      },
      { role: "assistant", content: [{ type: "text", text: "Reply" }] },
      { role: "user", content: [{ type: "text", text: "Latest" }] },
    ],
    bedrockClaude,
  )
  const countBedrockMarkers = (msgs: typeof preMarked) =>
    msgs.reduce((sum, msg) => {
      let n = (msg.providerOptions as { bedrock?: { cachePoint?: unknown } } | undefined)?.bedrock?.cachePoint ? 1 : 0
      if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          if ((p as { providerOptions?: { bedrock?: { cachePoint?: unknown } } }).providerOptions?.bedrock?.cachePoint) n++
        }
      }
      return sum + n
    }, 0)
  expect(countBedrockMarkers(preMarked)).toBe(4)

  // W6A-05: turn-instructions routes to volatile system[1], keeping stable system[0] byte-identical
  const fakeAgent = { id: "helper", name: "Helper", mode: "subagent", prompt: "Static core." } as never
  const sysA = await composeSystemPrompt({
    agentID: "helper",
    agent: fakeAgent,
    model: xai,
    system: ["Turn A instruction"],
    systemLabels: ["turn-instructions"],
    runtimeSystemMode: "complete",
  })
  const sysB = await composeSystemPrompt({
    agentID: "helper",
    agent: fakeAgent,
    model: xai,
    system: ["Turn B instruction"],
    systemLabels: ["turn-instructions"],
    runtimeSystemMode: "complete",
  })
  expect(sysA[0]).toBe(sysB[0])
  expect(sysA[1]).toBe("Turn A instruction")
  expect(sysB[1]).toBe("Turn B instruction")

  // W6A-03: Bedrock omits pre-compaction signed reasoning after checkpoint while preserving post-compaction reasoning
  const bedrockBase = {
    sessionID: "ses_c",
    providerID: bedrockClaude.providerID,
    modelID: bedrockClaude.id,
    protocol: bedrockClaude.api.protocol,
    agent: "coding",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const projected = await Message.toModelMessages(
    [
      {
        info: { id: "msg_01", sessionID: "ses_c", role: "user", time: { created: 10 }, agent: "coding", model: { providerID: bedrockClaude.providerID, modelID: bedrockClaude.id } } as never,
        parts: [{ id: "p_01", sessionID: "ses_c", messageID: "msg_01", type: "text", text: "Anchor" }],
      },
      {
        info: { ...bedrockBase, id: "msg_03_sum", role: "assistant", parentID: "msg_01", summary: true, finish: "stop", time: { created: 30, completed: 31 } } as never,
        parts: [{ id: "p_03", sessionID: "ses_c", messageID: "msg_03_sum", type: "text", text: "Compacted summary" }],
      },
      {
        info: { ...bedrockBase, id: "msg_02_old", role: "assistant", parentID: "msg_01", finish: "stop", time: { created: 20, completed: 21 } } as never,
        parts: [
          { id: "p_02r", sessionID: "ses_c", messageID: "msg_02_old", type: "reasoning", text: "old thought", metadata: { bedrock: { signature: "sig_old" } }, time: { start: 20, end: 21 } },
          { id: "p_02t", sessionID: "ses_c", messageID: "msg_02_old", type: "text", text: "Retained tail text" },
        ],
      },
      {
        info: { id: "msg_04", sessionID: "ses_c", role: "user", time: { created: 40 }, agent: "coding", model: { providerID: bedrockClaude.providerID, modelID: bedrockClaude.id } } as never,
        parts: [{ id: "p_04", sessionID: "ses_c", messageID: "msg_04", type: "text", text: "Next question" }],
      },
      {
        info: { ...bedrockBase, id: "msg_05_new", role: "assistant", parentID: "msg_04", finish: "stop", time: { created: 50, completed: 51 } } as never,
        parts: [
          { id: "p_05r", sessionID: "ses_c", messageID: "msg_05_new", type: "reasoning", text: "new thought", metadata: { bedrock: { signature: "sig_new" } }, time: { start: 50, end: 51 } },
          { id: "p_05t", sessionID: "ses_c", messageID: "msg_05_new", type: "text", text: "Fresh post-compaction answer" },
        ],
      },
    ],
    bedrockClaude,
  )
  const assistantParts = projected
    .filter((m) => m.role === "assistant")
    .map((m) => (Array.isArray(m.content) ? m.content.map((p) => p.type) : []))
  // [summary, retained pre-compaction turn (no stale reasoning), fresh post-compaction turn (keeps reasoning)]
  expect(assistantParts).toEqual([["text"], ["text"], ["reasoning", "text"]])
})

test("maxOutputTokens honors explicit config limit.output, caps catalog limits, and omits undeclared non-Anthropic output limits", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["custom-gw", "custom-claude"],
    provider: {
      "custom-gw": {
        protocol: "openai-chat",
        api: "https://gateway.example/v1",
        options: { apiKey: "unit" },
        models: {
          "astra-128k": {
            name: "Astra 128K",
            tool_call: true,
            limit: { context: 1_050_000, output: 128_000 },
          },
          "astra-context-only": {
            name: "Astra Context Only",
            tool_call: true,
            limit: { context: 1_050_000 },
          },
          "astra-undeclared": {
            name: "Astra Undeclared",
            tool_call: true,
          },
        },
      },
      "custom-claude": {
        protocol: "anthropic-messages",
        api: "https://anthropic-proxy.example/v1",
        options: { apiKey: "unit" },
        models: {
          "claude-undeclared": {
            name: "Claude Undeclared",
            tool_call: true,
          },
        },
      },
    },
  })
  const explicit128k = await Provider.getModelGlobal("custom-gw", "astra-128k", config)
  const contextOnly = await Provider.getModelGlobal("custom-gw", "astra-context-only", config)
  const undeclaredOpenAI = await Provider.getModelGlobal("custom-gw", "astra-undeclared", config)
  const undeclaredAnthropic = await Provider.getModelGlobal("custom-claude", "claude-undeclared", config)

  const kimi = { ...undeclaredAnthropic,
    capabilities: { ...undeclaredAnthropic.capabilities, reasoning: true },
    api: { ...undeclaredAnthropic.api, id: "kimi-k2.5" } }
  expect(ProviderTransform.options({ model: kimi, sessionID: "kimi" }).thinking)
    .toEqual({ type: "enabled", budgetTokens: 16_000 })
  expect(ProviderTransform.variants({ ...kimi, id: "claude-3-7-sonnet", api: { ...kimi.api, id: "claude-3-7-sonnet" } }))
    .toMatchObject({ high: { thinking: { budgetTokens: 16_000 } }, max: { thinking: { budgetTokens: 31_999 } } })

  // Explicit user-configured limit.output is preserved without being silently truncated to 64,000.
  expect(ProviderTransform.maxOutputTokens(explicit128k, config)).toBe(128_000)
  // Catalog-only models without explicit config override remain capped at OUTPUT_TOKEN_MAX.
  expect(ProviderTransform.maxOutputTokens(explicit128k)).toBe(ProviderTransform.OUTPUT_TOKEN_MAX)
  // Undeclared output limits omit max_tokens for OpenAI-compatible/Google protocols, while keeping Anthropic fallback.
  expect(ProviderTransform.maxOutputTokens(contextOnly, config)).toBeUndefined()
  expect(ProviderTransform.maxOutputTokens(undeclaredOpenAI, config)).toBeUndefined()
  expect(ProviderTransform.maxOutputTokens(undeclaredAnthropic, config)).toBe(ProviderTransform.OUTPUT_TOKEN_MAX)
})
