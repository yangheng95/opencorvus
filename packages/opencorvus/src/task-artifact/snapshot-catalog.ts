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
import { readRegularFile, indexResource, BATCH_VERIFY_CONCURRENCY } from "./verified-window"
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
import { mapBounded } from "@/util/queue"
import { Filesystem } from "@/util/filesystem"

const PublicationSequenceName = /^[1-9][0-9]*$/

async function listReservedPublicationSequences(scope: TaskArtifactReadAuthority): Promise<readonly number[]> {
  const root = ProjectRuntimePaths.taskArtifactPublicationSequenceRoot(scope.projectDirectory, scope.taskID)
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (cause) {
    if (missing(cause)) return Object.freeze([])
    throw cause
  }
  const candidates = entries.map((entry) => {
    if (!entry.isFile() || entry.isSymbolicLink() || !PublicationSequenceName.test(entry.name)) {
      throw new Error(`TaskArtifactStore: publication sequence reservation contains invalid entry ${entry.name}`)
    }
    const sequence = Number(entry.name)
    if (!Number.isSafeInteger(sequence) || sequence <= 0 || String(sequence) !== entry.name) {
      throw new Error(
        `TaskArtifactStore: publication sequence reservation is not a canonical safe integer: ${entry.name}`,
      )
    }
    return { name: entry.name, sequence }
  })
  const sequences = await Promise.all(
    candidates.map(async ({ name, sequence }) => {
      const bytes = await readRegularFile(path.join(root, name), `TaskArtifactStore publication sequence ${name}`)
      if (Buffer.from(bytes).toString("utf8") !== `${name}\n`) {
        throw new Error(`TaskArtifactStore: publication sequence reservation ${name} is corrupt`)
      }
      return sequence
    }),
  )
  sequences.sort((left, right) => left - right)
  for (const [index, sequence] of sequences.entries()) {
    if (sequence !== index + 1) {
      throw new Error(
        `TaskArtifactStore: publication sequence reservations must be contiguous; expected ${index + 1}, found ${sequence}`,
      )
    }
  }
  return Object.freeze(sequences)
}

export async function reservePublicationSequence(
  scope: TaskArtifactReadAuthority,
  validateScope: () => void,
): Promise<number> {
  validateScope()
  const root = ProjectRuntimePaths.taskArtifactPublicationSequenceRoot(scope.projectDirectory, scope.taskID)
  await assertManagedDirectoryPath({
    projectDirectory: scope.projectDirectory,
    target: root,
    create: true,
    context: "TaskArtifactStore publication sequence",
  })
  const reserved = await listReservedPublicationSequences(scope)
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
      throw new Error(`${context}: ${prefix || "tree root"} must be a real directory`)
    }
    const entries = await fs.readdir(directory, { withFileTypes: true })
    let descendantFiles = 0
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      TaskArtifactRelativePathSchema.parse(relative)
      const folded = relative.toLowerCase()
      const prior = seen.get(folded)
      if (prior) throw new Error(`${context}: ${relative} case-collides with ${prior}`)
      seen.set(folded, relative)
      const absolute = path.join(directory, entry.name)
      const info = await fs.lstat(absolute)
      if (info.isSymbolicLink()) {
        throw new Error(`${context}: symbolic links and junctions are not allowed at ${relative}`)
      }
      if (info.isDirectory()) {
        const nestedFiles = await walk(absolute, relative)
        if (nestedFiles === 0) throw new Error(`${context}: empty directories are not allowed at ${relative}`)
        descendantFiles += nestedFiles
        continue
      }
      if (!info.isFile()) throw new Error(`${context}: special files are not allowed at ${relative}`)
      const bytes = await readRegularFile(absolute, `${context}/${relative}`)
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
  if ((await walk(root, "")) === 0) throw new Error(`${context}: tree must contain at least one file`)
  files.sort((left, right) => compareTaskArtifactPathsByUTF8(left.path, right.path))
  return Object.freeze(files)
}

async function assertSnapshotRootEntries(root: string, trees: readonly string[]): Promise<void> {
  const before = await fs.lstat(root, { bigint: true })
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error("TaskArtifactStore: snapshot root must be a real directory")
  }
  const entries = await fs.readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`TaskArtifactStore: snapshot root contains linked entry ${entry.name}`)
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
      throw new Error(`TaskArtifactStore: snapshot tree ${tree} must be a real directory`)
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
    throw new Error("TaskArtifactStore: artifact ref does not match its manifest")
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
    throw new Error("TaskArtifactStore: snapshot identity is outside the current Task")
  }
  validateScope()
  await assertManagedDirectoryPath({
    projectDirectory: scope.projectDirectory,
    target: root,
    create: false,
    context: "TaskArtifactStore snapshot",
  })
  const manifestBytes = await readRegularFile(path.join(root, "manifest.json"), "TaskArtifactStore manifest")
  if (sha256(manifestBytes) !== identity.manifest_sha256) throw new Error("TaskArtifactStore: manifest digest mismatch")
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(manifestBytes).toString("utf8"))
  } catch (cause) {
    throw new Error("TaskArtifactStore: manifest JSON is invalid", { cause })
  }
  const manifest = TaskArtifactSnapshotManifestSchema.parse(decoded)
  const canonicalManifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
  if (!Buffer.from(manifestBytes).equals(canonicalManifestBytes)) {
    throw new Error("TaskArtifactStore: manifest bytes are not canonical")
  }
  if (
    manifest.project_id !== identity.project_id ||
    manifest.task_id !== identity.task_id ||
    manifest.snapshot_id !== identity.snapshot_id
  ) {
    throw new Error("TaskArtifactStore: manifest identity mismatch")
  }
  const trees = Object.keys(manifest.trees)
  await assertSnapshotRootEntries(root, trees)
  validateScope()
  return { root, manifest: deepFreeze(manifest) as TaskArtifactSnapshotManifest, manifestBytes }
}

export async function listCommittedSnapshotRecordsUnlocked(
  scope: TaskArtifactReadAuthority,
  validateScope: () => void = () => assertTaskArtifactReadAuthority(scope),
): Promise<readonly TaskArtifactSnapshotRecord[]> {
  validateScope()
  const snapshotsRoot = path.join(
    ProjectRuntimePaths.taskArtifactRoot(scope.projectDirectory, scope.taskID),
    "snapshots",
  )
  const [reservedSequences, snapshotsRootExists] = await Promise.all([
    listReservedPublicationSequences(scope),
    fs.lstat(snapshotsRoot).then(
      () => true,
      (cause) => {
        if (missing(cause)) return false
        throw cause
      },
    ),
  ])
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
  const [realProject, entries] = await Promise.all([
    fs.realpath(scope.projectDirectory),
    fs.readdir(snapshotsRoot, { withFileTypes: true }),
  ])
  const reservedSequenceSet = new Set(reservedSequences)
  const sortedEntries = entries.sort((left, right) => compareTaskArtifactPathsByUTF8(left.name, right.name))
  for (const entry of sortedEntries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error(`TaskArtifactStore: committed snapshot root contains invalid entry ${entry.name}`)
    }
  }
  const loaded = await mapBounded(sortedEntries, BATCH_VERIFY_CONCURRENCY, async (entry) => {
    const root = path.join(snapshotsRoot, entry.name)
    const rootInfo = await fs.lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      throw new Error(`TaskArtifactStore snapshot: managed ancestor must be a real directory: ${root}`)
    }
    const realRoot = await fs.realpath(root)
    if (!Filesystem.contains(realProject, realRoot)) {
      throw new Error("TaskArtifactStore snapshot: managed path resolves outside the Task project")
    }
    const manifestBytes = await readRegularFile(path.join(root, "manifest.json"), "TaskArtifactStore manifest").catch(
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
      decoded = JSON.parse(Buffer.from(manifestBytes).toString("utf8"))
    } catch (cause) {
      throw new Error(`TaskArtifactStore: snapshot ${entry.name} manifest JSON is invalid`, { cause })
    }
    const manifest = TaskArtifactSnapshotManifestSchema.parse(decoded)
    if (manifest.snapshot_id !== entry.name) {
      throw new Error(`TaskArtifactStore: snapshot directory ${entry.name} does not match manifest identity`)
    }
    const identity = TaskArtifactSnapshotIdentitySchema.parse({
      schema_version: 2,
      project_id: manifest.project_id,
      task_id: manifest.task_id,
      snapshot_id: manifest.snapshot_id,
      manifest_sha256: sha256(manifestBytes),
    })
    if (identity.project_id !== scope.projectID || identity.task_id !== scope.taskID) {
      throw new Error("TaskArtifactStore: snapshot identity is outside the current Task")
    }
    const canonicalManifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
    if (!Buffer.from(manifestBytes).equals(canonicalManifestBytes)) {
      throw new Error("TaskArtifactStore: manifest bytes are not canonical")
    }
    await assertSnapshotRootEntries(root, Object.keys(manifest.trees))
    return Object.freeze({
      identity: deepFreeze(identity) as TaskArtifactSnapshotIdentity,
      manifest: deepFreeze(manifest) as TaskArtifactSnapshotManifest,
      manifestBytes,
    })
  })
  validateScope()
  const records = loaded.filter((record): record is TaskArtifactSnapshotRecord => record !== undefined)
  records.sort(
    (left, right) =>
      left.manifest.publication_sequence - right.manifest.publication_sequence ||
      compareTaskArtifactPathsByUTF8(left.identity.snapshot_id, right.identity.snapshot_id),
  )
  for (const [index, record] of records.entries()) {
    if (!reservedSequenceSet.has(record.manifest.publication_sequence)) {
      throw new Error(
        `TaskArtifactStore: snapshot publication sequence ${record.manifest.publication_sequence} has no durable reservation`,
      )
    }
    const previous = records[index - 1]
    if (previous && previous.manifest.publication_sequence === record.manifest.publication_sequence) {
      throw new Error(`TaskArtifactStore: duplicate publication sequence ${record.manifest.publication_sequence}`)
    }
  }
  return Object.freeze(records)
}
