import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import type { ApiAuthority } from "./api"
import { loadConversationArtifactContent } from "./conversation-artifact"
import { ArtifactDocumentReferenceError, resolveArtifactDocumentReference } from "./artifact-document-reference"

/** Image policy shares the document URI resolver used by file navigation. */
export function resolveArtifactDocumentImage(
  source: TaskArtifactRef,
  manifest: TaskArtifactSnapshotManifest,
  reference: string,
): { ref: TaskArtifactRef; fragment: string } {
  const target = resolveArtifactDocumentReference(source, manifest, reference)
  if (!target.ref.media_type.startsWith("image/"))
    throw new ArtifactDocumentReferenceError("RESOURCE_NOT_IMAGE", reference)
  return target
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
