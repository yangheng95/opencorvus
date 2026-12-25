import crypto from "node:crypto"
import http from "node:http"
import net from "node:net"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const MAX_FRAME_BYTES = 256 * 1024 * 1024

interface WsPeer {
  send(text: string): void
  close(): void
  onMessage?: (text: string) => void
  onClose?: (reason?: string) => void
}

function encodeWsFrame(opcode: number, payload: Buffer, masked: boolean): Buffer {
  const len = payload.length
  const maskBit = masked ? 0x80 : 0
  let header: Buffer
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = maskBit | len
  } else if (len < 65_536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = maskBit | 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = maskBit | 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  if (!masked) return Buffer.concat([header, payload])
  const mask = crypto.randomBytes(4)
  const maskedPayload = Buffer.allocUnsafe(len)
  for (let i = 0; i < len; i++) {
    maskedPayload[i] = payload[i]! ^ mask[i & 3]!
  }
  return Buffer.concat([header, mask, maskedPayload])
}

function attachWsFrameCodec(socket: net.Socket, outgoingMasked: boolean, initialBytes?: Buffer): WsPeer {
  let buf: Buffer = initialBytes && initialBytes.length > 0 ? Buffer.from(initialBytes) : Buffer.alloc(0)
  let closed = false
  let notified = false
  let reason: string | undefined
  let listener: WsPeer["onClose"]
  let fragOpcode = 0
  let fragChunks: Buffer[] = []

  const sendFrame = (opcode: number, payload: Buffer | string) => {
    if (closed || socket.destroyed) return
    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8")
    socket.write(encodeWsFrame(opcode, bytes, outgoingMasked))
  }

  const peer: WsPeer = {
    set onClose(callback: WsPeer["onClose"]) {
      listener = callback
      if (notified && listener) listener(reason)
    },
    send(text: string) {
      sendFrame(0x1, text)
    },
    close() {
      if (closed) return
      closed = true
      try {
        if (!socket.destroyed) {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0), outgoingMasked))
          socket.end()
        }
      } catch {}
    },
  }

  const finish = (message?: string) => {
    if (notified) return
    notified = true
    closed = true
    reason = message
    listener?.(reason)
  }

  const drain = () => {
    while (buf.length >= 2) {
      const b0 = buf[0]!
      const b1 = buf[1]!
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2
      if (payloadLen === 126) {
        if (buf.length < 4) return
        payloadLen = buf.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (buf.length < 10) return
        const bigLen = buf.readBigUInt64BE(2)
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          peer.close()
          finish("WebSocket frame exceeds limit")
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }
      if (payloadLen > MAX_FRAME_BYTES) {
        peer.close()
        finish("WebSocket frame exceeds limit")
        return
      }
      const maskLen = masked ? 4 : 0
      if (buf.length < offset + maskLen + payloadLen) return
      const mask = masked ? buf.subarray(offset, offset + 4) : undefined
      const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen))
      buf = buf.subarray(offset + maskLen + payloadLen)
      if (mask) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] = payload[i]! ^ mask[i & 3]!
        }
      }
      if (opcode === 0x8) {
        const closeReason = payload.length > 2 ? payload.subarray(2).toString("utf8") : undefined
        peer.close()
        finish(closeReason)
        return
      }
      if (opcode === 0x9) {
        sendFrame(0xa, payload)
        continue
      }
      if (opcode === 0xa) continue
      if (opcode === 0x0) {
        fragChunks.push(payload)
        if (fin) {
          const full = Buffer.concat(fragChunks)
          fragChunks = []
          if (fragOpcode === 0x1) peer.onMessage?.(full.toString("utf8"))
        }
      } else if (fin) {
        if (opcode === 0x1) peer.onMessage?.(payload.toString("utf8"))
      } else {
        fragOpcode = opcode
        fragChunks = [payload]
      }
    }
  }

  socket.on("data", (chunk: Buffer) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
    drain()
  })
  socket.on("close", () => finish())
  socket.on("error", (err) => finish(err.message))

  if (buf.length > 0) queueMicrotask(drain)
  return peer
}

function isLoopbackAddress(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost"
}

/**
 * Connects directly to a local loopback WebSocket over raw TCP (`node:net`),
 * bypassing HTTP_PROXY/HTTPS_PROXY/ALL_PROXY and surfacing exact HTTP upgrade
 * or socket errors.
 */
export function connectLoopbackWebSocket(endpointURL: string, timeoutMs = 15_000, signal?: AbortSignal): Promise<WsPeer> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Browser remote debugging connection cancelled"))
  }
  let parsed: URL
  try {
    parsed = new URL(endpointURL)
  } catch {
    return Promise.reject(new Error(`Invalid CDP WebSocket URL: ${endpointURL}`))
  }
  if (parsed.protocol !== "ws:" || !isLoopbackAddress(parsed.hostname)) {
    return Promise.reject(new Error(`Native remote debugging requires a loopback ws:// endpoint: ${endpointURL}`))
  }
  const port = Number(parsed.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    return Promise.reject(new Error(`Invalid CDP WebSocket port: ${endpointURL}`))
  }
  const connectHost = parsed.hostname.replace(/^\[|\]$/g, "")
  const hostHeader = parsed.hostname.includes(":") ? `[${connectHost}]:${port}` : `${connectHost}:${port}`
  const pathWithQuery = `${parsed.pathname || "/"}${parsed.search || ""}`
  const wsKey = crypto.randomBytes(16).toString("base64")
  const expectedAccept = crypto.createHash("sha1").update(wsKey + WS_GUID).digest("base64")

  return new Promise((resolve, reject) => {
    let settled = false
    let handshakeBuf: Buffer = Buffer.alloc(0)
    const socket = net.createConnection({ host: connectHost, port })

    const cleanupSignal = () => {
      signal?.removeEventListener("abort", onAbort)
    }

    const fail = (message: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanupSignal()
      socket.destroy()
      reject(new Error(message))
    }

    const onAbort = () => fail("Browser remote debugging connection cancelled")
    signal?.addEventListener("abort", onAbort, { once: true })

    const timer = setTimeout(() => {
      fail(`Timed out after ${timeoutMs}ms connecting to ${endpointURL}`)
    }, timeoutMs)

    socket.once("connect", () => {
      socket.write(
        `GET ${pathWithQuery} HTTP/1.1\r\n` +
          `Host: ${hostHeader}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${wsKey}\r\n` +
          `Sec-WebSocket-Version: 13\r\n\r\n`,
      )
    })

    const onHandshakeData = (chunk: Buffer) => {
      handshakeBuf = handshakeBuf.length === 0 ? chunk : Buffer.concat([handshakeBuf, chunk])
      const headerEnd = handshakeBuf.indexOf("\r\n\r\n")
      if (headerEnd < 0) {
        if (handshakeBuf.length > 65_536) fail(`Oversized HTTP upgrade response from ${endpointURL}`)
        return
      }
      const headerText = handshakeBuf.subarray(0, headerEnd).toString("utf8")
      const remainder = handshakeBuf.subarray(headerEnd + 4)
      const [statusLine, ...headerLines] = headerText.split("\r\n")
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(statusLine ?? "")
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0
      if (statusCode !== 101) {
        const snippet = remainder.toString("utf8").trim().slice(0, 160)
        fail(
          `Browser rejected CDP WebSocket upgrade (${statusLine?.trim() || "invalid response"})${snippet ? `: ${snippet}` : ""}`,
        )
        return
      }
      const headers = new Map<string, string>()
      for (const line of headerLines) {
        const sep = line.indexOf(":")
        if (sep > 0) headers.set(line.slice(0, sep).trim().toLowerCase(), line.slice(sep + 1).trim())
      }
      if (headers.get("sec-websocket-accept") !== expectedAccept) {
        fail(`Invalid Sec-WebSocket-Accept header from ${endpointURL}`)
        return
      }
      settled = true
      clearTimeout(timer)
      cleanupSignal()
      socket.off("data", onHandshakeData)
      socket.off("error", onHandshakeError)
      socket.off("close", onHandshakeClose)
      resolve(attachWsFrameCodec(socket, true, remainder))
    }

    const onHandshakeError = (err: Error) => {
      fail(`Could not reach browser debugging socket ${endpointURL}: ${err.message}`)
    }

    const onHandshakeClose = () => {
      fail(`Browser closed debugging socket ${endpointURL} before completing WebSocket handshake`)
    }

    socket.on("data", onHandshakeData)
    socket.once("error", onHandshakeError)
    socket.once("close", onHandshakeClose)
  })
}

function createLoopbackWebSocketServer(
  onClient: (peer: WsPeer) => void,
): Promise<{ endpointURL: string; close: () => Promise<void> }> {
  const token = crypto.randomBytes(24).toString("hex")
  let accepted = false
  const server = http.createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })

  server.on("upgrade", (req, socket: net.Socket, head) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1")
    const key = req.headers["sec-websocket-key"]
    if (accepted || parsed.pathname !== `/${token}` || typeof key !== "string") {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n")
      socket.destroy()
      return
    }
    accepted = true
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64")
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    const peer = attachWsFrameCodec(socket, false, head)
    onClient(peer)
  })

  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      if (!addr || typeof addr === "string") {
        server.close()
        reject(new Error("Failed to bind local CDP bridge server"))
        return
      }
      resolve({
        endpointURL: `ws://127.0.0.1:${addr.port}/${token}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
          }),
      })
    })
  })
}

export interface NativeRemoteDebuggingBridge {
  endpointURL: string
  browserProduct: string
  close: () => Promise<void>
}

interface CdpMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { code?: number; message?: string }
  sessionId?: string
}

/**
 * Bridges Playwright's `connectOverCDP` to a running Chrome/Edge 144+ native
 * `DevToolsActivePort` WebSocket without attaching pre-existing user tabs.
 *
 * Playwright's direct `connectOverCDP` sends `Target.setAutoAttach` across the
 * entire browser and awaits `_waitForAllPagesToBeInitialized()`, which hangs
 * until timeout whenever a daily-driver browser has sleeping/discarded Memory
 * Saver tabs or a stalled background renderer. This bridge authorizes first via
 * `Browser.getVersion`, answers browser-level `Target.setAutoAttach` cleanly
 * with zero pre-existing targets, and attaches only targets created by
 * OpenCorvus (plus their popups and child sessions).
 */
export async function openNativeRemoteDebuggingBridge(input: {
  endpointURL: string
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<NativeRemoteDebuggingBridge> {
  const timeoutMs = input.timeoutMs ?? 45_000
  const deadline = Date.now() + timeoutMs
  const remaining = () => Math.max(1_000, deadline - Date.now())
  const signal = input.signal

  const upstream = await connectLoopbackWebSocket(input.endpointURL, Math.min(timeoutMs, 15_000), signal)

  const ownedTargetIds = new Set<string>()
  const ownedSessionIds = new Set<string>()
  const pendingCreateTargetIds = new Set<number>()
  const pendingAttachTargetIds = new Map<number, string>()
  const pendingAttachBrowserIds = new Set<number>()
  const bridgePending = new Map<number, { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }>()
  let nextBridgeId = 1_000_000_000
  let clientPeer: WsPeer | undefined
  let closed = false

  const sendUpstream = (msg: object) => {
    if (!closed) upstream.send(JSON.stringify(msg))
  }

  const sendClient = (msg: object) => {
    if (!closed && clientPeer) clientPeer.send(JSON.stringify(msg))
  }

  const bridgeRpc = (method: string, params: Record<string, unknown> = {}, rpcTimeoutMs = remaining()) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closed) {
        reject(new Error(`Browser remote debugging connection closed before ${method} completed`))
        return
      }
      const id = ++nextBridgeId
      const timer = setTimeout(() => {
        bridgePending.delete(id)
        reject(
          new Error(
            method === "Browser.getVersion"
              ? `Timed out after ${Math.round(rpcTimeoutMs / 1000)}s waiting for browser remote debugging approval (check Chrome/Edge for the Allow prompt)`
              : `Browser CDP ${method} timed out after ${rpcTimeoutMs}ms`,
          ),
        )
      }, rpcTimeoutMs)
      bridgePending.set(id, {
        resolve: (res) => {
          clearTimeout(timer)
          resolve(res)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      sendUpstream({ id, method, params })
    })

  let starting: ReturnType<typeof createLoopbackWebSocketServer> | undefined
  let closing: Promise<void> | undefined
  const teardown = (reason?: string) => {
    if (closing) return closing
    closed = true
    closing = Promise.resolve().then(async () => {
      const suffix = reason ? `: ${reason}` : ""
      for (const pending of bridgePending.values()) {
        pending.reject(new Error(`Browser closed the remote debugging connection${suffix} (check the browser Allow remote debugging prompt)`))
      }
      bridgePending.clear()
      clientPeer?.close()
      clientPeer = undefined
      upstream.close()
      const server = await starting?.catch(() => undefined)
      await server?.close()
    })
    return closing
  }

  upstream.onClose = (reason) => { void teardown(reason) }

  upstream.onMessage = (raw) => {
    let msg: CdpMessage
    try {
      msg = JSON.parse(raw) as CdpMessage
    } catch {
      return
    }

    if (typeof msg.id === "number" && bridgePending.has(msg.id)) {
      const pending = bridgePending.get(msg.id)!
      bridgePending.delete(msg.id)
      if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error), { cause: msg.error }))
      else pending.resolve(msg.result ?? {})
      return
    }

    if (typeof msg.id === "number" && pendingCreateTargetIds.has(msg.id)) {
      pendingCreateTargetIds.delete(msg.id)
      const createdId = typeof msg.result?.targetId === "string" ? msg.result.targetId : undefined
      if (createdId) {
        ownedTargetIds.add(createdId)
        void bridgeRpc("Target.attachToTarget", { targetId: createdId, flatten: true }, Math.min(timeoutMs, 15_000))
          .then((res) => {
            if (!ownedTargetIds.has(createdId) || typeof res.sessionId !== "string" || !res.sessionId)
              throw new Error("Target disappeared or attachment returned no session")
            ownedSessionIds.add(res.sessionId)
            sendClient(msg)
          })
          .catch((error: unknown) => {
            if (ownedTargetIds.delete(createdId)) {
              void bridgeRpc("Target.closeTarget", { targetId: createdId }, 5_000).catch(() => {})
            }
            const cause = error instanceof Error ? error.cause as CdpMessage["error"] : undefined
            sendClient({ id: msg.id, error: { code: cause?.code ?? -32000,
              message: error instanceof Error ? error.message : String(error) } })
          })
        return
      }
      sendClient(msg)
      return
    }

    if (typeof msg.id === "number" && pendingAttachTargetIds.has(msg.id)) {
      const attachedTargetId = pendingAttachTargetIds.get(msg.id)!
      pendingAttachTargetIds.delete(msg.id)
      if (typeof msg.result?.sessionId === "string") {
        ownedTargetIds.add(attachedTargetId)
        ownedSessionIds.add(msg.result.sessionId)
      }
      sendClient(msg)
      return
    }

    if (typeof msg.id === "number" && pendingAttachBrowserIds.has(msg.id)) {
      pendingAttachBrowserIds.delete(msg.id)
      if (typeof msg.result?.sessionId === "string") {
        ownedSessionIds.add(msg.result.sessionId)
      }
      sendClient(msg)
      return
    }

    if (typeof msg.id !== "number") {
      if (msg.method === "Target.targetCreated") {
        const info = msg.params?.targetInfo as { targetId?: string; openerId?: string } | undefined
        if (info?.targetId && info.openerId && ownedTargetIds.has(info.openerId) && !ownedTargetIds.has(info.targetId)) {
          ownedTargetIds.add(info.targetId)
          void bridgeRpc("Target.attachToTarget", { targetId: info.targetId, flatten: true }, 15_000)
            .then((res) => {
              if (typeof res.sessionId === "string") ownedSessionIds.add(res.sessionId)
            })
            .catch(() => {})
        }
        return
      }
      if (msg.method === "Target.targetDestroyed") {
        const targetId = typeof msg.params?.targetId === "string" ? msg.params.targetId : undefined
        if (targetId && ownedTargetIds.has(targetId)) {
          ownedTargetIds.delete(targetId)
          sendClient(msg)
        }
        return
      }
      if (msg.method === "Target.targetInfoChanged") {
        const info = msg.params?.targetInfo as { targetId?: string } | undefined
        if (info?.targetId && ownedTargetIds.has(info.targetId)) sendClient(msg)
        return
      }
      if (msg.method === "Target.attachedToTarget") {
        const info = msg.params?.targetInfo as { targetId?: string } | undefined
        const childSessionId = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : undefined
        const belongsToOwnedSession = Boolean(msg.sessionId && ownedSessionIds.has(msg.sessionId))
        const belongsToOwnedTarget = Boolean(info?.targetId && ownedTargetIds.has(info.targetId))
        if (belongsToOwnedSession || belongsToOwnedTarget) {
          if (childSessionId) ownedSessionIds.add(childSessionId)
          if (info?.targetId) ownedTargetIds.add(info.targetId)
          sendClient(msg)
        }
        return
      }
      if (msg.method === "Target.detachedFromTarget") {
        const detachedSessionId = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : undefined
        if (detachedSessionId && ownedSessionIds.has(detachedSessionId)) {
          ownedSessionIds.delete(detachedSessionId)
          sendClient(msg)
        }
        return
      }
      if (msg.sessionId && !ownedSessionIds.has(msg.sessionId)) {
        return
      }
    }

    sendClient(msg)
  }

  const onHandshakeAbort = () => {
    if (closed) return
    for (const pending of bridgePending.values()) {
      pending.reject(new Error("Browser remote debugging connection cancelled"))
    }
    bridgePending.clear()
    void teardown()
  }
  signal?.addEventListener("abort", onHandshakeAbort, { once: true })

  try {
    if (signal?.aborted) throw new Error("Browser remote debugging connection cancelled")
    const version = await bridgeRpc("Browser.getVersion", {}, remaining())
    if (signal?.aborted) throw new Error("Browser remote debugging connection cancelled")
    await bridgeRpc("Target.setDiscoverTargets", { discover: true }, Math.min(remaining(), 10_000))
    if (closed || signal?.aborted) throw new Error("Browser remote debugging connection cancelled")
    starting = createLoopbackWebSocketServer((peer) => {
      if (closed) return peer.close()
      clientPeer = peer
      peer.onMessage = (raw) => {
        let msg: CdpMessage
        try {
          msg = JSON.parse(raw) as CdpMessage
        } catch {
          return
        }
        if (!msg.sessionId && msg.method === "Target.setAutoAttach" && typeof msg.id === "number") {
          sendClient({ id: msg.id, result: {} })
          return
        }
        if (!msg.sessionId && msg.method === "Target.createTarget" && typeof msg.id === "number") {
          pendingCreateTargetIds.add(msg.id)
          sendUpstream(msg)
          return
        }
        if (
          !msg.sessionId &&
          msg.method === "Target.attachToTarget" &&
          typeof msg.id === "number" &&
          typeof msg.params?.targetId === "string"
        ) {
          pendingAttachTargetIds.set(msg.id, msg.params.targetId)
          sendUpstream(msg)
          return
        }
        if (!msg.sessionId && msg.method === "Target.attachToBrowserTarget" && typeof msg.id === "number") {
          pendingAttachBrowserIds.add(msg.id)
          sendUpstream(msg)
          return
        }
        sendUpstream(msg)
      }
      peer.onClose = () => {
        if (clientPeer === peer) clientPeer = undefined
        void teardown()
      }
    })
    const server = await starting
    if (closed || signal?.aborted) throw new Error("Browser remote debugging connection cancelled")
    signal?.removeEventListener("abort", onHandshakeAbort)
    return {
      endpointURL: server.endpointURL,
      browserProduct: typeof version.product === "string" ? version.product : "Chrome",
      close: teardown,
    }
  } catch (error) {
    signal?.removeEventListener("abort", onHandshakeAbort)
    await teardown()
    throw error
  }
}
