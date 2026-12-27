import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { parseBrowserFrame, type BrowserScreencastFrame } from "../src/services/browser"
import { readBrowserLiveStream } from "../src/services/browser-live-stream"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { HOST_CAPABILITIES, type StreamHandlers, type StreamOpenRequest } from "../src/services/host-transport"

const payload: BrowserScreencastFrame = {
  sessionId: "browser-a", tabId: "tab", width: 1366, height: 768, mimeType: "image/webp",
  dataBase64: "YWJj", url: "https://example.org", title: "Page", timestamp: 1234,
}

afterEach(() => __setHostTransportForTest(undefined))

test("the stream accepts complete server frames and preserves server metadata", () => {
  const frames = [payload, { ...payload, sessionId: undefined }, { ...payload, width: undefined },
    { ...payload, height: 0 }, { ...payload, mimeType: undefined, format: "png" },
    { ...payload, mimeType: "image/png", timestamp: 1235 }]
  expect(frames.map(value => parseBrowserFrame(JSON.stringify(value))).filter(Boolean)).toEqual([
    payload, { ...payload, mimeType: "image/png", timestamp: 1235 },
  ])
})

function captureStreams() {
  const sources: StreamHandlers[] = []
  const requests: StreamOpenRequest[] = []
  __setHostTransportForTest({
    kind: "browser", capabilities: HOST_CAPABILITIES.browser,
    async request() { throw new Error("unexpected request") },
    async native() { throw new Error("unexpected native") },
    openStream(input, handlers) {
      requests.push(input)
      sources.push(handlers)
      return { close: () => handlers.onClose?.("consumer-dispose") }
    },
  })
  return { requests, sources }
}

function send(stream: StreamHandlers, event: "ready" | "frame", payload: object) {
  const data = JSON.stringify(payload)
  stream.onEvent(data, { event, data })
}

const ownership = { sessionId: payload.sessionId, ownerSessionID: "ses", ownership: "agent" }

test("each stream validates ownership and frame identity", () => {
  const { sources } = captureStreams()
  const owner = { sessionID: "ses", browserSessionID: "browser-a", authority: captureApiAuthority(), directory: "D:/a" }
  const dispose = readBrowserLiveStream(owner, () => owner, {
    frame() {}, close() {}, error(error) { throw error },
  })
  try {
    const stream = sources[0]!
    expect(() => send(stream, "frame", payload)).toThrow(TypeError)
    for (const invalid of [{ ownerSessionID: "other" }, { sessionId: "browser-b" }, { ownership: "unknown" }]) {
      expect(() => send(stream, "ready", { ...ownership, ...invalid })).toThrow(TypeError)
    }
    send(stream, "ready", ownership)
    expect(() => send(stream, "frame", { ...payload, sessionId: "other" })).toThrow(TypeError)
    expect(() => send(stream, "ready", ownership)).toThrow(TypeError)
  } finally {
    dispose()
  }
})

test("live stream publishes only the owning session events through close and connection rotation", () => {
  const { requests, sources } = captureStreams()
  const events: string[] = []
  let owner = { sessionID: "ses", browserSessionID: "browser-a", authority: captureApiAuthority(), directory: "D:/a" }
  const read = () => readBrowserLiveStream(owner, () => owner, {
    frame: data => events.push(data.sessionId),
    error: error => events.push(error.message),
    close: failed => events.push(failed ? "failed" : "closed"),
  })
  const dispose = read()
  expect(requests[0]).toMatchObject({ authority: owner.authority,
    path: "browser/browser-a/stream?sessionID=ses&directory=D%3A%2Fa", method: "GET" })
  const first = sources[0]!
  send(first, "ready", ownership)
  send(first, "frame", payload)
  owner = { ...owner, directory: "D:/b" }
  send(first, "frame", payload)
  first.onError?.(new Error("old directory"))
  first.onClose?.("late")
  dispose()
  const close = read()
  send(sources[1]!, "ready", ownership)
  renewApiAuthority()
  send(sources[1]!, "frame", payload)
  sources[1]!.onError?.(new Error("retired"))
  sources[1]!.onClose?.("retired")
  close()
  owner = { ...owner, authority: captureApiAuthority(), browserSessionID: "browser-b" }
  const finish = read()
  const next = { ...payload, sessionId: "browser-b" }
  send(sources[2]!, "ready", { ...ownership, sessionId: next.sessionId, ownership: "human" })
  send(sources[2]!, "frame", next)
  sources[2]!.onError?.(new Error("network"))
  sources[2]!.onClose?.("ended")
  send(sources[2]!, "frame", next)
  finish()
  expect(events).toEqual(["browser-a", "browser-b", "network", "failed"])
})
