import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import type { ApiAuthority } from "./api"
import { loadConversationArtifactContent, type ArtifactReadLocator, type ConversationArtifactContent } from "./conversation-artifact"
import type { FileContent } from "./file-workbench"
import { materializeProjectMarkup, projectHtml } from "./project-html"

export type SnapshotHtmlReader = (locator: ArtifactReadLocator, signal?: AbortSignal) => Promise<ConversationArtifactContent>

function toFileContent(loaded: ConversationArtifactContent): FileContent {
  if (loaded.text !== undefined && !loaded.decodingError && !loaded.mediaType.toLowerCase().startsWith("image/")) {
    return {
      type: "text",
      content: loaded.text,
      mimeType: loaded.mediaType,
      sizeBytes: loaded.totalBytes,
    }
  }
  return {
    type: "binary",
    encoding: "base64",
    content: uint8ToBase64(loaded.bytes),
    mimeType: loaded.mediaType,
    sizeBytes: loaded.totalBytes,
  }
}

/**
 * Materialize an HTML document inside an immutable TaskArtifactSnapshot by
 * resolving sibling CSS, JS modules, and images from the same snapshot tree
 * through the canonical `project-html` bundler.
 */
export async function buildSnapshotHtmlPreviewDocument(input: {
  html: string
  source: TaskArtifactRef
  taskID: string
  directory: string
  authority?: ApiAuthority
  signal?: AbortSignal
  readArtifact?: SnapshotHtmlReader
}): Promise<{ html: string; missing: string[] }> {
  const reader: SnapshotHtmlReader =
    input.readArtifact ??
    ((locator, signal) =>
      loadConversationArtifactContent({
        taskID: input.taskID,
        directory: input.directory,
        authority: input.authority,
        locator,
        signal,
      }))

  const manifestContent = await reader(
    {
      source: "task_artifact_snapshot",
      snapshot: input.source.snapshot,
    },
    input.signal,
  )
  input.signal?.throwIfAborted()
  if (!manifestContent.text) {
    throw new Error("Snapshot manifest is unavailable for HTML dependency resolution")
  }
  const manifest = JSON.parse(manifestContent.text) as TaskArtifactSnapshotManifest
  const treeFiles = manifest.trees[input.source.tree]?.files ?? []
  const fileByPath = new Map(treeFiles.map((file) => [file.path, file]))
  const cache = new Map<string, Promise<FileContent>>()

  const read = (targetPath: string): Promise<FileContent> => {
    const normalized = targetPath.replace(/^\/+/, "")
    const cached = cache.get(normalized)
    if (cached) return cached
    const file = fileByPath.get(normalized)
    if (!file) {
      return Promise.reject(new Error(`Snapshot resource not found: ${normalized}`))
    }
    const pending = reader(
      {
        source: "task_artifact_resource",
        ref: {
          snapshot: input.source.snapshot,
          tree: input.source.tree,
          ...file,
        },
      },
      input.signal,
    ).then(toFileContent)
    cache.set(normalized, pending)
    return pending
  }

  const built = await projectHtml({
    html: input.html,
    directory: "/snapshot",
    path: input.source.path,
    read,
  })
  return {
    html: materializeProjectMarkup(built.markup),
    missing: [...built.missing.keys()],
  }
}
