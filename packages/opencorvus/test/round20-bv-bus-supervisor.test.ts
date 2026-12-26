import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import z from "zod"
import { createStreamSocketDecoder, STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "@opencorvus-ai/transport-protocol"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { durableRow } from "@/bus/outbox-facts"
import { createRightSidebarConversationSession } from "@/chat/session"
import { decodeProjectIndex, PROJECT_INDEX_MAX_RECORD_BYTES, ProjectIndexFrameError } from "@/file/project-index"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { boundedSessionSnapshot } from "@/server/routes/session/events"
import { Server } from "@/server/server"
import { createSerializedSSEWriter, sseDataFrameBytes } from "@/server/sse"
import { Session } from "@/session"
import { setWindowsRequestObserverForTest, spawnWindowsCommand } from "@/shell/process-supervisor/windows-spawn"
import { parseDurableWindowsRequest } from "@/shell/process-supervisor/windows-transfer"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("snapshot bytes include Hono framing and overflow is an explicit bounded event", async () => {
  const frame = JSON.stringify({ type: "session.connected", text: "界" })
  const exact = frame.padEnd(STREAM_EVENT_MAX_BYTES - Buffer.byteLength("data: \n\n界") + 1)
  expect(sseDataFrameBytes(exact)).toBe(STREAM_EVENT_MAX_BYTES)
  expect(sseDataFrameBytes("a\r\nb\rc")).toBe(Buffer.byteLength("data: a\ndata: b\ndata: c\n\n"))
  expect(boundedSessionSnapshot(exact).data).toBe(exact)
  const overflow = boundedSessionSnapshot(exact + " ")
  expect(JSON.parse(overflow.data)).toEqual({
    type: "session.snapshot.overflow", bytes: STREAM_EVENT_MAX_BYTES + 1, maxBytes: STREAM_EVENT_MAX_BYTES,
  })
  expect(sseDataFrameBytes(overflow.data)).toBeLessThan(STREAM_EVENT_MAX_BYTES)
  const failures: unknown[] = []
  const writes: number[] = []
  const writer = createSerializedSSEWriter({
    aborted: false,
    abort() {},
    async writeSSE({ data }) { writes.push(sseDataFrameBytes(String(data))) },
  }, error => failures.push(error))
  await writer.write(exact)
  await writer.write(overflow.data)
  await writer.write(exact + " ")
  expect(writes).toEqual([STREAM_EVENT_MAX_BYTES, sseDataFrameBytes(overflow.data)])
  expect(failures[0]).toBeInstanceOf(StreamEventOverflowError)
})

const occurrence = BusEvent.define("test.round20.bv", z.object({ fields: z.record(z.string(), z.unknown()) }))

test("durable identities share the nonblank and host namespace contracts", () => {
  for (const [durableID, message] of [[" \t", "must be non-empty"], ["host:bus-publication-owner", "reserved"]]) {
    const options = { durableID, effect: "idempotent_by_occurrence" } as const
    expect(() => Bus.subscribe(occurrence, () => {}, options)).toThrow(message)
    expect(() => GlobalBus.on("event", () => {}, options)).toThrow(message)
  }
})

test("exact publication compares the persisted cause and structured values across key orders", async () => {
  await using project = await memoryProject("bv-replay")
  await Instance.provide({ directory: project.path, fn: () => {
    const id = crypto.randomUUID()
    const cause = { source: "bv", occurrenceID: crypto.randomUUID() }
    const publish = (fields: Record<string, unknown>) => {
      let accepted = ""
      Database.immediateTransaction(() => {
        accepted = Bus.publishOwnedExactInTransaction(occurrence, { fields }, id).occurrenceID
      })
      return accepted
    }
    const original = { nested: { a: 1, b: 2 }, list: [1, 2] }
    const reordered = { list: [1, 2], nested: { b: 2, a: 1 } }
    expect(Bus.withCausation(cause, () => publish(original))).toBe(id)
    expect(Bus.withCausation(cause, () => publish(reordered))).toBe(id)
    expect(() => publish(original)).toThrow("conflicting immutable input")
    expect(() => Bus.withCausation({ ...cause, source: "other" }, () => publish(original)))
      .toThrow("conflicting immutable input")
    expect(() => Bus.withCausation(cause, () => publish({ ...original, list: [2, 1] })))
      .toThrow("conflicting immutable input")
    expect(durableRow(id)).toMatchObject({ causation: cause, properties: { fields: original } })
  } })
})

test("a selected Session receives committed metadata through the real event route", async () => {
  await using project = await memoryProject("bv-session")
  await Instance.provide({ directory: project.path, fn: async () => {
    ensureSessionProtocolBridge()
    const { id } = await createRightSidebarConversationSession("work")
    const response = await Server.App().request(`/session/${id}/events`, {
      headers: { "x-opencorvus-directory": project.path, "accept-encoding": "identity" },
      signal: AbortSignal.timeout(10_000),
    })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const events: Array<{ type: string; payload: unknown }> = []
    const decode = createStreamSocketDecoder(data => events.push(JSON.parse(data)))
    decode(JSON.stringify({ type: "response", status: 200, statusText: "OK", streaming: true }))
    async function next(type: string) {
      for (;;) {
        const found = events.find(event => event.type === type)
        if (found) return found
        const { done, value } = await reader.read()
        if (done) throw new Error(`Stream ended waiting for ${type}`)
        decode(Uint8Array.from(value).buffer)
      }
    }
    try {
      expect(await next("session.connected")).toMatchObject({ payload: { sessionID: id } })
      const conversation = { surface: "right-sidebar", experience: "work", selectedTaskID: null }
      await Session.mergeMetadata({ sessionID: id, patch: { conversation } })
      expect(await next("session.updated")).toMatchObject({
        session_id: id, payload: { sessionID: id, info: { id, metadata: { conversation } } },
      })
    } finally {
      await reader.cancel()
    }
  } })
}, 20_000)

test("index records bound raw bytes across chunks and preserve split Unicode names", async () => {
  async function* chunks(...parts: Uint8Array[]) { yield* parts }
  const bytes = Buffer.from("f文\0ddir\0")
  expect(await decodeProjectIndex(chunks(bytes.subarray(0, 2), bytes.subarray(2))))
    .toEqual({ files: ["文"], dirs: ["dir/"] })
  const exact = Buffer.alloc(PROJECT_INDEX_MAX_RECORD_BYTES, 102)
  const index = await decodeProjectIndex(chunks(exact, Uint8Array.of(0)))
  expect(index.files[0].length).toBe(PROJECT_INDEX_MAX_RECORD_BYTES - 1)
  await expect(decodeProjectIndex(chunks(exact, Uint8Array.of(97)))).rejects.toBeInstanceOf(ProjectIndexFrameError)
  await expect(decodeProjectIndex(chunks(Uint8Array.of(102, 255, 0)))).rejects.toMatchObject({
    code: "PROJECT_INDEX_INVALID_FRAME", message: "Invalid UTF-8 project index path",
  })
})

test("a real oversized Session tail closes with a single bounded overflow receipt", async () => {
  await using project = await memoryProject("bv-large-session")
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await createRightSidebarConversationSession("work")
    const message = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
      time: { created: Date.now() }, agent: "chat", model: { providerID: "test", modelID: "test" },
    })
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: message.id,
      type: "text", text: "x".repeat(STREAM_EVENT_MAX_BYTES),
    })
    const response = await Server.App().request(`/session/${sessionID}/events`, {
      headers: { "x-opencorvus-directory": project.path, "accept-encoding": "identity" },
      signal: AbortSignal.timeout(15_000),
    })
    expect(response.status).toBe(200)
    const bytes = await response.arrayBuffer()
    expect(bytes.byteLength).toBeLessThan(STREAM_EVENT_MAX_BYTES)
    const events: Array<{ type: string; bytes: number; maxBytes: number }> = []
    const decode = createStreamSocketDecoder(data => events.push(JSON.parse(data)))
    decode(JSON.stringify({ type: "response", status: 200, statusText: "OK", streaming: true }))
    decode(bytes)
    decode(JSON.stringify({ type: "end" }))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: "session.snapshot.overflow", maxBytes: STREAM_EVENT_MAX_BYTES })
    expect(events[0].bytes).toBeGreaterThan(STREAM_EVENT_MAX_BYTES)
  } })
}, 45_000)

test("command recovery requires an explicit boolean and the declared wire fields", () => {
  const dir = path.resolve("supervisor")
  const request = {
    kind: "command" as const, executable: "cmd.exe", args: ["/c", "exit 0"], detached: false,
    request_id: "bv", owner_pid: 1, owner_process_instance_id: "win32:1", runtime_occurrence_id: "runtime",
    ready_file: path.join(dir, "ready.json"), cancel_file: path.join(dir, "cancel"),
    settled_file: path.join(dir, "settled.json"), launch_failed_file: path.join(dir, "launch-failed.json"),
  }
  expect(parseDurableWindowsRequest(request, dir)).toEqual(request)
  expect(() => parseDurableWindowsRequest({ ...request, detached: 0 }, dir)).toThrow("boolean detached")
  expect(() => parseDurableWindowsRequest({ ...request, extra: 1 }, dir)).toThrow("unexpected fields")
})

test.skipIf(process.platform !== "win32")("the native supervisor admits the actual TypeScript command request", async () => {
  const seen: Readonly<Record<string, unknown>>[] = []
  const dispose = setWindowsRequestObserverForTest(request => seen.push(request))
  try {
    const child = await spawnWindowsCommand({ executable: process.execPath, args: ["-e", "process.exit(0)"] })
    try {
      expect(await child.exited).toBe(0)
      await child.settled
      expect(seen[0]).toMatchObject({ kind: "command", detached: false, executable: process.execPath })
    } finally {
      await child.dispose()
    }
  } finally {
    dispose()
  }
}, 20_000)
