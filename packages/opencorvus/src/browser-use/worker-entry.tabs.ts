import { sliceUtf16 } from "../util/utf8"
import type { Frame, Dialog, Page, Request as PageRequest, CDPSession, Browser, BrowserContext } from "playwright-core"
import type { ManagedSession, ManagedTab, PlaywrightPage, BrowserNetworkPolicy } from "./worker-entry.model"
import { sessionsById, pageOperations } from "./worker-entry.registry"
import {
  type BrowserSessionParams,
  BrowserUseError,
  BROWSER_TELEMETRY_LIMITS,
  DEFAULT_BROWSER_USE_CONFIG,
  browserCancellation,
} from "./protocol"
import { assertBrowserUrlAllowed, assertBrowserWebSocketAllowed } from "./security"
import { logStderr } from "./worker-entry.wire"
import { publishSelectedPage } from "./worker-entry.cast"
import { pushBounded, consoleLevel } from "./worker-entry.telemetry"
import { randomUUID } from "node:crypto"
import { invalidateSnapshot } from "./worker-entry.snap"
import { FifoPermitPool } from "../util/queue"
import { activeTabTarget, realViewport } from "./execution"
import {
  extensionCommand,
  withMutation,
  runPageOperation,
  realIdentity,
  retireTab,
  requireSession,
  requireTab,
  tabList,
} from "./worker-entry.tab-lifecycle"
export {
  runPageOperation,
  realIdentity,
  retireTab,
  removeListeners,
  requireSession,
  requireTab,
  closeSession,
  closeOwner,
  releaseTab,
  navigationHistory,
  tabList,
} from "./worker-entry.tab-lifecycle"

function assertSessionUrlAllowed(policy: BrowserNetworkPolicy, rawUrl: string): void {
  assertBrowserUrlAllowed(rawUrl, { ...DEFAULT_BROWSER_USE_CONFIG, ...policy })
}

function assertSessionWebSocketAllowed(policy: BrowserNetworkPolicy, rawUrl: string): void {
  assertBrowserWebSocketAllowed(rawUrl, { ...DEFAULT_BROWSER_USE_CONFIG, ...policy })
}

async function installContextNetworkPolicy(
  target: BrowserContext | Page,
  session: ManagedSession,
): Promise<void> {
  if (typeof target.route === "function") {
    await target.route("**/*", async (route) => {
      const request = route.request()
      const url = request.url()
      let protocol = ""
      try {
        protocol = new URL(url).protocol
      } catch {
        await route.abort("blockedbyclient").catch(() => {})
        return
      }
      if (
        protocol === "http:" ||
        protocol === "https:" ||
        (request.isNavigationRequest() && url !== "about:blank")
      ) {
        try {
          assertSessionUrlAllowed(session.networkPolicy, url)
        } catch {
          await route.abort("blockedbyclient").catch(() => {})
          return
        }
      }
      await route.continue().catch(() => {})
    })
  }
  if (typeof target.routeWebSocket === "function") {
    await target.routeWebSocket("**/*", (ws) => {
      try {
        assertSessionWebSocketAllowed(session.networkPolicy, ws.url())
      } catch {
        void ws.close({ code: 1008, reason: "Blocked by browser network policy" }).catch(() => {})
        return
      }
      ws.connectToServer()
    })
  }
}

async function installPageRedirectGuard(session: ManagedSession, tab: ManagedTab): Promise<void> {
  if (session.mode === "extension") return
  const context = tab.page.context?.()
  if (!context || typeof context.newCDPSession !== "function") return
  let cdp: CDPSession
  try {
    cdp = await context.newCDPSession(tab.page)
  } catch {
    return
  }
  let closed = false
  const cleanup = () => {
    if (closed) return
    closed = true
    void cdp.detach().catch(() => {})
  }
  tab.listeners.push(cleanup)
  cdp.on("Fetch.requestPaused", async (event) => {
    if (closed) return
    try {
      const status = event.responseStatusCode
      if (typeof status === "number" && status >= 300 && status < 400) {
        const location = (event.responseHeaders ?? []).find(
          (header) => header.name.toLowerCase() === "location",
        )?.value
        if (location) {
          let blocked = false
          try {
            const targetUrl = new URL(location, event.request.url).href
            assertSessionUrlAllowed(session.networkPolicy, targetUrl)
          } catch {
            blocked = true
          }
          if (blocked) {
            await cdp.send("Fetch.failRequest", {
              requestId: event.requestId,
              errorReason: "BlockedByClient",
            })
            return
          }
        }
      }
      await cdp.send("Fetch.continueResponse", { requestId: event.requestId })
    } catch {
      // Request or session ended before response continuation completed.
    }
  })
  try {
    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", requestStage: "Response" }],
    })
  } catch {
    cleanup()
  }
}

async function registerPopup(session: ManagedSession, child: Page, opener?: ManagedTab) {
  const live = () => !session.cleanup && !child.isClosed() && sessionsById.get(session.sessionId) === session
  if (!live()) return
  const popupUrl = String(child.url?.() ?? "")
  if (popupUrl && popupUrl !== "about:blank") {
    try {
      assertSessionUrlAllowed(session.networkPolicy, popupUrl)
    } catch {
      if (session.mode !== "extension") await child.close().catch(() => {})
      return
    }
  }
  if (!session.ownsContext && session.mode !== "extension") {
    await installContextNetworkPolicy(child, session).catch(() => {})
  }
  let browserTabId: number | undefined
  if (session.mode === "extension") {
    const identity = await realIdentity(child)
    if (!identity.openerTabId) return
    browserTabId = identity.tabId
    opener = [...session.tabs.values()].find((tab) => tab.browserTabId === identity.openerTabId)
  }
  if (!live() || !opener || session.tabs.get(opener.tabId) !== opener) return
  if ([...session.tabs.values()].some((tab) => tab.page === child)) return
  const tab = registerTab(
    session,
    child,
    child.viewportSize() ?? undefined,
    session.mode !== "extension",
    opener.tabId,
    browserTabId,
  )
  await installPageRedirectGuard(session, tab).catch(() => {})
}

async function attachRealTab(session: ManagedSession, params: BrowserSessionParams, signal: AbortSignal) {
  const tabId = params.browser_tab_id
  if (session.mode !== "extension" || !tabId)
    throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Expected a real browser tab.")
  const existing = [...session.tabs.values()].find((tab) => tab.browserTabId === tabId)
  if (existing) {
    await runPageOperation(session, existing, signal, true, () => existing.page.bringToFront())
    signal.throwIfAborted()
    session.tabs.select(existing)
    return { ...(await tabList(session, signal)), tab_id: existing.tabId }
  }
  const stop = new AbortController()
  const pending: Promise<Page> = session.context.waitForEvent("page", {
    signal: AbortSignal.any([signal, stop.signal]),
    timeout: 15_000,
    predicate: async (page: Page) => (await realIdentity(page)).tabId === tabId,
  })
  const attachment = extensionCommand(session, "OpenCorvus.attachTab", tabId)
  try {
    const [target, page] = await Promise.all([attachment, pending])
    if ((await realIdentity(page)).targetId !== target.targetId)
      throw new Error("Browser tab changed during attachment")
    signal.throwIfAborted()
    let viewport: ManagedTab["viewport"]
    await withMutation(session, tabId, signal, async () => {
      await page.bringToFront()
      if (params.viewport) viewport = await realViewport(page, params.viewport)
    })
    signal.throwIfAborted()
    requireSession(session.ownerKey, session.sessionId)
    const tab = registerTab(session, page, viewport, false, undefined, tabId)
    return { ...(await tabList(session, signal)), tab_id: tab.tabId }
  } catch (error) {
    // Cancellation may win before the extension has finished attaching.
    await attachment.then(() => extensionCommand(session, "OpenCorvus.detachTab", tabId)).catch(() => {})
    signal.throwIfAborted()
    throw error
  } finally {
    stop.abort()
  }
}

function attachTabListeners(session: ManagedSession, tab: ManagedTab): void {
  const page: Page = tab.page
  const listen: Page["on"] = (name, listener) => {
    tab.listeners.push(() => tab.page.off(name, listener))
    return tab.page.on(name, listener)
  }
  listen("popup", (child) => {
    void registerPopup(session, child, tab).catch((error) => {
      if (!child.isClosed()) logStderr(String(error))
    })
  })
  listen("domcontentloaded", () => publishSelectedPage(session, tab))
  listen("console", (message) => {
    const { url, lineNumber, columnNumber } = message.location()
    pushBounded(
      tab.consoleEntries,
      {
        id: randomUUID(),
        timestamp: Date.now(),
        level: consoleLevel(message.type()),
        text: sliceUtf16(message.text(), 0, 8000),
        url: url || undefined,
        lineNumber,
        columnNumber,
      },
      BROWSER_TELEMETRY_LIMITS.console,
    )
  })
  listen("pageerror", (error) => {
    pushBounded(
      tab.pageErrors,
      {
        id: randomUUID(),
        timestamp: Date.now(),
        message: sliceUtf16(String(error.message ?? error), 0, 8000),
        stack: error.stack !== undefined ? sliceUtf16(error.stack, 0, 8000) : undefined,
      },
      BROWSER_TELEMETRY_LIMITS.pageErrors,
    )
  })
  listen("request", (request) => {
    const entry = {
      id: randomUUID(),
      timestamp: Date.now(),
      method: request.method(),
      url: request.url(),
      resourceType: request.resourceType(),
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
      void request
        .sizes()
        .then(({ responseBodySize }) => {
          if (responseBodySize >= 0) entry.sizeBytes = responseBodySize
        })
        .catch(() => {})
    }
  }
  listen("requestfinished", (request) => finish(request, false))
  listen("requestfailed", (request) => finish(request, true))
  listen("framenavigated", (frame: Frame) => {
    if (frame === page.mainFrame()) {
      tab.navigation++
      tab.dialogPolicy = { decision: "dismiss" }
      if (session.screencast?.tab === tab) session.screencast.onNavigate?.()
    }
    invalidateSnapshot(tab)
  })
  listen("dialog", async (dialog: Dialog) => {
    const policy = tab.dialogPolicy
    const armed = policy.oneShot === true && policy.navigation === tab.navigation
    const decision = armed ? policy.decision : "dismiss"
    const promptText = armed ? policy.promptText : undefined
    if (policy.oneShot) tab.dialogPolicy = { decision: "dismiss" }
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
  listen("crash", () => retireTab(session, tab, "renderer_crashed"))
  listen("close", () => retireTab(session, tab, "last_tab_closed"))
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
    consoleEntries: [],
    pageErrors: [],
    networkEntries: [],
    requests: new WeakMap(),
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
    targetId: target,
    waitForDebuggerOnStart: false,
    filter: [{ type: "page" }],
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
      const selected = targetInfos.find(
        (target) => (target.embedderData as Record<string, unknown>)?.tabActive === true,
      )
      signal.throwIfAborted()
      return pages.find((tab) => tab.browserTabId === Number(selected?.embedderData?.tabId))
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
  function checkLive() {
    signal.throwIfAborted()
    if (session.cleanup || sessionsById.get(session.sessionId) !== session)
      throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
  }

  async function synchronize() {
    const current = await session.tabs.readCurrent(signal, async (revision) => {
      checkLive()
      if (returning) {
        // The host has closed admission. Queue behind every page's admitted
        // work, including operations on background tabs still being retired.
        await Promise.all([...session.tabs.values()].map(async (tab) => {
          const release = await tab.operations.acquire(signal)
          release()
        }))
        checkLive()
        if (session.tabs.revision !== revision) return
      }
      const selected = await nativeSelection(session, signal)
      checkLive()
      const tab = selected ?? requireTab(session)
      const title = returning ? await tab.page.title() : undefined
      return { revision, tab, title }
    })
    checkLive()
    if (!current || current.revision !== session.tabs.revision) throw browserCancellation("BROWSER_REQUEST_CANCELLED")
    const { tab, title } = current
    requireTab(session, tab.tabId)
    session.tabs.select(tab)
    if (!returning) return {}
    for (const page of session.tabs.values()) {
      page.dialogPolicy = { decision: "dismiss" }
      invalidateSnapshot(page)
    }
    return { selection: { url: tab.page.url(), title } }
  }
  return returning ? session.attachment.run(synchronize, signal) : synchronize()
}

export {
  syncSelection,
  realViewport,
  registerTab,
  attachTabListeners,
  nativeSelection,
  registerPopup,
  attachRealTab,
  assertSessionUrlAllowed,
  installContextNetworkPolicy,
  installPageRedirectGuard,
}
