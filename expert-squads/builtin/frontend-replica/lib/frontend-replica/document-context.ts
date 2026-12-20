import { webpageRenderFacts } from "@opencorvus-ai/plugin"
import {
  type CompiledWebpageEvidence,
  type SourceNodeNamespace,
  type DocumentContext,
  type DomNode,
  SOURCE_NAMESPACE_URIS,
} from "./project-model"
import { type CompiledWebpageNode, type CompiledWebpageAttribute } from "@opencorvus-ai/plugin"
import { requireCompiledAsset } from "./compiled-assets"
import {
  isEventHandlerAttribute,
  isActiveSourceAttribute,
  indent,
  inertSourceAttributes,
  renderHtmlAttributes,
  VOID_TAGS,
} from "./dom-policy"

export function buildInertSourceProjection(evidence: CompiledWebpageEvidence): {
  policy: "source-code-is-evidence-not-executable-runtime"
  scripts: Array<{ nodeId: string; assetId?: string; sha256?: string }>
  replacedStyleNodeIds: string[]
  eventAttributes: Array<{ nodeId: string; name: string }>
  activeUrls: Array<{ nodeId: string; name: string }>
  nonRuntimeNodes: Array<{ nodeId: string; type: "comment" | "directive"; text: string }>
  excludedHeadNodes: Array<{ nodeId: string; tag: string }>
} {
  const scripts: Array<{ nodeId: string; assetId?: string; sha256?: string }> = []
  const replacedStyleNodeIds: string[] = []
  const eventAttributes: Array<{ nodeId: string; name: string }> = []
  const activeUrls: Array<{ nodeId: string; name: string }> = []
  const nonRuntimeNodes: Array<{ nodeId: string; type: "comment" | "directive"; text: string }> = []
  const excludedHeadNodes: Array<{ nodeId: string; tag: string }> = []
  function visit(node: CompiledWebpageNode, parentTag?: string, parentNamespace: SourceNodeNamespace = "html"): void {
    const tag = node.tag?.toLowerCase()
    const namespace = node.type === "element" ? sourceNodeNamespace(node.namespace) : parentNamespace
    if (node.type === "comment" || node.type === "directive") {
      nonRuntimeNodes.push({ nodeId: node.id, type: node.type, text: node.text ?? "" })
    }
    if (tag === "script") {
      const textNode = node.children?.find((child) => child.type === "text" && child.assetId)
      const asset = textNode?.assetId ? evidence.assetsById.get(textNode.assetId) : undefined
      scripts.push({ nodeId: node.id, assetId: textNode?.assetId, sha256: asset?.manifest.sha256 })
    }
    if (tag === "style") replacedStyleNodeIds.push(node.id)
    for (const attr of node.attrs ?? []) {
      const rawValue = attr.assetId
        ? requireCompiledAsset(evidence.assetsById, attr.assetId, `${node.id}.${attr.name}`).text
        : (attr.value ?? "")
      if (isEventHandlerAttribute(namespace, attr.name)) eventAttributes.push({ nodeId: node.id, name: attr.name })
      if (isActiveSourceAttribute(namespace, tag ?? "", attr.name, rawValue)) {
        activeUrls.push({ nodeId: node.id, name: attr.name })
      }
    }
    if (parentTag === "head" && tag && !HEAD_RUNTIME_TAGS.has(tag)) excludedHeadNodes.push({ nodeId: node.id, tag })
    for (const child of node.children ?? []) visit(child, tag ?? parentTag, namespace)
  }
  visit(evidence.pageIr.root)
  return {
    policy: "source-code-is-evidence-not-executable-runtime",
    scripts,
    replacedStyleNodeIds,
    eventAttributes,
    activeUrls,
    nonRuntimeNodes,
    excludedHeadNodes,
  }
}

export function extractDocumentContext(pageIr: unknown, sourceTitle?: string): DocumentContext {
  const head = findIrElement(pageIr, "head")
  return {
    htmlAttrs: extractElementAttrs(pageIr, "html"),
    bodyAttrs: extractElementAttrs(pageIr, "body"),
    title: sourceTitle,
    headMarkup: Array.isArray(head?.children)
      ? head.children.flatMap((child) => renderSafeHeadNode(child as CompiledWebpageNode, 2))
      : [],
  }
}

function renderSafeHeadNode(node: CompiledWebpageNode, indentLevel: number): string[] {
  if (node.type === "text") return node.text ? [`${indent(indentLevel)}${escapeHtmlText(node.text)}`] : []
  if (node.type !== "element" || !node.tag) return []
  const tag = node.tag.toLowerCase()
  if (
    !HEAD_RUNTIME_TAGS.has(tag) ||
    (tag === "meta" && hasRefreshDirective(node.attrs)) ||
    (tag === "link" && !hasCanonicalLinkRelation(node.attrs))
  )
    return []
  const attrs = inertSourceAttributes("html", tag, irAttrsToDomAttribs(node.attrs))
  const open = `${indent(indentLevel)}<${tag}${renderHtmlAttributes(attrs)}`
  if (VOID_TAGS.has(tag)) return [`${open} />`]
  const children = (node.children ?? []).flatMap((child) => renderSafeHeadNode(child, indentLevel + 1))
  return [`${open}>`, ...children, `${indent(indentLevel)}</${tag}>`]
}

const HEAD_RUNTIME_TAGS = new Set(["link", "meta", "title"])

function hasCanonicalLinkRelation(attrs: CompiledWebpageAttribute[] | undefined): boolean {
  return (attrs ?? []).some((attr) => attr.name.toLowerCase() === "rel" && attr.value?.toLowerCase() === "canonical")
}

function hasRefreshDirective(attrs: CompiledWebpageAttribute[] | undefined): boolean {
  return (attrs ?? []).some(
    (attr) => attr.name.toLowerCase() === "http-equiv" && attr.value?.toLowerCase() === "refresh",
  )
}

export function escapeHtmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function extractElementAttrs(pageIr: unknown, tagName: string): Record<string, string> {
  const node = findIrElement(pageIr, tagName)
  return node ? inertSourceAttributes("html", tagName, irAttrsToDomAttribs(node.attrs)) : {}
}

export function findIrElement(value: unknown, tagName: string): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findIrElement(item, tagName)
      if (found) return found
    }
    return undefined
  }
  if (!value || typeof value !== "object") return undefined
  const row = value as Record<string, unknown>
  if (row.type === "element" && typeof row.tag === "string" && row.tag.toLowerCase() === tagName.toLowerCase())
    return row
  if (row.root) {
    const found = findIrElement(row.root, tagName)
    if (found) return found
  }
  if (Array.isArray(row.children)) {
    for (const child of row.children) {
      const found = findIrElement(child, tagName)
      if (found) return found
    }
  }
  return undefined
}

export function domNodeFromIrNode(value: unknown): DomNode | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as Record<string, unknown>
  if (row.type === "text") {
    return { type: "text", data: typeof row.text === "string" ? row.text : "" }
  }
  if (row.type !== "element" || typeof row.tag !== "string") return undefined
  if (!webpageRenderFacts(row as CompiledWebpageNode).render) return undefined
  const namespace = sourceNodeNamespace(row.namespace)
  return {
    type: "tag",
    name: namespace === "html" ? row.tag.toLowerCase() : row.tag,
    sourceNodeId: typeof row.id === "string" ? row.id : undefined,
    namespace,
    attribs: irAttrsToDomAttribs(row.attrs),
    children: Array.isArray(row.children)
      ? row.children.map((child) => domNodeFromIrNode(child)).filter((child): child is DomNode => Boolean(child))
      : [],
  }
}

function sourceNodeNamespace(value: unknown): SourceNodeNamespace {
  for (const [namespace, uri] of Object.entries(SOURCE_NAMESPACE_URIS) as Array<[SourceNodeNamespace, string]>) {
    if (value === uri) return namespace
  }
  throw new Error(`Compiled webpage element has unsupported namespace: ${String(value ?? "<missing>")}`)
}

function irAttrsToDomAttribs(attrs: unknown): Record<string, string> {
  const result: Record<string, string> = {}
  if (!Array.isArray(attrs)) return result
  for (const attr of attrs) {
    const row = attr && typeof attr === "object" ? (attr as Record<string, unknown>) : undefined
    if (!row || typeof row.name !== "string") continue
    if (typeof row.value !== "string") continue
    result[row.name] = row.value
  }
  return result
}
