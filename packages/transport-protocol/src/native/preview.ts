import { isNonBlankString, finiteNumber } from "./value"

export interface BrowserPreviewNativeBounds {
  x: number
  y: number
  width: number
  height: number
}

export const BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS = ["back", "forward", "reload"] as const

export type BrowserPreviewNativeNavigationAction = (typeof BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS)[number]

export interface BrowserPreviewNativeSelection {
  x: number
  y: number
  width: number
  height: number
  label: string
  tagName?: string
  selector?: string
  jsPath?: string
  domPath?: string
  textPreview?: string
  role?: string
  accessibleName?: string
  pageUrl?: string
  pageTitle?: string
  sourceHint?: string
  computedColor?: string
  computedFont?: string
  anchorX?: number
  anchorY?: number
  capturedAt?: number
}

/**
 * Localized labels passed into the injected guest comment panel so its DOM
 * overlay renders in the overlay's active language.
 */
export interface BrowserPreviewNativeSelectionLabels {
  page: string
  target: string
  source: string
  color: string
  font: string
  placeholder: string
  cancel: string
  send: string
  label: string
  annotate: string
  contextHint: string
}

/**
 * Resolved semantic colors copied from the active Overlay client into the
 * injected Browser annotation runtime. The guest WebView cannot inherit CSS
 * custom properties from its parent document, so this is the single palette
 * bridge rather than a second theme definition.
 */
export interface BrowserPreviewNativeSelectionPalette {
  surface: string
  surfaceInset: string
  surfaceHover: string
  text: string
  textMuted: string
  border: string
  accent: string
  accentDim: string
  accentRing: string
  shadow: string
}

export interface BrowserPreviewNativeSelectionPresentation {
  labels: BrowserPreviewNativeSelectionLabels
  palette: BrowserPreviewNativeSelectionPalette
}

/**
 * Discriminated result returned by `browserPreview.selection.take`.
 * - `kind: "waiting"` — no selection yet, keep polling.
 * - `kind: "comment"` — user wrote a comment in the injected panel; host writes it to the composer.
 * - `kind: "canceled"` — user exited selection mode.
 */
export type BrowserPreviewNativeSelectionResult =
  | { kind: "waiting" }
  | { kind: "comment"; selection: BrowserPreviewNativeSelection; comment: string }
  | { kind: "canceled" }

export interface BrowserPreviewNativePage {
  url: string
  title: string
  annotationRequested: boolean
  interactionReady: boolean
}

export function isBrowserPreviewSurfaceID(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_:-]{1,160}$/.test(value)
}

export function isHttpBrowserPreviewUrl(value: unknown): value is string {
  if (!isNonBlankString(value)) return false
  try {
    const url = new URL(value)
    if (url.port === "0") return false
    const host = url.hostname.toLowerCase().replace(/\.+$/, "")
    if (["tauri.localhost", "ipc.localhost"].some((internal) => host === internal || host.endsWith("." + internal))) {
      return false
    }
    return !url.username && !url.password && (url.protocol === "http:" || url.protocol === "https:")
  } catch {
    return false
  }
}

const BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS = [
  "page",
  "target",
  "source",
  "color",
  "font",
  "placeholder",
  "cancel",
  "send",
  "label",
  "annotate",
  "contextHint",
] as const

const BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS = [
  "surface",
  "surfaceInset",
  "surfaceHover",
  "text",
  "textMuted",
  "border",
  "accent",
  "accentDim",
  "accentRing",
  "shadow",
] as const

function isBrowserPreviewNativeSelectionLabels(value: unknown): value is BrowserPreviewNativeSelectionLabels {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const labels = value as Record<string, unknown>
  const keys = Object.keys(labels)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.every((key) => isNonBlankString(labels[key]))
  )
}

function isBrowserPreviewNativeSelectionPalette(value: unknown): value is BrowserPreviewNativeSelectionPalette {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const palette = value as Record<string, unknown>
  const keys = Object.keys(palette)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.every((key) => isNonBlankString(palette[key]))
  )
}

export function isBrowserPreviewNativeSelectionPresentation(
  value: unknown,
): value is BrowserPreviewNativeSelectionPresentation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const presentation = value as Record<string, unknown>
  const keys = Object.keys(presentation)
  return (
    keys.length === 2 &&
    keys.includes("labels") &&
    keys.includes("palette") &&
    isBrowserPreviewNativeSelectionLabels(presentation["labels"]) &&
    isBrowserPreviewNativeSelectionPalette(presentation["palette"])
  )
}

export function isBrowserPreviewNativeBounds(value: unknown): value is BrowserPreviewNativeBounds {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  return (
    finiteNumber(obj["x"]) &&
    finiteNumber(obj["y"]) &&
    finiteNumber(obj["width"]) &&
    finiteNumber(obj["height"]) &&
    (obj["width"] as number) > 0 &&
    (obj["height"] as number) > 0
  )
}

const NATIVE_SELECTION_IDENTITY_KEYS = ["selector", "jsPath", "domPath", "pageUrl"] as const
const NATIVE_SELECTION_IDENTITY_LIMIT = 16_384
const NATIVE_SELECTION_TEXT_KEYS = [
  "tagName",
  "textPreview",
  "role",
  "accessibleName",
  "pageTitle",
  "sourceHint",
  "computedColor",
  "computedFont",
] as const

const NATIVE_SELECTION_NUMBER_KEYS = ["anchorX", "anchorY", "capturedAt"] as const

const NATIVE_SELECTION_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "label",
  ...NATIVE_SELECTION_IDENTITY_KEYS,
  ...NATIVE_SELECTION_TEXT_KEYS,
  ...NATIVE_SELECTION_NUMBER_KEYS,
] as const

function truncateCodePoints(value: string, maximum: number): string {
  return Array.from(value).slice(0, maximum).join("")
}

function parseNativeSelection(value: unknown): BrowserPreviewNativeSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const selection = value as Record<string, unknown>
  if (Object.keys(selection).some((key) => !(NATIVE_SELECTION_KEYS as readonly string[]).includes(key))) return null
  if (
    typeof selection.x !== "number" ||
    !Number.isFinite(selection.x) ||
    typeof selection.y !== "number" ||
    !Number.isFinite(selection.y) ||
    typeof selection.width !== "number" ||
    !Number.isFinite(selection.width) ||
    selection.width <= 0 ||
    typeof selection.height !== "number" ||
    !Number.isFinite(selection.height) ||
    selection.height <= 0 ||
    typeof selection.label !== "string" ||
    !selection.label.trim()
  ) {
    return null
  }
  const result: BrowserPreviewNativeSelection = {
    x: selection.x,
    y: selection.y,
    width: selection.width,
    height: selection.height,
    label: truncateCodePoints(selection.label.trim(), 200),
  }
  for (const key of NATIVE_SELECTION_IDENTITY_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "string") return null
    // A valid identity can use two UTF-16 units per code point.
    if (candidate.length > 2 * NATIVE_SELECTION_IDENTITY_LIMIT) return null
    if (candidate.length > NATIVE_SELECTION_IDENTITY_LIMIT && Array.from(candidate).length > NATIVE_SELECTION_IDENTITY_LIMIT) {
      return null
    }
    if (candidate.trim()) result[key] = candidate
  }
  for (const key of NATIVE_SELECTION_TEXT_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "string") return null
    const normalized = candidate.trim()
    if (normalized) result[key] = truncateCodePoints(normalized, 500)
  }
  for (const key of NATIVE_SELECTION_NUMBER_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) return null
    result[key] = candidate
  }
  return result
}

export function decodePreviewSelection(result: unknown): BrowserPreviewNativeSelectionResult {
  if (result === null) return { kind: "waiting" }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview selection result kind is invalid")
  }
  const r = result as Record<string, unknown>
  if (r.kind === "canceled" && Object.keys(r).length === 1) return { kind: "canceled" }
  if (r.kind === "comment") {
    const keys = Object.keys(r)
    if (keys.length !== 3 || !keys.includes("kind") || !keys.includes("selection") || !keys.includes("comment")) {
      throw new TypeError("browser preview selection comment result is invalid")
    }
    const selection = parseNativeSelection(r.selection)
    const comment = typeof r.comment === "string" ? r.comment.trim() : ""
    if (comment.length > 4000 || Array.from(comment).length > 2000) {
      throw new TypeError("browser preview selection comment exceeds 2000 code points")
    }
    if (selection && comment) return { kind: "comment", selection, comment }
    throw new TypeError("browser preview selection comment result is invalid")
  }
  throw new TypeError("browser preview selection result kind is invalid")
}

export function decodePreviewPage(result: unknown): BrowserPreviewNativePage | null {
  if (result === null) return null
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview current page result is invalid")
  }
  const page = result as Record<string, unknown>
  const keys = Object.keys(page)
  if (
    keys.length !== 4 ||
    !keys.includes("url") ||
    !keys.includes("title") ||
    !keys.includes("annotationRequested") ||
    !keys.includes("interactionReady") ||
    typeof page.url !== "string" ||
    !page.url.trim() ||
    typeof page.title !== "string" ||
    typeof page.annotationRequested !== "boolean" ||
    typeof page.interactionReady !== "boolean"
  ) {
    throw new TypeError("browser preview current page result is invalid")
  }
  return {
    url: page.url.trim(),
    title: page.title.trim(),
    annotationRequested: page.annotationRequested,
    interactionReady: page.interactionReady,
  }
}
