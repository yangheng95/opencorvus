import { awaitWithAbort } from "../util/abort"
import z from "zod"
import type { ManagedSession, PlaywrightBrowser, PlaywrightContext, ManagedTab, BrowserNetworkPolicy } from "./worker-entry.model"
import { type BrowserSessionParams, BrowserSessionParamsSchema, type BrowserMode, BrowserUseError } from "./protocol"
import {
  realIdentity,
  realViewport,
  runPageOperation,
  requireSession,
  registerTab,
  attachTabListeners,
  requireTab,
  tabList,
  nativeSelection,
  registerPopup,
  closeSession,
  attachRealTab,
  releaseTab,
  removeListeners,
  assertSessionUrlAllowed,
  installContextNetworkPolicy,
  installPageRedirectGuard,
} from "./worker-entry.tabs"
import { configureTabViewport, acquireAttachedContext, BrowserTabs } from "./execution"
import { DEFAULT_VIEWPORT, sessionsById, ownerSessions } from "./worker-entry.registry"
import { BrowserRuntime } from "../browser/runtime/index"
import { ensureIsolatedBrowser } from "./worker-entry.launch"
import { randomUUID } from "node:crypto"
import { FifoPermitPool } from "../util/queue"
import { activateTab, tabViewport } from "./worker-entry.cast"
import type { Page } from "playwright-core"
import { logStderr } from "./worker-entry.wire"

const NetworkPolicySchema = z.object({
  allow_private_network: z.boolean(),
  allowed_origins: z.array(z.string()),
  blocked_origins: z.array(z.string()),
  trusted_loopback_origins: z.array(z.string()).optional(),
})

async function openTab(session: ManagedSession, params: BrowserSessionParams, signal: AbortSignal) {
  signal.throwIfAborted()
  if (params.url && session.networkPolicy) {
    assertSessionUrlAllowed(session.networkPolicy, params.url)
  }
  const page = await session.context.newPage()
  try {
    signal.throwIfAborted()
    if (!session.ownsContext && session.mode !== "extension" && session.networkPolicy) {
      await installContextNetworkPolicy(page, session.networkPolicy)
    }
    const real = session.mode === "extension"
    const browserTabId = real ? (await realIdentity(page)).tabId : undefined
    const requested = params.viewport ?? session.viewport
    const viewport = !session.ownsContext
      ? requested && (await realViewport(page, requested))
      : await configureTabViewport(page, {
          requested: params.action === "open" ? undefined : requested,
          required: true,
        })
    signal.throwIfAborted()
    requireSession(session.ownerKey, session.sessionId)
    const tab = registerTab(session, page, viewport, true, undefined, browserTabId)
    await installPageRedirectGuard(session, tab)
    signal.throwIfAborted()
    const url = params.url
    if (url)
      await runPageOperation(session, tab, signal, true, () =>
        page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000, signal }),
      )
    signal.throwIfAborted()
    requireTab(session, tab.tabId)
    return { ...(await tabList(session, signal)), tab_id: tab.tabId }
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
  const { _resolvedMode, _cdpEndpoint, _cdpHeaders, _headless, _networkPolicy, _trustedLoopbackOrigins, ...publicParams } = rawParams
  const params = BrowserSessionParamsSchema.parse(publicParams)
  const runtimeMode = (_resolvedMode as BrowserMode | undefined) ?? params.mode ?? "isolated"
  const cdpEndpoint = typeof _cdpEndpoint === "string" ? _cdpEndpoint : undefined
  const headlessOverride = typeof _headless === "boolean" ? _headless : undefined
  const parsedPolicy = _networkPolicy !== undefined ? NetworkPolicySchema.safeParse(_networkPolicy) : undefined
  const networkPolicy: BrowserNetworkPolicy | undefined = parsedPolicy?.success ? parsedPolicy.data : undefined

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
      if (!cdpEndpoint || !_cdpHeaders)
        throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Missing extension connection.")
      try {
        connection = await BrowserRuntime.connectPlaywrightBrowserOverCdpInNodeProcess({
          endpointURL: cdpEndpoint,
          headers: _cdpHeaders as Record<string, string>,
          target: "extension",
          timeoutMs: 30_000,
        })
      } catch {
        throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Could not connect to OpenCorvus Real Browser.")
      }
      browser = connection.browser
      try {
        context = browser.contexts()[0]
        if (!context || !browser.isConnected())
          throw new BrowserUseError("BROWSER_ATTACH_FAILED", "The paired browser context is unavailable.")
      } catch (error) {
        await connection.disposeTransport()
        throw error
      }
    } else {
      if (runtimeMode === "remote_debugging") {
        try {
          connection = await BrowserRuntime.connectPlaywrightBrowserToNativeRemoteDebuggingInNodeProcess({
            timeoutMs: 45_000,
            signal,
          })
        } catch (error) {
          throw new BrowserUseError("BROWSER_ATTACH_FAILED", error instanceof Error ? error.message : String(error), {
            mode: "remote_debugging",
          })
        }
      } else if (runtimeMode === "attached_chrome") {
        try {
          connection = await BrowserRuntime.connectPlaywrightBrowserToChromeChannelInNodeProcess()
        } catch (error) {
          throw new BrowserUseError("BROWSER_ATTACH_FAILED", error instanceof Error ? error.message : String(error), {
            mode: "attached_chrome",
          })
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
          throw new BrowserUseError("BROWSER_ATTACH_FAILED", error instanceof Error ? error.message : String(error), {
            mode: "cdp_endpoint",
            cdpEndpoint,
          })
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
      networkPolicy,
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
    const disconnected = () => void closeSession(session, "browser_disconnected").catch(logStderr)
    browser.once("disconnected", disconnected)
    session.disconnect = () => browser.off("disconnected", disconnected)

    try {
      if (ownsContext && networkPolicy) {
        await installContextNetworkPolicy(context, networkPolicy)
      }
      if (runtimeMode === "extension") {
        const popup = (page: Page) => {
          void registerPopup(session, page).catch((error) => {
            if (!page.isClosed()) logStderr(String(error))
          })
        }
        context.on("page", popup)
        session.disconnect = () => {
          browser.off("disconnected", disconnected)
          context.off("page", popup)
        }
        if (params.browser_tab_id) return { ...(await attachRealTab(session, params, signal)), live_view_ready: true }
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
  const session = requireSession(ownerKey, sessionId, params.action === "close")
  if (session.cleanup) {
    await closeSession(session, session.cleanup.reason)
    return { session_id: sessionId, closed: true }
  }

  if (params.action === "tabs" || params.action === "status") {
    return tabList(session, signal)
  }

  if (params.action === "new_tab") {
    if (session.networkPolicy && Array.isArray(_trustedLoopbackOrigins)) {
      const merged = new Set(session.networkPolicy.trusted_loopback_origins ?? [])
      for (const origin of _trustedLoopbackOrigins) {
        if (typeof origin === "string" && origin.trim()) merged.add(origin)
      }
      session.networkPolicy.trusted_loopback_origins = [...merged]
    }
    return openTab(session, params, signal)
  }

  if (params.action === "attach_tab") {
    return session.attachment.run(() => attachRealTab(session, params, signal), signal)
  }

  if (params.action === "select") {
    const tab = requireTab(session, params.tab_id)
    await runPageOperation(session, tab, signal, true, () => tab.page.bringToFront())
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
      const cookies: Parameters<PlaywrightContext["addCookies"]>[0] =
        importedCookies.parse(params.storage_state?.cookies ?? [])
      if (cookies.length > 0) await session.context.addCookies(cookies)
      return { session_id: session.sessionId, imported_cookies: cookies.length }
    }
    throw new BrowserUseError("BROWSER_ACTION_FAILED", "storage action requires storage_op: export | import.")
  }

  // Resolve explicit identity even for the last tab. Retrying a stale close must
  // not turn a targeted close into a close of the entire remaining session, and
  // a concurrent popup arriving while closing this tab must survive.
  const target = params.tab_id ? requireTab(session, params.tab_id) : undefined
  if (target) {
    const viewport = await awaitWithAbort(tabViewport(target).catch(() => undefined), signal)
    removeListeners(target)
    try {
      await releaseTab(session, target)
    } catch (error) {
      if (!target.page.isClosed()) attachTabListeners(session, target)
      throw error
    }
    const removal = session.tabs.remove(target)
    if (removal !== "empty" && session.tabs.size > 0) {
      return { ...(await tabList(session, signal)), closed_tab_id: target.tabId, remaining_tabs: session.tabs.size }
    }
    await closeSession(session, "closed_by_tool")
    return {
      session_id: session.sessionId,
      closed: true,
      closed_tab_id: target.tabId,
      tabs: [],
      viewport,
    }
  }
  await closeSession(session, "closed_by_tool")
  return {
    session_id: session.sessionId,
    closed: true,
  }
}

export { handleSession }


const importedCookies = z.array(z.object({
  name: z.string(), value: z.string(), url: z.string().optional(),
  domain: z.string().optional(), path: z.string().optional(),
  expires: z.number().optional(), httpOnly: z.boolean().optional(), secure: z.boolean().optional(),
  sameSite: z.enum(["Strict", "Lax", "None"]).optional(), partitionKey: z.string().optional(),
}).refine(cookie => Boolean(cookie.url || (cookie.domain && cookie.path)), "Cookie needs a URL or domain and path"))
