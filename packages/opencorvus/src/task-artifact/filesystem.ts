import path from "node:path"
import fs from "node:fs/promises"
import { type TaskArtifactReadAuthority } from "./contracts"
import { createHash } from "node:crypto"
import { type TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { type ArtifactProducer } from "@opencorvus-ai/plugin/artifact-catalog"
import { Filesystem } from "@/util/filesystem"
import { type BigIntStats } from "node:fs"

export function catalogLockKey(scope: TaskArtifactReadAuthority): string {
  return `task-artifact-catalog:${scope.projectID}:${scope.taskID}`
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function committedPackageMediaType(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\u0000")
      ? "application/octet-stream"
      : "text/plain"
  } catch {
    return "application/octet-stream"
  }
}

export function contentUUID(canonical: string): string {
  const digest = sha256(Buffer.from(canonical, "utf8"))
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

export function stableTaskArtifactPublication(input: {
  taskID: string
  // The kind is part of the idempotency key because it is part of the stored
  // manifest: two publications of the same trees under different kinds are two
  // different snapshots, and collapsing them would hand one the other's ID.
  snapshotKind: TaskArtifactSnapshotManifest["snapshot_kind"]
  producer: ArtifactProducer
  trees: TaskArtifactSnapshotManifest["trees"]
}) {
  const trees = Object.fromEntries(
    Object.entries(input.trees).map(([tree, inventory]) => [
      tree,
      {
        files: inventory.files.map((file) => ({
          path: file.path,
          media_type: file.media_type,
          bytes: file.bytes,
          sha256: file.sha256,
        })),
      },
    ]),
  )
  let owner: Record<string, string>
  if (input.producer.owner_kind === "mission") {
    owner = {
      owner_kind: input.producer.owner_kind,
      mission_id: input.producer.mission_id,
    }
  } else if (input.producer.owner_kind === "core") {
    owner = {
      owner_kind: input.producer.owner_kind,
      component_id: input.producer.component_id,
      operation_id: input.producer.operation_id,
    }
  } else {
    owner = {
      owner_kind: input.producer.owner_kind,
      expert_squad_id: input.producer.expert_squad_id,
      agent_id: input.producer.agent_id,
      projection_hash: input.producer.projection_hash,
    }
  }
  return {
    task_id: input.taskID,
    snapshot_kind: input.snapshotKind,
    owner,
    trees,
  }
}

export function canonicalDirectory(value: string): string {
  return Filesystem.normalizePath(path.resolve(value))
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

export function exactStrings(actual: readonly string[], expected: readonly string[], context: string): void {
  if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index])) {
    throw new Error(`${context}: expected ${expected.join(",")}, found ${actual.join(",")}`)
  }
}

export function sameFileIdentity(
  left: Readonly<Pick<BigIntStats, "dev" | "ino">>,
  right: Readonly<Pick<BigIntStats, "dev" | "ino">>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

export async function assertProjectFileAncestors(input: {
  projectDirectory: string
  sourceRelativePath: string
}): Promise<void> {
  let current = input.projectDirectory
  const project = await fs.lstat(current)
  if (!project.isDirectory() || project.isSymbolicLink()) {
    throw new Error("TaskArtifactStore project-file root must be a real directory")
  }
  const segments = input.sourceRelativePath.split("/")
  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment)
    const info = await fs.lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`TaskArtifactStore project-file ancestor must be a real directory: ${input.sourceRelativePath}`)
    }
  }
}

export async function syncRegularFile(file: string, context: string): Promise<void> {
  // Windows FlushFileBuffers requires GENERIC_WRITE even when the caller only
  // flushes bytes that were already copied into this immutable snapshot.
  const handle = await fs.open(file, "r+")
  let syncFailure: unknown
  try {
    // fsync means filesystem synchronization: flush this file's data and
    // metadata through the operating-system cache before publication.
    await handle.sync()
  } catch (cause) {
    syncFailure = cause
  }
  try {
    await handle.close()
  } catch (closeFailure) {
    if (syncFailure) {
      throw new AggregateError([syncFailure, closeFailure], `${context}: sync and close both failed`)
    }
    throw closeFailure
  }
  if (syncFailure) throw syncFailure
}

export async function syncDirectoryMetadata(directory: string, context: string): Promise<void> {
  // Node does not expose a Windows directory handle with
  // FILE_FLAG_BACKUP_SEMANTICS, so Windows durability is established by
  // syncing every regular file before the same-volume rename. POSIX
  // (Portable Operating System Interface) additionally permits fsync on the
  // directory itself, which persists the manifest and rename entries.
  if (process.platform === "win32") return
  const handle = await fs.open(directory, "r")
  let syncFailure: unknown
  try {
    await handle.sync()
  } catch (cause) {
    syncFailure = cause
  }
  try {
    await handle.close()
  } catch (closeFailure) {
    if (syncFailure) {
      throw new AggregateError([syncFailure, closeFailure], `${context}: sync and close both failed`)
    }
    throw closeFailure
  }
  if (syncFailure) throw syncFailure
}

export async function writeSyncedExclusiveFile(file: string, bytes: Uint8Array, context: string): Promise<void> {
  const handle = await fs.open(file, "wx")
  let writeFailure: unknown
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } catch (cause) {
    writeFailure = cause
  }
  try {
    await handle.close()
  } catch (closeFailure) {
    if (writeFailure) {
      throw new AggregateError([writeFailure, closeFailure], `${context}: write/sync and close both failed`)
    }
    throw closeFailure
  }
  if (writeFailure) throw writeFailure
}

export async function removeExact(target: string, context: string): Promise<void> {
  try {
    await fs.rm(target, { recursive: true, force: true })
  } catch (cause) {
    throw new Error(`${context}: cleanup failed for ${target}`, { cause })
  }
}

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
}
