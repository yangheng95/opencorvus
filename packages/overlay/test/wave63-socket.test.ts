import { expect, test } from "bun:test"
import { STREAM_SOCKET_PROTOCOL } from "@opencorvus-ai/transport-protocol"
import { configure, getServerUrl } from "../src/services/api-state"
import { createTauriTransport } from "../src/services/tauri-transport"

const response = JSON.stringify({ type: "response", status: 200, statusText: "OK", streaming: true })
const data = new TextEncoder().encode("data: hello 世界\n\n")
for (const [name, frames, result] of [
  ["events", [response, data.slice(0, 13), data.slice(13), JSON.stringify({ type: "end" })], ["open", "hello 世界", "stream-done"]],
  ["rejected", [JSON.stringify({ type: "response", status: 404, statusText: "Missing", streaming: false }),
    JSON.stringify({ type: "error", message: "Unknown task" })], ["Unknown task", "stream-socket-error"]],
  ["early-data", [data], ["Stream data requires a streaming response", "stream-socket-error"]],
  ["duplicate", [response, response], ["open", "Duplicate stream socket response", "stream-socket-error"]],
  ["disconnect", [response], ["open", "stream socket disconnected", "stream-socket-error"]],
  ["abort", [response], ["open", "aborted"]],
] as const) {
  test(`stream transport settles ${name} against the original reader`, async () => {
    const original = getServerUrl()
    const controller = new AbortController()
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, host) {
        if (request.method === "POST") return Response.json({ ticket: "wave63" })
        if (!host.upgrade(request, { headers: { "Sec-WebSocket-Protocol": STREAM_SOCKET_PROTOCOL } }))
          return new Response("upgrade required", { status: 400 })
      },
      websocket: {
        message() { throw new Error("Unexpected client frame") },
        open(socket) {
          for (const frame of frames) socket.send(frame)
          if (name === "disconnect") socket.close()
        },
      },
    })
    try {
      configure({ serverUrl: server.url.origin, directory: "" })
      const events: string[] = []
      const closed = Promise.withResolvers<void>()
      createTauriTransport("browser").openStream({ path: "work-ledger/events", signal: controller.signal }, {
        onOpen() {
          events.push("open")
          if (name === "abort") controller.abort()
        },
        onEvent: (message) => events.push(message),
        onError: (error) => events.push(error.message),
        onClose(reason) {
          events.push(reason)
          closed.resolve()
        },
      })
      await closed.promise
      expect(events).toEqual([...result])
    } finally {
      controller.abort()
      configure({ serverUrl: original, directory: "" })
      await server.stop(true)
    }
  })
}
