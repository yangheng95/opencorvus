import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { decodeMarkdownFilePath } from "../utils/server-path"
import { fileReferenceReveal, parseFileReference, type FileRevealLocation } from "../utils/file-reference"

export class ArtifactDocumentReferenceError extends Error {
  override readonly name = "ArtifactDocumentReferenceError"
  constructor(
    readonly code: "INVALID_REFERENCE" | "SNAPSHOT_MISMATCH" | "RESOURCE_NOT_FOUND" | "RESOURCE_NOT_IMAGE",
    readonly reference: string,
    options?: ErrorOptions,
  ) {
    super(`Artifact document reference: ${code} (${reference})`, options)
  }
}

/** Resolve the authored URI once, relative to its document in the same immutable tree. */
export function resolveArtifactDocumentReference(
  source: TaskArtifactRef,
  manifest: TaskArtifactSnapshotManifest,
  reference: string,
): { ref: TaskArtifactRef; fragment: string } {
  if (
    manifest.project_id !== source.snapshot.project_id ||
    manifest.task_id !== source.snapshot.task_id ||
    manifest.snapshot_id !== source.snapshot.snapshot_id ||
    manifest.schema_version !== source.snapshot.schema_version
  ) throw new ArtifactDocumentReferenceError("SNAPSHOT_MISMATCH", reference)
  let path: string, fragment: string
  try {
    if (/^(?:[a-z][a-z0-9+.-]*:|[\/#])/i.test(reference) || reference.includes("\\"))
      throw new TypeError("Expected a relative document URI")
    const base = new URL(source.path.split("/").map(encodeURIComponent).join("/"), "https://artifact.invalid/")
    const resolved = new URL(reference, base)
    if (resolved.origin !== base.origin) throw new TypeError("Document URI changed origin")
    path = resolved.pathname.slice(1).split("/").map((segment) => {
      const value = decodeMarkdownFilePath(segment)
      if (/[\\/]/.test(value)) throw new TypeError("Encoded document path separator")
      return value
    }).join("/")
    fragment = resolved.hash
  } catch (cause) {
    throw new ArtifactDocumentReferenceError("INVALID_REFERENCE", reference, { cause })
  }
  const file = manifest.trees[source.tree]?.files.find((file) => file.path === path)
  if (!file) throw new ArtifactDocumentReferenceError("RESOURCE_NOT_FOUND", reference)
  return { ref: { snapshot: source.snapshot, tree: source.tree, ...file }, fragment }
}

/** File citations use the shared location grammar before decoding their URI path. */
export function resolveArtifactDocumentFileLink(
  source: TaskArtifactRef,
  manifest: TaskArtifactSnapshotManifest,
  reference: string,
): { ref: TaskArtifactRef; location: FileRevealLocation | undefined } {
  const citation = parseFileReference(reference)
  const target = resolveArtifactDocumentReference(source, manifest, citation.path)
  return {
    ref: target.ref,
    location: fileReferenceReveal({
      ...citation,
      ...(target.ref.media_type === "text/markdown" && target.fragment
        ? { markdownSection: target.fragment.slice(1) } : {}),
    }),
  }
}
