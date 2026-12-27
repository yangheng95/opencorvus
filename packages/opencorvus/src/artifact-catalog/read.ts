import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
import { materializeTaskArtifactResource } from "@/task-artifact/materialization"
import {
  verifyTaskArtifactRef,
  type TaskArtifactReadAuthority,
  readTaskArtifactContent,
  readTaskArtifactSnapshotManifest,
  TaskArtifactLocatorMismatchError,
  TaskArtifactSnapshotNotFoundError,
} from "@/task-artifact/store"
import {
  ArtifactReadLocatorSchema,
  type ArtifactReadLocator,
  type ArtifactReadInput,
  ArtifactInlineReadInputSchema,
  type ArtifactReadRequest,
  ArtifactReadInputSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import type { ArtifactReadResult } from "./model"
import { Database } from "@/storage/db"
import {
  ArtifactReadNotFoundError,
  ArtifactReadRangeError,
  exactEngineArtifactReadIndex,
  exactEngineArtifactReadWindow,
  boundedEngineArtifactTextReadResult,
} from "./engine-read"
import { textReadResult } from "./text-window"

function translateSnapshotNotFound(error: unknown): never {
  if (error instanceof TaskArtifactSnapshotNotFoundError || error instanceof TaskArtifactLocatorMismatchError) {
    throw new ArtifactReadNotFoundError(`artifact_read: ${error.message}`)
  }
  throw error
}

/** Resolve immutable identity without requesting a presentation window. */
export async function verifyArtifactLocator(input: {
  authority: TaskArtifactReadAuthority
  locator: ArtifactReadLocator
}): Promise<void> {
  const locator = ArtifactReadLocatorSchema.parse(input.locator)
  switch (locator.source) {
    case "engine_artifact":
      requireEngineArtifactByLocator({ taskID: input.authority.taskID, locator })
      return
    case "task_artifact_snapshot":
      await readTaskArtifactSnapshotManifest({ ...input.authority, snapshot: locator.snapshot }).catch(
        translateSnapshotNotFound,
      )
      return
    case "task_artifact_resource":
      await verifyTaskArtifactRef({ ...input.authority, ref: locator.ref }).catch(translateSnapshotNotFound)
      return
  }
}

export function artifactContentRange({
  byteStart,
  byteEnd,
  totalBytes,
}: {
  byteStart: number
  byteEnd: number
  totalBytes: number
}): string {
  if (byteStart === totalBytes && byteEnd === totalBytes) return `bytes */${totalBytes}`
  if (byteStart < 0 || byteEnd <= byteStart || byteEnd > totalBytes) throw new Error("Invalid Artifact byte window")
  return `bytes ${byteStart}-${byteEnd - 1}/${totalBytes}`
}

/** Original-byte transport for the web reader; model inline text keeps its UTF-8 contract. */
export async function readTaskArtifactBytes(input: {
  authority: TaskArtifactReadAuthority
  read: Omit<ArtifactReadInput, "delivery">
}) {
  const read = ArtifactInlineReadInputSchema.parse(input.read)
  if (read.locator.source === "task_artifact_resource") {
    const ref = read.locator.ref
    if (ref.snapshot.task_id !== input.authority.taskID) {
      throw new ArtifactReadNotFoundError(`artifact_read: Task Artifact resource belongs to another Task`)
    }
    const text = isDecodableText(ref.media_type, ref.path)
    if (read.byte_offset > ref.bytes) {
      throw new ArtifactReadRangeError(
        `artifact_read resource ${ref.tree}/${ref.path}: byte_offset ${read.byte_offset} exceeds ${ref.bytes}`,
      )
    }
    const { bytes, sha256: digest } = await readTaskArtifactContent({
      ...input.authority,
      ref,
      window: { offset: read.byte_offset, maxBytes: read.max_bytes },
    }).catch(translateSnapshotNotFound)
    return {
      bytes,
      byteStart: read.byte_offset,
      byteEnd: read.byte_offset + bytes.byteLength,
      totalBytes: ref.bytes,
      mediaType: ref.media_type,
      sha256: digest,
      filename: text || read.byte_offset === ref.bytes ? undefined : (ref.path.split("/").at(-1) ?? "artifact"),
    }
  }
  if (read.locator.source === "engine_artifact") {
    const locator = read.locator
    return Database.transaction((db) => {
      const index = exactEngineArtifactReadIndex({
        db,
        taskID: input.authority.taskID,
        artifactID: locator.artifact_id,
        catalogRevision: locator.catalog_revision,
        expectedSHA256: locator.expected_sha256,
      })
      const window = exactEngineArtifactReadWindow({
        db,
        index,
        byteOffset: read.byte_offset,
        maxBytes: read.max_bytes,
      })
      const relativeOffset = read.byte_offset - window.windowStart
      const available = Math.max(0, index.payloadBytes - read.byte_offset)
      const count = Math.min(read.max_bytes, available)
      const bytes = Uint8Array.from(window.bytes.subarray(relativeOffset, relativeOffset + count))
      return {
        bytes,
        byteStart: read.byte_offset,
        byteEnd: read.byte_offset + bytes.byteLength,
        totalBytes: index.payloadBytes,
        mediaType: "application/json",
        sha256: index.payloadSHA256,
        filename: undefined,
      }
    })
  }
  if (read.locator.snapshot.task_id !== input.authority.taskID) {
    throw new ArtifactReadNotFoundError(`artifact_read: Task Artifact snapshot belongs to another Task`)
  }
  const record = await readTaskArtifactSnapshotManifest({
    ...input.authority,
    snapshot: read.locator.snapshot,
  }).catch(translateSnapshotNotFound)
  const totalBytes = record.manifestBytes.byteLength
  if (read.byte_offset > totalBytes) {
    throw new ArtifactReadRangeError(
      `artifact_read snapshot ${record.identity.snapshot_id}: byte_offset ${read.byte_offset} exceeds ${totalBytes}`,
    )
  }
  const bytes = Uint8Array.from(record.manifestBytes.subarray(read.byte_offset, read.byte_offset + read.max_bytes))
  return {
    bytes,
    byteStart: read.byte_offset,
    byteEnd: read.byte_offset + bytes.byteLength,
    totalBytes,
    mediaType: "application/json",
    sha256: record.identity.manifest_sha256,
    filename: undefined,
  }
}

export async function readTaskArtifact(input: {
  authority: TaskArtifactReadAuthority
  read: ArtifactReadRequest
}): Promise<ArtifactReadResult> {
  const read = ArtifactReadInputSchema.parse(input.read)
  if (read.delivery === "materialized_file") {
    if (read.locator.source !== "task_artifact_resource") {
      throw new Error("artifact_read materialized_file requires one exact task_artifact_resource locator")
    }
    if (read.locator.ref.snapshot.task_id !== input.authority.taskID) {
      throw new ArtifactReadNotFoundError(`artifact_read: Task Artifact resource belongs to another Task`)
    }
    const file = await materializeTaskArtifactResource({ ...input.authority, ref: read.locator.ref }).catch(
      translateSnapshotNotFound,
    )
    return {
      chunk: {
        locator: read.locator,
        media_type: read.locator.ref.media_type,
        byte_start: 0,
        byte_end: file.bytes,
        next_offset: null,
        total_bytes: file.bytes,
        complete: true,
        sha256: file.sha256,
        materialized_path: file.path,
        attachment: false,
      },
    }
  }
  if (read.locator.source === "engine_artifact") {
    const locator = read.locator
    return Database.transaction((db) => {
      const index = exactEngineArtifactReadIndex({
        db,
        taskID: input.authority.taskID,
        artifactID: locator.artifact_id,
        catalogRevision: locator.catalog_revision,
        expectedSHA256: locator.expected_sha256,
      })
      const window = exactEngineArtifactReadWindow({
        db,
        index,
        byteOffset: read.byte_offset,
        maxBytes: read.max_bytes,
      })
      return boundedEngineArtifactTextReadResult({
        locator,
        index,
        ...window,
        byteOffset: read.byte_offset,
        maxBytes: read.max_bytes,
      })
    })
  }
  if (read.locator.source === "task_artifact_snapshot") {
    if (read.locator.snapshot.task_id !== input.authority.taskID) {
      throw new ArtifactReadNotFoundError(`artifact_read: Task Artifact snapshot belongs to another Task`)
    }
    const record = await readTaskArtifactSnapshotManifest({
      ...input.authority,
      snapshot: read.locator.snapshot,
    }).catch(translateSnapshotNotFound)
    return textReadResult({
      locator: read.locator,
      bytes: record.manifestBytes,
      sha256: record.identity.manifest_sha256,
      mediaType: "application/json",
      byteOffset: read.byte_offset,
      maxBytes: read.max_bytes,
      context: `artifact_read snapshot ${record.identity.snapshot_id}`,
    })
  }
  if (read.locator.ref.snapshot.task_id !== input.authority.taskID) {
    throw new ArtifactReadNotFoundError(`artifact_read: Task Artifact resource belongs to another Task`)
  }
  const ref = read.locator.ref
  if (isDecodableText(ref.media_type, ref.path)) {
    const context = `artifact_read resource ${ref.tree}/${ref.path}`
    if (read.byte_offset > ref.bytes)
      throw new ArtifactReadRangeError(`${context}: byte_offset ${read.byte_offset} exceeds ${ref.bytes}`)
    // One lookahead byte distinguishes a split code point from an invalid EOF.
    const { bytes } = await readTaskArtifactContent({
      ...input.authority,
      ref,
      window: { offset: read.byte_offset, maxBytes: read.max_bytes + 1 },
    }).catch(translateSnapshotNotFound)
    return textReadResult({
      locator: read.locator,
      bytes,
      totalBytes: ref.bytes,
      sha256: ref.sha256,
      mediaType: ref.media_type,
      byteOffset: read.byte_offset,
      maxBytes: read.max_bytes,
      context,
    })
  }
  if (read.byte_offset !== 0) {
    throw new ArtifactReadRangeError(
      "artifact_read binary resource: byte_offset must be 0 because binary media is returned as one complete attachment",
    )
  }
  const { bytes, sha256: digest } = await readTaskArtifactContent({ ...input.authority, ref }).catch(
    translateSnapshotNotFound,
  )
  return {
    chunk: {
      locator: read.locator,
      media_type: read.locator.ref.media_type,
      byte_start: 0,
      byte_end: bytes.byteLength,
      next_offset: null,
      total_bytes: bytes.byteLength,
      complete: true,
      sha256: digest,
      attachment: true,
    },
    attachment: {
      bytes,
      filename: read.locator.ref.path.split("/").at(-1) ?? "artifact",
    },
  }
}
