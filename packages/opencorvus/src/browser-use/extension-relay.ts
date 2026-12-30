import { randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { ExtensionBundle, extensionAddresses, EXTENSION_SOCKET } from "./extension-bundle"
import { CdpCommand, ExtensionCdpClient, ExtensionTab, PhysicalTabPool, controllable } from "./extension-cdp"
import type { OriginPolicy } from "./security"
import { BrowserUseError, DEFAULT_BROWSER_USE_CONFIG } from "./protocol"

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
  readonly clients = new Map<Channel, ExtensionCdpClient>()
  readonly pool: PhysicalTabPool
  private closed = false
  private watchdog: ReturnType<typeof setTimeout> = setTimeout(
    () => this.socket.close(4000, "Heartbeat expired"),
    65000,
  )

  constructor(
    readonly socket: Channel,
    readonly info: Omit<z.infer<typeof Hello>, "token" | "tabs">,
    tabs: z.infer<typeof ExtensionTab>[],
    serverUrl: string,
  ) {
    this.pool = new PhysicalTabPool(serverUrl, this.request)
    this.pool.update(tabs)
  }

  request = (method: string, params: Record<string, unknown>) => {
    if (this.closed) return Promise.reject(new Error("Browser extension disconnected"))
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
        this.info.paused = message.paused
        if (message.paused) this.closeCdp()
        this.pool.update(message.tabs)
        break
      case "event":
        this.pool.event(message.tabId, message.childSessionId, message.method, message.params)
        break
      case "detached":
        this.pool.detached(message.tabId)
        break
    }
  }

  closeCdp() {
    for (const [socket, client] of this.clients) {
      this.clients.delete(socket)
      void client.close()
      socket.close(1000, "Control ended")
    }
  }

  close(replaced: boolean) {
    this.closed = true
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
  private static readonly listeners = new Map<string, BrowserExtensionRelay>()
  private readonly listenerRoot: string
  private handoff?: { next?: BrowserExtensionRelay }
  private syncing = true
  private syncFailed = false
  private readonly waiting = new Set<Channel>()
  private readonly tickets = new Map<string, { timer: ReturnType<typeof setTimeout>; policy: OriginPolicy }>()
  private peer?: Peer
  private disposed = false
  readonly bundle: ExtensionBundle

  constructor(readonly port: number) {
    this.bundle = new ExtensionBundle(port, () => this.ownsInstallation())
    this.listenerRoot = this.bundle.root
    const current = BrowserExtensionRelay.listeners.get(this.listenerRoot)
    if (current?.handoff) current.handoff.next = this
    else BrowserExtensionRelay.listeners.set(this.listenerRoot, this)
    void this.bundle.syncPortIfInstalled()
      .catch(() => { this.syncFailed = true })
      .finally(() => { this.syncing = false })
  }

  private ownsInstallation() {
    return this.bundle.root === this.listenerRoot && BrowserExtensionRelay.listeners.get(this.listenerRoot) === this
  }

  // Called under bundle.exclusive. Registration can supersede a queued request,
  // but cannot take ownership partway through revocation and the mode change.
  async uninstall(resetMode: () => Promise<void>) {
    if (!this.ownsInstallation()) return "superseded"
    const transfer: { next?: BrowserExtensionRelay } = {}
    this.handoff = transfer
    try {
      const active = BrowserExtensionRelay.active
      if (active?.listenerRoot === this.listenerRoot) active.disconnect()
      const result = await this.bundle.uninstall()
      if (result === "not_installed") await resetMode()
      return result
    } finally {
      this.handoff = undefined
      if (transfer.next && !transfer.next.disposed) BrowserExtensionRelay.listeners.set(this.listenerRoot, transfer.next)
      else if (transfer.next || this.disposed) BrowserExtensionRelay.listeners.delete(this.listenerRoot)
    }
  }

  async portSyncStatus() {
    const status = await this.bundle.portSyncStatus()
    if (status !== "mismatch") return status
    return this.syncing ? "pending" : this.syncFailed ? "failed" : status
  }

  static available(policy: OriginPolicy) {
    return this.active?.status(policy)
  }

  static assertTab(id: number, policy: OriginPolicy) {
    const peer = this.active?.peer
    if (!peer || peer.info.paused) throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Real browser unavailable.")
    const tab = peer.pool.tab(id)
    if (!tab) throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", "Real browser tab not found.")
    if (!controllable(tab.url, peer.pool.serverUrl, policy))
      throw new BrowserUseError("BROWSER_ORIGIN_BLOCKED", "Real browser tab blocked by policy.")
  }

  static connect(input: OriginPolicy) {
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
      clearTimeout(relay.tickets.get(token)?.timer)
      relay.tickets.delete(token)
    }
    const policy: OriginPolicy = {
      allowed_origins: input.allowed_origins, blocked_origins: input.blocked_origins,
      allow_private_network: input.allow_private_network, trusted_loopback_origins: input.trusted_loopback_origins,
      ...(input.self_origin ? { self_origin: input.self_origin } : {}),
    }
    const updatePolicy = (next: OriginPolicy) => { Object.assign(policy, next) }
    relay.tickets.set(token, {
      timer: setTimeout(revoke, 30000),
      policy,
    })
    return { endpoint: `ws://127.0.0.1:${relay.port}${CDP_SOCKET}`, headers: { [header]: token }, revoke, updatePolicy }
  }

  status(policy: Partial<OriginPolicy> = {}) {
    const info = this.peer?.info
    const tabs = this.peer?.pool.available({ ...DEFAULT_BROWSER_USE_CONFIG, ...policy }) ?? []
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
    for (const { timer } of this.tickets.values()) clearTimeout(timer)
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
    if (!this.handoff && BrowserExtensionRelay.listeners.get(this.listenerRoot) === this) {
      BrowserExtensionRelay.listeners.delete(this.listenerRoot)
    }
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
      const { token, tabs, ...info } = hello.data
      await this.bundle.exclusive(async () => {
        const expected = await this.bundle.readToken()
        if (!this.waiting.has(socket) || this.disposed) return
        if (!this.ownsInstallation() || !equal(token, expected)) return fail()
        clearTimeout(timeout)
        this.waiting.delete(socket)
        BrowserExtensionRelay.active?.disconnect(true)
        BrowserExtensionRelay.active = this
        this.peer = peer = new Peer(socket, info, tabs, extensionAddresses(this.port).serverUrl)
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

  private cdpOwner(peer: Peer, policy: OriginPolicy): RelaySocketOwner {
    let socket: Channel
    let model: ExtensionCdpClient
    const emit = (message: object) => {
      if (peer.clients.has(socket)) socket.send(JSON.stringify(message))
    }
    return {
      open: (channel) => {
        socket = channel
        if (this.peer !== peer || peer.info.paused) return socket.close(1008, "Control unavailable")
        model = new ExtensionCdpClient(peer.pool, peer.info.userAgent, policy, emit)
        peer.clients.set(socket, model)
      },
      message: (data) => {
        if (!peer.clients.has(socket)) return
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
        if (peer.clients.delete(socket)) void model.close()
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
      const { timer, policy } = this.tickets.get(token)!
      clearTimeout(timer)
      this.tickets.delete(token)
      data = this.cdpOwner(this.peer, policy)
    }
    if (!server.upgrade(request, { data })) return new Response(null, { status: 400 })
  }
}
