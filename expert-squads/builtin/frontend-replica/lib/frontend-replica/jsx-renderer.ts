import { requireRenderableCapture } from "@opencorvus-ai/plugin"
import {
  type SourceBounds,
  type SourceComponentPattern,
  type SourceDomRenderProject,
  type SourceDomRenderContext,
  type DomNode,
  type SourceRegionRenderRef,
  type SourceDomRegionMetric,
  type SourceNodeNamespace,
} from "./project-model"
import { findIrElement, domNodeFromIrNode, escapeHtmlText } from "./document-context"
import {
  indent,
  toJsxTagName,
  isHtmlVoidElement,
  VOID_TAGS,
  inertSourceAttributes,
  HTML_BOOLEAN_ATTRIBUTES,
  escapeHtmlAttribute,
  isEventHandlerAttribute,
  inertAttributeName,
  isActiveSourceAttribute,
} from "./dom-policy"
import { decodeEntities } from "./project-values"
import { compiledWebpageReactProperty } from "@opencorvus-ai/plugin"

export function renderSourceDomProject(
  pageIr: unknown,
  nodeBoundsById: Map<string, SourceBounds>,
  sourceComponentPatterns: SourceComponentPattern[],
): SourceDomRenderProject {
  const currentImports = new Map<string, string>()
  const context: SourceDomRenderContext = {
    nodeBoundsById,
    sourceComponentPatternsByNodeId: new Map(sourceComponentPatterns.map((pattern) => [pattern.nodeId, pattern])),
    regionFiles: new Map(),
    regionMetrics: [],
    regionNameCounts: new Map(),
    currentImports,
    currentImportPrefix: "./source-dom/",
    extractRegions: true,
    regionDepth: 0,
    maxRegionDepth: 6,
    maxRegionCount: 80,
    omitSourceProvenanceAttributes: false,
  }
  const bodyLines = renderPageIrBodyJsx(pageIr, 3, context)
  const imports = Array.from(currentImports.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([componentName, importPath]) => `import { ${componentName} } from ${JSON.stringify(importPath)}`)
  const sourceDomPage = [
    "// @ts-nocheck",
    'import { sourceAttributesRef } from "./sourceDomRuntime"',
    ...imports,
    "",
    "export function SourceDomPage() {",
    "  return (",
    "    <>",
    ...bodyLines,
    "    </>",
    "  )",
    "}",
    "",
  ].join("\n")
  context.regionMetrics.sort((a, b) => b.bytes - a.bytes || a.componentName.localeCompare(b.componentName))
  return {
    sourceDomPage,
    regionFiles: context.regionFiles,
    regionMetrics: context.regionMetrics,
  }
}

export function renderSourceDomRuntimeTs(): string {
  return [
    "export function sourceAttributesRef(attributes: Record<string, string>) {",
    "  return (element: HTMLElement | SVGElement | null) => {",
    "    if (!element) return",
    "    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)",
    "  }",
    "}",
    "",
  ].join("\n")
}

function renderPageIrBodyJsx(pageIr: unknown, indentLevel: number, context: SourceDomRenderContext): string[] {
  const body = findIrElement(pageIr, "body")
  if (!body || !Array.isArray(body.children)) {
    throw new Error("Web clone source project requires page.ir.json with one body element and explicit children")
  }
  const children = body.children
    .map((child) => domNodeFromIrNode(child))
    .filter((child): child is DomNode => Boolean(child))
  const rendered = children.flatMap((child) => renderDomChildJsx(child, indentLevel, context, children))
  requireRenderableCapture(rendered.length > 0)
  return rendered
}

function renderDomNodeJsx(node: DomNode, indentLevel: number, context: SourceDomRenderContext): string[] {
  if (node.type === "text") {
    const text = node.data ?? ""
    return text.trim().length > 0 ? [`${indent(indentLevel)}{${JSON.stringify(text)}}`] : []
  }
  if (node.type !== "tag" && node.type !== "script" && node.type !== "style") return []
  const tag = node.name ?? "div"
  if (tag.toLowerCase() === "style") return []
  const safeAttribs = tag.toLowerCase() === "script" ? inertScriptAttributes(node.attribs ?? {}) : (node.attribs ?? {})
  const namespace = node.namespace ?? "html"
  const namespaceFragment = hasDirectReactNamespaceMismatch(node)
    ? renderNamespaceFragmentHtml(node.children ?? [])
    : undefined
  const children =
    namespaceFragment === undefined ? renderDomChildrenJsx(node.children ?? [], indentLevel + 1, context) : []
  const attrText = renderJsxAttributes(tag, namespace, safeAttribs, context.omitSourceProvenanceAttributes)
  const innerHtmlAttribute =
    namespaceFragment === undefined ? "" : `dangerouslySetInnerHTML={{ __html: ${JSON.stringify(namespaceFragment)} }}`
  const allAttributes = [attrText, innerHtmlAttribute].filter(Boolean).join(" ")
  const componentTag = toJsxTagName(tag, namespace)
  const open = `${indent(indentLevel)}<${componentTag}${allAttributes ? ` ${allAttributes}` : ""}`
  if (isHtmlVoidElement(namespace, tag) || children.length === 0) return [`${open} />`]
  return [`${open}>`, ...children, `${indent(indentLevel)}</${componentTag}>`]
}

function renderDomChildrenJsx(children: DomNode[], indentLevel: number, context: SourceDomRenderContext): string[] {
  return children.flatMap((child) => renderDomChildJsx(child, indentLevel, context, children))
}

function renderDomChildJsx(
  node: DomNode,
  indentLevel: number,
  context: SourceDomRenderContext,
  siblings: DomNode[],
): string[] {
  if (shouldExtractSourceRegion(node, siblings, context)) {
    const regionRef = renderExtractedSourceRegion(node, context)
    context.currentImports.set(regionRef.componentName, regionRef.importPath)
    return [`${indent(indentLevel)}<${regionRef.componentName} />`]
  }
  return renderDomNodeJsx(node, indentLevel, context)
}

function renderExtractedSourceRegion(node: DomNode, context: SourceDomRenderContext): SourceRegionRenderRef {
  const componentName = allocateSourceRegionComponentName(node, context)
  const parentImports = context.currentImports
  const parentPrefix = context.currentImportPrefix
  const parentDepth = context.regionDepth
  const parentOmitSourceProvenanceAttributes = context.omitSourceProvenanceAttributes
  const imports = new Map<string, string>()
  context.currentImports = imports
  context.currentImportPrefix = "./"
  context.regionDepth = parentDepth + 1
  context.omitSourceProvenanceAttributes = false
  const body = renderDomNodeJsx(node, 2, context)
  context.omitSourceProvenanceAttributes = parentOmitSourceProvenanceAttributes
  context.regionDepth = parentDepth
  context.currentImportPrefix = parentPrefix
  context.currentImports = parentImports

  const nestedImports = Array.from(imports.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, importPath]) => `import { ${name} } from ${JSON.stringify(importPath)}`)
  const content = [
    "// @ts-nocheck",
    'import { sourceAttributesRef } from "../sourceDomRuntime"',
    ...nestedImports,
    "",
    `export function ${componentName}() {`,
    "  return (",
    ...body,
    "  )",
    "}",
    "",
  ].join("\n")
  const filePath = `src/components/source-dom/${componentName}.tsx`
  const bytes = Buffer.byteLength(content, "utf8")
  context.regionFiles.set(filePath, content)
  context.regionMetrics.push({
    componentName,
    filePath,
    sourceNodeId: node.sourceNodeId,
    sourceSegmentId: node.attribs?.["data-source-segment-id"],
    sourceBounds: sourceNodeBounds(node, context),
    sourceComponentPattern: sourceComponentPatternForNode(node, context),
    tag: node.name ?? "div",
    heading: findFirstHeadingText(node),
    textPreview: visibleText(node).slice(0, 180),
    elementCount: countRenderableElements(node),
    bytes,
    complexity: sourceDomComplexity(bytes, countRenderableElements(node)),
  })
  return { componentName, importPath: sourceDomImportPath(context, componentName) }
}

function sourceDomImportPath(context: SourceDomRenderContext, componentName: string): string {
  return `${context.currentImportPrefix}${componentName}`
}

function sourceNodeBounds(node: DomNode, context: SourceDomRenderContext): SourceBounds | undefined {
  const sourceNodeId = node.sourceNodeId
  return sourceNodeId ? context.nodeBoundsById.get(sourceNodeId) : undefined
}

function sourceComponentPatternForNode(
  node: DomNode,
  context: SourceDomRenderContext,
): SourceComponentPattern | undefined {
  const sourceNodeId = node.sourceNodeId
  return sourceNodeId ? context.sourceComponentPatternsByNodeId.get(sourceNodeId) : undefined
}

function sourceDomComplexity(bytes: number, elementCount: number): SourceDomRegionMetric["complexity"] {
  if (bytes >= 32_000 || elementCount >= 220) return "high"
  if (bytes >= 12_000 || elementCount >= 80) return "medium"
  return "low"
}

function shouldExtractSourceRegion(node: DomNode, siblings: DomNode[], context: SourceDomRenderContext): boolean {
  if (!context.extractRegions || context.regionDepth >= context.maxRegionDepth) return false
  if (context.regionFiles.size >= context.maxRegionCount) return false
  if (node.type !== "tag") return false
  const tag = node.name?.toLowerCase() ?? ""
  if (!tag || tag === "html" || tag === "body" || tag === "script" || tag === "style") return false
  if (node.namespace === "html" && VOID_TAGS.has(tag)) return false
  if (isSourcePageShellNode(node)) return false
  const elementCount = countRenderableElements(node)
  if (elementCount < 24) return false
  const siblingElementCount = siblings.filter((child) => child.type === "tag").length
  if (["section", "article", "header", "footer", "nav"].includes(tag) && elementCount > 40) return true
  if (context.regionDepth >= 2 && siblingElementCount >= 3 && elementCount > 16) return true
  if (siblingElementCount >= 4 && elementCount > 80) return true
  return false
}

function isSourcePageShellNode(node: DomNode): boolean {
  const tag = node.name?.toLowerCase() ?? ""
  if (tag === "main") return true
  return node.attribs?.role === "main" || node.attribs?.["data-source-role"] === "page-shell"
}

function allocateSourceRegionComponentName(node: DomNode, context: SourceDomRenderContext): string {
  const tag = node.name?.toLowerCase() ?? "region"
  const structuralLabel =
    node.attribs?.["data-source-role"] ??
    node.sourceNodeId ??
    ({ header: "Header", footer: "Footer", nav: "Navigation", main: "Main", section: "Section", article: "Article" }[
      tag
    ] as string | undefined) ??
    tag ??
    "Source"
  const base = `${toPascalIdentifier(structuralLabel)}Region`
  const count = (context.regionNameCounts.get(base) ?? 0) + 1
  context.regionNameCounts.set(base, count)
  return count === 1 ? base : `${base}${count}`
}

function countRenderableElements(node: DomNode): number {
  if (node.type !== "tag") return 0
  const tag = node.name?.toLowerCase() ?? ""
  if (tag === "script" || tag === "style") return 0
  return 1 + (node.children ?? []).reduce((sum, child) => sum + countRenderableElements(child), 0)
}

function findFirstHeadingText(node: DomNode): string | undefined {
  if (node.type === "tag" && /^h[1-4]$/i.test(node.name ?? "")) {
    const text = visibleText(node)
    if (text) return text
  }
  for (const child of node.children ?? []) {
    const text = findFirstHeadingText(child)
    if (text) return text
  }
  return undefined
}

function visibleText(node: DomNode): string {
  if (node.type === "text")
    return decodeEntities(node.data ?? "")
      .replace(/\s+/g, " ")
      .trim()
  if (node.type !== "tag" && node.type !== "script" && node.type !== "style") return ""
  if (node.name?.toLowerCase() === "script" || node.name?.toLowerCase() === "style") return ""
  return (node.children ?? []).map(visibleText).filter(Boolean).join(" ").replace(/\s+/g, " ").trim()
}

function toPascalIdentifier(value: string): string {
  const words = value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
  const label = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("")
  return /^[A-Za-z]/.test(label) ? label : `Source${label || "Region"}`
}

function inertScriptAttributes(attribs: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = { type: "application/json", "data-source-script": "inert" }
  for (const [name, value] of Object.entries(attribs)) {
    result[`data-source-script-${name.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-")}`] = value
  }
  return result
}

function hasDirectReactNamespaceMismatch(node: DomNode): boolean {
  if (!node.namespace) throw new Error("Compiled webpage element is missing its canonical namespace")
  return (node.children ?? []).some(
    (child) =>
      child.type === "tag" &&
      child.namespace !== undefined &&
      (child.namespace !== reactChildNamespace(node.namespace!, node.name ?? "", child.name ?? "") ||
        (child.namespace !== "html" &&
          VOID_TAGS.has((child.name ?? "").toLowerCase()) &&
          (child.children?.length ?? 0) > 0)),
  )
}

function reactChildNamespace(
  parentNamespace: SourceNodeNamespace,
  parentTag: string,
  childTag: string,
): SourceNodeNamespace {
  if (parentNamespace === "html") {
    if (childTag === "svg") return "svg"
    if (childTag === "math") return "mathml"
    return "html"
  }
  if (parentNamespace === "svg" && parentTag === "foreignObject") return "html"
  return parentNamespace
}

function renderNamespaceFragmentHtml(nodes: DomNode[]): string {
  return nodes.map(renderNamespaceFragmentNodeHtml).join("")
}

function renderNamespaceFragmentNodeHtml(node: DomNode): string {
  if (node.type === "text") return escapeHtmlText(node.data ?? "")
  if (node.type !== "tag" && node.type !== "script" && node.type !== "style") return ""
  const tag = node.name ?? "div"
  if (tag.toLowerCase() === "style") return ""
  const namespace = node.namespace
  if (!namespace) throw new Error(`Compiled webpage element ${tag} is missing its canonical namespace`)
  const attributes =
    tag.toLowerCase() === "script"
      ? inertScriptAttributes(node.attribs ?? {})
      : inertSourceAttributes(namespace, tag, node.attribs ?? {})
  const open = `<${tag}${renderSerializedAttributes(namespace, attributes)}`
  if (isHtmlVoidElement(namespace, tag)) return `${open}>`
  return `${open}>${renderNamespaceFragmentHtml(node.children ?? [])}</${tag}>`
}

function renderSerializedAttributes(namespace: SourceNodeNamespace, attributes: Record<string, string>): string {
  return Object.entries(attributes)
    .filter(([name]) => /^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name))
    .map(([name, value]) =>
      namespace === "html" && HTML_BOOLEAN_ATTRIBUTES.has(name.toLowerCase())
        ? ` ${name}`
        : ` ${name}="${escapeHtmlAttribute(value)}"`,
    )
    .join("")
}

function renderJsxAttributes(
  tag: string,
  namespace: SourceNodeNamespace,
  attribs: Record<string, string>,
  omitSourceProvenanceAttributes = false,
): string {
  const parts: string[] = []
  const refAttributes: Record<string, string> = {}
  for (const [rawName, rawValue] of Object.entries(attribs)) {
    if (omitSourceProvenanceAttributes && (rawName === "data-source-node-id" || rawName === "data-source-segment-id"))
      continue
    if (isEventHandlerAttribute(namespace, rawName)) {
      const evidenceName = inertAttributeName("data-source-event", rawName)
      parts.push(`${evidenceName}={${JSON.stringify(rawValue)}}`)
      continue
    }
    const property = compiledWebpageReactProperty(namespace, rawName)
    const name = property.property
    if (!property.defined && !/^(?:aria|data)-/i.test(rawName)) {
      if (!/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(rawName)) {
        throw new Error(`Compiled webpage attribute cannot be represented safely in JSX: ${rawName}`)
      }
      refAttributes[rawName] = rawValue
      continue
    }
    if (name === "style") {
      refAttributes[rawName] = rawValue
      continue
    }
    if (property.boolean) {
      parts.push(`${name}={true}`)
      continue
    }
    if (property.overloadedBoolean && rawValue === "") {
      parts.push(`${name}={true}`)
      continue
    }
    if (isActiveSourceAttribute(namespace, tag, rawName, rawValue)) {
      parts.push(`${inertAttributeName("data-source-inert", rawName)}={${JSON.stringify(rawValue)}}`)
      continue
    }
    parts.push(`${name}={${JSON.stringify(rawValue)}}`)
  }
  if (Object.keys(refAttributes).length > 0) {
    parts.push(`ref={sourceAttributesRef(${JSON.stringify(refAttributes)})}`)
  }
  return parts.join(" ")
}
