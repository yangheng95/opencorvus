import { expect, spyOn, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import type { ChannelAdapter } from "../src/adapter"
import type { SessionEntry } from "../src/contracts"
import { Delivery } from "../src/delivery"
import { EventConsumer } from "../src/event-consumer"
import { handleInbound } from "../src/inbound"
import { formatToolStatus } from "../src/message-formatter"
import { SessionCoordinator } from "../src/session-coordinator"
import { STTPipeline, SttTranscriptionError } from "../src/stt/pipeline"
import { OpenAIWhisperProvider } from "../src/stt/providers/openai-whisper"

const voice = {
  id: "voice-1", platform: "slack", user: "user", channel: "channel", thread: "thread", text: "",
  audio: { mime: "audio/ogg", read: async () => Buffer.from("audio") },
}

function channel(baseUrl: string, mirror = false) {
  const sent: string[] = []
  const adapter: ChannelAdapter = {
    platform: voice.platform,
    start: async () => {},
    stop: async () => {},
    onMessage() {},
    async sendMessage(_channel, _thread, text) {
      sent.push(text)
      return { receipt: "ok" }
    },
    media: {
      kind: "binary",
      async send(_channel, _thread, bytes, filename) {
        sent.push(filename + ":" + bytes.toString())
        return { receipt: "uploaded" }
      },
    },
  }
  const client = createOpenCorvusClient({ baseUrl, directory: "/project" })
  const signal = new AbortController().signal
  const delivery = new Delivery(client, signal, () => {}, mirror)
  return { client, delivery, signal, adapter, sent, reconcile: async () => {} }
}

test("transcription distinguishes audio validation, timeout and provider availability", async () => {
  const stt = new STTPipeline({ provider: "slow", maxFileSizeBytes: 5 }).register({
    name: "slow",
    isAvailable: async () => true,
    async transcribe() { throw new DOMException("deadline", "TimeoutError") },
  })
  await expect(stt.transcribe(voice.audio)).rejects.toMatchObject({ reason: "provider_unavailable" })
  await stt.init()
  await expect(stt.transcribe({ ...voice.audio, size: 6 })).rejects.toMatchObject({ reason: "invalid_audio" })
  await expect(stt.transcribe(voice.audio)).rejects.toMatchObject({ reason: "timeout" })
})

test("a failed provider exposes only its typed diagnostic internally and a public notice on the channel", async () => {
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response("private upstream diagnostic", { status: 502 }),
  })
  const stt = new STTPipeline({ provider: "openai-whisper" }).register(
    new OpenAIWhisperProvider({ baseURL: server.url.origin, apiKey: "test", model: "voice" }),
  )
  await stt.init()
  const failure = await stt.transcribe(voice.audio).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(SttTranscriptionError)
  expect(failure).toMatchObject({ reason: "provider_failed", detail: "Transcription provider returned HTTP 502" })
  const deps = channel(server.url.origin)
  await handleInbound({ ...deps, stt }, voice, deps.adapter)
  expect(deps.sent).toEqual(["Voice transcription failed. Please try again."])
})

test("only the caller's enabled mirror emits the accepted voice transcript", async () => {
  const requests: unknown[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      requests.push(await req.json())
      return Response.json({ accepted: true })
    },
  })
  const stt = new STTPipeline({ provider: "voice" }).register({
    name: "voice", isAvailable: async () => true,
    transcribe: async () => ({ text: "meeting notes", provider: "voice", durationMs: 5 }),
  })
  await stt.init()
  const logs: string[] = []
  using logger = spyOn(console, "log").mockImplementation((line: string) => { logs.push(line) })
  for (const mirror of [false, true]) {
    const deps = channel(server.url.origin, mirror)
    await handleInbound({ ...deps, stt }, { ...voice, id: String(mirror) }, deps.adapter)
  }
  const text = "[Voice message transcript]: meeting notes"
  expect(requests).toMatchObject([{ text }, { text }])
  expect(logs).toHaveLength(1)
  expect(JSON.parse(logs[0]!.slice("[opencorvus-mirror]".length))).toMatchObject({ kind: "user", text })
})

test("native status describes operation kinds while keeping typed contents private", () => {
  expect(formatToolStatus("computer_session", { action: "attach" })).toBe("`computer_session.attach`")
  expect(formatToolStatus("computer_discover", { action: "list_apps" })).toBe("`computer_discover.list_apps`")
  expect(formatToolStatus("computer_observe", { mode: "window" })).toBe("`computer_observe.window`")
  expect(formatToolStatus("computer_act", { actions: [{ kind: "type_text", text: "private" }] })).toBe("`computer_act.type_text`")
  expect(formatToolStatus("browser_session", { action: "tabs" })).toBe("`browser_session.tabs`")
  expect(formatToolStatus("browser_eval", { expression: "private" })).toBe("`browser_eval`")
  expect(formatToolStatus("browser_act", { actions: [{ kind: "click" }, { kind: "fill" }] })).toBe("`browser_act.click, fill`")
})

test("native completions deliver stored screenshots from events and from exact message reads", async () => {
  const url = "/attachment/project/" + "a".repeat(64) + ".png"
  const ids = { sessionID: "session", messageID: "message" }
  const attachments = [{ ...ids, id: "file", type: "file" as const, mime: "image/png", filename: "view.png", url }]
  const completed = { status: "completed" as const, title: "Preview", metadata: {}, output: "", time: { start: 1, end: 2 } }
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === url) return new Response("pixels")
      if (path === "/session/session/message/message")
        return Response.json({ parts: [{ id: "part", type: "tool", state: { ...completed, attachments } }] })
      return new Response("Unknown route", { status: 404 })
    },
  })
  const deps = channel(server.url.origin)
  const session = new SessionCoordinator<SessionEntry>()
  session.bind("thread", { sessionId: ids.sessionID, adapter: deps.adapter, channel: "channel", thread: "thread" })
  const consumer = new EventConsumer({
    ...deps, session, options: {}, adapters: () => [deps.adapter], vision: () => undefined, wake: async () => {},
  })
  for (const tool of ["computer_observe", "browser_observe"]) {
    const state = tool === "computer_observe"
      ? { ...completed, input: { mode: "window", include_screenshot: true }, attachments }
      : { ...completed, input: { mode: "snapshot", screenshot: true } }
    await consumer.handleEvent({
      type: "message.part.updated",
      properties: { orderKey: "1", part: { ...ids, orderKey: "1", type: "tool", tool, id: "part", callID: "call", state } },
    })
  }
  expect(deps.sent).toEqual(["view.png:pixels", "`computer_observe.window`", "view.png:pixels", "`browser_observe.snapshot`"])
})
