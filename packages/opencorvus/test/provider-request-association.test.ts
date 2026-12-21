import { afterEach, expect, test } from "bun:test"
import { streamText, isStepCount, tool, jsonSchema } from "ai"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { Instance } from "@/project/instance"
import { CredentialRedactor, RealProviderAudit } from "../script/real-provider-audit"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { collectLLMText, type LLMActivityEvent } from "@/llm/activity"
import type { ProviderRequestContext } from "@/util/provider-response-observation"

afterEach(async () => {
  await Provider.resetAll()
  await resetMemoryDatabase()
})

const providerID = "request-association"
const modelID = "local-stream-model"
function context(agentID: string, requestID: string) {
  return { sessionID: "session-concurrent", origin: "agent" as const, streamRequest: {
    requestID, agentID, providerID, modelID, apiModelID: modelID,
  } }
}

// Real production Provider and bundled SDK, served by controlled local HTTP.
// This proves transport/caller contracts, never actual Provider or UI acceptance.
async function withLocalProvider(run: (fixture: {
  config: Config.Info
  model: Provider.Model
  audit: RealProviderAudit
  accepted: string[]
}) => Promise<void>) {
  const accepted: string[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const body = await request.json() as { model: string; stream: boolean; messages: Array<{ content: string }> }
    expect({ model: body.model, stream: body.stream }).toEqual({ model: modelID, stream: true })
    const prompt = body.messages.at(-1)!.content
    accepted.push(prompt)
    const delta = { id: "local-response", object: "chat.completion.chunk", created: 1, model: modelID,
      choices: [{ index: 0, delta: { content: `reply:${prompt}` }, finish_reason: null }] }
    const stop = { ...delta, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
    return new Response(`data: ${JSON.stringify(delta)}\n\ndata: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } })
  } })
  try {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const config = Config.Info.parse({ enabled_providers: [providerID], provider: {
        [providerID]: { name: "Request association local HTTP", npm: "@ai-sdk/openai-compatible",
          api: new URL("v1", server.url).href, options: { apiKey: "owned-local-fixture", timeout: false },
          models: { [modelID]: { name: "Local stream", limit: { context: 10000, output: 1000 } } } },
      } })
      const model = await Provider.getModel(providerID, modelID, { config })
      using audit = new RealProviderAudit(modelID, 20, undefined, undefined, undefined, { redactor: new CredentialRedactor() })
      await run({ config, model, audit, accepted })
    } })
  } finally { await server.stop(true) }
}

test("parallel collected helper activities retain actual SDK and HTTP request identities", async () => {
  await withLocalProvider(async ({ config, model, audit, accepted }) => {
    const helpers = [
      { ...context("helper-alpha", "helper-request-alpha"), sessionID: "helper-session-alpha" },
      { ...context("helper-beta", "helper-request-beta"), sessionID: "helper-session-beta" },
    ]
    const contexts: ProviderRequestContext[] = []
    const events: LLMActivityEvent[][] = helpers.map(() => [])
    const values = await Promise.all(helpers.map((helper, index) => collectLLMText({
      context: { sessionID: helper.sessionID, provider: providerID, model: modelID },
      external: new AbortController().signal,
      sink: event => { events[index]!.push(event) },
      start: async run => {
        const requestContext: ProviderRequestContext = { ...helper, activity: { id: run.id, attempt: run.attempt } }
        contexts[index] = requestContext
        const language = await Provider.getLanguage(model, { config, requestContext })
        return streamText({ model: language, prompt: helper.streamRequest.requestID, abortSignal: run.signal, maxRetries: 0 })
      },
    })))
    const actual = audit.requests.map(request => ({ context: request.response_reader.requestContext,
      model: request.model, stream: request.streaming, status: request.status, reader: request.response_reader.state,
      terminal: request.response_reader.terminal?.kind })).sort((left, right) =>
        left.context!.streamRequest.requestID.localeCompare(right.context!.streamRequest.requestID))
    console.log(JSON.stringify({ boundary: "collect activity → production SDK/owned local HTTP; not genuine Provider E2E", contexts, actual, values }))
    expect(values).toEqual(["reply:helper-request-alpha", "reply:helper-request-beta"])
    expect(accepted.toSorted()).toEqual(["helper-request-alpha", "helper-request-beta"])
    expect(new Set(contexts.map(item => item.activity!.id)).size).toBe(2)
    expect(actual).toEqual(contexts.map(item => ({ context: item, model: modelID, stream: true, status: 200, reader: "settled", terminal: "eof" })))
    expect(events.map((runEvents, index) => ({ started: runEvents.find(event => event.type === "started")!.id,
      terminal: runEvents.at(-1) }))).toMatchObject(contexts.map(item => ({ started: item.activity!.id,
        terminal: { type: "terminal", id: item.activity!.id, outcome: "done" } })))
    expect(contexts.map(item => item.activity!.attempt)).toEqual([0, 0])
  })
})

test("concurrent same-model callers retain the actual Session and distinct agent identities", async () => {
  await withLocalProvider(async ({ config, model, audit, accepted }) => {
    const callers = [
      { ...context("worker-a", "request-a"), activity: { id: "activity-a", attempt: 0, assistantMessageID: "assistant-a" } },
      { ...context("worker-b", "request-b"), activity: { id: "activity-b", attempt: 1, assistantMessageID: "assistant-b" } },
    ]
    const languages = await Promise.all(callers.map((requestContext) => Provider.getLanguage(model, { config, requestContext })))
    const values = await Promise.all(languages.map((language, index) => streamText({ model: language,
      prompt: callers[index]!.streamRequest.requestID, maxRetries: 0,
      tools: { observe: tool({ inputSchema: jsonSchema<Record<string, unknown>>(index === 0
        ? { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false }
        : { type: "object", properties: { value: { type: ["string", "null"] }, count: { type: "number" } }, required: ["value", "count"], additionalProperties: false }) }) },
    }).text))
    expect(values).toEqual(["reply:request-a", "reply:request-b"])
    expect(accepted.toSorted()).toEqual(["request-a", "request-b"])
    expect(audit.requests.map((request) => request.response_reader.requestContext).sort((a, b) =>
      a!.streamRequest.requestID.localeCompare(b!.streamRequest.requestID))).toEqual(callers)
    expect(audit.requests.map((request) => request.response_reader.terminal?.kind)).toEqual(["eof", "eof"])
    expect(audit.requests.map((request) => ({ context: request.response_reader.requestContext,
      shapes: request.tool_declarations!.entries[0]!.schema_shapes })).sort((left, right) =>
      left.context!.streamRequest.requestID.localeCompare(right.context!.streamRequest.requestID))).toEqual([
      { context: callers[0], shapes: [{ path: "function.parameters", strict: "unknown", rootKind: "object", additionalProperties: "false", propertiesCount: 1, requiredCount: 1, nullableCount: 0, unknownNullableCount: 0 }] },
      { context: callers[1], shapes: [{ path: "function.parameters", strict: "unknown", rootKind: "object", additionalProperties: "false", propertiesCount: 2, requiredCount: 2, nullableCount: 1, unknownNullableCount: 0 }] },
    ])
  })
}, 60_000)

test("delayed SDK use and successive physical responses retain the original copied caller", async () => {
  await withLocalProvider(async ({ config, model, audit, accepted }) => {
    const original = { ...context("delayed-worker", "original-request"),
      activity: { id: "activity-original", attempt: 0, assistantMessageID: "assistant-original" } }
    const expected = structuredClone(original)
    const pendingLanguage = Provider.getLanguage(model, { config, requestContext: original })
    original.sessionID = "mutated-session"
    original.streamRequest.agentID = "mutated-worker"
    original.streamRequest.requestID = "mutated-request"
    original.activity.id = "mutated-activity"
    original.activity.attempt = 9
    original.activity.assistantMessageID = "mutated-assistant"
    const language = await pendingLanguage
    const other = await Provider.getLanguage(model, { config, requestContext: context("other-worker", "other-request") })
    expect(await streamText({ model: other, prompt: "other-first", maxRetries: 0 }).text).toBe("reply:other-first")
    for (const prompt of ["delayed-first", "delayed-second"]) {
      expect(await streamText({ model: language, prompt, maxRetries: 0 }).text).toBe(`reply:${prompt}`)
    }
    expect(accepted).toEqual(["other-first", "delayed-first", "delayed-second"])
    expect(audit.requests.map((request) => request.response_reader.requestContext)).toEqual([
      context("other-worker", "other-request"), expected, expected,
    ])
    expect(audit.requests.map((request) => request.response_reader.terminal?.kind)).toEqual(["eof", "eof", "eof"])
  })
}, 60_000)

test("context-free consumers preserve the production model cache and real streamed output", async () => {
  await withLocalProvider(async ({ config, model, audit }) => {
    const first = await Provider.getLanguage(model, { config })
    const second = await Provider.getLanguage(model, { config })
    expect(second).toBe(first)
    expect(await streamText({ model: first, prompt: "unassociated", maxRetries: 0 }).text).toBe("reply:unassociated")
    expect(audit.requests.map((request) => ({ state: request.response_reader.identityState,
      terminal: request.response_reader.terminal?.kind }))).toEqual([{ state: "unknown", terminal: "eof" }])
  })
}, 60_000)

test("one real SDK multi-step stream binds both HTTP responses to its original caller", async () => {
  const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools: unknown[] }> = []
  const executions: string[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const body = await request.json() as typeof requests[number]
    requests.push(body)
    const choices = requests.length === 1
      ? [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call-local-lookup", type: "function",
          function: { name: "lookup", arguments: '{"value":"actual-input"}' } }] }, finish_reason: null }]
      : [{ index: 0, delta: { content: "final:actual-tool-result" }, finish_reason: null }]
    const chunk = { id: "local-step", object: "chat.completion.chunk", created: 1, model: modelID, choices }
    const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: requests.length === 1 ? "tool_calls" : "stop" }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } })
  } })
  try {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const config = Config.Info.parse({ enabled_providers: [providerID], provider: {
        [providerID]: { npm: "@ai-sdk/openai-compatible", api: new URL("v1", server.url).href,
          options: { apiKey: "owned-local-fixture", timeout: false }, models: { [modelID]: { tool_call: true } } },
      } })
      const model = await Provider.getModel(providerID, modelID, { config })
      const caller = { ...context("multi-step-worker", "multi-step-request"),
        activity: { id: "activity-multi-step", attempt: 2, assistantMessageID: "assistant-multi-step" } }
      const language = await Provider.getLanguage(model, { config, requestContext: caller })
      using audit = new RealProviderAudit(modelID, 2, undefined, undefined, undefined, { redactor: new CredentialRedactor() })
      const result = streamText({ model: language, prompt: "Perform the actual lookup", maxRetries: 0,
        stopWhen: isStepCount(2), tools: { lookup: tool({
          inputSchema: jsonSchema<{ value: string }>({ type: "object", properties: { value: { type: "string" } },
            required: ["value"], additionalProperties: false }),
          execute: async ({ value }) => { executions.push(value); return "actual-tool-result" },
        }) } })
      expect(await result.text).toBe("final:actual-tool-result")
      expect(executions).toEqual(["actual-input"])
      expect(requests.map((request) => request.messages.map((message) => message.role))).toEqual([
        ["user"], ["user", "assistant", "tool"],
      ])
      expect(requests[1]!.messages.at(-1)).toMatchObject({ role: "tool", content: "actual-tool-result" })
      const steps = await result.steps
      expect(steps.map((step) => step.finishReason)).toEqual(["tool-calls", "stop"])
      expect(steps[0]!.toolResults[0]).toMatchObject({ toolName: "lookup", output: "actual-tool-result" })
      expect(requests.map((request) => request.tools)).toEqual([
        [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } } }],
        [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false } } }],
      ])
      expect(audit.requests.map((request) => ({ context: request.response_reader.requestContext,
        shapes: request.tool_declarations!.entries[0]!.schema_shapes }))).toEqual([
        { context: caller, shapes: [{ path: "function.parameters", strict: "unknown", rootKind: "object", additionalProperties: "false", propertiesCount: 1, requiredCount: 1, nullableCount: 0, unknownNullableCount: 0 }] },
        { context: caller, shapes: [{ path: "function.parameters", strict: "unknown", rootKind: "object", additionalProperties: "false", propertiesCount: 1, requiredCount: 1, nullableCount: 0, unknownNullableCount: 0 }] },
      ])
      expect(audit.requests.map((request) => ({ context: request.response_reader.requestContext,
        terminal: request.response_reader.terminal?.kind }))).toEqual([
        { context: caller, terminal: "eof" }, { context: caller, terminal: "eof" },
      ])
    } })
  } finally { await server.stop(true) }
}, 60_000)
