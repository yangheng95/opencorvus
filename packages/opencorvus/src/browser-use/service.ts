import crypto from "node:crypto"
import path from "node:path"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"
import { builtinGuidance } from "@/skill/builtin-guidance"
import {
  BrowserActParamsSchema,
  BrowserEvalParamsSchema,
  BrowserObserveParamsSchema,
  BrowserSessionParamsSchema,
  BrowserUseConfigSchema,
  BrowserUseError,
  DEFAULT_BROWSER_USE_CONFIG,
  type BrowserActParams,
  type BrowserEvalParams,
  type BrowserMode,
  type BrowserObserveParams,
  type BrowserSessionParams,
  type BrowserUseConfig,
} from "./protocol"
import { assertBrowserUrlAllowed, normalizeOrigin, wrapUntrustedWebContent } from "./security"
import { getBrowserRuntimeHost, type BrowserOwnershipState, type BrowserRuntimeHost } from "./runtime-host"

export interface BrowserScreenshotMaterialized {
  attachmentUrl: string
  sha: string
  mime: "image/png"
  filename: string
  width: number
  height: number
  url: string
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

function ownerKeyForSession(sessionID: string): string {
  const normalized = sessionID.trim()
  if (!normalized) throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", "Browser operation requires a sessionID.")
  return `session:${normalized}`
}

async function resolveBrowserConfig(override?: Config.Info): Promise<BrowserUseConfig> {
  const cfg = override ?? (await Config.get().catch(() => ({}) as Config.Info))
  const raw = (cfg as { browser?: unknown }).browser
  if (!raw || typeof raw !== "object") return { ...DEFAULT_BROWSER_USE_CONFIG }
  return BrowserUseConfigSchema.parse(raw)
}

async function persistScreenshot(
  raw: { dataBase64: string; width: number; height: number; mimeType: "image/png"; url: string },
  label: string,
): Promise<BrowserScreenshotMaterialized> {
  const bytes = Buffer.from(raw.dataBase64, "base64")
  const sha = crypto.createHash("sha256").update(bytes).digest("hex")
  const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", `${label}.png`)
  return {
    attachmentUrl: ref.url,
    sha,
    mime: "image/png",
    filename: ref.filename ?? `${label}.png`,
    width: raw.width,
    height: raw.height,
    url: raw.url,
  }
}

export class BrowserUseService {
  constructor(private readonly host: BrowserRuntimeHost = getBrowserRuntimeHost()) {}

  private assertEnabled(config: BrowserUseConfig): void {
    if (!config.enabled) {
      throw new BrowserUseError("BROWSER_DISABLED", "Built-in Browser Use is disabled by config.browser.enabled.")
    }
  }

  async session(
    ownerSessionID: string,
    input: BrowserSessionParams,
    options?: { config?: Config.Info },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserSessionParamsSchema.parse(input)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    if ((params.action === "open" || params.action === "new_tab") && params.url) {
      assertBrowserUrlAllowed(params.url, config)
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const resolvedMode: BrowserMode = params.mode ?? config.mode

    if (
      params.action === "close" ||
      params.action === "select" ||
      params.action === "new_tab" ||
      (params.action === "storage" && params.storage_op === "import")
    ) {
      const existing = params.session_id ? this.host.getOwnership(params.session_id) : undefined
      if (!existing || existing.ownerSessionID !== ownerSessionID) {
        throw new BrowserUseError(
          "BROWSER_SESSION_NOT_FOUND",
          `Browser session ${JSON.stringify(params.session_id ?? "")} not found.`,
          { sessionId: params.session_id },
        )
      }
      this.host.assertAgentOwned(existing.sessionId)
    }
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
      } else {
        const sessions = this.host.listSessionsForConversation(ownerSessionID).map(({ sessionId, mode, ownership }) => ({
          session_id: sessionId,
          mode,
          ownership,
        }))
        return {
          title: "Browser session status",
          output: JSON.stringify({ sessions }, null, 2),
          metadata: { browser: { action: "status", count: sessions.length } },
        }
      }
    }

    const result = await this.host.request(ownerKey, "session", {
      ...params,
      _resolvedMode: resolvedMode,
      ...(config.cdp_endpoint ? { _cdpEndpoint: config.cdp_endpoint } : {}),
      ...(typeof config.headless === "boolean" ? { _headless: config.headless } : {}),
    })

    if (params.action === "close" && params.session_id && result.closed === true) {
      this.host.unregisterSessionOwnership(params.session_id)
    }
    if (params.session_id && (params.action === "new_tab" || params.action === "select" || result.closed_tab_id)) {
      this.host.updateSessionMetadata(params.session_id, {
        url: typeof result.url === "string" ? result.url : undefined,
        title: typeof result.title === "string" ? result.title : undefined,
      })
    }

    if (params.action === "open" && typeof result.session_id === "string") {
      this.host.registerSessionOwnership(result.session_id, ownerSessionID, ownerKey, {
        mode: resolvedMode,
        url: typeof result.url === "string" ? result.url : undefined,
        title: typeof result.title === "string" ? result.title : undefined,
      })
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

    return {
      title: `Browser session ${params.action}`,
      output: JSON.stringify(result, null, 2),
      metadata: {
        browser: {
          sessionId: result.session_id ?? params.session_id,
          action: params.action,
        },
      },
    }
  }

  async observe(
    ownerSessionID: string,
    input: BrowserObserveParams,
    options?: { config?: Config.Info; sourceToolPartID?: string },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserObserveParamsSchema.parse(input)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const before = this.host.getOwnership(params.session_id)
    const raw = await this.host.request(ownerKey, "observe", params)

    const url = typeof raw.url === "string" ? raw.url : "about:blank"
    const origin = typeof raw.origin === "string" ? raw.origin : normalizeOrigin(url)
    this.host.updateSessionMetadata(params.session_id, {
      url,
      ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      ...(before?.freshObservationRequired && before === this.host.getOwnership(params.session_id)
        ? { freshObservationRequired: false as const }
        : {}),
    })

    let materializedScreenshot: BrowserScreenshotMaterialized | undefined
    if (raw.screenshot && typeof raw.screenshot === "object") {
      materializedScreenshot = await persistScreenshot(
        raw.screenshot as { dataBase64: string; width: number; height: number; mimeType: "image/png"; url: string },
        `browser-observe-${params.session_id}`,
      )
    }

    const header = {
      session_id: raw.session_id,
      tab_id: raw.tab_id,
      ...(raw.snapshot_id ? { snapshot_id: raw.snapshot_id } : {}),
      ...(raw.snapshot_kind ? { snapshot_kind: raw.snapshot_kind } : {}),
      url,
      title: raw.title,
      origin,
      provenance: { untrusted_surface: "web", origin },
      ...(raw.stats ? { stats: raw.stats } : {}),
      ...(raw.diagnostics_summary ? { diagnostics_summary: raw.diagnostics_summary } : {}),
      ...(materializedScreenshot
        ? {
            screenshot: {
              attachmentUrl: materializedScreenshot.attachmentUrl,
              sha: materializedScreenshot.sha,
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
    if (params.mode === "snapshot" && typeof raw.aria === "string") {
      untrustedBody = wrapUntrustedWebContent({ origin, url, kind: `aria_${raw.snapshot_kind ?? "full"}`, body: raw.aria })
    } else if (params.mode === "text" && typeof raw.text === "string") {
      untrustedBody = wrapUntrustedWebContent({ origin, url, kind: "text", body: raw.text })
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
          snapshotId: raw.snapshot_id,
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
    options?: { config?: Config.Info; sourceToolPartID?: string; downloadDir?: string },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserActParamsSchema.parse(input)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)
    this.host.assertAgentOwned(params.session_id)

    for (const action of params.actions) {
      if (action.kind === "navigate") {
        assertBrowserUrlAllowed(action.url, config)
      }
      if (action.kind === "upload") {
        for (const file of action.files) {
          if (!path.isAbsolute(file)) {
            throw new BrowserUseError("BROWSER_ACTION_FAILED", `Upload file path must be absolute: ${file}`, { file })
          }
        }
      }
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const downloadDir = options?.downloadDir ?? path.join(Instance.directory, ".opencorvus", "downloads")
    const raw = await this.host.request(ownerKey, "act", {
      ...params,
      _downloadDir: downloadDir,
    })

    let materializedScreenshot: BrowserScreenshotMaterialized | undefined
    if (raw.screenshot && typeof raw.screenshot === "object") {
      materializedScreenshot = await persistScreenshot(
        raw.screenshot as { dataBase64: string; width: number; height: number; mimeType: "image/png"; url: string },
        `browser-act-${params.session_id}`,
      )
    }

    const snap = raw.snapshot as Record<string, unknown> | undefined
    const snapUrl = typeof snap?.url === "string" ? snap.url : "about:blank"
    const snapOrigin = typeof snap?.origin === "string" ? snap.origin : normalizeOrigin(snapUrl)
    if (snap) {
      this.host.updateSessionMetadata(params.session_id, {
        url: snapUrl,
        ...(typeof snap.title === "string" ? { title: snap.title } : {}),
      })
    }

    const summary = {
      ok: raw.ok,
      session_id: raw.session_id,
      tab_id: raw.tab_id,
      completed_actions: raw.completed_actions,
      ...(raw.failed_action ? { failed_action: raw.failed_action } : {}),
      ...(snap
        ? {
            snapshot_id: snap.snapshot_id,
            snapshot_kind: snap.snapshot_kind,
            url: snapUrl,
            title: snap.title,
            origin: snapOrigin,
          }
        : {}),
      ...(materializedScreenshot
        ? {
            screenshot: {
              attachmentUrl: materializedScreenshot.attachmentUrl,
              sha: materializedScreenshot.sha,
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
      snap && typeof snap.aria === "string"
        ? wrapUntrustedWebContent({
            origin: snapOrigin,
            url: snapUrl,
            kind: `aria_${String(snap.snapshot_kind ?? "diff")}`,
            body: snap.aria,
          })
        : ""

    const output = ariaPart ? `${JSON.stringify(summary, null, 2)}\n\n${ariaPart}` : JSON.stringify(summary, null, 2)

    return {
      title: raw.ok
        ? `Browser act (${Array.isArray(raw.completed_actions) ? raw.completed_actions.length : 0} actions)`
        : `Browser act failed at step ${(raw.failed_action as any)?.index ?? 0}`,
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
          snapshotId: snap?.snapshot_id,
          url: snapUrl,
          origin: snapOrigin,
          ...(materializedScreenshot ? { screenshot: materializedScreenshot } : {}),
        },
      },
    }
  }

  async eval(
    ownerSessionID: string,
    input: BrowserEvalParams,
    options?: { config?: Config.Info },
  ): Promise<BrowserToolExecutionResult> {
    const params = BrowserEvalParamsSchema.parse(input)
    const config = await resolveBrowserConfig(options?.config)
    this.assertEnabled(config)
    if (!params.read_only) {
      this.host.assertAgentOwned(params.session_id)
    }

    const ownerKey = ownerKeyForSession(ownerSessionID)
    const raw = await this.host.request(ownerKey, "eval", params)
    const url = typeof raw.url === "string" ? raw.url : "about:blank"
    const origin = typeof raw.origin === "string" ? raw.origin : normalizeOrigin(url)
    this.host.updateSessionMetadata(params.session_id, {
      url,
      ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    })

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
      title: `Browser eval (${params.read_only ? "read-only" : "mutating"})`,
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

  returnControl(browserSessionId: string): Promise<BrowserOwnershipState> {
    return this.host.returnControl(browserSessionId)
  }

  subscribeScreencast: BrowserRuntimeHost["subscribeScreencast"] = (...args) => this.host.subscribeScreencast(...args)

  async disposeConversation(ownerSessionID: string): Promise<void> {
    await this.host.disposeOwner(ownerKeyForSession(ownerSessionID))
  }
}

let sharedService: BrowserUseService | null = null

export function getBrowserUseService(): BrowserUseService {
  sharedService ??= new BrowserUseService(getBrowserRuntimeHost())
  return sharedService
}
