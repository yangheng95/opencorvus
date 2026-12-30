import { observationGeometry } from "@/computer-use/geometry"
import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { AttachmentStore } from "@/storage/attachment-store"
import { resolveBrowserUseSettings, BrowserUseError, type BrowserObserveParams, type BrowserUseConfig } from "./protocol"
import { BrowserRuntime } from "@/browser/runtime"
import { parsePngDimensions } from "./execution"
import { BrowserExtensionRelay } from "./extension-relay"
import { ExtensionBundle } from "./extension-bundle"
import { isLoopbackHost } from "./security"
import { type BrowserOwnershipState } from "./runtime-host"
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

export async function assertBrowserUploadFileAllowed(file: string): Promise<void> {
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

export function assertBrowserDownloadDirAllowed(
  targetDir: string,
  effectiveConfig?: Config.Info,
  options?: { managedDefaultDir?: string },
): string {
  const resolvedDir = path.isAbsolute(targetDir)
    ? path.resolve(targetDir)
    : path.resolve(Instance.directory, targetDir)
  const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
    config: effectiveConfig?.sandbox,
    securityPreset: effectiveConfig?.security_preset,
  })
  const isManagedDefault =
    options?.managedDefaultDir !== undefined &&
    path.resolve(options.managedDefaultDir) === resolvedDir &&
    sandboxPolicy.mode !== "read-only"
  if (isManagedDefault) return resolvedDir
  try {
    Sandbox.assertFileWriteAllowed(sandboxPolicy, resolvedDir)
    Sandbox.assertFileWriteAllowed(sandboxPolicy, path.join(resolvedDir, ".opencorvus-download-probe"))
  } catch (error) {
    if (error instanceof Sandbox.SandboxWriteDeniedError) {
      throw new BrowserUseError("BROWSER_ACTION_FAILED", error.message, {
        code: "download_sandbox_denied",
        path: resolvedDir,
      })
    }
    throw error
  }
  return resolvedDir
}

export function snapshotScope(params?: BrowserObserveParams) {
  return {
    root: params?.scope_ref || params?.selector ? "subtree" : params?.frame ? "frame" : "page",
    ...(params?.depth !== undefined ? { depth: params.depth } : {}),
    ...(params?.interactive_only ? { interactive_only: true } : {}),
  }
}

export function ownerKeyForSession(sessionID: string): string {
  const normalized = sessionID.trim()
  if (!normalized) throw new BrowserUseError("BROWSER_SESSION_NOT_FOUND", "Browser operation requires a sessionID.")
  return `session:${normalized}`
}

export function browserStatus(state: BrowserOwnershipState) {
  return {
    session_id: state.sessionId,
    ...(state.mode && { mode: state.mode }),
    ownership: state.ownership,
    fresh_observation_required: state.freshObservationRequired === true,
    ...(state.url ? { url: state.url } : {}),
    ...(state.title ? { title: state.title } : {}),
  }
}

export function availableTabs(config: BrowserUseConfig) {
  const status = BrowserExtensionRelay.available(config)
  const rank = (tab: { active: boolean; focused?: boolean }) => tab.active ? (tab.focused ? 2 : 1) : 0
  const tabs = status && !status.paused ? status.tabs.sort((a, b) =>
    Number(!!a.discarded) - Number(!!b.discarded) || rank(b) - rank(a) ||
    (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)) : []
  return { status, tabs }
}

export async function browserEnvironment(config: BrowserUseConfig) {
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

export async function persistScreenshot(input: unknown, signal: AbortSignal, title: unknown, fullPage = false) {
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

export function operatorOrigins(url?: string) {
  const parsed = url && URL.canParse(url) ? new URL(url) : undefined
  return new Set(parsed && isLoopbackHost(parsed.hostname) ? [parsed.origin.toLowerCase()] : [])
}

export const PageReceipt = z.object({
  session_id: z.string(),
  tab_id: z.string(),
  url: z.string(),
  title: z.string(),
  navigation: z.number().int().nonnegative().optional(),
})
export const HistoryReceipt = z.object({ can_go_back: z.boolean(), can_go_forward: z.boolean() })
export const ViewportReceipt = z.object({ width: z.number().int().positive(), height: z.number().int().positive() })
export const TabsReceipt = HistoryReceipt.extend({
  session_id: z.string(), active_tab_id: z.string(), mode: z.string(), viewport: ViewportReceipt,
  tabs: z.array(z.object({ tab_id: z.string(), active: z.boolean(), url: z.string(), title: z.string() })),
})
export const ScreenshotReceipt = PageReceipt.extend(WorkerScreenshot.shape)

export function pageInfo(page: z.infer<typeof PageReceipt>) {
  return {
    sessionId: page.session_id,
    tabId: page.tab_id,
    url: page.url,
    title: page.title,
    ...(page.navigation !== undefined ? { navigation: page.navigation } : {}),
  }
}

export function historyInfo(history: z.infer<typeof HistoryReceipt>) {
  return { canGoBack: history.can_go_back, canGoForward: history.can_go_forward }
}
