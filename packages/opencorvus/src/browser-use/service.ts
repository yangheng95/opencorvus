import { assertBrowserDownloadDirAllowed, assertBrowserUploadFileAllowed, snapshotScope, ownerKeyForSession, browserStatus, availableTabs, browserEnvironment, resolveBrowserConfig, persistScreenshot, operatorOrigins, PageReceipt, HistoryReceipt, ViewportReceipt, TabsReceipt, ScreenshotReceipt, pageInfo, historyInfo } from "./browser-receipts"
import path from "node:path"
import { z } from "zod"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { builtinGuidance } from "@/skill/builtin-guidance"
import { BrowserActParamsSchema, BrowserEvalParamsSchema, BrowserObserveParamsSchema, BrowserOperatorOpen, BrowserOperatorInput, BrowserOperatorNewTab, BrowserOperatorAttachTab, BrowserOperatorViewport, BrowserOperatorScreenshot, BrowserDevToolsInput, BrowserDevToolsClearInput, BrowserOperatorEvalInput, BrowserInspectElementInput, BrowserDevToolsSnapshot, BrowserDevToolsCleared, BrowserOperatorEvalResult, BrowserInspectResult, BrowserSelectorProbeSchema, BrowserSessionParamsSchema, BrowserSnapshotObservationSchema, BrowserTextObservationSchema, BrowserUseError, browserCancellation, normalizeBrowserError, resolveBrowserConnection, type BrowserActParams, type BrowserEvalParams, type BrowserObserveParams, type BrowserSessionParams, type BrowserUseConfig } from "./protocol"
import { BrowserExtensionRelay } from "./extension-relay"
import { assertBrowserUrlAllowed, isSelfServerTarget, normalizeOrigin, wrapUntrustedWebContent } from "./security"
import { BrowserRuntimeHost, type BrowserOwnershipState } from "./runtime-host"
import { BrowserScreenshotMaterialized } from "./screenshot"
import { tryServerUrl } from "@/server/runtime-url"

function selfControlPlaneOrigin(): string | undefined {
  return tryServerUrl()?.origin
}

interface BrowserToolExecutionResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Array<{
    type: "file"
    mime: string
    filename?: string
    url: string
  }>
}

export { resolveBrowserConfig }

export class BrowserUseService {
  // Opens have no browser session ID until the worker returns. Keep them
  // cancellable by their owning conversation during startup and navigation.
  private readonly opening = new Map<AbortController, string>()

  constructor(readonly host: BrowserRuntimeHost = new BrowserRuntimeHost()) {}

  private generation = 0

  private networkPolicyData(config: BrowserUseConfig, trusted?: ReadonlySet<string>) {
    const selfOrigin = selfControlPlaneOrigin()
    const trustedLoopback = [...(trusted ?? [])].filter((origin) => {
      if (!selfOrigin) return true
      try {
        return !isSelfServerTarget(new URL(origin), selfOrigin)
      } catch {
        return false
      }
    })
    return {
      allow_private_network: config.allow_private_network,
      allowed_origins: config.allowed_origins,
      blocked_origins: config.blocked_origins,
      trusted_loopback_origins: trustedLoopback,
      ...(selfOrigin ? { self_origin: selfOrigin } : {}),
    }
  }

  private mergedTrustedOrigins(sessionId?: string, extra?: ReadonlySet<string>): ReadonlySet<string> | undefined {
    const persisted = sessionId ? this.host.getTrustedLoopbackOrigins?.(sessionId) : undefined
    if (!persisted?.size) return extra
    if (!extra?.size) return persisted
    return new Set([...persisted, ...extra])
  }

  private policy(config: BrowserUseConfig, trusted?: ReadonlySet<string>) {
    return {
      _networkGeneration: ++this.generation,
      _networkPolicy: this.networkPolicyData(config, trusted),
    }
  }

  private assertEnabled(config: BrowserUseConfig): void {
    if (!config.enabled) {
      throw new BrowserUseError("BROWSER_DISABLED", "Built-in Browser Use is disabled by config.browser.enabled.")
    }
  }

  async session(
    ownerSessionID: string,
    input: BrowserSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string> },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserSessionParamsSchema.parse(input)
    if (params.action !== "open") return this.executeSession(ownerSessionID, params, options)
    const reused = await this.reuseOpenSession(ownerSessionID, params, options)
    const { result, resolvedMode } = reused ?? await this.openSession(ownerSessionID, params, options)
    const guidance = builtinGuidance("browser-use")
    const tabId = typeof result.tab_id === "string"
      ? result.tab_id
      : typeof result.active_tab_id === "string"
        ? result.active_tab_id
        : undefined
    const payload = {
      ...result,
      ...(tabId ? { tab_id: tabId } : {}),
      mode: resolvedMode,
      live_view_ready: true,
      ...(reused ? { reused: true } : {}),
      guidance,
    }
    return {
      title: reused ? `Browser session reused (${resolvedMode})` : `Browser session opened (${resolvedMode})`,
      output: JSON.stringify(payload, null, 2),
      metadata: {
        browser: {
          sessionId: result.session_id,
          tabId,
          mode: resolvedMode,
          url: result.url,
          liveViewReady: true,
          ...(reused ? { reused: true } : {}),
        },
      },
    }
  }

  private async reuseOpenSession(
    ownerSessionID: string,
    params: BrowserSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string> },
  ): Promise<{ result: Record<string, unknown>; resolvedMode: BrowserUseConfig["mode"] } | undefined> {
    const config = await resolveBrowserConfig(options?.config)
    options?.signal?.throwIfAborted()
    this.assertEnabled(config)
    const resolvedMode = params.mode ?? config.mode
    const existing = this.host
      .listSessionsForConversation(ownerSessionID)
      .find((state) => state.mode === resolvedMode && state.ownership === "agent")
    if (!existing) return undefined

    const write = params.browser_tab_id !== undefined || Boolean(params.url) || Boolean(params.viewport)
    const signal = this.host.bindSession(existing.sessionId, ownerSessionID, write, options?.signal)
    const trusted = this.mergedTrustedOrigins(existing.sessionId, options?.trustedLoopbackOrigins)
    const ownerKey = ownerKeyForSession(ownerSessionID)
    const updateLate = async (late: Record<string, unknown>) => {
      if (late.session_id !== existing.sessionId || this.host.getOwnership(existing.sessionId)?.ownerSessionID !== ownerSessionID) return
      if (late.closed === true) return this.host.unregisterSessionOwnership(existing.sessionId)
      this.host.updateSessionMetadata(existing.sessionId, {
        url: typeof late.url === "string" ? late.url : undefined,
        title: typeof late.title === "string" ? late.title : undefined,
      }, typeof late.selection_revision === "number" ? late.selection_revision : undefined)
    }

    if (params.browser_tab_id !== undefined) {
      const policy = this.policy(config, trusted)
      this.assertAttach(existing.sessionId, params.browser_tab_id, { ...config, ...policy._networkPolicy })
      const result = await this.host.request(
        ownerKey,
        "session",
        { action: "attach_tab", session_id: existing.sessionId, browser_tab_id: params.browser_tab_id, ...policy },
        signal,
        undefined,
        updateLate,
      )
      if (!signal.aborted) {
        this.host.updateSessionMetadata(existing.sessionId, {
          url: typeof result.url === "string" ? result.url : undefined,
          title: typeof result.title === "string" ? result.title : undefined,
        }, typeof result.selection_revision === "number" ? result.selection_revision : undefined)
      }
      return { result, resolvedMode }
    }

    if (params.url) {
      const policy = this.policy(config, trusted)
      assertBrowserUrlAllowed(params.url, { ...config, ...policy._networkPolicy })
      if (options?.trustedLoopbackOrigins?.size) {
        this.host.recordTrustedLoopbackOrigins?.(existing.sessionId, policy._networkPolicy.trusted_loopback_origins)
      }
      const result = await this.host.request(
        ownerKey,
        "session",
        {
          action: "new_tab",
          session_id: existing.sessionId,
          url: params.url,
          ...(params.viewport ? { viewport: params.viewport } : {}),
          ...policy,
        },
        signal,
        undefined,
        updateLate,
      )
      if (!signal.aborted) {
        this.host.updateSessionMetadata(existing.sessionId, {
          url: typeof result.url === "string" ? result.url : undefined,
          title: typeof result.title === "string" ? result.title : undefined,
        }, typeof result.selection_revision === "number" ? result.selection_revision : undefined)
      }
      return { result, resolvedMode }
    }

    if (params.viewport) {
      await this.host.request(
        ownerKey,
        "set_viewport",
        { session_id: existing.sessionId, viewport: params.viewport, ...this.policy(config, trusted) },
        signal,
      )
    }
    const result = await this.host.request(
      ownerKey,
      "session",
      { action: "tabs", session_id: existing.sessionId, ...this.policy(config, trusted) },
      signal,
    )
    return { result, resolvedMode }
  }

  private async openSession(
    ownerSessionID: string,
    params: BrowserSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string>
      headless?: boolean; ownership?: BrowserOwnershipState["ownership"] },
  ) {
    const controller = new AbortController()
    this.opening.set(controller, ownerSessionID)
    const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
    try {
      const config = await resolveBrowserConfig(options?.config)
      signal.throwIfAborted()
      this.assertEnabled(config)
      const ownerKey = ownerKeyForSession(ownerSessionID)
      const resolvedMode = params.mode ?? config.mode
      const policy = this.policy(config, options?.trustedLoopbackOrigins)
      let browserTabId = params.browser_tab_id
      if (browserTabId !== undefined) {
        if (resolvedMode !== "extension") throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Real tabs require extension mode.")
        BrowserExtensionRelay.assertTab(browserTabId, policy._networkPolicy)
      } else if (resolvedMode === "extension" && !params.url) {
        browserTabId = availableTabs({ ...config, ...policy._networkPolicy }).tabs.find(tab => !tab.discarded)?.id
      }
      const ticket = resolvedMode === "extension" ? BrowserExtensionRelay.connect(policy._networkPolicy) : undefined
      let result: Record<string, unknown>
      try {
        const connection = resolveBrowserConnection({
          mode: resolvedMode,
          cdp_endpoint: ticket?.endpoint ?? config.cdp_endpoint,
        })
        if (params.url && !browserTabId) assertBrowserUrlAllowed(params.url, { ...config, ...policy._networkPolicy })
        result = await this.host.request(ownerKey, "session", {
          ...params, browser_tab_id: browserTabId, _resolvedMode: connection.mode, _headless: options?.headless ?? config.headless,
          _cdpEndpoint: connection.cdp_endpoint, _cdpHeaders: ticket?.headers,
          ...policy,
        }, signal, undefined, async (late) => {
          if (typeof late.session_id !== "string" || this.host.getOwnership(late.session_id)) return
          await this.host.request(ownerKey, "session", { action: "close", session_id: late.session_id })
        })
      } finally {
        ticket?.revoke()
      }
      if (typeof result.session_id !== "string") throw new BrowserUseError("BROWSER_WORKER_ERROR", "Missing browser session ID.")
      if (signal.aborted) {
        await this.host.request(ownerKey, "session", { action: "close", session_id: result.session_id })
        signal.throwIfAborted()
      }
      this.host.registerSessionOwnership(
        result.session_id,
        ownerSessionID,
        ownerKey,
        {
          mode: resolvedMode,
          url: typeof result.url === "string" ? result.url : undefined,
          title: typeof result.title === "string" ? result.title : undefined,
        },
        options?.ownership,
        ticket?.updatePolicy,
        policy._networkPolicy.trusted_loopback_origins,
      )
      return { result, resolvedMode }
    } finally {
      this.opening.delete(controller)
    }
  }

  private async executeSession(
    ownerSessionID: string,
    params: BrowserSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string> },
  ): Promise<BrowserToolExecutionResult> {
    const write = params.action === "close" || params.action === "select" || params.action === "new_tab" || params.action === "attach_tab" ||
      (params.action === "storage" && params.storage_op === "import")
    let signal = write || (params.session_id && params.action !== "open" && params.action !== "status")
      ? this.host.bindSession(params.session_id ?? "", ownerSessionID, write, options?.signal)
      : options?.signal
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const trusted = this.mergedTrustedOrigins(params.session_id, options?.trustedLoopbackOrigins)
    const policy = this.policy(config, trusted)
    const effective = { ...config, ...policy._networkPolicy }
    if (params.action === "attach_tab") this.assertAttach(params.session_id!, params.browser_tab_id, effective)
    if (params.action === "new_tab" && params.url) {
      assertBrowserUrlAllowed(params.url, effective)
      if (params.session_id && options?.trustedLoopbackOrigins?.size) {
        this.host.recordTrustedLoopbackOrigins?.(params.session_id, policy._networkPolicy.trusted_loopback_origins)
      }
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)

    if (params.action === "status") {
      if (params.session_id) {
        const existing = this.host.getOwnership(params.session_id)
        if (!existing || existing.ownerSessionID !== ownerSessionID) {
          const payload = { found: false, session_id: params.session_id, sessions: [] }
          return {
            title: "Browser session status",
            output: JSON.stringify(payload, null, 2),
            metadata: { browser: { sessionId: params.session_id, action: "status", found: false } },
          }
        }
        signal = this.host.bindSession(params.session_id, ownerSessionID, false, options?.signal)
      } else {
        const sessions = this.host.listSessionsForConversation(ownerSessionID).map(browserStatus)
        return {
          title: "Browser session status",
          output: JSON.stringify({ sessions, ...await browserEnvironment(effective) }, null, 2),
          metadata: { browser: { action: "status", count: sessions.length } },
        }
      }
    }

    const lifecycle = ["close", "new_tab", "attach_tab", "select"].includes(params.action)
    let result = await this.host.request(
      ownerKey,
      "session",
      { ...params, ...policy },
      signal,
      undefined,
      lifecycle
        ? async (late) => {
            const id = params.session_id
            if (!id || late.session_id !== id || this.host.getOwnership(id)?.ownerSessionID !== ownerSessionID) return
            if (late.closed === true) return this.host.unregisterSessionOwnership(id)
            this.host.updateSessionMetadata(id, {
              url: typeof late.url === "string" ? late.url : undefined,
              title: typeof late.title === "string" ? late.title : undefined,
            }, typeof late.selection_revision === "number" ? late.selection_revision : undefined)
          }
        : undefined,
    )

    if (params.action === "status" && params.session_id) {
      // Title reads can cross a takeover or a return. Pair the tabs only
      // with live ownership from the same control period.
      signal?.throwIfAborted()
      const state = this.host.getOwnership(params.session_id)
      if (!state || state.ownerSessionID !== ownerSessionID) throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
      result = { ...result, ...browserStatus(state) }
    }
    if (params.action === "close" && params.session_id && result.closed === true) {
      this.host.unregisterSessionOwnership(params.session_id)
    }
    if (!signal?.aborted && params.session_id && (params.action === "new_tab" || params.action === "attach_tab" || params.action === "select" || result.closed_tab_id)) {
      this.host.updateSessionMetadata(params.session_id, {
        url: typeof result.url === "string" ? result.url : undefined,
        title: typeof result.title === "string" ? result.title : undefined,
      }, typeof result.selection_revision === "number" ? result.selection_revision : undefined)
    }

    return {
      title: `Browser session ${params.action}`,
      output: JSON.stringify(result, null, 2),
      metadata: {
        browser: {
          sessionId: result.session_id ?? params.session_id,
          action: params.action,
          ...(result.closed === true ? { closed: true } : {}),
          ...(typeof result.closed_tab_id === "string" ? { closedTabId: result.closed_tab_id } : {}),
        },
      },
    }
  }

  private operatorTabsResult(raw: Record<string, unknown>, owner: string) {
    const result = TabsReceipt.parse(raw)
    const state = this.getOwnership(result.session_id, owner)
    return {
      sessionId: result.session_id, tabId: result.active_tab_id, ownership: state.ownership, mode: result.mode,
      viewport: result.viewport, ...historyInfo(result),
      tabs: result.tabs.map(({ tab_id, ...tab }) => ({ tabId: tab_id, ...tab })),
    }
  }

  async operatorOpen(ownerSessionID: string, input: z.infer<typeof BrowserOperatorOpen>, signal?: AbortSignal) {
    const { headless, ownership = "human", mode = "isolated", url, viewport, browserTabId } = BrowserOperatorOpen.parse(input)
    const { result } = await this.openSession(ownerSessionID, { action: "open", mode, url, viewport, browser_tab_id: browserTabId }, {
      headless, ownership, signal, trustedLoopbackOrigins: operatorOrigins(url),
    })
    return this.operatorTabsResult(result, ownerSessionID)
  }

  private assertAttach(id: string, tabId: unknown, config: BrowserUseConfig) {
    if (this.host.getOwnership(id)?.mode !== "extension")
      throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Real tabs require extension mode.")
    if (typeof tabId !== "number") throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", "attach_tab requires browser_tab_id.")
    BrowserExtensionRelay.assertTab(tabId, config)
  }

  private async operatorRequest(
    id: string, owner: string, requestSignal: AbortSignal | undefined, method: "session" | "operator_input" | "set_viewport" | "capture_screenshot"
      | "devtools_snapshot" | "devtools_clear" | "operator_eval" | "inspect_element",
    params: Record<string, unknown>, url?: string,
  ) {
    requestSignal?.throwIfAborted()
    const config = await resolveBrowserConfig()
    const { ownerKey: key, state } = this.host.operatorSession(id, owner)
    this.assertEnabled(config)
    if (params.action === "attach_tab") this.assertAttach(id, params.browser_tab_id, config)
    const requestOrigins = operatorOrigins(url)
    const trustedOrigins = this.mergedTrustedOrigins(id, requestOrigins)
    const effectiveNetworkPolicy = this.networkPolicyData(config, trustedOrigins)
    if (url) assertBrowserUrlAllowed(url, { ...config, ...effectiveNetworkPolicy })
    const write = method === "operator_input" || method === "set_viewport" || method === "operator_eval" ||
      (method === "session" && params.action !== "tabs")
    requestSignal?.throwIfAborted()
    if (write && typeof params.tab_id === "string" && params.tab_id.length > 0) {
      const checkSignal = this.host.bindSession(id, owner, false, requestSignal)
      const tabState = await this.host.request(
        key,
        "session",
        { session_id: id, action: "tabs", ...this.policy(config, trustedOrigins) },
        checkSignal,
      )
      const tabs = Array.isArray(tabState.tabs) ? tabState.tabs : []
      const exists = tabs.some(
        (entry) => typeof entry === "object" && entry !== null && (entry as { tab_id?: unknown }).tab_id === params.tab_id,
      )
      if (!exists) {
        throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", `Browser tab ${JSON.stringify(params.tab_id)} is not available.`, {
          sessionId: id,
          tabId: params.tab_id,
        })
      }
    }
    if (write && state.ownership === "agent") await this.takeover(id, owner)
    // Persist newly authorized operator loopback origins for this browser session
    // only after URL policy validation and tab existence checks have succeeded,
    // so history commands (back/forward/reload) and in-session actions retain
    // verified local access while still re-checking blocked/allowed/control-plane
    // policy on every request.
    if (requestOrigins?.size) {
      this.host.recordTrustedLoopbackOrigins?.(id, effectiveNetworkPolicy.trusted_loopback_origins)
    }
    // Bind to the human control period after takeover. Agent write checks
    // remain exclusive to the agent tool entry points.
    // Allocate a fresh monotonic network policy generation at dispatch time so
    // the tab check above and any interleaved reads never collide with this write.
    const signal = this.host.bindSession(id, owner, false, requestSignal)
    const requestParams = { session_id: id, ...params, ...this.policy(config, trustedOrigins) }
    const raw = await this.host.request(key, method, requestParams, signal)
    if (raw.closed === true) this.host.unregisterSessionOwnership(id)
    else signal.throwIfAborted()
    return { raw, signal }
  }

  async operatorClose(id: string, owner: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "close" })
    return { sessionId: id, closed: z.literal(true).parse(raw.closed) }
  }

  async operatorDevTools(id: string, tabId: string | undefined, owner: string, requestSignal?: AbortSignal) {
    const input = BrowserDevToolsInput.parse({ tabId })
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "devtools_snapshot", { tab_id: input.tabId })
    return BrowserDevToolsSnapshot.parse({
      ...pageInfo(PageReceipt.parse(raw)), console: raw.console, pageErrors: raw.page_errors, network: raw.network, perf: raw.perf,
    })
  }

  async operatorDevToolsClear(id: string, input: z.infer<typeof BrowserDevToolsClearInput>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, scope } = BrowserDevToolsClearInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "devtools_clear", { tab_id: tabId, scope })
    return BrowserDevToolsCleared.parse({ sessionId: raw.session_id, tabId: raw.tab_id, cleared: raw.cleared })
  }

  async operatorInspect(id: string, input: z.infer<typeof BrowserInspectElementInput>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, ...target } = BrowserInspectElementInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "inspect_element", { tab_id: tabId, ...target })
    return BrowserInspectResult.parse({ ...pageInfo(PageReceipt.parse(raw)), found: raw.found, element: raw.element })
  }

  async operatorEval(id: string, input: z.infer<typeof BrowserOperatorEvalInput>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, expression } = BrowserOperatorEvalInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "operator_eval", { tab_id: tabId, expression })
    const { session_id, tab_id, ...result } = raw
    return BrowserOperatorEvalResult.parse({ ...result, sessionId: session_id, tabId: tab_id, ownership: "human" })
  }

  async operatorTabs(id: string, owner: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "tabs" })
    return this.operatorTabsResult(raw, owner)
  }

  async operatorNewTab(id: string, input: z.infer<typeof BrowserOperatorNewTab>, owner: string, requestSignal?: AbortSignal) {
    const { url } = BrowserOperatorNewTab.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "new_tab", url }, url)
    return this.operatorTabsResult(raw, owner)
  }

  async operatorAttachTab(id: string, input: z.infer<typeof BrowserOperatorAttachTab>, owner: string, requestSignal?: AbortSignal) {
    const { browserTabId } = BrowserOperatorAttachTab.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "attach_tab", browser_tab_id: browserTabId })
    return this.operatorTabsResult(raw, owner)
  }

  async operatorSelectTab(id: string, tabId: string, owner: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "select", tab_id: tabId })
    return this.operatorTabsResult(raw, owner)
  }

  async operatorCloseTab(id: string, tabId: string, owner: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "close", tab_id: z.string().min(1).parse(tabId) })
    if (raw.closed === true) return { sessionId: id, closed: true as const, tabs: [], viewport: ViewportReceipt.parse(raw.viewport) }
    return this.operatorTabsResult(raw, owner)
  }

  async operatorInput(id: string, input: z.infer<typeof BrowserOperatorInput>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, action } = BrowserOperatorInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "operator_input", { tab_id: tabId, action },
      action.kind === "navigate" ? action.url : undefined)
    return { ...pageInfo(PageReceipt.parse(raw)), ...historyInfo(HistoryReceipt.parse(raw)), ownership: "human" as const }
  }

  async operatorViewport(id: string, input: z.infer<typeof BrowserOperatorViewport>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, ...viewport } = BrowserOperatorViewport.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "set_viewport", { tab_id: tabId, viewport })
    return { ...pageInfo(PageReceipt.parse(raw)), viewport: ViewportReceipt.parse(raw.viewport), ownership: "human" as const }
  }

  async operatorScreenshot(id: string, input: z.infer<typeof BrowserOperatorScreenshot>, owner: string, requestSignal?: AbortSignal) {
    const { tabId, fullPage } = BrowserOperatorScreenshot.parse(input)
    const { raw, signal } = await this.operatorRequest(id, owner, requestSignal, "capture_screenshot", { tab_id: tabId, fullPage })
    const shot = ScreenshotReceipt.parse(raw)
    const { attachmentUrl, sha, mime, filename, width, height, url, title } =
      await persistScreenshot(shot, signal, shot.title, fullPage)
    signal.throwIfAborted()
    return { sessionId: id, tabId: shot.tab_id, attachmentUrl, sha, mime, filename, width, height, url, title, dataBase64: shot.dataBase64 }
  }

  async observe(
    ownerSessionID: string,
    input: BrowserObserveParams,
    options?: { config?: Config.Info; sourceToolPartID?: string; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string> },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserObserveParamsSchema.parse(input)
    const signal = this.host.bindSession(params.session_id, ownerSessionID, false, options?.signal)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const trusted = this.mergedTrustedOrigins(params.session_id, options?.trustedLoopbackOrigins)
    const raw = await this.host.request(ownerKey, "observe", { ...params, ...this.policy(config, trusted) }, signal)
    signal.throwIfAborted()

    const url = typeof raw.url === "string" ? raw.url : "about:blank"
    const origin = typeof raw.origin === "string" ? raw.origin : normalizeOrigin(url)

    if (params.screenshot && (!raw.screenshot || typeof raw.screenshot !== "object")) {
      throw new BrowserUseError("BROWSER_WORKER_ERROR", "Browser observation omitted the requested screenshot.", {
        session_id: params.session_id, tab_id: raw.tab_id, mode: params.mode,
      })
    }

    const reading = params.mode === "text" ? BrowserTextObservationSchema.safeParse(raw)
      : params.mode === "snapshot" ? BrowserSnapshotObservationSchema.safeParse(raw)
      : undefined
    const probe = params.selector && reading ? BrowserSelectorProbeSchema.safeParse(raw.selector_probe) : undefined
    if ((reading && !reading.success) || (probe && !probe.success)) {
      throw new BrowserUseError("BROWSER_WORKER_ERROR", `Invalid ${params.mode} observation receipt.`, {
        session_id: params.session_id, tab_id: raw.tab_id, mode: params.mode,
      })
    }
    const observation = reading?.data && "text_status" in reading.data ? reading.data : undefined
    const snapshot = reading?.data && "snapshot_status" in reading.data ? reading.data : undefined
    const captured = snapshot?.snapshot_status === "captured" ? snapshot : undefined

    // Only the selected page owns browser metadata. The observed frame URL stays in the receipt.
    const revision = typeof raw.selection_revision === "number" ? raw.selection_revision : undefined
    if (raw.active === true && typeof raw.top_level_url === "string") {
      this.host.updateSessionMetadata(params.session_id, {
        url: raw.top_level_url,
        ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      }, revision)
    }
    let materializedScreenshot: BrowserScreenshotMaterialized | undefined
    if (raw.screenshot && typeof raw.screenshot === "object") {
      materializedScreenshot = await persistScreenshot(raw.screenshot, signal, raw.title)
    }
    signal.throwIfAborted()
    if (raw.active === true && this.host.getOwnership(params.session_id)?.freshObservationRequired) {
      this.host.updateSessionMetadata(params.session_id, { freshObservationRequired: false }, revision)
    }

    const header = {
      session_id: raw.session_id,
      tab_id: raw.tab_id,
      ...(snapshot ? { snapshot_status: snapshot.snapshot_status } : {}),
      ...(probe?.data ? { selector_probe: probe.data } : {}),
      ...(captured ? {
        snapshot_id: captured.snapshot_id,
        snapshot_kind: captured.snapshot_kind,
        snapshot_scope: snapshotScope(params),
      } : {}),
      url,
      title: raw.title,
      origin,
      provenance: { untrusted_surface: "web", origin },
      ...(observation ? { text_status: observation.text_status } : {}),
      ...(observation?.text_status === "read" ? { truncated: observation.truncated } : {}),
      ...(captured && raw.stats ? { stats: raw.stats } : {}),
      ...(raw.diagnostics_summary ? { diagnostics_summary: raw.diagnostics_summary } : {}),
      ...(materializedScreenshot
        ? {
            screenshot: {
              attachmentUrl: materializedScreenshot.attachmentUrl,
              sha: materializedScreenshot.sha,
              captureId: materializedScreenshot.captureId,
              navigation: materializedScreenshot.navigation,
              durationMs: materializedScreenshot.durationMs,
              geometry: materializedScreenshot.geometry,
              width: materializedScreenshot.width,
              height: materializedScreenshot.height,
            },
          }
        : {}),
      ...(materializedScreenshot && options?.sourceToolPartID
        ? {
            browser_screenshot_source: {
              sourceToolPartID: options.sourceToolPartID,
              url: materializedScreenshot.url,
              screenshot: materializedScreenshot,
            },
          }
        : {}),
    }

    let untrustedBody = ""
    if (captured) {
      untrustedBody = wrapUntrustedWebContent({ origin, url, kind: `aria_${captured.snapshot_kind}`, body: captured.aria })
    } else if (observation?.text_status === "read") {
      untrustedBody = wrapUntrustedWebContent({ origin, url, kind: "text", body: observation.text })
    } else if (params.mode === "webmcp") {
      untrustedBody = wrapUntrustedWebContent({
        origin,
        url,
        kind: "webmcp_manifest",
        body: JSON.stringify({ webmcp_available: raw.webmcp_available, tools: raw.tools }, null, 2),
      })
    } else if (params.mode === "diagnostics") {
      untrustedBody = wrapUntrustedWebContent({
        origin,
        url,
        kind: "diagnostics",
        body: JSON.stringify({ diagnostics: raw.diagnostics, dialogs: raw.dialogs, downloads: raw.downloads }, null, 2),
      })
    } else if (params.mode === "perf") {
      untrustedBody = JSON.stringify({ perf: raw.perf }, null, 2)
    }

    const output = untrustedBody ? `${JSON.stringify(header, null, 2)}\n\n${untrustedBody}` : JSON.stringify(header, null, 2)
    return {
      title: `Browser observe (${params.mode})`,
      output,
      ...(materializedScreenshot
        ? {
            attachments: [
              {
                type: "file",
                mime: materializedScreenshot.mime,
                filename: materializedScreenshot.filename,
                url: materializedScreenshot.attachmentUrl,
              },
            ],
          }
        : {}),
      metadata: {
        browser: {
          sessionId: raw.session_id,
          tabId: raw.tab_id,
          snapshotId: captured?.snapshot_id,
          ...(snapshot ? { snapshotStatus: snapshot.snapshot_status } : {}),
          url,
          origin,
          ...(materializedScreenshot ? { screenshot: materializedScreenshot } : {}),
        },
      },
    }
  }

  async act(
    ownerSessionID: string,
    input: BrowserActParams,
    options?: {
      config?: Config.Info
      sourceToolPartID?: string
      downloadDir?: string
      signal?: AbortSignal
      trustedLoopbackOrigins?: ReadonlySet<string>
    },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserActParamsSchema.parse(input)
    const signal = this.host.bindSession(params.session_id, ownerSessionID, true, options?.signal)
    if (this.host.getOwnership(params.session_id)?.freshObservationRequired) {
      throw new BrowserUseError("STALE_SNAPSHOT", "Observe the browser again after control has been returned.")
    }
    const rawConfig = options?.config ?? await Config.get()
    const config = await resolveBrowserConfig(rawConfig)
    this.assertEnabled(config)

    let resolvedDownloadDir = options?.downloadDir
    const resolveDownloadDir = () => (resolvedDownloadDir ??= path.join(Instance.directory, ".opencorvus", "downloads"))
    const validatedActions: BrowserActParams["actions"] = []
    for (const action of params.actions) {
      if (action.kind === "upload") {
        for (const file of action.files) await assertBrowserUploadFileAllowed(file)
      }
      if (action.kind === "download") {
        const defaultDownloadDir = resolveDownloadDir()
        const managedDefaultDir = !action.destination_dir && !options?.downloadDir ? defaultDownloadDir : undefined
        const allowedDir = assertBrowserDownloadDirAllowed(action.destination_dir ?? defaultDownloadDir, rawConfig, {
          managedDefaultDir,
        })
        validatedActions.push({ ...action, destination_dir: allowedDir })
        continue
      }
      validatedActions.push(action)
    }
    const trusted = this.mergedTrustedOrigins(params.session_id, options?.trustedLoopbackOrigins)
    const policy = this.policy(config, trusted)
    for (const action of validatedActions) {
      if (action.kind === "navigate") assertBrowserUrlAllowed(action.url, { ...config, ...policy._networkPolicy })
    }
    if (options?.trustedLoopbackOrigins?.size) {
      this.host.recordTrustedLoopbackOrigins?.(params.session_id, policy._networkPolicy.trusted_loopback_origins)
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const raw = await this.host.request(ownerKey, "act", {
      ...params,
      actions: validatedActions,
      _downloadDir: resolveDownloadDir(),
      ...policy,
    }, signal)

    if (!signal.aborted && raw.active === true && typeof raw.url === "string" && typeof raw.origin === "string") {
      this.host.updateSessionMetadata(params.session_id, {
        url: raw.url,
        ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      })
    }
    let materializedScreenshot: BrowserScreenshotMaterialized | undefined
    let readbackError = raw.readback_error
    if (!signal.aborted && raw.screenshot && typeof raw.screenshot === "object") {
      try {
        materializedScreenshot = await persistScreenshot(raw.screenshot, signal, raw.title)
      } catch (error) {
        const { code, message } = normalizeBrowserError(error)
        readbackError = { code, message }
      }
    }

    if (signal.aborted) materializedScreenshot = undefined
    const page = !signal.aborted && typeof raw.url === "string" && typeof raw.origin === "string"
      ? { url: raw.url, origin: raw.origin, has_snapshot: raw.has_snapshot === true }
      : undefined

    const fencedWebMcpParts: string[] = []
    const completedActions = Array.isArray(raw.completed_actions)
      ? raw.completed_actions.map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry
          const record = entry as { kind?: unknown; detail?: unknown }
          if (record.kind !== "webmcp_call" || !record.detail || typeof record.detail !== "object" || Array.isArray(record.detail)) {
            return entry
          }
          const { result, ...restDetail } = record.detail as Record<string, unknown>
          if (!("result" in (record.detail as Record<string, unknown>))) return entry
          fencedWebMcpParts.push(
            wrapUntrustedWebContent({
              origin: page?.origin ?? "unknown",
              url: page?.url ?? "about:blank",
              kind: "webmcp_result",
              body: JSON.stringify(result ?? null, null, 2),
            }),
          )
          return { ...record, detail: { ...restDetail, result_fenced: true } }
        })
      : raw.completed_actions

    const summary = {
      ok: raw.ok,
      session_id: raw.session_id,
      tab_id: raw.tab_id,
      ...(raw.active_tab_id ? { active_tab_id: raw.active_tab_id } : {}),
      completed_actions: completedActions,
      ...(raw.failed_action ? { failed_action: raw.failed_action } : {}),
      ...(readbackError ? { readback_error: readbackError } : {}),
      ...page,
      ...(page && raw.snapshot_id
        ? { snapshot_id: raw.snapshot_id, snapshot_kind: raw.snapshot_kind, snapshot_scope: snapshotScope(), title: raw.title }
        : {}),
      ...(materializedScreenshot
        ? {
            screenshot: {
              attachmentUrl: materializedScreenshot.attachmentUrl,
              sha: materializedScreenshot.sha,
              captureId: materializedScreenshot.captureId,
              navigation: materializedScreenshot.navigation,
              durationMs: materializedScreenshot.durationMs,
              geometry: materializedScreenshot.geometry,
              width: materializedScreenshot.width,
              height: materializedScreenshot.height,
            },
          }
        : {}),
      ...(materializedScreenshot && options?.sourceToolPartID
        ? {
            browser_screenshot_source: {
              sourceToolPartID: options.sourceToolPartID,
              url: materializedScreenshot.url,
              screenshot: materializedScreenshot,
            },
          }
        : {}),
    }

    const ariaPart =
      page && typeof raw.aria === "string"
        ? wrapUntrustedWebContent({
            origin: page.origin,
            url: page.url,
            kind: `aria_${String(raw.snapshot_kind ?? "diff")}`,
            body: raw.aria,
          })
        : ""

    const fencedParts = [ariaPart, ...fencedWebMcpParts].filter(Boolean)
    const output = fencedParts.length
      ? `${JSON.stringify(summary, null, 2)}\n\n${fencedParts.join("\n\n")}`
      : JSON.stringify(summary, null, 2)

    return {
      title: raw.ok
        ? `Browser act (${Array.isArray(raw.completed_actions) ? raw.completed_actions.length : 0} actions)`
        : `Browser act interrupted at step ${((raw.failed_action as { index?: number })?.index ?? 0) + 1}`,
      output,
      ...(materializedScreenshot
        ? {
            attachments: [
              {
                type: "file",
                mime: materializedScreenshot.mime,
                filename: materializedScreenshot.filename,
                url: materializedScreenshot.attachmentUrl,
              },
            ],
          }
        : {}),
      metadata: {
        ok: Boolean(raw.ok),
        browser: {
          sessionId: raw.session_id,
          tabId: raw.tab_id,
          ...(page ? { url: page.url, origin: page.origin, hasSnapshot: page.has_snapshot } : {}),
          ...(page && raw.snapshot_id ? { snapshotId: raw.snapshot_id } : {}),
          ...(materializedScreenshot ? { screenshot: materializedScreenshot } : {}),
        },
      },
    }
  }

  async eval(
    ownerSessionID: string,
    input: BrowserEvalParams,
    options?: { config?: Config.Info; signal?: AbortSignal; trustedLoopbackOrigins?: ReadonlySet<string> },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserEvalParamsSchema.parse(input)
    const signal = this.host.bindSession(params.session_id, ownerSessionID, true, options?.signal)
    if (this.host.getOwnership(params.session_id)?.freshObservationRequired) {
      throw new BrowserUseError("STALE_SNAPSHOT", "Observe the browser again after control has been returned.")
    }
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const trusted = this.mergedTrustedOrigins(params.session_id, options?.trustedLoopbackOrigins)
    const raw = await this.host.request(ownerKey, "eval", { ...params, ...this.policy(config, trusted) }, signal)
    signal.throwIfAborted()
    const url = typeof raw.url === "string" ? raw.url : "about:blank"
    const origin = typeof raw.origin === "string" ? raw.origin : normalizeOrigin(url)
    if (raw.active === true) {
      this.host.updateSessionMetadata(params.session_id, {
        url,
        ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      })
    }

    const header = {
      session_id: raw.session_id,
      tab_id: raw.tab_id,
      url,
      origin,
      provenance: { untrusted_surface: "web", origin },
    }
    const body = wrapUntrustedWebContent({
      origin,
      url,
      kind: "eval_result",
      body: JSON.stringify(raw.value ?? null, null, 2),
    })

    return {
      title: "Browser eval",
      output: `${JSON.stringify(header, null, 2)}\n\n${body}`,
      metadata: {
        browser: { sessionId: raw.session_id, tabId: raw.tab_id, url, origin },
      },
    }
  }

  getOwnership(browserSessionId: string, ownerSessionID: string): BrowserOwnershipState {
    return this.host.operatorSession(browserSessionId, ownerSessionID).state
  }

  listSessionsForConversation(ownerSessionID: string): BrowserOwnershipState[] {
    return this.host.listSessionsForConversation(ownerSessionID)
  }

  listAllSessions(): BrowserOwnershipState[] {
    return this.host.listAllSessions()
  }

  takeover(browserSessionId: string, ownerSessionID: string): Promise<BrowserOwnershipState> {
    return this.host.takeover(browserSessionId, ownerSessionID)
  }

  returnControl(browserSessionId: string, ownerSessionID: string, signal?: AbortSignal): Promise<BrowserOwnershipState> {
    return this.host.returnControl(browserSessionId, ownerSessionID, signal)
  }

  subscribeScreencast: BrowserRuntimeHost["subscribeScreencast"] = (...args) => this.host.subscribeScreencast(...args)

  async disposeConversation(ownerSessionID: string): Promise<void> {
    for (const [controller, owner] of this.opening) {
      if (owner === ownerSessionID) controller.abort(browserCancellation("BROWSER_SESSION_NOT_FOUND"))
    }
    await this.host.disposeOwner(ownerKeyForSession(ownerSessionID))
  }
}

export const getBrowserUseService = createInstanceState(
  () => new BrowserUseService(),
  (service) => service.host.dispose(),
  "browser-use",
)
