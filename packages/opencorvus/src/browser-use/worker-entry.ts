import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import readline from "node:readline"
import type { Browser, CDPSession, Locator, Page, Request as PageRequest } from "playwright-core"
import { BrowserRuntime } from "../browser/runtime/index"
import {
  BrowserActParamsSchema,
  BrowserEvalParamsSchema,
  BrowserObserveParamsSchema,
  BrowserOperatorInputActionSchema,
  BrowserOperatorEvalInput, BrowserDevToolsClearInput, BrowserInspectElementInput, BROWSER_TELEMETRY_LIMITS,
  type BrowserConsoleEntry, type BrowserNetworkEntry, type BrowserPageErrorEntry,
  BrowserOperatorViewport,
  type BrowserOperatorInputAction,
  BrowserSessionParamsSchema,
  BrowserUseError,
  browserCancellation,
  normalizeBrowserError,
  type BrowserAction,
  type BrowserMode,
  type BrowserObserveParams,
  type BrowserSelectorProbe,
  type BrowserSessionParams,
  type BrowserTextObservation,
  type BrowserWorkerCancel,
  type BrowserWorkerEvent,
  type BrowserWorkerRequest,
  type BrowserWorkerResponse,
} from "./protocol"
import { evaluateExpression, inspectElement, performanceMetrics } from "./devtools"
import { acquireAttachedContext, releaseOwnedBrowserResources, activeTabTarget, BrowserTabs, BrowserWorkerCalls, configureTabViewport, parsePngDimensions, readBrowserObservation, runBrowserActions, typeBrowserText } from "./execution"
import { filterInteractiveAriaSnapshot, normalizeOrigin } from "./security"
import { computeAccessibilityDiff } from "../util/accessibility-diff"
import { FifoPermitPool } from "../util/queue"

type PlaywrightBrowser = any
type PlaywrightContext = any
type PlaywrightPage = any
type PlaywrightCdpSession = any

interface DialogRecord {
  at: number
  type: string
  message: string
  defaultValue: string
  decision: "accept" | "dismiss"
  url: string
}

interface DownloadRecord {
  at: number
  suggestedFilename: string
  path: string
  url: string
}

interface ManagedTab {
  tabId: string
  browserTabId?: number
  ownsPage: boolean
  listeners: Array<() => void>
  chromium?: { page: string; context: string; tab?: string }
  openerTabId?: string
  sessionId: string
  page: PlaywrightPage
  viewport?: { width: number; height: number }
  consoleEntries: BrowserConsoleEntry[]
  pageErrors: BrowserPageErrorEntry[]
  networkEntries: BrowserNetworkEntry[]
  requests: WeakMap<object, { entry: BrowserNetworkEntry; startedAt: number }>
  dialogPolicy: { decision: "accept" | "dismiss"; promptText?: string }
  dialogs: DialogRecord[]
  downloads: DownloadRecord[]
  navigation: number
  latestSnapshotId?: string
  previousView?: { url: string; tree: string; interactiveOnly: boolean; boxes: boolean; depth?: number }
  operations: FifoPermitPool
}

interface Screencast {
  tab: ManagedTab
  cdp?: PlaywrightCdpSession
  timer?: ReturnType<typeof setTimeout>
}

interface ManagedSession {
  screencast?: Screencast
  attachment: FifoPermitPool
  sessionId: string
  ownerKey: string
  mode: BrowserMode
  cdpEndpoint?: string
  browser: PlaywrightBrowser
  context: PlaywrightContext
  ownsContext: boolean
  ownsBrowser: boolean
  disposeTransport?: () => Promise<void>
  viewport?: { width: number; height: number }
  tabs: BrowserTabs<ManagedTab>
  createdAt: number
  lastActiveAt: number
}

const DEFAULT_VIEWPORT = { width: 1280, height: 800 }
const calls = new BrowserWorkerCalls()
const sessionsById = new Map<string, ManagedSession>()
const ownerSessions = new Map<string, Set<string>>()
type BrowserSlot = { browser?: Browser; launch?: Promise<Browser> }
const isolatedBrowsers: Record<"headless" | "headed", BrowserSlot> = { headless: {}, headed: {} }
const pageOperations = new WeakMap<Page, FifoPermitPool>()
const identities = new WeakMap<Page, ReturnType<typeof readRealIdentity>>()

async function extensionCommand(session: ManagedSession, method: "OpenCorvus.attachTab" | "OpenCorvus.detachTab", tabId: number) {
  const channel: PlaywrightCdpSession = await session.browser.newBrowserCDPSession()
  try {
    return await channel.send(method, { tabId }) as { targetId: string; tabId: number }
  } finally {
    await channel.detach().catch(() => {})
  }
}

// The page event, popup event and explicit attach can see the same Page.
// Resolve its immutable Chromium identity once, without guessing by URL.
function realIdentity(page: Page) {
  const identity = identities.get(page)
  if (identity) return identity
  const pending = readRealIdentity(page)
  identities.set(page, pending)
  return pending
}

async function readRealIdentity(page: Page) {
  const channel = await page.context().newCDPSession(page)
  try {
    const { targetInfo } = await channel.send("Target.getTargetInfo")
    const tabId = Number(targetInfo.embedderData?.tabId)
    if (!Number.isInteger(tabId)) throw new Error("Missing real browser tab identity")
    const openerTabId = Number(targetInfo.embedderData?.openerTabId) || undefined
    return { targetId: targetInfo.targetId, tabId, openerTabId }
  } finally {
    await channel.detach().catch(() => {})
  }
}

async function registerPopup(session: ManagedSession, child: Page, opener?: ManagedTab) {
  const live = () => !child.isClosed() && sessionsById.get(session.sessionId) === session
  if (!live()) return
  let browserTabId: number | undefined
  if (session.mode === "extension") {
    const identity = await realIdentity(child)
    if (!identity.openerTabId) return
    browserTabId = identity.tabId
    opener = [...session.tabs.values()].find(tab => tab.browserTabId === identity.openerTabId)
  }
  if (!live() || !opener || session.tabs.get(opener.tabId) !== opener) return
  if ([...session.tabs.values()].some(tab => tab.page === child)) return
  registerTab(session, child, child.viewportSize() ?? undefined, session.mode !== "extension", opener.tabId, browserTabId)
}

async function attachRealTab(session: ManagedSession, params: BrowserSessionParams, signal: AbortSignal) {
  const tabId = params.browser_tab_id
  if (session.mode !== "extension" || !tabId) throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Expected a real browser tab.")
  const existing = [...session.tabs.values()].find(tab => tab.browserTabId === tabId)
  if (existing) {
    await existing.page.bringToFront()
    signal.throwIfAborted()
    session.tabs.select(existing)
    return { ...await tabList(session, signal), tab_id: existing.tabId }
  }
  const stop = new AbortController()
  const pending: Promise<Page> = session.context.waitForEvent("page", {
    signal: AbortSignal.any([signal, stop.signal]), timeout: 15_000,
    predicate: async (page: Page) => (await realIdentity(page)).tabId === tabId,
  })
  const attachment = extensionCommand(session, "OpenCorvus.attachTab", tabId)
  try {
    const [target, page] = await Promise.all([attachment, pending])
    if ((await realIdentity(page)).targetId !== target.targetId) throw new Error("Browser tab changed during attachment")
    signal.throwIfAborted()
    await page.bringToFront()
    if (params.viewport) await realViewport(page, params.viewport)
    signal.throwIfAborted()
    requireSession(session.ownerKey, session.sessionId)
    const tab = registerTab(session, page, params.viewport, false, undefined, tabId)
    return { ...await tabList(session, signal), tab_id: tab.tabId }
  } catch (error) {
    // Cancellation may win before the extension has finished attaching.
    await attachment.then(() => extensionCommand(session, "OpenCorvus.detachTab", tabId)).catch(() => {})
    signal.throwIfAborted()
    throw error
  } finally {
    stop.abort()
  }
}

async function realViewport(page: Page, input: { reset: true } | { width: number; height: number }) {
  const channel = await page.context().newCDPSession(page)
  try {
    if ("reset" in input) await channel.send("Emulation.clearDeviceMetricsOverride")
    else await channel.send("Emulation.setDeviceMetricsOverride", { ...input, deviceScaleFactor: 0, mobile: false })
    // A metrics command can complete before the renderer commits its resize.
    // A background page can suspend animation frames even while CDP is live.
    return await page.evaluate(async () => {
      await new Promise<void>(resolve => {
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
  } finally {
    await channel.detach().catch(() => {})
  }
}

let snapshotCounter = 0
let shuttingDown = false
let shutdownPromise: Promise<void> | null = null

function writeMessage(payload: BrowserWorkerResponse | BrowserWorkerEvent): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function logStderr(message: string): void {
  process.stderr.write(`[browser-worker] ${message}\n`)
}

function shouldRunHeadless(explicit?: boolean): boolean {
  if (typeof explicit === "boolean") return explicit
  if (process.env.BROWSER_HEADLESS === "true" || process.env.OPENCORVUS_BROWSER_HEADLESS === "1") return true
  if (process.env.BROWSER_HEADLESS === "false" || process.env.OPENCORVUS_BROWSER_HEADLESS === "0") return false
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return true
  return false
}

async function ensureIsolatedBrowser(headlessOverride?: boolean): Promise<PlaywrightBrowser> {
  const headless = shouldRunHeadless(headlessOverride)
  const slot = isolatedBrowsers[headless ? "headless" : "headed"]
  if (slot.browser?.isConnected()) return slot.browser
  if (slot.launch) return slot.launch
  slot.launch = BrowserRuntime.launchPlaywrightBrowserInNodeProcess({
    headless,
  }).then((browser) => {
    browser.on("disconnected", () => {
      if (slot.browser === browser) slot.browser = undefined
    })
    slot.browser = browser
    return browser
  })
  try {
    return await slot.launch
  } finally {
    slot.launch = undefined
  }
}

function diagnostics(tab: ManagedTab) {
  return {
    consoleErrors: tab.consoleEntries.filter(({ level }) => level === "error" || level === "warning").slice(-50)
      .map(({ level, text, url, lineNumber }) => ({ type: level, text: text.slice(0, 500), url, lineNumber })),
    pageErrors: tab.pageErrors.slice(-50).map(({ message, stack }) => ({ message: message.slice(0, 500), stack: stack?.slice(0, 800) })),
    failedRequests: tab.networkEntries.filter((entry) => entry.failureReason !== undefined).slice(-50)
      .map(({ url, method, resourceType, failureReason }) => ({ url, method, resourceType, reason: failureReason })),
    httpErrors: tab.networkEntries.filter((entry) => (entry.status ?? 0) >= 400).slice(-50)
      .map(({ url, status, statusText, resourceType }) => ({ url, status, statusText, resourceType })),
  }
}

function consoleLevel(type: string): BrowserConsoleEntry["level"] {
  if (type === "warn") return "warning"
  if (type === "warning" || type === "info" || type === "debug" || type === "error") return type
  return "log"
}

function pushBounded<T>(list: T[], item: T, max = 50): void {
  list.push(item)
  if (list.length > max) list.splice(0, list.length - max)
}

function attachTabListeners(session: ManagedSession, tab: ManagedTab): void {
  const page: Page = tab.page
  const listen: Page["on"] = (name, listener) => {
    tab.listeners.push(() => tab.page.off(name, listener))
    return tab.page.on(name, listener)
  }
  listen("popup", (child) => {
    void registerPopup(session, child, tab).catch(error => { if (!child.isClosed()) logStderr(String(error)) })
  })
  listen("domcontentloaded", () => publishSelectedPage(session, tab))
  listen("console", (message) => {
    const { url, lineNumber, columnNumber } = message.location()
    pushBounded(tab.consoleEntries, {
      id: randomUUID(), timestamp: Date.now(), level: consoleLevel(message.type()), text: message.text().slice(0, 8000),
      url: url || undefined, lineNumber, columnNumber,
    }, BROWSER_TELEMETRY_LIMITS.console)
  })
  listen("pageerror", (error) => {
    pushBounded(tab.pageErrors, {
      id: randomUUID(), timestamp: Date.now(), message: String(error.message ?? error).slice(0, 8000),
      stack: error.stack?.slice(0, 8000),
    }, BROWSER_TELEMETRY_LIMITS.pageErrors)
  })
  listen("request", (request) => {
    const entry = {
      id: randomUUID(), timestamp: Date.now(), method: request.method(), url: request.url(), resourceType: request.resourceType(),
    }
    tab.requests.set(request, { entry, startedAt: performance.now() })
    pushBounded(tab.networkEntries, entry, BROWSER_TELEMETRY_LIMITS.network)
  })
  listen("response", (response) => {
    const entry = tab.requests.get(response.request())?.entry
    if (!entry) return
    entry.status = response.status()
    entry.statusText = response.statusText()
    entry.ok = entry.status < 400
    const size = Number(response.headers()["content-length"])
    if (Number.isSafeInteger(size) && size >= 0) entry.sizeBytes = size
  })
  function finish(request: PageRequest, failed: boolean) {
    const tracked = tab.requests.get(request)
    if (!tracked) return
    tab.requests.delete(request)
    const { entry, startedAt } = tracked
    entry.durationMs = Math.round(performance.now() - startedAt)
    if (failed) {
      entry.failureReason = request.failure()?.errorText ?? "failed"
      entry.ok = false
    } else if (entry.sizeBytes === undefined) {
      void request.sizes().then(({ responseBodySize }) => {
        if (responseBodySize >= 0) entry.sizeBytes = responseBodySize
      }).catch(() => {})
    }
  }
  listen("requestfinished", (request) => finish(request, false))
  listen("requestfailed", (request) => finish(request, true))
  listen("framenavigated", (frame: any) => {
    if (frame === page.mainFrame()) {
      tab.navigation++
      invalidateSnapshot(tab)
    }
  })
  listen("dialog", async (dialog: any) => {
    const decision = tab.dialogPolicy.decision
    const promptText = tab.dialogPolicy.promptText
    pushBounded(tab.dialogs, {
      at: Date.now(),
      type: String(dialog.type?.() ?? "alert"),
      message: String(dialog.message?.() ?? "").slice(0, 500),
      defaultValue: String(dialog.defaultValue?.() ?? "").slice(0, 200),
      decision,
      url: String(page.url?.() ?? ""),
    })
    try {
      if (decision === "accept") await dialog.accept(promptText)
      else await dialog.dismiss()
    } catch {}
  })
  listen("close", () => {
    removeListeners(tab)
    if (sessionsById.get(session.sessionId) !== session) return
    if (session.tabs.remove(tab) === "empty") void closeSession(session, "last_tab_closed")
  })
}

function removeListeners(tab: ManagedTab) {
  for (const remove of tab.listeners.splice(0)) remove()
}

function registerTab(
  session: ManagedSession,
  page: PlaywrightPage,
  viewport: ManagedTab["viewport"],
  ownsPage: boolean,
  openerTabId?: string,
  browserTabId?: number,
): ManagedTab {
  const tabId = `tab_${randomUUID().slice(0, 8)}`
  const operations = pageOperations.get(page) ?? new FifoPermitPool(1)
  pageOperations.set(page, operations)
  const tab: ManagedTab = {
    tabId,
    ownsPage,
    browserTabId,
    listeners: [],
    openerTabId,
    sessionId: session.sessionId,
    page,
    viewport,
    consoleEntries: [], pageErrors: [], networkEntries: [], requests: new WeakMap(),
    dialogPolicy: { decision: "dismiss" },
    dialogs: [],
    downloads: [],
    navigation: 0,
    operations,
  }
  attachTabListeners(session, tab)
  session.tabs.add(tab)
  return tab
}

async function chromiumPage(tab: ManagedTab) {
  if (tab.chromium) return tab.chromium
  const page: Page = tab.page
  const channel = await page.context().newCDPSession(page)
  try {
    const { targetInfo } = await channel.send("Target.getTargetInfo")
    if (targetInfo.browserContextId) {
      tab.chromium = { page: targetInfo.targetId, context: targetInfo.browserContextId }
    }
    return tab.chromium
  } finally {
    await channel.detach().catch(() => {})
  }
}

// A tab-strip ID and a Playwright page ID are different. Ask Chromium for
// the page belonging to this specific tab; never infer it from URL or order.
async function selectedPage(session: ManagedSession, channel: CDPSession, signal: AbortSignal) {
  const pages = [...session.tabs.values()]
  // After a close there is no selected page yet. Any surviving managed
  // page identifies this context, independently of the tab strip order.
  const member = pages.find((tab) => tab.chromium) ?? pages[0]
  if (!member) return
  const current = await chromiumPage(member)
  if (!current) return
  signal.throwIfAborted()
  const { targetInfos } = await channel.send("Target.getTargets", { filter: [{ type: "tab" }] })
  const target = activeTabTarget(current.context, targetInfos)
  if (!target) return
  const known = pages.find((tab) => tab.chromium?.tab === target)
  if (known) return known
  signal.throwIfAborted()
  const related = new Set<string>()
  channel.on("Target.attachedToTarget", ({ targetInfo }) => {
    if (targetInfo.type === "page" && targetInfo.browserContextId === current.context && !targetInfo.subtype) {
      related.add(targetInfo.targetId)
    }
  })
  await channel.send("Target.autoAttachRelated", {
    targetId: target, waitForDebuggerOnStart: false, filter: [{ type: "page" }],
  })
  if (related.size !== 1) return
  for (const tab of pages) {
    signal.throwIfAborted()
    const identity = await chromiumPage(tab)
    if (identity && related.has(identity.page)) {
      identity.tab = target
      return tab
    }
  }
}

async function nativeSelection(session: ManagedSession, signal: AbortSignal) {
  if (session.mode === "extension") {
    const pages = [...session.tabs.values()]
    if (!pages.length) return
    const channel = await (session.browser as Browser).newBrowserCDPSession()
    try {
      const { targetInfos } = await channel.send("Target.getTargets")
      const selected = targetInfos.find(target => (target.embedderData as Record<string, unknown>)?.tabActive === true)
      signal.throwIfAborted()
      return pages.find(tab => tab.browserTabId === Number(selected?.embedderData?.tabId))
    } finally {
      await channel.detach().catch(() => {})
    }
  }
  // Other attached modes only manage pages they create.
  if (!session.ownsContext || session.tabs.size < 2) return
  const channel = await (session.browser as Browser).newBrowserCDPSession()
  try {
    signal.throwIfAborted()
    return await selectedPage(session, channel, signal)
  } finally {
    await channel.detach().catch(() => {})
  }
}

async function syncSelection(session: ManagedSession, returning: boolean, signal: AbortSignal) {
  await session.tabs.settled(signal)
  const previous = session.tabs.activeId
  const selected = await nativeSelection(session, signal)
  signal.throwIfAborted()
  const tab = selected ?? requireTab(session)
  const title = returning ? await tab.page.title() : undefined
  // Commit selection and reference invalidation together, after every
  // asynchronous operation that could race a new owner or a closed tab.
  signal.throwIfAborted()
  if (sessionsById.get(session.sessionId) !== session) throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
  if (selected && session.tabs.activeId === previous && session.tabs.get(selected.tabId) === selected) {
    session.tabs.select(selected)
  }
  if (!returning) return {}
  for (const page of session.tabs.values()) invalidateSnapshot(page)
  return { selection: session.tabs.activeId === tab.tabId ? { url: tab.page.url(), title } : undefined }
}

function requireSession(ownerKey: string, sessionId: string): ManagedSession {
  const session = sessionsById.get(sessionId)
  if (!session || session.ownerKey !== ownerKey) {
    throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `Browser session ${JSON.stringify(sessionId)} not found.`, {
      sessionId,
    })
  }
  session.lastActiveAt = Date.now()
  return session
}

function requireTab(session: ManagedSession, tabId?: string): ManagedTab {
  const resolvedId = tabId ?? session.tabs.activeId
  const tab = resolvedId ? session.tabs.get(resolvedId) : undefined
  if (!tab || tab.page.isClosed?.()) {
    throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", `Browser tab ${JSON.stringify(resolvedId)} is not available.`, {
      sessionId: session.sessionId,
      tabId: resolvedId,
    })
  }
  return tab
}

function safeOrigin(url: string): string {
  try {
    return normalizeOrigin(url)
  } catch {
    return url || "about:blank"
  }
}

function assertCaptureStillCurrent(tab: ManagedTab, navigation: number) {
  if (tab.navigation !== navigation || tab.page.isClosed()) {
    throw new BrowserUseError("STALE_SNAPSHOT", "The page changed during capture. Observe again.")
  }
}

function invalidateSnapshot(tab: ManagedTab) {
  tab.latestSnapshotId = undefined
  tab.previousView = undefined
}

function observationLocator(tab: ManagedTab, params: BrowserObserveParams): Locator | undefined {
  const root = params.frame ? tab.page.frameLocator(params.frame) : tab.page
  const selector = params.scope_ref ? `aria-ref=${params.scope_ref}` : params.selector
  if (selector) return root.locator(selector)
  if (params.mode === "text") return root.locator("body")
  if (params.frame) return root.locator(":root")
  return undefined
}

async function captureAriaSnapshot(
  tab: ManagedTab,
  signal: AbortSignal,
  options: {
    depth?: number
    boxes?: boolean
    target?: Locator
    interactiveOnly?: boolean
    diff?: boolean
    forceFull?: boolean
    screenshot?: boolean
  } = {},
): Promise<{
  snapshotId: string
  url: string
  title: string
  origin: string
  snapshotKind: "full" | "diff"
  aria: string
  addedLines: number
  removedLines: number
  totalLines: number
  screenshot?: Awaited<ReturnType<typeof captureViewportScreenshot>>
}> {
  const { page, navigation } = tab
  const snapOpts = {
    mode: "ai" as const,
    signal,
    ...(typeof options.depth === "number" ? { depth: options.depth } : {}),
    ...(options.boxes ? { boxes: true } : {}),
  }

  const { data: rawAria, url, title, screenshot } = await captureObservation(
    tab, navigation, signal, Boolean(options.screenshot),
    (): Promise<string> => (options.target ?? page).ariaSnapshot(snapOpts),
  )
  const filtered = options.interactiveOnly ? filterInteractiveAriaSnapshot(rawAria) : rawAria

  const snapshotId = `snap_${++snapshotCounter}_${createHash("sha256").update(url).update("\0").update(rawAria).digest("hex").slice(0, 8)}`
  tab.latestSnapshotId = snapshotId

  const previous = tab.previousView
  const view = options.target ? undefined : {
    url, tree: filtered, interactiveOnly: Boolean(options.interactiveOnly), boxes: Boolean(options.boxes), depth: options.depth,
  }
  const comparable = view && previous && previous.url === view.url &&
    previous.interactiveOnly === view.interactiveOnly && previous.boxes === view.boxes && previous.depth === view.depth
  const diffResult = computeAccessibilityDiff(comparable ? previous.tree : undefined, filtered, {
    forceFull: Boolean(options.forceFull || !options.diff),
  })
  tab.previousView = view

  return {
    snapshotId,
    url,
    title,
    origin: safeOrigin(url),
    snapshotKind: diffResult.kind,
    aria: diffResult.content,
    addedLines: diffResult.addedLines,
    removedLines: diffResult.removedLines,
    totalLines: diffResult.totalLines,
    screenshot,
  }
}

async function captureObservation<T>(
  tab: ManagedTab,
  navigation: number,
  signal: AbortSignal,
  requested: boolean,
  read: () => Promise<T>,
) {
  const observation = await readBrowserObservation({
    capture: () => captureViewportScreenshot(tab, navigation, signal, requested),
    title: () => tab.page.title().catch(() => ""),
    read,
    checkCurrent: () => {
      signal.throwIfAborted()
      assertCaptureStillCurrent(tab, navigation)
    },
  })
  return { ...observation, url: String(tab.page.url()) }
}

async function captureViewportScreenshot(
  tab: ManagedTab,
  navigation: number,
  signal: AbortSignal,
  requested: boolean,
  fullPage = false,
): Promise<{
  dataBase64: string
  width: number
  height: number
  mimeType: "image/png"
  url: string
} | undefined> {
  signal.throwIfAborted()
  assertCaptureStillCurrent(tab, navigation)
  if (!requested) return
  const buffer: Buffer = await tab.page.screenshot({
    type: "png",
    fullPage,
    animations: "disabled",
    scale: "css",
    signal,
  })
  signal.throwIfAborted()
  assertCaptureStillCurrent(tab, navigation)
  const actual = parsePngDimensions(buffer)
  const fallback = tab.page.viewportSize?.() ?? tab.viewport
  return {
    dataBase64: buffer.toString("base64"),
    width: actual?.width ?? fallback?.width ?? 0,
    height: actual?.height ?? fallback?.height ?? 0,
    mimeType: "image/png",
    url: String(tab.page.url?.() ?? "about:blank"),
  }
}

async function probeWebMcpTools(page: PlaywrightPage): Promise<{
  webmcpAvailable: boolean
  tools: Array<{
    name: string
    description: string
    inputSchema?: unknown
    readOnlyHint?: boolean
    untrustedContentHint?: boolean
  }>
}> {
  return page.evaluate(async () => {
    const mc = (document as any).modelContext ?? (navigator as any).modelContext
    if (!mc || typeof mc !== "object") {
      return { webmcpAvailable: false, tools: [] }
    }
    let rawTools: any[] = []
    try {
      if (typeof mc.listTools === "function") {
        const res = await mc.listTools()
        rawTools = Array.isArray(res) ? res : Array.isArray(res?.tools) ? res.tools : []
      } else if (typeof mc.getTools === "function") {
        const res = await mc.getTools()
        rawTools = Array.isArray(res) ? res : []
      } else if (Array.isArray(mc.tools)) {
        rawTools = mc.tools
      }
    } catch {
      return { webmcpAvailable: true, tools: [] }
    }
    return {
      webmcpAvailable: true,
      tools: rawTools.slice(0, 50).map((tool: any) => ({
        name: String(tool?.name ?? ""),
        description: String(tool?.description ?? "").slice(0, 300),
        ...(tool?.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        ...(typeof tool?.annotations?.readOnlyHint === "boolean"
          ? { readOnlyHint: tool.annotations.readOnlyHint }
          : typeof tool?.readOnlyHint === "boolean"
            ? { readOnlyHint: tool.readOnlyHint }
            : {}),
        ...(typeof tool?.annotations?.untrustedContentHint === "boolean"
          ? { untrustedContentHint: tool.annotations.untrustedContentHint }
          : {}),
      })),
    }
  })
}

async function invokeWebMcpTool(
  page: PlaywrightPage,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const outcome = await page.evaluate(
    async ({ name, inputArgs }: { name: string; inputArgs: Record<string, unknown> }) => {
      const mc = (document as any).modelContext ?? (navigator as any).modelContext
      if (!mc || typeof mc !== "object") {
        return { ok: false, reason: "unavailable" as const }
      }
      if (typeof mc.callTool === "function") {
        return { ok: true, result: await mc.callTool(name, inputArgs) }
      }
      if (typeof mc.executeTool === "function") {
        return { ok: true, result: await mc.executeTool(name, inputArgs) }
      }
      return { ok: false, reason: "no_executor" as const }
    },
    { name: toolName, inputArgs: args },
  )
  if (!outcome.ok) {
    throw new BrowserUseError(
      "BROWSER_WEBMCP_UNAVAILABLE",
      `Page does not expose a callable WebMCP document.modelContext runtime (${outcome.reason}).`,
      { toolName },
    )
  }
  return outcome.result
}

function actionRequiresRef(action: BrowserAction): boolean {
  switch (action.kind) {
    case "click":
    case "dblclick":
    case "hover":
    case "type":
    case "press":
    case "scroll":
    case "wait":
      return Boolean(action.ref)
    case "fill":
    case "select":
    case "check":
    case "upload":
    case "download":
      return true
    case "drag":
      return Boolean(action.from_ref || action.to_ref)
    default:
      return false
  }
}

async function executeSingleAction(
  tab: ManagedTab,
  action: BrowserAction,
  signal: AbortSignal,
  downloadDir?: string,
): Promise<Record<string, unknown>> {
  const page: Page = tab.page
  const refLocator = (ref: string) => page.locator(`aria-ref=${ref}`)

  switch (action.kind) {
    case "navigate": {
      await page.goto(action.url, { waitUntil: action.wait_until ?? "domcontentloaded", timeout: 30_000, signal })
      return { url: String(page.url?.() ?? action.url) }
    }
    case "back": {
      await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000, signal })
      return { url: String(page.url?.() ?? "") }
    }
    case "forward": {
      await page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000, signal })
      return { url: String(page.url?.() ?? "") }
    }
    case "reload": {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000, signal })
      return { url: String(page.url?.() ?? "") }
    }
    case "click": {
      if (action.ref) {
        await refLocator(action.ref).click({
          button: action.button ?? "left",
          modifiers: action.modifiers,
          timeout: 10_000,
          signal,
        })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.click(action.x, action.y, { button: action.button ?? "left" })
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "click requires either `ref` or both `x` and `y`.")
    }
    case "dblclick": {
      if (action.ref) {
        await refLocator(action.ref).dblclick({ timeout: 10_000, signal })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.dblclick(action.x, action.y)
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "dblclick requires either `ref` or both `x` and `y`.")
    }
    case "hover": {
      if (action.ref) {
        await refLocator(action.ref).hover({ timeout: 10_000, signal })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.move(action.x, action.y)
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "hover requires either `ref` or both `x` and `y`.")
    }
    case "fill": {
      const target = refLocator(action.ref)
      await target.fill(action.value, { timeout: 10_000, signal })
      if (action.submit) {
        signal.throwIfAborted()
        await target.press("Enter", { timeout: 5_000, signal })
      }
      return { ref: action.ref, length: action.value.length }
    }
    case "type": {
      const target = action.ref ? refLocator(action.ref) : undefined
      if (target) await target.click({ timeout: 10_000, signal })
      const delay = action.delay_ms ?? 20
      await typeBrowserText(action.text, signal, (character) =>
        target ? target.pressSequentially(character, { delay, timeout: 15_000, signal }) : page.keyboard.type(character, { delay }),
      )
      if (action.submit) {
        signal.throwIfAborted()
        if (target) await target.press("Enter", { timeout: 5_000, signal })
        else await page.keyboard.press("Enter")
      }
      return { ...(action.ref ? { ref: action.ref } : {}), length: action.text.length }
    }
    case "press": {
      if (action.ref) {
        await refLocator(action.ref).press(action.key, { timeout: 10_000, signal })
        return { ref: action.ref, key: action.key }
      }
      await page.keyboard.press(action.key)
      return { key: action.key }
    }
    case "select": {
      const selected = await refLocator(action.ref).selectOption(action.values, { timeout: 10_000, signal })
      return { ref: action.ref, selected }
    }
    case "check": {
      if (action.checked) await refLocator(action.ref).check({ timeout: 10_000, signal })
      else await refLocator(action.ref).uncheck({ timeout: 10_000, signal })
      return { ref: action.ref, checked: action.checked }
    }
    case "scroll": {
      if (action.ref) {
        const box = await refLocator(action.ref).boundingBox({ timeout: 10_000, signal })
        if (box) {
          signal.throwIfAborted()
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        }
      } else if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.move(action.x, action.y)
      }
      signal.throwIfAborted()
      await page.mouse.wheel(action.delta_x, action.delta_y)
      return { delta_x: action.delta_x, delta_y: action.delta_y }
    }
    case "drag": {
      if (action.from_ref && action.to_ref) {
        await refLocator(action.from_ref).dragTo(refLocator(action.to_ref), { timeout: 10_000, signal })
        return { from_ref: action.from_ref, to_ref: action.to_ref }
      }
      if (action.from && action.to) {
        await page.mouse.move(action.from.x, action.from.y)
        signal.throwIfAborted()
        await page.mouse.down()
        try {
          signal.throwIfAborted()
          await page.mouse.move(action.to.x, action.to.y, { steps: 10 })
        } finally {
          await page.mouse.up()
        }
        return { from: action.from, to: action.to }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "drag requires either from_ref+to_ref or from+to points.")
    }
    case "upload": {
      await refLocator(action.ref).setInputFiles(action.files, { timeout: 10_000, signal })
      return { ref: action.ref, count: action.files.length }
    }
    case "download": {
      const targetDir = action.destination_dir ?? downloadDir
      if (!targetDir) {
        throw new BrowserUseError("BROWSER_ACTION_FAILED", "download requires a destination directory.")
      }
      await fs.mkdir(targetDir, { recursive: true })
      signal.throwIfAborted()
      if (tab.browserTabId) {
        const channel: PlaywrightCdpSession = await page.context().newCDPSession(page)
        const cancel = () => { void channel.send("OpenCorvus.endDownload").catch(() => {}) }
        try {
          await channel.send("OpenCorvus.beginDownload")
          signal.throwIfAborted()
          signal.addEventListener("abort", cancel, { once: true })
          await refLocator(action.ref).click({ timeout: 10_000, signal })
          const file = await channel.send("OpenCorvus.finishDownload")
          signal.throwIfAborted()
          const suggestedFilename = path.basename(file.suggestedFilename || file.path)
          const destination = path.resolve(targetDir, suggestedFilename)
          if (path.dirname(destination) !== path.resolve(targetDir) || !path.isAbsolute(file.path) ||
              (await fs.stat(file.path)).size !== file.bytes)
            throw new BrowserUseError("BROWSER_ACTION_FAILED", "Invalid completed download.")
          if (path.resolve(file.path) !== destination) await fs.copyFile(file.path, destination)
          const record: DownloadRecord = { at: Date.now(), suggestedFilename, path: destination, url: file.url }
          pushBounded(tab.downloads, record)
          return { ...record }
        } catch (error) {
          signal.throwIfAborted()
          throw error
        } finally {
          signal.removeEventListener("abort", cancel)
          await channel.send("OpenCorvus.endDownload").catch(() => {})
          await channel.detach().catch(() => {})
        }
      }
      // The listener and its click share the tab until both have settled.
      const pair = new AbortController()
      const downloadSignal = AbortSignal.any([signal, pair.signal])
      const pending = [
        page.waitForEvent("download", { timeout: 20_000, signal: downloadSignal }),
        refLocator(action.ref).click({ timeout: 10_000, signal: downloadSignal }),
      ] as const
      const [download] = await Promise.all(pending).catch(async (error) => {
        pair.abort(error)
        await Promise.allSettled(pending)
        throw error
      })
      const suggested = String(download.suggestedFilename?.() ?? `download-${Date.now()}`)
      const safeName = path.basename(suggested) || `download-${Date.now()}`
      const savedPath = path.join(targetDir, safeName)
      signal.throwIfAborted()
      await download.saveAs(savedPath)
      const record: DownloadRecord = {
        at: Date.now(),
        suggestedFilename: safeName,
        path: savedPath,
        url: String(download.url?.() ?? ""),
      }
      pushBounded(tab.downloads, record)
      return { ...record }
    }
    case "dialog": {
      tab.dialogPolicy = {
        decision: action.decision,
        ...(action.prompt_text !== undefined ? { promptText: action.prompt_text } : {}),
      }
      return { decision: action.decision }
    }
    case "wait": {
      const timeout = action.timeout_ms ?? 10_000
      if (action.ref) {
        await refLocator(action.ref).waitFor({ state: "visible", timeout, signal })
        return { ref: action.ref }
      }
      if (action.text) {
        await page.getByText(action.text).first().waitFor({ state: "visible", timeout, signal })
        return { text: action.text }
      }
      if (action.url) {
        await page.waitForURL(action.url, { timeout, signal })
        return { url: String(page.url?.() ?? "") }
      }
      await page.waitForLoadState(action.state ?? "domcontentloaded", { timeout, signal })
      return { state: action.state ?? "domcontentloaded" }
    }
    case "webmcp_call": {
      const result = await invokeWebMcpTool(page, action.tool_name, action.args)
      return { tool_name: action.tool_name, result }
    }
  }
}

// The page may switch or close without a session RPC. An asynchronous
// title lookup must never publish an older selection or navigation.
function publishSelectedPage(session: ManagedSession, tab: ManagedTab): void {
  const navigation = tab.navigation
  const current = () => sessionsById.get(session.sessionId) === session &&
    session.tabs.activeId === tab.tabId && tab.navigation === navigation && !tab.page.isClosed()
  if (!current()) return
  void tab.page.title().then((title: string) => {
    if (!current()) return
    writeMessage({
      type: "event", event: "session.active_tab",
      payload: { sessionId: session.sessionId, ownerKey: session.ownerKey, title, url: tab.page.url() },
    })
  }).catch((error: unknown) => {
    if (current()) logStderr(`Selected page title unavailable: ${String(error)}`)
  })
}

function activateTab(session: ManagedSession, tab: ManagedTab): void {
  publishSelectedPage(session, tab)
  if (!session.screencast || session.screencast.tab === tab) return
  // A live view failure must not fail the tool action that selected the tab.
  void startScreencast(session, tab).catch(() => {
    writeMessage({ type: "event", event: "screencast.closed", payload: { sessionId: session.sessionId } })
  })
}

async function stopScreencast(session: ManagedSession): Promise<void> {
  const current = session.screencast
  if (!current) return
  session.screencast = undefined
  clearTimeout(current.timer)
  if (current.cdp) {
    await current.cdp.send("Page.stopScreencast").catch(() => {})
    await current.cdp.detach().catch(() => {})
  }
}

async function startScreencast(session: ManagedSession, tab: ManagedTab): Promise<void> {
  const stopped = stopScreencast(session)
  const cast: Screencast = { tab }
  session.screencast = cast
  await stopped
  if (session.screencast !== cast) return
  try {
    const cdp = await tab.page.context().newCDPSession(tab.page)
    if (session.screencast !== cast) {
      await cdp.detach().catch(() => {})
      return
    }
    cast.cdp = cdp
    const viewport = await tabViewport(tab)
    type Frame = { data: string; metadata?: { deviceWidth?: number; deviceHeight?: number } }
    let latest: Frame | undefined
    let lastSent = 0
    let sending = false
    // Coalesce bursts, but always publish the last change of a now-static page.
    const flush = async () => {
      cast.timer = undefined
      if (!latest || session.screencast !== cast) return
      sending = true
      const title = await tab.page.title().catch(() => "")
      if (session.screencast !== cast) return
      const frame = latest
      latest = undefined
      lastSent = Date.now()
      writeMessage({
        type: "event",
        event: "screencast.frame",
        payload: {
          sessionId: session.sessionId,
          tabId: tab.tabId,
          mimeType: "image/jpeg",
          dataBase64: frame.data,
          width: tab.page.viewportSize()?.width ?? frame.metadata?.deviceWidth ?? viewport.width,
          height: tab.page.viewportSize()?.height ?? frame.metadata?.deviceHeight ?? viewport.height,
          url: tab.page.url(),
          title,
          timestamp: lastSent,
        },
      })
      sending = false
    }
    cdp.on("Page.screencastFrame", (frame: Frame & { sessionId: number }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {})
      if (session.screencast !== cast) return
      latest = frame
      if (sending || cast.timer) return
      const delay = lastSent + 75 - Date.now()
      if (delay > 0) cast.timer = setTimeout(flush, delay)
      else void flush()
    })
    await cdp.send("Page.startScreencast", {
      format: "jpeg", quality: 75, everyNthFrame: 1,
      maxWidth: Math.min(Math.max(viewport.width, 320), 1920),
      maxHeight: Math.min(Math.max(viewport.height, 240), 1200),
    })
    // A static target may never generate a compositor update. Never replace
    // a newer frame or resurrect a cast retired during the capture.
    if (!lastSent && !sending && session.screencast === cast) {
      const still = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 75 })
      if (!lastSent && !sending && session.screencast === cast) {
        latest = still
        await flush()
      }
    }
  } catch (error) {
    if (session.screencast !== cast) return
    await stopScreencast(session)
    throw error
  }
}

async function closeSession(session: ManagedSession, reason: string): Promise<void> {
  if (!sessionsById.delete(session.sessionId)) return
  const tabs = session.tabs.detachAll()
  for (const tab of tabs) removeListeners(tab)
  const bucket = ownerSessions.get(session.ownerKey)
  bucket?.delete(session.sessionId)
  if (bucket && bucket.size === 0) ownerSessions.delete(session.ownerKey)

  try {
    await stopScreencast(session)
    for (const tab of tabs) {
      if (!tab.page.isClosed()) await releaseTab(session, tab).catch(() => {})
    }
  } finally {
    await releaseOwnedBrowserResources(session)
  }

  writeMessage({
    type: "event",
    event: "session.closed",
    payload: { ownerKey: session.ownerKey, sessionId: session.sessionId, reason },
  })
}

async function releaseTab(session: ManagedSession, tab: ManagedTab) {
  if (tab.ownsPage) await tab.page.close()
  else if (tab.browserTabId) await extensionCommand(session, "OpenCorvus.detachTab", tab.browserTabId)
}

async function tabViewport(tab: ManagedTab) {
  const viewport = await configureTabViewport(tab.page, { required: false })
  if (!viewport) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Cannot read browser viewport.")
  return viewport
}

async function navigationHistory(session: ManagedSession, tab: ManagedTab) {
  const cast = session.screencast
  const shared = cast?.tab === tab ? cast.cdp : undefined
  let channel: CDPSession | undefined
  try {
    channel = shared ?? await (tab.page as Page).context().newCDPSession(tab.page)
    const { currentIndex, entries } = await channel!.send("Page.getNavigationHistory")
    return { can_go_back: currentIndex > 0, can_go_forward: currentIndex + 1 < entries.length }
  } catch {
    // Some attached targets do not implement navigation history.
    return { can_go_back: false, can_go_forward: false }
  } finally {
    if (!shared) await channel?.detach().catch(() => {})
  }
}

async function tabList(session: ManagedSession, signal: AbortSignal) {
  await session.tabs.settled(signal)
  const selected = requireTab(session)
  const pages = [...session.tabs.values()]
  const [tabs, viewport, history] = await Promise.all([
    Promise.all(pages.map(async (tab) => ({
      tab_id: tab.tabId,
      ...(tab.browserTabId && { browser_tab_id: tab.browserTabId }),
      ...(tab.openerTabId ? { opener_tab_id: tab.openerTabId } : {}),
      active: tab === selected,
      url: String(tab.page.url()),
      title: String(await tab.page.title().catch(() => "")),
      has_snapshot: Boolean(tab.latestSnapshotId),
    }))),
    tabViewport(selected),
    navigationHistory(session, selected),
  ])
  signal.throwIfAborted()
  const active = tabs.find((tab) => tab.active)!
  return {
    session_id: session.sessionId, mode: session.mode, active_tab_id: selected.tabId,
    tabs, viewport, url: active.url, title: active.title, ...history,
  }
}

async function openTab(
  session: ManagedSession,
  params: BrowserSessionParams,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const page = await session.context.newPage()
  try {
    signal.throwIfAborted()
    const real = session.mode === "extension"
    const browserTabId = real ? (await realIdentity(page)).tabId : undefined
    const viewport = real
      ? params.viewport && await realViewport(page, params.viewport)
      : await configureTabViewport(page, {
          requested: session.ownsContext && params.action === "open" ? undefined : params.viewport ?? session.viewport,
          required: session.ownsContext,
        })
    signal.throwIfAborted()
    requireSession(session.ownerKey, session.sessionId)
    const tab = registerTab(session, page, viewport, true, undefined, browserTabId)
    signal.throwIfAborted()
    if (params.url) await page.goto(params.url, { waitUntil: "domcontentloaded", timeout: 30_000, signal })
    signal.throwIfAborted()
    requireTab(session, tab.tabId)
    return { ...await tabList(session, signal), tab_id: tab.tabId }
  } catch (error) {
    await page.close().catch(() => {})
    throw error
  }
}

async function handleSession(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const { _resolvedMode, _cdpEndpoint, _cdpHeaders, _headless, ...publicParams } = rawParams
  const params = BrowserSessionParamsSchema.parse(publicParams)
  const runtimeMode = (_resolvedMode as BrowserMode | undefined) ?? params.mode ?? "isolated"
  const cdpEndpoint = typeof _cdpEndpoint === "string" ? _cdpEndpoint : undefined
  const headlessOverride = typeof _headless === "boolean" ? _headless : undefined

  if (params.action === "open") {
    const viewport = params.viewport ?? DEFAULT_VIEWPORT
    let browser: PlaywrightBrowser
    let context: PlaywrightContext
    let ownsContext = false
    const ownsBrowser = false
    let connection: BrowserRuntime.BrowserConnection | undefined


    if (runtimeMode === "isolated") {
      browser = await ensureIsolatedBrowser(headlessOverride)
      signal.throwIfAborted()
      context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true })
      ownsContext = true
    } else if (runtimeMode === "extension") {
      if (!cdpEndpoint || !_cdpHeaders) throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Missing extension connection.")
      try {
        connection = await BrowserRuntime.connectPlaywrightBrowserOverCdpInNodeProcess({
          endpointURL: cdpEndpoint, headers: _cdpHeaders as Record<string, string>, target: "extension", timeoutMs: 30_000,
        })
      } catch {
        throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Could not connect to OpenCorvus Real Browser.")
      }
      browser = connection.browser
      try {
        context = browser.contexts()[0]
        if (!context || !browser.isConnected()) throw new BrowserUseError("BROWSER_ATTACH_FAILED", "The paired browser context is unavailable.")
      } catch (error) {
        await connection.disposeTransport()
        throw error
      }
    } else {
      if (runtimeMode === "attached_chrome") {
        try {
          connection = await BrowserRuntime.connectPlaywrightBrowserToChromeChannelInNodeProcess()
        } catch (error) {
          throw new BrowserUseError(
            "BROWSER_ATTACH_FAILED",
            error instanceof Error ? error.message : String(error),
            { mode: "attached_chrome" },
          )
        }
      } else {
        if (!cdpEndpoint) {
          throw new BrowserUseError(
            "BROWSER_ATTACH_FAILED",
            "cdp_endpoint mode requires browser.cdp_endpoint to be configured.",
            { mode: "cdp_endpoint" },
          )
        }
        try {
          connection = await BrowserRuntime.connectPlaywrightBrowserOverCdpInNodeProcess({
            endpointURL: cdpEndpoint,
            target: "endpoint",
          })
        } catch (error) {
          throw new BrowserUseError(
            "BROWSER_ATTACH_FAILED",
            error instanceof Error ? error.message : String(error),
            { mode: "cdp_endpoint", cdpEndpoint },
          )
        }
      }
      browser = connection.browser
      try {
        signal.throwIfAborted()
        const attached = await acquireAttachedContext(browser, viewport)
        context = attached.context
        ownsContext = attached.ownsContext
      } catch (error) {
        await connection.disposeTransport()
        throw error
      }
    }

    const sessionId = `bs_${randomUUID().slice(0, 10)}`
    const session: ManagedSession = {
      sessionId,
      ownerKey,
      mode: runtimeMode,
      cdpEndpoint,
      browser,
      context,
      ownsContext,
      ownsBrowser,
      disposeTransport: connection?.disposeTransport,
      attachment: new FifoPermitPool(1),
      viewport: ownsContext || runtimeMode === "extension" ? undefined : params.viewport,
      tabs: new BrowserTabs<ManagedTab>(
        (tab) => activateTab(session, tab),
        ownsContext || runtimeMode === "extension" ? (signal) => nativeSelection(session, signal) : undefined,
      ),
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    }
    sessionsById.set(sessionId, session)
    let bucket = ownerSessions.get(ownerKey)
    if (!bucket) {
      bucket = new Set()
      ownerSessions.set(ownerKey, bucket)
    }
    bucket.add(sessionId)

    try {
      if (runtimeMode === "extension") {
        context.on("page", (page: Page) => {
          void registerPopup(session, page).catch(error => { if (!page.isClosed()) logStderr(String(error)) })
        })
        browser.once("disconnected", () => void closeSession(session, "extension_disconnected"))
        if (params.browser_tab_id) return { ...await attachRealTab(session, params, signal), live_view_ready: true }
      }
      const tab = await openTab(session, params, signal)
      return { ...tab, mode: runtimeMode, live_view_ready: true }
    } catch (error) {
      await closeSession(session, "open_failed")
      throw error
    }
  }

  const sessionId = params.session_id
  if (!sessionId) {
    throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", `session_id is required for action=${params.action}.`)
  }
  const session = requireSession(ownerKey, sessionId)

  if (params.action === "tabs" || params.action === "status") {
    return tabList(session, signal)
  }

  if (params.action === "new_tab") {
    return openTab(session, params, signal)
  }

  if (params.action === "attach_tab") {
    return session.attachment.run(() => attachRealTab(session, params, signal), signal)
  }

  if (params.action === "select") {
    const tab = requireTab(session, params.tab_id)
    await tab.page.bringToFront()
    signal.throwIfAborted()
    session.tabs.select(tab)
    return tabList(session, signal)
  }

  if (params.action === "storage") {
    if (params.storage_op === "export") {
      if (session.mode !== "isolated") {
        throw new BrowserUseError(
          "BROWSER_STORAGE_EXPORT_FORBIDDEN",
          "Exporting storage state is forbidden on attached or external CDP browsers; use isolated mode.",
          { mode: session.mode },
        )
      }
      const state = await session.context.storageState()
      return { session_id: session.sessionId, storage_state: state }
    }
    if (params.storage_op === "import") {
      if (session.mode !== "isolated") {
        throw new BrowserUseError(
          "BROWSER_STORAGE_EXPORT_FORBIDDEN",
          "Importing storage state is only supported on isolated sessions.",
          { mode: session.mode },
        )
      }
      const cookies = Array.isArray((params.storage_state as any)?.cookies) ? (params.storage_state as any).cookies : []
      if (cookies.length > 0) await session.context.addCookies(cookies)
      return { session_id: session.sessionId, imported_cookies: cookies.length }
    }
    throw new BrowserUseError("BROWSER_ACTION_FAILED", "storage action requires storage_op: export | import.")
  }

  // Resolve explicit identity even for the last tab. Retrying a stale close must
  // not turn a targeted close into a close of the entire remaining session.
  const target = params.tab_id ? requireTab(session, params.tab_id) : undefined
  if (target && session.tabs.size > 1) {
    await releaseTab(session, target)
    removeListeners(target)
    session.tabs.remove(target)
    return { ...await tabList(session, signal), closed_tab_id: target.tabId, remaining_tabs: session.tabs.size }
  }
  const viewport = target && await tabViewport(target)
  await closeSession(session, "closed_by_tool")
  return { session_id: session.sessionId, closed: true, ...(target && { closed_tab_id: target.tabId, tabs: [], viewport }) }
}

async function readPageData(tab: ManagedTab, params: BrowserObserveParams, first?: Locator) {
  if (params.mode === "diagnostics") {
    return { diagnostics: diagnostics(tab), dialogs: tab.dialogs, downloads: tab.downloads }
  }
  if (params.mode === "perf") {
    const metrics = await (tab.page as Page).evaluate(performanceMetrics)
    return { perf: {
      ttfb_ms: metrics.ttfbMs, dom_content_loaded_ms: metrics.domContentLoadedMs,
      load_ms: metrics.loadMs, resource_count: metrics.resourceCount,
    } }
  }
  if (params.mode === "webmcp") {
    const probed = await probeWebMcpTools(tab.page)
    return { webmcp_available: probed.webmcpAvailable, tools: probed.tools }
  }
  if (params.mode !== "text" || !first) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Expected a text target.")
  // Resolve once in the selector's own world. evaluateAll forces the page
  // world, which cannot see refs issued by Playwright's accessibility tree.
  // A current observation must not wait for a future match under the tab lock.
  const [target] = await first.elementHandles()
  if (!target) return { text_status: "target_missing" }
  try {
    return await target.evaluate((element: Element, attribute?: string): BrowserTextObservation => {
      if (!element.isConnected) return { text_status: "target_missing" }
      const text = attribute ? element.getAttribute(attribute) : (element as HTMLElement).innerText
      if (text === null) return { text_status: "attribute_missing" }
      if (typeof text !== "string") throw new Error("The selected element does not support innerText.")
      return { text_status: "read", text: text.slice(0, 64_000), truncated: text.length > 64_000 }
    }, params.attribute)
  } finally {
    await target.dispose()
  }
}

async function handleObserve(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const params = BrowserObserveParamsSchema.parse(rawParams)
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return tab.operations.run(async () => {
    signal.throwIfAborted()
    const navigation = tab.navigation
    const candidates = params.mode === "snapshot" || params.mode === "text" ? observationLocator(tab, params) : undefined
    const target = candidates?.first()
    // Report the selector before narrowing to its first match. Visibility is
    // an immediate layout probe, independent of the subsequent tree or text.
    const count = candidates && (params.selector || params.mode === "snapshot") ? await candidates.count() : undefined
    let probe: BrowserSelectorProbe | undefined
    if (params.selector && target && count !== undefined) {
      probe = count === 0 ? { matches: 0 } : { matches: count, first_visible: await target.isVisible() }
    }
    signal.throwIfAborted()
    assertCaptureStillCurrent(tab, navigation)
    const identity = () => ({
      session_id: session.sessionId,
      tab_id: tab.tabId,
      active: tab.tabId === session.tabs.activeId,
      ...(probe ? { selector_probe: probe } : {}),
    })
    // A missing scoped target still has a real viewport. It cannot issue an
    // actionable snapshot or leave an earlier snapshot current for this tab.
    if (params.mode !== "snapshot" || count === 0) {
      if (params.mode === "snapshot") invalidateSnapshot(tab)
      const { data, url, title, screenshot } = await captureObservation(tab, navigation, signal, params.screenshot, async () =>
        params.mode === "snapshot" ? { snapshot_status: "target_missing" }
          : count === 0 ? { text_status: "target_missing" }
          : readPageData(tab, params, target))
      return { ...identity(), url, title, origin: safeOrigin(url), ...data, ...(screenshot ? { screenshot } : {}) }
    }

    const snap = await captureAriaSnapshot(tab, signal, {
      depth: params.depth,
      boxes: params.boxes,
      target,
      interactiveOnly: params.interactive_only,
      diff: params.diff,
      screenshot: params.screenshot,
    })
    const screenshot = snap.screenshot
    const issues = diagnostics(tab)
    return {
      ...identity(),
      snapshot_status: "captured",
      snapshot_id: snap.snapshotId,
      snapshot_kind: snap.snapshotKind,
      url: snap.url,
      title: snap.title,
      origin: snap.origin,
      aria: snap.aria,
      stats: {
        added_lines: snap.addedLines,
        removed_lines: snap.removedLines,
        total_lines: snap.totalLines,
      },
      diagnostics_summary: {
        console_errors: issues.consoleErrors.length,
        page_errors: issues.pageErrors.length,
        failed_requests: issues.failedRequests.length,
        http_errors: issues.httpErrors.length,
      },
      ...(screenshot ? { screenshot } : {}),
    }
  }, signal)
}

async function handleAct(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const { _downloadDir, ...publicParams } = rawParams
  const params = BrowserActParamsSchema.parse(publicParams)
  const downloadDir = typeof _downloadDir === "string" ? _downloadDir : undefined
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return tab.operations.run(async () => {
    signal.throwIfAborted()
    const needsRef = params.actions.some(actionRequiresRef)
    if (needsRef || params.snapshot_id) {
      const latest = tab.latestSnapshotId
      if (!params.snapshot_id || !latest || params.snapshot_id !== latest) {
        throw new BrowserUseError(
          "STALE_SNAPSHOT",
          `Browser action snapshot_id ${JSON.stringify(params.snapshot_id ?? null)} does not match latest snapshot ${JSON.stringify(latest ?? null)}. Call browser_observe before acting on refs.`,
          {
            supplied_snapshot_id: params.snapshot_id ?? null,
            latest_snapshot_id: latest ?? null,
          },
        )
      }
    }

    const receipt = await runBrowserActions(params.actions, signal, async (action) => {
      if (actionRequiresRef(action) && tab.latestSnapshotId !== params.snapshot_id) {
        throw new BrowserUseError("STALE_SNAPSHOT", "The page changed during this batch. Observe again before using refs.")
      }
      return executeSingleAction(tab, action, signal, downloadDir)
    }, async () => {
      const closed = session.tabs.closedCode(tab)
      if (closed) {
        if (params.return_snapshot !== "none" || params.return_screenshot) {
          throw new BrowserUseError(closed, "The tab closed before readback.")
        }
        return {}
      }
      if (params.return_snapshot === "none") {
        // The location and validity of the previous refs are independent of
        // whether the caller requested a new accessibility tree.
        const navigation = tab.navigation
        const screenshot = await captureViewportScreenshot(tab, navigation, signal, params.return_screenshot)
        const title = screenshot ? await tab.page.title() : undefined
        assertCaptureStillCurrent(tab, navigation)
        const url = tab.page.url()
        return {
          url,
          origin: safeOrigin(url),
          has_snapshot: Boolean(tab.latestSnapshotId),
          ...(screenshot ? { screenshot, title } : {}),
        }
      }
      const snap = await captureAriaSnapshot(tab, signal, {
        diff: params.return_snapshot === "diff",
        forceFull: params.return_snapshot === "full",
        screenshot: params.return_screenshot,
      })
      return {
        url: snap.url,
        title: snap.title,
        origin: snap.origin,
        has_snapshot: true,
        snapshot_id: snap.snapshotId,
        snapshot_kind: snap.snapshotKind,
        aria: snap.aria,
        ...(snap.screenshot ? { screenshot: snap.screenshot } : {}),
      }
    }, () => session.tabs.closedCode(tab))
    if (tab.page.isClosed()) await session.tabs.settled()
    const active = tab.tabId === session.tabs.activeId
    return {
      session_id: session.sessionId, tab_id: tab.tabId, active,
      ...(!active && session.tabs.activeId ? { active_tab_id: session.tabs.activeId } : {}),
      ...receipt,
    }
  }, signal)
}

async function handleEval(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const params = BrowserEvalParamsSchema.parse(rawParams)
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return tab.operations.run(async () => {
    signal.throwIfAborted()
    const value = await tab.page.evaluate((expr: string) => {
      // Indirect eval runs in page global scope
      return (0, eval)(`(${expr})`)
    }, params.expression)
    const url = String(tab.page.url?.() ?? "about:blank")
    return {
      session_id: session.sessionId,
      tab_id: tab.tabId,
      url,
      origin: safeOrigin(url),
      active: tab.tabId === session.tabs.activeId,
      value: value ?? null,
    }
  }, signal)
}

async function handleOperatorInput(session: ManagedSession, tab: ManagedTab, action: BrowserOperatorInputAction, signal: AbortSignal) {
  const { mouse, keyboard } = tab.page as Page
  invalidateSnapshot(tab)
  switch (action.kind) {
    case "navigate":
    case "back":
    case "forward":
    case "reload":
      await executeSingleAction(tab, action, signal, undefined)
      break
    case "click": {
      const pressed: string[] = []
      try {
        for (const key of new Set(action.modifiers)) {
          await keyboard.down(key)
          pressed.push(key)
        }
        signal.throwIfAborted()
        await mouse.click(action.x, action.y, { button: action.button })
      } finally {
        for (const key of pressed.reverse()) await keyboard.up(key)
      }
      break
    }
    case "dblclick":
      await mouse.dblclick(action.x, action.y, { button: action.button })
      break
    case "move":
    case "mousedown":
    case "mouseup":
    case "wheel":
      await mouse.move(action.x, action.y)
      signal.throwIfAborted()
      if (action.kind === "mousedown") await mouse.down({ button: action.button })
      if (action.kind === "mouseup") await mouse.up({ button: action.button })
      if (action.kind === "wheel") await mouse.wheel(action.deltaX, action.deltaY)
      break
    case "type":
      await keyboard.insertText(action.text)
      break
    case "key":
      await keyboard.press([...(action.modifiers ?? []), action.key].join("+"))
      break
  }
  signal.throwIfAborted()
  const [title, history] = await Promise.all([tab.page.title().catch(() => ""), navigationHistory(session, tab)])
  signal.throwIfAborted()
  if (action.kind !== "move" && action.kind !== "wheel") publishSelectedPage(session, tab)
  return { url: tab.page.url(), title, ...history }
}

async function handleSetViewport(session: ManagedSession, tab: ManagedTab, input: unknown, signal: AbortSignal) {
  const request = BrowserOperatorViewport.parse(input)
  const viewport = session.mode === "extension" || "reset" in request
    ? await realViewport(tab.page, request)
    : await configureTabViewport(tab.page, { requested: request, required: true })
  tab.viewport = viewport
  session.viewport = session.mode === "extension" || "reset" in request ? undefined : viewport
  invalidateSnapshot(tab)
  if (session.screencast?.tab === tab) await startScreencast(session, tab)
  signal.throwIfAborted()
  return { viewport, url: tab.page.url(), title: await tab.page.title() }
}

async function handleCaptureScreenshot(tab: ManagedTab, fullPage: boolean, signal: AbortSignal) {
  const navigation = tab.navigation
  const shot = await captureViewportScreenshot(tab, navigation, signal, true, fullPage)
  const title = await tab.page.title()
  assertCaptureStillCurrent(tab, navigation)
  return { ...shot, title }
}

async function handleOperator(req: BrowserWorkerRequest, signal: AbortSignal) {
  const params = req.params ?? {}
  const session = requireSession(req.ownerKey, String(params.session_id))
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, typeof params.tab_id === "string" ? params.tab_id : undefined)
  return tab.operations.run(async () => {
    signal.throwIfAborted()
    requireTab(session, tab.tabId)
    const identity = { session_id: session.sessionId, tab_id: tab.tabId }
    const page: Page = tab.page
    const navigation = tab.navigation
    switch (req.method) {
      case "operator_input":
        return { ...identity, ...await handleOperatorInput(session, tab, BrowserOperatorInputActionSchema.parse(params.action), signal) }
      case "set_viewport":
        return { ...identity, ...await handleSetViewport(session, tab, params.viewport, signal) }
      case "capture_screenshot":
        return { ...identity, ...await handleCaptureScreenshot(tab, params.fullPage === true, signal) }
      case "devtools_snapshot": {
        const [perf, title] = await Promise.all([page.evaluate(performanceMetrics), page.title()])
        assertCaptureStillCurrent(tab, navigation)
        return { ...identity, url: page.url(), title, console: tab.consoleEntries, page_errors: tab.pageErrors, network: tab.networkEntries, perf }
      }
      case "devtools_clear": {
        const { scope = "all" } = BrowserDevToolsClearInput.parse({ scope: params.scope })
        if (scope !== "network") tab.consoleEntries.length = tab.pageErrors.length = 0
        if (scope !== "console") {
          tab.networkEntries.length = 0
          tab.requests = new WeakMap()
        }
        return { ...identity, cleared: scope }
      }
      case "inspect_element": {
        const target = BrowserInspectElementInput.parse({ x: params.x, y: params.y, selector: params.selector })
        const [element, title] = await Promise.all([page.evaluate(inspectElement, target), page.title()])
        assertCaptureStillCurrent(tab, navigation)
        return { ...identity, url: page.url(), title, found: Boolean(element), element }
      }
      case "operator_eval": {
        const { expression } = BrowserOperatorEvalInput.parse({ expression: params.expression })
        invalidateSnapshot(tab)
        const result = await page.evaluate(evaluateExpression, expression)
        publishSelectedPage(session, tab)
        return { ...identity, ...result }
      }
      default: throw new BrowserUseError("BROWSER_WORKER_ERROR", `Unknown operator method ${req.method}`)
    }
  }, signal)
}

async function handleRequest(req: BrowserWorkerRequest): Promise<void> {
  if (shuttingDown && req.method !== "shutdown") {
    writeMessage({
      type: "response",
      id: req.id,
      ok: false,
      error: { code: "BROWSER_WORKER_ERROR", message: "Browser runtime worker is shutting down." },
    })
    return
  }

  try {
    let result: Record<string, unknown>
    switch (req.method) {
      case "ping":
        result = { ok: true, pid: process.pid }
        break
      case "session":
        result = await calls.run(req, (signal) => handleSession(req.ownerKey, req.params ?? {}, signal))
        break
      case "observe":
        result = await calls.run(req, (signal) => handleObserve(req.ownerKey, req.params ?? {}, signal))
        break
      case "act":
        result = await calls.run(req, (signal) => handleAct(req.ownerKey, req.params ?? {}, signal))
        break
      case "eval":
        result = await calls.run(req, (signal) => handleEval(req.ownerKey, req.params ?? {}, signal))
        break
      case "operator_input":
      case "set_viewport":
      case "capture_screenshot":
      case "devtools_snapshot":
      case "devtools_clear":
      case "operator_eval":
      case "inspect_element":
        result = await calls.run(req, (signal) => handleOperator(req, signal))
        break
      case "sync_selection": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = requireSession(req.ownerKey, sessionId)
        result = await calls.run(req, (signal) => syncSelection(session, req.params?.returning === true, signal))
        break
      }
      case "start_screencast": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = requireSession(req.ownerKey, sessionId)
        await session.tabs.settled()
        const tab = requireTab(session)
        await startScreencast(session, tab)
        result = { streaming: true, session_id: session.sessionId, tab_id: tab.tabId }
        break
      }
      case "stop_screencast": {
        const sessionId = String(req.params?.session_id ?? "")
        const session = sessionsById.get(sessionId)
        if (session && session.ownerKey === req.ownerKey) {
          await stopScreencast(session)
        }
        result = { streaming: false }
        break
      }
      case "dispose_owner": {
        const ids = [...(ownerSessions.get(req.ownerKey) ?? [])]
        for (const id of ids) {
          const session = sessionsById.get(id)
          if (session) await closeSession(session, "owner_disposed")
        }
        result = { disposed_sessions: ids.length }
        break
      }
      case "shutdown": {
        result = { shutting_down: true }
        writeMessage({ type: "response", id: req.id, ok: true, result })
        await shutdownAll("rpc_shutdown")
        return
      }
    }
    writeMessage({ type: "response", id: req.id, ok: true, result })
  } catch (error) {
    const normalized = normalizeBrowserError(error)
    writeMessage({
      type: "response",
      id: req.id,
      ok: false,
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(Object.keys(normalized.details).length > 0 ? { details: normalized.details } : {}),
      },
    })
  }
}

async function shutdownAll(reason: string): Promise<void> {
  if (shutdownPromise) return shutdownPromise
  shuttingDown = true
  shutdownPromise = (async () => {
    const all = [...sessionsById.values()]
    for (const session of all) {
      await closeSession(session, reason).catch((err) => logStderr(`closeSession error: ${String(err)}`))
    }
    await Promise.all(Object.values(isolatedBrowsers).map(async (slot) => {
      await slot.launch?.catch(() => {})
      await slot.browser?.close().catch((err) => logStderr(`isolated browser close error: ${String(err)}`))
    }))
  })()
  await shutdownPromise
}

function main(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: BrowserWorkerRequest | BrowserWorkerCancel
    try {
      parsed = JSON.parse(trimmed) as BrowserWorkerRequest | BrowserWorkerCancel
    } catch (error) {
      logStderr(`Invalid JSON line: ${String(error)}`)
      return
    }
    if (parsed.type === "cancel") calls.cancel(parsed)
    if (parsed.type === "request" && typeof parsed.id === "string") {
      void handleRequest(parsed)
    }
  })

  const onClose = (reason: string, exitCode: number) => {
    void shutdownAll(reason).finally(() => {
      process.exit(exitCode)
    })
  }

  rl.on("close", () => onClose("stdin_closed", 0))
  process.once("SIGINT", () => onClose("SIGINT", 0))
  process.once("SIGTERM", () => onClose("SIGTERM", 0))
}

main()
