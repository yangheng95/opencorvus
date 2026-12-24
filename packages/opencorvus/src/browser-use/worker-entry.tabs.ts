import { awaitWithAbort } from "../util/abort"
import type { Frame, Dialog, Page, Request as PageRequest, CDPSession, Browser, BrowserContext } from "playwright-core"
import type { ManagedSession, ExtensionSession, ManagedTab, PlaywrightPage, BrowserNetworkPolicy } from "./worker-entry.model"
import { sessionsById, pageOperations, ownerSessions } from "./worker-entry.registry"
import {
  type BrowserSessionParams,
  BrowserUseError,
  BROWSER_RPC_TIMEOUT_MS,
  BROWSER_TELEMETRY_LIMITS,
  DEFAULT_BROWSER_USE_CONFIG,
  browserCancellation,
} from "./protocol"
import { assertBrowserUrlAllowed, assertBrowserWebSocketAllowed } from "./security"
import { logStderr, writeMessage } from "./worker-entry.wire"
import { publishSelectedPage, stopScreencast, tabViewport } from "./worker-entry.cast"
import { pushBounded, consoleLevel } from "./worker-entry.telemetry"
import { randomUUID } from "node:crypto"
import { invalidateSnapshot } from "./worker-entry.snap"
import { FifoPermitPool } from "../util/queue"
import { activeTabTarget, releaseOwnedBrowserResources } from "./execution"

const identities = new WeakMap<Page, ReturnType<typeof readRealIdentity>>()

async function extensionCommand(session: ManagedSession, method: "OpenCorvus.attachTab", tabId: number): Promise<{ targetId: string; tabId: number }>
async function extensionCommand(session: ManagedSession, method: "OpenCorvus.detachTab", tabId: number): Promise<void>
async function extensionCommand(
  session: ManagedSession,
  method: "OpenCorvus.attachTab" | "OpenCorvus.detachTab",
  tabId: number,
): Promise<{ targetId: string; tabId: number } | void> {
  const channel = await session.browser.newBrowserCDPSession() as ExtensionSession
  try {
    if (method === "OpenCorvus.attachTab") return await channel.send(method, { tabId })
    await channel.send(method, { tabId })
  } finally {
    await channel.detach().catch(() => {})
  }
}

// The relay holds the physical permit across all driver calls in one
// mutation. Closing the virtual client retires both waiters and holders.
async function withMutation<T>(
  session: ManagedSession,
  tabId: number | undefined,
  signal: AbortSignal,
  run: () => Promise<T>,
) {
  signal.throwIfAborted()
  if (session.mode !== "extension" || tabId === undefined) return run()
  const channel = await session.browser.newBrowserCDPSession() as ExtensionSession
  const id = randomUUID()
  try {
    await awaitWithAbort(channel.send("OpenCorvus.beginMutation", { tabId, id }), signal)
    signal.throwIfAborted()
    return await run()
  } finally {
    try {
      if (session.browser.isConnected()) await channel.send("OpenCorvus.endMutation", { id })
    } finally {
      await channel.detach().catch(logStderr)
    }
  }
}

export function runPageOperation<T>(
  session: ManagedSession,
  tab: ManagedTab,
  signal: AbortSignal,
  mutation: boolean,
  run: () => Promise<T>,
) {
  return tab.operations.run(async () => {
    signal.throwIfAborted()
    requireTab(session, tab.tabId)
    const execute = async () => {
      requireTab(session, tab.tabId)
      signal.throwIfAborted()
      const retired = Promise.withResolvers<never>()
      let settlement: Promise<void> | undefined
      // Preserve cooperative cancellation receipts. A request already past
      // the host deadline gets one turn to report its completed prefix.
      // A stuck evaluation loses its owned page or its borrowed connection,
      // never the user's physical tab. Keep the permit until retirement.
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancel = () => {
        timer = setTimeout(
          () => {
            settlement = (async () => {
              if (tab.ownsPage) {
                await tab.page.close()
                retireTab(session, tab, "operation_cancelled")
              } else {
                await closeSession(session, "operation_cancelled")
              }
              retired.reject(signal.reason)
            })().catch(async (error) => {
              // A failed page close cannot make the page reusable. Fence the
              // session and keep the cleanup handle available to its owner.
              try {
                await closeSession(session, "retirement_failed")
                retired.reject(signal.reason)
              } catch (cleanup) {
                retired.reject(new AggregateError([signal.reason, error, cleanup], "Page retirement failed"))
              }
            })
          },
          signal.reason instanceof BrowserUseError && signal.reason.code === "BROWSER_OPERATION_TIMEOUT"
            ? 0
            : BROWSER_RPC_TIMEOUT_MS,
        )
      }
      signal.addEventListener("abort", cancel, { once: true })
      try {
        return await Promise.race([run(), retired.promise])
      } catch (error) {
        if (settlement && signal.aborted && !(error instanceof AggregateError)) throw signal.reason
        throw error
      } finally {
        signal.removeEventListener("abort", cancel)
        clearTimeout(timer)
        await settlement
      }
    }
    return mutation ? withMutation(session, tab.browserTabId, signal, execute) : execute()
  }, signal)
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

function assertSessionUrlAllowed(policy: BrowserNetworkPolicy, rawUrl: string): void {
  const config = {
    ...DEFAULT_BROWSER_USE_CONFIG,
    allow_private_network: policy.allow_private_network,
    allowed_origins: policy.allowed_origins,
    blocked_origins: policy.blocked_origins,
  }
  const trustedLoopbackOrigins = policy.trusted_loopback_origins?.length
    ? new Set(policy.trusted_loopback_origins)
    : undefined
  assertBrowserUrlAllowed(rawUrl, config, { trustedLoopbackOrigins })
}

function assertSessionWebSocketAllowed(policy: BrowserNetworkPolicy, rawUrl: string): void {
  const config = {
    ...DEFAULT_BROWSER_USE_CONFIG,
    allow_private_network: policy.allow_private_network,
    allowed_origins: policy.allowed_origins,
    blocked_origins: policy.blocked_origins,
  }
  const trustedLoopbackOrigins = policy.trusted_loopback_origins?.length
    ? new Set(policy.trusted_loopback_origins)
    : undefined
  assertBrowserWebSocketAllowed(rawUrl, config, { trustedLoopbackOrigins })
}

async function installContextNetworkPolicy(
  target: BrowserContext | Page,
  policy: BrowserNetworkPolicy,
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
          assertSessionUrlAllowed(policy, url)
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
        assertSessionWebSocketAllowed(policy, ws.url())
      } catch {
        void ws.close({ code: 1008, reason: "Blocked by browser network policy" }).catch(() => {})
        return
      }
      ws.connectToServer()
    })
  }
}

async function installPageRedirectGuard(session: ManagedSession, tab: ManagedTab): Promise<void> {
  const policy = session.networkPolicy
  if (!policy || session.mode === "extension") return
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
            assertSessionUrlAllowed(policy, targetUrl)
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
  if (session.networkPolicy) {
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
      await installContextNetworkPolicy(child, session.networkPolicy).catch(() => {})
    }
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
    await withMutation(session, tabId, signal, async () => {
      await page.bringToFront()
      if (params.viewport) await realViewport(page, params.viewport)
    })
    signal.throwIfAborted()
    requireSession(session.ownerKey, session.sessionId)
    const tab = registerTab(session, page, params.viewport, false, undefined, tabId)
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

// Chromium scopes Emulation.setDeviceMetricsOverride to the owning CDP session
// and reverts it when that session detaches. Keep one emulation session per
// page while an override is active, and detach on reset or page close.
const emulationSessions = new WeakMap<Page, CDPSession>()

async function realViewport(page: Page, input: { reset: true } | { width: number; height: number }) {
  const existing = emulationSessions.get(page)
  const channel = existing ?? (await page.context().newCDPSession(page))
  if (!existing) {
    emulationSessions.set(page, channel)
    page.once("close", () => {
      if (emulationSessions.get(page) === channel) emulationSessions.delete(page)
      void channel.detach().catch(() => {})
    })
  }
  try {
    if ("reset" in input) await channel.send("Emulation.clearDeviceMetricsOverride")
    else await channel.send("Emulation.setDeviceMetricsOverride", { ...input, deviceScaleFactor: 0, mobile: false })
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
    if (emulationSessions.get(page) === channel) emulationSessions.delete(page)
    await channel.detach().catch(() => {})
    throw error
  } finally {
    if ("reset" in input) {
      if (emulationSessions.get(page) === channel) emulationSessions.delete(page)
      await channel.detach().catch(() => {})
    }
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
        text: message.text().slice(0, 8000),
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
        message: String(error.message ?? error).slice(0, 8000),
        stack: error.stack?.slice(0, 8000),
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

export function retireTab(session: ManagedSession, tab: ManagedTab, reason: string) {
  if (session.tabs.get(tab.tabId) !== tab) return
  invalidateSnapshot(tab)
  tab.navigation++
  removeListeners(tab)
  if (reason === "renderer_crashed" && session.tabs.size === 1) {
    // Leave the crashed page with the cleanup owner until release settles.
    void closeSession(session, reason).catch(logStderr)
  } else if (session.tabs.remove(tab) === "empty") {
    void closeSession(session, reason).catch(logStderr)
  } else if (reason === "renderer_crashed") {
    void releaseTab(session, tab)
      .catch(async (error) => {
        logStderr(String(error))
        await closeSession(session, "crash_cleanup_failed")
      })
      .catch(logStderr)
  }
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
  await session.tabs.settled(signal)
  const previous = session.tabs.revision
  const selected = await nativeSelection(session, signal)
  signal.throwIfAborted()
  const tab = selected ?? requireTab(session)
  const title = returning ? await tab.page.title() : undefined
  // Commit selection and reference invalidation together, after every
  // asynchronous operation that could race a new owner or a closed tab.
  signal.throwIfAborted()
  if (session.cleanup || sessionsById.get(session.sessionId) !== session)
    throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
  if (selected && session.tabs.revision === previous && session.tabs.get(selected.tabId) === selected) {
    session.tabs.select(selected)
  }
  if (!returning) return {}
  for (const page of session.tabs.values()) {
    page.dialogPolicy = { decision: "dismiss" }
    invalidateSnapshot(page)
  }
  return { selection: session.tabs.activeId === tab.tabId ? { url: tab.page.url(), title } : undefined }
}

function requireSession(ownerKey: string, sessionId: string, closing = false): ManagedSession {
  const session = sessionsById.get(sessionId)
  if (!session || session.ownerKey !== ownerKey || (session.cleanup && !closing)) {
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

function closeSession(session: ManagedSession, reason: string): Promise<void> {
  if (sessionsById.get(session.sessionId) !== session) return Promise.resolve()
  const cleanup = (session.cleanup ??= { reason, tabs: new Set(session.tabs.detachAll()) })
  if (cleanup.pending) return cleanup.pending
  cleanup.pending = Promise.resolve()
    .then(async () => {
      const failures: unknown[] = []
      session.disconnect?.()
      await stopScreencast(session).catch((error) => failures.push(error))
      for (const tab of cleanup.tabs) {
        invalidateSnapshot(tab)
        removeListeners(tab)
        try {
          if (!tab.page.isClosed() && session.browser.isConnected()) await releaseTab(session, tab)
          cleanup.tabs.delete(tab)
        } catch (error) {
          failures.push(error)
        }
      }
      // Keep the transport usable for retrying failed tab releases.
      if (failures.length) throw new AggregateError(failures, "Browser tab cleanup failed")
      await releaseOwnedBrowserResources(session)
      sessionsById.delete(session.sessionId)
      const bucket = ownerSessions.get(session.ownerKey)
      bucket?.delete(session.sessionId)
      if (bucket?.size === 0) ownerSessions.delete(session.ownerKey)
      writeMessage({
        type: "event",
        event: "session.closed",
        payload: { ownerKey: session.ownerKey, sessionId: session.sessionId, reason: cleanup.reason },
      })
    })
    .finally(() => {
      cleanup.pending = undefined
    })
  return cleanup.pending
}

export async function closeOwner(ownerKey: string) {
  const ids = [...(ownerSessions.get(ownerKey) ?? [])]
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const session = sessionsById.get(id)
      if (session) await closeSession(session, "owner_disposed")
    }),
  )
  const failed = results.flatMap((result, index) =>
    result.status === "rejected" ? [{ sessionId: ids[index], reason: String(result.reason) }] : [],
  )
  if (failed.length) throw new BrowserUseError("BROWSER_WORKER_ERROR", "Browser cleanup incomplete", { failed })
  return { disposed_sessions: ids.length }
}

async function releaseTab(session: ManagedSession, tab: ManagedTab) {
  if (tab.ownsPage) await tab.page.close()
  else if (tab.browserTabId) await extensionCommand(session, "OpenCorvus.detachTab", tab.browserTabId)
}

async function navigationHistory(session: ManagedSession, tab: ManagedTab) {
  const cast = session.screencast
  const shared = cast?.tab === tab ? cast.cdp : undefined
  let channel: CDPSession | undefined
  try {
    channel = shared ?? (await (tab.page as Page).context().newCDPSession(tab.page))
    const { currentIndex, entries } = await channel!.send("Page.getNavigationHistory")
    return { can_go_back: currentIndex > 0, can_go_forward: currentIndex + 1 < entries.length }
  } catch (error) {
    throw new BrowserUseError("BROWSER_ACTION_FAILED", "Browser navigation history unavailable.", {
      capability: "navigation_history",
      reason: String(error),
    })
  } finally {
    if (!shared) await channel?.detach().catch(() => {})
  }
}

async function tabList(session: ManagedSession, signal: AbortSignal) {
  return session.tabs.readCurrent(signal, async (selection_revision) => {
    const selected = requireTab(session)
    const pages = [...session.tabs.values()]
    const [tabs, viewport, history] = await Promise.all([
      Promise.all(
        pages.map(async (tab) => ({
          tab_id: tab.tabId,
          ...(tab.browserTabId && { browser_tab_id: tab.browserTabId }),
          ...(tab.openerTabId ? { opener_tab_id: tab.openerTabId } : {}),
          active: tab === selected,
          url: String(tab.page.url()),
          title: String(await tab.page.title().catch(() => "")),
          has_snapshot: Boolean(tab.latestSnapshotId),
        })),
      ),
      tabViewport(selected),
      navigationHistory(session, selected),
    ])
    signal.throwIfAborted()
    const active = tabs.find((tab) => tab.active)!
    return {
      session_id: session.sessionId,
      mode: session.mode,
      active_tab_id: selected.tabId,
      selection_revision,
      tabs,
      viewport,
      url: active.url,
      title: active.title,
      ...history,
    }
  })
}

export {
  requireSession,
  requireTab,
  syncSelection,
  closeSession,
  realIdentity,
  realViewport,
  registerTab,
  attachTabListeners,
  tabList,
  nativeSelection,
  registerPopup,
  attachRealTab,
  releaseTab,
  removeListeners,
  navigationHistory,
  assertSessionUrlAllowed,
  installContextNetworkPolicy,
  installPageRedirectGuard,
}
