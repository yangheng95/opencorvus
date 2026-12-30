import { isBrowserPreviewSurfaceID, isHttpBrowserPreviewUrl } from "@opencorvus-ai/transport-protocol"
import {
  UnsupportedNativeCommandError,
  type BrowserPreviewNativeBounds,
  type BrowserPreviewNativeNavigationAction,
  type BrowserPreviewNativePage,
  type NativeResult,
  type BrowserPreviewNativeSelectionPresentation,
  type BrowserPreviewNativeSelectionResult,
  type NativeCommand,
} from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"

export interface BrowserPreviewNativeSyncInput {
  surfaceID: string
  scopeKey: string
  mountGeneration: string
  mountUrl: string
  bounds: BrowserPreviewNativeBounds
}

export interface BrowserPreviewNativeOwner {
  surfaceID: string
  scopeKey: string
}

export class BrowserPreviewNativeSyncError extends Error {
  readonly surfaceHidden: boolean

  constructor(message: string, surfaceHidden: boolean) {
    super(message)
    this.name = "BrowserPreviewNativeSyncError"
    this.surfaceHidden = surfaceHidden
  }
}

export function browserPreviewNativeSurfaceAvailable(): boolean {
  return Boolean(getHostTransport().capabilities.nativeCommands["browserPreview.sync"])
}

export function browserPreviewNativeNavigationAvailable(): boolean {
  return Boolean(getHostTransport().capabilities.nativeCommands["browserPreview.navigate"])
}

export function browserPreviewNativeUrlNavigationAvailable(): boolean {
  return Boolean(getHostTransport().capabilities.nativeCommands["browserPreview.navigateUrl"])
}

export async function syncBrowserPreviewNativeSurface(input: BrowserPreviewNativeSyncInput): Promise<void> {
  assertBrowserPreviewNativeOwner(input)
  try {
    await invokeBrowserPreviewNativeCommand({
      kind: "browserPreview.sync",
      surfaceID: input.surfaceID,
      scopeKey: input.scopeKey,
      mountGeneration: input.mountGeneration,
      mountUrl: normalizeBrowserPreviewNativeUrl(input.mountUrl),
      bounds: input.bounds,
    })
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      !Array.isArray(error) &&
      "message" in error && typeof error.message === "string" &&
      "surfaceHidden" in error && typeof error.surfaceHidden === "boolean"
    ) {
      throw new BrowserPreviewNativeSyncError(error.message, error.surfaceHidden)
    }
    throw error
  }
}

export async function navigateBrowserPreviewNativeSurface(
  owner: BrowserPreviewNativeOwner,
  action: BrowserPreviewNativeNavigationAction,
): Promise<void> {
  assertBrowserPreviewNativeOwner(owner)
  await invokeBrowserPreviewNativeCommand({ kind: "browserPreview.navigate", ...owner, action })
}

export async function navigateBrowserPreviewNativeUrl(owner: BrowserPreviewNativeOwner, input: string): Promise<void> {
  assertBrowserPreviewNativeOwner(owner)
  const url = normalizeBrowserPreviewNativeUrl(input)
  await invokeBrowserPreviewNativeCommand({ kind: "browserPreview.navigateUrl", ...owner, url })
}

export function normalizeBrowserPreviewNativeUrl(input: string): string {
  const raw = input.trim()
  if (!raw) throw new TypeError("browser preview URL is required")
  const loopback = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})(\/[^\s]*)?$/i.exec(raw)
  let candidate = raw
  if (loopback) {
    const port = Number(loopback[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError("browser preview URL port must be between 1 and 65535")
    }
    candidate = `http://${loopback[1]}:${port}${loopback[3] ?? "/"}`
  } else if (raw.startsWith("//")) {
    candidate = `https:${raw}`
  } else if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    candidate = `https://${raw}`
  }
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new TypeError("browser preview URL must be a valid HTTP(S) address")
  }
  const normalizedHost = url.hostname.toLowerCase().replace(/\.+$/, "")
  const isInternalHost = ["tauri.localhost", "ipc.localhost"].some(
    (internal) => normalizedHost === internal || normalizedHost.endsWith("." + internal),
  )
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || isInternalHost) {
    throw new TypeError("browser preview URL must use HTTP or HTTPS without credentials or internal hosts")
  }
  if (!isHttpBrowserPreviewUrl(url.href)) {
    throw new TypeError("browser preview URL must be a valid HTTP(S) address")
  }
  return url.toString()
}

export function browserPreviewNativeCurrentPageAvailable(): boolean {
  return Boolean(getHostTransport().capabilities.nativeCommands["browserPreview.currentPage"])
}

export async function getBrowserPreviewNativeCurrentPage(
  owner: BrowserPreviewNativeOwner,
): Promise<BrowserPreviewNativePage | null> {
  assertBrowserPreviewNativeOwner(owner)
  return invokeBrowserPreviewNativeCommand({ kind: "browserPreview.currentPage", ...owner })
}

export async function closeBrowserPreviewNativeSurface(owner: BrowserPreviewNativeOwner): Promise<void> {
  assertBrowserPreviewNativeOwner(owner)
  await invokeBrowserPreviewNativeCommand({ kind: "browserPreview.close", ...owner })
}

export async function destroyBrowserPreviewNativeSurface(surfaceID: string, mountGeneration: string): Promise<void> {
  if (!isBrowserPreviewSurfaceID(surfaceID)) throw new TypeError("browser preview native surface ID is invalid")
  await invokeBrowserPreviewNativeCommand({ kind: "browserPreview.destroy", surfaceID, mountGeneration })
}

export async function setBrowserPreviewNativeZoom(owner: BrowserPreviewNativeOwner, factor: number): Promise<void> {
  assertBrowserPreviewNativeOwner(owner)
  if (!Number.isFinite(factor) || factor < 0.25 || factor > 5) {
    throw new RangeError("browser preview zoom factor must be between 0.25 and 5")
  }
  await invokeBrowserPreviewNativeCommand({ kind: "browserPreview.setZoom", ...owner, factor })
}

export async function setNativeSelectionEnabled(
  owner: BrowserPreviewNativeOwner,
  enabled: boolean,
  presentation?: BrowserPreviewNativeSelectionPresentation,
): Promise<void> {
  assertBrowserPreviewNativeOwner(owner)
  const command: NativeCommand = enabled
    ? {
        kind: "browserPreview.selection.setEnabled",
        ...owner,
        enabled: true,
        presentation: requireNativeSelectionPresentation(presentation),
      }
    : {
        kind: "browserPreview.selection.setEnabled",
        ...owner,
        enabled: false,
        ...(presentation ? { presentation: requireNativeSelectionPresentation(presentation) } : {}),
      }
  await invokeBrowserPreviewNativeCommand(command)
}

function requireNativeSelectionPresentation(
  presentation: BrowserPreviewNativeSelectionPresentation | undefined,
): BrowserPreviewNativeSelectionPresentation {
  if (!presentation) throw new TypeError("browser preview selection presentation is required when selection is enabled")
  return presentation
}

export async function takeNativeSelection(
  owner: BrowserPreviewNativeOwner,
): Promise<BrowserPreviewNativeSelectionResult> {
  assertBrowserPreviewNativeOwner(owner)
  return invokeBrowserPreviewNativeCommand({ kind: "browserPreview.selection.take", ...owner })
}

function assertBrowserPreviewNativeOwner(owner: BrowserPreviewNativeOwner): void {
  if (!isBrowserPreviewSurfaceID(owner.surfaceID)) throw new TypeError("browser preview native surface ID is invalid")
  if (!owner.scopeKey.trim()) throw new TypeError("browser preview native scope key is required")
}

async function invokeBrowserPreviewNativeCommand<C extends NativeCommand>(command: C): Promise<NativeResult<C>> {
  const host = getHostTransport()
  if (!host.capabilities.nativeCommands[command.kind]) {
    throw new UnsupportedNativeCommandError(host.kind, command)
  }
  return host.native(command)
}

export interface NativeTeardownReceipt {
  surfaceID: string
  mountGeneration: string
  failures: { phase: "release" | "destroy" | "unregister"; cause: unknown }[]
}

export async function teardownBrowserPreview(
  surfaceID: string, mountGeneration: string, release: Promise<void>, unregister: () => void,
  destroy = destroyBrowserPreviewNativeSurface,
): Promise<NativeTeardownReceipt> {
  const failures: NativeTeardownReceipt["failures"] = []
  try { await release } catch (cause) { failures.push({ phase: "release", cause }) }
  try { await destroy(surfaceID, mountGeneration) } catch (cause) { failures.push({ phase: "destroy", cause }) }
  try { unregister() } catch (cause) { failures.push({ phase: "unregister", cause }) }
  return { surfaceID, mountGeneration, failures }
}
