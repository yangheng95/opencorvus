import { createHash, randomUUID } from "node:crypto"
import path from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import { sliceUtf16 } from "@/util/utf8"
import {
  CompiledWebpageAssetGraphSchema,
  CompiledWebpageStructureSchema,
  type CompiledWebpageAsset,
  type CompiledWebpageAssetGraph,
  type CompiledWebpageAssetKind,
  type CompiledWebpageNode,
  type CompiledWebpageNamespace,
  type CompiledWebpageStructure,
} from "@opencorvus-ai/plugin"

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml"

interface DomNode {
  type?: string
  name?: string
  data?: string
  attribs?: Record<string, string>
  children?: DomNode[]
  namespace?: CompiledWebpageNamespace
}

export interface ExtractArchiveHtmlInput {
  html: string
  url?: string
  title?: string
  longValueThresholdBytes?: number
}

export interface CompiledWebpageExtraction {
  pageIr: CompiledWebpageStructure
  assetGraph: CompiledWebpageAssetGraph
  assetContents: Record<string, string>
}

interface ExtractionStats {
  nodes: number
  elements: number
  textNodes: number
  comments: number
  directives: number
  attributes: number
}

const DEFAULT_LONG_VALUE_THRESHOLD_BYTES = 512

export function compileArchivedWebpageHtml(input: ExtractArchiveHtmlInput): CompiledWebpageExtraction {
  const threshold = input.longValueThresholdBytes ?? DEFAULT_LONG_VALUE_THRESHOLD_BYTES
  const document = parse5DocumentToDom(parse(input.html, { sourceCodeLocationInfo: true }), input.html)
  const assets: CompiledWebpageAsset[] = []
  const assetContents: Record<string, string> = {}
  const stats: ExtractionStats = {
    nodes: 0,
    elements: 0,
    textNodes: 0,
    comments: 0,
    directives: 0,
    attributes: 0,
  }
  let nextNodeIndex = 0

  function nextNodeId(): string {
    return `node_${String(nextNodeIndex++).padStart(6, "0")}`
  }

  function createAsset(inputAsset: {
    kind: CompiledWebpageAssetKind
    value: string
    nodeId: string
    tag?: string
    attribute?: string
    role?: string
    mime?: string
  }): string {
    const id = `asset_${String(assets.length).padStart(6, "0")}`
    const assetPath = assetPathFor(id, inputAsset.kind, inputAsset.mime)
    const bytes = Buffer.byteLength(inputAsset.value, "utf8")
    const asset: CompiledWebpageAsset = {
      id,
      kind: inputAsset.kind,
      path: assetPath,
      sha256: sha256(inputAsset.value),
      bytes,
      chars: inputAsset.value.length,
      mime: inputAsset.mime,
      semanticRole: inputAsset.role ?? inputAsset.kind,
      preview: sliceUtf16(inputAsset.value.replace(/\s+/g, " "), 0, 160),
      usedBy: [
        {
          nodeId: inputAsset.nodeId,
          tag: inputAsset.tag,
          attribute: inputAsset.attribute,
          role: inputAsset.role,
        },
      ],
    }
    assets.push(asset)
    assetContents[id] = inputAsset.value
    return id
  }

  function encodeAttribute(
    nodeId: string,
    tag: string,
    namespace: CompiledWebpageNamespace,
    name: string,
    rawValue: string,
  ) {
    stats.attributes++
    const value = String(rawValue)
    const semanticName = namespace === HTML_NAMESPACE ? name.toLowerCase() : name
    if (semanticName === "class" && Buffer.byteLength(value, "utf8") <= threshold) {
      return {
        name,
        value,
        classTokens: value.trim().length > 0 ? value.trim().split(/\s+/) : [],
      }
    }

    const dataUri = parseDataUri(value)
    if (dataUri && dataUri.body.length > 0) {
      return {
        name,
        value: dataUri.placeholder,
        assetId: createAsset({
          kind: dataUri.mime.startsWith("image/") ? "image-data-uri" : "data-uri",
          value,
          nodeId,
          tag,
          attribute: name,
          role: "attribute-data-uri",
          mime: dataUri.mime,
        }),
      }
    }

    const kind = containsEmbeddedDataUri(value)
      ? "large-attribute"
      : classifyLongAttribute(tag, semanticName, value, threshold)
    if (kind) {
      return {
        name,
        value: `__COMPILED_WEBPAGE_ASSET_REF_${assets.length}__`,
        classTokens: semanticName === "class" ? value.trim().split(/\s+/).filter(Boolean) : undefined,
        assetId: createAsset({
          kind,
          value,
          nodeId,
          tag,
          attribute: name,
          role: semanticName === "d" ? "svg-geometry" : "attribute-value",
        }),
      }
    }

    return { name, value }
  }

  function encodeText(
    node: DomNode,
    parentTag: string | undefined,
    parentAttribs: Record<string, string> | undefined,
    sourcePath: string,
  ): CompiledWebpageNode {
    const nodeId = nextNodeId()
    const text = node.data ?? ""
    stats.nodes++
    stats.textNodes++

    if ((parentTag ?? "").toLowerCase() === "style") {
      return {
        id: nodeId,
        type: "text",
        sourcePath,
        text: `__COMPILED_WEBPAGE_CSS_ASSET_${assets.length}__`,
        assetId: createAsset({
          kind: "css",
          value: text,
          nodeId,
          tag: parentTag,
          role: "stylesheet-text",
          mime: "text/css",
        }),
      }
    }

    if ((parentTag ?? "").toLowerCase() === "script") {
      const descriptor = resolveScriptDescriptor(findAttributeCaseInsensitive(parentAttribs, "type"))
      return {
        id: nodeId,
        type: "text",
        sourcePath,
        text: `__COMPILED_WEBPAGE_SCRIPT_ASSET_${assets.length}__`,
        assetId: createAsset({
          kind: "script",
          value: text,
          nodeId,
          tag: parentTag,
          role: descriptor.role,
          mime: descriptor.mime,
        }),
      }
    }

    if (Buffer.byteLength(text, "utf8") > threshold) {
      return {
        id: nodeId,
        type: "text",
        sourcePath,
        text: sliceUtf16(text, 0, 160),
        assetId: createAsset({
          kind: "large-text",
          value: text,
          nodeId,
          tag: parentTag,
          role: "text-node",
        }),
      }
    }

    return { id: nodeId, type: "text", sourcePath, text }
  }

  function encodeNode(
    node: DomNode,
    parentTag: string | undefined,
    parentAttribs: Record<string, string> | undefined,
    sourcePath: string,
  ): CompiledWebpageNode | undefined {
    if (node.type === "root") {
      const id = nextNodeId()
      stats.nodes++
      return {
        id,
        type: "document",
        sourcePath,
        children: encodeChildren(node.children, parentTag, parentAttribs, sourcePath),
      }
    }
    if (node.type === "directive") {
      const id = nextNodeId()
      stats.nodes++
      stats.directives++
      return { id, type: "directive", sourcePath, text: node.data ?? "" }
    }
    if (node.type === "comment") {
      const id = nextNodeId()
      stats.nodes++
      stats.comments++
      return { id, type: "comment", sourcePath, text: node.data ?? "" }
    }
    if (node.type === "text") return encodeText(node, parentTag, parentAttribs, sourcePath)
    if (node.type !== "tag" && node.type !== "script" && node.type !== "style") return undefined

    const id = nextNodeId()
    const tag = node.name ?? "unknown"
    if (!node.namespace) throw new Error(`Compiled webpage element ${tag} is missing parser namespace`)
    const namespace = node.namespace
    stats.nodes++
    stats.elements++
    return {
      id,
      type: "element",
      sourcePath,
      tag,
      namespace,
      attrs: Object.entries(node.attribs ?? {}).map(([name, value]) =>
        encodeAttribute(id, tag, namespace, name, value),
      ),
      children: encodeChildren(node.children, tag, node.attribs, sourcePath),
    }
  }

  function encodeChildren(
    nodes: DomNode[] | undefined,
    parentTag: string | undefined,
    parentAttribs: Record<string, string> | undefined,
    parentPath: string,
  ): CompiledWebpageNode[] {
    return (nodes ?? [])
      .map((child, index) => encodeNode(child, parentTag, parentAttribs, `${parentPath}/${sourcePathToken(child, index)}`))
      .filter((child): child is CompiledWebpageNode => Boolean(child))
  }

  const root = encodeNode(document, undefined, undefined, "document")
  if (!root) throw new Error("Compiled webpage extraction failed to produce a document root")

  const pageIr = CompiledWebpageStructureSchema.parse({
    version: 1,
    purpose: "compiled-webpage-structure",
    source: {
      url: input.url,
      title: input.title,
      inputSha256: sha256(input.html),
    },
    policy: {
      preserved:
        "DOM order, element nesting, tag names, attributes, class tokens, comments, directives, text nodes, style/script element positions, SVG path ownership, and data URI ownership are preserved.",
      sidecar:
        "Dense CSS, script bodies, SVG path data, data URIs, and long text/attribute values are moved to assets and referenced by assetId and sha256.",
    },
    stats: {
      ...stats,
      sidecarAssets: assets.length,
    },
    root,
  })

  const assetGraph = CompiledWebpageAssetGraphSchema.parse({
    version: 1,
    purpose: "compiled-webpage-asset-graph",
    sourceIr: "page.ir.json",
    assets,
  })

  return { pageIr, assetGraph, assetContents }
}

function parse5DocumentToDom(document: DefaultTreeAdapterMap["document"], source: string): DomNode {
  return parse5NodeToDom(document, source)
}

function parse5NodeToDom(node: DefaultTreeAdapterMap["node"], source: string): DomNode {
  if (node.nodeName === "#document" || node.nodeName === "#document-fragment") {
    const parent = node as DefaultTreeAdapterMap["parentNode"]
    return { type: "root", children: parent.childNodes.map((child) => parse5NodeToDom(child, source)) }
  }
  if (node.nodeName === "#text") {
    return { type: "text", data: (node as DefaultTreeAdapterMap["textNode"]).value }
  }
  if (node.nodeName === "#comment") {
    return { type: "comment", data: (node as DefaultTreeAdapterMap["commentNode"]).data }
  }
  if (node.nodeName === "#documentType") {
    const documentType = node as DefaultTreeAdapterMap["documentType"]
    const location = documentType.sourceCodeLocation
    if (!location) throw new Error("Parsed webpage doctype is missing source location")
    const raw = source.slice(location.startOffset, location.endOffset)
    if (!raw.startsWith("<") || !raw.endsWith(">")) throw new Error("Parsed webpage doctype location is invalid")
    return { type: "directive", data: raw.slice(1, -1) }
  }

  const element = node as DefaultTreeAdapterMap["element"]
  const locationEntries = Object.values(element.sourceCodeLocation?.attrs ?? {}).sort(
    (left, right) => left.startOffset - right.startOffset,
  )
  if (locationEntries.length !== element.attrs.length) {
    throw new Error(
      `Parsed webpage element ${element.tagName} has ${element.attrs.length} attributes but ${locationEntries.length} source locations`,
    )
  }
  const attribs: Record<string, string> = {}
  for (let index = 0; index < element.attrs.length; index++) {
    const attribute = element.attrs[index]!
    const location = locationEntries[index]!
    const spelling = source.slice(location.startOffset, location.endOffset).match(/^\s*([^\s=/>]+)/)?.[1]
    if (!spelling) throw new Error(`Parsed webpage attribute ${attribute.name} has no source spelling`)
    const expectedQualifiedName = attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name
    if (spelling.toLowerCase() !== expectedQualifiedName.toLowerCase()) {
      throw new Error(`Parsed webpage attribute order drift: expected ${expectedQualifiedName}, found ${spelling}`)
    }
    attribs[spelling] = attribute.value
  }
  const isHtmlTemplate =
    element.nodeName === "template" &&
    element.namespaceURI === HTML_NAMESPACE &&
    "content" in element &&
    Boolean((element as DefaultTreeAdapterMap["template"]).content)
  const childNodes = isHtmlTemplate
    ? (element as DefaultTreeAdapterMap["template"]).content.childNodes
    : element.childNodes
  return {
    type: element.tagName === "script" || element.tagName === "style" ? element.tagName : "tag",
    name: element.tagName,
    namespace: element.namespaceURI as CompiledWebpageNamespace,
    attribs,
    children: childNodes.map((child) => parse5NodeToDom(child, source)),
  }
}

export async function writeCompiledWebpageEvidence(
  outputDir: string,
  extraction: CompiledWebpageExtraction,
  files: ToolFiles,
): Promise<void> {
  // Verify every referenced sidecar payload exists before writing anything.
  for (const asset of extraction.assetGraph.assets) {
    if (extraction.assetContents[asset.id] === undefined) {
      throw new Error(`Missing content for compiled webpage asset ${asset.id}`)
    }
  }
  await files.mkdir(path.join(outputDir, "assets"), { recursive: true })
  const writtenAssetPaths: string[] = []
  const stagedFiles: string[] = []
  try {
    // Write every sidecar asset before publishing completion markers (`assets/manifest.json`, `page.ir.json`).
    for (const asset of extraction.assetGraph.assets) {
      const content = extraction.assetContents[asset.id]!
      const absolutePath = path.join(outputDir, asset.path)
      await files.mkdir(path.dirname(absolutePath), { recursive: true })
      await files.writeFile(absolutePath, content, "utf8")
      writtenAssetPaths.push(absolutePath)
    }
    const token = randomUUID()
    const manifestTmp = path.join(outputDir, "assets", `.manifest.${token}.tmp.json`)
    const irTmp = path.join(outputDir, `.page.ir.${token}.tmp.json`)
    stagedFiles.push(manifestTmp, irTmp)
    await files.writeFile(manifestTmp, JSON.stringify(extraction.assetGraph, null, 2), "utf8")
    await files.writeFile(irTmp, JSON.stringify(extraction.pageIr, null, 2), "utf8")
    await files.rename(manifestTmp, path.join(outputDir, "assets", "manifest.json"))
    await files.rename(irTmp, path.join(outputDir, "page.ir.json"))
  } catch (error) {
    await Promise.allSettled([
      ...stagedFiles.map((file) => files.rm(file, { force: true })),
      ...writtenAssetPaths.map((file) => files.rm(file, { force: true })),
    ])
    throw error
  }
}

function findAttributeCaseInsensitive(attribs: Record<string, string> | undefined, name: string): string | undefined {
  if (!attribs) return undefined
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(attribs)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function resolveScriptDescriptor(rawType: string | undefined): { mime: string; ext: string; role: string } {
  const base = (rawType ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
  if (
    !base ||
    base === "module" ||
    base === "text/javascript" ||
    base === "application/javascript" ||
    base === "text/ecmascript" ||
    base === "application/ecmascript"
  ) {
    return { mime: "application/javascript", ext: "js", role: "script-text" }
  }
  if (
    base === "importmap" ||
    base === "speculationrules" ||
    base === "application/json" ||
    base === "application/ld+json" ||
    base.endsWith("+json")
  ) {
    return {
      mime: base === "importmap" || base === "speculationrules" ? "application/json" : base,
      ext: "json",
      role: "structured-data-script",
    }
  }
  if (base === "application/xml" || base === "text/xml" || base.endsWith("+xml")) {
    return { mime: base, ext: "xml", role: "structured-data-script" }
  }
  return { mime: base, ext: "txt", role: "script-data" }
}

function sourcePathToken(node: DomNode, index: number): string {
  if (node.type === "tag" || node.type === "script" || node.type === "style") {
    return `${node.name ?? "unknown"}[${index}]`
  }
  return `${node.type ?? "unknown"}[${index}]`
}

function classifyLongAttribute(
  tag: string,
  name: string,
  value: string,
  thresholdBytes: number,
): CompiledWebpageAssetKind | undefined {
  if (tag.toLowerCase() === "path" && name.toLowerCase() === "d") return "svg-path-data"
  if (Buffer.byteLength(value, "utf8") > thresholdBytes) return "large-attribute"
  return undefined
}

function parseDataUri(value: string): { mime: string; body: string; placeholder: string } | undefined {
  const match = /^data:([^,;]*)(?:;[^,]*)?,(.*)$/is.exec(value)
  if (!match) return undefined
  const rawMime = (match[1] ?? "").trim().toLowerCase()
  const mime = rawMime || "text/plain"
  const body = match[2] ?? ""
  return {
    mime,
    body,
    placeholder: `data:${mime},__COMPILED_WEBPAGE_DATA_URI_ASSET__`,
  }
}

function containsEmbeddedDataUri(value: string): boolean {
  return /data:[^,;'"()\s]*(?:;[^,;'"()\s]*)*;base64,[A-Za-z0-9+/=]+/i.test(value)
}

function assetPathFor(id: string, kind: CompiledWebpageAssetKind, mime?: string): string {
  if (kind === "css") return `assets/styles/${id}.css`
  if (kind === "script") return `assets/scripts/${id}.${resolveScriptDescriptor(mime).ext}`
  if (kind === "svg-path-data") return `assets/svg/${id}.path.txt`
  if (kind === "image-data-uri") return `assets/images/${id}.${extensionForMime(mime)}.txt`
  if (kind === "data-uri") return `assets/values/${id}.data-uri.txt`
  return `assets/values/${id}.txt`
}

const IMAGE_MIME_TO_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/avif": "avif",
}

function extensionForMime(mime?: string): string {
  if (!mime) return "bin"
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? ""
  return IMAGE_MIME_TO_EXTENSION[base] ?? "bin"
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}
