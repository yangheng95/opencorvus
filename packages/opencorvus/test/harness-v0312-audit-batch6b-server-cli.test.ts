import { afterEach, expect, test } from "bun:test"
import { Hono } from "hono"
import { gunzipSync } from "node:zlib"
import path from "node:path"
import type { ArgumentsCamelCase } from "yargs"
import { STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "@opencorvus-ai/transport-protocol"
import { handleServeCommand, type ServeOptions } from "@/cli/cmd/serve-impl"
import { local } from "@/cli/interactive/i18n"
import { Config } from "@/config/config"
import { requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { discoverProviderModels } from "@/provider/operations"
import { serverErrorResponse } from "@/server/error-handler"
import { createHttpApp } from "@/server/http-app"
import { orchestratorReads } from "@/server/routes/orchestrator-reads"
import { createRsiRoutes } from "@/server/routes/rsi"
import { SessionConversationRoutes } from "@/server/routes/session/conversation"
import { SessionMessageRoutes } from "@/server/routes/session/messages"
import { TaskConversationRoutes } from "@/server/routes/task-conversation"
import { protocolTaskEvent } from "@/server/routes/task-event-codec"
import { taskEventReplay, TaskEventStreamRoutes } from "@/server/routes/task-event-stream"
import { createSerializedSSEWriter, sseCompletion, sseDataFrameBytes, streamGlobalSSE } from "@/server/sse"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { getGlobalTaskBoardPage } from "@/task-api/queries"
import { timelineOrderKey } from "@/timeline/order"
import { Log } from "@/util/log"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { rsiProject } from "./rsi/project"

afterEach(resetMemoryDatabase)

function addInput(sessionID: string, created: number) {
  return Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", time: { created },
    agent: "chat", model: { providerID: "test", modelID: "test" },
  })
}

test("F-37 exhausted task pages retain pre-message errors and continue events independently of input ownership", async () => {
  await using project = await rsiProject("wave6b-history")
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "History" })
    const owner = await Session.create({ kind: "assistant", parentID: requireTask(taskID).session_id!, title: "Worker" })
    const sessionID = owner.id
    const first = await addInput(sessionID, owner.time.created + 100)
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: first.id, type: "text", text: "First occurrence",
    })
    const second = await addInput(sessionID, first.time.created + 1)
    const common = {
      kind: "event", aggregate: "task", aggregate_id: taskID, session_id: sessionID, source: "session.bridge",
    } as const
    const incident = {
      ...common, type: "session.error", emitted_at: first.time.created,
      payload: { summary: "Interrupted", error: Message.fromError(new Error("Interrupted"), { providerID: "test" }) },
      order_key: timelineOrderKey({ domain: "session", time: owner.time.created, id: sessionID }),
    }
    const error = await ProtocolStore.appendEvent(incident)
    const lifecycle = await ProtocolStore.appendEvent({
      ...common, type: "agent.execution.lifecycle", emitted_at: second.time.created + 50,
      order_key: timelineOrderKey({ domain: "session", time: first.time.created, id: first.id }),
      payload: { inputMessageID: first.id, status: { type: "terminal", reason: "completed" } },
    })
    const newer = await ProtocolStore.appendEvent({
      ...common, type: "agent.execution.lifecycle", emitted_at: second.time.created + 60,
      order_key: timelineOrderKey({ domain: "session", time: second.time.created, id: second.id }),
      payload: { inputMessageID: second.id, status: { type: "terminal", reason: "completed" } },
    })
    const app = TaskConversationRoutes()
    expect(ProtocolStore.taskExecutionEvents(taskID, { from: 0, before: second.time.created }, error.time.emitted))
      .toMatchObject({ events: [{ id: error.id }], nextEventSequence: null })
    const query = new URLSearchParams({
      limit: "1", before: String(second.time.created), before_order_key: second.orderKey, before_id: second.id,
    })
    for (const page of ["history", "session/" + sessionID]) {
      const url = "/task/" + taskID + "/conversation/" + page + "?" + query
      expect(await (await app.request("/task/" + taskID + "/conversation/" + page + "?limit=1")).json())
        .toMatchObject({ history: { oldestMessageID: second.id, hasMore: true }, events: [{ event_id: newer.id }] })
      const history = { oldestMessageID: first.id, hasMore: false, limit: 1 }
      expect(await (await app.request(url)).json()).toMatchObject({
        history, events: [{ event_id: error.id }, { event_id: lifecycle.id }], nextEventSequence: null,
      })
      expect(await (await app.request(url + "&after_event_sequence=" + error.sequence)).json()).toMatchObject({
        history, events: [{ event_id: lifecycle.id }], nextEventSequence: null,
      })
    }
    const standalone = await SessionConversationRoutes().request("/" + sessionID + "/conversation/history?" + query)
    expect(await standalone.json()).toMatchObject({
      history: { oldestMessageID: first.id }, events: [{ event_id: lifecycle.id }],
    })
    const more = Database.immediateTransaction(() =>
      Array.from({ length: ProtocolStore.TASK_EVENT_PAGE_LIMIT - 1 }, () =>
        ProtocolStore.appendEventInTransaction(incident)),
    )
    const url = "/task/" + taskID + "/conversation/history?" + query
    const page = await (await app.request(url)).json()
    expect(page.events).toHaveLength(ProtocolStore.TASK_EVENT_PAGE_LIMIT)
    expect(page.nextEventSequence).toBe(more.at(-2)!.sequence)
    expect(await (await app.request(url + "&after_event_sequence=" + page.nextEventSequence)).json()).toMatchObject({
      history: page.history, events: [{ event_id: more.at(-1)!.id }], nextEventSequence: null,
    })
  } })
})

test("F-40 durable replay accounts for framed bytes and live frames retain the last durable identity", async () => {
  await using project = await rsiProject("wave6b-transport")
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Transport" })
    const sessionID = requireTask(taskID).session_id!
    const durable = await ProtocolStore.appendEvent({
      kind: "event", aggregate: "task", aggregate_id: taskID, session_id: sessionID, source: "test",
      type: "task.updated", payload: { summary: "更新" },
    })
    ProtocolStore.dispatchEphemeral({
      aggregate: "task", taskID, sessionID, source: "test", type: "message.part.delta", orderKey: durable.orderKey,
      payload: { sessionID, messageID: "msg_live", partID: "prt_live", partType: "text", field: "text", delta: "ab" },
    })
    const live = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
    if (live.expired) throw new Error("Expected a fresh live window")
    const frames: string[] = []
    const replay = taskEventReplay(0, 0, async (data, metadata) => {
      const event: { sequence: number } = JSON.parse(data)
      frames.push(event.sequence + "/" + (metadata?.id ?? "live"))
    })
    let queued = 0
    replay.buffer(durable, (_, bytes) => {
      queued = bytes
      return true
    })
    replay.drain()
    await replay.deliver(live.events.at(-1)!)
    expect(frames).toEqual([durable.sequence + "/" + durable.sequence, "0/live"])
    expect(replay.cursor).toBe(durable.sequence)
    const wire = "data: " + JSON.stringify(protocolTaskEvent(durable)) + "\nid: " + durable.sequence + "\n\n"
    expect(queued).toBe(Buffer.byteLength(wire))
    const response = await TaskEventStreamRoutes().request("/task/" + taskID + "/events?after=" + (durable.sequence - 1))
    expect(response.status).toBe(200)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    try {
      let body = ""
      while (body.split("\n\n").length < 3) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Task stream ended before connection")
        body += chunk.value
      }
      expect(body).toStartWith(wire)
      const control = body.slice(wire.length).split("\n\n")[0]
      expect(JSON.parse(control.slice("data: ".length))).toMatchObject({ type: "task.connected", sequence: 0 })
    } finally {
      await reader.cancel()
    }
  } })
})

test("F-40 complete metadata frames enforce the byte limit and settle encoded success and failure", async () => {
  const data = "中\r\nb"
  const metadata = { id: "标识", retry: 0 }
  const wire = "data: 中\ndata: b\nid: 标识\nretry: 0\n\n"
  expect(sseDataFrameBytes(data, metadata)).toBe(Buffer.byteLength(wire))
  const failures: unknown[] = []
  const app = new Hono().get("/:mode", c => streamGlobalSSE(c, async stream => {
    const writer = createSerializedSSEWriter(stream, error => failures.push(error))
    await writer.write(data, metadata)
    if (c.req.param("mode") === "overflow") {
      await writer.write("x".repeat(STREAM_EVENT_MAX_BYTES - sseDataFrameBytes("")), { id: "1" })
    }
  }))
  const ok = await app.request("/ok", { headers: { "accept-encoding": "gzip" } })
  const completed = sseCompletion(ok)
  expect(gunzipSync(await ok.arrayBuffer()).toString()).toBe(wire)
  expect(await completed).toBe("completed")
  const failed = await app.request("/overflow")
  expect(await failed.text()).toBe(wire)
  expect(await sseCompletion(failed)).toBe("failed")
  expect(failures[0]).toBeInstanceOf(StreamEventOverflowError)
})

test("F-40 request logging measures gzip through reader cancellation exactly once", async () => {
  const records: object[] = []
  const log = Log.create({ service: "wave6b" })
  log.info = (message, fields) => {
    if (message === "request" && fields) records.push(fields)
  }
  const app = createHttpApp({ kind: "missing", identity: "missing" }, log, () => {})
  const abort = new AbortController()
  const response = await app.request("/global/event", { headers: { "accept-encoding": "gzip" }, signal: abort.signal })
  const reader = response.body!.getReader()
  try {
    expect((await reader.read()).value!.byteLength).toBeGreaterThan(0)
    expect(records).toMatchObject([{ status: "started" }])
    await Bun.sleep(15)
    await reader.cancel()
    abort.abort()
    expect(Reflect.get(records[1], "duration")).toBeGreaterThanOrEqual(10)
    expect(records).toMatchObject([{ status: "started" }, { status: "cancelled", statusCode: 200 }])
  } finally {
    abort.abort()
    reader.releaseLock()
  }
})

test("F-87 serve rejects incomplete receipts and publishes a terminal failure for an invalid watchdog", async () => {
  await using directory = await memoryDirectory()
  const target = path.join(directory.path, "launcher.json")
  const args: ArgumentsCamelCase<ServeOptions> = {
    _: [], $0: "opencorvus", cors: [], port: undefined, hostname: undefined,
    mdns: undefined, "mdns-domain": undefined, mdnsDomain: undefined,
  }
  const pair = local(
    "--startup-receipt and --startup-occurrence must be provided together",
    "--startup-receipt 和 --startup-occurrence 必须同时提供",
  )
  await expect(handleServeCommand({ ...args, "startup-receipt": target })).rejects.toThrow(pair)
  await expect(handleServeCommand({ ...args, "startup-occurrence": "alone" })).rejects.toThrow(pair)
  const occurrenceID = crypto.randomUUID()
  const error = local(
    "--watchdog-interval-ms requires --parent-pid and --parent-process-instance-id",
    "--watchdog-interval-ms 需要同时提供 --parent-pid 和 --parent-process-instance-id",
  )
  await expect(handleServeCommand({
    ...args, "startup-receipt": target, "startup-occurrence": occurrenceID, "watchdog-interval-ms": 100,
  })).rejects.toThrow(error)
  expect(await Bun.file(target).json()).toEqual({ schemaVersion: 1, occurrenceID, outcome: "failed", error })
  await expect(handleServeCommand({
    ...args, "parent-pid": 123, "parent-process-instance-id": "parent", "watchdog-interval-ms": 0,
  })).rejects.toThrow("--watchdog-interval-ms")
})

test("F-143 PATCH resolves ordinary and tool targets under their message before applying immutability", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Target ownership" })
    const sessionID = session.id
    const user = await addInput(sessionID, Date.now())
    const app = SessionMessageRoutes().onError(serverErrorResponse)
    const patch = async (part: { id: string; messageID: string }) => {
      const response = await app.request("/" + sessionID + "/message/" + part.messageID + "/part/" + part.id, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(part),
      })
      return { status: response.status, body: await response.json() }
    }
    const text = { sessionID, messageID: user.id, id: Identifier.ascending("part"), type: "text" as const, text: "start" }
    const missing = (id: string) => ({
      status: 404, body: { name: "NotFoundError", data: { message: "Part not found: " + id } },
    })
    expect(await patch(text)).toMatchObject(missing(text.id))
    await Session.updatePart(text)
    const edited = { ...text, text: "edited" }
    expect(await patch(edited)).toMatchObject({ status: 200, body: edited })
    expect(await MessageStore.parts(user.id)).toMatchObject([edited])
    const now = Date.now()
    const assistant = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, parentID: user.id, role: "assistant", author: "chat",
      time: { created: now }, modelID: "test", providerID: "test", agent: "chat",
      path: { cwd: project.path, root: project.path }, cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    if (assistant.role !== "assistant") throw new Error("Expected a stored assistant message")
    const tool = {
      sessionID, messageID: assistant.id, id: Identifier.ascending("part"), type: "tool" as const,
      callID: "call-test", tool: "read", state: { status: "running" as const, input: {}, time: { start: now } },
    }
    expect(await patch(tool)).toMatchObject(missing(tool.id))
    await Session.updatePart(tool)
    expect(await patch({ ...tool, messageID: user.id })).toMatchObject(missing(tool.id))
    expect(await patch(tool)).toMatchObject({ status: 200, body: { id: tool.id, callID: tool.callID } })
    expect(await patch({ ...text, messageID: assistant.id })).toMatchObject(missing(text.id))
    await Session.updateMessage({ ...assistant, time: { created: assistant.time.created, completed: now + 100 } })
    const absent = { ...text, id: Identifier.ascending("part"), messageID: assistant.id }
    expect(await patch(absent)).toMatchObject(missing(absent.id))
  } })
})

test("F-143 discovery admits a real loopback catalog and gives remote plaintext a sanitized 400", async () => {
  const scope = { config: async () => Config.Info.parse({}), global: true }
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: request => Response.json({ data: [{ id: new URL(request.url).pathname }] }),
  })
  try {
    expect(await discoverProviderModels({ api: server.url.origin + "/v1/" }, scope)).toEqual({
      status: 200, body: { ok: true, count: 1, models: ["/v1/models"] },
    })
    for (const api of [
      "http://example.invalid/v1", "http://127.0.0.1.example.invalid", "http://192.168.1.2", "http://[64:ff9b::7f00:1]",
    ]) {
      expect(await discoverProviderModels({ api }, scope)).toEqual({
        status: 400,
        body: { ok: false, models: [], count: 0, error: "API URL must use HTTPS or loopback HTTP without credentials, query string, or fragment." },
      })
    }
  } finally {
    await server.stop(true)
  }
})

test("F-151 filtered lookahead advances by the returned tie and the HTTP board contains only its public projection", async () => {
  await using project = await rsiProject("wave6b-pagination")
  await Instance.provide({ directory: project.path, fn: async () => {
    const ids: string[] = []
    for (const title of ["Wave six", "Unrelated", "WAVE SIX"]) {
      ids.push(await createEngineGitCheckpointTask({ projectPath: project.path, title }))
    }
    const cursor = Date.now() + 60_000
    Database.immediateTransaction(db => {
      for (const id of ids) {
        db.update(SessionTable).set({ time_updated: cursor }).where(eq(SessionTable.id, requireTask(id).session_id!)).run()
      }
    })
    const filter = { query: "wave six", limit: 1 }
    const first = getGlobalTaskBoardPage(filter)
    expect(first).toMatchObject({
      summary: { total_tasks: 2 }, tasks: [{ task: { id: ids[2] } }], nextCursor: { cursor, cursorTaskID: ids[2] },
    })
    expect(getGlobalTaskBoardPage({ ...filter, ...first.nextCursor })).toMatchObject({
      summary: first.summary, tasks: [{ task: { id: ids[0] } }], nextCursor: null,
    })
    const response = await orchestratorReads().request("/global/tasks?q=wave%20six&limit=1")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(JSON.parse(JSON.stringify({ summary: first.summary, tasks: first.tasks })))
  } })
})

test("F-179 asset reads report uninitialized scope and both conversation admissions preserve the requested correlation", async () => {
  const correlationID = "missing-" + crypto.randomUUID()
  for (const surface of ["global", "gateway"] as const) {
    const app = createRsiRoutes(surface)
    const asset = await app.request("/asset?scope=global&path=prompts/general.md")
    expect(asset.status).toBe(404)
    expect(await asset.json()).toMatchObject({ error: { code: "project_not_found", retryable: false } })
    for (const suffix of ["", "/stream"]) {
      const response = await app.request("/conversations/" + correlationID + suffix)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({
        error: { code: "operation_not_found", correlationID, message: "RSI conversation not found", retryable: false },
      })
    }
  }
})
