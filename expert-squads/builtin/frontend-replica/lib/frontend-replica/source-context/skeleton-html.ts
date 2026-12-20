import { webpageRenderFacts, requireRenderableCapture } from "@opencorvus-ai/plugin"
import {
  type CompiledWebpageStructure,
  type CompiledWebpageNode,
  type CompiledWebpageAssetGraph,
  type CompiledWebpageAttribute,
} from "@opencorvus-ai/plugin"
import { type WebCloneSourceSkeletonManifest, TRANSPARENT_TAGS } from "./skeleton-model"
import { escapeAttr, escapeText, normalizeTag, isVoidTag, isSafeAttr, toPascalCase } from "./source-tree"
import { type WebCloneSegment } from "./schema"

export function renderHtmlDocument(
  pageIr: CompiledWebpageStructure,
  body: string,
  componentHints: WebCloneSourceSkeletonManifest["componentHints"],
): string {
  requireRenderableCapture(Boolean(body.trim()))
  const hints = componentHints
    .map((hint) => `    <!-- ${hint.name}: ${hint.kind}, segment=${hint.sourceSegmentId}, node=${hint.rootNodeId} -->`)
    .join("\n")
  return [
    "<!doctype html>",
    `<html lang="en" data-source-sha256="${escapeAttr(pageIr.source.inputSha256)}">`,
    "  <head>",
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${escapeText(pageIr.source.title ?? "Webpage source skeleton")}</title>`,
    '    <link rel="stylesheet" href="./critical.css">',
    "  </head>",
    '  <body data-reference-image="../reference.png">',
    "    <!-- Component hints for LLM framework generation. Keep these semantic boundaries when porting. -->",
    hints,
    body,
    "  </body>",
    "</html>",
    "",
  ].join("\n")
}

export function renderChildren(
  nodes: CompiledWebpageNode[],
  assetGraph: CompiledWebpageAssetGraph,
  segmentByNode: Map<string, string>,
  indent: number,
): string {
  return nodes
    .map((node) => renderNode(node, assetGraph, segmentByNode, indent))
    .filter(Boolean)
    .join("\n")
}

function renderNode(
  node: CompiledWebpageNode,
  assetGraph: CompiledWebpageAssetGraph,
  segmentByNode: Map<string, string>,
  indent: number,
): string {
  const pad = " ".repeat(indent)
  if (node.type === "text") return node.text?.trim() ? `${pad}${escapeText(node.text)}` : ""
  if (node.type !== "element") return ""
  const tag = normalizeTag(node.tag)
  if (!tag) return ""
  if (TRANSPARENT_TAGS.has(tag)) return renderChildren(node.children ?? [], assetGraph, segmentByNode, indent)
  if (!webpageRenderFacts(node).render) return ""
  const attrs = renderAttributes(node, assetGraph, segmentByNode)
  const children = renderChildren(node.children ?? [], assetGraph, segmentByNode, indent + 2)
  if (!children.trim() && isVoidTag(tag)) return `${pad}<${tag}${attrs}>`
  if (!children.trim()) return `${pad}<${tag}${attrs}></${tag}>`
  return `${pad}<${tag}${attrs}>\n${children}\n${pad}</${tag}>`
}

function renderAttributes(
  node: CompiledWebpageNode,
  assetGraph: CompiledWebpageAssetGraph,
  segmentByNode: Map<string, string>,
): string {
  const attrs: Array<[string, string]> = []
  attrs.push(["data-source-node-id", node.id])
  const segmentId = segmentByNode.get(node.id)
  if (segmentId) attrs.push(["data-source-segment-id", segmentId])
  if (node.layout?.role) attrs.push(["data-source-role", node.layout.role])
  for (const attr of node.attrs ?? []) {
    const rendered = renderAttribute(attr, assetGraph)
    if (rendered) attrs.push(rendered)
  }
  if (node.layout?.href && !attrs.some(([name]) => name === "href")) attrs.push(["href", node.layout.href])
  if (node.layout?.imageAlt && !attrs.some(([name]) => name === "alt")) attrs.push(["alt", node.layout.imageAlt])
  if (node.layout?.imageSrc && !attrs.some(([name]) => name === "src")) attrs.push(["src", node.layout.imageSrc])
  return attrs.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join("")
}

function renderAttribute(
  attr: CompiledWebpageAttribute,
  assetGraph: CompiledWebpageAssetGraph,
): [string, string] | undefined {
  if (!isSafeAttr(attr.name)) return undefined
  if (attr.assetId) {
    const asset = assetGraph.assets.find((candidate) => candidate.id === attr.assetId)
    if (!asset) return undefined
    if (attr.name === "src" || attr.name === "href") return [attr.name, `../${asset.path.replaceAll("\\", "/")}`]
    return [`data-asset-${attr.name.toLowerCase()}`, `../${asset.path.replaceAll("\\", "/")}`]
  }
  if (attr.value === undefined) return undefined
  return [attr.name, attr.value]
}

export function renderSkeletonReadme(
  pageIr: CompiledWebpageStructure,
  manifest: WebCloneSourceSkeletonManifest,
): string {
  return [
    "# Source Skeleton Evidence",
    "",
    "This directory is the only development-facing webpage clone seed.",
    "",
    "Use these files:",
    "",
    "- `index.html`: semantic source skeleton with source node/segment ids.",
    "- `critical.css`: reachable stylesheet rules plus computed-style evidence rules.",
    "- `full-source.css`: complete stylesheet evidence sidecar for targeted lookup.",
    "- `used-selectors.json`: selector reachability evidence from the skeleton nodes.",
    "- `../source-ir/component-tree.json`: semantic component boundary evidence.",
    "- `../source-ir/content-model.json`: visible text, repeated structures, tables, lists, cards, controls, links, and media.",
    "- `../source-ir/layout-map.json`: source-node bounds and key computed styles.",
    "- `../source-ir/style-tokens.json`: color, typography, spacing, radius, and shadow candidates.",
    "- `../source-ir/style-profile.json`: region-scoped style source with component bounds, computed style summaries, selector refs, assets, and source-node ids.",
    "- `../source-ir/interaction-hints.json`: links, buttons, inputs, tabs, dropdowns, search, and accordion candidates.",
    "- `../assets/manifest.json`: asset sidecar index. `data-asset-*` attributes in `index.html` point to dense values moved out of HTML, including SVG `path` geometry under `../assets/svg/*.path.txt`.",
    "- `../reference.png`: visual truth for final screenshot regression.",
    "- `skeleton-manifest.json`: source coverage and component hints.",
    "",
    "Generate maintainable project source from this skeleton and IR; do not use runtime replay or generated runnable project code as the implementation seed.",
    "",
    "Generation workflow:",
    "",
    "1. Read this README, `../source-ir/component-tree.json`, `../source-ir/content-model.json`, `../source-ir/style-profile.json`, `../source-ir/style-tokens.json`, and `critical.css` first.",
    "2. Use `index.html` for exact hierarchy and `full-source.css` only for targeted missing CSS detail.",
    "3. Convert semantic regions into the target framework's normal components.",
    "4. Preserve useful class names, source ids, visible text, links, assets, `data-asset-*` sidecar references, and data table/list structure.",
    "5. Move repeated rows/cards into data arrays and typed models.",
    "6. Use `../reference.png` for visual acceptance after implementation.",
    "",
    `Source title: ${pageIr.source.title ?? "unknown"}`,
    `Source URL: ${pageIr.source.url ?? "unknown"}`,
    `CSS assets: ${manifest.stats.cssAssetCount}, reachable CSS rules: ${manifest.stats.reachableCssRuleCount}, computed style rules: ${manifest.stats.computedStyleRuleCount}`,
    `Critical CSS bytes: ${manifest.stats.criticalCssBytes}, full source CSS bytes: ${manifest.stats.fullSourceCssBytes}`,
    "",
  ].join("\n")
}

export function buildSegmentLookup(segments: WebCloneSegment[]): Map<string, string> {
  const lookup = new Map<string, string>()
  for (const segment of segments) {
    lookup.set(segment.rootNodeId, segment.id)
  }
  return lookup
}

export function componentName(segment: WebCloneSegment): string {
  const text = segment.textPreview[0]
    ?.replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(" ")
  const base = text || segment.tag || "surface"
  return `${toPascalCase(base)}Skeleton`
}

export function inferSkeletonKind(segment: WebCloneSegment): string {
  const tags = segment.nodeOutline.map((node) => node.tag).filter(Boolean)
  if (segment.tag === "header" || segment.tag === "nav" || tags.includes("nav")) return "navigation"
  if (tags.includes("table")) return "table"
  if (tags.includes("form") || tags.includes("input") || tags.includes("button") || tags.includes("select"))
    return "controls"
  if (tags.includes("ul") || tags.includes("ol") || tags.includes("li")) return "list"
  if (segment.strategy === "canvas-raster" || segment.strategy === "svg-inline") return "asset-backed-visual"
  return "content"
}

export function findFirstElement(node: CompiledWebpageNode, tag: string): CompiledWebpageNode | undefined {
  if (node.type === "element" && node.tag?.toLowerCase() === tag) return node
  for (const child of node.children ?? []) {
    const found = findFirstElement(child, tag)
    if (found) return found
  }
  return undefined
}

export function countRenderedElements(node: CompiledWebpageNode): number {
  let count = 0
  const tag = node.tag?.toLowerCase() ?? ""
  if (node.type === "element" && !webpageRenderFacts(node).render) return 0
  if (node.type === "element" && !TRANSPARENT_TAGS.has(tag)) count++
  for (const child of node.children ?? []) count += countRenderedElements(child)
  return count
}

export function countComputedStyleRules(node: CompiledWebpageNode): number {
  let count = node.type === "element" && node.layout?.styles && Object.keys(node.layout.styles).length > 0 ? 1 : 0
  for (const child of node.children ?? []) count += countComputedStyleRules(child)
  return count
}
