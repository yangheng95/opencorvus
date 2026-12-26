import { Command } from "@/command"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  AgentSideConnection,
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type Client,
  type LoadSessionResponse,
  type SessionNotification,
} from "@agentclientprotocol/sdk"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { createOpenCorvusClient, type FilePartInput } from "@opencorvus-ai/sdk"
import { ACP } from "@/acp/agent"
import { CapabilityRules } from "@/capability/rules"
import { ConfigPaths } from "@/config/paths"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"
import { readModelImageDimensions } from "@/session/model-image-input"
import { Database } from "@/storage/db"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { RunScriptTool } from "@/tool/run-script"
import { MAX_INLINE_DIFF_CHARS } from "@/tool/text-change"
import { Tool } from "@/tool/tool"
import { withTimeout } from "@/util/await-with-timeout"
import { Filesystem } from "@/util/filesystem"
import { Bus } from "@/bus"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Provider.resetAll()
  await resetMemoryDatabase()
})

// Actual ACP JSON-RPC, product HTTP routes and Session/Provider processing.
// The local streamed participant controls finish/error facts; this is not external-model or UI acceptance.
async function environment(options: {
  variants?: Record<string, { reasoningEffort: string }>
  requestPermission?: Client["requestPermission"]
  permissionMode?: "ask"
  deltas?: readonly ({ reasoning_content: string } | { content: string })[]
  sessionUpdate?: (update: SessionNotification) => void
} = {}) {
  const project = await memoryProject()
  const requests: Array<{ model: string; stream: boolean }> = []
  const modelInputs: Array<{
    model: string
    stream: boolean
    reasoning_effort?: string
    tools?: unknown[]
    messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; image_url?: { url: string } }> }>
  }> = []
  const updates: SessionNotification[] = []
  const cancelStarted = Promise.withResolvers<void>()
  const cancelClosed = Promise.withResolvers<void>()
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as (typeof modelInputs)[number]
      modelInputs.push(body)
      requests.push({ model: body.model, stream: body.stream })
      const chunk = {
        id: "acp-owned-stream",
        object: "chat.completion.chunk",
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta: { content: "Actual partial output" }, finish_reason: null }],
      }
      const encode = (data: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`)
      if (body.model === "cancel") {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encode(chunk))
              cancelStarted.resolve()
            },
            cancel() {
              cancelClosed.resolve()
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        )
      }
      const ending =
        body.model === "error"
          ? {
              error: {
                message: "Owned ACP stream failed after partial output",
                type: "invalid_request_error",
                code: "owned_failure",
              },
            }
          : {
              ...chunk,
              choices: [{ index: 0, delta: {}, finish_reason: ["normal", "normal/nested", "scoped"].includes(body.model) ? "stop" : body.model }],
              usage: {
                prompt_tokens: 12,
                completion_tokens: 5,
                total_tokens: 17,
                completion_tokens_details: { reasoning_tokens: 2 },
              },
            }
      const stream = options.deltas?.map((delta) =>
        encode({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] }),
      ) ?? [encode(chunk)]
      return new Response(new Blob([...stream, encode(ending), "data: [DONE]\n\n"]), {
        headers: { "Content-Type": "text/event-stream" },
      })
    },
  })
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(
    ConfigPaths.projectFile(project.path),
    JSON.stringify({
      ...(options.permissionMode
        ? { permission_mode: options.permissionMode, prompt_profile: { active: "base" } }
        : {}),
      browser: { enabled: false },
      computer: { enabled: false },
      model: "acp-terminal/normal",
      small_model: "acp-terminal/normal",
      enabled_providers: ["acp-terminal"],
      command: {
        inspect: { template: "$ARGUMENTS", description: "Owned ACP command" },
        "review-note": { template: "Review the note.", description: "Review the project note" },
      },
      provider: {
        "acp-terminal": {
          npm: "@ai-sdk/openai-compatible",
          api: new URL("v1", provider.url).href,
          options: { apiKey: "owned-local-participant", timeout: false },
          models: Object.fromEntries(
            ["normal", "normal/nested", "scoped", "error", "length", "content_filter", "cancel"].map((id) => [
              id,
              {
                name: id,
                ...(id === "normal" && options.variants ? { reasoning: true, variants: options.variants } : {}),
                attachment: true,
                modalities: { input: ["text", "image"], output: ["text"] },
                limit: { context: 100000, output: 1000 },
              },
            ]),
          ),
        },
      },
    }),
  )
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const sdk = createOpenCorvusClient({ baseUrl: `http://${server.hostname}:${server.port}`, directory: project.path })
  let agentInput!: ReadableStreamDefaultController<Uint8Array>
  let clientInput!: ReadableStreamDefaultController<Uint8Array>
  const agentReadable = new ReadableStream<Uint8Array>({
    start(controller) {
      agentInput = controller
    },
  })
  const clientReadable = new ReadableStream<Uint8Array>({
    start(controller) {
      clientInput = controller
    },
  })
  const runtime = await ACP.init({ sdk })
  let connected!: ACP.Agent
  const agent = new AgentSideConnection(
    (connection) => (connected = runtime.create(connection, { sdk })),
    ndJsonStream(new WritableStream<Uint8Array>({ write: (chunk) => clientInput.enqueue(chunk) }), agentReadable),
  )
  const client = new ClientSideConnection(
    () =>
      ({
        async sessionUpdate(update) {
          updates.push(update)
          options.sessionUpdate?.(update)
        },
        requestPermission: options.requestPermission ?? (async () => ({ outcome: { outcome: "cancelled" } })),
      }) as Client,
    ndJsonStream(new WritableStream<Uint8Array>({ write: (chunk) => agentInput.enqueue(chunk) }), clientReadable),
  )
  await client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  return {
    project,
    sdk,
    client,
    requests,
    modelInputs,
    updates,
    projectedPermissionIDs: () => [...connected["projectedPermissionRequests"]],
    cancelStarted: cancelStarted.promise,
    cancelClosed: cancelClosed.promise,
    async create(model: string, directory = project.path) {
      const session = await client.newSession({ cwd: directory, mcpServers: [] })
      await client.setSessionConfigOption({
        sessionId: session.sessionId,
        configId: "model",
        value: `acp-terminal/${model}`,
      })
      return session.sessionId
    },
    async messages(sessionID: string, directory = project.path) {
      return (await sdk.session.messages({ sessionID, directory }, { throwOnError: true })).data!
    },
    async [Symbol.asyncDispose]() {
      agentInput.close()
      clientInput.close()
      await Promise.all([agent.closed, client.closed])
      await server.stop(true)
      await provider.stop(true)
      await project[Symbol.asyncDispose]()
    },
  }
}

test("ACP Permission queue presents the current complete pending set through official JSON-RPC and product HTTP", async () => {
  const presented: Array<Parameters<Client["requestPermission"]>[0]> = []
  const firstShown = Promise.withResolvers<void>()
  const releaseFirst = Promise.withResolvers<Awaited<ReturnType<Client["requestPermission"]>>>()
  const nextShown = Promise.withResolvers<void>()
  const releaseNext = Promise.withResolvers<Awaited<ReturnType<Client["requestPermission"]>>>()
  await using env = await environment({
    permissionMode: "ask",
    async requestPermission(request) {
      presented.push(request)
      if (presented.length === 1) {
        firstShown.resolve()
        return releaseFirst.promise
      }
      if (request.toolCall.toolCallId === "queue-next") {
        nextShown.resolve()
        return releaseNext.promise
      }
      return { outcome: { outcome: "selected", optionId: "allow_once" } }
    },
  })
  const sessionID = await env.create("normal")
  const operations: Promise<unknown>[] = []
  try {
    await Instance.provide({
      directory: env.project.path,
      fn: async () => {
        const requests = new Map<string, PermissionAuthority.Request>()
        const allAsked = Promise.withResolvers<void>()
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
          requests.set(properties.toolCallID, properties)
          if (requests.size === 3) allAsked.resolve()
        })
        const child = await Session.create({ kind: "assistant", parentID: sessionID })
        const run = (name: string, owner = sessionID) => {
          const operation = PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: owner,
              messageID: Identifier.ascending("message"),
              toolCallID: name,
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "write",
              args: { filePath: path.join(env.project.path, `${name}.txt`), content: name },
            },
            async () => `${name} actual callback result`,
          )
          void operation.catch(() => undefined)
          operations.push(operation)
          return operation
        }
        try {
          const first = run("queue-first")
          await withTimeout(firstShown.promise, 10000, "official ACP first Permission request")
          const second = run("queue-settled"),
            third = run("queue-current", child.id)
          await withTimeout(allAsked.promise, 10000, "three original Asked facts")
          expect(requests.get("queue-current")).toMatchObject({ sessionID: child.id })
          const settled = requests.get("queue-settled")!
          const resolution = await PermissionAuthority.reply({
            requestID: settled.id,
            decision: "deny",
            actorID: "another-operator",
            autoReply: false,
          })
          releaseFirst.resolve({ outcome: { outcome: "selected", optionId: "allow_once" } })
          const completed = await withTimeout(
            Promise.all([first, second.catch((error) => error), third]),
            15000,
            "original queued Permission executions",
          )
          expect(completed).toEqual([
            "queue-first actual callback result",
            expect.any(PermissionAuthority.RejectedError),
            "queue-current actual callback result",
          ])
          expect(
            presented.map((request) => ({
              sessionID: request.sessionId,
              callID: request.toolCall.toolCallId,
              rawInput: request.toolCall.rawInput,
            })),
          ).toEqual(
            ["queue-first", "queue-current"].map((name) => ({
              sessionID,
              callID: name,
              rawInput: requests.get(name)!.scope,
            })),
          )
          expect(resolution).toMatchObject({ decision: "deny", request: settled })
          const next = run("queue-next")
          await withTimeout(nextShown.promise, 10000, "next ACP permission")
          const pending = await env.sdk.permission.list({ directory: env.project.path }, { throwOnError: true })
          const active = requests.get("queue-next")!
          expect(pending.data).toMatchObject([{ id: active.id, sessionID, toolCallID: "queue-next" }])
          expect(env.projectedPermissionIDs()).toEqual([active.id])
          releaseNext.resolve({ outcome: { outcome: "selected", optionId: "allow_once" } })
          expect(await next).toBe("queue-next actual callback result")
        } finally {
          stop()
        }
      },
    })
  } finally {
    releaseFirst.resolve({ outcome: { outcome: "cancelled" } })
    releaseNext.resolve({ outcome: { outcome: "cancelled" } })
    await Instance.provide({
      directory: env.project.path,
      fn: () => PermissionAuthority.cancelPendingForSession(sessionID, "ACP queue contract cleanup"),
    })
    await withTimeout(Promise.allSettled(operations), 10000, "original ACP execution settlement")
  }
}, 60000)

for (const entry of ["prompt", "command"] as const) {
  for (const [model, stopReason, finish] of [
    ["normal", "end_turn", "stop"],
    ["length", "max_tokens", "length"],
    ["content_filter", "refusal", "content-filter"],
  ] as const) {
    test(`ACP ${entry} maps actual ${finish} and canonical usage`, async () => {
      await using env = await environment()
      const sessionId = await env.create(model)
      const response = await env.client.prompt({
        sessionId,
        prompt: [{ type: "text", text: entry === "command" ? "/inspect owned input" : "owned input" }],
      })
      const messages = await env.messages(sessionId)
      const last = messages.filter((m) => m.info.role === "assistant").at(-1)!
      if (last.info.role !== "assistant") throw Error("Expected actual assistant reply")
      expect(last.info).toMatchObject({ role: "assistant", finish })
      expect(response).toMatchObject({ stopReason, usage: { totalTokens: last.info.tokens.total } })
      expect(messages.filter((m) => m.info.role === "user").map((m) => m.info.id)).toContain(last.info.parentID)
      expect(env.requests).toContainEqual({ model, stream: true })
      expect(env.requests.every((request) => request.stream === true)).toBe(true)
      expect(
        last.parts
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join(""),
      ).toBe("Actual partial output")
      console.log(JSON.stringify({ entry, model, response, messages, requests: env.requests, updates: env.updates }))
    }, 60_000)
  }

  test(`ACP ${entry} exposes its persisted Provider error and accepts a later independent turn`, async () => {
    await using env = await environment()
    const sessionId = await env.create("error")
    const response = await env.client
      .prompt({
        sessionId,
        prompt: [{ type: "text", text: entry === "command" ? "/inspect fail this input" : "fail this input" }],
      })
      .catch((error) => error)
    const failed = (await env.messages(sessionId)).filter((m) => m.info.role === "assistant").at(-1)!
    if (failed.info.role !== "assistant") throw Error("Expected actual failed reply")
    const originalResponseBody = failed.info.error?.name === "APIError" ? failed.info.error.data.responseBody : undefined
    expect(failed.info).toMatchObject({
      finish: "error",
      error: {
        name: "APIError",
        data: {
          message: "Owned ACP stream failed after partial output",
          isRetryable: false,
        },
      },
    })
    if (failed.info.error?.name !== "APIError") throw Error("Expected the canonical Provider API error")
    expect(JSON.parse(originalResponseBody!)).toEqual({
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "owned_failure",
        message: "Owned ACP stream failed after partial output",
      },
      data: {
        message: "Owned ACP stream failed after partial output",
        type: "invalid_request_error",
        code: "owned_failure",
      },
    })
    expect(response).toMatchObject({
      code: -32603,
      data: {
        sessionID: sessionId,
        inputMessageID: failed.info.parentID,
        finalMessageID: failed.info.id,
        error: failed.info.error,
      },
    })
    expect(
      failed.parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join(""),
    ).toBe("Actual partial output")
    await env.client.setSessionConfigOption({ sessionId, configId: "model", value: "acp-terminal/normal" })
    expect(
      await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "independent next input" }] }),
    ).toMatchObject({ stopReason: "end_turn" })
    const persisted = (await env.messages(sessionId)).find((m) => m.info.id === failed.info.id)
    expect(persisted).toEqual(failed)
    console.log(
      JSON.stringify({
        entry,
        model: "error",
        response,
        messages: await env.messages(sessionId),
        requests: env.requests,
      }),
    )
  }, 60_000)

  test(`ACP ${entry} cancellation closes the actual stream and returns cancelled`, async () => {
    await using env = await environment()
    const sessionId = await env.create("cancel")
    const abort = spyOn(env.sdk.session, "abort")
    const response = env.client
      .prompt({
        sessionId,
        prompt: [{ type: "text", text: entry === "command" ? "/inspect cancellable input" : "cancellable input" }],
      })
      .catch((error) => error)
    await env.cancelStarted
    await env.client.cancel({ sessionId })
    const result = await response
    expect(result).toMatchObject({ stopReason: "cancelled" })
    await env.cancelClosed
    const failed = (await env.messages(sessionId)).filter((m) => m.info.role === "assistant").at(-1)!
    if (failed.info.role !== "assistant") throw new Error("Expected cancelled assistant")
    expect(abort.mock.calls.map(([input]) => input)).toEqual([
      { sessionID: sessionId, directory: env.project.path, expectedInputMessageID: failed.info.parentID },
    ])
    abort.mockRestore()
    expect(failed.info).toMatchObject({
      role: "assistant", finish: "error", error: { name: "MessageAbortedError" }, time: { completed: expect.any(Number) },
    })
    await env.client.setSessionConfigOption({ sessionId, configId: "model", value: "acp-terminal/normal" })
    const liveCursor = env.updates.length
    expect(
      await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "independent turn after cancellation" }] }),
    ).toMatchObject({ stopReason: "end_turn" })
    const messages = await env.messages(sessionId)
    expect(messages.find((m) => m.info.id === failed.info.id)).toEqual(failed)
    const reply = messages.at(-1)!
    const live = env.updates.slice(liveCursor).flatMap(({ update }) =>
      update.sessionUpdate === "agent_message_chunk" ? [update] : [],
    )
    expect(live).toMatchObject([{
      sessionUpdate: "agent_message_chunk",
      messageId: reply.info.id,
      content: { type: "text", text: "Actual partial output" },
    }])

    const replayCursor = env.updates.length
    await env.client.loadSession({ cwd: env.project.path, sessionId, mcpServers: [] })
    const replayedUsers = env.updates.slice(replayCursor).flatMap(({ update }) =>
      update.sessionUpdate === "user_message_chunk" ? [update] : [],
    )
    const [firstUser, secondUser] = messages.filter((message) => message.info.role === "user")
    expect(replayedUsers).toMatchObject([
      { messageId: firstUser.info.id, content: { type: "text", text: "cancellable input" } },
      { messageId: secondUser.info.id, content: { type: "text", text: "independent turn after cancellation" } },
    ])
  }, 60_000)
}

test("ACP streams typed reasoning and text chunks with their stored reply identity", async () => {
  const delivered = Promise.withResolvers<void>()
  await using env = await environment({
    deltas: [{ reasoning_content: "Read notes." }, { content: "Report" }, { content: " ready." }],
    sessionUpdate({ update }) {
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text" && update.content.text === " ready.") {
        delivered.resolve()
      }
    },
  })
  const sessionId = await env.create("normal")
  const response = await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Review notes." }] })
  expect(response).toMatchObject({ stopReason: "end_turn" })
  await withTimeout(delivered.promise, 10_000, "ACP final text delta")
  const reply = (await env.messages(sessionId)).at(-1)!
  const chunks = env.updates.flatMap(({ update }) =>
    update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk" ? [update] : [],
  )
  expect(chunks).toMatchObject([
    { sessionUpdate: "agent_thought_chunk", messageId: reply.info.id, content: { type: "text", text: "Read notes." } },
    { sessionUpdate: "agent_message_chunk", messageId: reply.info.id, content: { type: "text", text: "Report" } },
    { sessionUpdate: "agent_message_chunk", messageId: reply.info.id, content: { type: "text", text: " ready." } },
  ])
  expect(reply.parts.filter(p => p.type === "reasoning" || p.type === "text")).toMatchObject([
    { type: "reasoning", text: "Read notes." }, { type: "text", text: "Report ready." },
  ])
}, 60_000)

test("ACP preserves separate outcomes in parallel Sessions across Projects", async () => {
  await using peer = await memoryProject("acp-second-project")
  await using env = await environment()
  await fs.mkdir(path.join(peer.path, ".opencorvus"), { recursive: true })
  await fs.copyFile(ConfigPaths.projectFile(env.project.path), ConfigPaths.projectFile(peer.path))
  const failedID = await env.create("error")
  const localID = await env.create("normal")
  const peerID = await env.create("normal", peer.path)
  const results = await Promise.allSettled(
    [failedID, localID, peerID].map((sessionId) =>
      env.client.prompt({
        sessionId,
        prompt: [{ type: "text", text: `Independent input for ${sessionId}` }],
      }),
    ),
  )
  expect(results[0]).toMatchObject({ status: "rejected", reason: { code: -32603, data: { sessionID: failedID } } })
  expect(results.slice(1)).toMatchObject([
    { status: "fulfilled", value: { stopReason: "end_turn" } },
    { status: "fulfilled", value: { stopReason: "end_turn" } },
  ])
  for (const [sessionID, directory, finish] of [
    [failedID, env.project.path, "error"],
    [localID, env.project.path, "stop"],
    [peerID, peer.path, "stop"],
  ]) {
    const messages = await env.messages(sessionID, directory)
    const user = messages.find((m) => m.info.role === "user")!
    const final = messages.filter((m) => m.info.role === "assistant").at(-1)!
    expect(final.info).toMatchObject({ sessionID, parentID: user.info.id, finish, path: { cwd: directory } })
  }
}, 60_000)

test("ACP selects the declared model and complete variant from a slash-delimited option", async () => {
  await using env = await environment({
    variants: {
      "audit/deep": { reasoningEffort: "high" },
      nested: { reasoningEffort: "low" },
      default: { reasoningEffort: "medium" },
    },
  })
  const { sessionId, configOptions } = await env.client.newSession({ cwd: env.project.path, mcpServers: [] })
  const picker = configOptions?.find(item => item.id === "model")
  if (picker?.type !== "select") throw new Error("Expected a model selector")
  const values = picker.options.flatMap(item => "value" in item ? [item.value] : [])
  const select = (value: string) => env.client.setSessionConfigOption({ sessionId, configId: "model", value })
  const run = (text: string) => env.client.prompt({ sessionId, prompt: [{ type: "text", text }] })
  const deep = "acp-terminal/normal/audit/deep"
  expect(values).toContain(deep)
  const selected = await select(deep)
  expect(selected._meta).toMatchObject({
    opencorvus: {
      modelId: "acp-terminal/normal", variant: "audit/deep",
      availableVariants: ["low", "medium", "high", "audit/deep"],
    },
  })
  expect(await run("/inspect Read carefully.")).toMatchObject({ stopReason: "end_turn" })
  const nested = "acp-terminal/normal/nested"
  expect(values.filter(value => value === nested)).toEqual([nested])
  expect((await select(nested))._meta).toMatchObject({ opencorvus: { modelId: nested, variant: null } })
  expect(await run("Continue.")).toMatchObject({ stopReason: "end_turn" })
  const history = await env.messages(sessionId)
  expect(history.map(({ info }) => info.role === "user" ? info.model.modelID : info.modelID)).toEqual([
    "normal", "normal", "normal/nested", "normal/nested",
  ])
  expect(env.modelInputs.filter(body => body.tools?.length)).toMatchObject([
    { model: "normal", stream: true, reasoning_effort: "high" }, { model: "normal/nested", stream: true },
  ])
}, 120_000)

test("ACP keeps the selected model variant for ordinary prompts and registered commands", async () => {
  await using env = await environment({
    variants: { review: { reasoningEffort: "high" }, brief: { reasoningEffort: "low" } },
  })
  const sessionId = await env.create("normal/review")
  const send = (text: string) => env.client.prompt({ sessionId, prompt: [{ type: "text", text }] })
  expect(await send("Check the note.")).toMatchObject({ stopReason: "end_turn" })
  expect(await send("/inspect Check the source.")).toMatchObject({ stopReason: "end_turn" })
  await env.client.setSessionConfigOption({ sessionId, configId: "model", value: "acp-terminal/normal/brief" })
  expect(await send("/review-note")).toMatchObject({ stopReason: "end_turn" })
  const history = await env.messages(sessionId)
  expect(history.map(({ info }) => [info.role, info.variant])).toEqual([
    ["user", "review"], ["assistant", "review"],
    ["user", "review"], ["assistant", "review"],
    ["user", "brief"], ["assistant", "brief"],
  ])
  // The title and memory requests share the endpoint. Only the assistant receives the session tools.
  const prompts = env.modelInputs.filter(body => body.tools?.length)
  expect(prompts.map(body => [
    body.messages.findLast(message => message.role === "user")?.content, body.reasoning_effort,
  ])).toEqual([
    ["Check the note.", "high"],
    ["Check the source.", "high"],
    ["Review the note.", "low"],
  ])
}, 120_000)

test("ACP resolves a registered compact by name after the initial command announcement", async () => {
  const announced = Promise.withResolvers<void>()
  await using env = await environment({ sessionUpdate(event) {
    if (event.update.sessionUpdate === "available_commands_update") announced.resolve()
  } })
  const sessionId = await env.create("normal")
  await withTimeout(announced.promise, 10_000, "initial command announcement")
  const root = path.join(env.project.path, ".claude", "commands")
  const selected = path.join(root, "compact.md")
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(selected, "Summarize $1.")
  await fs.writeFile(path.join(root, "audit.md"), "Audit project notes.")
  using reads = spyOn(Filesystem, "readText")
  const publish = Bus.publish
  const attempts: string[] = []
  using notifications = spyOn(Bus, "publish").mockImplementation((event, properties, options) => {
    if (event.type === Command.Event.Executed.type) {
      attempts.push(event.type)
      throw new Error("observer offline")
    }
    return publish(event, properties, options)
  })
  const reply = await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "/compact weekly changes" }] })
  expect(attempts).toEqual([Command.Event.Executed.type])
  expect(reply.stopReason).toBe("end_turn")
  const [input, answer] = await env.messages(sessionId)
  expect(input.parts).toMatchObject([{ type: "text", text: "Summarize weekly changes." }])
  expect(answer.info).toMatchObject({ parentID: input.info.id, finish: "stop" })
  const prompt = env.modelInputs.find(body => body.tools?.length)
  expect(prompt?.messages.findLast(item => item.role === "user")?.content).toBe("Summarize weekly changes.")
  const opened = reads.mock.calls.map(([file]) => file).filter(file => file.startsWith(root + path.sep))
  expect([...new Set(opened)]).toEqual([selected])
}, 90_000)

test("ACP exposes a real HTTP missing-session error and an invalid command", async () => {
  await using env = await environment()
  const sessionId = await env.create("normal")
  await expect(
    env.client.prompt({ sessionId, prompt: [
      { type: "text", text: "/undefined_command" },
      { type: "resource", resource: { uri: "file:///editor/notes.bin", blob: "invalid-base64!" } },
    ] }),
  ).rejects.toMatchObject({ code: -32602, data: { command: "undefined_command" } })
  await env.sdk.session.delete({ sessionID: sessionId, directory: env.project.path }, { throwOnError: true })
  await expect(
    env.client.prompt({ sessionId, prompt: [{ type: "text", text: "This Session was deleted" }] }),
  ).rejects.toMatchObject({ code: -32603, data: { sessionID: sessionId, error: { name: "NotFoundError" } } })
}, 60_000)

test("ACP announces command input hints after attaching session connections and executes the selected commands", async () => {
  let notification = Promise.withResolvers<SessionNotification>()
  await using env = await environment({
    sessionUpdate(update) {
      if (update.update.sessionUpdate === "available_commands_update") notification.resolve(update)
    },
  })
  const cwd = env.project.path
  const descriptions = {
    editor_new: "New session report",
    editor_load: "Loaded session report",
    editor_fork: "Forked session report",
    editor_resume: "Resumed session report",
  }
  const attached = (name: keyof typeof descriptions) => [
    {
      name,
      command: process.execPath,
      args: [path.join(import.meta.dir, "fixture/acp-editor-mcp.ts"), descriptions[name]],
      env: [],
    },
  ]
  const expected = [
    { name: "init", description: "create/update AGENTS.md", input: { hint: "[arguments]" } },
    {
      name: "review",
      description: "review changes [commit|branch|pr], defaults to uncommitted",
      input: { hint: "[arguments]" },
    },
    { name: "inspect", description: "Owned ACP command", input: { hint: "[arguments]" } },
    { name: "review-note", description: "Review the project note" },
  ]
  async function announce(name: keyof typeof descriptions, start: () => Promise<unknown>) {
    notification = Promise.withResolvers<SessionNotification>()
    const response = await start()
    const update = await withTimeout(notification.promise, 10_000, `${name} command announcement`)
    const prompts = [{ name: `${name}:editor_report`, description: descriptions[name], input: { hint: "<date> [scope]" } }]
    expect(response).toMatchObject({ sessionId: update.sessionId })
    expect(update.update).toEqual({
      sessionUpdate: "available_commands_update",
      availableCommands: [...expected, ...prompts, { name: "compact", description: "compact the session" }],
    })
    return update.sessionId
  }

  const sessionId = await announce("editor_new", () => env.client.newSession({ cwd, mcpServers: attached("editor_new") }))
  await announce("editor_load", () => env.client.loadSession({ cwd, sessionId, mcpServers: attached("editor_load") }))
  await announce("editor_fork", () => env.client.unstable_forkSession({ cwd, sessionId, mcpServers: attached("editor_fork") }))
  await announce("editor_resume", () => env.client.resumeSession({ cwd, sessionId, mcpServers: attached("editor_resume") }))

  const literal = "Selected  command input\nnext\tline"
  const reply = await env.client.prompt({
    sessionId,
    prompt: [
      { type: "text", text: "/inspect \tSelected  command " },
      { type: "text", text: "input\nnext\tline" },
    ],
  })
  expect(reply).toMatchObject({ stopReason: "end_turn" })
  expect(env.requests).toContainEqual({ model: "normal", stream: true })
  const user = (await env.messages(sessionId)).find((message) => message.info.role === "user")
  expect(user?.info).toMatchObject({
    extra: { project_memory_user_input: { surface: "session.command", literalText: `/inspect ${literal}` } },
  })
  expect(user?.parts).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: "text", text: literal })]),
  )

  const promptName = "editor_resume:editor_report"
  for (const [argument, expected] of [
    ['2026-11-12 "field  guide"', "Read the 2026-11-12 report for field  guide."],
    ["2026-11-13", "Read the 2026-11-13 report for all topics."],
    ["2026-11-14 O'Reilly 6\"", "Read the 2026-11-14 report for O'Reilly 6\"."],
  ]) {
    const response = await env.client.prompt({ sessionId, prompt: [{ type: "text", text: `/${promptName} ${argument}` }] })
    expect(response).toMatchObject({ stopReason: "end_turn" })
    const input = (await env.messages(sessionId)).filter((message) => message.info.role === "user").at(-1)
    expect(input?.parts).toEqual(expect.arrayContaining([expect.objectContaining({ type: "text", text: expected })]))
  }
  for (const [argument, reason] of [["", "missing_required"], ["tomorrow", "invalid"]]) {
    await expect(env.client.prompt({ sessionId, prompt: [{ type: "text", text: `/${promptName} ${argument}` }] }))
      .rejects.toMatchObject({ code: -32602, data: { error: { name: "CommandArgumentsError", data: { command: promptName, reason } } } })
  }
}, 60_000)

test("ACP registered commands preserve embedded context and canonical image bytes in the same turn", async () => {
  await using env = await environment()
  const cwd = env.project.path
  await fs.writeFile(path.join(cwd, "host-reference.txt"), "Local sample referenced by the remote text.\n")
  const { sessionId } = await env.client.newSession({
    cwd,
    mcpServers: [
      {
        name: "editor_report",
        command: process.execPath,
        args: [path.join(import.meta.dir, "fixture/acp-editor-mcp.ts"), "Report with attached context"],
        env: [],
      },
    ],
  })
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg=="
  const notes = "# Inspection notes\n\nValve A42 was inspected.\n"
  const scope = "reference @host-reference.txt and !`echo mcp-data`"
  const remoteText = `Read the 2026-11-20 report for ${scope}.`
  const response = await env.client.prompt({
    sessionId,
    prompt: [
      { type: "text", text: `/editor_report:editor_report 2026-11-20 "${scope}"` },
      { type: "resource", resource: { uri: "file:///notes.md", text: notes } },
      { type: "image", mimeType: "image/png", uri: "file:///panel.png", data: image },
    ],
  })
  expect(response.stopReason).toBe("end_turn")
  const [input, reply] = await env.messages(sessionId)
  expect(input.info.role).toBe("user")
  expect(reply.info).toMatchObject({ role: "assistant", parentID: input.info.id, finish: "stop" })
  expect(input.parts).toEqual([
    expect.objectContaining({ type: "text", text: remoteText }),
    expect.objectContaining({ type: "text", text: notes }),
    expect.objectContaining({ type: "file", filename: "panel.png", mime: "image/png" }),
  ])
  const file = input.parts.find((part) => part.type === "file")!
  const { data: session } = await env.sdk.session.get({ sessionID: sessionId, directory: cwd }, { throwOnError: true })
  const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: file.url, mime: file.mime })
  expect(stored.bytes).toEqual(Buffer.from(image, "base64"))

  const cursor = env.updates.length
  await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
  const replayedUserContent = (from: number, ownerSessionID: string) => env.updates.slice(from).flatMap((notification) => {
    if (notification.sessionId !== ownerSessionID || notification.update.sessionUpdate !== "user_message_chunk") return []
    return [notification.update]
  })
  const userContent = (messageId: string) => [
    { messageId, content: { type: "text", text: remoteText } },
    { messageId, content: { type: "text", text: notes } },
    { messageId, content: { type: "image", mimeType: "image/png", data: image } },
  ]
  expect(replayedUserContent(cursor, sessionId)).toMatchObject(userContent(input.info.id))

  const forkCursor = env.updates.length
  const forked = await env.client.unstable_forkSession({ cwd, sessionId, mcpServers: [] })
  const [forkedInput, forkedReply] = await env.messages(forked.sessionId)
  expect(forkedReply.info).toMatchObject({ role: "assistant", parentID: forkedInput.info.id, finish: "stop" })
  expect(replayedUserContent(forkCursor, forked.sessionId)).toMatchObject(userContent(forkedInput.info.id))
}, 60_000)

for (const entry of ["prompt", "command"] as const) {
  test(`ACP ${entry} preserves declared media links and plain text context`, async () => {
    await using env = await environment()
    const cwd = env.project.path
    const sessionId = await env.create("normal")
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg==",
      "base64",
    )
    const imagePath = path.join(cwd, "inspection")
    const notesPath = path.join(cwd, "notes.txt")
    await fs.writeFile(imagePath, image)
    await fs.writeFile(notesPath, "The original inspection note.\n")
    expect(await env.client.prompt({ sessionId, prompt: [
      { type: "text", text: entry === "command" ? "/inspect Review the linked image." : "Review the linked image." },
      { type: "resource_link", uri: pathToFileURL(imagePath).href, name: "Inspection capture", mimeType: "image/png" },
      { type: "resource_link", uri: pathToFileURL(notesPath).href, name: "Inspection note" },
    ] })).toMatchObject({ stopReason: "end_turn" })
    const [input, reply] = await env.messages(sessionId)
    expect(reply.info).toMatchObject({ role: "assistant", parentID: input.info.id, finish: "stop" })
    const file = input.parts.find((part) => part.type === "file" && part.mime === "image/png")
    if (file?.type !== "file") throw new Error("Expected the declared image attachment")
    expect(file).toMatchObject({ type: "file", filename: "Inspection capture", mime: "image/png" })
    expect(input.parts).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringContaining("The original inspection note.") }))
    const { data: session } = await env.sdk.session.get({ sessionID: sessionId, directory: cwd }, { throwOnError: true })
    const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: file.url, mime: file.mime })
    expect(stored.bytes).toEqual(image)

    const cursor = env.updates.length
    await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
    const images = env.updates.slice(cursor).flatMap(({ update }) =>
      update.sessionUpdate === "user_message_chunk" && update.content.type === "image" ? [update] : [],
    )
    expect(images).toMatchObject([{
      messageId: input.info.id, content: { type: "image", mimeType: "image/png", data: image.toString("base64") },
    }])
  }, 60_000)
}

for (const entry of ["prompt", "command"] as const) {
  test(`ACP ${entry} preserves embedded resources with optional media types`, async () => {
    await using env = await environment()
    const sessionId = await env.create("normal")
    const cwd = env.project.path
    const resources = [
      { filename: "untyped packet.bin", bytes: Buffer.from([0, 255, 13, 10, 41]), mimeType: undefined },
      { filename: "nullable packet.bin", bytes: Buffer.from([0, 255, 13, 10, 42]), mimeType: null },
      { filename: "declared note.txt", bytes: Buffer.from("The editor supplied this text.\n"), mimeType: "text/plain" },
      { filename: "empty packet.bin", bytes: Buffer.alloc(0), mimeType: undefined },
      { filename: "nullable empty.bin", bytes: Buffer.alloc(0), mimeType: null },
      { filename: "empty note.txt", bytes: Buffer.alloc(0), mimeType: "text/plain" },
    ]
    expect(await env.client.prompt({
      sessionId,
      prompt: [
        { type: "text", text: entry === "command" ? "/inspect Inspect these resources." : "Inspect these resources." },
        { type: "resource", resource: { uri: "file:///editor/empty-context.txt", text: "" } },
        ...resources.map((resource) => ({
          type: "resource" as const,
          resource: {
            uri: pathToFileURL(path.join(cwd, resource.filename)).href,
            blob: resource.bytes.toString("base64"),
            ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
          },
        })),
      ],
    })).toMatchObject({ stopReason: "end_turn" })
    const [input, reply] = await env.messages(sessionId)
    expect(reply.info).toMatchObject({ role: "assistant", parentID: input.info.id, finish: "stop" })
    expect(input.parts).toContainEqual(expect.objectContaining({ type: "text", text: "" }))
    const files = input.parts.filter((part) => part.type === "file")
    expect(files.map(({ filename, mime }) => ({ filename, mime }))).toEqual(resources.map((resource) => ({
      filename: resource.filename,
      mime: resource.mimeType ?? "application/octet-stream",
    })))
    const { data: session } = await env.sdk.session.get({ sessionID: sessionId, directory: cwd }, { throwOnError: true })
    for (const [index, file] of files.entries()) {
      const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: file.url, mime: file.mime })
      expect(stored.bytes).toEqual(resources[index].bytes)
    }
    expect(env.requests).toContainEqual({ model: "normal", stream: true })

    const cursor = env.updates.length
    await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
    const replay = env.updates.slice(cursor).flatMap(({ update }) =>
      update.sessionUpdate === "user_message_chunk" && update.content.type === "resource" ? [update] : [],
    )
    expect(replay).toEqual(expect.arrayContaining(resources.map((resource) => expect.objectContaining({
      messageId: input.info.id,
      content: expect.objectContaining({
        type: "resource",
        resource: expect.objectContaining({
          mimeType: resource.mimeType ?? "application/octet-stream",
          ...(resource.mimeType === "text/plain"
            ? { text: resource.bytes.toString("utf8") }
            : { blob: resource.bytes.toString("base64") }),
        }),
      }),
    }))))
    expect(env.updates.slice(cursor)).toContainEqual(expect.objectContaining({
      sessionId,
      update: expect.objectContaining({
        sessionUpdate: "user_message_chunk", messageId: input.info.id, content: { type: "text", text: "" },
      }),
    }))
  }, 60_000)
}

test("ACP loads, forks and resumes canonical empty originals with their real message identities", async () => {
  await using env = await environment()
  const cwd = env.project.path
  const sessionId = await env.create("normal")
  const files: FilePartInput[] = []
  for (const filename of ["empty packet.bin", "empty note.txt"]) {
    const mime = filename.endsWith(".txt") ? "text/plain" : "application/octet-stream"
    const { data: reference } = await env.sdk.attachment.create(
      { directory: cwd, filename, body: new Blob([], { type: mime }) },
      { headers: { "Content-Type": mime }, throwOnError: true },
    )
    expect(reference).toMatchObject({ size: 0, mime, filename })
    files.push({ type: "file" as const, url: reference.url, mime, filename })
  }
  await env.sdk.session.prompt({
    sessionID: sessionId, directory: cwd, messageID: Identifier.ascending("message"),
    model: { providerID: "acp-terminal", modelID: "normal" },
    parts: [{ type: "text", text: "Inspect the original empty files." }, { type: "text", text: "" }, ...files],
  }, { throwOnError: true })
  const [input, reply] = await env.messages(sessionId)
  expect(reply.info).toMatchObject({ parentID: input.info.id, finish: "stop" })

  const verifyReplay = (from: number, ownerID: string, messageID: string) => {
    const replay = env.updates.slice(from).flatMap(({ sessionId, update }) =>
      sessionId === ownerID && update.sessionUpdate === "user_message_chunk" ? [update] : [],
    )
    expect(replay).toEqual(expect.arrayContaining([
      expect.objectContaining({ messageId: messageID, content: { type: "text", text: "" } }),
      expect.objectContaining({ messageId: messageID, content: {
        type: "resource", resource: { uri: env.sdk.resourceUrl(files[0].url), mimeType: "application/octet-stream", blob: "" },
      } }),
      expect.objectContaining({ messageId: messageID, content: {
        type: "resource", resource: { uri: env.sdk.resourceUrl(files[1].url), mimeType: "text/plain", text: "" },
      } }),
    ]))
  }
  const cursor = env.updates.length
  await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
  verifyReplay(cursor, sessionId, input.info.id)
  const forkCursor = env.updates.length
  const forked = await env.client.unstable_forkSession({ cwd, sessionId, mcpServers: [] })
  const [forkedInput, forkedReply] = await env.messages(forked.sessionId)
  expect(forkedReply.info).toMatchObject({ parentID: forkedInput.info.id, finish: "stop" })
  verifyReplay(forkCursor, forked.sessionId, forkedInput.info.id)
  for (const ownerID of [sessionId, forked.sessionId]) {
    const { data: owner } = await env.sdk.session.get({ sessionID: ownerID, directory: cwd }, { throwOnError: true })
    for (const part of (await env.messages(ownerID))[0].parts.filter((part) => part.type === "file")) {
      const stored = await AttachmentStore.readVerifiedReference({ projectID: owner.projectID, url: part.url, mime: part.mime })
      expect(stored.bytes).toEqual(Buffer.alloc(0))
    }
    await env.client.resumeSession({ cwd, sessionId: ownerID, mcpServers: [] })
    expect(await env.client.prompt({ sessionId: ownerID, prompt: [{ type: "text", text: "Continue this exact session." }] }))
      .toMatchObject({ stopReason: "end_turn" })
    const [nextInput, nextReply] = (await env.messages(ownerID)).slice(-2)
    expect(nextReply.info).toMatchObject({ parentID: nextInput.info.id, finish: "stop" })
  }
}, 60_000)

test("ACP session initialization uses the saved root model through actual streamed turns", async () => {
  await using env = await environment()
  const cwd = env.project.path
  const created = await env.client.newSession({ cwd, mcpServers: [] })
  const sessionId = created.sessionId
  const { data: saved } = await env.sdk.session.config.update({
    sessionID: sessionId, directory: cwd, model: "acp-terminal/scoped",
  }, { throwOnError: true })
  expect(saved.config.model).toBe("acp-terminal/scoped")
  expect(saved.origin.model).toBe("session")

  const verifyTurn = async (ownerID: string, state: Pick<LoadSessionResponse, "configOptions">) => {
    expect(state.configOptions?.find((option) => option.id === "model"))
      .toMatchObject({ currentValue: "acp-terminal/scoped" })
    expect(await env.client.prompt({ sessionId: ownerID, prompt: [{ type: "text", text: "Use the saved session model." }] }))
      .toMatchObject({ stopReason: "end_turn" })
    const [input, reply] = (await env.messages(ownerID)).slice(-2)
    expect(input.info).toMatchObject({ role: "user", model: { providerID: "acp-terminal", modelID: "scoped" } })
    expect(reply.info).toMatchObject({ role: "assistant", parentID: input.info.id, providerID: "acp-terminal", modelID: "scoped", finish: "stop" })
  }
  await verifyTurn(sessionId, await env.client.loadSession({ cwd, sessionId, mcpServers: [] }))
  await verifyTurn(sessionId, await env.client.resumeSession({ cwd, sessionId, mcpServers: [] }))
  const forked = await env.client.unstable_forkSession({ cwd, sessionId, mcpServers: [] })
  await verifyTurn(forked.sessionId, forked)
  await verifyTurn(forked.sessionId, await env.client.loadSession({ cwd, sessionId: forked.sessionId, mcpServers: [] }))
  const independent = await env.client.newSession({ cwd, mcpServers: [] })
  expect(independent.configOptions?.find((option) => option.id === "model"))
    .toMatchObject({ currentValue: "acp-terminal/normal" })
  const explicit = await env.client.setSessionConfigOption({
    sessionId: independent.sessionId, configId: "model", value: "acp-terminal/scoped",
  })
  await verifyTurn(independent.sessionId, explicit)
  expect(env.requests).toContainEqual({ model: "scoped", stream: true })
}, 60_000)

for (const experience of ["chat", "work"] as const) {
  test(`ACP restores the fixed ${experience} identity and the actual standalone fork through streamed turns`, async () => {
    await using env = await environment()
    const cwd = env.project.path
    const created = await env.sdk.coding[experience].session.create({ directory: cwd, model: "acp-terminal/normal" }, { throwOnError: true })
    const sessionId = created.data.session.id
    const expectBoundMode = (state: Pick<LoadSessionResponse, "modes">) => {
      expect({ current: state.modes?.currentModeId, choices: state.modes?.availableModes.map((mode) => mode.id) })
        .toEqual({ current: experience, choices: [experience] })
    }
    expectBoundMode(await env.client.loadSession({ cwd, sessionId, mcpServers: [] }))
    expect(await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Continue this real conversation." }] }))
      .toMatchObject({ stopReason: "end_turn" })
    expectBoundMode(await env.client.loadSession({ cwd, sessionId, mcpServers: [] }))
    expectBoundMode(await env.client.resumeSession({ cwd, sessionId, mcpServers: [] }))
    const [input, reply] = await env.messages(sessionId)
    expect(input.info).toMatchObject({ role: "user", agent: experience })
    expect(reply.info).toMatchObject({ role: "assistant", agent: experience, parentID: input.info.id, finish: "stop" })

    const checkFixedMode = async (sessionId: string) => {
      await expect(env.client.setSessionMode({ sessionId, modeId: "coding" })).rejects.toMatchObject({
        code: -32602,
        data: { sessionId, modeId: "coding", availableModeIds: [experience] },
      })
    }
    await checkFixedMode(sessionId)
    const forked = await env.client.unstable_forkSession({ cwd, sessionId, mcpServers: [] })
    expectBoundMode(forked)
    const forkInfo = await env.sdk.session.get({ directory: cwd, sessionID: forked.sessionId }, { throwOnError: true })
    expect(forkInfo.data).toMatchObject({
      kind: "assistant",
      metadata: {
        conversation: { experience, surface: "right-sidebar" },
        fork: { sourceSessionID: sessionId, rootSessionID: sessionId },
      },
    })
    await checkFixedMode(forked.sessionId)
    expect(await env.client.prompt({ sessionId: forked.sessionId, prompt: [{ type: "text", text: "Continue the independent fork." }] }))
      .toMatchObject({ stopReason: "end_turn" })
    const [forkInput, forkReply] = (await env.messages(forked.sessionId)).slice(-2)
    expect(forkInput.info).toMatchObject({ sessionID: forked.sessionId, role: "user", agent: experience })
    expect(forkReply.info).toMatchObject({ role: "assistant", agent: experience, parentID: forkInput.info.id, finish: "stop" })
    expectBoundMode(await env.client.resumeSession({ cwd, sessionId: forked.sessionId, mcpServers: [] }))
    expectBoundMode(await env.client.loadSession({ cwd, sessionId, mcpServers: [] }))
    expect(await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Continue the unchanged original role." }] }))
      .toMatchObject({ stopReason: "end_turn" })
    const [continuedInput, continuedReply] = (await env.messages(sessionId)).slice(-2)
    expect(continuedInput.info).toMatchObject({ agent: experience })
    expect(continuedReply.info).toMatchObject({ agent: experience, parentID: continuedInput.info.id, finish: "stop" })
  }, 60_000)
}

test("ACP restores a publicly selected hidden primary on a standalone session", async () => {
  await using env = await environment()
  const cwd = env.project.path
  const created = await env.client.newSession({ cwd, mcpServers: [] })
  expect({ current: created.modes?.currentModeId, choices: created.modes?.availableModes.map((mode) => mode.id) })
    .toEqual({ current: "coding", choices: ["coding"] })
  const sessionId = created.sessionId
  const first = await env.sdk.session.prompt({
    directory: cwd, sessionID: sessionId, messageID: Identifier.ascending("message"), agent: "chat", model: { providerID: "acp-terminal", modelID: "normal" },
    parts: [{ type: "text", text: "Use the explicitly requested Chat primary." }],
  }, { throwOnError: true })
  expect(first.data.info).toMatchObject({ role: "assistant", agent: "chat", finish: "stop" })
  const loaded = await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
  expect({ current: loaded.modes?.currentModeId, choices: loaded.modes?.availableModes.map((mode) => mode.id) })
    .toEqual({ current: "chat", choices: ["coding", "chat"] })
  await env.client.setSessionMode({ sessionId, modeId: "coding" })
  await env.client.setSessionMode({ sessionId, modeId: "chat" })
  expect(await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Continue with the restored Chat primary." }] }))
    .toMatchObject({ stopReason: "end_turn" })
  const [input, reply] = (await env.messages(sessionId)).slice(-2)
  expect(input.info).toMatchObject({ role: "user", agent: "chat" })
  expect(reply.info).toMatchObject({ role: "assistant", agent: "chat", parentID: input.info.id, finish: "stop" })
}, 60_000)

test("ACP session discovery pages tied timestamps and preserves directory scope", async () => {
  await using env = await environment()
  await using other = await memoryProject()
  const updated = Date.now()
  const timestamp = new Date(updated).toISOString()
  const seed = (directory: string, count: number) => Instance.provide({
    directory,
    fn: () => Database.immediateTransaction((db) => Array.from({ length: count }, (_, index) => {
      const session = Session.prepareRootNext({ kind: "assistant", directory: Instance.directory, title: `Thread ${index + 1}` })
      session.time = { created: updated, updated, ...(index === 0 ? { archived: updated } : {}) }
      return Session.persistPreparedNextInTransaction(db, session)
    })),
  })
  const primary = await seed(env.project.path, 103)
  const independent = await seed(other.path, 1)
  const entry = (session: Session.Info) => ({ sessionId: session.id, cwd: session.directory, title: session.title, updatedAt: timestamp })
  const byDescendingID = (rows: Session.Info[]) => {
    const entries = new Map(rows.map((row) => [row.id, entry(row)]))
    return [...entries.keys()].sort().reverse().map((id) => entries.get(id)!)
  }
  const expected = byDescendingID(primary)
  const first = await env.client.listSessions({ cwd: env.project.path })
  expect(first.sessions).toEqual(expected.slice(0, 100))
  expect(first.nextCursor).toEqual(expect.any(String))
  const second = await env.client.listSessions({ cwd: env.project.path, cursor: first.nextCursor })
  expect(second.sessions).toEqual(expected.slice(100))
  expect(await env.client.listSessions({ cwd: other.path })).toEqual({ sessions: independent.map(entry) })

  const global = byDescendingID([...primary, ...independent])
  const globalFirst = await env.client.listSessions({})
  expect(globalFirst.sessions).toEqual(global.slice(0, 100))
  expect(globalFirst.nextCursor).toEqual(expect.any(String))
  expect((await env.client.listSessions({ cursor: globalFirst.nextCursor })).sessions).toEqual(global.slice(100))
}, 60_000)

test("ACP file attachments preserve display names and source selections", async () => {
  await using env = await environment()
  const cwd = env.project.path
  const sessionId = await env.create("normal")
  const imageName = "视图 %20 #1.png"
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg=="
  const notesName = "计划 50% #1.txt"
  const notes = "Original attached text.\n"
  const editorUri = new URL("zed://file/")
  editorUri.searchParams.set("path", path.join(cwd, notesName))
  const sourcePath = path.join(cwd, "source notes.txt")
  await fs.writeFile(sourcePath, "First source row.\nSecond source row.\nThird source row.\n")
  const source = pathToFileURL(sourcePath)
  source.searchParams.set("start", "2")
  source.searchParams.set("end", "2")
  const explicitName = "保留 %20 标签.txt"

  expect(await env.client.prompt({ sessionId, prompt: [
    { type: "text", text: "Read the attached files." },
    { type: "image", mimeType: "image/png", data: image, uri: `file:///editor/${encodeURIComponent(imageName)}?side=client` },
    { type: "resource", resource: { mimeType: "text/plain", uri: editorUri.href, blob: Buffer.from(notes).toString("base64") } },
    { type: "resource_link", name: explicitName, mimeType: "text/plain", uri: source.href },
  ] })).toMatchObject({ stopReason: "end_turn" })
  const [input, reply] = await env.messages(sessionId)
  expect(reply.info).toMatchObject({ role: "assistant", parentID: input.info.id, finish: "stop" })
  const files = input.parts.filter((part) => part.type === "file")
  expect(files.map(({ filename, mime }) => ({ filename, mime }))).toEqual([
    { filename: imageName, mime: "image/png" },
    { filename: notesName, mime: "text/plain" },
    { filename: explicitName, mime: "text/plain" },
  ])
  expect(files[2].url).toBe(source.href)
  expect(input.parts).toContainEqual(expect.objectContaining({ type: "text", text: expect.stringContaining("2: Second source row.") }))
  const { data: session } = await env.sdk.session.get({ sessionID: sessionId, directory: cwd }, { throwOnError: true })
  for (const [file, original] of [[files[0], Buffer.from(image, "base64")], [files[1], Buffer.from(notes)]] as const) {
    const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: file.url, mime: file.mime })
    expect(stored.bytes).toEqual(original)
  }

  const cursor = env.updates.length
  await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
  const replay = env.updates.slice(cursor).flatMap(({ update }) =>
    update.sessionUpdate === "user_message_chunk" ? [update] : [],
  )
  expect(replay).toEqual(expect.arrayContaining([
    expect.objectContaining({ messageId: input.info.id, content: expect.objectContaining({ type: "image", data: image }) }),
    expect.objectContaining({ messageId: input.info.id, content: expect.objectContaining({ type: "resource", resource: expect.objectContaining({ text: notes }) }) }),
    expect.objectContaining({ messageId: input.info.id, content: expect.objectContaining({ type: "resource_link", name: explicitName, uri: source.href }) }),
  ]))
}, 60_000)

test("ACP replays original text encodings and byte resources through load, resume and fork", async () => {
  await using env = await environment()
  const cwd = env.project.path
  const sessionId = await env.create("normal")
  const originals = [
    { mime: 'text/plain; charset="windows-1252"', bytes: Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80]), text: "Café €" },
    { mime: "text/plain; charset=gb18030", bytes: Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), text: "中文" },
    { mime: "application/schema+json; charset=utf-16be", bytes: Buffer.from('{"note":"中文"}', "utf16le").swap16(), text: '{"note":"中文"}' },
    { mime: "text/plain", bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("BOM 中文", "utf16le")]), text: "BOM 中文" },
    { mime: "text/plain; charset=x-owned-unsupported", bytes: Buffer.from("Declared source") },
    { mime: "text/plain; charset=utf-8", bytes: Buffer.from([0xc3]) },
    { mime: "application/octet-stream", bytes: Buffer.from([0x00, 0xff]) },
  ]
  expect(await env.client.prompt({ sessionId, prompt: [
    { type: "text", text: "Review the original declared text files." },
    ...originals.map((item, index) => ({ type: "resource" as const, resource: {
      uri: `file:///editor/declared-${index}.txt`, mimeType: item.mime, blob: item.bytes.toString("base64"),
    } })),
  ] })).toMatchObject({ stopReason: "end_turn" })
  const [input] = await env.messages(sessionId)
  const originalFiles = input.parts.filter(part => part.type === "file")
  for (const method of ["loadSession", "resumeSession", "unstable_forkSession"] as const) {
    if (method === "resumeSession") {
      expect(await env.client.resumeSession({ cwd, sessionId, mcpServers: [] })).toMatchObject({
        modes: { currentModeId: "coding" },
      })
    }
    const from = env.updates.length
    await env.client[method === "resumeSession" ? "loadSession" : method]({ cwd, sessionId, mcpServers: [] })
    const resources = env.updates.slice(from).flatMap(({ update }) =>
      update.sessionUpdate === "user_message_chunk" && update.content.type === "resource" ? [update.content.resource] : [],
    )
    expect(resources).toEqual(originals.map((item, index) => expect.objectContaining({
      uri: env.sdk.resourceUrl(originalFiles[index].url),
      mimeType: item.mime,
      ...(item.text === undefined ? { blob: item.bytes.toString("base64") } : { text: item.text }),
    })))
  }
  const { data: session } = await env.sdk.session.get({ sessionID: sessionId, directory: cwd }, { throwOnError: true })
  const files = input.parts.filter((part) => part.type === "file")
  expect(files.length).toBe(originals.length)
  for (let index = 0; index < files.length; index++) {
    const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: files[index].url, mime: files[index].mime })
    expect(stored.bytes).toEqual(originals[index].bytes)
  }
}, 60_000)

async function startToolReply(sessionID: string, text: string) {
  const cwd = Instance.directory
  const now = Date.now()
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
    model: { providerID: "acp-terminal", modelID: "normal" }, time: { created: now },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"), sessionID, messageID: user.id, type: "text", text,
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "assistant", author: "coding", agent: "coding",
    parentID: user.id, providerID: "acp-terminal", modelID: "normal", path: { cwd, root: cwd },
    time: { created: now + 1 }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  if (assistant.role !== "assistant") throw new Error("Expected the tool's assistant message")
  return { assistant, now }
}

test.each(["terminal", "advanced"])("a recovered tool progress delivery preserves the %s state in project and ACP streams", async phase => {
  const delivered = Promise.withResolvers<void>()
  await using env = await environment({
    sessionUpdate({ update }) {
      if (update.sessionUpdate === "tool_call_update" && update.toolCallId === "next" && update.status === "completed") {
        delivered.resolve()
      }
    },
  })
  const directory = env.project.path
  const sessionID = await env.create("normal")
  const abort = new AbortController()
  const stream = (await env.sdk.event.subscribe({ directory }, { signal: abort.signal })).stream
  try {
    expect((await withTimeout(stream.next(), 15_000, "project event connection")).value).toMatchObject({ type: "server.connected" })
    await Instance.provide({ directory, fn: async () => {
      const { assistant, now } = await startToolReply(sessionID, "Report both results.")
      const request = {
        id: Identifier.ascending("part"), sessionID, messageID: assistant.id,
        type: "tool" as const, tool: "bash", callID: "original",
      }
      const input = { command: "echo complete" }
      const time = { start: now + 2, end: now + 3 }
      await Session.updatePart({ ...request, state: { status: "running", title: "Report", input, time: { start: time.start } } })
      {
        using deferred = Bus.TestHooks.suppressAutomaticDurableDrain()
        const progress = await Session.appendToolProgress({
          sessionID, messageID: assistant.id, partID: request.id, metadata: { output: "Working" },
        })
        expect(progress.persisted).toBe(true)
      }
      const state = { status: "completed" as const, title: "Result", input, metadata: {}, output: "Done", time }
      if (phase === "terminal") await Session.updatePart({ ...request, state })
      else {
        await Session.appendToolProgress({
          sessionID, messageID: assistant.id, partID: request.id, metadata: { output: "Almost done" },
        })
        await Bus.TestHooks.disposeOwnedState()
      }
      Bus.resumeDurablePublications()
      await Bus.TestHooks.disposeOwnedState()
      if (phase === "advanced") await Session.updatePart({ ...request, state })
      await Session.updatePart({ ...request, id: Identifier.ascending("part"), callID: "next", state })
      await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: now + 4 } })
    } })
    const project: string[] = []
    await withTimeout((async () => {
      for await (const event of stream) {
        if (event.type !== "message.part.updated") continue
        const part = event.properties.part
        if (part.type !== "tool" || part.sessionID !== sessionID) continue
        const output = part.state.status === "running" && part.state.metadata?.output
        project.push(`${part.callID}:${output || part.state.status}`)
        if (part.callID === "next") return
      }
    })(), 15_000, "next project tool")
    await withTimeout(delivered.promise, 15_000, "next ACP tool")
    const editor = env.updates.flatMap(({ update }) => {
      if (update.sessionUpdate !== "tool_call_update") return []
      const first = update.content?.[0]
      const output = update.status === "in_progress" && first?.type === "content" && first.content.type === "text" && first.content.text
      return [`${update.toolCallId}:${output || update.status}`]
    })
    const [, reply] = await env.messages(sessionID)
    expect(reply.parts).toMatchObject(["original", "next"].map(callID => ({ callID, state: { status: "completed", output: "Done" } })))
    const progress = phase === "advanced" ? ["original:Almost done"] : []
    expect({ project, editor }).toEqual({
      project: ["original:running", ...progress, "original:completed", "next:completed"],
      editor: ["original:in_progress", ...progress, "original:completed", "next:completed"],
    })
  } finally {
    abort.abort()
  }
}, 120_000)

test("ACP projects each committed patch file with its absolute path in live updates and history", async () => {
  const callID = Identifier.ascending("call")
  const done = Promise.withResolvers<void>()
  await using env = await environment({ sessionUpdate({ update }) {
    if (update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "completed") {
      done.resolve()
    }
  } })
  const directory = env.project.path
  const sessionID = await env.create("normal")
  const files = ["first.txt", "second.txt"]
  const input = { patchText: [
    "*** Begin Patch", "*** Add File: first.txt", "+First report", "*** Add File: second.txt", "+Second report", "*** End Patch",
  ].join("\n") }
  await Instance.provide({ directory, fn: async () => {
    const { assistant, now } = await startToolReply(sessionID, "Write both reports.")
    const tool = { id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "tool" as const, tool: "apply_patch", callID }
    const time = { start: now + 2 }
    await Session.updatePart({ ...tool, state: { status: "running", input, time } })
    const result = await (await ApplyPatchTool.init()).execute(input, {
      sessionID, messageID: assistant.id, callID, agent: "coding", messages: [], abort: new AbortController().signal,
      metadata: () => {},
      executionAuthority: await resolveSessionExecutionAuthority({
        sessionID, projectID: Instance.project.id, expected: { kind: "conversation" },
      }),
      executionSurface: Tool.executionSurface(["apply_patch"], []),
    })
    await Session.updatePart({ ...tool, state: {
      status: "completed", input, title: result.title, metadata: result.metadata, output: result.output,
      time: { ...time, end: Date.now() },
    } })
    await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
  } })
  await withTimeout(done.promise, 15_000, "committed patch update")
  const paths = files.map(file => path.join(directory, file))
  const contents = await Promise.all(paths.map(file => fs.readFile(file, "utf8")))
  expect(contents.map(text => text.trim())).toEqual(["First report", "Second report"])
  const [, reply] = await env.messages(sessionID)
  expect(reply.parts).toMatchObject([{ callID, state: {
    status: "completed", metadata: { files: paths.map((filePath, index) => ({ filePath, after: contents[index] })) },
  } }])
  const cursor = env.updates.length
  await env.client.loadSession({ sessionId: sessionID, cwd: directory, mcpServers: [] })
  const completed = (events: SessionNotification[]) => events.find(({ update }) =>
    update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "completed")?.update
  const expected = { kind: "edit", content: [
    { type: "content" },
    ...paths.map((file, index) => ({ type: "diff", path: file, oldText: null, newText: contents[index] })),
  ] }
  expect([completed(env.updates.slice(0, cursor)), completed(env.updates.slice(cursor))]).toMatchObject([expected, expected])
}, 120_000)

async function executeRecordedScript(
  tool: { sessionID: string; messageID: string; id: string; callID: string },
  input: { code: string; allow_mutations?: boolean },
) {
  const { sessionID, messageID, callID } = tool
  const sink = new ToolLiveMetadataSink<Parameters<Tool.Context["metadata"]>[0]>(async value => {
    await Session.appendToolProgress({ sessionID, messageID, partID: tool.id, ...value })
  })
  try {
    return await (await RunScriptTool.init()).execute(input, {
      sessionID, messageID, callID, agent: "coding", messages: [], abort: new AbortController().signal,
      metadata: value => sink.update(value),
      executionAuthority: await resolveSessionExecutionAuthority({
        sessionID, projectID: Instance.project.id, expected: { kind: "conversation" },
      }),
      executionSurface: input.allow_mutations
        ? Tool.executionSurface(["run_script", "write"], CapabilityRules.fromConfig({ "*": "allow" }))
        : Tool.executionSurface(["run_script"], []),
    })
  } finally {
    await sink.close()
  }
}

test("ACP keeps confirmed text writes beside script failures and preserves large-file excerpts", async () => {
  const callID = Identifier.ascending("call")
  const failed = Promise.withResolvers<void>()
  await using env = await environment({ sessionUpdate({ update }) {
    if (update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "failed") failed.resolve()
  } })
  const directory = env.project.path
  const sessionID = await env.create("normal")
  const short = path.join(directory, "notes.txt")
  const long = path.join(directory, "full.txt")
  const size = MAX_INLINE_DIFF_CHARS + 1
  const input = { allow_mutations: true, code: [
    'await tools.write({filePath:"notes.txt",content:"Recorded"})',
    `await tools.write({filePath:"full.txt",content:"x".repeat(${size})})`,
    'throw new Error("Review interrupted")',
  ].join("\n") }
  await Instance.provide({ directory, fn: async () => {
    const { assistant, now } = await startToolReply(sessionID, "Record notes and check the result.")
    const tool = { id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "tool" as const, tool: "run_script", callID }
    const start = now + 2
    await Session.updatePart({ ...tool, state: { status: "running", input, time: { start } } })
    const error = await executeRecordedScript(tool, input).then(() => undefined, (error: unknown) => error)
    const failure = toolFailureCauseFromUnknown({ error, classification: "tool-execution", originSite: "run_script" })
    expect(failure.message).toContain("Review interrupted")
    await Session.updatePart({ ...tool, state: { status: "error", input, time: { start, end: Date.now() }, failure } })
    await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
  } })
  await withTimeout(failed.promise, 15_000, "failed script notification")
  expect(await fs.readFile(short, "utf8")).toBe("Recorded")
  expect((await fs.stat(long)).size).toBe(size)
  const [, message] = await env.messages(sessionID)
  expect(message.parts).toMatchObject([{ state: { status: "error", metadata: { files: [
    { filePath: short, after: "Recorded" }, { filePath: long, excerpt: { firstLine: 1 } },
  ] } } }])
  const cursor = env.updates.length
  await env.client.loadSession({ sessionId: sessionID, cwd: directory, mcpServers: [] })
  const failure = (events: SessionNotification[]) => events.find(({ update }) =>
    update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "failed")?.update
  const expected = { status: "failed", kind: "execute", content: [
    { type: "content", content: { type: "text", text: expect.stringContaining("Review interrupted") } },
    { type: "diff", path: short, oldText: null, newText: "Recorded" },
  ] }
  expect([failure(env.updates.slice(0, cursor)), failure(env.updates.slice(cursor))]).toMatchObject([expected, expected])
}, 120_000)

test("ACP delivers committed script output during execution and on session reload", async () => {
  const callID = Identifier.ascending("call")
  const running = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  let updates = 0
  await using env = await environment({ sessionUpdate({ update }) {
    if (update.sessionUpdate !== "tool_call_update" || update.toolCallId !== callID) return
    if (update.status === "in_progress" && ++updates === 2) running.resolve()
    if (update.status === "completed") done.resolve()
  } })
  const directory = env.project.path
  const sessionID = await env.create("normal")
  await Instance.provide({ directory, fn: async () => {
    const { assistant, now } = await startToolReply(sessionID, "Check the report.")
    const tool = { id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "tool" as const, tool: "run_script", callID }
    const input = { code: 'console.log("Reading totals"); return 37' }
    const time = { start: now + 2 }
    await Session.updatePart({ ...tool, state: { status: "running", input, time } })
    const result = await executeRecordedScript(tool, input)
    await withTimeout(running.promise, 15_000, "committed script progress")
    const preview = "Stdout:\nReading totals"
    const [, message] = await env.messages(sessionID)
    expect(message.parts).toMatchObject([{ id: tool.id, state: { status: "running", metadata: { output: preview } } }])
    const last = (from = 0) => env.updates.slice(from).findLast(({ update }) =>
      update.sessionUpdate === "tool_call_update" && update.toolCallId === callID)?.update
    const live = last()
    const cursor = env.updates.length
    await env.client.loadSession({ sessionId: sessionID, cwd: directory, mcpServers: [] })
    const replay = last(cursor)
    await Session.updatePart({ ...tool, state: {
      status: "completed", input, title: result.title, metadata: result.metadata, output: result.output,
      time: { ...time, end: Date.now() },
    } })
    await withTimeout(done.promise, 15_000, "script result")
    await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
    const expected = { kind: "execute", status: "in_progress", content: [{ type: "content", content: { type: "text", text: preview } }] }
    expect([live, replay, last()]).toMatchObject([expected, expected, {
      status: "completed", kind: "execute", rawOutput: { output: expect.stringContaining("37") },
    }])
  } })
}, 120_000)

test("ACP isolates interleaved tool progress when sessions reuse a provider call ID", async () => {
  const callID = "call_1"
  let delivered = Promise.withResolvers<void>()
  await using env = await environment({
    sessionUpdate({ update }) {
      if (update.sessionUpdate === "tool_call_update" && update.toolCallId === callID) delivered.resolve()
    },
  })
  async function receive(write: Promise<unknown>) {
    await write
    await withTimeout(delivered.promise, 15_000, "current tool notification")
    delivered = Promise.withResolvers<void>()
  }
  const cwd = env.project.path
  const sessions = [await env.create("normal"), await env.create("normal")]
  await Instance.provide({ directory: cwd, fn: async () => {
    async function start(sessionID: string) {
      const { assistant: reply, now } = await startToolReply(sessionID, "Check progress.")
      const tool = {
        id: Identifier.ascending("part"), sessionID, messageID: reply.id, type: "tool" as const, tool: "bash", callID,
      }
      const input = { command: "echo progress" }
      const time = { start: now + 2 }
      await receive(Session.updatePart({ ...tool, state: { status: "running", input, time } }))
      const progress = (output: string) => receive(Session.appendToolProgress({
        sessionID, messageID: reply.id, partID: tool.id, metadata: { output },
      }))
      await progress("Working")
      return {
        progress,
        async finish() {
          await receive(Session.updatePart({
            ...tool,
            state: { status: "completed", title: "Done", input, metadata: {}, output: "Done", time: { ...time, end: now + 3 } },
          }))
          await Session.updateMessage({ ...reply, finish: "stop", time: { ...reply.time, completed: now + 4 } })
        },
      }
    }
    const first = await start(sessions[0]!)
    const second = await start(sessions[1]!)
    await first.finish()
    await second.progress("Almost finished")
    await second.finish()
  } })
  const states = (id: string, offset = 0) => env.updates.slice(offset).flatMap(({ sessionId, update }) => {
    if (sessionId !== id || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return []
    if (update.toolCallId !== callID) return []
    const first = update.content?.[0]
    return [first?.type === "content" && first.content.type === "text" ? first.content.text : update.status]
  })
  expect(sessions.map(id => states(id))).toEqual([
    ["pending", "in_progress", "Working", "Done"],
    ["pending", "in_progress", "Working", "Almost finished", "Done"],
  ])
  for (const sessionId of sessions) {
    const cursor = env.updates.length
    await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
    expect(states(sessionId, cursor)).toEqual(["pending", "Done"])
  }
}, 120_000)

test("ACP binds live and replayed tool images to the owning session directory", async () => {
  const callID = "read-image-attachment"
  const completed = Promise.withResolvers<SessionNotification>()
  await using env = await environment({
    sessionUpdate(event) {
      const { update } = event
      if (update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "completed") {
        completed.resolve(event)
      }
    },
  })
  const cwd = env.project.path
  const sessionID = await env.create("normal")
  const data = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg=="
  const file = await Instance.provide({ directory: cwd, fn: async () => {
    const { assistant, now } = await startToolReply(sessionID, "Read chart.png")
    const ref = await AttachmentStore.write(Instance.project.id, Buffer.from(data, "base64"), "image/png", "chart.png")
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "tool", tool: "read", callID,
      state: {
        status: "completed", input: { filePath: "chart.png" }, title: "Chart", output: "Image", metadata: {},
        attachments: [{
          id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "file",
          filename: ref.filename, mime: ref.mime, url: ref.url,
        }],
        time: { start: now + 2, end: now + 3 },
      },
    })
    await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: now + 4 } })
    return ref
  } })
  const expected = {
    sessionId: sessionID,
    update: {
      sessionUpdate: "tool_call_update", toolCallId: callID, status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Image" } },
        { type: "content", content: { type: "image", mimeType: file.mime, uri: env.sdk.resourceUrl(file.url), data } },
      ],
    },
  }
  expect(await withTimeout(completed.promise, 10_000, "ACP image delivery")).toMatchObject(expected)
  const from = env.updates.length
  await env.client.loadSession({ cwd, sessionId: sessionID, mcpServers: [] })
  const replay = env.updates.slice(from).find(({ update }) =>
    update.sessionUpdate === "tool_call_update" && update.toolCallId === callID && update.status === "completed")
  expect(replay).toMatchObject(expected)
}, 60_000)

test("ACP declared images retain original media and reach the actual model as prepared images", async () => {
  await using env = await environment()
  const cwd = env.project.path, sessionId = await env.create("normal")
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#1f61b7"/></svg>')
  const source = path.join(cwd, "declared-vector.svg")
  await fs.writeFile(source, svg)
  const png = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg=="
  expect(await env.client.prompt({ sessionId, prompt: [
    { type: "text", text: "Review declared image media." },
    { type: "resource_link", uri: pathToFileURL(source).href, name: "declared-vector.svg", mimeType: "image/svg+xml" },
    { type: "resource", resource: { uri: "file:///editor/declared-pixels.dat", mimeType: "IMAGE/PNG; profile=srgb", blob: png } },
  ] })).toMatchObject({ stopReason: "end_turn" })
  const body = env.modelInputs.find((request) => request.messages.some((message) => message.role === "user" && (
    typeof message.content === "string" ? message.content.startsWith("Review declared image media.")
      : message.content.some(part => part.type === "text" && part.text?.startsWith("Review declared image media."))
  )))
  expect(body).toMatchObject({ model: "normal", stream: true })
  const images = body!.messages.flatMap(message => Array.isArray(message.content)
    ? message.content.filter(part => part.type === "image_url").map(part => part.image_url!.url)
    : [])
  expect(images.map((image) => image.slice(0, image.indexOf(",")))).toEqual(["data:image/png;base64", "data:image/png;base64"])
  expect(images.map((image) => readModelImageDimensions(Buffer.from(image.slice(image.indexOf(",") + 1), "base64"))))
    .toEqual([{ format: "png", width: 2, height: 2 }, { format: "png", width: 32, height: 32 }])
  const [input] = await env.messages(sessionId)
  expect(input.parts.filter(part => part.type === "file").map(part => part.mime)).toEqual(["image/svg+xml", "IMAGE/PNG; profile=srgb"])
  const from = env.updates.length
  await env.client.loadSession({ cwd, sessionId, mcpServers: [] })
  const replay = env.updates.slice(from).flatMap(({update}) => update.sessionUpdate === "user_message_chunk" && update.content.type === "image" ? [update.content] : [])
  expect(replay.map(image => ({ mime: image.mimeType, data: image.data }))).toEqual([
    { mime: "image/svg+xml", data: svg.toString("base64") }, { mime: "IMAGE/PNG; profile=srgb", data: png },
  ])
  const files = input.parts.filter(part => part.type === "file")
  for (let index = 0; index < replay.length; index++) {
    expect(replay[index].uri).toBe(env.sdk.resourceUrl(files[index].url))
    const response = await fetch(replay[index].uri!)
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(replay[index].data, "base64"))
  }
}, 60_000)

test("ACP same-name snapshots retain their actual source bytes across projects and parallel replay", async () => {
  await using peer = await memoryProject()
  await using env = await environment()
  await fs.mkdir(path.join(peer.path, ".opencorvus"), { recursive: true })
  await fs.copyFile(ConfigPaths.projectFile(env.project.path), ConfigPaths.projectFile(peer.path))
  const sessions: { cwd: string; sessionId: string; files: FilePartInput[]; texts: readonly string[] }[] = []
  for (const [cwd, texts] of [
    [env.project.path, ["Original A1", "Original A2"]],
    [peer.path, ["Original B1"]],
  ] as const) {
    await fs.writeFile(path.join(cwd, "shared-note.txt"), "Current disk file")
    const sessionId = await env.create("normal", cwd)
    const files: FilePartInput[] = []
    for (const text of texts) {
      const { data } = await env.sdk.attachment.create({ directory: cwd, filename: "shared-note.txt", body: new Blob([text]) },
        { headers: { "Content-Type": "text/plain" }, throwOnError: true })
      files.push({ type: "file" as const, filename: "shared-note.txt", mime: data.mime, url: data.url })
    }
    await env.sdk.session.prompt({ directory: cwd, sessionID: sessionId, messageID: Identifier.ascending("message"), model: { providerID: "acp-terminal", modelID: "normal" },
      parts: [{ type: "text", text: "Inspect these snapshots." }, ...files] }, { throwOnError: true })
    sessions.push({ cwd, sessionId, files, texts })
  }
  const from = env.updates.length
  await Promise.all(sessions.map(row => env.client.loadSession({ cwd: row.cwd, sessionId: row.sessionId, mcpServers: [] })))
  for (const row of sessions) {
    const resources = env.updates.slice(from).flatMap(({ sessionId, update }) => sessionId === row.sessionId
      && update.sessionUpdate === "user_message_chunk" && update.content.type === "resource" ? [update.content.resource] : [])
    expect(resources).toEqual(row.files.map((file, index) => ({ uri: env.sdk.resourceUrl(file.url), mimeType: "text/plain", text: row.texts[index] })))
    for (let index = 0; index < resources.length; index++) {
      const response = await fetch(resources[index].uri)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(row.texts[index])
    }
  }
}, 60_000)

test("ACP HTTP attachment initializes a Streamable HTTP server with the declared request header", async () => {
  const servers = new Set<McpServer>()
  const requests: Array<{ method: string; operation: string; header: string | null }> = []
  const remote = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } })
      const header = request.headers.get("x-review-transport")
      if (header !== "editor-http") return new Response(null, { status: 403 })
      const body = (await request.clone().json()) as { method: string }
      requests.push({ method: request.method, operation: body.method, header })
      const server = new McpServer({ name: "editor-http-report", version: "1.0.0" })
      servers.add(server)
      server.registerPrompt("read_report", { description: "Read the HTTP report" }, async () => ({
        messages: [{ role: "user", content: { type: "text", text: "Current HTTP report." } }],
      }))
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      return transport.handleRequest(request)
    },
  })
  const notification = Promise.withResolvers<SessionNotification>()
  try {
    await using env = await environment({
      sessionUpdate(update) {
        if (update.update.sessionUpdate === "available_commands_update") notification.resolve(update)
      },
    })
    const directory = env.project.path
    const name = "editor_http"
    const before = await env.sdk.config.get({ directory }, { throwOnError: true })
    const session = await env.client.newSession({
      cwd: directory,
      mcpServers: [
        { type: "http", name, url: remote.url.href, headers: [{ name: "X-Review-Transport", value: "editor-http" }] },
      ],
    })
    const update = await withTimeout(notification.promise, 10_000, "HTTP command announcement")
    expect(update).toMatchObject({
      sessionId: session.sessionId,
      update: {
        availableCommands: expect.arrayContaining([{ name: `${name}:read_report`, description: "Read the HTTP report" }]),
      },
    })
    const config = await env.sdk.config.get({ directory }, { throwOnError: true })
    expect(config.data?.mcp).toEqual(before.data?.mcp)
    const reply = await env.client.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "/" + name + ":read_report" }],
    })
    expect(reply.stopReason).toBe("end_turn")
    const user = (await env.messages(session.sessionId)).find(message => message.info.role === "user")
    expect(user?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "Current HTTP report." }))
    expect(requests).toEqual(
      expect.arrayContaining([
        { method: "POST", operation: "initialize", header: "editor-http" },
        { method: "POST", operation: "prompts/get", header: "editor-http" },
      ]),
    )
  } finally {
    for (const server of servers) await server.close()
    await remote.stop(true)
  }
}, 60_000)

test("public initialization projects a cancelled actual reply as false", async () => {
  await using env = await environment()
  const sessionID = await env.create("normal")
  const messageID = Identifier.ascending("message")
  const result = env.sdk.session.init(
    { sessionID, messageID, providerID: "acp-terminal", modelID: "cancel", directory: env.project.path },
    { throwOnError: true },
  )
  await env.cancelStarted
  const aborted = await env.sdk.session.abort({ sessionID, directory: env.project.path }, { throwOnError: true })
  expect(aborted.data).toBe(true)
  expect((await result).data).toBe(false)
  await env.cancelClosed
  const final = (await env.messages(sessionID)).filter((m) => m.info.role === "assistant").at(-1)!
  expect(final.info).toMatchObject({ parentID: messageID, finish: "error", error: { name: "MessageAbortedError" } })
  console.log(JSON.stringify({ initializationCancellation: { sessionID, messageID, final } }))
}, 60_000)

test("ACP compaction reports the actual non-reducing summary failure", async () => {
  await using env = await environment()
  const sessionId = await env.create("normal")
  await env.client.prompt({
    sessionId,
    prompt: [{ type: "text", text: "Retain this actual user input for compaction." }],
  })
  const result = await env.client
    .prompt({ sessionId, prompt: [{ type: "text", text: "/compact preserve evidence" }] })
    .catch((error) => error)
  const controls = SessionControl.list(sessionId)
  expect(controls).toEqual([
    expect.objectContaining({
      sessionID: sessionId,
      kind: "manual_summarize",
      status: "failed",
      payload: expect.objectContaining({ focus: "preserve evidence", error: expect.stringContaining("CompactionSummaryInvalidError") }),
    }),
  ])
  console.log(JSON.stringify({ compactionResult: result, controls, messages: await env.messages(sessionId) }))
  expect(result).toMatchObject({
    code: -32603,
    data: { sessionID: sessionId, error: expect.any(Object) },
    message: expect.stringContaining("compaction request failed"),
  })
}, 60_000)

test("ACP cancellation joins the executing manual compaction control before admitting a successor", async () => {
  await using env = await environment()
  const sessionId = await env.create("normal")
  await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Source for a manual summary." }] })
  await env.client.setSessionConfigOption({ sessionId, configId: "model", value: "acp-terminal/cancel" })
  const pending = env.client.prompt({ sessionId, prompt: [{ type: "text", text: "/compact keep evidence" }] })
  await env.cancelStarted
  const control = SessionControl.pending(sessionId).find(item => item.kind === "manual_summarize")!
  expect(control.payload).toMatchObject({ focus: "keep evidence" })
  await env.client.cancel({ sessionId })
  expect(await pending).toMatchObject({ stopReason: "cancelled" })
  await env.cancelClosed
  expect(SessionControl.get(control.id)).toMatchObject({ id: control.id, status: "failed" })
  await env.client.setSessionConfigOption({ sessionId, configId: "model", value: "acp-terminal/normal" })
  expect(await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "Independent prompt." }] }))
    .toMatchObject({ stopReason: "end_turn" })
}, 60_000)

test("a declined abort during admission retains the exact prompt until its server reply settles", async () => {
  await using env = await environment()
  const sessionId = await env.create("cancel")
  const { PublicSessionExecutionTestHooks } = await import("@/server/routes/session/execution")
  const entered = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  PublicSessionExecutionTestHooks.afterInitialOwnerRead = async input => {
    if (input.sessionID !== sessionId) return
    entered.resolve(input.messageID)
    await release.promise
  }
  const abort = spyOn(env.sdk.session, "abort")
  try {
    const pending = env.client.prompt({ sessionId, prompt: [{ type: "text", text: "hold admission" }] })
    const messageID = await entered.promise
    await env.client.cancel({ sessionId })
    await withTimeout((async () => {
      while (!abort.mock.results.length) await Bun.sleep(5)
    })(), 5000, "exact abort before admission")
    const first = abort.mock.results[0]!
    if (first.type !== "return") throw new Error("Expected an abort receipt")
    expect(await first.value).toMatchObject({ data: false })
    const overlap = await env.client.prompt({ sessionId, prompt: [{ type: "text", text: "overlap" }] }).catch(error => error)
    expect(overlap).toMatchObject({ code: -32602, message: expect.stringContaining("already active") })
    release.resolve()
    expect(await pending).toMatchObject({ stopReason: "cancelled" })
    expect(abort.mock.calls.length).toBeGreaterThan(1)
    expect([...new Set(abort.mock.calls.map(([input]) => input?.expectedInputMessageID))]).toEqual([messageID])
  } finally {
    release.resolve()
    abort.mockRestore()
    PublicSessionExecutionTestHooks.afterInitialOwnerRead = undefined
  }
}, 60_000)
