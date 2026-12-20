import { type CompiledWebpageNode, type CompiledWebpageAttribute } from "@opencorvus-ai/plugin"
import { SAFE_ATTRS } from "./skeleton-model"

export function pickLayoutStyles(styles: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!styles) return undefined
  const names = [
    "display",
    "position",
    "gridTemplateColumns",
    "gridTemplateRows",
    "flexDirection",
    "alignItems",
    "justifyContent",
    "gap",
    "padding",
    "margin",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "color",
    "background",
    "backgroundColor",
    "border",
    "borderRadius",
    "boxShadow",
  ]
  return Object.fromEntries(Object.entries(styles).filter(([name]) => names.includes(name)))
}

export function collectToken(
  name: string,
  value: string,
  colorCounts: Map<string, number>,
  fontCounts: Map<string, number>,
  spacingCounts: Map<string, number>,
  radiusCounts: Map<string, number>,
  shadowCounts: Map<string, number>,
): void {
  if (!value || value === "initial") return
  if (/color|background|border/i.test(name)) {
    for (const color of value.match(
      /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|\b(?:black|white|transparent|currentColor)\b/g,
    ) ?? [])
      increment(colorCounts, color)
  }
  if (/font/i.test(name)) increment(fontCounts, value)
  if (/gap|padding|margin|width|height|top|left|right|bottom|size|lineHeight/i.test(name)) {
    for (const spacing of value.match(/-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)/g) ?? []) increment(spacingCounts, spacing)
  }
  if (/radius/i.test(name)) increment(radiusCounts, value)
  if (/shadow/i.test(name)) increment(shadowCounts, value)
}

export function rankedTokens(counts: Map<string, number>): Array<{ value: string; count: number }> {
  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
}

export function increment(counts: Map<string, number>, value: string): void {
  counts.set(value, (counts.get(value) ?? 0) + 1)
}

export function inferInteractionKind(input: {
  tag: string
  role: string | undefined
  type: string | undefined
  ariaExpanded: string | undefined
  ariaHasPopup: string | undefined
  href: string | undefined
}): string | undefined {
  if (input.tag === "a" || input.href) return input.role === "tab" ? "tab-link" : "link"
  if (input.tag === "button" || input.role === "button") {
    if (input.role === "tab") return "tab"
    if (input.ariaHasPopup !== undefined) return "menu-trigger"
    if (input.ariaExpanded !== undefined) return "accordion-toggle"
    return "button"
  }
  if (input.tag === "input" && input.type === "search") return "search-input"
  if (input.tag === "input" || input.tag === "select" || input.tag === "textarea") return "form-control"
  if (input.role === "tab") return "tab"
  if (input.role === "menuitem") return "menu-item"
  return undefined
}

export function interactionImplementationHint(kind: string): string {
  if (kind === "tab" || kind === "tab-link")
    return "Model tabs as stateful selected keys and render tab panels conditionally."
  if (kind === "search-input") return "Wire to real input state and filter/search behavior or an explicit mock adapter."
  if (kind === "accordion-toggle") return "Wire aria-expanded to component state and hide/show the associated panel."
  if (kind === "menu-trigger" || kind === "menu-item")
    return "Implement with a real menu/dropdown component and keyboard-visible state."
  if (kind === "form-control") return "Represent value, loading, error, and disabled states explicitly."
  return "Implement as a real interactive element, not static copied markup."
}

export function isControlTag(tag: string): boolean {
  return ["button", "input", "select", "textarea", "option"].includes(tag)
}

export function flattenElements(root: CompiledWebpageNode): CompiledWebpageNode[] {
  const elements: CompiledWebpageNode[] = []
  walk(root, (node) => {
    if (node.type === "element") elements.push(node)
  })
  return elements
}

export function walk(
  node: CompiledWebpageNode,
  visit: (node: CompiledWebpageNode, parent: CompiledWebpageNode | undefined) => void,
  parent?: CompiledWebpageNode,
): void {
  visit(node, parent)
  for (const child of node.children ?? []) walk(child, visit, node)
}

export function visibleText(node: CompiledWebpageNode): string {
  if (node.type === "text") return node.text ?? ""
  return (node.children ?? []).map(visibleText).join(" ").replace(/\s+/g, " ").trim()
}

export function compactText(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, " ").trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export function classTokens(attrs: CompiledWebpageAttribute[] | undefined): string[] {
  const classAttr = attrs?.find((candidate) => candidate.name.toLowerCase() === "class")
  return classAttr?.classTokens ?? splitClasses(classAttr?.value)
}

export function splitClasses(value: string | undefined): string[] {
  return (
    value
      ?.split(/\s+/)
      .map((token) => token.trim())
      .filter(Boolean) ?? []
  )
}

export function attr(attrs: CompiledWebpageAttribute[] | undefined, name: string): string | undefined {
  return attrs?.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())?.value
}

export function toDataFieldName(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9]+/g, " ").trim()
  const words = cleaned ? cleaned.split(/\s+/) : ["field"]
  return words
    .map((word, index) =>
      index === 0 ? word.charAt(0).toLowerCase() + word.slice(1) : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join("")
}

export function normalizeTag(tag: string | undefined): string | undefined {
  if (!tag) return undefined
  const lower = tag.toLowerCase()
  if (!/^[a-z][a-z0-9-]*$/.test(lower)) return "div"
  return lower
}

export function isSafeAttr(name: string): boolean {
  if (SAFE_ATTRS.has(name)) return true
  if (name.startsWith("aria-") || name.startsWith("data-")) return true
  return false
}

export function isVoidTag(tag: string): boolean {
  return [
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "source",
    "track",
    "wbr",
  ].includes(tag)
}

export function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&")
}

export function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function toKebabCase(value: string): string {
  return value.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`)
}

export function toPascalCase(value: string): string {
  const result = value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")
  return result || "Surface"
}
