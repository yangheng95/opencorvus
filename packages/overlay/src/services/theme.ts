// ── Theme Service ──
// Exported surface:
// sanitizeTheme(value) — supported theme id, or TypeError (it validates, not coerces)
// sanitizeZoom(value) — number clamped to [0.8, 1.6]
// applyTheme(theme) — writes the documentElement data-theme
// applyZoom(zoom) — writes --ui-scale CSS custom property via renderScale
// themeColor(element, token) — palette token as an rgba() color libraries can parse

import { currentUIScale } from "../utils/layout-tokens"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { getHostTransport } from "./host-transport-runtime"
import { sanitizeThemeForHost, type OverlayThemeID } from "./theme-registry"

// ── Constants ──

export const MIN_UI_ZOOM = 0.8
export const MAX_UI_ZOOM = 1.6

// ── themeColor ──
// Canvas-backed libraries (charts, terminals) parse only legacy CSS color
// syntax, while the palette is free to express a token as any CSS color —
// `color-mix()` among them, which an unregistered custom property hands over
// unevaluated. Let the browser evaluate the value and read it back as rgba().

let colorNormalizer: CanvasRenderingContext2D | undefined

function colorChannels(element: Element, token: `--${string}`, base?: string) {
  const value = getComputedStyle(element).getPropertyValue(token).trim()
  if (!value) throw new Error(`Theme color token is missing: ${token}`)
  if (!colorNormalizer) {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
    if (!context) throw new Error("Theme colors require a 2D canvas context")
    context.canvas.width = 1
    context.canvas.height = 1
    colorNormalizer = context
  }
  colorNormalizer.clearRect(0, 0, 1, 1)
  if (base) {
    colorNormalizer.fillStyle = base
    colorNormalizer.fillRect(0, 0, 1, 1)
  }
  colorNormalizer.fillStyle = value
  colorNormalizer.fillRect(0, 0, 1, 1)
  return colorNormalizer.getImageData(0, 0, 1, 1).data
}

export function themeColor(element: Element, token: `--${string}`): string {
  const [red, green, blue, alpha] = colorChannels(element, token)
  return `rgba(${red}, ${green}, ${blue}, ${(alpha / 255).toFixed(3)})`
}

// ── System theme media query ──
// Shared singleton,

const systemThemeMedia: MediaQueryList | null =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: light)")
    : null

// ── sanitizeTheme ──
// Validate against the canonical palette identifiers.

function sanitizeTheme(value: unknown): string {
  return sanitizeThemeForHost(value)
}

// ── sanitizeZoom ──
// - parse to float
// - NaN → 1
// - clamp to [MIN_UI_ZOOM (0.8), MAX_UI_ZOOM (1.6)]

export function sanitizeZoom(value: unknown): number {
  const next = Number.parseFloat(String(value ?? ""))
  return Number.isFinite(next) ? Math.min(Math.max(next, MIN_UI_ZOOM), MAX_UI_ZOOM) : 1
}

function resolveThemeValue(theme: string): string {
  const hostScopedTheme: OverlayThemeID = sanitizeThemeForHost(theme)
  if (hostScopedTheme === "system") {
    return systemThemeMedia?.matches ? "light" : "dark"
  }
  return hostScopedTheme
}

// ── applyTheme ──
// Writes the effective theme to the root palette owner.
// Does NOT update brand logos; those belong to the respective Solid components.

export function applyTheme(theme: string): void {
  if (typeof document === "undefined") return
  const sanitized = sanitizeTheme(theme)
  const effective = resolveThemeValue(sanitized)
  if (document.documentElement.dataset.theme !== effective) {
    document.documentElement.dataset.theme = effective
  }
}

/** Binary mode for embedded libraries comes from the active palette itself. */
export function appliedColorScheme(): "light" | "dark" {
  const scheme = getComputedStyle(document.documentElement).colorScheme
  if (scheme === "light" || scheme === "dark") return scheme
  throw new Error(`Overlay palette must declare a light or dark color-scheme: ${scheme}`)
}

/** Observe the effective palette applied to the document root and return its cleanup function. */
export function observeAppliedTheme(onchange: (theme: string) => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {}
  const root = document.documentElement
  let lastTheme: string | undefined
  const notify = () => {
    const next = root.dataset.theme || "light"
    if (next === lastTheme) return
    lastTheme = next
    onchange(next)
  }
  const observer = new MutationObserver(notify)
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] })
  notify()
  return () => observer.disconnect()
}

// ── applyZoom ──
// The full renderScale() also triggers pane layout and chat sizing. Those are
// side-effects. This service function covers
// only the CSS write portion that is safe to call from Solid components:
// document.documentElement.style.setProperty("--ui-scale", ...)
// Callers that need the full layout recalc should trigger it .

export function applyZoom(zoom: number): void {
  if (typeof document === "undefined") return
  const sanitized = sanitizeZoom(zoom)
  document.documentElement.style.setProperty("--ui-scale", sanitized.toFixed(3))
}

// ── Zoom step constant (

const ZOOM_STEP = 0.1

// ── setZoom ──
// Set zoom to an absolute value, sanitise, then call applyZoom.
// effects, which remain.

function setZoom(value: number): number {
  const next = sanitizeZoom(value)
  applyZoom(next)
  return next
}

// ── stepZoom ──
// Increment or decrement the current CSS-derived zoom by delta.

function stepZoom(delta: number): number {
  // Read the current zoom from the CSS custom property written by applyZoom.
  // We cannot read state.zoom directly without creating a circular
  // dependency, so we use the value stored in the CSS variable instead.
  const current = currentUIScale()
  const next = Math.round((current + delta) * 100) / 100
  return setZoom(next)
}

// ── handleZoomHotkey ──
// Handle Ctrl/Cmd +/−/0 keyboard shortcuts.

export function zoomIntent(event: KeyboardEvent): "in" | "out" | "reset" | undefined {
  if (event.defaultPrevented || isImeKeyboardEvent(event) || !(event.ctrlKey || event.metaKey) || event.altKey) return
  if (event.code === "Equal" || event.code === "NumpadAdd" || event.key === "+" || event.key === "=") return "in"
  if (event.code === "Minus" || event.code === "NumpadSubtract" || event.key === "-" || event.key === "_") return "out"
  if (event.code === "Digit0" || event.code === "Numpad0" || event.key === "0") return "reset"
}

export function handleZoomHotkey(event: KeyboardEvent): void {
  if (typeof window === "undefined" || !getHostTransport().capabilities.ui.overlayZoomHotkeys) return
  const intent = zoomIntent(event)
  if (!intent) return
  event.preventDefault()
  if (intent === "reset") setZoom(1)
  else stepZoom(intent === "in" ? ZOOM_STEP : -ZOOM_STEP)
}

/**
 * Register a listener for OS-level prefers-color-scheme changes.
 * Returns a cleanup function that removes the listener.
 */
export function installSystemThemeListener(onchange: () => void): () => void {
  if (!systemThemeMedia) return () => {}
  systemThemeMedia.addEventListener("change", onchange)
  return () => systemThemeMedia!.removeEventListener("change", onchange)
}

/** Toggle host devtools when the active transport exposes that native command. */
export async function toggleDevtools(): Promise<void> {
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["devtools.toggle"]) return
  await transport.native({ kind: "devtools.toggle" })
}

function terminalColor(host: HTMLElement, token: `--${string}`) {
  const [red, green, blue] = colorChannels(host, token, themeColor(host, "--surface-inset"))
  return "#" + [red, green, blue].map(channel => channel.toString(16).padStart(2, "0")).join("")
}

// Both the host and the contrast checker resolve the same palette roles.
type TerminalColors = {
  scheme: "dark" | "light"
  color: (token: `--${string}`, transparent?: boolean) => string
}

function terminalColors(source: HTMLElement | TerminalColors): TerminalColors {
  if ("scheme" in source) return source
  return {
    scheme: appliedColorScheme(),
    color: (token, transparent) => transparent ? themeColor(source, token) : terminalColor(source, token),
  }
}

// American National Standards Institute (ANSI) terminal foreground colors.
const terminalAnsi = {
  dark: {
    black: "#c4c4ce",
    red: "#ffb0ab",
    green: "#4ade80",
    yellow: "#facc15",
    blue: "#9ac9ff",
    magenta: "#d9b6ff",
    cyan: "#22d7f2",
    white: "#e4e4e7",
    brightBlack: "#d4d4dc",
    brightRed: "#ffc6c6",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#badcff",
    brightMagenta: "#e9ceff",
    brightCyan: "#67e8f9",
    brightWhite: "#fafafa",
  },
  light: {
    black: "#18181b",
    red: "#9f1212",
    green: "#0e5e2c",
    yellow: "#8f3e05",
    blue: "#1a42b8",
    magenta: "#6d1db5",
    cyan: "#07576e",
    white: "#3f3f46",
    brightBlack: "#47474f",
    brightRed: "#b0003a",
    brightGreen: "#1d6300",
    brightYellow: "#6e4c00",
    brightBlue: "#004e9e",
    brightMagenta: "#910a7a",
    brightCyan: "#005b52",
    brightWhite: "#27272a",
  },
} as const

export function terminalSearchDecorations(source: HTMLElement | TerminalColors) {
  const { color } = terminalColors(source)
  const accent = color("--accent")
  return {
    matchOverviewRuler: color("--text-muted"),
    activeMatchColorOverviewRuler: accent,
    matchBackground: color("--warn-dim"),
    activeMatchBackground: color("--accent-dim"),
    activeMatchBorder: accent,
  }
}

export function resolveTerminalTheme(source: HTMLElement | TerminalColors) {
  const { scheme, color } = terminalColors(source)
  const background = color("--surface-inset")
  return {
    background,
    foreground: color("--text"),
    cursor: color("--accent"),
    cursorAccent: background,
    selectionBackground: color("--terminal-selection", true),
    ...terminalAnsi[scheme],
  }
}
