export function requiredThemeColor(element: Element, token: `--${string}`): string {
  const value = getComputedStyle(element).getPropertyValue(token).trim()
  if (!value) throw new Error(`Interactive artifact theme token is missing: ${token}`)
  return value
}

const DARK_CATEGORICAL_PALETTE = [
  "#38bdf8",
  "#34d399",
  "#fbbf24",
  "#f87171",
  "#a78bfa",
  "#fb923c",
  "#f472b6",
  "#2dd4bf",
  "#a3e635",
  "#818cf8",
  "#e879f9",
  "#facc15",
] as const

const LIGHT_CATEGORICAL_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#ea580c",
  "#db2777",
  "#0d9488",
  "#65a30d",
  "#4f46e5",
  "#c026d3",
  "#0284c7",
] as const

function parseRgbChannels(color: string): [number, number, number] | null {
  const value = color.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const raw = hex[1]!
    if (raw.length === 3) {
      return [
        parseInt(raw[0]! + raw[0]!, 16),
        parseInt(raw[1]! + raw[1]!, 16),
        parseInt(raw[2]! + raw[2]!, 16),
      ]
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(value)
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  }
  return null
}

export function isDarkSurfaceColor(surfaceColor: string): boolean {
  const rgb = parseRgbChannels(surfaceColor)
  if (!rgb) return false
  const [r, g, b] = rgb.map((channel) => {
    const s = Math.max(0, Math.min(255, channel)) / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  return luminance < 0.45
}

/**
 * Single-source theme-aware 12-color categorical palette shared by Vega-Lite
 * chart rendering, PNG/SVG export, network graphs, and map markers.
 */
export function categoricalChartPalette(surfaceColor: string): string[] {
  return [...(isDarkSurfaceColor(surfaceColor) ? DARK_CATEGORICAL_PALETTE : LIGHT_CATEGORICAL_PALETTE)]
}

export type ArtifactVisualTheme = {
  accent: string
  background: string
  border: string
  danger: string
  font: string
  good: string
  muted: string
  palette: string[]
  surface: string
  text: string
  textStrong: string
  warning: string
}

export function artifactVisualTheme(element: Element): ArtifactVisualTheme {
  const required = (token: `--${string}`) => requiredThemeColor(element, token)
  const accent = required("--accent")
  const good = required("--good")
  const warning = required("--warn")
  const danger = required("--bad")
  const muted = required("--text-soft")
  const surface = required("--surface")
  return {
    accent,
    background: required("--surface-inset"),
    border: required("--border"),
    danger,
    font: required("--font"),
    good,
    muted,
    palette: categoricalChartPalette(surface),
    surface,
    text: required("--text"),
    textStrong: required("--text-strong"),
    warning,
  }
}
