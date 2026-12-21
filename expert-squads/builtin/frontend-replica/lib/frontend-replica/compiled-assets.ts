import path from "node:path"
import fs from "node:fs/promises"
import {
  type SourceInputProvenance,
  type CompiledWebpageEvidence,
  type ResolvedCompiledWebpageAsset,
  type SourceBounds,
} from "./project-model"
import {
  CompiledWebpageStructureSchema,
  CompiledWebpageAssetGraphSchema,
  type CompiledWebpageAsset,
  type CompiledWebpageNode,
  type CompiledWebpageStructure,
  type CompiledWebpageAttribute,
} from "@opencorvus-ai/plugin"
import { readJsonRequired, recordConsumedSourceInput } from "./project-files"
import { createHash } from "node:crypto"
import { parseDataUrl } from "./project-values"

export async function readCompiledWebpageEvidence(
  webpageEvidenceDir: string,
  provenance: SourceInputProvenance = { rootDir: webpageEvidenceDir, consumedPaths: new Set() },
): Promise<CompiledWebpageEvidence> {
  const pageIrPath = path.join(webpageEvidenceDir, "page.ir.json")
  const assetGraphPath = path.join(webpageEvidenceDir, "assets", "manifest.json")
  const pageIr = CompiledWebpageStructureSchema.parse(await readJsonRequired(pageIrPath, provenance))
  const assetGraph = CompiledWebpageAssetGraphSchema.parse(await readJsonRequired(assetGraphPath, provenance))
  if (assetGraph.sourceIr !== "page.ir.json") {
    throw new Error(`Compiled webpage asset graph sourceIr must be page.ir.json: ${assetGraph.sourceIr}`)
  }
  if (pageIr.stats.sidecarAssets !== assetGraph.assets.length) {
    throw new Error(
      `Compiled webpage sidecar count mismatch: page.ir.json=${pageIr.stats.sidecarAssets}, manifest=${assetGraph.assets.length}`,
    )
  }

  const assetsById = new Map<string, ResolvedCompiledWebpageAsset>()
  const assetPaths = new Set<string>()
  for (const asset of assetGraph.assets) {
    if (assetsById.has(asset.id)) throw new Error(`Duplicate compiled webpage asset id: ${asset.id}`)
    const relativePath = assertCompiledAssetPath(asset)
    if (assetPaths.has(relativePath)) throw new Error(`Duplicate compiled webpage asset path: ${relativePath}`)
    assetPaths.add(relativePath)
    const absolutePath = path.resolve(webpageEvidenceDir, ...relativePath.split("/"))
    const bytes = await fs.readFile(absolutePath)
    recordConsumedSourceInput(provenance, absolutePath)
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch (error) {
      throw new Error(`Compiled webpage asset is not valid UTF-8: ${asset.id}`, { cause: error })
    }
    const digest = createHash("sha256").update(bytes).digest("hex")
    if (digest !== asset.sha256) throw new Error(`Compiled webpage asset digest mismatch: ${asset.id}`)
    if (bytes.byteLength !== asset.bytes) throw new Error(`Compiled webpage asset byte count mismatch: ${asset.id}`)
    if (text.length !== asset.chars) throw new Error(`Compiled webpage asset character count mismatch: ${asset.id}`)
    if (asset.kind === "image-data-uri" || asset.kind === "data-uri") {
      const parsed = parseDataUrl(text)
      if (!parsed || parsed.mime !== asset.mime) {
        throw new Error(`Compiled webpage data URI MIME mismatch: ${asset.id}`)
      }
    }
    if (asset.kind === "svg-path-data" && text.trim().length === 0) {
      throw new Error(`Compiled webpage SVG path asset is empty: ${asset.id}`)
    }
    assetsById.set(asset.id, { manifest: asset, text })
  }

  validateCompiledAssetReferences(pageIr.root, assetsById)
  await assertNoUndeclaredCompiledAssets(webpageEvidenceDir, assetPaths)
  return { pageIr, assetGraph, assetsById }
}

async function assertNoUndeclaredCompiledAssets(webpageEvidenceDir: string, declaredPaths: Set<string>): Promise<void> {
  const assetsRoot = path.join(webpageEvidenceDir, "assets")
  async function visit(directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const absolutePath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(absolutePath)
        continue
      }
      if (!entry.isFile()) throw new Error(`Compiled webpage assets contain an unsupported entry: ${absolutePath}`)
      const relativePath = path.relative(webpageEvidenceDir, absolutePath).split(path.sep).join("/")
      if (relativePath !== "assets/manifest.json" && !declaredPaths.has(relativePath)) {
        throw new Error(`Compiled webpage asset file is not declared by manifest: ${relativePath}`)
      }
    }
  }
  await visit(assetsRoot)
}

function assertCompiledAssetPath(asset: CompiledWebpageAsset): string {
  const normalized = asset.path.replaceAll("\\", "/")
  if (
    normalized !== asset.path ||
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((segment) => segment === "" || segment === "." || segment === "..") ||
    !normalized.startsWith("assets/")
  ) {
    throw new Error(`Compiled webpage asset path is invalid: ${asset.path}`)
  }
  const validLocation =
    (asset.kind === "css" && /^assets\/styles\/[^/]+\.css$/.test(normalized)) ||
    (asset.kind === "script" && /^assets\/scripts\/[^/]+\.js$/.test(normalized)) ||
    (asset.kind === "svg-path-data" && /^assets\/svg\/[^/]+\.path\.txt$/.test(normalized)) ||
    (asset.kind === "image-data-uri" && /^assets\/images\/[^/]+\.[^.]+\.txt$/.test(normalized)) ||
    (asset.kind === "data-uri" && /^assets\/values\/[^/]+\.data-uri\.txt$/.test(normalized)) ||
    ((asset.kind === "large-attribute" || asset.kind === "large-text") &&
      /^assets\/values\/[^/]+\.txt$/.test(normalized))
  if (!validLocation) throw new Error(`Compiled webpage asset kind/path mismatch: ${asset.id}`)
  return normalized
}

function validateCompiledAssetReferences(
  root: CompiledWebpageNode,
  assetsById: Map<string, ResolvedCompiledWebpageAsset>,
): void {
  const nodesById = new Map<string, CompiledWebpageNode>()
  const parentTagsById = new Map<string, string | undefined>()
  function collect(node: CompiledWebpageNode, parentTag?: string): void {
    if (nodesById.has(node.id)) throw new Error(`Duplicate compiled webpage node id: ${node.id}`)
    nodesById.set(node.id, node)
    parentTagsById.set(node.id, parentTag)
    for (const child of node.children ?? []) collect(child, node.tag ?? parentTag)
  }
  collect(root)

  const expectedEdges = new Set<string>()
  for (const node of nodesById.values()) {
    if (node.assetId) {
      const parentTag = parentTagsById.get(node.id)
      const expectedKind =
        parentTag?.toLowerCase() === "style" ? "css" : parentTag?.toLowerCase() === "script" ? "script" : "large-text"
      const asset = requireCompiledAsset(assetsById, node.assetId, node.id)
      if (asset.manifest.kind !== expectedKind) {
        throw new Error(`Compiled webpage text asset kind mismatch: ${node.assetId}`)
      }
      assertAssetUse(asset.manifest, node.id, parentTag, undefined)
      expectedEdges.add(
        assetUseKey(
          node.assetId,
          node.id,
          parentTag,
          undefined,
          expectedKind === "css" ? "stylesheet-text" : expectedKind === "script" ? "script-text" : "text-node",
        ),
      )
    }
    for (const attr of node.attrs ?? []) {
      if (!attr.assetId) continue
      const asset = requireCompiledAsset(assetsById, attr.assetId, `${node.id}.${attr.name}`)
      const allowedKinds =
        node.tag?.toLowerCase() === "path" && attr.name === "d"
          ? new Set(["svg-path-data"])
          : new Set(["data-uri", "image-data-uri", "large-attribute"])
      if (!allowedKinds.has(asset.manifest.kind)) {
        throw new Error(`Compiled webpage attribute asset kind mismatch: ${attr.assetId}`)
      }
      assertAssetUse(asset.manifest, node.id, node.tag, attr.name)
      const role =
        asset.manifest.kind === "svg-path-data"
          ? "svg-geometry"
          : asset.manifest.kind === "large-attribute"
            ? "attribute-value"
            : "attribute-data-uri"
      expectedEdges.add(assetUseKey(attr.assetId, node.id, node.tag, attr.name, role))
    }
  }

  const actualEdges = new Set<string>()
  for (const asset of assetsById.values()) {
    if (asset.manifest.usedBy.length === 0) throw new Error(`Compiled webpage asset has no owner: ${asset.manifest.id}`)
    for (const use of asset.manifest.usedBy) {
      const node = nodesById.get(use.nodeId)
      if (!node) throw new Error(`Compiled webpage asset owner is missing: ${asset.manifest.id}`)
      const ownerTag = node.type === "text" ? parentTagsById.get(node.id) : node.tag
      if (use.tag !== ownerTag) {
        throw new Error(`Compiled webpage asset owner tag mismatch: ${asset.manifest.id}`)
      }
      if (use.attribute !== undefined && !(node.attrs ?? []).some((attr) => attr.name === use.attribute)) {
        throw new Error(`Compiled webpage asset owner attribute mismatch: ${asset.manifest.id}`)
      }
      if (use.role !== asset.manifest.semanticRole) {
        throw new Error(`Compiled webpage asset semantic role mismatch: ${asset.manifest.id}`)
      }
      const key = assetUseKey(asset.manifest.id, use.nodeId, use.tag, use.attribute, use.role)
      if (actualEdges.has(key)) throw new Error(`Duplicate compiled webpage asset ownership: ${asset.manifest.id}`)
      actualEdges.add(key)
    }
  }
  if (expectedEdges.size !== actualEdges.size || [...expectedEdges].some((edge) => !actualEdges.has(edge))) {
    throw new Error("Compiled webpage IR references and manifest ownership do not match")
  }
}

function assetUseKey(
  assetId: string,
  nodeId: string,
  tag: string | undefined,
  attribute: string | undefined,
  role: string | undefined,
): string {
  return JSON.stringify([assetId, nodeId, tag ?? null, attribute ?? null, role ?? null])
}

export function requireCompiledAsset(
  assetsById: Map<string, ResolvedCompiledWebpageAsset>,
  assetId: string,
  owner: string,
): ResolvedCompiledWebpageAsset {
  const asset = assetsById.get(assetId)
  if (!asset) throw new Error(`Compiled webpage assetId ${assetId} referenced by ${owner} is missing from manifest`)
  return asset
}

function assertAssetUse(
  asset: CompiledWebpageAsset,
  nodeId: string,
  tag: string | undefined,
  attribute: string | undefined,
): void {
  const matches = asset.usedBy.some((use) => use.nodeId === nodeId && use.tag === tag && use.attribute === attribute)
  if (!matches) throw new Error(`Compiled webpage asset ownership mismatch: ${asset.id}`)
}

export function resolveCompiledPageIr(evidence: CompiledWebpageEvidence): CompiledWebpageStructure {
  function resolveNode(node: CompiledWebpageNode): CompiledWebpageNode {
    if (node.type === "text") {
      return {
        ...node,
        text: node.assetId ? requireCompiledAsset(evidence.assetsById, node.assetId, node.id).text : (node.text ?? ""),
        assetId: undefined,
      }
    }
    return {
      ...node,
      attrs: node.attrs?.map((attr) => resolveCompiledAttribute(node, attr, evidence.assetsById)),
      children: node.children?.map(resolveNode),
    }
  }
  return { ...evidence.pageIr, root: resolveNode(evidence.pageIr.root) }
}

function resolveCompiledAttribute(
  node: CompiledWebpageNode,
  attr: CompiledWebpageAttribute,
  assetsById: Map<string, ResolvedCompiledWebpageAsset>,
): CompiledWebpageAttribute {
  if (attr.assetId) {
    const asset = requireCompiledAsset(assetsById, attr.assetId, `${node.id}.${attr.name}`)
    return { ...attr, value: asset.text, assetId: undefined }
  }
  return { ...attr, value: attr.value ?? "" }
}

export function extractNodeBounds(pageIr: unknown): Map<string, SourceBounds> {
  const boundsById = new Map<string, SourceBounds>()

  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!value || typeof value !== "object") return
    const row = value as Record<string, unknown>
    const bounds = asSourceBounds((row.layout as Record<string, unknown> | undefined)?.bounds)
    if (typeof row.id === "string" && bounds) boundsById.set(row.id, bounds)
    if (row.root) visit(row.root)
    if (Array.isArray(row.children)) {
      for (const child of row.children) visit(child)
    }
  }

  visit(pageIr)
  return boundsById
}

export function asSourceBounds(value: unknown): SourceBounds | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as Record<string, unknown>
  const x = typeof row.x === "number" ? row.x : undefined
  const y = typeof row.y === "number" ? row.y : undefined
  const w = typeof row.w === "number" ? row.w : typeof row.width === "number" ? row.width : undefined
  const h = typeof row.h === "number" ? row.h : typeof row.height === "number" ? row.height : undefined
  if (x === undefined || y === undefined || w === undefined || h === undefined) return undefined
  return { x, y, w, h }
}
