import { resolveEmbeddedFrameLoad } from "./browser-history"

export type WebEmbedViewportPresetID = "responsive" | "desktop" | "tablet" | "mobile"

export interface WebEmbedViewportPreset {
  id: WebEmbedViewportPresetID
  widthPx: number | null
  heightPx: number | null
  labelKey: string
  shortLabel: string
}

export const WEB_EMBED_VIEWPORT_PRESETS: readonly WebEmbedViewportPreset[] = [
  { id: "responsive", widthPx: null, heightPx: null, labelKey: "browser_preview.viewport.responsive", shortLabel: "" },
  { id: "desktop", widthPx: 1280, heightPx: 800, labelKey: "browser_preview.viewport.desktop", shortLabel: "1280" },
  { id: "tablet", widthPx: 768, heightPx: 1024, labelKey: "browser_preview.viewport.tablet", shortLabel: "768" },
  { id: "mobile", widthPx: 390, heightPx: 844, labelKey: "browser_preview.viewport.mobile", shortLabel: "390" },
]

export const WEB_EMBED_ZOOM_MIN = 0.5
export const WEB_EMBED_ZOOM_MAX = 1.5
export const WEB_EMBED_ZOOM_STEP = 0.1

export function clampWebEmbedZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  const rounded = Math.round(value * 10) / 10
  return Math.min(WEB_EMBED_ZOOM_MAX, Math.max(WEB_EMBED_ZOOM_MIN, rounded))
}

export function resolveWebEmbedViewportSize(
  id: WebEmbedViewportPresetID | "custom",
  rotated: boolean,
  custom?: { width: number; height: number },
): { widthPx: number | null; heightPx: number | null } {
  const preset = id === "custom"
    ? { widthPx: custom?.width ?? null, heightPx: custom?.height ?? null }
    : getWebEmbedViewportPreset(id)
  if (preset.widthPx === null || preset.heightPx === null) {
    return { widthPx: null, heightPx: null }
  }
  return rotated
    ? { widthPx: preset.heightPx, heightPx: preset.widthPx }
    : { widthPx: preset.widthPx, heightPx: preset.heightPx }
}

const RECENT_BROWSER_URLS_STORAGE_KEY = "opencorvus.browser.recentUrls"
const MAX_RECENT_BROWSER_URLS = 6

const DEFAULT_LOCAL_DEV_URLS: readonly string[] = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://localhost:8080",
]

export function getWebEmbedViewportPreset(id: WebEmbedViewportPresetID): WebEmbedViewportPreset {
  return WEB_EMBED_VIEWPORT_PRESETS.find((preset) => preset.id === id) ?? WEB_EMBED_VIEWPORT_PRESETS[0]!
}

export function normalizeRecentBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null
    return parsed.href.replace(/\/$/, "") === parsed.origin ? parsed.origin : parsed.href
  } catch {
    return null
  }
}

const BROWSER_CUSTOM_VIEWPORT_MIN_WIDTH = 320
const BROWSER_CUSTOM_VIEWPORT_MAX_WIDTH = 3840
const BROWSER_CUSTOM_VIEWPORT_MIN_HEIGHT = 240
const BROWSER_CUSTOM_VIEWPORT_MAX_HEIGHT = 2160

export function clampCustomBrowserViewport(width: number, height: number) {
  const clamp = (value: number, min: number, max: number) =>
    Math.max(min, Math.min(max, Number.isNaN(value) ? min : Math.round(value)))
  return {
    width: clamp(width, BROWSER_CUSTOM_VIEWPORT_MIN_WIDTH, BROWSER_CUSTOM_VIEWPORT_MAX_WIDTH),
    height: clamp(height, BROWSER_CUSTOM_VIEWPORT_MIN_HEIGHT, BROWSER_CUSTOM_VIEWPORT_MAX_HEIGHT),
  }
}

interface CanvasProjection {
  imageRect: { left: number; top: number; width: number; height: number }
  viewportWidth: number
  viewportHeight: number
}

function containedFrame(input: CanvasProjection) {
  const { imageRect: rect, viewportWidth: width, viewportHeight: height } = input
  const scale = width > 0 && height > 0 ? Math.min(rect.width / width, rect.height / height) : 0
  if (!(scale > 0) || !Number.isFinite(scale)) return
  return { scale, width, height, left: (rect.width - width * scale) / 2, top: (rect.height - height * scale) / 2 }
}

export function mapLiveCanvasPointToViewport(input: CanvasProjection & { clientX: number; clientY: number }) {
  const frame = containedFrame(input)
  if (!frame) return { x: 0, y: 0 }
  const { width, height, left, top, scale } = frame
  const x = (input.clientX - input.imageRect.left - left) / scale
  const y = (input.clientY - input.imageRect.top - top) / scale
  return {
    x: Math.min(width - 1, Math.max(0, Math.floor(x))),
    y: Math.min(height - 1, Math.max(0, Math.floor(y))),
  }
}

export function mapViewportRectToCanvas(input: CanvasProjection & {
  rect: { x: number; y: number; width: number; height: number }
}) {
  const frame = containedFrame(input)
  if (!frame) return { left: 0, top: 0, width: 0, height: 0 }
  const { rect } = input
  const clamp = (value: number, maximum: number) => Math.min(maximum, Math.max(0, value))
  const startX = clamp(rect.x, frame.width)
  const startY = clamp(rect.y, frame.height)
  return {
    left: frame.left + startX * frame.scale,
    top: frame.top + startY * frame.scale,
    width: Math.max(0, clamp(rect.x + rect.width, frame.width) - startX) * frame.scale,
    height: Math.max(0, clamp(rect.y + rect.height, frame.height) - startY) * frame.scale,
  }
}

export function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function readRecentBrowserUrls(
  storage: Pick<Storage, "getItem"> | undefined = browserStorage(),
): string[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(RECENT_BROWSER_URLS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (typeof item !== "string") continue
      const normalized = normalizeRecentBrowserUrl(item)
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      out.push(normalized)
      if (out.length >= MAX_RECENT_BROWSER_URLS) break
    }
    return out
  } catch {
    return []
  }
}

export function recordRecentBrowserUrl(
  rawUrl: string,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = browserStorage(),
): string[] {
  const current = readRecentBrowserUrls(storage)
  const normalized = normalizeRecentBrowserUrl(rawUrl)
  if (!normalized) return current
  const next = [normalized, ...current.filter((item) => item !== normalized)].slice(0, MAX_RECENT_BROWSER_URLS)
  if (storage) {
    try {
      storage.setItem(RECENT_BROWSER_URLS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage errors.
    }
  }
  return next
}

export interface BrowserQuickUrlEntry {
  url: string
  recent: boolean
}

function isLoopbackHostName(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized.endsWith(".localhost")
}

function effectiveUrlPort(url: URL): string {
  if (url.port) return url.port
  return url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : ""
}

export function isSameOriginBrowserEmbedTarget(targetUrl: string, viewerOrigin?: string): boolean {
  if (!viewerOrigin) return false
  let target: URL
  let selfUrl: URL
  try {
    target = new URL(targetUrl)
    selfUrl = new URL(viewerOrigin)
  } catch {
    return false
  }
  if (target.origin === selfUrl.origin) return true
  return (
    isLoopbackHostName(target.hostname) &&
    isLoopbackHostName(selfUrl.hostname) &&
    target.protocol === selfUrl.protocol &&
    effectiveUrlPort(target) === effectiveUrlPort(selfUrl)
  )
}

export { isSameOriginBrowserEmbedTarget as isSameOriginBrowserUrl }

export function resolveEmbeddedNavigation(
  frame: Parameters<typeof resolveEmbeddedFrameLoad>[0],
  addressDirty: boolean,
) {
  const load = resolveEmbeddedFrameLoad(frame)
  return { ...load, address: load.syncedUrl && !addressDirty ? "sync" : "preserve" } as const
}

export function mergeBrowserQuickUrls(
  recentUrls: readonly string[],
  excludedOrigin?: string,
): BrowserQuickUrlEntry[] {
  const entries: BrowserQuickUrlEntry[] = []
  const seen = new Set<string>()
  const push = (raw: string, recent: boolean) => {
    const normalized = normalizeRecentBrowserUrl(raw)
    if (!normalized || seen.has(normalized) || isSameOriginBrowserEmbedTarget(normalized, excludedOrigin)) return
    seen.add(normalized)
    entries.push({ url: normalized, recent })
  }

  for (const recent of recentUrls) push(recent, true)
  for (const preset of DEFAULT_LOCAL_DEV_URLS) push(preset, false)
  return entries
}
