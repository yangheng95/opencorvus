import { generate, parse, walk } from "css-tree"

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
function luminance(hex: string): number {
  if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(hex)) {
    throw new Error(`Expected an opaque sRGB hex color, received ${hex}`)
  }
  const rgb = hex.length === 4 ? hex.slice(1).replace(/./g, "$&$&") : hex.slice(1)
  const linear = (offset: number) => {
    const channel = Number.parseInt(rgb.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4)
}

export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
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

  return contrastPairs.map(([foreground, background]) => {
    const ratio = contrastRatio(resolve(foreground), resolve(background))
    if (ratio < 4.69) {
      throw new Error(`${theme}: ${foreground} on ${background} has contrast ${ratio}:1, requires at least 4.69:1`)
    }
    return { foreground, background, ratio }
  })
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
