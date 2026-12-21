import path from "node:path"
import fs from "node:fs/promises"
import { type CompiledWebpageAssetGraph, type CompiledWebpageNode } from "@opencorvus-ai/plugin"
import { type CssBundle, type CssRuleEvidence } from "./skeleton-model"
import { toKebabCase, cssEscape, walk, normalizeTag, splitClasses } from "./source-tree"

export async function renderSkeletonCssBundle(
  outputDir: string,
  assetGraph: CompiledWebpageAssetGraph,
  root: CompiledWebpageNode,
): Promise<CssBundle> {
  const base = [
    "/* Source skeleton CSS.",
    "   This critical file contains reachable stylesheet rules plus computed-style evidence rules.",
    "   Full stylesheet evidence remains in full-source.css. */",
    "",
    "* { box-sizing: border-box; }",
    "[data-source-node-id] { min-width: 0; }",
    "",
  ]
  const fullChunks = [
    "/* Full source CSS sidecar.",
    "   Keep this as evidence. Projected implementation consumers declared by the active expert-squad package should start from critical.css and source-ir/*.json, then inspect this only for missing details. */",
    "",
  ]
  const cssAssets = assetGraph.assets.filter((asset) => asset.kind === "css")
  const nodeIndex = buildSelectorNodeIndex(root)
  const rules: CssRuleEvidence[] = []
  const criticalRules: string[] = []
  for (const asset of cssAssets) {
    const assetPath = path.join(outputDir, asset.path)
    const content = await fs.readFile(assetPath, "utf8")
    fullChunks.push(`/* CSS asset ${asset.id}: ${asset.path}, ${asset.bytes} bytes */`)
    fullChunks.push(content)
    fullChunks.push("")
    const extracted = extractReachableCssRules(content, asset.id, asset.path, nodeIndex)
    rules.push(...extracted.rules)
    criticalRules.push(...extracted.css)
  }
  const computedRules: string[] = []
  collectComputedStyleRules(root, computedRules)
  if (criticalRules.length > 0) {
    base.push("/* Reachable original CSS rules. */")
    base.push(...criticalRules)
    base.push("")
  }
  if (computedRules.length > 0) {
    base.push(COMPUTED_STYLE_HEADER)
    base.push(...computedRules)
  }
  const reachableRules = rules.filter((rule) => rule.reachable).length
  return {
    criticalCss: base.join("\n"),
    fullSourceCss: fullChunks.join("\n"),
    usedSelectors: {
      version: 1,
      purpose: "web-clone-css-selector-reachability",
      rules,
      stats: {
        totalRules: rules.length,
        reachableRules,
        unreachableRules: rules.length - reachableRules,
      },
    },
  }
}

export function renderStylesheetIndex(): string {
  return [
    "/* Stylesheet index. Projected implementation consumers declared by the active expert-squad package should read critical.css first, then inspect full-source.css only for additional style detail. */",
    "@import url('./critical.css');",
    "",
  ].join("\n")
}

function collectComputedStyleRules(node: CompiledWebpageNode, rules: string[]): void {
  if (node.type === "element" && node.layout?.styles && Object.keys(node.layout.styles).length > 0) {
    const declarations = Object.entries(node.layout.styles)
      .filter(([, value]) => value !== undefined && value !== "" && value !== "initial")
      .map(([name, value]) => `  ${toKebabCase(name)}: ${value};`)
      .join("\n")
    if (declarations) {
      rules.push(`[data-source-node-id="${cssEscape(node.id)}"] {\n${declarations}\n}`)
    }
  }
  for (const child of node.children ?? []) collectComputedStyleRules(child, rules)
}

function buildSelectorNodeIndex(root: CompiledWebpageNode) {
  const ids = new Map<string, string[]>()
  const classes = new Map<string, string[]>()
  const tags = new Map<string, string[]>()
  const attrs = new Map<string, string[]>()
  walk(root, (node) => {
    if (node.type !== "element") return
    const tag = normalizeTag(node.tag)
    if (tag) addIndex(tags, tag, node.id)
    for (const attribute of node.attrs ?? []) {
      const name = attribute.name.toLowerCase()
      if (name === "id" && attribute.value) addIndex(ids, attribute.value, node.id)
      if (name === "class")
        for (const token of attribute.classTokens ?? splitClasses(attribute.value)) addIndex(classes, token, node.id)
      addIndex(attrs, name, node.id)
    }
  })
  return { ids, classes, tags, attrs }
}

function extractReachableCssRules(
  css: string,
  assetId: string,
  assetPath: string,
  nodeIndex: ReturnType<typeof buildSelectorNodeIndex>,
): { css: string[]; rules: CssRuleEvidence[] } {
  const output: string[] = []
  const rules: CssRuleEvidence[] = []
  for (const rule of splitCssRules(css)) {
    if (rule.prelude.startsWith("@")) {
      if (/^@(media|supports|container)\b/i.test(rule.prelude)) {
        const nested = extractReachableCssRules(rule.body, assetId, assetPath, nodeIndex)
        rules.push(...nested.rules)
        if (nested.css.length > 0) output.push(`${rule.prelude} {\n${nested.css.join("\n")}\n}`)
      }
      continue
    }
    const selectors = rule.prelude
      .split(",")
      .map((selector) => selector.trim())
      .filter(Boolean)
    const matchedBy = new Set<string>()
    for (const selector of selectors) {
      for (const nodeId of matchSelectorAtoms(selector, nodeIndex)) matchedBy.add(nodeId)
    }
    const reachable = matchedBy.size > 0 || selectors.some(isGlobalSelector)
    rules.push({ selector: rule.prelude, assetId, assetPath, reachable, matchedBy: Array.from(matchedBy).slice(0, 6) })
    const criticalBody = compactCriticalCssBody(rule.body)
    if (reachable && criticalBody) output.push(`${rule.prelude} {${criticalBody}}`)
  }
  return { css: output, rules }
}

function compactCriticalCssBody(body: string): string {
  const declarations = splitCssDeclarations(body)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colon = part.indexOf(":")
      if (colon <= 0) return undefined
      const property = part.slice(0, colon).trim()
      const value = part.slice(colon + 1).trim()
      if (!property || !value) return undefined
      if (!isCriticalCssProperty(property, value)) return undefined
      return `${property}: ${value};`
    })
    .filter((part): part is string => Boolean(part))
  return declarations.join(" ")
}

function splitCssDeclarations(body: string): string[] {
  const declarations: string[] = []
  let start = 0
  let parenDepth = 0
  let quote: string | undefined
  for (let index = 0; index < body.length; index++) {
    const char = body[index]
    const prev = body[index - 1]
    if (quote) {
      if (char === quote && prev !== "\\") quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "(") {
      parenDepth++
      continue
    }
    if (char === ")") {
      parenDepth = Math.max(0, parenDepth - 1)
      continue
    }
    if (char === ";" && parenDepth === 0) {
      declarations.push(body.slice(start, index))
      start = index + 1
    }
  }
  const tail = body.slice(start)
  if (tail.trim()) declarations.push(tail)
  return declarations
}

function isCriticalCssProperty(property: string, value: string): boolean {
  const name = property.toLowerCase()
  if (name.startsWith("--")) {
    return /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)\b|font|radius|shadow|color/i.test(
      value,
    )
  }
  return /^(display|position|inset|top|right|bottom|left|z-index|box-sizing|width|height|min-width|min-height|max-width|max-height|margin|margin-.+|padding|padding-.+|gap|row-gap|column-gap|grid|grid-.+|flex|flex-.+|place-.+|align-.+|justify-.+|font|font-.+|line-height|letter-spacing|text-.+|white-space|color|background|background-.+|border|border-.+|border-radius|box-shadow|opacity|overflow|overflow-.+|transform|object-fit|object-position|visibility|pointer-events)$/.test(
    name,
  )
}

function splitCssRules(css: string): Array<{ prelude: string; body: string }> {
  const rules: Array<{ prelude: string; body: string }> = []
  let start = 0
  let open = -1
  let depth = 0
  let quote: string | undefined
  for (let i = 0; i < css.length; i++) {
    const char = css[i]
    const prev = css[i - 1]
    if (quote) {
      if (char === quote && prev !== "\\") quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "{") {
      if (depth === 0) open = i
      depth++
      continue
    }
    if (char === "}") {
      depth--
      if (depth === 0 && open >= 0) {
        const prelude = css.slice(start, open).trim()
        const body = css.slice(open + 1, i).trim()
        if (prelude && body) rules.push({ prelude, body })
        start = i + 1
        open = -1
      }
    }
  }
  return rules
}

function matchSelectorAtoms(selector: string, nodeIndex: ReturnType<typeof buildSelectorNodeIndex>): string[] {
  const stripped = selector.replace(/::?[a-zA-Z-]+(?:\([^)]*\))?/g, "").replace(/\[[^\]]+\]/g, (match) => {
    const name = match
      .slice(1, -1)
      .split(/[~|^$*]?=/)[0]
      ?.trim()
    return name ? `[${name}]` : ""
  })
  const matches = new Set<string>()
  for (const id of stripped.match(/#[a-zA-Z0-9_-]+/g) ?? []) {
    for (const nodeId of nodeIndex.ids.get(id.slice(1)) ?? []) matches.add(nodeId)
  }
  for (const className of stripped.match(/\.[a-zA-Z0-9_-]+/g) ?? []) {
    for (const nodeId of nodeIndex.classes.get(className.slice(1)) ?? []) matches.add(nodeId)
  }
  for (const attrName of stripped.match(/\[[a-zA-Z0-9_:-]+\]/g) ?? []) {
    for (const nodeId of nodeIndex.attrs.get(attrName.slice(1, -1).toLowerCase()) ?? []) matches.add(nodeId)
  }
  for (const tag of stripped.match(/(^|[\s>+~])([a-zA-Z][a-zA-Z0-9-]*)/g) ?? []) {
    const normalized = normalizeTag(
      tag
        .trim()
        .replace(/^[>+~]/, "")
        .trim(),
    )
    if (!normalized || ["not", "is", "where", "has"].includes(normalized)) continue
    for (const nodeId of nodeIndex.tags.get(normalized) ?? []) matches.add(nodeId)
  }
  return Array.from(matches)
}

function isGlobalSelector(selector: string): boolean {
  const normalized = selector.trim()
  return normalized === "*" || /^(html|body|:root)\b/.test(normalized)
}

function addIndex(index: Map<string, string[]>, key: string, nodeId: string): void {
  const list = index.get(key) ?? []
  list.push(nodeId)
  index.set(key, list)
}

const COMPUTED_STYLE_HEADER = "/* Browser computed-style evidence rules keyed by source node id. */"

export function countComputedStyleRules(criticalCss: string): number {
  const emitted = criticalCss.split(COMPUTED_STYLE_HEADER)[1] ?? ""
  return (emitted.match(/^\[data-source-node-id=/gm) ?? []).length
}
