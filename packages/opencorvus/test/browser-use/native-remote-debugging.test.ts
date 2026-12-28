import { expect, spyOn, test } from "bun:test"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime"
import { connectLoopbackWebSocket, openNativeRemoteDebuggingBridge } from "../../src/browser/runtime/native-cdp-bridge"
import { BrowserModeSchema } from "../../src/browser-use/protocol"
import { Server } from "../../src/server/server"

function startTcpServer(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.end())
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("Expected IPv4 address"))
        return
      }
      resolve({ server, port: address.port })
    })
  })
}

function closeTcpServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

test("parseDevToolsActivePort parses Chrome 144+ 1-line and 2-line formats and rejects malformed content", () => {
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/devtools/browser/5b7a-1234_xy\n")).toEqual({
    port: 9222,
    browserPath: "/devtools/browser/5b7a-1234_xy",
    endpointURL: "ws://127.0.0.1:9222/devtools/browser/5b7a-1234_xy",
  })
  expect(BrowserRuntime.parseDevToolsActivePort("9333\r\n/devtools/browser\r\n")).toEqual({
    port: 9333,
    browserPath: "/devtools/browser",
    endpointURL: "ws://127.0.0.1:9333/devtools/browser",
  })
  expect(BrowserRuntime.parseDevToolsActivePort("9444\n", "[::1]")).toEqual({
    port: 9444,
    browserPath: "/devtools/browser",
    endpointURL: "ws://[::1]:9444/devtools/browser",
  })
  expect(BrowserRuntime.parseDevToolsActivePort("0\n/devtools/browser/abc")).toBeUndefined()
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/json/version")).toBeUndefined()
  expect(BrowserRuntime.parseDevToolsActivePort("9222\n/devtools/browser/abc\nextra")).toBeUndefined()
})

test("resolveDefaultBrowserUserDataDirs maps Chrome/Edge channels, Brave, and Chromium across platforms and env override", () => {
  const win = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "win32",
    env: { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
    homeDir: "C:\\Users\\demo",
  })
  expect(win.map((item) => [item.id, item.name, item.inspectUrl, item.userDataDir])).toEqual([
    ["chrome", "Google Chrome", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Google\\Chrome\\User Data"],
    ["chrome", "Google Chrome Beta", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Google\\Chrome Beta\\User Data"],
    ["chrome", "Google Chrome Dev", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Google\\Chrome Dev\\User Data"],
    ["chrome", "Google Chrome Canary", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Google\\Chrome SxS\\User Data"],
    ["edge", "Microsoft Edge", "edge://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Microsoft\\Edge\\User Data"],
    ["edge", "Microsoft Edge Beta", "edge://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Microsoft\\Edge Beta\\User Data"],
    ["edge", "Microsoft Edge Dev", "edge://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Microsoft\\Edge Dev\\User Data"],
    ["edge", "Microsoft Edge Canary", "edge://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Microsoft\\Edge SxS\\User Data"],
    ["brave", "Brave", "brave://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data"],
    ["chromium", "Chromium", "chrome://inspect/#remote-debugging", "C:\\Users\\demo\\AppData\\Local\\Chromium\\User Data"],
  ])

  const mac = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "darwin",
    env: {},
    homeDir: "/Users/demo",
  })
  expect(mac.map((item) => [item.id, item.userDataDir])).toEqual([
    ["chrome", "/Users/demo/Library/Application Support/Google/Chrome"],
    ["chrome", "/Users/demo/Library/Application Support/Google/Chrome Beta"],
    ["chrome", "/Users/demo/Library/Application Support/Google/Chrome Dev"],
    ["chrome", "/Users/demo/Library/Application Support/Google/Chrome Canary"],
    ["edge", "/Users/demo/Library/Application Support/Microsoft Edge"],
    ["edge", "/Users/demo/Library/Application Support/Microsoft Edge Beta"],
    ["edge", "/Users/demo/Library/Application Support/Microsoft Edge Dev"],
    ["edge", "/Users/demo/Library/Application Support/Microsoft Edge Canary"],
    ["brave", "/Users/demo/Library/Application Support/BraveSoftware/Brave-Browser"],
    ["chromium", "/Users/demo/Library/Application Support/Chromium"],
  ])

  const linux = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "linux",
    env: { XDG_CONFIG_HOME: "/home/demo/.xdg" },
    homeDir: "/home/demo",
  })
  expect(linux.map((item) => [item.id, item.userDataDir])).toEqual([
    ["chrome", "/home/demo/.xdg/google-chrome"],
    ["chrome", "/home/demo/.xdg/google-chrome-beta"],
    ["chrome", "/home/demo/.xdg/google-chrome-unstable"],
    ["edge", "/home/demo/.xdg/microsoft-edge"],
    ["edge", "/home/demo/.xdg/microsoft-edge-beta"],
    ["edge", "/home/demo/.xdg/microsoft-edge-dev"],
    ["brave", "/home/demo/.xdg/BraveSoftware/Brave-Browser"],
    ["chromium", "/home/demo/.xdg/chromium"],
  ])

  const override = BrowserRuntime.resolveDefaultBrowserUserDataDirs({
    platform: "win32",
    env: { OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR: "C:\\Temp\\isolated-chrome\\" },
    homeDir: "C:\\Users\\demo",
  })
  expect(override).toEqual([
    {
      id: "chrome",
      name: "Google Chrome",
      inspectUrl: "chrome://inspect/#remote-debugging",
      userDataDir: "C:\\Temp\\isolated-chrome",
    },
  ])
})

test("discoverNativeRemoteDebugging distinguishes live TCP listeners from stale DevToolsActivePort files and exposes status route", async () => {
  expect(BrowserModeSchema.parse("remote_debugging")).toBe("remote_debugging")

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-native-rd-"))
  const chromeDir = path.join(tempRoot, "chrome")
  const edgeDir = path.join(tempRoot, "edge")
  await Promise.all([fs.mkdir(chromeDir, { recursive: true }), fs.mkdir(edgeDir, { recursive: true })])

  const stale = await startTcpServer()
  const stalePort = stale.port
  await closeTcpServer(stale.server)

  const live = await startTcpServer()
  const previousOverride = process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  try {
    await fs.writeFile(path.join(chromeDir, "DevToolsActivePort"), `${stalePort}\n/devtools/browser/stale-id\n`)
    await fs.writeFile(path.join(edgeDir, "DevToolsActivePort"), `${live.port}\n/devtools/browser/live-edge-id\n`)

    const discovered = await BrowserRuntime.discoverNativeRemoteDebugging({
      candidates: [
        { id: "chrome", name: "Google Chrome", inspectUrl: "chrome://inspect/#remote-debugging", userDataDir: chromeDir },
        { id: "edge", name: "Microsoft Edge", inspectUrl: "edge://inspect/#remote-debugging", userDataDir: edgeDir },
      ],
    })
    expect(discovered).toEqual({
      profiles: [{ id: "chrome", reason: "stale_endpoint" }, { id: "edge", reason: "reachable" }],
      available: true,
      activeBrowser: {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        port: live.port,
        endpointURL: `ws://127.0.0.1:${live.port}/devtools/browser/live-edge-id`,
        userDataDir: edgeDir,
      },
      browsers: [
        {
          id: "edge",
          name: "Microsoft Edge",
          inspectUrl: "edge://inspect/#remote-debugging",
          port: live.port,
          endpointURL: `ws://127.0.0.1:${live.port}/devtools/browser/live-edge-id`,
          userDataDir: edgeDir,
        },
      ],
    })

    // Route exposes public nativeRemoteDebugging without leaking internal userDataDir or endpointURL.
    process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = edgeDir
    const liveStatus = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(liveStatus.nativeRemoteDebugging).toEqual({
      profiles: [{ id: "chrome", reason: "reachable" }],
      available: true,
      activeBrowser: {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        port: live.port,
      },
      browsers: [
        {
          id: "chrome",
          name: "Google Chrome",
          inspectUrl: "chrome://inspect/#remote-debugging",
          port: live.port,
        },
      ],
    })

    process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = chromeDir
    const staleStatus = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(staleStatus.nativeRemoteDebugging).toEqual({
      profiles: [{ id: "chrome", reason: "stale_endpoint" }],
      available: false,
      activeBrowser: null,
      browsers: [],
    })
    process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = tempRoot
    const missing = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(missing).toMatchObject({
      currentMode: "isolated", extensionState: "disconnected",
      nativeRemoteDebugging: { profiles: [{ id: "chrome", reason: "profile_absent" }] },
    })
    await fs.writeFile(path.join(tempRoot, "DevToolsActivePort"), "invalid")
    const invalid = await (await fetch(`${server.url.origin}/global/browser-extension/status`)).json()
    expect(invalid.nativeRemoteDebugging.profiles).toEqual([{ id: "chrome", reason: "profile_invalid" }])
  } finally {
    if (previousOverride === undefined) delete process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR
    else process.env.OPENCORVUS_BROWSER_REMOTE_DEBUGGING_USER_DATA_DIR = previousOverride
    await server.stop(true)
    await closeTcpServer(live.server)
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

function encodeServerWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  const header = Buffer.alloc(4)
  header[0] = 0x81
  header[1] = 126
  header.writeUInt16BE(payload.length, 2)
  return Buffer.concat([header, payload])
}

function startMockCdpServer(
  handler: (msg: Record<string, unknown>, send: (payload: Record<string, unknown>) => void, closeSocket: (reason?: string) => void) => void,
): Promise<{ endpointURL: string; close: () => Promise<void> }> {
  const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
  const server = http.createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  const sockets = new Set<net.Socket>()
  server.on("upgrade", (req, socket: net.Socket, head) => {
    sockets.add(socket)
    const key = req.headers["sec-websocket-key"]
    const accept = crypto.createHash("sha1").update(String(key) + WS_GUID).digest("base64")
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    let buf: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    const send = (payload: Record<string, unknown>) => {
      if (!socket.destroyed) socket.write(encodeServerWsTextFrame(JSON.stringify(payload)))
    }
    const closeSocket = (reason?: string) => {
      if (socket.destroyed) return
      if (reason) socket.write(Buffer.concat([Buffer.from([0x88, 2 + Buffer.byteLength(reason), 3, 232]), Buffer.from(reason)]))
      else socket.end()
    }
    const drain = () => {
      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f
        const masked = (buf[1]! & 0x80) !== 0
        let len = buf[1]! & 0x7f
        let offset = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          offset = 4
        }
        const maskLen = masked ? 4 : 0
        if (buf.length < offset + maskLen + len) return
        const mask = masked ? buf.subarray(offset, offset + 4) : undefined
        const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len))
        buf = buf.subarray(offset + maskLen + len)
        if (mask) {
          for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i & 3]!
        }
        if (opcode === 0x8) {
          socket.end()
          return
        }
        if (opcode === 0x1) handler(JSON.parse(payload.toString("utf8")), send, closeSocket)
      }
    }
    socket.on("data", (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
      drain()
    })
    socket.once("close", () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      if (!addr || typeof addr === "string") {
        server.close()
        reject(new Error("Expected IPv4 address"))
        return
      }
      resolve({
        endpointURL: `ws://127.0.0.1:${addr.port}/devtools/browser/mock-id`,
        close: async () => {
          for (const socket of sockets) socket.destroy()
          await new Promise<void>((done) => server.close(() => done()))
        },
      })
    })
  })
}

test("openNativeRemoteDebuggingBridge isolates created targets and popups from pre-existing tabs and surfaces approval errors", async () => {
  await expect(connectLoopbackWebSocket("ws://example.com:9222/devtools/browser/abc")).rejects.toThrow(/loopback/)

  const upstreamMethods: string[] = []
  const cdp = await startMockCdpServer((msg, send) => {
    const id = msg.id as number | undefined
    const method = msg.method as string | undefined
    if (method) upstreamMethods.push(method)
    if (method === "Browser.getVersion") {
      send({ id, result: { product: "Chrome/159.0.0.0" } })
      return
    }
    if (method === "Target.setDiscoverTargets") {
      send({ id, result: {} })
      send({ method: "Target.targetCreated", params: { targetInfo: { targetId: "existing-frozen-tab", type: "page" } } })
      return
    }
    if (method === "Target.createTarget") {
      send({ id, result: { targetId: "owned-tab-1" } })
      return
    }
    if (method === "Target.attachToTarget") {
      const targetId = (msg.params as { targetId: string }).targetId
      const sessionId = `session-${targetId}`
      send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { targetId, type: "page" }, waitingForDebugger: false } })
      send({ id, result: { sessionId } })
      if (targetId === "owned-tab-1") {
        // Emit one unrelated user tab and one popup opened by owned-tab-1.
        send({ method: "Target.targetCreated", params: { targetInfo: { targetId: "user-tab-2", type: "page" } } })
        send({ method: "Target.targetCreated", params: { targetInfo: { targetId: "owned-popup-1", openerId: "owned-tab-1", type: "page" } } })
      }
      return
    }
    if (typeof id === "number") send({ id, result: {} })
  })

  try {
    const bridge = await openNativeRemoteDebuggingBridge({ endpointURL: cdp.endpointURL, timeoutMs: 5_000 })
    expect(bridge.browserProduct).toBe("Chrome/159.0.0.0")
    const client = await connectLoopbackWebSocket(bridge.endpointURL, 5_000)
    const received: Array<Record<string, unknown>> = []
    client.onMessage = (raw) => received.push(JSON.parse(raw))

    // Browser-level Target.setAutoAttach is answered locally without reaching upstream.
    client.send(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } }))
    await Bun.sleep(40)
    expect(received).toContainEqual({ id: 1, result: {} })
    expect(upstreamMethods).toEqual(["Browser.getVersion", "Target.setDiscoverTargets"])

    // Creating a target attaches the owned tab and its popup, while ignoring existing/unrelated tabs.
    client.send(JSON.stringify({ id: 2, method: "Target.createTarget", params: { url: "about:blank" } }))
    await Bun.sleep(80)
    const attachedTargets = received
      .filter((item) => item.method === "Target.attachedToTarget")
      .map((item) => ((item.params as Record<string, unknown>).targetInfo as Record<string, unknown>).targetId)
    expect(attachedTargets).toEqual(["owned-tab-1", "owned-popup-1"])
    expect(received).toContainEqual({ id: 2, result: { targetId: "owned-tab-1" } })

    client.close()
    await bridge.close()
  } finally {
    await cdp.close()
  }

  // Closing upstream before Browser.getVersion resolves surfaces an actionable approval diagnostic.
  const denied = await startMockCdpServer((msg, _send, closeSocket) => {
    if (msg.method === "Browser.getVersion") closeSocket()
  })
  try {
    await expect(openNativeRemoteDebuggingBridge({ endpointURL: denied.endpointURL, timeoutMs: 3_000 })).rejects.toThrow(
      /Allow remote debugging/i,
    )
  } finally {
    await denied.close()
  }

  // Aborting during Browser.getVersion approval cancels immediately without waiting for timeout.
  const hanging = await startMockCdpServer(() => {
    // Hold Browser.getVersion indefinitely to simulate a waiting browser Allow dialog.
  })
  try {
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 80)
    await expect(
      openNativeRemoteDebuggingBridge({ endpointURL: hanging.endpointURL, timeoutMs: 10_000, signal: controller.signal }),
    ).rejects.toThrow(/cancelled/i)
    expect(Date.now() - started).toBeLessThan(2_000)
  } finally {
    await hanging.close()
  }
})

test("WebSocket close frame notifies the bridge with its physical close reason", async () => {
  const cdp = await startMockCdpServer((_request, _send, close) => close("browser stopped"))
  try {
    const peer = await connectLoopbackWebSocket(cdp.endpointURL)
    const closed = Promise.withResolvers<string | undefined>()
    peer.onClose = closed.resolve
    peer.send(JSON.stringify({ id: 1, method: "Browser.getVersion" }))
    expect(await closed.promise).toBe("browser stopped")
  } finally { await cdp.close() }
})

test("cancellation during loopback listen joins the newly created server", async () => {
  const cdp = await startMockCdpServer(({ id }, send) => send({ id, result: {} }))
  const controller = new AbortController()
  const create = http.createServer
  const closed = Promise.withResolvers<string>()
  using intercept = spyOn(http, "createServer").mockImplementation(new Proxy(create, {
    apply(target, receiver, args) {
      const server: http.Server = Reflect.apply(target, receiver, args)
      server.once("listening", () => controller.abort())
      server.once("close", () => closed.resolve("released"))
      return server
    },
  }))
  try {
    await expect(openNativeRemoteDebuggingBridge({ endpointURL: cdp.endpointURL, signal: controller.signal }))
      .rejects.toThrow(/cancelled/)
    expect(await closed.promise).toBe("released")
  } finally { await cdp.close() }
})

test.each(["denied", "timeout"])("creation reports attachment %s and releases its exact target", async (scenario) => {
  const released = Promise.withResolvers<unknown>()
  const cdp = await startMockCdpServer(({ id, method, params }, send) => {
    if (method === "Target.attachToTarget") {
      if (scenario === "denied") send({ id, error: { code: -32003, message: "access denied" } })
      return
    }
    if (method === "Target.closeTarget") released.resolve(params)
    send({ id, result: method === "Target.createTarget" ? { targetId: "created" } : {} })
  })
  try {
    const bridge = await openNativeRemoteDebuggingBridge({ endpointURL: cdp.endpointURL, timeoutMs: 500 })
    try {
      const client = await connectLoopbackWebSocket(bridge.endpointURL)
      const received = Promise.withResolvers<unknown>()
      client.onMessage = raw => received.resolve(JSON.parse(raw))
      client.send(JSON.stringify({ id: 6, method: "Target.createTarget", params: { url: "about:blank" } }))
      expect(await received.promise).toEqual({ id: 6, error: scenario === "denied"
        ? { code: -32003, message: "access denied" }
        : { code: -32000, message: "Browser CDP Target.attachToTarget timed out after 500ms" } })
      expect(await released.promise).toEqual({ targetId: "created" })
      client.close()
    } finally { await bridge.close() }
  } finally { await cdp.close() }
})
