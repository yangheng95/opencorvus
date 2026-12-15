import { expect, test } from "bun:test"
import { createOpenAI } from "@ai-sdk/openai"
import { streamText } from "@/llm/api"
import {
  collectLLMText,
  DefaultLLMActivityPolicy,
  NonReplayableLLMActivityPolicy,
  withLLMActivity,
  type LLMActivityEvent,
} from "@/llm/activity"

const overload = {
  type: "error",
  error: {
    type: "service_unavailable_error",
    code: "server_is_overloaded",
    message: "Model capacity is temporarily unavailable.",
  },
}

test.each(["provider_overload", "server_5xx"] as const)("%s recovers through one activity and two streaming requests", async (failure) => {
  const requests: Array<{ model: string; stream: boolean }> = []
  const events: LLMActivityEvent[] = []
  const acceptedByConsumer = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as { model: string; stream: boolean }
      requests.push({ model: input.model, stream: input.stream })
      if (requests.length === 1 && failure === "server_5xx") {
        return Response.json({ error: { message: "Service unavailable" } }, { status: 503 })
      }
      const response = {
        id: `resp_overload_${requests.length}`,
        created_at: 1,
        model: "overload-contract",
        output: [
          {
            type: "message",
            role: "assistant",
            id: "msg_recovered",
            content: [{ type: "output_text", text: "Recovered complete answer.", annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 3, total_tokens: 4 },
      }
      const item = response.output[0]!
      const frames =
        requests.length === 1
          ? [
              { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
              { type: "response.in_progress", response: { ...response, status: "in_progress", output: [] } },
              overload,
            ]
          : [
              { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
              {
                type: "response.output_item.added",
                output_index: 0,
                item: { ...item, content: [], status: "in_progress" },
              },
              {
                type: "response.output_text.delta",
                item_id: item.id,
                output_index: 0,
                content_index: 0,
                delta: "Recovered complete answer.",
              },
              { type: "response.output_item.done", output_index: 0, item },
              { type: "response.completed", response: { ...response, status: "completed" } },
            ]
      const encoder = new TextEncoder()
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const [sequence_number, frame] of frames.entries()) {
            // Release the error only after the current SDK and activity have
            // actually accepted startup, rather than racing a wall-clock delay.
            if (requests.length === 1 && sequence_number === 2) await acceptedByConsumer.promise
            if (cancelled) return
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...frame, sequence_number })}\n\n`))
          }
          controller.close()
        },
        cancel() {
          cancelled = true
          acceptedByConsumer.resolve()
        },
      })
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  try {
    const provider = createOpenAI({ apiKey: "local-overload-contract", baseURL: new URL("v1", server.url).toString() })
    const text = await collectLLMText({
      context: { sessionID: "metadata-overload", provider: "openai", model: "overload-contract" },
      external: new AbortController().signal,
      policy: { ...DefaultLLMActivityPolicy, totalMs: 5_000, maxRetries: { default: 1 }, backoffMs: () => 0 },
      sink: (event) => {
        events.push(event)
        if (event.type === "heartbeat" && event.kind === "step-start") acceptedByConsumer.resolve()
      },
      start: (run) => ({
        stream: streamText({
          model: provider.responses("overload-contract"),
          prompt: "Return the complete answer.",
          abortSignal: run.signal,
          onError: () => {},
        }).fullStream,
      }),
    })
    expect(text).toBe("Recovered complete answer.")
    expect(events.filter(event => event.type === "heartbeat" && event.kind === "step-finish")).toHaveLength(1)
    expect(requests).toEqual([
      { model: "overload-contract", stream: true },
      { model: "overload-contract", stream: true },
    ])
    expect(events.filter((event) => event.type === "retry")).toMatchObject([{ attempt: 1, cls: failure }])
    expect(events.filter((event) => event.type === "terminal")).toMatchObject([{ outcome: "done", attempts: 2 }])
  } finally {
    acceptedByConsumer.resolve()
    await server.stop(true)
  }
})

for (const frame of [
  { type: "text-delta", text: "Original partial answer." },
  { type: "reasoning-start", id: "original-reasoning" },
  { type: "source", sourceType: "url", id: "original-source", url: "https://example.test/source" },
  { type: "file", mediaType: "text/plain", data: "original" },
  { type: "tool-input-start", id: "original-call", toolName: "read" },
  { type: "raw", rawValue: { original: true } },
  { type: "future-provider-frame", original: true },
])
  test(`consumed ${frame.type} retains its original Provider failure and one terminal occurrence`, async () => {
    const events: LLMActivityEvent[] = []
    const failure = await collectLLMText({
      context: { sessionID: `partial-${frame.type}`, provider: "openai", model: "overload-contract" },
      external: new AbortController().signal,
      policy: { ...DefaultLLMActivityPolicy, totalMs: 1_000, backoffMs: () => 0 },
      sink: (event) => events.push(event),
      start: () => ({
        stream: (async function* () {
          yield { type: "start-step" }
          yield frame
          yield { type: "error", error: overload }
        })(),
      }),
    }).catch((error) => error)
    expect(failure).toMatchObject({ cls: "provider_stream_error", attempts: 0, cause: overload })
    expect(events.filter((event) => event.type === "terminal")).toMatchObject([
      { outcome: "failed", cls: "provider_stream_error", attempts: 1 },
    ])
  })

test("the declared overload settles with its exact two-attempt budget", async () => {
  const events: LLMActivityEvent[] = []
  const failure = await collectLLMText({
    context: { sessionID: "overload-budget", provider: "openai", model: "overload-contract" },
    external: new AbortController().signal,
    policy: { ...DefaultLLMActivityPolicy, totalMs: 1_000, maxRetries: { default: 1 }, backoffMs: () => 0 },
    sink: (event) => events.push(event),
    start: () => ({
      stream: (async function* () {
        yield { type: "start-step" }
        yield { type: "error", error: overload }
      })(),
    }),
  }).catch((error) => error)
  expect(failure).toMatchObject({ cls: "provider_overload", attempts: 1, cause: overload })
  expect(events.filter((event) => event.type === "retry")).toMatchObject([{ attempt: 1, cls: "provider_overload" }])
  expect(events.filter((event) => event.type === "terminal")).toMatchObject([
    { outcome: "failed", cls: "provider_overload", attempts: 2 },
  ])
})

test("an external cancellation during overload backoff retains its initiating cause", async () => {
  const events: LLMActivityEvent[] = []
  const external = new AbortController()
  const reason = new Error("Original operator cancellation")
  const failure = await collectLLMText({
    context: { sessionID: "overload-cancel", provider: "openai", model: "overload-contract" },
    external: external.signal,
    policy: { ...DefaultLLMActivityPolicy, totalMs: 1_000, backoffMs: () => 50 },
    sink: (event) => {
      events.push(event)
      if (event.type === "retry") external.abort(reason)
    },
    start: () => ({
      stream: (async function* () {
        yield { type: "error", error: overload }
      })(),
    }),
  }).catch((error) => error)
  expect(failure).toMatchObject({ cls: "external_abort", cause: reason })
  expect(events.filter((event) => event.type === "terminal")).toMatchObject([
    { outcome: "aborted", cls: "external_abort", attempts: 1 },
  ])
})

test("a non-replayable caller settles the transient code under its original zero-retry policy", async () => {
  const events: LLMActivityEvent[] = []
  const failure = await collectLLMText({
    context: { sessionID: "overload-external-deltas", provider: "openai", model: "overload-contract" },
    external: new AbortController().signal,
    policy: NonReplayableLLMActivityPolicy,
    sink: (event) => events.push(event),
    start: () => ({
      stream: (async function* () {
        yield { type: "error", error: overload }
      })(),
    }),
  }).catch((error) => error)
  expect(failure).toMatchObject({ cls: "provider_overload", attempts: 0, cause: overload })
  expect(events.filter((event) => event.type === "terminal")).toMatchObject([
    { outcome: "failed", cls: "provider_overload", attempts: 1 },
  ])
})

test("an executor's real side-effect proof protects its unique completed effect", async () => {
  const effects: string[] = []
  const events: LLMActivityEvent[] = []
  const failure = await withLLMActivity(
    { sessionID: "overload-executor", provider: "openai", model: "overload-contract" },
    { ...DefaultLLMActivityPolicy, totalMs: 1_000, backoffMs: () => 0 },
    new AbortController().signal,
    async (run) => {
      run.markReplayUnsafe()
      effects.push("original committed effect")
      throw overload
    },
    (event) => events.push(event),
  ).catch((error) => error)
  expect(effects).toEqual(["original committed effect"])
  expect(failure).toMatchObject({ cls: "provider_stream_error", attempts: 0, cause: overload })
  expect(events.filter((event) => event.type === "terminal")).toMatchObject([
    { outcome: "failed", cls: "provider_stream_error", attempts: 1 },
  ])
})

test("parallel activities retain independent retry boundaries and original text", async () => {
  const north: LLMActivityEvent[] = [],
    south: LLMActivityEvent[] = []
  const text: string[] = []
  let northAttempt = 0
  const [recovered, partial] = await Promise.all([
    collectLLMText({
      context: { sessionID: "north-occurrence", provider: "openai", model: "overload-contract" },
      external: new AbortController().signal,
      policy: { ...DefaultLLMActivityPolicy, totalMs: 1_000, backoffMs: () => 0 },
      sink: (event) => north.push(event),
      start: () => ({
        stream: (async function* () {
          yield { type: "start-step" }
          if (northAttempt++ === 0) yield { type: "error", error: overload }
          else {
            yield { type: "text-delta", text: "North complete" }
            yield { type: "finish-step", finishReason: "stop" }
          }
        })(),
      }),
    }),
    collectLLMText({
      context: { sessionID: "south-occurrence", provider: "openai", model: "overload-contract" },
      external: new AbortController().signal,
      policy: { ...DefaultLLMActivityPolicy, totalMs: 1_000, backoffMs: () => 0 },
      sink: (event) => south.push(event),
      onTextDelta: (delta) => {
        text.push(delta)
      },
      start: () => ({
        stream: (async function* () {
          yield { type: "text-delta", text: "South original partial" }
          yield { type: "error", error: overload }
        })(),
      }),
    }).catch((error) => error),
  ])
  expect(recovered).toBe("North complete")
  expect(text).toEqual(["South original partial"])
  expect(partial).toMatchObject({ cls: "provider_stream_error", cause: overload })
  expect(north.filter((event) => event.type === "terminal")).toMatchObject([{ outcome: "done", attempts: 2 }])
  expect(south.filter((event) => event.type === "terminal")).toMatchObject([{ outcome: "failed", attempts: 1 }])
  expect(new Set([north[0]!.id, south[0]!.id]).size).toBe(2)
})
