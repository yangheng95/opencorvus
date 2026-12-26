import { generate, parse, walk } from "css-tree"
import { resolveTerminalTheme, terminalSearchDecorations } from "../src/services/theme"

export function tokenValues(body: string): Map<string, string> {
  const tokens = new Map<string, string>()
  walk(parse(body, { context: "declarationList" }), {
    visit: "Declaration",
    enter({ property, value }) {
      if (property.startsWith("--")) tokens.set(property, generate(value).trim())
    },
  })
  return tokens
}

// Web Content Accessibility Guidelines (WCAG) relative luminance for opaque sRGB.
function channels(hex: string): number[] {
  if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(hex)) {
    throw new Error(`Expected an opaque sRGB hex color, received ${hex}`)
  }
  const rgb = hex.length === 4 ? hex.slice(1).replace(/./g, "$&$&") : hex.slice(1)
  return [0, 2, 4].map(offset => Number.parseInt(rgb.slice(offset, offset + 2), 16) / 255)
}

function luminance(rgb: number[]): number {
  const linear = (channel: number) => {
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
}

export function contrastRatio(foreground: string, background: string): number {
  return channelContrast(channels(foreground), channels(background))
}

function channelContrast(foreground: number[], background: number[]) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function terminalBackground(value: string, inset: string): string {
  if (value.startsWith("#")) return value
  const tint = /^rgb\((\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)(%?)\)$/.exec(value)
  if (!tint) throw new Error(`Unsupported terminal background: ${value}`)
  const alpha = Number(tint[4]) / (tint[5] ? 100 : 1)
  if (!(alpha >= 0 && alpha <= 1)) throw new Error(`Invalid terminal alpha: ${value}`)
  const base = channels(inset)
  return "#" + tint.slice(1, 4).map((channel, i) =>
    Math.round(Number(channel) * alpha + base[i] * 255 * (1 - alpha)).toString(16).padStart(2, "0"),
  ).join("")
}

function terminalContrast(theme: "dark" | "light", resolve: (token: string) => string) {
  const inset = resolve("--surface-inset")
  const source = { scheme: theme, color: (token: string) => terminalBackground(resolve(token), inset) }
  const { background: base, selectionBackground, cursor, cursorAccent, foreground, ...ansi } = resolveTerminalTheme(source)
  const { matchBackground, activeMatchBackground } = terminalSearchDecorations(source)
  const palette = Object.entries(ansi)
  if (palette.length !== 16) throw new Error(`${theme}: expected 16 terminal ANSI colors`)
  const backgrounds = { background: base, selectionBackground, matchBackground, activeMatchBackground }
  return Object.entries(backgrounds).flatMap(([role, color]) => {
    const background = `${role} (${color})`
    return palette.map(([name, value]) => {
      const foreground = `ANSI ${name}`
      const ratio = contrastRatio(value, color)
      if (ratio < 4.5) {
        throw new Error(`${theme}: ${foreground} on ${background} has contrast ${ratio}:1, requires at least 4.5:1`)
      }
      return { foreground, background, ratio }
    })
  })
}

const contrastPairs = [
  ["--text-on-danger", "--danger-fill"],
  ["--text-on-danger", "--danger-fill-hover"],
  ["--text-muted", "--surface-inset"],
  ["--text-muted", "--dialog-inset"],
  ["--text-on-accent", "--accent"],
  ["--text-muted", "--surface-hover"],
  ["--bad", "--surface-inset"],
  ["--good", "--surface-inset"],
  ["--info", "--surface-inset"],
] as const

export function checkThemeContrast(theme: string, tokens: ReadonlyMap<string, string>) {
  function resolve(token: string, path: string[] = []): string {
    if (path.includes(token)) throw new Error(`${theme}: cyclic color reference ${[...path, token].join(" -> ")}`)
    const value = tokens.get(token)
    if (!value) throw new Error(`${theme}: missing color ${token}`)
    const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)
    return alias ? resolve(alias[1]!, [...path, token]) : value
  }

  const pairs = contrastPairs.map(([foreground, background]) => {
    const ratio = contrastRatio(resolve(foreground), resolve(background))
    if (ratio < 4.69) {
      throw new Error(`${theme}: ${foreground} on ${background} has contrast ${ratio}:1, requires at least 4.69:1`)
    }
    return { foreground, background, ratio }
  })
  const bad = channels(resolve("--bad"))
  const elevated = channels(resolve("--surface-elevated"))
  const tint = elevated.map((base, i) => bad[i] * 0.08 + base * 0.92)
  const ratio = channelContrast(bad, tint)
  const background = "8% --bad over --surface-elevated"
  if (ratio < 4.5) throw new Error(`${theme}: --bad on ${background} has contrast ${ratio}:1, requires at least 4.5:1`)
  const terminal = theme === "dark" || theme === "light" ? terminalContrast(theme, resolve) : []
  return [...pairs, { foreground: "--bad", background, ratio }, ...terminal]
}

// Only library layers can own a literal stack position. Application controls
// (including map fit/legend) and mixed selector lists still use Overlay roles.
const externalLayers = new Set([
  ".msg-artifact-pdf__annotations",
  ".msg-artifact-pdf__text-layer",
  ".msg-artifact-pdf__text-layer>:not(.markedContent)",
  ".msg-artifact-pdf__text-layer .markedContent span:not(.markedContent)",
  ".msg-artifact-map .maplibregl-canvas",
  ".msg-artifact-map .maplibregl-marker",
  ".msg-artifact-map .maplibregl-ctrl-group",
])

export function numericRoleViolations(source: string, weights: ReadonlySet<number>) {
  const violations: Array<{ line: number; property: string; value: string }> = []
  walk(parse(source, { positions: true }), {
    visit: "Declaration",
    enter(node) {
      const property = node.property.toLowerCase()
      if (property !== "z-index" && property !== "font-weight") return
      const value = generate(node.value)
      if (!Number.isFinite(Number(value))) return
      if (property === "font-weight" && weights.has(Number(value))) return
      const selectors = this.rule?.prelude
      if (
        property === "z-index" &&
        selectors?.type === "SelectorList" &&
        selectors.children.toArray().every((selector) => externalLayers.has(generate(selector)))
      ) return
      violations.push({ line: node.loc!.start.line, property, value })
    },
  })
  return violations
}
