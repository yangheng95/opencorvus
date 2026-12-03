import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import type { ApiAuthority } from "./api"
import { loadConversationArtifactContent } from "./conversation-artifact"
import { decodeMarkdownFilePath } from "../utils/server-path"

export class ArtifactDocumentImageError extends Error {
  override readonly name = "ArtifactDocumentImageError"
  constructor(
    readonly code: "INVALID_REFERENCE" | "SNAPSHOT_MISMATCH" | "RESOURCE_NOT_FOUND" | "RESOURCE_NOT_IMAGE",
    readonly reference: string,
    options?: ErrorOptions,
  ) {
    super(`Artifact document image: ${code} (${reference})`, options)
  }
}

/** Resolve a document URI within its immutable resource tree, never against the project filesystem. */
export function resolveArtifactDocumentImage(
  source: TaskArtifactRef,
  manifest: TaskArtifactSnapshotManifest,
  reference: string,
): { ref: TaskArtifactRef; fragment: string } {
  if (
    manifest.project_id !== source.snapshot.project_id ||
    manifest.task_id !== source.snapshot.task_id ||
    manifest.snapshot_id !== source.snapshot.snapshot_id ||
    manifest.schema_version !== source.snapshot.schema_version
  )
    throw new ArtifactDocumentImageError("SNAPSHOT_MISMATCH", reference)
  let path: string, fragment: string
  try {
    if (/^(?:[a-z][a-z0-9+.-]*:|[\/#])/i.test(reference) || reference.includes("\\"))
      throw new TypeError("Expected a relative image URI")
    const base = new URL(source.path.split("/").map(encodeURIComponent).join("/"), "https://artifact.invalid/")
    const resolved = new URL(reference, base)
    if (resolved.origin !== base.origin) throw new TypeError("Image URI changed origin")
    path = resolved.pathname
      .slice(1)
      .split("/")
      .map((segment) => {
        const value = decodeMarkdownFilePath(segment)
        if (/[\\/]/.test(value)) throw new TypeError("Encoded image path separator")
        return value
      })
      .join("/")
    fragment = resolved.hash
  } catch (cause) {
    throw new ArtifactDocumentImageError("INVALID_REFERENCE", reference, { cause })
  }
  const file = manifest.trees[source.tree]?.files.find((file) => file.path === path)
  if (!file) throw new ArtifactDocumentImageError("RESOURCE_NOT_FOUND", reference)
  if (!file.media_type.startsWith("image/")) throw new ArtifactDocumentImageError("RESOURCE_NOT_IMAGE", reference)
  return { ref: { snapshot: source.snapshot, tree: source.tree, ...file }, fragment }
}

/** Each lazy image keeps its document's accepted directory, authority and abort signal for both reads. */
export async function loadArtifactDocumentImage(input: {
  taskID: string
  source: TaskArtifactRef
  reference: string
  authority: ApiAuthority
  directory: string
  signal: AbortSignal
}): Promise<string> {
  const { source, reference, ...scope } = input
  const snapshot = await loadConversationArtifactContent({
    ...scope,
    locator: { source: "task_artifact_snapshot", snapshot: source.snapshot },
  })
  if (snapshot.decodingError) throw snapshot.decodingError
  const manifest = JSON.parse(snapshot.text ?? "") as TaskArtifactSnapshotManifest
  const image = resolveArtifactDocumentImage(source, manifest, reference)
  const content = await loadConversationArtifactContent({
    ...scope,
    locator: { source: "task_artifact_resource", ref: image.ref },
  })
  input.signal.throwIfAborted()
  return `data:${content.mediaType};base64,${uint8ToBase64(content.bytes)}${image.fragment}`
}
