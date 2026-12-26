import { observationGeometry } from "@/computer-use/geometry"
import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { AttachmentStore } from "@/storage/attachment-store"
import { builtinGuidance } from "@/skill/builtin-guidance"
import {
  BrowserActParamsSchema,
  BrowserEvalParamsSchema,
  BrowserObserveParamsSchema,
  BrowserOperatorOpen,
  BrowserOperatorInput,
  BrowserOperatorNewTab,
  BrowserOperatorAttachTab,
  BrowserOperatorViewport,
  BrowserOperatorScreenshot,
  BrowserDevToolsInput, BrowserDevToolsClearInput, BrowserOperatorEvalInput, BrowserInspectElementInput,
  BrowserDevToolsSnapshot, BrowserDevToolsCleared, BrowserOperatorEvalResult, BrowserInspectResult,
  BrowserSelectorProbeSchema,
  BrowserSessionParamsSchema,
  BrowserSnapshotObservationSchema,
  BrowserTextObservationSchema,
  resolveBrowserUseSettings,
  BrowserUseError,
  browserCancellation,
  normalizeBrowserError,
  type BrowserActParams,
  type BrowserEvalParams,
  type BrowserObserveParams,
  type BrowserSessionParams,
  type BrowserUseConfig,
} from "./protocol"
import { BrowserRuntime } from "@/browser/runtime"
import { parsePngDimensions } from "./execution"
import { BrowserExtensionRelay } from "./extension-relay"
import { ExtensionBundle } from "./extension-bundle"
import { assertBrowserUrlAllowed, isLoopbackHost, normalizeOrigin, wrapUntrustedWebContent } from "./security"
import { BrowserRuntimeHost, type BrowserOwnershipState } from "./runtime-host"
import { BrowserScreenshotMaterialized } from "./screenshot"

const PROTECTED_DATA_FILES = new Set([
  "auth.json",
  "mcp-auth.json",
  "opencorvus.db",
  "opencorvus.db-wal",
  "opencorvus.db-shm",
  "browser-extension/relay-auth.json",
  "browser-extension/opencorvus-browser-extension/relay-config.json",
])

async function assertBrowserUploadFileAllowed(file: string): Promise<void> {
  if (!path.isAbsolute(file)) {
    throw new BrowserUseError("BROWSER_ACTION_FAILED", `Upload file path must be absolute: ${file}`, { file })
  }
  const canonicalFile = await fs.realpath(file).catch(() => path.resolve(file))
  const canonicalDataDir = await fs.realpath(Global.Path.data).catch(() => path.resolve(Global.Path.data))
  const normalize = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value)
  const rel = path.relative(normalize(canonicalDataDir), normalize(canonicalFile))
  if (!rel || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    const normalizedRel = rel.replaceAll("\\", "/")
    if (
      PROTECTED_DATA_FILES.has(normalizedRel) ||
      normalizedRel.startsWith("browser-extension/") ||
      normalizedRel.endsWith("/relay-auth.json") ||
      normalizedRel.endsWith("/relay-config.json")
    ) {
      throw new BrowserUseError(
        "BROWSER_ACTION_FAILED",
        `Refused to upload protected OpenCorvus credential or runtime state file: ${path.basename(canonicalFile)}`,
        { code: "protected_opencorvus_file", file: path.basename(canonicalFile) },
      )
    }
  }
}

export interface BrowserToolExecutionResult {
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

function snapshotScope(params?: BrowserObserveParams) {
  return {
    root: params?.scope_ref || params?.selector ? "subtree" : params?.frame ? "frame" : "page",
    ...(params?.depth !== undefined ? { depth: params.depth } : {}),
    ...(params?.interactive_only ? { interactive_only: true } : {}),
  }
}

function ownerKeyForSession(sessionID: string): string {
  const normalized = sessionID.trim()
  if (!normalized) throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", "Browser operation requires a sessionID.")
  return `session:${normalized}`
}

function browserStatus(state: BrowserOwnershipState) {
  return {
    session_id: state.sessionId,
    ...(state.mode && { mode: state.mode }),
    ownership: state.ownership,
    fresh_observation_required: state.freshObservationRequired === true,
  }
}

function availableTabs(config: BrowserUseConfig) {
  const status = BrowserExtensionRelay.available(config)
  const rank = (tab: { active: boolean; focused?: boolean }) => tab.active ? (tab.focused ? 2 : 1) : 0
  const tabs = status && !status.paused ? status.tabs.sort((a, b) =>
    Number(!!a.discarded) - Number(!!b.discarded) || rank(b) - rank(a) ||
    (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)) : []
  return { status, tabs }
}

async function browserEnvironment(config: BrowserUseConfig) {
  const [installed, nativeRemoteDebugging] = await Promise.all([
    ExtensionBundle.installed(),
    BrowserRuntime.discoverNativeRemoteDebugging().catch(() => ({
      available: false,
      activeBrowser: null,
      browsers: [],
    })),
  ])
  const { status, tabs } = availableTabs(config)
  return {
    configured_mode: config.mode,
    extension: {
      installed, connected: !!status?.connected, paused: !!status?.paused,
      browser_name: status?.browserName ?? null, tab_count: status?.tabCount ?? 0,
    },
    native_remote_debugging: {
      available: nativeRemoteDebugging.available,
      browser_name: nativeRemoteDebugging.activeBrowser?.name ?? null,
    },
    ...(status?.connected && !status.paused && {
      available_browser_tabs: tabs.slice(0, 50).map(({ id, title, url, active, discarded, attached }) => ({
        browser_tab_id: id, title: title.slice(0, 300), url: url.slice(0, 2048), active, discarded: !!discarded, attached,
      })),
    }),
  }
}

export async function resolveBrowserConfig(override?: Config.Info): Promise<BrowserUseConfig> {
  const cfg = override ?? await Config.get()
  return resolveBrowserUseSettings(cfg.browser, cfg.security_preset)
}

const WorkerScreenshot = z.object({
  captureId: z.string().min(1).optional(),
  navigation: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  dataBase64: z.string().min(1),
  mimeType: z.literal("image/png"),
  url: z.string().url(),
})

async function persistScreenshot(input: unknown, signal: AbortSignal, title: unknown, fullPage = false) {
  const raw = WorkerScreenshot.parse(input)
  const bytes = Buffer.from(raw.dataBase64, "base64")
  const dimensions = parsePngDimensions(bytes)
  const ref = await AttachmentStore.write(Instance.project.id, bytes, raw.mimeType, { generatedStem: "browser" }, signal)
  return BrowserScreenshotMaterialized.parse({
    captureId: raw.captureId, navigation: raw.navigation, durationMs: raw.durationMs,
    geometry: observationGeometry(dimensions.width, dimensions.height),
    attachmentUrl: ref.url,
    sha: ref.sha,
    mime: "image/png",
    filename: ref.filename,
    ...dimensions,
    bytes: ref.size,
    fullPage,
    title: typeof title === "string" ? title : "",
    url: raw.url,
  })
}

function operatorOrigins(url?: string) {
  const parsed = url && URL.canParse(url) ? new URL(url) : undefined
  return new Set(parsed && isLoopbackHost(parsed.hostname) ? [parsed.origin.toLowerCase()] : [])
}

const PageReceipt = z.object({ session_id: z.string(), tab_id: z.string(), url: z.string(), title: z.string() })
const HistoryReceipt = z.object({ can_go_back: z.boolean(), can_go_forward: z.boolean() })
const ViewportReceipt = z.object({ width: z.number().int().positive(), height: z.number().int().positive() })
const TabsReceipt = HistoryReceipt.extend({
  session_id: z.string(), active_tab_id: z.string(), mode: z.string(), viewport: ViewportReceipt,
  tabs: z.array(z.object({ tab_id: z.string(), active: z.boolean(), url: z.string(), title: z.string() })),
})
const ScreenshotReceipt = PageReceipt.extend(WorkerScreenshot.shape)

function pageInfo(page: z.infer<typeof PageReceipt>) {
  return { sessionId: page.session_id, tabId: page.tab_id, url: page.url, title: page.title }
}

function historyInfo(history: z.infer<typeof HistoryReceipt>) {
  return { canGoBack: history.can_go_back, canGoForward: history.can_go_forward }
}

export class BrowserUseService {
  // Opens have no browser session ID until the worker returns. Keep them
  // cancellable by their owning conversation during startup and navigation.
  private readonly opening = new Map<AbortController, string>()

  constructor(readonly host: BrowserRuntimeHost = new BrowserRuntimeHost()) {}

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
    const { result, resolvedMode } = await this.openSession(ownerSessionID, params, options)
    const guidance = builtinGuidance("browser-use")
    const payload = {
      ...result,
      guidance,
    }
    return {
      title: `Browser session opened (${resolvedMode})`,
      output: JSON.stringify(payload, null, 2),
      metadata: {
        browser: {
          sessionId: result.session_id,
          tabId: result.tab_id,
          mode: resolvedMode,
          url: result.url,
          liveViewReady: true,
        },
      },
    }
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
      let browserTabId = params.browser_tab_id
      if (browserTabId !== undefined) {
        if (resolvedMode !== "extension") throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Real tabs require extension mode.")
        BrowserExtensionRelay.assertTab(browserTabId, config)
      } else if (resolvedMode === "extension" && !params.url) {
        browserTabId = availableTabs(config).tabs.find(tab => !tab.discarded)?.id
      }
      const ticket = resolvedMode === "extension" ? BrowserExtensionRelay.connect(config) : undefined
      let result: Record<string, unknown>
      try {
        if (params.url && !browserTabId) assertBrowserUrlAllowed(params.url, config, { trustedLoopbackOrigins: options?.trustedLoopbackOrigins })
        result = await this.host.request(ownerKey, "session", {
          ...params, browser_tab_id: browserTabId, _resolvedMode: resolvedMode, _headless: options?.headless ?? config.headless,
          _cdpEndpoint: ticket?.endpoint ?? config.cdp_endpoint, _cdpHeaders: ticket?.headers,
          _networkPolicy: {
            allow_private_network: config.allow_private_network,
            allowed_origins: config.allowed_origins,
            blocked_origins: config.blocked_origins,
            ...(options?.trustedLoopbackOrigins?.size
              ? { trusted_loopback_origins: [...options.trustedLoopbackOrigins] }
              : {}),
          },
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
      this.host.registerSessionOwnership(result.session_id, ownerSessionID, ownerKey, {
        mode: resolvedMode,
        url: typeof result.url === "string" ? result.url : undefined,
        title: typeof result.title === "string" ? result.title : undefined,
      }, options?.ownership)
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

    if (params.action === "attach_tab") this.assertAttach(params.session_id!, params.browser_tab_id, config)
    if (params.action === "new_tab" && params.url) {
      assertBrowserUrlAllowed(params.url, config, { trustedLoopbackOrigins: options?.trustedLoopbackOrigins })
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
          output: JSON.stringify({ sessions, ...await browserEnvironment(config) }, null, 2),
          metadata: { browser: { action: "status", count: sessions.length } },
        }
      }
    }

    const lifecycle = ["close", "new_tab", "attach_tab", "select"].includes(params.action)
    let result = await this.host.request(
      ownerKey,
      "session",
      params,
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

  private operatorTabsResult(raw: Record<string, unknown>) {
    const result = TabsReceipt.parse(raw)
    const state = this.host.getOwnership(result.session_id)
    if (!state) throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
    return {
      sessionId: result.session_id, tabId: result.active_tab_id, ownership: state.ownership, mode: result.mode,
      viewport: result.viewport, ...historyInfo(result),
      tabs: result.tabs.map(({ tab_id, ...tab }) => ({ tabId: tab_id, ...tab })),
    }
  }

  async operatorOpen(ownerSessionID: string, input: z.infer<typeof BrowserOperatorOpen>, signal?: AbortSignal) {
    const { headless = true, ownership = "human", mode = "isolated", url, viewport, browserTabId } = BrowserOperatorOpen.parse(input)
    const { result } = await this.openSession(ownerSessionID, { action: "open", mode, url, viewport, browser_tab_id: browserTabId }, {
      headless, ownership, signal, trustedLoopbackOrigins: operatorOrigins(url),
    })
    return this.operatorTabsResult(result)
  }

  private assertAttach(id: string, tabId: unknown, config: BrowserUseConfig) {
    if (this.host.getOwnership(id)?.mode !== "extension")
      throw new BrowserUseError("BROWSER_ATTACH_FAILED", "Real tabs require extension mode.")
    if (typeof tabId !== "number") throw new BrowserUseError("BROWSER_TAB_NOT_FOUND", "attach_tab requires browser_tab_id.")
    BrowserExtensionRelay.assertTab(tabId, config)
  }

  private async operatorRequest(
    id: string, owner: string | undefined, requestSignal: AbortSignal | undefined, method: "session" | "operator_input" | "set_viewport" | "capture_screenshot"
      | "devtools_snapshot" | "devtools_clear" | "operator_eval" | "inspect_element",
    params: Record<string, unknown>, url?: string,
  ) {
    requestSignal?.throwIfAborted()
    const key = this.host.ownerKeyForBrowserSession(id, owner)
    const config = await resolveBrowserConfig()
    this.assertEnabled(config)
    if (params.action === "attach_tab") this.assertAttach(id, params.browser_tab_id, config)
    const trustedLoopbackOrigins = url ? operatorOrigins(url) : undefined
    if (url) assertBrowserUrlAllowed(url, config, { trustedLoopbackOrigins })
    const state = this.host.getOwnership(id)
    if (!state) throw browserCancellation("BROWSER_SESSION_NOT_FOUND")
    const write = method === "operator_input" || method === "set_viewport" || method === "operator_eval" ||
      (method === "session" && params.action !== "tabs")
    requestSignal?.throwIfAborted()
    if (write && state.ownership === "agent") await this.takeover(id)
    // Bind to the human control period after takeover. Agent write checks
    // remain exclusive to the agent tool entry points.
    const signal = this.host.bindSession(id, state.ownerSessionID, false, requestSignal)
    const requestParams =
      trustedLoopbackOrigins?.size
        ? { session_id: id, ...params, _trustedLoopbackOrigins: [...trustedLoopbackOrigins] }
        : { session_id: id, ...params }
    const raw = await this.host.request(key, method, requestParams, signal)
    if (raw.closed === true) this.host.unregisterSessionOwnership(id)
    else signal.throwIfAborted()
    return { raw, signal }
  }

  async operatorClose(id: string, owner?: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "close" })
    return { sessionId: id, closed: z.literal(true).parse(raw.closed) }
  }

  async operatorDevTools(id: string, tabId?: string, owner?: string, requestSignal?: AbortSignal) {
    const input = BrowserDevToolsInput.parse({ tabId })
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "devtools_snapshot", { tab_id: input.tabId })
    return BrowserDevToolsSnapshot.parse({
      ...pageInfo(PageReceipt.parse(raw)), console: raw.console, pageErrors: raw.page_errors, network: raw.network, perf: raw.perf,
    })
  }

  async operatorDevToolsClear(id: string, input: z.infer<typeof BrowserDevToolsClearInput>, owner?: string, requestSignal?: AbortSignal) {
    const { tabId, scope } = BrowserDevToolsClearInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "devtools_clear", { tab_id: tabId, scope })
    return BrowserDevToolsCleared.parse({ sessionId: raw.session_id, tabId: raw.tab_id, cleared: raw.cleared })
  }

  async operatorInspect(id: string, input: z.infer<typeof BrowserInspectElementInput>, owner?: string, requestSignal?: AbortSignal) {
    const { tabId, ...target } = BrowserInspectElementInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "inspect_element", { tab_id: tabId, ...target })
    return BrowserInspectResult.parse({ ...pageInfo(PageReceipt.parse(raw)), found: raw.found, element: raw.element })
  }

  async operatorEval(id: string, input: z.infer<typeof BrowserOperatorEvalInput>, owner?: string, requestSignal?: AbortSignal) {
    const { tabId, expression } = BrowserOperatorEvalInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "operator_eval", { tab_id: tabId, expression })
    const { session_id, tab_id, ...result } = raw
    return BrowserOperatorEvalResult.parse({ ...result, sessionId: session_id, tabId: tab_id, ownership: "human" })
  }

  async operatorTabs(id: string, owner?: string, requestSignal?: AbortSignal) {
    return this.operatorTabsResult((await this.operatorRequest(id, owner, requestSignal, "session", { action: "tabs" })).raw)
  }

  async operatorNewTab(id: string, input: z.infer<typeof BrowserOperatorNewTab>, owner?: string, requestSignal?: AbortSignal) {
    const { url } = BrowserOperatorNewTab.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "new_tab", url }, url)
    return this.operatorTabsResult(raw)
  }

  async operatorAttachTab(id: string, input: z.infer<typeof BrowserOperatorAttachTab>, owner?: string, requestSignal?: AbortSignal) {
    const { browserTabId } = BrowserOperatorAttachTab.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "attach_tab", browser_tab_id: browserTabId })
    return this.operatorTabsResult(raw)
  }

  async operatorSelectTab(id: string, tabId: string, owner?: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "select", tab_id: tabId })
    return this.operatorTabsResult(raw)
  }

  async operatorCloseTab(id: string, tabId: string, owner?: string, requestSignal?: AbortSignal) {
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "session", { action: "close", tab_id: z.string().min(1).parse(tabId) })
    if (raw.closed === true) return { sessionId: id, closed: true as const, tabs: [], viewport: ViewportReceipt.parse(raw.viewport) }
    return this.operatorTabsResult(raw)
  }

  async operatorInput(id: string, input: z.infer<typeof BrowserOperatorInput>, owner?: string, requestSignal?: AbortSignal) {
    const { tabId, action } = BrowserOperatorInput.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "operator_input", { tab_id: tabId, action },
      action.kind === "navigate" ? action.url : undefined)
    return { ...pageInfo(PageReceipt.parse(raw)), ...historyInfo(HistoryReceipt.parse(raw)), ownership: "human" as const }
  }

  async operatorViewport(id: string, input: z.infer<typeof BrowserOperatorViewport>, owner?: string, requestSignal?: AbortSignal) {
    const { tabId, ...viewport } = BrowserOperatorViewport.parse(input)
    const { raw } = await this.operatorRequest(id, owner, requestSignal, "set_viewport", { tab_id: tabId, viewport })
    return { ...pageInfo(PageReceipt.parse(raw)), viewport: ViewportReceipt.parse(raw.viewport), ownership: "human" as const }
  }

  async operatorScreenshot(id: string, input: z.infer<typeof BrowserOperatorScreenshot>, owner?: string, requestSignal?: AbortSignal) {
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
    options?: { config?: Config.Info; sourceToolPartID?: string; signal?: AbortSignal },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserObserveParamsSchema.parse(input)
    const signal = this.host.bindSession(params.session_id, ownerSessionID, false, options?.signal)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const raw = await this.host.request(ownerKey, "observe", params, signal)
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
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    for (const action of params.actions) {
      if (action.kind === "navigate") {
        assertBrowserUrlAllowed(action.url, config, { trustedLoopbackOrigins: options?.trustedLoopbackOrigins })
      }
      if (action.kind === "upload") {
        for (const file of action.files) {
          await assertBrowserUploadFileAllowed(file)
        }
      }
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const downloadDir = options?.downloadDir ?? path.join(Instance.directory, ".opencorvus", "downloads")
    const raw = await this.host.request(ownerKey, "act", {
      ...params,
      _downloadDir: downloadDir,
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
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserEvalParamsSchema.parse(input)
    const signal = this.host.bindSession(params.session_id, ownerSessionID, true, options?.signal)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const raw = await this.host.request(ownerKey, "eval", params, signal)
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

  getOwnership(browserSessionId: string): BrowserOwnershipState | undefined {
    return this.host.getOwnership(browserSessionId)
  }

  listSessionsForConversation(ownerSessionID: string): BrowserOwnershipState[] {
    return this.host.listSessionsForConversation(ownerSessionID)
  }

  listAllSessions(): BrowserOwnershipState[] {
    return this.host.listAllSessions()
  }

  takeover(browserSessionId: string): Promise<BrowserOwnershipState> {
    return this.host.takeover(browserSessionId)
  }

  returnControl(browserSessionId: string, signal?: AbortSignal): Promise<BrowserOwnershipState> {
    return this.host.returnControl(browserSessionId, signal)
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
