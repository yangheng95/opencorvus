import { randomUUID } from "node:crypto"
import { z } from "zod"
import { extensionTabAllowed } from "./extension-bundle"

export const ExtensionTab = z.object({
  id: z.number().int(),
  windowId: z.number().int().optional(),
  title: z.string(),
  url: z.string(),
  active: z.boolean(),
  focused: z.boolean().optional(),
  attached: z.boolean().default(false),
})
type Tab = z.infer<typeof ExtensionTab>
type Params = Record<string, unknown>
type Target = { tabId: number; targetId: string; sessionId: string; info: Params }
type Session = { target: Target; parent?: string; childSessionId?: string }
type Command = (method: string, params: Params) => Promise<unknown>

export const CdpCommand = z.object({
  id: z.number().int(),
  sessionId: z.string().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
})

// One physical chrome.debugger attachment per tab. Playwright's page,
// newCDPSession channels and actual Chromium child targets have separate IDs.
export class ExtensionCdp {
  private readonly tabs = new Map<number, Tab>()
  private readonly targets = new Map<number, Target>()
  private readonly attaching = new Map<number, Promise<Target>>()
  private readonly sessions = new Map<string, Session>()
  private readonly roots = new Set<string>()
  private readonly casts = new Set<string>()
  private readonly created = new Set<number>()
  private autoAttach = false
  private discover = false
  private closed = false

  constructor(
    private readonly serverUrl: string,
    private readonly userAgent: string,
    private readonly request: Command,
    private readonly emit: (message: Params) => void,
  ) {}

  update(tabs: Tab[]) {
    if (this.closed) return
    const allowed = tabs.filter((tab) => extensionTabAllowed(tab.url, this.serverUrl))
    const ids = new Set(allowed.map((tab) => tab.id))
    for (const tabId of this.tabs.keys()) {
      if (ids.has(tabId)) continue
      this.tabs.delete(tabId)
      this.created.delete(tabId)
      if (this.targets.has(tabId)) {
        this.detached(tabId)
        this.release(tabId)
      }
    }
    for (const tab of allowed) {
      const previous = this.tabs.get(tab.id)
      this.tabs.set(tab.id, tab)
      const target = this.targets.get(tab.id)
      if (target && this.discover && (previous?.url !== tab.url || previous.title !== tab.title)) {
        this.emit({ method: "Target.targetInfoChanged", params: { targetInfo: this.info(target) } })
      }
      // A rejected or user-detached tab must not trigger a reattach loop.
      if (!previous && this.autoAttach) void this.attach(tab.id).catch(() => {})
    }
  }

  private info(target: Target) {
    const tab = this.tabs.get(target.tabId)!
    return {
      ...target.info,
      targetId: target.targetId,
      type: "page",
      attached: true,
      url: tab.url,
      title: tab.title,
      embedderData: { tabActive: tab.active && tab.focused !== false },
    }
  }

  private attach(tabId: number): Promise<Target> {
    const existing = this.targets.get(tabId)
    if (existing) return Promise.resolve(existing)
    const pending = this.attaching.get(tabId)
    if (pending) return pending
    const work = this.attachPhysical(tabId).finally(() => this.attaching.delete(tabId))
    this.attaching.set(tabId, work)
    return work
  }

  private async attachPhysical(tabId: number) {
    if (this.closed || !this.tabs.has(tabId)) throw new Error("Unavailable tab")
    await this.request("debugger.attach", { tabId })
    try {
      const reply = await this.request("debugger.sendCommand", { tabId, method: "Target.getTargetInfo", params: {} })
      const { targetInfo } = z
        .object({
          targetInfo: z
            .object({
              targetId: z.string(),
              browserContextId: z.string(),
              url: z.string(),
            })
            .passthrough(),
        })
        .parse(reply)
      if (this.closed || !this.tabs.has(tabId) || !extensionTabAllowed(targetInfo.url, this.serverUrl)) {
        throw new Error("Tab changed during attachment")
      }
      const target = { tabId, targetId: targetInfo.targetId, sessionId: randomUUID(), info: targetInfo }
      this.targets.set(tabId, target)
      this.sessions.set(target.sessionId, { target })
      const info = this.info(target)
      if (this.discover) this.emit({ method: "Target.targetCreated", params: { targetInfo: info } })
      this.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: target.sessionId,
          targetInfo: info,
          waitingForDebugger: false,
        },
      })
      return target
    } catch (error) {
      if (!this.closed) this.release(tabId)
      throw error
    }
  }

  private release(tabId: number) {
    void this.request("debugger.detach", { tabId }).catch(() => {})
  }

  detached(tabId: number) {
    const target = this.targets.get(tabId)
    if (!target) return
    this.targets.delete(tabId)
    for (const [sessionId, session] of this.sessions) {
      if (session.target !== target) continue
      this.sessions.delete(sessionId)
      this.casts.delete(sessionId)
      if (!session.childSessionId)
        this.emit({
          sessionId: session.parent,
          method: "Target.detachedFromTarget",
          params: { sessionId, targetId: target.targetId },
        })
    }
    if (this.discover) this.emit({ method: "Target.targetDestroyed", params: { targetId: target.targetId } })
  }

  event(tabId: number, childSessionId: string | undefined, method: string, params: Params) {
    const target = this.targets.get(tabId)
    if (!target) return
    const sessionId = childSessionId ?? target.sessionId
    if (typeof params.sessionId === "string") {
      if (method === "Target.attachedToTarget") {
        this.sessions.set(params.sessionId, { target, parent: sessionId, childSessionId: params.sessionId })
      } else if (method === "Target.detachedFromTarget") this.sessions.delete(params.sessionId)
    }
    if (method === "Page.screencastFrame" || method === "Page.screencastVisibilityChanged") {
      for (const id of this.casts) {
        if (this.sessions.get(id)?.target === target) this.emit({ sessionId: id, method, params })
      }
      return
    }
    this.emit({ sessionId, method, params })
  }

  private find(id: unknown) {
    const target = [...this.targets.values()].find((target) => target.targetId === id)
    if (!target) throw new Error("Unknown target")
    return target
  }

  private async create(url: string) {
    if (!extensionTabAllowed(url, this.serverUrl)) throw new Error("Protected URL")
    const tab = ExtensionTab.parse(await this.request("tabs.create", { url }))
    this.created.add(tab.id)
    this.tabs.set(tab.id, tab)
    try {
      const target = await this.attach(tab.id)
      return { targetId: target.targetId }
    } catch (error) {
      await this.request("tabs.remove", { tabId: tab.id }).catch(() => {})
      throw error
    }
  }

  private async detach(id: string) {
    if (this.roots.delete(id)) {
      for (const [child, session] of this.sessions) if (session.parent === id) await this.detach(child)
      return {}
    }
    const session = this.sessions.get(id)
    if (!session || session.childSessionId || session.target.sessionId === id)
      throw new Error("Unknown virtual session")
    if (this.casts.has(id)) await this.page(id, session, "Page.stopScreencast", {})
    this.sessions.delete(id)
    this.emit({
      sessionId: session.parent,
      method: "Target.detachedFromTarget",
      params: { sessionId: id, targetId: session.target.targetId },
    })
    return {}
  }

  private async page(id: string, session: Session, method: string, params: Params) {
    const { target, childSessionId } = session
    const tabId = target.tabId
    if (method === "Target.getTargetInfo" && !childSessionId) return { targetInfo: this.info(target) }
    if (method === "Page.bringToFront") await this.request("tabs.activate", { tabId })
    if (method === "Page.navigate" && !extensionTabAllowed(String(params.url), this.serverUrl))
      throw new Error("Protected URL")
    if (method === "Page.startScreencast") this.casts.add(id)
    if (method === "Page.stopScreencast") {
      this.casts.delete(id)
      if ([...this.casts].some((key) => this.sessions.get(key)?.target === target)) return {}
    }
    try {
      return await this.request("debugger.sendCommand", { tabId, childSessionId, method, params })
    } catch (error) {
      if (method === "Page.startScreencast") this.casts.delete(id)
      throw error
    }
  }

  async command({ method, params, sessionId }: z.infer<typeof CdpCommand>) {
    if (sessionId && !this.roots.has(sessionId)) {
      const session = this.sessions.get(sessionId)
      if (!session) throw new Error("Unknown CDP session")
      return this.page(sessionId, session, method, params)
    }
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
      case "Browser.setDownloadBehavior":
      case "Runtime.runIfWaitingForDebugger":
        return {}
      case "Target.setAutoAttach": {
        this.autoAttach = params.autoAttach === true
        if (this.autoAttach) {
          this.update(ExtensionTab.array().parse(await this.request("tabs.list", {})))
          await Promise.allSettled([...this.tabs.keys()].map((id) => this.attach(id)))
        }
        return {}
      }
      case "Target.setDiscoverTargets": {
        this.discover = params.discover === true
        if (this.discover)
          for (const target of this.targets.values()) {
            this.emit({ sessionId, method: "Target.targetCreated", params: { targetInfo: this.info(target) } })
          }
        return {}
      }
      case "Target.getTargets":
        return { targetInfos: [...this.targets.values()].map((target) => this.info(target)) }
      case "Target.getTargetInfo":
        return {
          targetInfo: params.targetId
            ? this.info(this.find(params.targetId))
            : { type: "browser", targetId: "browser", attached: true, title: "", url: "", canAccessOpener: false },
        }
      case "Target.createTarget":
        return this.create(String(params.url || "about:blank"))
      case "Target.closeTarget": {
        const { tabId } = this.find(params.targetId)
        if (!this.created.has(tabId)) throw new Error("Cannot close an existing browser tab")
        await this.request("tabs.remove", { tabId })
        return { success: true }
      }
      case "Target.activateTarget":
        await this.request("tabs.activate", { tabId: this.find(params.targetId).tabId })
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
      case "Target.detachFromTarget":
        return this.detach(String(params.sessionId))
      default:
        throw new Error("Unsupported browser command: " + method)
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const tabId of new Set([...this.targets.keys(), ...this.attaching.keys()])) this.release(tabId)
    this.sessions.clear()
    this.targets.clear()
    this.casts.clear()
  }
}
