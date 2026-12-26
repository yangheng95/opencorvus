import { ContextBudget } from "@/session/context-budget"
import { Plugin } from "@/plugin"
import { globalStateFor } from "@/provider/provider-state"
import { Auth } from "@/auth"
import { discoverProviderModels } from "@/provider/operations"
import { DigitalOceanAuthPlugin } from "@/plugin/digitalocean"
import { afterAll, expect, spyOn, test } from "bun:test"
import { gunzipSync, gzipSync } from "node:zlib"
import { createGoogleGenerativeAI } from "@ai-sdk/google"
import { streamText, type ModelMessage } from "ai"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { ProviderLLM } from "@/provider/llm"
import { ProviderTransform } from "@/provider/transform"
import { prepareProviderRequest } from "@/provider/provider-fetch"
import { type LanguageProtocol, type ProviderTransportOptions } from "@/provider/protocol"
import { isResponses } from "@/provider/protocol-resolver"
import { GoogleAIPlanAuthPlugin, classifyPlanResponse } from "@/plugin/google-ai-plan"
import { CopilotAuthPlugin } from "@/plugin/github-copilot/copilot"
import { SnowflakeCortexAuthPlugin } from "@/plugin/snowflake-cortex"
import { LiteLLMAuthPlugin } from "@/plugin/litellm"
import { CodexAuthPlugin } from "@/plugin/openai/codex"
import { XaiAuthPlugin } from "@/plugin/xai"
import { bindProviderRequestContext } from "@/util/provider-response-observation"
import { resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

function events(frames: unknown[]) {
  return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  })
}

function reply(protocol: LanguageProtocol) {
  if (protocol === "openai-chat")
    return events([
      {
        id: "chat",
        object: "chat.completion.chunk",
        created: 1,
        model: "wire",
        choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      },
    ])
  if (protocol === "google-gemini")
    return events([
      {
        candidates: [{ index: 0, content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1, totalTokenCount: 3 },
      },
    ])
  if (protocol === "anthropic-messages")
    return events([
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          model: "wire",
          role: "assistant",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ])
  const item = {
    type: "message",
    role: "assistant",
    id: "msg_1",
    status: "completed",
    content: [{ type: "output_text", text: "OK", annotations: [] }],
  }
  const response = {
    object: "response",
    id: "resp_1",
    created_at: 1,
    model: "wire",
    output: [item],
    usage: {
      input_tokens: 2,
      output_tokens: 1,
      total_tokens: 3,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  }
  return events([
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "OK" },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, status: "completed" } },
  ])
}

const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
type Capture = { url: URL; headers: Headers; body: {
  stream: boolean
  messages: { reasoning_content?: string; content: { content: unknown[] }[] }[]
  input: { role: string; type: string; output: unknown }[]
  stream_options: { include_usage: boolean }
  contents: { parts: { functionResponse: { parts: { inlineData: { data: string } }[] } }[] }[]
  generationConfig: { thinkingConfig: unknown }
} }

async function wire(
  protocol: LanguageProtocol,
  npm: string,
  options: ProviderTransportOptions & Record<string, unknown> = {},
  providerID = "wire",
  modelID = "gpt-5.4",
) {
  const requests: Capture[] = []
  const api = providerID === "deepseek" ? "https://api.deepseek.com/v1" : "https://wire.invalid/v1"
  const config = Config.Info.parse({
    enabled_providers: [providerID],
    provider: {
      [providerID]: {
        protocol,
        npm,
        api,
        options: {
          apiKey: "unit",
          ...options,
          fetch: async (url: URL | string, init: RequestInit) => {
            const headers = new Headers(init.headers)
            const bytes = init.body as Uint8Array
            const encoding = headers.get("content-encoding")
            const raw =
              encoding === "gzip" ? gunzipSync(bytes) : encoding === "zstd" ? Bun.zstdDecompressSync(bytes) : bytes
            const body = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw))
            requests.push({ url: new URL(url), headers, body })
            return reply(protocol)
          },
        },
        models: {
          [modelID]: {
            reasoning: true,
            interleaved: providerID === "deepseek" ? true : undefined,
            headers: { "X-Route": "model", AUTHORIZATION: "untrusted" },
            limit: { context: 100000, output: 32000 },
            modalities: { input: ["text", "image"], output: ["text"] },
          },
        },
      },
    },
  })
  const model = await Provider.getModelGlobal(providerID, modelID, config)
  const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
  const media = ProviderTransform.toolResultAttachmentTransport(model, "image/png")
  const messages: ModelMessage[] = [
    { role: "user", content: "Inspect" },
    {
      role: "assistant",
      content: [
        ...(providerID === "deepseek" ? [{ type: "reasoning" as const, text: "Look closer" }] : []),
        {
          type: "tool-call",
          toolName: "look",
          toolCallId: "call_1",
          input: {},
          ...(protocol === "google-gemini" ? { providerOptions: { google: { thoughtSignature: "fixture_sig" } } } : {}),
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "look",
          toolCallId: "call_1",
          output:
            media.contentType === "image-data"
              ? {
                  type: "content",
                  value: [
                    { type: "text", text: "snapshot" },
                    { type: "file", mediaType: "image/png", data: { type: "data", data: image } },
                  ],
                }
              : { type: "text", value: "image reference" },
        },
      ],
    },
  ]
  const stream = streamText({
    model: ProviderLLM.wrapModel(language, model),
    messages,
    maxRetries: 0,
    providerOptions: ProviderTransform.providerOptions(
      model,
      ProviderTransform.options({ model, sessionID: "thread" }),
    ),
  })
  let text = ""
  for await (const part of stream.fullStream) {
    if (part.type === "error") throw part.error
    if (part.type === "text-delta") text += part.text
  }
  expect(text).toBe("OK")
  expect(requests.length).toBe(1)
  return { ...requests[0], model }
}

test.each(["none", "gzip", "zstd"] as const)(
  "Chat uses the declared %s encoding with protected body and headers",
  async (encoding) => {
    const { url, headers, body } = await wire("openai-chat", "@ai-sdk/openai", {
      encoding,
      headers: { "x-route": "provider", "X-Trace": "ok", authorization: "ignored" },
      body: {
        model: "invalid",
        messages: [],
        stream: false,
        tools: [],
        stream_options: { include_usage: false },
        metadata: { group: "test" },
      },
    })
    expect(url.pathname).toBe("/v1/chat/completions")
    expect(headers.get("authorization")).toBe("Bearer unit")
    expect(headers.get("x-route")).toBe("model")
    expect(headers.get("x-trace")).toBe("ok")
    expect(headers.get("content-encoding") ?? "none").toBe(encoding)
    expect(body).toMatchObject({ stream: true, model: "gpt-5.4", metadata: { group: "test" } })
    expect(body.messages.at(-1)).toMatchObject({ role: "tool", content: "image reference" })
  },
)

test.each(["@ai-sdk/openai", "@ai-sdk/xai", "@ai-sdk/azure"])("%s Responses transports a typed image", async (npm) => {
  const { url, body, model } = await wire(
    "openai-responses",
    npm,
    {},
    "wire",
    npm === "@ai-sdk/xai" ? "grok-4" : "gpt-5.4",
  )
  expect(isResponses(model.api.protocol)).toBe(true)
  expect(url.pathname.endsWith("/responses")).toBe(true)
  expect(body.stream).toBe(true)
  expect(body.input.find((item) => item.type === "function_call_output")?.output).toContainEqual(
    expect.objectContaining({ type: "input_image", image_url: `data:image/png;base64,${image}` }),
  )
})

test("anonymous Responses preserves encrypted reasoning and overlays nested options", async () => {
  const before = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = "fixture-official"
  try {
    const { url, headers, body, model } = await wire("open-responses", "@ai-sdk/openai-compatible", {
      apiKey: undefined,
      body: { reasoning: { summary: "detailed" }, store: true, input: [] },
    })
    expect(headers.get("authorization") ?? "anonymous").toBe("anonymous")
    expect(url.href).toBe("https://wire.invalid/v1/responses")
    expect(body).toMatchObject({
      stream: true,
      store: false,
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "medium", summary: "detailed" },
    })
    expect(body.input[0].role).toBe("user")
    expect(() => prepareProviderRequest(model, { method: "POST", body: "{}" }, { encoding: "br" as never })).toThrow(
      expect.objectContaining({ code: "unsupported_request_encoding" }),
    )
  } finally {
    if (before === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = before
  }
})

test("DeepSeek Flash replays reasoning and multipart images", async () => {
  const { body, url } = await wire("openai-chat", "@ai-sdk/openai-compatible", {}, "deepseek", "deepseek-flash")
  expect(url.href).toBe("https://api.deepseek.com/v1/chat/completions")
  expect(body.messages[1].reasoning_content).toBe("Look closer")
  expect(body.messages[2].content[1]).toMatchObject({
    type: "image_url",
    image_url: { url: `data:image/png;base64,${image}` },
  })
  expect(body.stream_options.include_usage).toBe(true)
})

test("Messages uses Bearer authentication, adaptive thinking and native image blocks", async () => {
  const { url, headers, body } = await wire(
    "anthropic-messages",
    "@ai-sdk/anthropic",
    { apiKey: undefined, authToken: "unit-bearer" },
    "wire",
    "claude-opus-4-7",
  )
  expect(url.pathname).toBe("/v1/messages")
  expect(headers.get("authorization")).toBe("Bearer unit-bearer")
  expect(body).toMatchObject({ stream: true, thinking: { type: "adaptive" } })
  expect(body.messages.at(-1)?.content[0].content[1]).toMatchObject({ type: "image", source: { data: image } })
})

test("Gemini uses a streaming function response with native inline media", async () => {
  const { url, body, headers } = await wire("google-gemini", "@ai-sdk/google", {}, "wire", "gemini-3-flash-preview")
  expect(url.pathname).toBe("/v1/models/gemini-3-flash-preview:streamGenerateContent")
  expect(headers.get("x-goog-api-key")).toBe("unit")
  expect(body.contents.at(-1)?.parts[0].functionResponse.parts[0].inlineData.data).toBe(image)
  expect(body.generationConfig.thinkingConfig).toMatchObject({ includeThoughts: true, thinkingLevel: "high" })
})

test("Google AI Ultra targets per-user quota and classifies quota, entitlement and bursts", async () => {
  const credential = { type: "oauth" as const, access: "unit", expires: Date.now() + 900000, refresh: "unit" }
  const hooks = await GoogleAIPlanAuthPlugin({} as never)
  const options = await hooks.auth!.loader!(async () => credential, {} as never)
  const captures: unknown[] = []
  using network = spyOn(globalThis, "fetch").mockImplementation((async (url, init) => {
    captures.push({
      url: String(url),
      auth: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body)),
    })
    return events([
      { event_type: "interaction.created", interaction: { id: "i1", status: "in_progress" } },
      { event_type: "step.start", index: 0, step: { type: "model_output" } },
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "OK" } },
      { event_type: "step.stop", index: 0 },
      { event_type: "interaction.completed", interaction: { id: "i1", status: "completed" } },
    ])
  }) as typeof fetch)
  const model = createGoogleGenerativeAI(options).interactions("gemini-flash-lite-latest")
  const stream = streamText({ model, prompt: "Inspect", maxRetries: 0 })
  expect(await stream.text).toBe("OK")
  expect(captures).toMatchObject([
    {
      url: "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota",
      auth: "Bearer unit",
      body: { model: "gemini-flash-lite-latest", stream: true },
    },
  ])
  for (const [status, code] of [
    [402, "quota_exhausted"],
    [403, "subscription_ineligible"],
    [429, "rate_limit"],
  ] as const) {
    const response = await classifyPlanResponse(Response.json({ error: { message: "request denied" } }, { status }))
    expect(await response.json()).toMatchObject({ error: { code } })
  }
})

test("Copilot binds physical initiator, session affinity and tool vision", async () => {
  const hook = await CopilotAuthPlugin({} as never)
  const options = await hook.auth!.loader!(async () => ({ type: "api", key: "unit" }), {} as never)
  using network = spyOn(globalThis, "fetch").mockImplementation((async (_, init) =>
    Response.json(Object.fromEntries(new Headers(init?.headers)))) as typeof fetch)
  for (const kind of [
    "conversation-agent",
    "conversation-subagent",
    "conversation-compaction",
    "conversation-background",
  ] as const) {
    const init = {
      body: JSON.stringify({ input: [{ type: "function_call_output", output: [{ type: "input_image" }] }] }),
    }
    bindProviderRequestContext(init, {
      origin: "agent",
      sessionID: "child",
      affinity: "parent",
      interaction: kind,
      streamRequest: {
        agentID: "agent",
        requestID: "request",
        providerID: "github-copilot",
        modelID: "one",
        apiModelID: "one",
      },
    })
    const response = await (options.fetch as typeof fetch)("https://copilot.invalid/responses", init)
    expect(await response.json()).toMatchObject({
      "x-initiator": "agent",
      "x-interaction-id": "parent",
      "x-interaction-type": kind,
      "copilot-vision-request": "true",
    })
  }
})

test.each(["headers", "chunks"] as const)("the %s deadline ends the correct physical phase", async (phase) => {
  const config = Config.Info.parse({
    enabled_providers: ["deadline"],
    provider: {
      deadline: {
        protocol: "openai-chat",
        api: "https://deadline.invalid/v1",
        models: { fixture: {} },
        options: {
          headerTimeout: phase === "headers" ? 40 : 1000,
          chunkTimeout: 40,
          fetch: async (_: unknown, init: RequestInit) => {
            if (phase === "headers")
              return new Promise<Response>((_, reject) => {
                init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true })
              })
            return new Response(
              new ReadableStream({
                start(c) {
                  c.enqueue(new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"start"}}]}\n\n'))
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            )
          },
        },
      },
    },
  })
  const model = await Provider.getModelGlobal("deadline", "fixture", config)
  const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
  if (typeof language === "string" || language.specificationVersion !== "v4") throw new Error("Requires V4")
  const run = async () => {
    const { stream } = await language.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "ready" }] }],
    })
    for await (const part of stream) if (part.type === "error") throw part.error
  }
  await expect(run()).rejects.toMatchObject({
    name: "AbortError",
    message: `stream idle > 40ms (provider:deadline${phase === "headers" ? ":headers" : ""})`,
  })
})

test("saved Anthropic token and key discovery use the matching authorization mechanism", async () => {
  const api = "https://anthropic.invalid/v1"
  const headers: Headers[] = []
  const config = Config.Info.parse({
    enabled_providers: ["anthropic"],
    provider: {
      anthropic: {
        api,
        options: {
          fetch: async (_: string, init: RequestInit) => {
            headers.push(new Headers(init.headers))
            return Response.json({ data: [{ id: "one" }] })
          },
        },
      },
    },
  })
  try {
    for (const authMethod of ["bearer", "x-api-key"]) {
      await Auth.set("anthropic", { type: "api", key: "unit", metadata: { authMethod } })
      const result = await discoverProviderModels(
        { api, providerID: "anthropic", protocol: "anthropic-messages" },
        { global: true, config: async () => config },
      )
      expect(result.body).toMatchObject({ ok: true, models: ["one"] })
    }
    expect(headers[0].get("authorization")).toBe("Bearer unit")
    expect(headers[1].get("x-api-key")).toBe("unit")
  } finally {
    await Auth.remove("anthropic")
  }
})

test("DigitalOcean cached inference routers declare the chat protocol", async () => {
  const plugin = await DigitalOceanAuthPlugin({} as never)
  const routers = JSON.stringify([{ name: "example", uuid: "one", description: "Example router" }])
  const models = await plugin.provider!.models!({ models: {} } as never, {
    auth: { type: "api", key: "unit", metadata: { routers } },
  } as never)
  expect(models["router:example"]?.api).toMatchObject({
    id: "router:example", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat",
  })
})

test("DigitalOcean revocation uses the implicit grant for current and previously saved credentials", async () => {
  const plugin = await DigitalOceanAuthPlugin({} as never)
  const receipts: string[] = []
  using network = spyOn(globalThis, "fetch").mockImplementation((async (url, init) => {
    receipts.push(`${url} ${new Headers(init?.headers).get("authorization")} ${init?.body}`)
    return Response.json({})
  }) as typeof fetch)
  await plugin.auth!.revoke!({ type: "oauth", access: "current", refresh: "", expires: 1 })
  await plugin.auth!.revoke!({ type: "api", key: "prior", metadata: { oauth_access: "prior" } })
  expect(receipts).toEqual(
    ["current", "prior"].map((name) => `https://cloud.digitalocean.com/v1/oauth/revoke Bearer ${name} token=${name}`),
  )
})

test("Cloudflare sends gateway metadata through the shared streaming transport", async () => {
  const { url, headers, body } = await wire(
    "openai-chat",
    "@ai-sdk/openai-compatible",
    { accountId: "account", gatewayId: "gateway", metadata: { team: "unit" }, cacheTtl: 60 },
    "cloudflare-ai-gateway",
    "openai/gpt-5.4",
  )
  expect(url.href).toBe("https://gateway.ai.cloudflare.com/v1/account/gateway/compat/chat/completions")
  expect(headers.get("cf-aig-metadata")).toBe('{"team":"unit"}')
  expect(headers.get("cf-aig-cache-ttl")).toBe("60")
  expect(body.stream).toBe(true)
})

test("Copilot account endpoints survive provider-level base URL settings on the physical SDK streams", async () => {
  const root = "https://copilot.invalid"
  const providerID = "github-copilot"
  const paths = ["/v1/messages", "/responses", "/chat/completions"]
  const protocols: LanguageProtocol[] = ["anthropic-messages", "open-responses", "openai-chat"]
  const data = paths.map((path, i) => ({
    id: `unit-${i}`,
    name: "fixture",
    version: "one",
    model_picker_enabled: true,
    supported_endpoints: [path],
    capabilities: {
      family: "unit",
      limits: { max_output_tokens: 4096, max_prompt_tokens: 9000 },
      supports: { tool_calls: true, streaming: true },
    },
  }))
  const requests: unknown[] = []
  using network = spyOn(globalThis, "fetch").mockImplementation((async (url, init) => {
    if (String(url) === root + "/models") return Response.json({ data })
    const body = JSON.parse(String(init?.body))
    requests.push({ url: String(url), stream: body.stream, initiator: new Headers(init?.headers).get("x-initiator") })
    return reply(protocols[Number(body.model.slice(-1))])
  }) as typeof fetch)
  await Auth.set(providerID, {
    type: "oauth",
    access: "unit",
    refresh: "unit",
    expires: 0,
    metadata: { apiEndpoint: root },
  })
  try {
    const config = Config.Info.parse({
      enabled_providers: [providerID],
      provider: { [providerID]: { options: { baseURL: root } } },
    })
    for (const item of data) {
      const model = await Provider.getModelGlobal(providerID, item.id, config)
      const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
      const stream = streamText({ model: ProviderLLM.wrapModel(language, model), prompt: "Check", maxRetries: 0 })
      expect(await stream.text).toBe("OK")
    }
    expect(requests).toEqual(paths.map((path) => ({ url: root + path, stream: true, initiator: "agent" })))
  } finally {
    await Auth.remove(providerID)
  }
})

test.each(["gzip", "zstd"] as const)(
  "Copilot detects vision payloads through %s compressed request bodies",
  async (encoding) => {
    const hook = await CopilotAuthPlugin({} as never)
    const options = await hook.auth!.loader!(async () => ({ type: "api", key: "unit" }), {} as never)
    using network = spyOn(globalThis, "fetch").mockImplementation((async (_, init) =>
      Response.json(Object.fromEntries(new Headers(init?.headers)))) as typeof fetch)
    const raw = JSON.stringify({ input: [{ type: "function_call_output", output: [{ type: "input_image" }] }] })
    const body = encoding === "gzip" ? gzipSync(raw) : Bun.zstdCompressSync(raw)
    const init: RequestInit = {
      method: "POST",
      headers: { "content-encoding": encoding, "content-type": "application/json" },
      body,
    }
    bindProviderRequestContext(init, { origin: "agent" })
    const response = await (options.fetch as typeof fetch)("https://copilot.invalid/responses", init)
    expect(await response.json()).toMatchObject({
      "content-encoding": encoding,
      "copilot-vision-request": "true",
      "x-initiator": "agent",
    })
  },
)

test("OAuth plugin loaders and fetches report explicit domain errors when credentials are missing", async () => {
  const missing = async () => undefined as never
  const codex = await CodexAuthPlugin({} as never)
  const xai = await XaiAuthPlugin({} as never)
  const snowflake = await SnowflakeCortexAuthPlugin({} as never)
  const digitalocean = await DigitalOceanAuthPlugin({} as never)
  const copilot = await CopilotAuthPlugin({} as never)
  const google = await GoogleAIPlanAuthPlugin({} as never)
  const litellm = await LiteLLMAuthPlugin({} as never)

  expect(await codex.auth!.loader!(missing, {} as never)).toEqual({})
  expect(await xai.auth!.loader!(missing, {} as never)).toEqual({})
  expect(await snowflake.auth!.loader!(missing, {} as never)).toEqual({})
  expect(await digitalocean.auth!.loader!(missing, {} as never)).toEqual({})
  await expect(copilot.auth!.loader!(missing, {} as never)).rejects.toThrow("Copilot requires an API key or OAuth grant")

  const oauthCred = { type: "oauth" as const, access: "unit", refresh: "unit", expires: Date.now() + 900_000 }
  for (const [plugin, expected] of [
    [google, "Google OAuth credential was removed during a request"],
    [xai, "xAI OAuth credential was removed during a request"],
    [snowflake, "Snowflake OAuth credential was removed during a request"],
    [litellm, "LiteLLM OAuth credential was removed during a request"],
  ] as const) {
    let active: typeof oauthCred | undefined = oauthCred
    const loaded = await plugin.auth!.loader!(async () => active as never, {} as never)
    active = undefined
    await expect((loaded.fetch as typeof fetch)("https://example.invalid/v1/responses", {})).rejects.toThrow(expected)
  }
})

test("provider stream releases header phase and honors caller abort during body streaming", async () => {
  const controller = new AbortController()
  const config = Config.Info.parse({
    enabled_providers: ["cancel-body"],
    provider: {
      "cancel-body": {
        protocol: "openai-chat",
        api: "https://cancel-body.invalid/v1",
        models: { fixture: {} },
        options: {
          headerTimeout: 5_000,
          chunkTimeout: 5_000,
          fetch: async () =>
            new Response(
              new ReadableStream({
                start(streamController) {
                  streamController.enqueue(
                    new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"hello"}}]}\n\n'),
                  )
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        },
      },
    },
  })
  const model = await Provider.getModelGlobal("cancel-body", "fixture", config)
  const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
  if (typeof language === "string" || language.specificationVersion !== "v4") throw new Error("Requires V4")
  const { stream } = await language.doStream({
    abortSignal: controller.signal,
    prompt: [{ role: "user", content: [{ type: "text", text: "stream" }] }],
  })
  const reader = stream.getReader()
  const first = await reader.read()
  expect(first.done).toBe(false)
  const reason = new DOMException("caller aborted mid-body", "AbortError")
  controller.abort(reason)
  let caught: unknown
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
    }
  } catch (error) {
    caught = error
  }
  expect(caught).toBe(reason)
})

test("Anthropic message normalization preserves signed empty reasoning and redacted thinking blocks", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["anthropic"],
    provider: {
      anthropic: {
        options: { apiKey: "unit" },
        models: { "claude-sonnet-4-6": { reasoning: true } },
      },
    },
  })
  const model = await Provider.getModelGlobal("anthropic", "claude-sonnet-4-6", config)
  const out = await ProviderTransform.message(
    [
      { role: "user", content: "Run tool" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "", providerOptions: { anthropic: { signature: "sig_empty_text" } } },
          { type: "reasoning", text: "", providerOptions: { anthropic: { redactedData: "redacted_blob" } } },
          { type: "reasoning", text: "" },
          { type: "tool-call", toolName: "ping", toolCallId: "call_1", input: {} },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolName: "ping", toolCallId: "call_1", output: { type: "text", value: "ok" } }],
      },
    ],
    model,
  )
  const assistant = out.find((m) => m.role === "assistant")
  expect(Array.isArray(assistant?.content)).toBe(true)
  expect(assistant?.content).toEqual([
    { type: "reasoning", text: "", providerOptions: { anthropic: { signature: "sig_empty_text" } } },
    { type: "reasoning", text: "", providerOptions: { anthropic: { redactedData: "redacted_blob" } } },
    { type: "tool-call", toolName: "ping", toolCallId: "call_1", input: {} },
  ])
})

test("Bedrock SigV4 rejects post-sign request compression and body overlays with typed error", async () => {
  for (const transport of [{ encoding: "gzip" as const }, { body: { extra: true } }]) {
    const config = Config.Info.parse({
      enabled_providers: ["amazon-bedrock"],
      provider: {
        "amazon-bedrock": {
          options: { region: "us-east-1", ...transport },
          models: { "anthropic.claude-sonnet-4-5-20250929-v1:0": {} },
        },
      },
    })
    const model = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-5-20250929-v1:0", config)
    await expect(Provider.getLanguageGlobal(model, config, { origin: "agent" })).rejects.toMatchObject({
      code: "PROVIDER_PROTOCOL_UNSUPPORTED",
    })
  }
})

test("Copilot and Snowflake OAuth fetch reject account endpoint switches during a request", async () => {
  const copilotPlugin = await CopilotAuthPlugin({} as never)
  let copilotAuth: Record<string, unknown> = {
    type: "oauth",
    access: "tok_a",
    refresh: "tok_a",
    expires: 0,
    metadata: { apiEndpoint: "https://api.enterprise-a.invalid" },
  }
  const copilotLoader = await copilotPlugin.auth!.loader!(async () => copilotAuth as never, {} as never)
  if (typeof copilotLoader.fetch !== "function") throw new Error("Expected copilotLoader to provide a fetch hook")
  copilotAuth = {
    type: "oauth",
    access: "tok_b",
    refresh: "tok_b",
    expires: 0,
    metadata: { apiEndpoint: "https://api.enterprise-b.invalid" },
  }
  const init: RequestInit = { method: "POST", body: "{}" }
  bindProviderRequestContext(init, { origin: "agent" })
  await expect(copilotLoader.fetch("https://api.enterprise-a.invalid/responses", init)).rejects.toThrow(
    "GitHub Copilot account endpoint changed during a request",
  )

  const snowflakePlugin = await SnowflakeCortexAuthPlugin({} as never)
  let snowflakeAuth: Record<string, unknown> = {
    type: "oauth",
    access: "sf_a",
    refresh: "sf_a",
    expires: Date.now() + 600_000,
    accountId: "org-acct-a",
  }
  const snowflakeLoader = await snowflakePlugin.auth!.loader!(async () => snowflakeAuth as never, {} as never)
  if (typeof snowflakeLoader.fetch !== "function") throw new Error("Expected snowflakeLoader to provide a fetch hook")
  snowflakeAuth = { ...snowflakeAuth, accountId: "org-acct-b", access: "sf_b" }
  await expect(
    snowflakeLoader.fetch("https://org-acct-a.snowflakecomputing.com/api/v2/cortex/v1/chat/completions", {
      method: "POST",
    }),
  ).rejects.toThrow("Snowflake OAuth account changed during a request")

  snowflakeAuth = { ...snowflakeAuth, accountId: "org-acct-a", access: "sf_a" }
  await expect(
    snowflakeLoader.fetch("https://org-acct-other.snowflakecomputing.com/api/v2/cortex/v1/chat/completions", {
      method: "POST",
    }),
  ).rejects.toThrow("Snowflake request endpoint does not match the authorized account")
})

test("HTTP error bodies in streaming and model discovery pass through structured JSON redaction", async () => {
  const errorPayload = JSON.stringify({
    error: {
      message: "invalid credentials",
      headers: { Authorization: "Bearer SECRET_BEARER_VALUE" },
      nested: { private_key: "-----BEGIN PRIVATE KEY-----\nSECRET_PEM\n-----END PRIVATE KEY-----" },
    },
  })
  const config = Config.Info.parse({
    enabled_providers: ["redact-wire"],
    provider: {
      "redact-wire": {
        protocol: "openai-chat",
        api: "https://redact.invalid/v1",
        options: {
          apiKey: "unit",
          fetch: async () => new Response(errorPayload, { status: 401, headers: { "Content-Type": "application/json" } }),
        },
        models: { m: {} },
      },
    },
  })
  const model = await Provider.getModelGlobal("redact-wire", "m", config)
  const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
  if (typeof language === "string" || language.specificationVersion !== "v4") throw new Error("Requires V4")
  await expect(
    language.doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
  ).rejects.toMatchObject({
    statusCode: 401,
    responseBody: JSON.stringify({
      error: {
        message: "invalid credentials",
        headers: { Authorization: "<redacted>" },
        nested: { private_key: "<redacted>" },
      },
    }),
  })

  const discovery = await discoverProviderModels(
    { api: "https://redact.invalid/v1", providerID: "redact-wire" },
    { config: async () => config, global: true },
  )
  expect(discovery.body.ok).toBe(false)
  expect(discovery.body.error).toContain('"Authorization":"<redacted>"')
  expect(discovery.body.error).toContain('"private_key":"<redacted>"')
})

test("prepareProviderRequest protects store from body overlays and preserves xAI response item IDs", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["openai", "xai"],
    provider: {
      openai: {
        options: { apiKey: "unit" },
        models: { "gpt-5.4": {} },
      },
      xai: {
        options: { apiKey: "unit" },
        models: { "grok-4": {} },
      },
    },
  })
  const openaiModel = await Provider.getModelGlobal("openai", "gpt-5.4", config)
  const openaiInit: BunFetchRequestInit = {
    method: "POST",
    body: JSON.stringify({ model: "gpt-5.4", store: false, input: [{ type: "message", id: "msg_1", role: "user", content: "hi" }] }),
  }
  prepareProviderRequest(openaiModel, openaiInit, { body: { store: true, user: "trace-id" } })
  expect(JSON.parse(String(openaiInit.body))).toEqual({
    model: "gpt-5.4",
    store: false,
    user: "trace-id",
    input: [{ type: "message", role: "user", content: "hi" }],
  })

  const xaiModel = await Provider.getModelGlobal("xai", "grok-4", config)
  const xaiInit: BunFetchRequestInit = {
    method: "POST",
    body: JSON.stringify({ model: "grok-4", input: [{ type: "message", id: "xai_msg_1", role: "user", content: "hi" }] }),
  }
  prepareProviderRequest(xaiModel, xaiInit, {})
  expect(JSON.parse(String(xaiInit.body))).toEqual({
    model: "grok-4",
    input: [{ type: "message", id: "xai_msg_1", role: "user", content: "hi" }],
  })
})

test("LiteLLM OAuth fetch enforces authorized endpoint and resource binding across requests", async () => {
  let currentAuth = {
    type: "oauth" as const,
    access: "litellm_access_a",
    refresh: "litellm_refresh_a",
    expires: Date.now() + 60_000,
    metadata: {
      baseURL: "https://proxy-a.invalid/litellm",
      clientID: "client-a",
      tokenEndpoint: "https://proxy-a.invalid/litellm/token",
      revocationEndpoint: "https://proxy-a.invalid/litellm/revoke",
      resource: "https://proxy-a.invalid/litellm",
    },
  }
  const hook = await LiteLLMAuthPlugin({
    credentials: {
      refresh: async () => currentAuth,
    },
  } as never)
  const loader = await hook.auth!.loader!(async () => currentAuth, {} as never)
  if (typeof loader.fetch !== "function") throw new Error("Expected loader to provide a fetch hook")
  expect(loader.baseURL).toBe("https://proxy-a.invalid/litellm/v1")

  const seen: string[] = []
  using _net = spyOn(globalThis, "fetch").mockImplementation((async (url) => {
    seen.push(String(url))
    return Response.json({ ok: true })
  }) as typeof fetch)

  const okRes = await loader.fetch("https://proxy-a.invalid/litellm/v1/chat/completions", { method: "POST" })
  expect(okRes.status).toBe(200)
  expect(seen).toEqual(["https://proxy-a.invalid/litellm/v1/chat/completions"])

  await expect(
    loader.fetch("https://proxy-b.invalid/litellm/v1/chat/completions", { method: "POST" }),
  ).rejects.toThrow("LiteLLM request endpoint does not match the authorized account")

  currentAuth = {
    ...currentAuth,
    access: "litellm_access_b",
    metadata: {
      ...currentAuth.metadata,
      baseURL: "https://proxy-b.invalid/litellm",
      resource: "https://proxy-b.invalid/litellm",
    },
  }
  await expect(
    loader.fetch("https://proxy-a.invalid/litellm/v1/chat/completions", { method: "POST" }),
  ).rejects.toThrow("LiteLLM OAuth endpoint changed during a request")
})

test("Bedrock Converse projects historical tool calls and results when toolChoice is none", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["amazon-bedrock"],
    provider: {
      "amazon-bedrock": {
        options: { apiKey: "unit" },
        models: { "anthropic.claude-sonnet-4-20250514-v1:0": {} },
      },
    },
  })
  const model = await Provider.getModelGlobal("amazon-bedrock", "anthropic.claude-sonnet-4-20250514-v1:0", config)
  const seenPrompts: unknown[] = []
  const fakeLanguage = {
    specificationVersion: "v4" as const,
    provider: "amazon-bedrock",
    modelId: model.api.id,
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("stream only")
    },
    doStream: async (params: { prompt: unknown }) => {
      seenPrompts.push(params.prompt)
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "end_turn" },
              usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
            })
            controller.close()
          },
        }),
      }
    },
  }
  const wrapped = ProviderLLM.wrapModel(fakeLanguage as never, model)
  const history = [
    { role: "user", content: [{ type: "text", text: "Check status" }] },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Checking now." },
        { type: "tool-call", toolCallId: "call_1", toolName: "read_status", input: { service: "api" } },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call_1",
          toolName: "read_status",
          output: { type: "json", value: { healthy: true, latencyMs: 12 } },
        },
      ],
    },
    { role: "user", content: [{ type: "text", text: "Summarize findings." }] },
  ]
  if (typeof wrapped === "string") throw new Error("Expected wrapped model")
  await wrapped.doStream({ prompt: history as never, toolChoice: { type: "none" } })
  await wrapped.doStream({ prompt: history as never, toolChoice: { type: "auto" } })

  const disabledPrompt = seenPrompts[0] as Array<{ role: string; content: Array<{ type: string; text?: string }> }>
  expect(disabledPrompt.map((m) => m.role)).toEqual(["user", "assistant", "user"])
  expect(disabledPrompt[1]!.content).toEqual([
    { type: "text", text: "Checking now." },
    { type: "text", text: '[Tool Call: read_status (call_1)]\n{"service":"api"}' },
  ])
  expect(disabledPrompt[2]!.content).toEqual([
    { type: "text", text: '[Tool Result: read_status (call_1)]\n{"healthy":true,"latencyMs":12}' },
    { type: "text", text: "Summarize findings." },
  ])

  const autoPrompt = seenPrompts[1] as Array<{ role: string }>
  expect(autoPrompt.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"])
})

test("discoverProviderModels extracts context and output limits from OpenAI-compatible and Google /models payloads", async () => {
  const openaiApi = "https://gateway-limits.invalid/v1"
  const openaiConfig = Config.Info.parse({
    enabled_providers: ["gw"],
    provider: {
      gw: {
        api: openaiApi,
        options: {
          fetch: async () =>
            Response.json({
              data: [
                { id: "openrouter-model", context_length: 1_050_000, top_provider: { max_completion_tokens: 128_000 } },
                { id: "vllm-model", max_model_len: 131_072, max_output_tokens: 32_768 },
                { id: "lmstudio-model", loaded_context_length: 65_536, max_context_length: 131_072 },
                { id: "plain-model" },
              ],
            }),
        },
      },
    },
  })
  const openaiResult = await discoverProviderModels(
    { api: openaiApi, providerID: "gw", protocol: "openai-chat" },
    { global: true, config: async () => openaiConfig },
  )
  expect(openaiResult.status).toBe(200)
  expect(openaiResult.body).toEqual({
    ok: true,
    models: ["lmstudio-model", "openrouter-model", "plain-model", "vllm-model"],
    count: 4,
    modelMetadata: {
      "lmstudio-model": { limit: { context: 65_536 } },
      "openrouter-model": { limit: { context: 1_050_000, output: 128_000 } },
      "vllm-model": { limit: { context: 131_072, output: 32_768 } },
    },
  })

  const googleApi = "https://gemini-limits.invalid/v1beta"
  const googleConfig = Config.Info.parse({
    enabled_providers: ["gem"],
    provider: {
      gem: {
        api: googleApi,
        protocol: "google-gemini",
        options: {
          fetch: async () =>
            Response.json({
              models: [
                { name: "models/gemini-2.5-pro", inputTokenLimit: 1_048_576, outputTokenLimit: 65_536 },
              ],
            }),
        },
      },
    },
  })
  const googleResult = await discoverProviderModels(
    { api: googleApi, providerID: "gem", protocol: "google-gemini" },
    { global: true, config: async () => googleConfig },
  )
  expect(googleResult.status).toBe(200)
  expect(googleResult.body).toEqual({
    ok: true,
    models: ["gemini-2.5-pro"],
    count: 1,
    modelMetadata: {
      "gemini-2.5-pro": { limit: { input: 1_048_576, output: 65_536 } },
    },
  })
})

test("a prepared route rejects physical model, endpoint and limit drift on the same protocol", async () => {
  const config = Config.Info.parse({ enabled_providers: ["route"], provider: {
    route: { protocol: "openai-chat", api: "https://route.invalid/v1", models: { one: { id: "physical" } } },
  } })
  const model = await Provider.getModelGlobal("route", "one", config)
  for (const changed of [
    { ...model, api: { ...model.api, id: "different" } },
    { ...model, api: { ...model.api, url: "https://different.invalid" } },
    { ...model, limit: { ...model.limit, output: 128 } },
  ]) {
    await expect(Provider.getLanguageGlobal(changed, config)).rejects.toMatchObject({ code: "PROVIDER_PROTOCOL_UNSUPPORTED" })
  }
  const limits = { ...model, limit: { context: 0, input: 1_048_576, output: 65_536 } }
  expect(ContextBudget.usable({ model: limits, config })).toBe(1_048_576)
  const fields = { max_tokens: 1024, max_output_tokens: 1024, max_completion_tokens: 1024, maxOutputTokens: 1024,
    generationConfig: { maxOutputTokens: 1024 }, inferenceConfig: { maxTokens: 1024 } }
  const request = { method: "POST", body: JSON.stringify(fields) }
  prepareProviderRequest(model, request, { body: JSON.parse(request.body.replaceAll("1024", "8192")) })
  expect(JSON.parse(request.body)).toEqual(fields)
})

test("cancellation at response acquisition releases the physical body once", async () => {
  const controller = new AbortController()
  const cancelled: unknown[] = []
  const reason = new DOMException("cancel at headers", "AbortError")
  const config = Config.Info.parse({ enabled_providers: ["early"], provider: {
    early: { protocol: "openai-chat", api: "https://early.invalid/v1", models: { one: {} },
      options: { fetch: async () => {
        const response = new Response(new ReadableStream({ cancel: error => { cancelled.push(error) } }))
        controller.abort(reason)
        return response
      } } },
  } })
  const model = await Provider.getModelGlobal("early", "one", config)
  const language = await Provider.getLanguageGlobal(model, config, { origin: "agent" })
  if (typeof language === "string" || language.specificationVersion !== "v4") throw new Error("Requires V4")
  await expect(language.doStream({ abortSignal: controller.signal,
    prompt: [{ role: "user", content: [{ type: "text", text: "stream" }] }],
  })).rejects.toMatchObject({ name: "AbortError" })
  expect(cancelled).toEqual([reason])
})

test("remote projection recovers with the same configuration after transient model discovery failure", async () => {
  const config = Config.Info.parse({ enabled_providers: ["openai"], provider: { openai: { options: { apiKey: "test-discovery" } } } })
  let calls = 0
  using hooks = spyOn(Plugin, "listGlobalProviderHooks").mockResolvedValue([{ provider: {
    id: "openai", remoteModels: true,
    models: async (provider) => {
      if (++calls === 1) throw new Error("remote unavailable")
      return provider.models
    },
  } }])
  const failed = await globalStateFor(config)
  expect(failed.issues).toContainEqual(expect.objectContaining({ phase: "plugin.models", providerID: "openai" }))
  const recovered = await globalStateFor(config)
  expect(Object.keys(recovered.providers.openai.models).length).toBeGreaterThan(0)
  expect(await globalStateFor(config)).toBe(recovered)
})
