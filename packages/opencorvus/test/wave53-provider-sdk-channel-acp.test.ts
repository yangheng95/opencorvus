import { expect, test, spyOn } from "bun:test"
import { APICallError } from "ai"
import { AgentSideConnection, ndJsonStream } from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { decodeProviderStreamError } from "@opencorvus-ai/transport-protocol"
import { ACP } from "@/acp/agent"
import { extractPageViaNode } from "@/browser/webpage/extract-sidecar"
import { acpInput } from "@/cli/cmd/acp"
import { githubAttachments } from "@/cli/cmd/github-impl"
import { DefaultLLMActivityPolicy } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { ModelsDev } from "@/provider/models"
import { discoverProviderModels, testProviderConnection } from "@/provider/operations"
import { createOpenaiCompatible } from "@/provider/github-copilot/copilot-provider"
import { getUsage } from "@/session/usage-cost"
import { BAD_REQUEST_SCHEMA } from "@/server/error"
import { ExpertSquadRoutes } from "@/server/routes/expert-squad"
import { withTimeout } from "@/util/await-with-timeout"
import { waitForFixturePhase } from "./fixture/json-barrier"
import { requestSchemaPropertyNames } from "../script/docs/render-api-md"

test("projection and billing retain reasoning rates for normal, free and long-context output", () => {
  const model = ModelsDev.Model.parse({
    id: "priced",
    name: "Priced",
    release_date: "2026-12-21",
    reasoning: true,
    attachment: false,
    tool_call: true,
    cost: { input: 0, output: 0.2, reasoning: 0.5, context_over_200k: { input: 0, output: 1, reasoning: 2 } },
    limit: { context: 500000, output: 2000 },
  })
  const catalog = ModelsDev.Provider.parse({ id: "example", name: "Example", env: [], models: { priced: model } })
  const projected = Provider.Model.parse(Provider.fromModelsDevProvider(catalog).models.priced)
  const charge = (inputTokens: number) =>
    getUsage({
      model: projected,
      usage: {
        inputTokens,
        outputTokens: 1000,
        totalTokens: inputTokens + 1000,
        inputTokenDetails: { noCacheTokens: inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { textTokens: 600, reasoningTokens: 400 },
      },
    })
  expect(charge(200000)).toMatchObject({ tokens: { output: 600, reasoning: 400 }, cost: 0.00032 })
  expect(charge(200001).cost).toBe(0.0014)
  projected.cost = Provider.mergeModelCost(projected.cost, { reasoning: 0 })
  expect(charge(10).cost).toBe(0.00012)
})

test("quota classification reads the entire structured 429 body before diagnostic clipping", () => {
  for (const code of ["insufficient_quota", "rate_limit"]) {
    const responseBody = JSON.stringify({ error: { message: "x".repeat(1600), code } })
    const error = new APICallError({
      message: "Rejected",
      responseBody,
      statusCode: 429,
      url: "http://localhost",
      requestBodyValues: {},
    })
    expect(DefaultLLMActivityPolicy.classify(error, { bodyHead: responseBody.slice(0, 1024) })).toBe(
      code === "insufficient_quota" ? "quota_exhausted" : "rate_limit",
    )
  }
})

async function replay(mode: "chat" | "responses", events: unknown[]) {
  const provider = createOpenaiCompatible({
    fetch: async () =>
      new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), {
        headers: { "Content-Type": "text/event-stream" },
      }),
  })
  const { stream } = await provider[mode]("gpt-4o").doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "ok" }] }],
  })
  return Array.fromAsync(stream)
}

test("Copilot assembles valid fragmented tool arguments and reports truncated input with its identity", async () => {
  const fragment = (args: string) => ({
    choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read", arguments: args } }] } }],
  })
  const start = fragment('{"field":')
  const completed = await replay("chat", [
    start,
    fragment("1}"),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ])
  expect(completed.filter((part) => part.type === "tool-call")).toMatchObject([
    { toolCallId: "call_1", toolName: "read", input: '{"field":1}' },
  ])
  const broken = await replay("chat", [start])
  expect(broken.map((part) => part.type)).toEqual([
    "stream-start",
    "response-metadata",
    "tool-input-start",
    "tool-input-delta",
    "error",
    "finish",
  ])
  expect(broken.at(-2)).toMatchObject({ error: { error: { code: "incomplete_stream", toolCallId: "call_1" } } })
  expect(broken.at(-1)).toMatchObject({ finishReason: { unified: "error" } })
})

test("Copilot protocols preserve overload facts and one definitive terminal outcome", async () => {
  const error = { code: "server_is_overloaded", type: "service_unavailable_error", message: "Busy" }
  for (const [mode, event] of [
    ["chat", { error }],
    ["chat", { type: "error", code: error.code, message: error.message }],
    ["responses", { type: "error", code: error.code, message: error.message }],
    ["responses", { type: "response.failed", response: { error } }],
  ] as const) {
    const events = await replay(mode, [event, event])
    expect(events.map((part) => part.type)).toEqual(["stream-start", "error", "finish"])
    const failure = events[1]
    if (failure?.type !== "error") throw new Error("Expected stream error")
    expect(decodeProviderStreamError(failure.error)).toMatchObject({ code: error.code, message: error.message })
    expect(DefaultLLMActivityPolicy.classify(failure.error, { replayUnsafe: false })).toBe("provider_overload")
    expect(events.at(-1)).toMatchObject({ finishReason: { unified: "error" } })
  }
  const response = { usage: { input_tokens: 3, output_tokens: 7 } }
  expect((await replay("responses", [{ type: "response.completed", response }])).at(-1)).toMatchObject({
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 3 }, outputTokens: { total: 7 } },
  })
  expect(
    (
      await replay("responses", [
        { type: "response.incomplete", response: { ...response, incomplete_details: { reason: "max_output_tokens" } } },
      ])
    ).at(-1),
  ).toMatchObject({ finishReason: { unified: "length" } })
  expect((await replay("responses", [])).at(-2)).toMatchObject({ error: { error: { code: "incomplete_stream" } } })
})

test("provider discovery cancels an active response and the caller owns connectivity cancellation", async () => {
  const reading = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(request.method + " " + new URL(request.url).pathname)
      request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true })
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('{"data":['))
        },
        cancel() {
          cancelled.resolve()
        },
      })
      return new Response(body, { headers: { "Content-Type": "application/json" } })
    },
  })
  const controller = new AbortController()
  const scope = { signal: controller.signal, global: true, config: async () => ({}) }
  const reason = new Error("Discovery stopped")
  // A server pull can precede delivery of the response headers to the client.
  const modelsURL = new URL("models", server.url).href
  const text = Response.prototype.text
  const observe = spyOn(Response.prototype, "text").mockImplementation(function (this: Response) {
    const body = text.call(this)
    if (this.url === modelsURL && this.bodyUsed) reading.resolve()
    return body
  })
  try {
    const pending = discoverProviderModels({ api: server.url.href }, scope)
    await waitForFixturePhase(reading.promise, pending, "discovery response body")
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    await withTimeout(Promise.all([disconnected.promise, cancelled.promise]), 5_000, "Discovery request and response closure")
    expect(requests).toEqual(["GET /models"])
    await expect(testProviderConnection("example", "model", scope)).rejects.toBe(reason)
    await expect(Provider.refreshModels({}, controller.signal)).rejects.toBe(reason)
  } finally {
    observe.mockRestore()
    controller.abort(reason)
    await server.stop(true)
  }
})

test("GitHub source ranges address final replacement text across mixed syntax and Unicode", async () => {
  const mock = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("file"))
  try {
    const { userPrompt, promptFiles } = await githubAttachments(
      '🎤 ![image](https://github.com/user-attachments/assets/a.png) 和 <img src="https://github.com/user-attachments/assets/b.png" />',
      "local",
    )
    expect(userPrompt).toBe("🎤 @a.png 和 @b.png")
    expect(promptFiles.map((file) => userPrompt.slice(file.start, file.end))).toEqual(["@a.png", "@b.png"])
  } finally {
    mock.mockRestore()
  }
})

test("the expert squad install validator returns the declared bad request contract", async () => {
  const result = await ExpertSquadRoutes().request("/install-payload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "", installationScope: "project" }),
  })
  expect(result.status).toBe(400)
  expect(BAD_REQUEST_SCHEMA.parse(await result.json())).toMatchObject({
    success: false,
    data: { message: "Request validation failed" },
    error: [{ code: "too_small", path: ["id"] }],
  })
})

test("pre-launch cancellation preserves the browser sidecar's abort kind", async () => {
  const signal = AbortSignal.abort(new Error("capture cancelled"))
  await expect(
    extractPageViaNode(
      { taskID: "task", cwd: process.cwd() },
      { launchOptions: { timeout: 100 }, navigationTimeoutMs: 100, waitMs: 0 } as Parameters<
        typeof extractPageViaNode
      >[1],
      signal,
    ),
  ).rejects.toMatchObject({ kind: "aborted", message: "capture cancelled" })
})

test("request schema fields include local references, composed branches and cyclic references", () => {
  const ref = (name: string) => ({ $ref: "#/components/schemas/" + name })
  expect([
    ...requestSchemaPropertyNames(ref("A"), {
      A: { properties: { alpha: {} }, anyOf: [ref("B")] },
      B: { allOf: [ref("A"), { oneOf: [{ properties: { beta: {} } }, ref("B")] }] },
    }),
  ]).toEqual(["alpha", "beta"])
})

test("ACP advertises only terminal login and joins event cleanup on immediate EOF", async () => {
  const sdk = createOpenCorvusClient({
    baseUrl: "http://localhost",
    fetch: (async () => new Response(new ReadableStream())) as typeof fetch,
  })
  const runtime = await ACP.init({ sdk })
  let agent!: ACP.Agent
  const connection = new AgentSideConnection(
    (conn) => (agent = runtime.create(conn, { sdk })),
    ndJsonStream(new WritableStream(), acpInput((async function* () {})())),
  )
  try {
    expect((await agent.initialize({ protocolVersion: 1, clientCapabilities: {} })).authMethods).toEqual([])
    const terminal = await agent.initialize({
      protocolVersion: 1,
      clientCapabilities: { _meta: { "terminal-auth": true } },
    })
    expect(terminal.authMethods).toMatchObject([
      { id: "opencorvus-login", _meta: { "terminal-auth": { command: "opencorvus", args: ["auth", "login"] } } },
    ])
    await expect(agent.authenticate({ methodId: "opencorvus-login" })).rejects.toMatchObject({ code: -32601 })
    await connection.closed
  } finally {
    await agent.close()
  }
  expect(connection.signal.aborted).toBe(true)
})
