import { randomUUID } from "node:crypto"
import { z } from "zod"
import { FifoPermitPool } from "../util/queue"
import { extensionTabAllowed } from "./extension-bundle"
import { browserOriginDecision, type OriginPolicy } from "./security"

export const ExtensionTab = z.object({
  id: z.number().int(),
  windowId: z.number().int().optional(),
  openerTabId: z.number().int().optional(),
  discarded: z.boolean().optional(),
  lastAccessed: z.number().optional(),
  title: z.string(),
  url: z.string(),
  active: z.boolean(),
  focused: z.boolean().optional(),
  attached: z.boolean().default(false),
})
type Tab = z.infer<typeof ExtensionTab>
type Params = Record<string, unknown>
type Command = (method: string, params: Params) => Promise<unknown>
type PhysicalTab = {
  tabId: number
  targetId: string
  info: Params
  mutations: FifoPermitPool
  clients: Set<ExtensionCdpClient>
  casts: Map<string, ExtensionCdpClient>
  children: Map<string, { parent?: string; params: Params }>
  contexts: Map<string | undefined, Map<number, Params>>
}
type Target = { physical: PhysicalTab; sessionId: string; openerTabId?: number }
type Session = {
  target: Target
  parent?: string
  childSessionId?: string
  runtime?: boolean
  autoAttach?: boolean
  frameTree?: Promise<unknown>
}

export const CdpCommand = z.object({
  id: z.number().int(),
  sessionId: z.string().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
})

export function controllable(raw: string, serverUrl: string, policy: OriginPolicy) {
  if (!extensionTabAllowed(raw, serverUrl)) return false
  const decision = browserOriginDecision(new URL(raw), policy)
  return decision !== "blocked" && decision !== "outside" && decision !== "private"
}

const targetReply = z.object({
  targetInfo: z.object({ targetId: z.string(), browserContextId: z.string(), url: z.string() }).passthrough(),
})

// Serialize whole worker mutations per physical target. Individual protocol
// messages, observations and casts must stay live during the operation.
export class PhysicalTabPool {
  private readonly changes = new Map<number, FifoPermitPool>()
  private readonly physical = new Map<number, PhysicalTab>()
  private tabs = new Map<number, Tab>()

  constructor(
    readonly serverUrl: string,
    readonly request: Command,
  ) {}

  update(tabs: Tab[]) {
    const previous = this.tabs
    this.tabs = new Map(tabs.map((tab) => [tab.id, tab]))
    for (const [id, physical] of this.physical) {
      const tab = this.tabs.get(id)
      const old = previous.get(id)
      for (const client of physical.clients) {
        if (!tab || !client.allowed(tab.url)) void this.release(client, id).catch(() => {})
        else if (old?.url !== tab.url || old?.title !== tab.title) client.changed(id)
      }
    }
    for (const tab of tabs) {
      const old = previous.get(tab.id)
      if (tab.discarded || !tab.url || !tab.openerTabId || (old?.url && old.openerTabId)) continue
      for (const client of this.physical.get(tab.openerTabId)?.clients ?? []) client.popup(tab)
    }
  }

  tab(id: number) {
    return this.tabs.get(id)
  }

  available(policy: OriginPolicy) {
    return [...this.tabs.values()].filter((tab) => controllable(tab.url, this.serverUrl, policy))
  }

  private async change<T>(id: number, run: () => Promise<T>) {
    const queue = this.changes.get(id) ?? new FifoPermitPool(1)
    this.changes.set(id, queue)
    try {
      return await queue.run(run)
    } finally {
      if (!queue.snapshot.active && !queue.snapshot.pending) this.changes.delete(id)
    }
  }

  async create(client: ExtensionCdpClient, url: string) {
    if (!client.allowed(url)) throw new Error("Protected URL")
    const tab = ExtensionTab.parse(await this.request("tabs.create", { url }))
    if (!this.tabs.has(tab.id)) this.tabs.set(tab.id, tab)
    try {
      const { targetId } = await this.acquire(client, tab.id)
      client.createdTabs.add(tab.id)
      return { targetId }
    } catch (error) {
      if (!this.physical.has(tab.id)) await this.request("tabs.remove", { tabId: tab.id }).catch(() => {})
      throw error
    }
  }

  acquire(client: ExtensionCdpClient, tabId: number, openerTabId?: number) {
    return this.change(tabId, async () => {
      const check = () => {
        const tab = this.tabs.get(tabId)
        if (client.closed || !tab || (openerTabId && !client.holds(openerTabId))) throw new Error("Unavailable tab")
        if (!client.allowed(tab.url)) throw new Error("BROWSER_ORIGIN_BLOCKED")
      }
      check()
      let physical = this.physical.get(tabId)
      if (!physical) {
        try {
          await this.request("debugger.attach", { tabId, policy: client.policy })
          const { targetInfo } = targetReply.parse(
            await this.request("debugger.sendCommand", {
              tabId,
              method: "Target.getTargetInfo",
              params: {},
            }),
          )
          check()
          if (!client.allowed(targetInfo.url)) throw new Error("BROWSER_ORIGIN_BLOCKED")
          physical = {
            tabId,
            targetId: targetInfo.targetId,
            info: targetInfo,
            mutations: new FifoPermitPool(1),
            clients: new Set(),
            casts: new Map(),
            children: new Map(),
            contexts: new Map(),
          }
          this.physical.set(tabId, physical)
        } catch (error) {
          await this.request("debugger.detach", { tabId }).catch(() => {})
          throw error
        }
      }
      if (!physical.clients.has(client)) {
        physical.clients.add(client)
        client.attached(physical, openerTabId)
      }
      return { tabId, targetId: physical.targetId }
    })
  }

  release(client: ExtensionCdpClient, tabId: number, remove = false) {
    return this.change(tabId, async () => {
      const physical = this.physical.get(tabId)
      if (!physical?.clients.has(client)) return
      if (remove && physical.clients.size === 1) await this.request("tabs.remove", { tabId })
      if (!physical.clients.delete(client)) return
      client.detached(tabId)
      const casting = physical.casts.size
      for (const [id, owner] of physical.casts) if (owner === client) physical.casts.delete(id)
      if (!physical.clients.size) {
        this.physical.delete(tabId)
        await this.request("debugger.detach", { tabId })
      } else if (casting && !physical.casts.size) {
        await this.request("debugger.sendCommand", { tabId, method: "Page.stopScreencast", params: {} })
      }
    })
  }

  cast(client: ExtensionCdpClient, tab: PhysicalTab, id: string, method: string, params: Params) {
    return this.change(tab.tabId, async () => {
      if (!tab.clients.has(client)) throw new Error("Tab detached")
      if (method === "Page.startScreencast") {
        const running = tab.casts.size > 0
        tab.casts.set(id, client)
        if (running) return {}
      } else if (!tab.casts.delete(id) || tab.casts.size) return {}
      try {
        return await this.request("debugger.sendCommand", { tabId: tab.tabId, method, params })
      } catch (error) {
        tab.casts.delete(id)
        throw error
      }
    })
  }

  detached(tabId: number) {
    const physical = this.physical.get(tabId)
    if (!physical) return
    this.physical.delete(tabId)
    for (const client of physical.clients) client.detached(tabId)
    physical.clients.clear()
  }

  event(tabId: number, child: string | undefined, method: string, params: Params) {
    const physical = this.physical.get(tabId)
    if (!physical) return
    if (method === "Page.screencastFrame" || method === "Page.screencastVisibilityChanged") {
      // Chromium expects exactly one acknowledgement per physical frame.
      if (method === "Page.screencastFrame")
        void this.request("debugger.sendCommand", {
          tabId,
          method: "Page.screencastFrameAck",
          params: { sessionId: params.sessionId },
        }).catch(() => {})
      for (const [sessionId, client] of physical.casts) client.emit({ sessionId, method, params })
      return
    }

    // Runtime.enable and Target.setAutoAttach only report existing objects on
    // the first physical subscription. Late subscribers need their own events.
    if (method === "Runtime.executionContextCreated") {
      const id = (params.context as { id?: number } | undefined)?.id
      if (typeof id !== "number") return
      const contexts = physical.contexts.get(child) ?? new Map<number, Params>()
      contexts.set(id, params)
      physical.contexts.set(child, contexts)
    } else if (method === "Runtime.executionContextDestroyed") {
      physical.contexts.get(child)?.delete(Number(params.executionContextId))
    } else if (method === "Runtime.executionContextsCleared") physical.contexts.delete(child)
    if (typeof params.sessionId === "string") {
      if (method === "Target.attachedToTarget") physical.children.set(params.sessionId, { parent: child, params })
      if (method === "Target.detachedFromTarget") {
        physical.children.delete(params.sessionId)
        physical.contexts.delete(params.sessionId)
      }
    }
    const frame =
      method === "Page.frameNavigated" && !child
        ? (params.frame as { parentId?: string; url?: string } | undefined)
        : undefined
    for (const client of physical.clients) {
      if (frame?.url && !frame.parentId && !client.allowed(frame.url)) {
        void this.release(client, tabId).catch(() => {})
      } else client.event(tabId, child, method, params)
    }
  }
}

export class ExtensionCdpClient {
  private readonly operations = new Map<string, { tabId: number; stop: AbortController; release?: () => void }>()

  private async beginMutation(tabId: number, id: string) {
    const target = this.attachedTabs.get(tabId)
    if (!target || this.operations.has(id)) throw new Error("Invalid tab operation")
    const stop = new AbortController()
    const operation = { tabId, stop, release: undefined as (() => void) | undefined }
    this.operations.set(id, operation)
    try {
      operation.release = await target.physical.mutations.acquire(stop.signal)
      if (this.closed || stop.signal.aborted || this.attachedTabs.get(tabId) !== target) {
        operation.release()
        throw new Error("Tab operation retired")
      }
      return { id }
    } catch (error) {
      if (this.operations.get(id) === operation) this.operations.delete(id)
      throw error
    }
  }

  private endMutation(id: string) {
    const operation = this.operations.get(id)
    if (!operation) return
    this.operations.delete(id)
    operation.stop.abort()
    operation.release?.()
  }

  private readonly attachedTabs = new Map<number, Target>()
  readonly createdTabs = new Set<number>()
  private readonly sessions = new Map<string, Session>()
  private readonly roots = new Set<string>()
  private autoAttach = false
  private discover = false
  closed = false

  constructor(
    private readonly pool: PhysicalTabPool,
    private readonly userAgent: string,
    readonly policy: OriginPolicy,
    readonly emit: (message: Params) => void,
  ) {}

  allowed(url: string) {
    return controllable(url, this.pool.serverUrl, this.policy)
  }
  holds(tabId: number) {
    return this.attachedTabs.has(tabId)
  }

  popup(tab: Tab) {
    if (this.autoAttach && this.allowed(tab.url)) void this.pool.acquire(this, tab.id, tab.openerTabId).catch(() => {})
  }

  private info(target: Target) {
    const { info, targetId, tabId } = target.physical
    const tab = this.pool.tab(tabId)!
    const openerId = target.openerTabId && this.attachedTabs.get(target.openerTabId)?.physical.targetId
    return {
      ...info,
      targetId,
      type: "page",
      attached: true,
      url: tab.url,
      title: tab.title,
      openerId,
      embedderData: { tabActive: tab.active && tab.focused !== false, tabId, openerTabId: target.openerTabId },
    }
  }

  changed(id: number) {
    const target = this.attachedTabs.get(id)
    if (target && this.discover)
      this.emit({ method: "Target.targetInfoChanged", params: { targetInfo: this.info(target) } })
  }

  attached(physical: PhysicalTab, openerTabId?: number) {
    const target = { physical, sessionId: randomUUID(), openerTabId }
    this.attachedTabs.set(physical.tabId, target)
    this.sessions.set(target.sessionId, { target })
    const targetInfo = this.info(target)
    if (this.discover) this.emit({ method: "Target.targetCreated", params: { targetInfo } })
    this.emit({
      method: "Target.attachedToTarget",
      params: { sessionId: target.sessionId, targetInfo, waitingForDebugger: false },
    })
  }

  detached(tabId: number) {
    for (const [id, op] of this.operations) if (op.tabId === tabId) this.endMutation(id)
    const target = this.attachedTabs.get(tabId)
    if (!target) return
    this.attachedTabs.delete(tabId)
    this.createdTabs.delete(tabId)
    const { targetId } = target.physical
    for (const [sessionId, session] of this.sessions) {
      if (session.target !== target) continue
      this.sessions.delete(sessionId)
      if (!session.childSessionId)
        this.emit({ sessionId: session.parent, method: "Target.detachedFromTarget", params: { sessionId, targetId } })
    }
    if (this.discover) this.emit({ method: "Target.targetDestroyed", params: { targetId } })
  }

  event(tabId: number, child: string | undefined, method: string, params: Params) {
    const target = this.attachedTabs.get(tabId)
    if (!target) return
    const sessionId = child ?? target.sessionId
    const session = this.sessions.get(sessionId)
    if (!session || session.target !== target) return
    if (method.startsWith("Runtime.executionContext") && !session.runtime) return
    if (typeof params.sessionId === "string") {
      if (method === "Target.attachedToTarget") {
        if (!session.autoAttach || this.sessions.has(params.sessionId)) return
        this.sessions.set(params.sessionId, { target, parent: sessionId, childSessionId: params.sessionId })
      } else if (method === "Target.detachedFromTarget") this.sessions.delete(params.sessionId)
    }
    this.emit({ sessionId, method, params })
  }

  private find(id: unknown) {
    const target = [...this.attachedTabs.values()].find((target) => target.physical.targetId === id)
    if (!target) throw new Error("Unknown target")
    return target
  }

  private async detach(id: string) {
    if (this.roots.delete(id)) {
      for (const [child, session] of this.sessions) if (session.parent === id) await this.detach(child)
      return {}
    }
    const session = this.sessions.get(id)
    if (!session || session.target.sessionId === id) throw new Error("Unknown virtual session")
    const { targetId, casts } = session.target.physical
    if (casts.has(id)) await this.page(id, session, "Page.stopScreencast", {})
    this.sessions.delete(id)
    this.emit({ sessionId: session.parent, method: "Target.detachedFromTarget", params: { sessionId: id, targetId } })
    return {}
  }

  private async page(id: string, session: Session, method: string, params: Params) {
    const { target, childSessionId } = session
    const physical = target.physical
    const { tabId } = physical
    if (method === "Target.getTargetInfo" && !childSessionId) return { targetInfo: this.info(target) }
    if (method === "Page.bringToFront") await this.pool.request("tabs.activate", { tabId })
    if (method === "Page.navigate" && !this.allowed(String(params.url))) throw new Error("BROWSER_ORIGIN_BLOCKED")
    if (method === "Page.startScreencast" || method === "Page.stopScreencast")
      return this.pool.cast(this, physical, id, method, params)
    if (method === "Page.screencastFrameAck") return {}
    const forward = () => this.pool.request("debugger.sendCommand", { tabId, childSessionId, method, params })
    if (method === "Page.getFrameTree") {
      session.frameTree = forward()
      return session.frameTree
    }
    if (method === "Runtime.enable" && !session.runtime) {
      // Playwright installs renderer listeners after handling getFrameTree.
      // Replaying before that response loses the main execution context.
      await session.frameTree
      const result = await forward()
      session.frameTree = undefined
      session.runtime = true
      for (const event of physical.contexts.get(childSessionId)?.values() ?? [])
        this.emit({ sessionId: id, method: "Runtime.executionContextCreated", params: event })
      return result
    }
    if (method === "Target.setAutoAttach" && params.autoAttach === true) {
      session.autoAttach = true
      for (const child of physical.children.values()) {
        if (child.parent === childSessionId) this.event(tabId, childSessionId, "Target.attachedToTarget", child.params)
      }
    }
    if (
      method === "OpenCorvus.beginDownload" ||
      method === "OpenCorvus.finishDownload" ||
      method === "OpenCorvus.endDownload"
    )
      return this.pool.request(method, { tabId, id })
    return forward()
  }

  async command({ method, params, sessionId }: z.infer<typeof CdpCommand>) {
    if (this.closed) throw new Error("Control ended")
    const session = sessionId && !this.roots.has(sessionId) ? this.sessions.get(sessionId) : undefined
    if (sessionId && !this.roots.has(sessionId) && !session) throw new Error("Unknown CDP session")
    if (method === "Target.detachFromTarget") return this.detach(String(params.sessionId))
    if (method === "Target.closeTarget") {
      const { tabId } = this.find(params.targetId).physical
      if (!this.createdTabs.has(tabId)) throw new Error("Cannot close an existing browser tab")
      await this.pool.release(this, tabId, true)
      return { success: true }
    }
    if (method === "Page.close" || method === "Browser.close") throw new Error("Use Target.closeTarget")
    if (method === "Browser.grantPermissions" || method === "Browser.resetPermissions") return {}
    if (
      method === "Browser.getWindowForTarget" ||
      method === "Browser.getWindowBounds" ||
      method === "Browser.setWindowBounds"
    ) {
      const target = params.targetId
        ? this.find(params.targetId)
        : (session?.target ??
          [...this.attachedTabs.values()].find(
            (t) => !params.windowId || this.pool.tab(t.physical.tabId)?.windowId === params.windowId,
          ))
      if (!target) throw new Error("Unknown window")
      return this.pool.request(method, { ...params, tabId: target.physical.tabId })
    }
    if (session && method !== "Target.attachToTarget") return this.page(sessionId!, session, method, params)
    switch (method) {
      case "Browser.getVersion":
        return {
          protocolVersion: "1.3",
          product: this.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? "Chrome/0",
          userAgent: this.userAgent,
          revision: "",
          jsVersion: "",
        }
      case "Browser.getBrowserContexts":
      case "Target.getBrowserContexts":
        return { browserContextIds: [] }
      case "Runtime.runIfWaitingForDebugger":
        return {}
      case "OpenCorvus.beginMutation":
        return this.beginMutation(z.number().int().positive().parse(params.tabId), z.string().min(1).parse(params.id))
      case "OpenCorvus.endMutation":
        this.endMutation(z.string().min(1).parse(params.id))
        return {}
      case "OpenCorvus.attachTab":
        return this.pool.acquire(this, z.number().int().positive().parse(params.tabId))
      case "OpenCorvus.detachTab":
        await this.pool.release(this, z.number().int().positive().parse(params.tabId))
        return {}
      case "Target.setAutoAttach":
        this.autoAttach = params.autoAttach === true
        return {}
      case "Target.setDiscoverTargets":
        this.discover = params.discover === true
        if (this.discover)
          for (const target of this.attachedTabs.values()) {
            this.emit({ sessionId, method: "Target.targetCreated", params: { targetInfo: this.info(target) } })
          }
        return {}
      case "Target.getTargets":
        return { targetInfos: [...this.attachedTabs.values()].map((target) => this.info(target)) }
      case "Target.getTargetInfo":
        return {
          targetInfo: params.targetId
            ? this.info(this.find(params.targetId))
            : { type: "browser", targetId: "browser", attached: true, title: "", url: "", canAccessOpener: false },
        }
      case "Target.createTarget":
        return this.pool.create(this, String(params.url || "about:blank"))
      case "Target.activateTarget":
        await this.pool.request("tabs.activate", { tabId: this.find(params.targetId).physical.tabId })
        return {}
      case "Target.attachToBrowserTarget": {
        const id = randomUUID()
        this.roots.add(id)
        return { sessionId: id }
      }
      case "Target.attachToTarget": {
        const id = randomUUID()
        this.sessions.set(id, { target: this.find(params.targetId), parent: sessionId })
        return { sessionId: id }
      }
      default: {
        const target = this.attachedTabs.values().next().value
        if (target && (method.startsWith("Emulation.") || method.startsWith("Browser.get"))) {
          return this.page(target.sessionId, { target }, method, params)
        }
        throw new Error("Browser command unavailable: " + method)
      }
    }
  }

  async close() {
    if (this.closed) return
    this.closed = true
    for (const id of this.operations.keys()) this.endMutation(id)
    await Promise.allSettled([...this.attachedTabs.keys()].map((id) => this.pool.release(this, id)))
    this.sessions.clear()
    this.roots.clear()
  }
}
