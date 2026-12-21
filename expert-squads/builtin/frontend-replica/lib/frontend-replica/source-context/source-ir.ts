import {
  webpageRenderFacts,
  type CompiledWebpageStructure,
  type CompiledWebpageAssetGraph,
  type CompiledWebpageNode,
} from "@opencorvus-ai/plugin"
import { type WebCloneSegments, type WebCloneSegment } from "./schema"
import { type CssSelectorReachability } from "./skeleton-model"
import {
  flattenElements,
  visibleText,
  classTokens,
  normalizeTag,
  pickLayoutStyles,
  compactText,
  rankedTokens,
  toKebabCase,
  increment,
  walk,
  isControlTag,
  attr,
  collectToken,
  inferInteractionKind,
  interactionImplementationHint,
} from "./source-tree"
import { componentName, inferSkeletonKind } from "./skeleton-html"
import {
  extractTableModel,
  extractListModel,
  controlModel,
  mediaModel,
  looksLikeCard,
  fieldTexts,
  collectRepeatedGroups,
  collectSourceComponentPatterns,
} from "./component-patterns"

export function buildSourceIr(
  pageIr: CompiledWebpageStructure,
  assetGraph: CompiledWebpageAssetGraph,
  segments: WebCloneSegments,
  usedSelectors: CssSelectorReachability,
) {
  const elements = flattenElements(pageIr.root)
  const textByNode = new Map<string, string>()
  for (const node of elements) textByNode.set(node.id, visibleText(node))
  const componentTree = {
    version: 1,
    purpose: "web-clone-component-tree",
    sourceEvidence: {
      referenceImage: "../reference.png",
      sourceSkeleton: "../source-skeleton/index.html",
      criticalCss: "../source-skeleton/critical.css",
      fullSourceCss: "../source-skeleton/full-source.css",
      usedSelectors: "../source-skeleton/used-selectors.json",
    },
    components: segments.segments.map((segment) => ({
      id: segment.id,
      name: componentName(segment),
      kind: inferSkeletonKind(segment),
      rootNodeId: segment.rootNodeId,
      tag: segment.tag,
      strategy: segment.strategy,
      bounds: segment.bounds,
      classNames: classTokens(segment.nodeOutline[0]?.attrs),
      textPreview: segment.textPreview.slice(0, 12),
      assetSummary: {
        total: segment.assetRefs.length,
        byKind: countBy(segment.assetRefs.map((asset) => asset.kind)),
      },
      assetRefs: segment.assetRefs
        .filter((asset) => asset.kind !== "css")
        .map((asset) => ({
          id: asset.id,
          kind: asset.kind,
          path: asset.path,
          semanticRole: asset.semanticRole,
          bytes: asset.bytes,
        })),
      childElementCount: segment.childElementCount,
      implementationHint: implementationHintForSegment(segment),
    })),
  }
  const contentModel = buildContentModel(pageIr.root, assetGraph)
  const layoutMap = {
    version: 1,
    purpose: "web-clone-layout-map",
    sourceEvidence: {
      pageIr: "../page.ir.json",
      sourceSkeleton: "../source-skeleton/index.html",
    },
    elements: elements
      .filter((node) => node.layout?.bounds || node.layout?.styles)
      .map((node) => ({
        nodeId: node.id,
        tag: normalizeTag(node.tag) ?? "div",
        selector: node.layout?.selector,
        role: node.layout?.role,
        bounds: node.layout?.bounds,
        styles: pickLayoutStyles(node.layout?.styles),
        textPreview: compactText(textByNode.get(node.id) ?? "", 120),
      })),
  }
  const styleTokens = buildStyleTokens(pageIr.root, usedSelectors)
  const styleProfile = buildStyleProfile(pageIr, assetGraph, segments, usedSelectors)
  const interactionHints = buildInteractionHints(pageIr.root)
  const findings = evaluateSourceQuality(pageIr, assetGraph, segments, usedSelectors)
  const sourceQualityAudit = {
    version: 1,
    purpose: "web-clone-source-quality-audit",
    passed: findings.length === 0,
    sourceOnly: true,
    generatedFrontendRequired: false,
    primaryBuildInputs: [
      "../source-skeleton/README.md",
      "component-tree.json",
      "content-model.json",
      "style-profile.json",
      "style-tokens.json",
      "../source-skeleton/critical.css",
      "../source-skeleton/index.html",
      "../reference.png",
    ],
    findings,
    metrics: {
      componentCount: componentTree.components.length,
      contentTables: contentModel.tables.length,
      contentLists: contentModel.lists.length,
      repeatedGroups: contentModel.repeatedGroups.length,
      controls: contentModel.controls.length,
      layoutElements: layoutMap.elements.length,
      styleProfiles: styleProfile.regions.length,
      reachableCssRules: usedSelectors.stats.reachableRules,
      totalCssRules: usedSelectors.stats.totalRules,
      colorTokens: styleTokens.colors.length,
      spacingTokens: styleTokens.spacing.length,
      interactionHints: interactionHints.hints.length,
    },
  }
  return {
    componentTree,
    contentModel,
    layoutMap,
    styleTokens,
    styleProfile,
    interactionHints,
    sourceQualityAudit,
  }
}

function buildStyleProfile(
  pageIr: CompiledWebpageStructure,
  assetGraph: CompiledWebpageAssetGraph,
  segments: WebCloneSegments,
  usedSelectors: CssSelectorReachability,
) {
  const nodeById = new Map(flattenElements(pageIr.root).map((node) => [node.id, node]))
  const selectorRefsByNode = buildSelectorRefsByNode(usedSelectors)
  const assetRefsByNode = buildAssetRefsByNode(assetGraph)
  const regions = segments.segments.map((segment) => {
    const root = nodeById.get(segment.rootNodeId)
    const sourceNodeIds = [segment.rootNodeId, ...segment.nodeIds.filter((nodeId) => nodeId !== segment.rootNodeId)]
    const sampledNodes = sourceNodeIds
      .map((nodeId) => nodeById.get(nodeId))
      .filter((node): node is CompiledWebpageNode => Boolean(node))
    const styleSummary = summarizeRegionStyles(sampledNodes)
    const selectorRefs = Array.from(new Set(sourceNodeIds.flatMap((nodeId) => selectorRefsByNode.get(nodeId) ?? [])))
    const assetRefs = Array.from(new Set(sourceNodeIds.flatMap((nodeId) => assetRefsByNode.get(nodeId) ?? [])))
    return {
      id: segment.id,
      name: componentName(segment),
      kind: inferSkeletonKind(segment),
      rootNodeId: segment.rootNodeId,
      sourceNodeIds,
      bounds: segment.bounds ?? root?.layout?.bounds,
      selector: root?.layout?.selector,
      tag: segment.tag,
      classNames: classTokens(root?.attrs).slice(0, 24),
      textPreview: segment.textPreview.slice(0, 12),
      styleSummary,
      selectorRefs,
      assetRefs,
      implementationGuidance: [
        "Read this region profile before editing the matching component/style files.",
        "Use bounds as source-capture crop/region identity evidence only; use computed typography, spacing, border, color, source node ids, selector refs, and assets as implementation facts.",
        "Do not turn source-capture x/y/height/full-page geometry into CSS position, spacer, min-height, footer-y, or document-height targets.",
        "Use source-skeleton/critical.css for exact declarations and full-source.css only for targeted missing details.",
        implementationHintForSegment(segment),
      ],
    }
  })
  return {
    version: 1,
    purpose: "web-clone-style-profile",
    sourceEvidence: {
      pageIr: "../page.ir.json",
      referenceImage: "../reference.png",
      componentTree: "component-tree.json",
      layoutMap: "layout-map.json",
      styleTokens: "style-tokens.json",
      criticalCss: "../source-skeleton/critical.css",
      usedSelectors: "../source-skeleton/used-selectors.json",
    },
    policy: {
      sourceOfTruth: "deterministic browser/DOM/CSS evidence grouped by source region",
      consumer: "projected consumers declared by the active expert-squad package",
      coordinateSpace: "source_capture_viewport_px",
      boundsImplementationUse: "evidence_only",
      noParallelStyleSummary: true,
    },
    regions,
    stats: {
      regionCount: regions.length,
      cssRuleRefs: usedSelectors.rules.length,
      reachableCssRuleRefs: usedSelectors.stats.reachableRules,
    },
  }
}

function buildSelectorRefsByNode(usedSelectors: CssSelectorReachability): Map<string, string[]> {
  const refs = new Map<string, string[]>()
  for (const rule of usedSelectors.rules) {
    if (!rule.reachable) continue
    const ref = `${rule.assetPath} :: ${rule.selector}`
    for (const nodeId of rule.matchedBy) {
      const existing = refs.get(nodeId) ?? []
      existing.push(ref)
      refs.set(nodeId, existing)
    }
  }
  return refs
}

function buildAssetRefsByNode(assetGraph: CompiledWebpageAssetGraph): Map<string, string[]> {
  const refs = new Map<string, string[]>()
  for (const asset of assetGraph.assets) {
    for (const use of asset.usedBy) {
      const existing = refs.get(use.nodeId) ?? []
      existing.push(`${asset.id} ${asset.kind} ${asset.path}`)
      refs.set(use.nodeId, existing)
    }
  }
  return refs
}

function summarizeRegionStyles(nodes: CompiledWebpageNode[]) {
  const values = {
    display: new Map<string, number>(),
    position: new Map<string, number>(),
    typography: new Map<string, number>(),
    color: new Map<string, number>(),
    background: new Map<string, number>(),
    spacing: new Map<string, number>(),
    border: new Map<string, number>(),
    radius: new Map<string, number>(),
    shadow: new Map<string, number>(),
    layout: new Map<string, number>(),
  }
  for (const node of nodes) {
    const styles = node.layout?.styles ?? {}
    addStyleValue(values.display, styles.display)
    addStyleValue(values.position, styles.position)
    addStyleValue(
      values.typography,
      compactStyleTuple(styles, ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing"]),
    )
    addStyleValue(values.color, styles.color)
    addStyleValue(values.background, styles.backgroundColor ?? styles.background)
    addStyleValue(values.spacing, compactStyleTuple(styles, ["margin", "padding", "gap", "rowGap", "columnGap"]))
    addStyleValue(
      values.border,
      compactStyleTuple(styles, ["border", "borderTop", "borderRight", "borderBottom", "borderLeft"]),
    )
    addStyleValue(values.radius, styles.borderRadius)
    addStyleValue(values.shadow, styles.boxShadow)
    addStyleValue(
      values.layout,
      compactStyleTuple(styles, [
        "width",
        "height",
        "minWidth",
        "minHeight",
        "maxWidth",
        "maxHeight",
        "gridTemplateColumns",
        "gridTemplateRows",
        "flexDirection",
        "alignItems",
        "justifyContent",
      ]),
    )
  }
  return {
    display: rankedTokens(values.display).slice(0, 8),
    position: rankedTokens(values.position).slice(0, 8),
    typography: rankedTokens(values.typography).slice(0, 12),
    colors: rankedTokens(values.color).slice(0, 12),
    backgrounds: rankedTokens(values.background).slice(0, 12),
    spacing: rankedTokens(values.spacing).slice(0, 16),
    borders: rankedTokens(values.border).slice(0, 12),
    radii: rankedTokens(values.radius).slice(0, 8),
    shadows: rankedTokens(values.shadow).slice(0, 8),
    layout: rankedTokens(values.layout).slice(0, 16),
  }
}

function compactStyleTuple(styles: Record<string, string>, keys: string[]): string | undefined {
  const parts = keys
    .map((key) => {
      const value = styles[key]
      return value && value !== "initial" ? `${toKebabCase(key)}=${value}` : undefined
    })
    .filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join("; ") : undefined
}

function addStyleValue(counts: Map<string, number>, value: string | undefined): void {
  if (!value || value === "initial" || value === "none" || value === "normal") return
  increment(counts, value)
}

function buildContentModel(root: CompiledWebpageNode, assetGraph: CompiledWebpageAssetGraph) {
  const tables: unknown[] = []
  const lists: unknown[] = []
  const controls: unknown[] = []
  const links: unknown[] = []
  const media: unknown[] = []
  const cards: unknown[] = []
  const repeatedGroups: unknown[] = []
  const sourceComponentPatterns: unknown[] = []
  walk(root, (node, parent) => {
    if (node.type !== "element") return
    const tag = normalizeTag(node.tag) ?? "div"
    const text = compactText(visibleText(node), 240)
    if (tag === "table") tables.push(extractTableModel(node))
    if (tag === "ul" || tag === "ol") lists.push(extractListModel(node))
    if (isControlTag(tag)) controls.push(controlModel(node, tag, text))
    if (tag === "a" || node.layout?.href)
      links.push({ nodeId: node.id, text, href: attr(node.attrs, "href") ?? node.layout?.href })
    if (tag === "img" || tag === "svg" || tag === "canvas" || node.layout?.imageSrc) {
      media.push(mediaModel(node, tag, assetGraph))
    }
    if (looksLikeCard(node, parent)) {
      cards.push({
        nodeId: node.id,
        tag,
        classNames: classTokens(node.attrs),
        textPreview: text,
        fields: fieldTexts(node).map((value) => ({ value })),
      })
    }
  })
  collectRepeatedGroups(root, repeatedGroups)
  collectSourceComponentPatterns(root, sourceComponentPatterns)
  return withContentModelStats({
    version: 1,
    purpose: "web-clone-content-model",
    tables,
    lists,
    cards,
    controls,
    links,
    media,
    repeatedGroups,
    sourceComponentPatterns,
  })
}

function buildStyleTokens(root: CompiledWebpageNode, usedSelectors: CssSelectorReachability) {
  const colorCounts = new Map<string, number>()
  const fontCounts = new Map<string, number>()
  const spacingCounts = new Map<string, number>()
  const radiusCounts = new Map<string, number>()
  const shadowCounts = new Map<string, number>()
  walk(root, (node) => {
    if (node.type !== "element") return
    const styles = node.layout?.styles ?? {}
    for (const [name, value] of Object.entries(styles))
      collectToken(name, value, colorCounts, fontCounts, spacingCounts, radiusCounts, shadowCounts)
  })
  for (const rule of usedSelectors.rules.filter((candidate) => candidate.reachable)) {
    for (const color of rule.selector.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/g) ?? [])
      increment(colorCounts, color)
  }
  return {
    version: 1,
    purpose: "web-clone-style-tokens",
    colors: rankedTokens(colorCounts).slice(0, 80),
    typography: rankedTokens(fontCounts).slice(0, 40),
    spacing: rankedTokens(spacingCounts).slice(0, 80),
    radii: rankedTokens(radiusCounts).slice(0, 40),
    shadows: rankedTokens(shadowCounts).slice(0, 40),
  }
}

function buildInteractionHints(root: CompiledWebpageNode) {
  const hints: Array<Record<string, unknown>> = []
  walk(root, (node) => {
    if (node.type !== "element") return
    const tag = normalizeTag(node.tag) ?? "div"
    const text = compactText(visibleText(node), 120)
    const role = attr(node.attrs, "role") ?? node.layout?.role
    const type = attr(node.attrs, "type")
    const ariaExpanded = attr(node.attrs, "aria-expanded")
    const ariaHasPopup = attr(node.attrs, "aria-haspopup")
    const href = attr(node.attrs, "href") ?? node.layout?.href
    const kind = inferInteractionKind({ tag, role, type, ariaExpanded, ariaHasPopup, href })
    if (!kind) return
    hints.push({
      nodeId: node.id,
      kind,
      tag,
      role,
      label: text || attr(node.attrs, "aria-label") || attr(node.attrs, "placeholder") || tag,
      href,
      state: ariaExpanded !== undefined ? { ariaExpanded } : undefined,
      implementationHint: interactionImplementationHint(kind),
    })
  })
  return {
    version: 1,
    purpose: "web-clone-interaction-hints",
    hints,
    stats: {
      totalHints: hints.length,
      byKind: countBy(hints.map((hint) => (typeof hint.kind === "string" ? hint.kind : "unknown"))),
    },
  }
}

function withContentModelStats(model: {
  version: 1
  purpose: "web-clone-content-model"
  tables: unknown[]
  lists: unknown[]
  cards: unknown[]
  controls: unknown[]
  links: unknown[]
  media: unknown[]
  repeatedGroups: unknown[]
  sourceComponentPatterns: unknown[]
}) {
  return {
    ...model,
    stats: {
      totalTables: model.tables.length,
      totalLists: model.lists.length,
      totalCards: model.cards.length,
      totalControls: model.controls.length,
      totalLinks: model.links.length,
      totalMedia: model.media.length,
      totalRepeatedGroups: model.repeatedGroups.length,
      totalSourceComponentPatterns: model.sourceComponentPatterns.length,
    },
  }
}

function countBy(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

function implementationHintForSegment(segment: WebCloneSegment): string {
  const kind = inferSkeletonKind(segment)
  if (kind === "table") return "Convert rows and columns into typed data arrays and render with framework loops."
  if (kind === "list") return "Convert repeated list items into a data array and a reusable item component."
  if (kind === "controls") return "Implement controls as real framework state, not copied static DOM."
  if (kind === "asset-backed-visual")
    return "Keep dense SVG/canvas/raster data as an asset or replace with a maintainable chart/map component."
  if (kind === "navigation") return "Implement navigation items from an array and preserve active state."
  return "Implement as a semantic component with project-owned data and styles."
}

function evaluateSourceQuality(
  pageIr: CompiledWebpageStructure,
  graph: CompiledWebpageAssetGraph,
  segments: WebCloneSegments,
  selectors: CssSelectorReachability,
) {
  const findings: { code: string; subject: string }[] = []
  const nodes = new Map<string, CompiledWebpageNode>()
  const assets = new Map(graph.assets.map(asset => [asset.id, asset]))
  const segmentIds = new Set<string>()
  let usableBody = false
  walk(pageIr.root, node => {
    if (nodes.has(node.id)) findings.push({ code: "duplicate_node", subject: node.id })
    nodes.set(node.id, node)
    if (node.tag === "body" && node.children?.some(child =>
      child.type === "text" ? Boolean(child.text?.trim()) : child.type === "element" && webpageRenderFacts(child).render,
    )) usableBody = true
    for (const ref of [node.assetId, ...(node.attrs ?? []).map(attr => attr.assetId)]) {
      if (!ref) continue
      const asset = assets.get(ref)
      if (!asset) findings.push({ code: "missing_asset", subject: ref })
      else if (!asset.usedBy.some(owner => owner.nodeId === node.id))
        findings.push({ code: "missing_asset_owner", subject: ref })
    }
  })
  if (!usableBody) findings.push({ code: "empty_webpage_capture", subject: "body" })
  if (!segments.segments.length) findings.push({ code: "missing_segments", subject: "segments" })
  if (assets.size !== pageIr.stats.sidecarAssets || assets.size !== graph.assets.length)
    findings.push({ code: "asset_inventory_mismatch", subject: "assets/manifest.json" })
  for (const asset of graph.assets) {
    if (!asset.usedBy.length || asset.usedBy.some(owner => {
      const node = nodes.get(owner.nodeId)
      return !node || (node.assetId !== asset.id && !node.attrs?.some(attr => attr.assetId === asset.id && attr.name === owner.attribute))
    })) findings.push({ code: "invalid_asset_owner", subject: asset.id })
  }
  for (const segment of segments.segments) {
    if (segmentIds.has(segment.id)) findings.push({ code: "duplicate_segment", subject: segment.id })
    segmentIds.add(segment.id)
    const members = new Set(segment.nodeIds)
    if (!members.has(segment.rootNodeId) || !nodes.has(segment.rootNodeId))
      findings.push({ code: "invalid_segment_root", subject: segment.id })
    for (const id of members) if (!nodes.has(id)) findings.push({ code: "missing_segment_node", subject: id })
    for (const ref of segment.assetRefs) {
      const asset = assets.get(ref.id)
      if (!asset || asset.kind !== ref.kind || asset.path !== ref.path || !asset.usedBy.some(owner => members.has(owner.nodeId)))
        findings.push({ code: "invalid_segment_asset", subject: ref.id })
    }
  }
  for (const rule of selectors.rules) {
    if (assets.get(rule.assetId)?.path !== rule.assetPath || rule.matchedBy.some(id => !nodes.has(id)))
      findings.push({ code: "invalid_selector_reference", subject: rule.selector })
  }
  return findings
}
