import { ArtifactIntegrityError, TaskArtifactLocatorMismatchError, TaskArtifactSnapshotNotFoundError } from "./contracts"
import { sameFileIdentity } from "./file-digest"
import fs from "node:fs/promises"
import path from "node:path"
import { type TaskArtifactReadAuthority, type SnapshotFile, type TaskArtifactSnapshotRecord } from "./contracts"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  missing,
  writeSyncedExclusiveFile,
  syncDirectoryMetadata,
  exactStrings,
  sha256,
  deepFreeze,
} from "./filesystem"
import { TASK_ARTIFACT_MAX_READ_BYTES, readRegularFile, indexResource, BATCH_VERIFY_CONCURRENCY, FileExtentExceededError } from "./verified-window"
import { assertManagedDirectoryPath, ownerFile, assertTaskArtifactReadAuthority } from "./authority"
import {
  TaskArtifactRelativePathSchema,
  compareTaskArtifactPathsByUTF8,
  type TaskArtifactSnapshotManifest,
  type TaskArtifactRef,
  type TaskArtifactSnapshotIdentity,
  TaskArtifactSnapshotIdentitySchema,
  TaskArtifactSnapshotManifestSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import { joinAll, mapBounded } from "@/util/queue"
import { Filesystem } from "@/util/filesystem"

const PublicationSequenceName = /^[1-9][0-9]*$/

async function listReservedPublicationSequences(scope: TaskArtifactReadAuthority, signal?: AbortSignal): Promise<readonly number[]> {
  signal?.throwIfAborted()
  const root = ProjectRuntimePaths.taskArtifactPublicationSequenceRoot(scope.projectDirectory, scope.taskID)
  let entries: import("node:fs").Dirent[]
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (cause) {
    if (missing(cause)) return Object.freeze([])
    throw cause
  }
  const candidates = entries.map((entry) => {
    if (!entry.isFile() || entry.isSymbolicLink() || !PublicationSequenceName.test(entry.name)) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: publication sequence reservation contains invalid entry ${entry.name}`)
    }
    const sequence = Number(entry.name)
    if (!Number.isSafeInteger(sequence) || sequence <= 0 || String(sequence) !== entry.name) {
      throw new ArtifactIntegrityError(
        `TaskArtifactStore: publication sequence reservation is not a canonical safe integer: ${entry.name}`,
      )
    }
    return { name: entry.name, sequence }
  })
  const sequences = await mapBounded(candidates, BATCH_VERIFY_CONCURRENCY, async ({ name, sequence }) => {
    signal?.throwIfAborted()
    const expected = `${name}\n`
    const corrupt = () => new ArtifactIntegrityError(`TaskArtifactStore: publication sequence reservation ${name} is corrupt`)
    const bytes = await readRegularFile(
      path.join(root, name), `TaskArtifactStore publication sequence ${name}`, undefined, signal, Buffer.byteLength(expected),
    ).catch(error => {
      // The reservation has a canonical length. Oversize is corrupt durable evidence.
      if (error instanceof FileExtentExceededError) throw corrupt()
      throw error
    })
    if (Buffer.from(bytes).toString("utf8") !== expected) throw corrupt()
    return sequence
  })
  signal?.throwIfAborted()
  sequences.sort((left, right) => left - right)
  for (const [index, sequence] of sequences.entries()) {
    if (sequence !== index + 1) {
      throw new ArtifactIntegrityError(
        `TaskArtifactStore: publication sequence reservations must be contiguous; expected ${index + 1}, found ${sequence}`,
      )
    }
  }
  return Object.freeze(sequences)
}

export async function reservePublicationSequence(
  scope: TaskArtifactReadAuthority,
  validateScope: () => void,
  signal?: AbortSignal,
): Promise<number> {
  validateScope()
  const root = ProjectRuntimePaths.taskArtifactPublicationSequenceRoot(scope.projectDirectory, scope.taskID)
  await assertManagedDirectoryPath({
    projectDirectory: scope.projectDirectory,
    target: root,
    create: true,
    context: "TaskArtifactStore publication sequence",
  })
  const reserved = await listReservedPublicationSequences(scope, signal)
  signal?.throwIfAborted()
  const next = (reserved.at(-1) ?? 0) + 1
  if (!Number.isSafeInteger(next)) {
    throw new Error("TaskArtifactStore: publication sequence exhausted the safe integer range")
  }
  await writeSyncedExclusiveFile(
    path.join(root, String(next)),
    Buffer.from(`${next}\n`, "utf8"),
    `TaskArtifactStore publication sequence ${next}`,
  )
  await syncDirectoryMetadata(root, "TaskArtifactStore publication sequence")
  validateScope()
  return next
}

export async function inventoryTree(root: string, context: string): Promise<readonly SnapshotFile[]> {
  const files: SnapshotFile[] = []
  const seen = new Map<string, string>()
  const walk = async (directory: string, prefix: string): Promise<number> => {
    const before = await fs.lstat(directory, { bigint: true })
    if (!before.isDirectory() || before.isSymbolicLink()) {
      throw new ArtifactIntegrityError(`${context}: ${prefix || "tree root"} must be a real directory`)
    }
    const entries = await fs.readdir(directory, { withFileTypes: true })
    let descendantFiles = 0
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      TaskArtifactRelativePathSchema.parse(relative)
      const folded = relative.toLowerCase()
      const prior = seen.get(folded)
      if (prior) throw new ArtifactIntegrityError(`${context}: ${relative} case-collides with ${prior}`)
      seen.set(folded, relative)
      const absolute = path.join(directory, entry.name)
      const info = await fs.lstat(absolute)
      if (info.isSymbolicLink()) {
        throw new ArtifactIntegrityError(`${context}: symbolic links and junctions are not allowed at ${relative}`)
      }
      if (info.isDirectory()) {
        const nestedFiles = await walk(absolute, relative)
        if (nestedFiles === 0) throw new ArtifactIntegrityError(`${context}: empty directories are not allowed at ${relative}`)
        descendantFiles += nestedFiles
        continue
      }
      if (!info.isFile()) throw new ArtifactIntegrityError(`${context}: special files are not allowed at ${relative}`)
      const bytes = await readRegularFile(absolute, `${context}/${relative}`, undefined, undefined, TASK_ARTIFACT_MAX_READ_BYTES)
      files.push(Object.freeze({ path: relative, bytes: bytes.byteLength, sha256: indexResource(bytes) }))
      descendantFiles += 1
    }
    const after = await fs.lstat(directory, { bigint: true })
    if (!after.isDirectory() || after.isSymbolicLink() || !sameFileIdentity(before, after)) {
      throw new Error(`${context}: directory changed while it was inventoried at ${prefix || "tree root"}`)
    }
    const entriesAfter = await fs.readdir(directory, { withFileTypes: true })
    exactStrings(
      entriesAfter.map((entry) => entry.name).sort(compareTaskArtifactPathsByUTF8),
      entries.map((entry) => entry.name).sort(compareTaskArtifactPathsByUTF8),
      `${context}: directory entries changed at ${prefix || "tree root"}`,
    )
    return descendantFiles
  }
  if ((await walk(root, "")) === 0) throw new ArtifactIntegrityError(`${context}: tree must contain at least one file`)
  files.sort((left, right) => compareTaskArtifactPathsByUTF8(left.path, right.path))
  return Object.freeze(files)
}

async function assertSnapshotRootEntries(root: string, trees: readonly string[]): Promise<void> {
  const before = await fs.lstat(root, { bigint: true })
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new ArtifactIntegrityError("TaskArtifactStore: snapshot root must be a real directory")
  }
  const entries = await fs.readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new ArtifactIntegrityError(`TaskArtifactStore: snapshot root contains linked entry ${entry.name}`)
  }
  exactStrings(
    entries.map((entry) => entry.name).sort(compareTaskArtifactPathsByUTF8),
    ["manifest.json", ...trees, ...(entries.some((e) => e.name === ownerFile && e.isFile()) ? [ownerFile] : [])].sort(
      compareTaskArtifactPathsByUTF8,
    ),
    "TaskArtifactStore snapshot root entries",
  )
  for (const tree of trees) {
    const info = await fs.lstat(path.join(root, tree))
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: snapshot tree ${tree} must be a real directory`)
    }
  }
  const after = await fs.lstat(root, { bigint: true })
  if (!after.isDirectory() || after.isSymbolicLink() || !sameFileIdentity(before, after)) {
    throw new Error("TaskArtifactStore: snapshot root changed while it was inventoried")
  }
  const entriesAfter = await fs.readdir(root, { withFileTypes: true })
  exactStrings(
    entriesAfter.map((entry) => entry.name).sort(compareTaskArtifactPathsByUTF8),
    entries.map((entry) => entry.name).sort(compareTaskArtifactPathsByUTF8),
    "TaskArtifactStore snapshot root changed during inventory",
  )
}

export function assertArtifactRef(manifest: TaskArtifactSnapshotManifest, ref: TaskArtifactRef): void {
  const declared = manifest.trees[ref.tree]?.files.find((file) => file.path === ref.path)
  if (
    !declared ||
    declared.media_type !== ref.media_type ||
    declared.bytes !== ref.bytes ||
    declared.sha256 !== ref.sha256
  ) {
    throw new TaskArtifactLocatorMismatchError("TaskArtifactStore: artifact ref does not match its manifest")
  }
}

export async function verifySnapshotManifestAtRoot(
  scope: TaskArtifactReadAuthority,
  identityInput: TaskArtifactSnapshotIdentity,
  root: string,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  const identity = TaskArtifactSnapshotIdentitySchema.parse(identityInput)
  if (identity.project_id !== scope.projectID || identity.task_id !== scope.taskID) {
    throw new TaskArtifactLocatorMismatchError("TaskArtifactStore: snapshot identity is outside the current Task")
  }
  validateScope()
  try {
    await assertManagedDirectoryPath({
      projectDirectory: scope.projectDirectory,
      target: root,
      create: false,
      context: "TaskArtifactStore snapshot",
    })
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      throw new TaskArtifactSnapshotNotFoundError(
        `TaskArtifactStore: snapshot ${identity.snapshot_id} does not exist`,
        { cause },
      )
    }
    throw cause
  }
  const manifestBytes = await readRegularFile(path.join(root, "manifest.json"), "TaskArtifactStore manifest", undefined, undefined, TASK_ARTIFACT_MAX_READ_BYTES)
  let decoded: unknown
  try {
    decoded = JSON.parse(manifestBytes.toString("utf8"))
  } catch (cause) {
    throw new ArtifactIntegrityError("TaskArtifactStore: manifest JSON is invalid", { cause })
  }
  const manifest = TaskArtifactSnapshotManifestSchema.parse(decoded)
  const canonicalManifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
  if (!manifestBytes.equals(canonicalManifestBytes)) {
    throw new ArtifactIntegrityError("TaskArtifactStore: manifest bytes are not canonical")
  }
  if (
    manifest.project_id !== scope.projectID ||
    manifest.task_id !== scope.taskID ||
    manifest.snapshot_id !== identity.snapshot_id
  ) {
    throw new ArtifactIntegrityError("TaskArtifactStore: manifest identity mismatch")
  }
  const trees = Object.keys(manifest.trees)
  await assertSnapshotRootEntries(root, trees)
  if (sha256(manifestBytes) !== identity.manifest_sha256) {
    throw new TaskArtifactLocatorMismatchError("TaskArtifactStore: manifest digest mismatch")
  }
  validateScope()
  return { root, manifest: deepFreeze(manifest) as TaskArtifactSnapshotManifest, manifestBytes }
}

export async function listCommittedSnapshotRecordsUnlocked(
  scope: TaskArtifactReadAuthority,
  validateScope: () => void = () => assertTaskArtifactReadAuthority(scope),
  signal?: AbortSignal,
): Promise<readonly TaskArtifactSnapshotRecord[]> {
  validateScope()
  const snapshotsRoot = path.join(
    ProjectRuntimePaths.taskArtifactRoot(scope.projectDirectory, scope.taskID),
    "snapshots",
  )
  const [reservedSequences, snapshotsRootExists] = await joinAll([
    listReservedPublicationSequences(scope, signal),
    fs.lstat(snapshotsRoot).then(
      () => true,
      (cause) => {
        if (missing(cause)) return false
        throw cause
      },
    ),
  ])
  signal?.throwIfAborted()
  if (!snapshotsRootExists) {
    validateScope()
    return Object.freeze([])
  }
  await assertManagedDirectoryPath({
    projectDirectory: scope.projectDirectory,
    target: snapshotsRoot,
    create: false,
    context: "TaskArtifactStore snapshot",
  })
  const [realProject, entries] = await joinAll([
    fs.realpath(scope.projectDirectory),
    fs.readdir(snapshotsRoot, { withFileTypes: true }),
  ])
  const reservedSequenceSet = new Set(reservedSequences)
  const sortedEntries = entries.sort((left, right) => compareTaskArtifactPathsByUTF8(left.name, right.name))
  for (const entry of sortedEntries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: committed snapshot root contains invalid entry ${entry.name}`)
    }
  }
  const loaded = await mapBounded(sortedEntries, BATCH_VERIFY_CONCURRENCY, async (entry) => {
    signal?.throwIfAborted()
    const root = path.join(snapshotsRoot, entry.name)
    const rootInfo = await fs.lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      throw new ArtifactIntegrityError(`TaskArtifactStore snapshot: managed ancestor must be a real directory: ${root}`)
    }
    const realRoot = await fs.realpath(root)
    if (!Filesystem.contains(realProject, realRoot)) {
      throw new ArtifactIntegrityError("TaskArtifactStore snapshot: managed path resolves outside the Task project")
    }
    const manifestBytes = await readRegularFile(path.join(root, "manifest.json"), "TaskArtifactStore manifest", undefined, signal, TASK_ARTIFACT_MAX_READ_BYTES).catch(
      (cause) => {
        // A crash or an active producer may leave prepared bytes. Only the
        // atomically published manifest establishes a committed snapshot.
        if (missing(cause)) return undefined
        throw cause
      },
    )
    if (!manifestBytes) return undefined
    let decoded: unknown
    try {
      decoded = JSON.parse(manifestBytes.toString("utf8"))
    } catch (cause) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: snapshot ${entry.name} manifest JSON is invalid`, { cause })
    }
    const manifest = TaskArtifactSnapshotManifestSchema.parse(decoded)
    if (manifest.snapshot_id !== entry.name) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: snapshot directory ${entry.name} does not match manifest identity`)
    }
    const identity = TaskArtifactSnapshotIdentitySchema.parse({
      schema_version: 2,
      project_id: manifest.project_id,
      task_id: manifest.task_id,
      snapshot_id: manifest.snapshot_id,
      manifest_sha256: sha256(manifestBytes),
    })
    if (identity.project_id !== scope.projectID || identity.task_id !== scope.taskID) {
      throw new ArtifactIntegrityError("TaskArtifactStore: snapshot identity is outside the current Task")
    }
    const canonicalManifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
    if (!manifestBytes.equals(canonicalManifestBytes)) {
      throw new ArtifactIntegrityError("TaskArtifactStore: manifest bytes are not canonical")
    }
    await assertSnapshotRootEntries(root, Object.keys(manifest.trees))
    return Object.freeze({
      identity: deepFreeze(identity) as TaskArtifactSnapshotIdentity,
      manifest: deepFreeze(manifest) as TaskArtifactSnapshotManifest,
      manifestBytes,
    })
  })
  validateScope()
  const records = loaded.filter(record => record !== undefined)
  records.sort(
    (left, right) =>
      left.manifest.publication_sequence - right.manifest.publication_sequence ||
      compareTaskArtifactPathsByUTF8(left.identity.snapshot_id, right.identity.snapshot_id),
  )
  for (const [index, record] of records.entries()) {
    if (!reservedSequenceSet.has(record.manifest.publication_sequence)) {
      throw new ArtifactIntegrityError(
        `TaskArtifactStore: snapshot publication sequence ${record.manifest.publication_sequence} has no durable reservation`,
      )
    }
    const previous = records[index - 1]
    if (previous && previous.manifest.publication_sequence === record.manifest.publication_sequence) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: duplicate publication sequence ${record.manifest.publication_sequence}`)
    }
  }
  return Object.freeze(records)
}
