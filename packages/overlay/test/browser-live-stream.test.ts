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

test("live stream publishes only the owning session events through close and connection rotation", () => {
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
  first.onEvent(JSON.stringify({ ...payload, sessionId: "other" }))
  first.onEvent(JSON.stringify(payload))
  owner = { ...owner, directory: "D:/b" }
  first.onError?.(new Error("old directory"))
  first.onClose?.("late")
  dispose()
  const close = read()
  renewApiAuthority()
  sources[1]!.onEvent(JSON.stringify(payload))
  sources[1]!.onError?.(new Error("retired"))
  sources[1]!.onClose?.("retired")
  close()
  owner = { ...owner, authority: captureApiAuthority(), browserSessionID: "browser-b" }
  const finish = read()
  sources[2]!.onEvent(JSON.stringify({ ...payload, sessionId: "browser-b" }))
  sources[2]!.onError?.(new Error("network"))
  sources[2]!.onClose?.("ended")
  finish()
  expect(events).toEqual(["browser-a", "browser-b", "network", "failed"])
})
