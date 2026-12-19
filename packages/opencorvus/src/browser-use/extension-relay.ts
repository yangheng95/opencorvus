import { randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { ExtensionBundle, extensionAddresses, EXTENSION_SOCKET } from "./extension-bundle"
import { CdpCommand, ExtensionCdp, ExtensionTab } from "./extension-cdp"
import { BrowserUseError } from "./protocol"

export { EXTENSION_SOCKET }
export const CDP_SOCKET = "/global/browser-extension/cdp"
const header = "x-opencorvus-cdp-token"
const Hello = z.object({
  type: z.literal("hello"),
  token: z.string(),
  extensionVersion: z.string(),
  browserName: z.string(),
  userAgent: z.string(),
  paused: z.boolean(),
  tabs: ExtensionTab.array(),
})
const Message = z.discriminatedUnion("type", [
  Hello.pick({ paused: true, tabs: true }).extend({ type: z.literal("tabs_changed") }),
  z.object({ type: z.literal("response"), id: z.number(), result: z.unknown() }),
  z.object({ type: z.literal("error"), id: z.number(), error: z.string() }),
  z.object({
    type: z.literal("event"),
    tabId: z.number(),
    childSessionId: z.string().optional(),
    method: z.string(),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({ type: z.literal("detached"), tabId: z.number() }),
  z.object({ type: z.literal("ping") }),
])
type Channel = { send(data: string): number; close(code?: number, reason?: string): void }
export interface RelaySocketOwner {
  open(socket: Channel): void
  message(data: string | Buffer): void
  close(): void
  drain(): void
}

function equal(actual: string, expected?: string) {
  if (!expected) return false
  const bytes = Buffer.from(actual)
  return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected))
}

function parse(data: string | Buffer) {
  try {
    return JSON.parse(data.toString())
  } catch {
    return null
  }
}

class Peer {
  readonly connectedAt = Date.now()
  private id = 0
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  cdp?: { model: ExtensionCdp; socket: Channel }
  private watchdog: ReturnType<typeof setTimeout> = setTimeout(
    () => this.socket.close(4000, "Heartbeat expired"),
    65000,
  )

  constructor(
    readonly socket: Channel,
    readonly info: Omit<z.infer<typeof Hello>, "token">,
  ) {}

  request = (method: string, params: Record<string, unknown>) => {
    const id = ++this.id
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error("Extension request timed out: " + method))
      }, 30000)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.socket.send(JSON.stringify({ type: "request", id, method, params }))
    })
  }

  receive(message: z.infer<typeof Message>) {
    this.watchdog.refresh()
    switch (message.type) {
      case "ping":
        this.socket.send('{"type":"pong"}')
        break
      case "error":
      case "response": {
        const pending = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (message.type === "error") pending?.reject(new Error(message.error))
        else pending?.resolve(message.result)
        break
      }
      case "tabs_changed":
        this.info.tabs = message.tabs
        this.info.paused = message.paused
        if (message.paused) this.closeCdp()
        else this.cdp?.model.update(message.tabs)
        break
      case "event":
        this.cdp?.model.event(message.tabId, message.childSessionId, message.method, message.params)
        break
      case "detached":
        this.cdp?.model.detached(message.tabId)
        break
    }
  }

  closeCdp() {
    const client = this.cdp
    this.cdp = undefined
    client?.model.close()
    client?.socket.close(1000, "Control ended")
  }

  close(replaced: boolean) {
    clearTimeout(this.watchdog)
    this.closeCdp()
    for (const call of this.pending.values()) call.reject(new Error("Browser extension disconnected"))
    this.pending.clear()
    this.socket.close(replaced ? 4002 : 1000, replaced ? "Replaced" : "Disconnected")
  }
}

export function localRelayRequest(request: Request, server: Pick<Bun.Server<unknown>, "requestIP">) {
  const address = server.requestIP(request)?.address
  const host = new URL(request.url).hostname
  return (
    (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1") &&
    (host === "127.0.0.1" || host === "localhost" || host === "[::1]")
  )
}

// Each listener owns its sockets. Only an authenticated extension can become
// the active browser for this process. Worker tickets never enter public input.
export class BrowserExtensionRelay {
  private static active?: BrowserExtensionRelay
  private readonly waiting = new Set<Channel>()
  private readonly tickets = new Map<string, ReturnType<typeof setTimeout>>()
  private peer?: Peer
  private disposed = false
  readonly bundle: ExtensionBundle

  constructor(readonly port: number) {
    this.bundle = new ExtensionBundle(port)
  }

  static connect() {
    const relay = this.active
    if (!relay?.peer || relay.peer.info.paused) {
      throw new BrowserUseError(
        "BROWSER_ATTACH_FAILED",
        relay?.peer
          ? "Resume control in OpenCorvus Real Browser."
          : "Connect OpenCorvus Real Browser before opening an extension session.",
      )
    }
    const token = randomBytes(32).toString("hex")
    const revoke = () => {
      clearTimeout(relay.tickets.get(token))
      relay.tickets.delete(token)
    }
    relay.tickets.set(token, setTimeout(revoke, 30000))
    return { endpoint: `ws://127.0.0.1:${relay.port}${CDP_SOCKET}`, headers: { [header]: token }, revoke }
  }

  status() {
    const info = this.peer?.info
    const tabs = info?.tabs ?? []
    return {
      connected: !!info,
      paused: info?.paused ?? false,
      browserName: info?.browserName ?? null,
      userAgent: info?.userAgent ?? null,
      connectedAt: this.peer?.connectedAt ?? null,
      extensionVersion: info?.extensionVersion,
      tabCount: tabs.length,
      attachedTabCount: tabs.filter((tab) => tab.attached).length,
      tabs,
    }
  }

  private revokeTickets() {
    for (const timer of this.tickets.values()) clearTimeout(timer)
    this.tickets.clear()
  }

  private disconnect(replaced = false) {
    if (BrowserExtensionRelay.active === this) BrowserExtensionRelay.active = undefined
    this.revokeTickets()
    const peer = this.peer
    this.peer = undefined
    peer?.close(replaced)
  }

  static unpair() {
    this.active?.disconnect()
  }

  dispose() {
    this.disposed = true
    this.disconnect()
    for (const socket of this.waiting) socket.close(1001)
    this.waiting.clear()
  }

  private extensionOwner(): RelaySocketOwner {
    let socket: Channel
    let peer: Peer | undefined
    let timeout: ReturnType<typeof setTimeout>
    let verifying = false
    const fail = () => {
      this.waiting.delete(socket)
      clearTimeout(timeout)
      socket.close(4001, "Pairing required")
    }
    const authenticate = async (data: string | Buffer) => {
      const hello = Hello.safeParse(parse(data))
      if (!hello.success) return fail()
      const { token, ...info } = hello.data
      await this.bundle.exclusive(async () => {
        const expected = await this.bundle.readToken()
        if (!this.waiting.has(socket) || this.disposed) return
        if (!equal(token, expected)) return fail()
        clearTimeout(timeout)
        this.waiting.delete(socket)
        BrowserExtensionRelay.active?.disconnect(true)
        BrowserExtensionRelay.active = this
        this.peer = peer = new Peer(socket, info)
        socket.send('{"type":"ready"}')
      })
    }
    return {
      open: (channel) => {
        socket = channel
        this.waiting.add(socket)
        timeout = setTimeout(fail, 5000)
      },
      message: (data) => {
        if (!peer) {
          if (verifying) return fail()
          verifying = true
          void authenticate(data).catch(fail)
          return
        }
        if (this.peer !== peer) return
        const message = Message.safeParse(parse(data))
        if (!message.success) return socket.close(1008, "Invalid extension message")
        if (message.data.type === "tabs_changed" && message.data.paused) this.revokeTickets()
        peer.receive(message.data)
      },
      close: () => {
        clearTimeout(timeout)
        this.waiting.delete(socket)
        if (peer && this.peer === peer) this.disconnect()
      },
      drain() {},
    }
  }

  private cdpOwner(peer: Peer): RelaySocketOwner {
    let socket: Channel
    let model: ExtensionCdp
    const emit = (message: object) => {
      if (peer.cdp?.socket === socket) socket.send(JSON.stringify(message))
    }
    return {
      open: (channel) => {
        socket = channel
        if (this.peer !== peer || peer.cdp || peer.info.paused) return socket.close(1008, "Control unavailable")
        model = new ExtensionCdp(extensionAddresses(this.port).serverUrl, peer.info.userAgent, peer.request, emit)
        peer.cdp = { model, socket }
      },
      message: (data) => {
        if (peer.cdp?.socket !== socket) return
        const request = CdpCommand.safeParse(parse(data))
        if (!request.success) return socket.close(1008, "Invalid CDP message")
        const { id, sessionId } = request.data
        void model.command(request.data).then(
          (result) => emit({ id, sessionId, result }),
          (error) =>
            emit({
              id,
              sessionId,
              error: { code: -32000, message: error instanceof Error ? error.message : "Command failed" },
            }),
        )
      },
      close: () => {
        if (peer.cdp?.socket === socket) peer.closeCdp()
      },
      drain() {},
    }
  }

  upgrade(
    request: Request,
    server: {
      requestIP: Bun.Server<unknown>["requestIP"]
      upgrade(request: Request, options: { data: RelaySocketOwner }): boolean
    },
  ) {
    const url = new URL(request.url)
    const origin = request.headers.get("origin")
    if (this.disposed || url.search || !localRelayRequest(request, server)) return new Response(null, { status: 403 })
    let data: RelaySocketOwner
    if (url.pathname === EXTENSION_SOCKET) {
      if (origin !== null && !/^(chrome-extension|moz-extension|extension):\/\/[a-z0-9-]+$/i.test(origin)) {
        return new Response(null, { status: 403 })
      }
      data = this.extensionOwner()
    } else {
      const token = request.headers.get(header)
      if (origin !== null || !token || !this.tickets.has(token) || !this.peer || this.peer.info.paused) {
        return new Response(null, { status: 401 })
      }
      clearTimeout(this.tickets.get(token))
      this.tickets.delete(token)
      if (this.peer.cdp) return new Response(null, { status: 409 })
      data = this.cdpOwner(this.peer)
    }
    if (!server.upgrade(request, { data })) return new Response(null, { status: 400 })
  }
}
