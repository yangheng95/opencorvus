export type WebEmbedViewportPresetID = "responsive" | "desktop" | "tablet" | "mobile"

export interface WebEmbedViewportPreset {
  id: WebEmbedViewportPresetID
  widthPx: number | null
  labelKey: string
  shortLabel: string
}

export const WEB_EMBED_VIEWPORT_PRESETS: readonly WebEmbedViewportPreset[] = [
  { id: "responsive", widthPx: null, labelKey: "browser_preview.viewport.responsive", shortLabel: "" },
  { id: "desktop", widthPx: 1280, labelKey: "browser_preview.viewport.desktop", shortLabel: "1280" },
  { id: "tablet", widthPx: 768, labelKey: "browser_preview.viewport.tablet", shortLabel: "768" },
  { id: "mobile", widthPx: 390, labelKey: "browser_preview.viewport.mobile", shortLabel: "390" },
]

export const RECENT_BROWSER_URLS_STORAGE_KEY = "opencorvus.browser.recentUrls"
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

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function readRecentBrowserUrls(
  storage: Pick<Storage, "getItem"> | undefined = defaultStorage(),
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
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = defaultStorage(),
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

export function mergeBrowserQuickUrls(
  recentUrls: readonly string[],
  currentOrigin?: string,
): BrowserQuickUrlEntry[] {
  const entries: BrowserQuickUrlEntry[] = []
  const seen = new Set<string>()
  const push = (raw: string, recent: boolean) => {
    const normalized = normalizeRecentBrowserUrl(raw)
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    entries.push({ url: normalized, recent })
  }

  for (const recent of recentUrls) push(recent, true)
  if (currentOrigin && /^https?:\/\//i.test(currentOrigin)) {
    push(`${currentOrigin.replace(/\/$/, "")}/ui`, false)
  }
  for (const preset of DEFAULT_LOCAL_DEV_URLS) push(preset, false)
  return entries
}
