import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { decodePngEvidence, TaskArtifactSnapshotLocatorSchema, tool, type ToolFetch } from "@opencorvus-ai/plugin"

// PNG means Portable Network Graphics; SHA-256 means Secure Hash Algorithm 256-bit.
const TREE = "frontend-innovate-figma-resource"
const RESOURCE_MANIFEST = "figma-resource-manifest.json"
const NODE_CONTEXT = "node-context.json"
const REFERENCE_IMAGE = "reference.png"

type FigmaNodeResponse = {
  nodes?: Record<string, { document?: unknown } | null>
}

type FigmaImageResponse = {
  images?: Record<string, string | null>
}

function parseFigmaUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== "https:" || !/(^|\.)figma\.com$/i.test(url.hostname)) {
    throw new Error("figma_url must be an HTTPS figma.com URL")
  }
  const parts = url.pathname.split("/").filter(Boolean)
  if (parts.length < 2 || !["design", "file", "proto", "board"].includes(parts[0]!)) {
    throw new Error("figma_url must identify a Figma design, file, prototype, or board")
  }
  const fileKey = parts[1]!
  if (!/^[A-Za-z0-9_-]+$/.test(fileKey)) throw new Error("figma_url contains an invalid file key")
  const rawNodeID = url.searchParams.get("node-id")
  if (!rawNodeID) throw new Error("figma_url must contain a node-id query parameter")
  const nodeID = rawNodeID.includes(":") ? rawNodeID : rawNodeID.replaceAll("-", ":")
  if (!/^[A-Za-z0-9:_-]+$/.test(nodeID)) throw new Error("figma_url contains an invalid node-id")
  return { fileKey, nodeID }
}

async function fetchJson<T>(
  fetchImplementation: ToolFetch,
  url: string,
  token: string,
  signal: AbortSignal,
  label: string,
): Promise<T> {
  const response = await fetchImplementation(url, {
    headers: { "X-Figma-Token": token },
    signal,
  })
  if (!response.ok) throw new Error(`${label} failed with HTTP ${response.status}`)
  return (await response.json()) as T
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8")
}

export default tool({
  description:
    "Publish one explicit Figma node screenshot, node context, and stable resource manifest as an immutable Task Artifact catalog snapshot. Returns only the generic task_artifact_snapshot locator; it does not expose runtime paths, dispatch frontend_design, or infer design intent.",
  args: {
    figma_url: tool.schema
      .string()
      .min(1)
      .describe("HTTPS Figma design/file/prototype/board URL with an explicit node-id query parameter."),
    screenshot_intent: tool.schema
      .enum(["visual_reference", "design_source"])
      .describe("Explicit frontend_design intent for the materialized node screenshot."),
  },
  async execute(args, context) {
    const configuredToken = context.configuration.figma_token
    const token = typeof configuredToken === "string" ? configuredToken.trim() : ""
    if (!token) throw new Error("frontend-innovate figma_token configuration is required to materialize Figma resources")
    const { fileKey, nodeID } = parseFigmaUrl(args.figma_url)
    const encodedFileKey = encodeURIComponent(fileKey)
    const encodedNodeID = encodeURIComponent(nodeID)
    const nodeResponse = await fetchJson<FigmaNodeResponse>(
      context.host.fetch,
      `https://api.figma.com/v1/files/${encodedFileKey}/nodes?ids=${encodedNodeID}`,
      token,
      context.abort,
      "Figma node context request",
    )
    const node = nodeResponse.nodes?.[nodeID]
    if (!isObjectRecord(node) || !isObjectRecord(node.document)) {
      throw new Error(`Figma node context response does not contain node ${nodeID}`)
    }
    const imageResponse = await fetchJson<FigmaImageResponse>(
      context.host.fetch,
      `https://api.figma.com/v1/images/${encodedFileKey}?ids=${encodedNodeID}&format=png&scale=1`,
      token,
      context.abort,
      "Figma image request",
    )
    const imageUrl = imageResponse.images?.[nodeID]
    if (!imageUrl) throw new Error(`Figma image response does not contain node ${nodeID}`)
    const image = await context.host.fetch(imageUrl, { signal: context.abort })
    if (!image.ok) throw new Error(`Figma node image download failed with HTTP ${image.status}`)
    const screenshot = Buffer.from(await image.arrayBuffer())
    decodePngEvidence(screenshot)

    const nodeContext = jsonBytes(nodeResponse)
    const resourceManifest = jsonBytes({
      schema_version: 1,
      resource_kind: "figma_node",
      source_url: args.figma_url,
      file_key: fileKey,
      node_id: nodeID,
      manifest: {
        path: RESOURCE_MANIFEST,
        media_type: "application/json",
        intent: "resource_manifest",
      },
      resources: [
        {
          path: NODE_CONTEXT,
          media_type: "application/json",
          intent: "design_source",
          bytes: nodeContext.byteLength,
          sha256: sha256(nodeContext),
        },
        {
          path: REFERENCE_IMAGE,
          media_type: "image/png",
          intent: args.screenshot_intent,
          bytes: screenshot.byteLength,
          sha256: sha256(screenshot),
        },
      ],
    })
    const stage = await context.host.taskArtifacts.stage({ trees: [TREE] })
    const outputDirectory = stage.treeDirectories[TREE]!
    await Promise.all([
      writeFile(path.join(outputDirectory, RESOURCE_MANIFEST), resourceManifest, { flag: "wx" }),
      writeFile(path.join(outputDirectory, NODE_CONTEXT), nodeContext, { flag: "wx" }),
      writeFile(path.join(outputDirectory, REFERENCE_IMAGE), screenshot, { flag: "wx" }),
    ])

    const publication = await context.host.taskArtifacts.publish(stage, {
      snapshot_kind: "catalog",
      files: [
        { tree: TREE, path: RESOURCE_MANIFEST, media_type: "application/json" },
        { tree: TREE, path: NODE_CONTEXT, media_type: "application/json" },
        { tree: TREE, path: REFERENCE_IMAGE, media_type: "image/png" },
      ],
    })
    return JSON.stringify(
      TaskArtifactSnapshotLocatorSchema.parse({
        source: "task_artifact_snapshot",
        snapshot: publication.snapshot,
      }),
      null,
      2,
    )
  },
})
