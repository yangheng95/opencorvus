import { type CompiledWebpageNode, type CompiledWebpageAssetGraph } from "@opencorvus-ai/plugin"
import {
  walk,
  normalizeTag,
  compactText,
  visibleText,
  toDataFieldName,
  attr,
  classTokens,
  isControlTag,
} from "./source-tree"

export function extractTableModel(node: CompiledWebpageNode) {
  const headers: string[] = []
  const rows: string[][] = []
  walk(node, (candidate) => {
    if (candidate.type !== "element") return
    const tag = normalizeTag(candidate.tag)
    if (tag === "th") headers.push(compactText(visibleText(candidate), 80))
    if (tag === "tr") {
      const cells = (candidate.children ?? [])
        .filter((child) => child.type === "element" && ["td", "th"].includes(normalizeTag(child.tag) ?? ""))
        .map((child) => compactText(visibleText(child), 80))
        .filter(Boolean)
      if (cells.length > 0) rows.push(cells)
    }
  })
  return {
    nodeId: node.id,
    headers,
    rows,
    suggestedDataShape: headers.length > 0 ? headers.map(toDataFieldName) : undefined,
  }
}

export function extractListModel(node: CompiledWebpageNode) {
  const items = (node.children ?? [])
    .filter((child) => child.type === "element" && normalizeTag(child.tag) === "li")
    .map((child) => compactText(visibleText(child), 160))
    .filter(Boolean)
  return { nodeId: node.id, ordered: normalizeTag(node.tag) === "ol", items }
}

export function controlModel(node: CompiledWebpageNode, tag: string, text: string) {
  return {
    nodeId: node.id,
    tag,
    type: attr(node.attrs, "type"),
    role: attr(node.attrs, "role") ?? node.layout?.role,
    label: text || attr(node.attrs, "aria-label") || attr(node.attrs, "placeholder") || attr(node.attrs, "name") || tag,
    value: attr(node.attrs, "value"),
  }
}

export function mediaModel(node: CompiledWebpageNode, tag: string, assetGraph: CompiledWebpageAssetGraph) {
  const asset = node.assetId ? assetGraph.assets.find((candidate) => candidate.id === node.assetId) : undefined
  return {
    nodeId: node.id,
    tag,
    src: attr(node.attrs, "src") ?? node.layout?.imageSrc,
    alt: attr(node.attrs, "alt") ?? node.layout?.imageAlt,
    assetId: node.assetId,
    assetPath: asset?.path,
    semanticRole: asset?.semanticRole,
  }
}

export function collectRepeatedGroups(node: CompiledWebpageNode, repeatedGroups: unknown[]): void {
  const elementChildren = (node.children ?? []).filter((child) => child.type === "element")
  const groups = new Map<string, CompiledWebpageNode[]>()
  for (const child of elementChildren) {
    const signature = structuralSignature(child)
    const group = groups.get(signature) ?? []
    group.push(child)
    groups.set(signature, group)
  }
  for (const [signature, group] of groups) {
    if (group.length < 2) continue
    repeatedGroups.push({
      parentNodeId: node.id,
      signature,
      count: group.length,
      itemTag: normalizeTag(group[0]?.tag) ?? "div",
      itemClassNames: classTokens(group[0]?.attrs),
      sampleTexts: group.map((item) => compactText(visibleText(item), 120)),
      implementationHint: "Render this repeated sibling group from a typed data array.",
    })
  }
  for (const child of elementChildren) collectRepeatedGroups(child, repeatedGroups)
}

function structuralSignature(node: CompiledWebpageNode): string {
  if (node.type !== "element") return node.type
  const childTags = (node.children ?? [])
    .filter((child) => child.type === "element")
    .map((child) => normalizeTag(child.tag) ?? "div")
    .join(".")
  const roles = [
    attr(node.attrs, "role"),
    attr(node.attrs, "type"),
    attr(node.attrs, "aria-haspopup") ? "popup" : undefined,
    attr(node.attrs, "href") ? "link" : undefined,
  ]
    .filter(Boolean)
    .join(".")
  return `${normalizeTag(node.tag) ?? "div"}|${roles}|${childTags}`
}

export function collectSourceComponentPatterns(node: CompiledWebpageNode, patterns: unknown[]): void {
  if (node.type !== "element") {
    for (const child of node.children ?? []) collectSourceComponentPatterns(child, patterns)
    return
  }
  const pattern = sourceComponentPattern(node)
  if (pattern) patterns.push(pattern)
  for (const child of node.children ?? []) collectSourceComponentPatterns(child, patterns)
}

function sourceComponentPattern(node: CompiledWebpageNode): Record<string, unknown> | undefined {
  const tag = normalizeTag(node.tag) ?? "div"
  if (["html", "body", "script", "style", "meta", "link"].includes(tag)) return undefined
  const signals = sourceComponentSignals(node)
  const kind = sourceComponentPatternKind(tag, signals)
  if (!kind) return undefined
  return {
    nodeId: node.id,
    tag,
    classNames: classTokens(node.attrs),
    bounds: node.layout?.bounds,
    textPreview: compactText(visibleText(node), 180),
    kind,
    signals,
    implementationHint: implementationHintForSourceComponentPattern(kind),
  }
}

function sourceComponentSignals(node: CompiledWebpageNode): Record<string, unknown> {
  const elementCount = countElementDescendants(node)
  const linkCount = countElementDescendants(
    node,
    (child) => normalizeTag(child.tag) === "a" || Boolean(child.layout?.href),
  )
  const mediaCount = countElementDescendants(node, (child) => {
    const tag = normalizeTag(child.tag)
    return tag === "img" || tag === "svg" || tag === "canvas" || Boolean(child.layout?.imageSrc)
  })
  const controlCount = countElementDescendants(node, (child) => isControlTag(normalizeTag(child.tag) ?? ""))
  const headingCount = countElementDescendants(node, (child) => /^h[1-4]$/.test(normalizeTag(child.tag) ?? ""))
  const tableRowCount = countElementDescendants(node, (child) => normalizeTag(child.tag) === "tr")
  const maxRepeatedSiblingCount = maxRepeatedDirectChildCount(node)
  const display = String(node.layout?.styles?.display ?? "").toLowerCase()
  return {
    elementCount,
    linkCount,
    linkDensity: elementCount > 0 ? Number((linkCount / elementCount).toFixed(3)) : 0,
    mediaCount,
    controlCount,
    headingCount,
    tableRowCount,
    maxRepeatedSiblingCount,
    display,
    gridOrFlex: display.includes("grid") || display.includes("flex"),
    textLength: visibleText(node).length,
  }
}

function sourceComponentPatternKind(tag: string, signals: Record<string, unknown>): string | undefined {
  const elementCount = numberSignal(signals.elementCount)
  const linkCount = numberSignal(signals.linkCount)
  const linkDensity = numberSignal(signals.linkDensity)
  const mediaCount = numberSignal(signals.mediaCount)
  const controlCount = numberSignal(signals.controlCount)
  const headingCount = numberSignal(signals.headingCount)
  const tableRowCount = numberSignal(signals.tableRowCount)
  const maxRepeatedSiblingCount = numberSignal(signals.maxRepeatedSiblingCount)
  const gridOrFlex = signals.gridOrFlex === true
  const textLength = numberSignal(signals.textLength)
  if (tag === "table" || tableRowCount >= 3) return "data_grid_surface"
  if (mediaCount > 0 && (tag === "svg" || mediaCount >= 2 || elementCount >= 8)) return "media_chart_surface"
  if (tag === "form" || controlCount >= 2) return "form_control_surface"
  if (tag === "nav" || tag === "header" || tag === "footer" || (linkCount >= 4 && linkDensity >= 0.2))
    return "navigation_surface"
  if (maxRepeatedSiblingCount >= 3 && (gridOrFlex || mediaCount > 0 || linkCount >= 3 || headingCount >= 3))
    return "card_collection_surface"
  if (headingCount > 0 && elementCount >= 6 && textLength > 20) return "section_shell_surface"
  if (textLength > 160 && elementCount >= 4) return "text_content_surface"
  return undefined
}

function implementationHintForSourceComponentPattern(kind: string): string {
  if (kind === "data_grid_surface")
    return "Extract rows and columns into typed data and render through a table/grid component."
  if (kind === "card_collection_surface")
    return "Extract repeated item records and render them through a reusable collection component."
  if (kind === "media_chart_surface")
    return "Move dense SVG/canvas/image evidence into owned assets or a maintained chart/map component."
  if (kind === "navigation_surface")
    return "Extract links, labels, active state, and controls into navigation data and components."
  if (kind === "form_control_surface")
    return "Model form controls with real state, labels, validation, and disabled/loading states."
  if (kind === "section_shell_surface")
    return "Extract the section chrome and delegate repeated child surfaces to narrower components."
  return "Use semantic project components, data modules, and scoped styles for this source surface."
}

function countElementDescendants(
  node: CompiledWebpageNode,
  predicate?: (node: CompiledWebpageNode) => boolean,
): number {
  let count = 0
  walk(node, (candidate) => {
    if (candidate.type !== "element") return
    if (!predicate || predicate(candidate)) count += 1
  })
  return count
}

function maxRepeatedDirectChildCount(node: CompiledWebpageNode): number {
  const groups = new Map<string, number>()
  for (const child of node.children ?? []) {
    if (child.type !== "element") continue
    const signature = structuralSignature(child)
    groups.set(signature, (groups.get(signature) ?? 0) + 1)
  }
  return Math.max(0, ...groups.values())
}

function numberSignal(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

export function fieldTexts(node: CompiledWebpageNode): string[] {
  const values: string[] = []
  walk(node, (candidate) => {
    if (candidate.type !== "element") return
    const tag = normalizeTag(candidate.tag)
    if (!tag || !["h1", "h2", "h3", "h4", "p", "span", "strong", "small", "time", "dt", "dd"].includes(tag)) return
    const text = compactText(visibleText(candidate), 120)
    if (text) values.push(text)
  })
  return Array.from(new Set(values))
}

export function looksLikeCard(node: CompiledWebpageNode, parent: CompiledWebpageNode | undefined): boolean {
  if (node.type !== "element" || !parent) return false
  const tag = normalizeTag(node.tag)
  const classes = classTokens(node.attrs).join(" ")
  if (/\b(card|tile|item|article|panel)\b/i.test(classes)) return true
  if (tag === "article") return true
  const siblings = (parent.children ?? []).filter(
    (child) => child.type === "element" && structuralSignature(child) === structuralSignature(node),
  )
  return siblings.length >= 2 && visibleText(node).length > 0
}
