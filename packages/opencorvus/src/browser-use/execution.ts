import { PNG } from "pngjs"
import type { CDPSession, Page } from "playwright-core"
import { abortAfterAny, awaitWithAbort } from "../util/abort"
import {
  BROWSER_RPC_TIMEOUT_MS,
  BrowserUseError,
  browserCancellation,
  normalizeBrowserError,
  type BrowserAction,
  type BrowserSessionParams,
  type BrowserWorkerCancel,
  type BrowserWorkerRequest,
} from "./protocol"

// Chromium scopes Emulation.setDeviceMetricsOverride to the owning CDP session
// and reverts it when that session detaches. Keep one emulation session per
// page while an override is active, and detach on reset or page close.
const emulationSessions = new WeakMap<Page, { channel: CDPSession; dispose: () => Promise<void> }>()

export async function realViewport(page: Page, input: { reset: true } | { width: number; height: number }) {
  let owner = emulationSessions.get(page)
  if (!owner) {
    const channel = await page.context().newCDPSession(page)
    const close = () => { void dispose() }
    const dispose = async () => {
      if (emulationSessions.get(page)?.channel !== channel) return
      emulationSessions.delete(page)
      page.off("close", close)
      await channel.detach().catch(() => {})
    }
    owner = { channel, dispose }
    emulationSessions.set(page, owner)
    page.once("close", close)
  }
  const { channel, dispose } = owner
  try {
    if ("reset" in input) await channel.send("Emulation.clearDeviceMetricsOverride")
    else await channel.send("Emulation.setDeviceMetricsOverride", { width: input.width, height: input.height, deviceScaleFactor: 0, mobile: false })
    // A metrics command can complete before the renderer commits its resize.
    // A background page can suspend animation frames even while CDP is live.
    return await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          window.removeEventListener("resize", finish)
          resolve()
        }
        const timer = setTimeout(finish, 250)
        window.addEventListener("resize", finish)
        requestAnimationFrame(() => requestAnimationFrame(finish))
      })
      return { width: window.innerWidth, height: window.innerHeight }
    })
  } catch (error) {
    await dispose()
    throw error
  } finally {
    if ("reset" in input) await dispose()
  }
}

export async function releaseViewport(page: Page) {
  await emulationSessions.get(page)?.dispose()
}

export async function acquireAttachedContext<Context>(
  browser: {
    contexts(): Context[]
    newContext(options: { viewport: { width: number; height: number }; deviceScaleFactor: number; acceptDownloads: boolean }): Promise<Context>
  },
  viewport: { width: number; height: number },
) {
  const existing = browser.contexts()[0]
  return {
    context: existing ?? await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true }),
    ownsContext: existing === undefined,
    ownsBrowser: false,
  }
}

export async function releaseOwnedBrowserResources(session: {
  ownsContext: boolean
  ownsBrowser: boolean
  context: { close(): Promise<void> }
  browser: { close(): Promise<void> }
  disposeTransport?: () => Promise<void>
}) {
  try {
    if (session.ownsContext) await session.context.close()
  } finally {
    if (session.disposeTransport) await session.disposeTransport()
    else if (session.ownsBrowser) await session.browser.close()
  }
}

// Capturing the viewport can advance a render frame. Read actionable data
// last so we don't hand out references retired by our own capture.
export async function readBrowserObservation<Image, Data>(input: {
  capture: () => Promise<Image>
  title: () => Promise<string>
  read: () => Promise<Data>
  checkCurrent: () => void
}) {
  const screenshot = await input.capture()
  input.checkCurrent()
  // Both reads see the post-capture revision. Drain both before releasing
  // the tab permit, even if navigation invalidates one of them.
  const [heading, content] = await Promise.allSettled([input.title(), input.read()])
  input.checkCurrent()
  if (heading.status === "rejected") throw heading.reason
  if (content.status === "rejected") throw content.reason
  return { screenshot, title: heading.value, data: content.value }
}

export function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } {
  try {
    const { width, height } = PNG.sync.read(Buffer.from(bytes))
    return { width, height }
  } catch {
    throw new BrowserUseError("BROWSER_WORKER_ERROR", "Invalid browser screenshot PNG.")
  }
}

// A fresh isolated page already inherits the context's viewport. Explicit
// viewports apply per-tab before navigation in both isolated and attached
// modes, while unconfigured attached tabs report their live CSS viewport.
export async function configureTabViewport(
  page: Pick<Page, "viewportSize" | "setViewportSize"> & {
    evaluate?: <T>(fn: () => T) => Promise<T>
  },
  options: {
    requested?: BrowserSessionParams["viewport"]
    required: boolean
  },
): Promise<{ width: number; height: number } | undefined> {
  const { requested, required } = options
  if (requested) await page.setViewportSize(requested)
  const viewport = emulationSessions.has(page as Page) ? null : page.viewportSize()
  if (requested) {
    if (!viewport || viewport.width !== requested.width || viewport.height !== requested.height) {
      throw new BrowserUseError("BROWSER_WORKER_ERROR", "Tab viewport could not be established.", {
        requested,
        actual: viewport,
      })
    }
    return viewport
  }
  if (viewport) return viewport
  if (required) {
    throw new BrowserUseError("BROWSER_WORKER_ERROR", "Isolated tab viewport could not be established.", {
      requested,
      actual: viewport,
    })
  }
  if (!page.evaluate) return undefined
  const measured = await page
    .evaluate(() => ({
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
    }))
    .catch(() => undefined)
  if (measured && measured.width > 0 && measured.height > 0) return measured
  return undefined
}

// Chromium exposes a tab-strip target separately from the page target.
// Each window has an active tab, so only a unique match is authoritative.
export function activeTabTarget(context: string, targets: readonly {
  targetId: string
  browserContextId?: string
  type: string
  embedderData?: Record<string, unknown>
}[]) {
  const active = targets.filter((target) => target.type === "tab" &&
    target.browserContextId === context && target.embedderData?.tabActive === true)
  return active.length === 1 ? active[0]!.targetId : undefined
}

// One selection per browser session. A popup belongs to its opener, even
// when another tab is selected before the popup event arrives.
export class BrowserTabs<T extends { tabId: string; openerTabId?: string }> {
  private readonly pages = new Map<string, T>()
  private version = 0
  get revision() { return this.version }
  private selected?: T
  private pending?: { stop: AbortController; done: Promise<void>; openerTabId?: string }

  constructor(
    private readonly onSelect: (tab: T) => void,
    private readonly readSelected?: (signal: AbortSignal) => Promise<T | undefined>,
  ) {}

  get activeId() { return this.selected?.tabId }
  get size() { return this.pages.size }
  get(id: string) { return this.pages.get(id) }
  values() { return this.pages.values() }

  async readCurrent<R>(signal: AbortSignal, read: (revision: number) => Promise<R>): Promise<R> {
    for (;;) {
      await this.settled(signal)
      const revision = this.revision
      try {
        const result = await awaitWithAbort(read(revision), signal)
        signal.throwIfAborted()
        if (revision === this.revision) return result
      } catch (error) {
        signal.throwIfAborted()
        if (revision === this.revision) throw error
      }
    }
  }

  closedCode(tab: T) {
    if (!this.size) return "BROWSER_SESSION_NOT_FOUND"
    if (this.get(tab.tabId) !== tab) return "BROWSER_TAB_NOT_FOUND"
  }

  // A close belongs to the session, even if the caller stops waiting or
  // another surviving page closes while Chromium is resolving its target.
  async settled(signal?: AbortSignal) {
    while (this.pending) await awaitWithAbort(this.pending.done, signal)
    signal?.throwIfAborted()
  }

  private supersede() {
    this.pending?.stop.abort()
    this.pending = undefined
  }

  detachAll() {
    this.supersede()
    const tabs = [...this.pages.values()]
    this.version++
    this.pages.clear()
    this.selected = undefined
    return tabs
  }

  select(tab: T) {
    if (this.get(tab.tabId) !== tab) throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", "The selected tab closed.")
    this.supersede()
    if (tab === this.selected) return
    this.version++
    this.selected = tab
    this.onSelect(tab)
  }

  add(tab: T) {
    this.version++
    this.pages.set(tab.tabId, tab)
    if (!tab.openerTabId || tab.openerTabId === this.activeId) this.select(tab)
  }

  remove(tab: T) {
    if (this.get(tab.tabId) !== tab) return "stale"
    this.version++
    this.pages.delete(tab.tabId)
    if (this.selected !== tab && !this.pending) return "background"
    const openerId = this.pending ? this.pending.openerTabId : tab.openerTabId
    this.supersede()
    this.selected = undefined
    const opener = openerId && this.get(openerId)
    const next = opener || this.pages.values().next().value
    if (!next) return "empty"
    if (this.size === 1 || !this.readSelected) {
      this.select(next)
      return "selected"
    }

    // Never publish the first surviving page while the real selection is
    // unknown. Only an identity from this exact membership can win.
    const stop = new AbortController()
    const deadline = abortAfterAny(BROWSER_RPC_TIMEOUT_MS, stop.signal)
    const done = awaitWithAbort(this.readSelected(deadline.signal), deadline.signal)
      .catch(() => undefined)
      .then((tab) => {
        deadline.clearTimeout()
        if (this.pending?.stop !== stop) return
        this.pending = undefined
        this.select(tab && this.get(tab.tabId) === tab ? tab : next)
      })
    this.pending = { stop, done, openerTabId: openerId }
    return "selected"
  }
}

// A cancellation is only valid for its original request in this worker.
export class BrowserWorkerCalls {
  private readonly running = new Map<string, { ownerKey: string; controller: AbortController }>()

  async run<T>(req: BrowserWorkerRequest, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    this.running.set(req.id, { ownerKey: req.ownerKey, controller })
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    if (typeof req.deadlineMs === "number" && Number.isFinite(req.deadlineMs)) {
      const remaining = req.deadlineMs - Date.now()
      if (remaining <= 0) {
        controller.abort(browserCancellation("BROWSER_OPERATION_TIMEOUT"))
      } else {
        deadlineTimer = setTimeout(() => {
          controller.abort(browserCancellation("BROWSER_OPERATION_TIMEOUT"))
        }, remaining)
      }
    }
    try {
      return await fn(controller.signal)
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer)
      this.running.delete(req.id)
    }
  }

  cancel(message: BrowserWorkerCancel): void {
    const call = this.running.get(message.id)
    if (call?.ownerKey === message.ownerKey) call.controller.abort(browserCancellation(message.code))
  }
}

type ClosedTarget = () => "BROWSER_TAB_NOT_FOUND" | "BROWSER_SESSION_NOT_FOUND" | undefined

function failure(error: unknown, closed?: ClosedTarget) {
  const { code: original, message, details } = normalizeBrowserError(error)
  // The driver uses a single exception for a lost page, context or browser.
  // Only refine an unclassified failure, using the owner at this exact step.
  const code = original === "BROWSER_WORKER_ERROR" ? closed?.() ?? original : original
  return { code, message, ...(Object.keys(details).length > 0 ? { details } : {}) }
}

export async function runBrowserActions(
  actions: BrowserAction[],
  signal: AbortSignal,
  execute: (action: BrowserAction) => Promise<Record<string, unknown>>,
  readback: () => Promise<Record<string, unknown>>,
  closed?: ClosedTarget,
): Promise<Record<string, unknown>> {
  const completed: Array<{ index: number; kind: BrowserAction["kind"]; detail: Record<string, unknown> }> = []
  let failed
  for (const [index, action] of actions.entries()) {
    try {
      signal.throwIfAborted()
      const detail = await execute(action)
      completed.push({ index, kind: action.kind, detail })
    } catch (error) {
      failed = { index, kind: action.kind, ...failure(error, closed) }
      break
    }
  }

  const receipt = {
    ok: !failed,
    completed_actions: completed,
    ...(failed ? { failed_action: failed } : {}),
  }
  if (failed && signal.aborted) return receipt
  try {
    signal.throwIfAborted()
    const observation = await readback()
    signal.throwIfAborted()
    return { ...receipt, ...observation }
  } catch (error) {
    // An observation failure must not make a successful click look retryable.
    return { ...receipt, readback_error: failure(error, closed) }
  }
}

export async function typeBrowserText(
  text: string,
  signal: AbortSignal,
  send: (character: string) => Promise<void>,
): Promise<void> {
  let typed = 0
  try {
    // Playwright types a whole string in one command. Split at Unicode code
    // points so a handoff can stop input without separating surrogate pairs.
    for (const character of text) {
      signal.throwIfAborted()
      await send(character)
      typed++
    }
  } catch (error) {
    const cause = normalizeBrowserError(error)
    throw new BrowserUseError(cause.code, cause.message, { ...cause.details, typed_code_points: typed })
  }
}
