import { mapBounded } from "@/util/queue"
import { AsyncLocalStorage } from "node:async_hooks"
import { Database, eq, and, sql } from "@/storage/db"
import { EngineArtifactTable, EngineArtifactVersionTable, EngineTaskTable } from "@/engine/engine.sql"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import {
  TaskArtifactPublicationInventorySchema,
  TaskArtifactRefSchema,
  TaskArtifactResourceSetLocatorSchema,
  TaskArtifactSetSchema,
  TaskArtifactSnapshotIdentitySchema,
  TaskArtifactSnapshotManifestSchema,
  TaskArtifactTreeNameSchema,
  TaskArtifactRelativePathSchema,
  compareTaskArtifactPathsByUTF8,
  type TaskArtifactHost,
  type TaskArtifactMaterialization,
  type TaskArtifactPublication,
  type TaskArtifactPublicationFile,
  type TaskArtifactRef,
  type TaskArtifactResourceSetLocator,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactSnapshotManifest,
  type TaskArtifactStage,
  type TaskArtifactSet,
} from "@opencorvus-ai/plugin/task-artifact"
import { ArtifactProducerSchema, type ArtifactProducer } from "@opencorvus-ai/plugin/artifact-catalog"
import { ProjectRelativePathSchema, isCanonicalProjectRelativePath } from "@opencorvus-ai/plugin/project-path"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import type { BigIntStats } from "node:fs"
import path from "node:path"
import { requireTask } from "@/engine/store"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import type { TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"
import { Filesystem } from "@/util/filesystem"
import { Lock } from "@/util/lock"
import { GitTimeout, gitProcessArgs, taskGit } from "@/util/git"
import { Process } from "@/util/process"
import { artifactPackageRevision } from "@/session/runtime-contract"

type SnapshotFile = Readonly<{
  path: string
  bytes: number
  sha256: string
}>

type StageRecord = {
  execution: TaskArtifactStoreExecution
  snapshotID: string
  root: string
  trees: readonly string[]
}

type MaterializationRecord = Readonly<{
  directory: string
  snapshot: TaskArtifactSnapshotIdentity
}>

export type TaskArtifactStoreExecution = Omit<TaskArtifactHost, "publish"> &
  Readonly<{
    publish(
      stage: TaskArtifactStage,
      input: {
        snapshot_kind: TaskArtifactSnapshotManifest["snapshot_kind"]
        files: readonly TaskArtifactPublicationFile[]
        idempotent?: true
      },
    ): Promise<TaskArtifactPublication>
    /** Copy one exact committed tree into a directory this execution removes on close. */
    materializeGitCommit(input: { commit: string; tree: string }): Promise<TaskArtifactGitCommitMaterialization>
    close(): Promise<void>
  }>

type TaskArtifactGitCommitMaterialization = Readonly<{
  directory: string
  file_count: number
  byte_count: number
}>

/**
 * The committed tree cannot be reproduced as exactly its regular files here:
 * the objects are absent from this repository, or an entry is a symbolic link,
 * a gitlink, or a path this filesystem cannot hold. Nothing is substituted.
 */
export class TaskArtifactGitCommitUnavailableError extends Error {
  override readonly name = "TaskArtifactGitCommitUnavailableError"
}

export type TaskArtifactReadAuthority = Readonly<{
  projectID: string
  projectDirectory: string
  taskID: string
}>

export type TaskArtifactSnapshotRecord = Readonly<{
  identity: TaskArtifactSnapshotIdentity
  manifest: TaskArtifactSnapshotManifest
  manifestBytes: Uint8Array
}>

type TaskArtifactProjectFile = Readonly<{
  path: string
  mediaType: string
}>

type TaskArtifactCommitSubtreePublication = Readonly<{
  resourceSet: TaskArtifactResourceSetLocator
  publication: TaskArtifactPublication
}>

const EXACT_GIT_COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

async function readTaskArtifactGitCommitFile(input: {
  scope: TaskToolExecutionScope
  sourceCommit: string
  sourceRelativePath: string
}): Promise<Buffer> {
  if (!EXACT_GIT_COMMIT_PATTERN.test(input.sourceCommit)) {
    throw new Error(`TaskArtifactStore source commit is not an exact Git object ID: ${input.sourceCommit}`)
  }
  const identity = { taskID: input.scope.taskID, cwd: input.scope.projectDirectory }
  const objectType = await taskGit(identity, ["--no-replace-objects", "cat-file", "-t", input.sourceCommit], { timeoutProfile: "fast" })
  if (objectType.exitCode !== 0 || objectType.stdout.toString("utf8").trim() !== "commit") {
    throw new Error(`TaskArtifactStore source object is not an exact Git commit: ${input.sourceCommit}`)
  }
  const entry = await taskGit(
    identity,
    [
      "--no-replace-objects",
      "--literal-pathspecs",
      "-c",
      "core.quotepath=false",
      "ls-tree",
      "-z",
      "--full-tree",
      "-l",
      input.sourceCommit,
      "--",
      input.sourceRelativePath,
    ],
    { timeoutProfile: "fast" },
  )
  if (entry.exitCode !== 0) {
    throw new Error(
      `TaskArtifactStore failed to resolve ${input.sourceRelativePath} at ${input.sourceCommit}: ${entry.stderr.toString().trim()}`,
    )
  }
  const rows = entry.stdout.toString("utf8").split("\0").filter(Boolean)
  if (rows.length !== 1) {
    throw new Error(
      `TaskArtifactStore expected one committed regular file for ${input.sourceRelativePath} at ${input.sourceCommit}, received ${rows.length}`,
    )
  }
  const match = /^(100644|100755) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(rows[0]!)
  if (!match || match[4] !== input.sourceRelativePath) {
    throw new Error(
      `TaskArtifactStore committed source is not the exact regular file ${input.sourceRelativePath} at ${input.sourceCommit}`,
    )
  }
  const blob = await taskGit(identity, ["--no-replace-objects", "cat-file", "blob", match[2]!], { timeoutProfile: "fast" })
  if (blob.exitCode !== 0) {
    throw new Error(
      `TaskArtifactStore failed to read committed blob ${match[2]} for ${input.sourceRelativePath}: ${blob.stderr.toString().trim()}`,
    )
  }
  if (blob.stdout.byteLength !== Number(match[3])) {
    throw new Error(
      `TaskArtifactStore committed blob size mismatch for ${input.sourceRelativePath}: expected ${match[3]}, received ${blob.stdout.byteLength}`,
    )
  }
  return blob.stdout
}

async function committedSubtreeFiles(input: {
  scope: TaskToolExecutionScope
  sourceCommit: string
  sourceRoot: string
}) {
  if (!EXACT_GIT_COMMIT_PATTERN.test(input.sourceCommit)) {
    throw new Error(`TaskArtifactStore source commit is not an exact Git object ID: ${input.sourceCommit}`)
  }
  const sourceRoot = ProjectRelativePathSchema.parse(input.sourceRoot)
  const identity = { taskID: input.scope.taskID, cwd: input.scope.projectDirectory }
  const objectType = await taskGit(identity, ["--no-replace-objects", "cat-file", "-t", input.sourceCommit], { timeoutProfile: "fast" })
  if (objectType.exitCode !== 0 || objectType.stdout.toString("utf8").trim() !== "commit") {
    throw new Error(`TaskArtifactStore source object is not an exact Git commit: ${input.sourceCommit}`)
  }
  const listing = await taskGit(
    identity,
    [
      "--no-replace-objects",
      "--literal-pathspecs",
      "-c",
      "core.quotepath=false",
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      "-l",
      input.sourceCommit,
      "--",
      sourceRoot,
    ],
    { timeoutProfile: "fast" },
  )
  if (listing.exitCode !== 0) {
    throw new Error(
      `TaskArtifactStore failed to enumerate ${sourceRoot} at ${input.sourceCommit}: ${listing.stderr.toString().trim()}`,
    )
  }
  const prefix = `${sourceRoot}/`
  const files = listing.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const match = /^(\d{6}) (\S+) ([0-9a-f]+)\s+(\d+|-)\t(.+)$/.exec(row)
      if (!match) throw new Error(`TaskArtifactStore unexpected committed subtree entry: ${row}`)
      if ((match[1] !== "100644" && match[1] !== "100755") || match[2] !== "blob" || match[4] === "-") {
        throw new Error(`TaskArtifactStore committed subtree contains a non-regular entry: ${match[5]}`)
      }
      const sourcePath = ProjectRelativePathSchema.parse(match[5])
      if (!sourcePath.startsWith(prefix)) {
        throw new Error(`TaskArtifactStore committed subtree entry escapes ${sourceRoot}: ${sourcePath}`)
      }
      return {
        sourcePath,
        path: ProjectRelativePathSchema.parse(sourcePath.slice(prefix.length)),
        size: Number(match[4]),
      }
    })
    .sort((left, right) => compareTaskArtifactPathsByUTF8(left.path, right.path))
  if (files.length === 0) {
    throw new Error(`TaskArtifactStore committed subtree ${sourceRoot} has no regular files at ${input.sourceCommit}`)
  }
  const foldedPaths = new Map<string, string>()
  for (const file of files) {
    const folded = file.path.toLowerCase()
    const prior = foldedPaths.get(folded)
    if (prior) throw new Error(`TaskArtifactStore committed subtree path case-collides: ${prior} and ${file.path}`)
    foldedPaths.set(folded, file.path)
  }
  return files
}

type CommittedTreeFile = Readonly<{
  path: string
  executable: boolean
  objectID: string
  size: number
}>

// One cat-file process reads many blobs; the bound keeps its buffered output
// finite without spawning a process per file.
const COMMITTED_TREE_BATCH_BYTES = 32 * 1024 * 1024

function committedEntryKind(mode: string): string {
  if (mode === "120000") return "symbolic link"
  if (mode === "160000") return "gitlink to a nested repository"
  return `mode ${mode} entry`
}

function gitBlobObjectID(bytes: Uint8Array, objectID: string): string {
  return createHash(objectID.length === 64 ? "sha256" : "sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex")
}

/** Every entry of one exact commit, which must be a regular file. */
async function committedTreeFiles(input: {
  identity: Readonly<{ taskID: string; cwd: string }>
  commit: string
  tree: string
}): Promise<readonly CommittedTreeFile[]> {
  const unavailable = (message: string) =>
    new TaskArtifactGitCommitUnavailableError(`TaskArtifactStore commit ${input.commit} ${message}`)
  if (!EXACT_GIT_COMMIT_PATTERN.test(input.commit) || !EXACT_GIT_COMMIT_PATTERN.test(input.tree)) {
    throw new Error(`TaskArtifactStore commit and tree must be exact Git object IDs: ${input.commit} ${input.tree}`)
  }
  const header = await taskGit(input.identity, ["--no-replace-objects", "cat-file", "commit", input.commit], { timeoutProfile: "fast" })
  if (header.exitCode !== 0) {
    throw unavailable(`is not a readable commit in this repository: ${header.stderr.toString().trim()}`)
  }
  const recordedTree = /^tree ([0-9a-f]+)\n/.exec(header.stdout.toString("utf8"))?.[1]
  if (recordedTree !== input.tree) {
    throw unavailable(`has tree ${recordedTree ?? "(none)"}; expected ${input.tree}`)
  }
  const listing = await taskGit(
    input.identity,
    ["--no-replace-objects", "-c", "core.quotepath=false", "ls-tree", "-r", "-z", "--full-tree", "-l", input.commit],
    { timeoutProfile: "default" },
  )
  if (listing.exitCode !== 0) {
    throw unavailable(`could not be listed: ${listing.stderr.toString().trim()}`)
  }
  const files: CommittedTreeFile[] = []
  let rowStart = 0
  while (rowStart < listing.stdout.byteLength) {
    const rowEnd = listing.stdout.indexOf(0, rowStart)
    if (rowEnd < 0) throw new Error(`TaskArtifactStore commit ${input.commit} listing is not NUL-terminated`)
    let row: string
    try {
      row = new TextDecoder("utf-8", { fatal: true }).decode(listing.stdout.subarray(rowStart, rowEnd))
    } catch {
      throw unavailable("contains a path that is not UTF-8")
    }
    rowStart = rowEnd + 1
    const match = /^(\d{6}) (\S+) ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(row)
    if (!match) throw new Error(`TaskArtifactStore unexpected committed tree entry: ${row}`)
    const [, mode, type, objectID, size, entryPath] = match
    if ((mode !== "100644" && mode !== "100755") || type !== "blob" || size === "-") {
      throw unavailable(`contains ${JSON.stringify(entryPath)} as a ${committedEntryKind(mode!)}, not a regular file`)
    }
    if (!isCanonicalProjectRelativePath(entryPath)) {
      throw unavailable(`contains ${JSON.stringify(entryPath)}, which is not a portable relative file path`)
    }
    files.push({ path: entryPath, executable: mode === "100755", objectID: objectID!, size: Number(size) })
  }
  // A case-insensitive filesystem cannot hold two paths that fold together,
  // nor a file whose folded path is also another file's folded directory.
  const foldedFiles = new Map(files.map((file) => [file.path.toLowerCase(), file.path]))
  if (foldedFiles.size !== files.length) throw unavailable("contains file paths that differ only by case")
  const foldedDirectories = new Map<string, string>()
  for (const file of files) {
    const segments = file.path.split("/")
    for (let index = 1; index < segments.length; index++) {
      const directory = segments.slice(0, index).join("/")
      const folded = directory.toLowerCase()
      const conflict = foldedFiles.get(folded)
      if (conflict) throw unavailable(`contains ${JSON.stringify(conflict)} as a file and as a directory of ${file.path}`)
      const prior = foldedDirectories.get(folded)
      if (prior && prior !== directory) {
        throw unavailable(`contains directories ${JSON.stringify(prior)} and ${JSON.stringify(directory)} that differ only by case`)
      }
      foldedDirectories.set(folded, directory)
    }
  }
  return files
}

/** Read the exact blobs of `files` through bounded `git cat-file --batch` processes. */
async function readCommittedBlobs(input: {
  identity: Readonly<{ taskID: string; cwd: string }>
  commit: string
  files: readonly CommittedTreeFile[]
  visit(file: CommittedTreeFile, bytes: Uint8Array): Promise<void>
}): Promise<void> {
  const batches: CommittedTreeFile[][] = []
  let batchBytes = 0
  for (const file of input.files) {
    const current = batches.at(-1)
    if (!current || batchBytes + file.size > COMMITTED_TREE_BATCH_BYTES) {
      batches.push([file])
      batchBytes = file.size
      continue
    }
    current.push(file)
    batchBytes += file.size
  }
  for (const batch of batches) {
    const request = new TextEncoder().encode(`${batch.map((file) => file.objectID).join("\n")}\n`)
    const result = await Process.runTask(input.identity, gitProcessArgs(["--no-replace-objects", "cat-file", "--batch"]), {
      stdin: "pipe",
      input: (async function* () {
        yield request
      })(),
      nothrow: true,
      inactivityTimeoutMs: GitTimeout.default,
      maxOutputBytes: batch.reduce((total, file) => total + file.size + 160, 4096),
    })
    if (result.code !== 0) {
      throw new Error(`TaskArtifactStore commit ${input.commit} blob read failed: ${result.stderr.toString().trim()}`)
    }
    let offset = 0
    for (const file of batch) {
      const headerEnd = result.stdout.indexOf(10, offset)
      if (headerEnd < 0) throw new Error(`TaskArtifactStore commit ${input.commit} blob batch ended early`)
      const header = result.stdout.subarray(offset, headerEnd).toString("utf8")
      if (header === `${file.objectID} missing`) {
        throw new TaskArtifactGitCommitUnavailableError(
          `TaskArtifactStore commit ${input.commit} blob ${file.objectID} for ${file.path} is missing from this repository`,
        )
      }
      if (header !== `${file.objectID} blob ${file.size}`) {
        throw new Error(
          `TaskArtifactStore commit ${input.commit} blob header for ${file.path}: expected ${file.objectID} blob ${file.size}, received ${header}`,
        )
      }
      const contentEnd = headerEnd + 1 + file.size
      if (contentEnd >= result.stdout.byteLength || result.stdout[contentEnd] !== 10) {
        throw new Error(`TaskArtifactStore commit ${input.commit} blob ${file.objectID} is truncated`)
      }
      const bytes = result.stdout.subarray(headerEnd + 1, contentEnd)
      if (gitBlobObjectID(bytes, file.objectID) !== file.objectID) {
        throw new Error(`TaskArtifactStore commit ${input.commit} blob bytes for ${file.path} do not hash to ${file.objectID}`)
      }
      await input.visit(file, bytes)
      offset = contentEnd + 1
    }
    if (offset !== result.stdout.byteLength) {
      throw new Error(`TaskArtifactStore commit ${input.commit} blob batch returned unrequested bytes`)
    }
  }
}

export function taskArtifactSnapshotResourceRefs(record: TaskArtifactSnapshotRecord): readonly TaskArtifactRef[] {
  return Object.freeze(
    Object.entries(record.manifest.trees).flatMap(([tree, inventory]) =>
      inventory.files.map((file) =>
        TaskArtifactRefSchema.parse({
          snapshot: record.identity,
          tree,
          ...file,
        }),
      ),
    ),
  )
}

function taskArtifactResourceSetRefs(
  record: TaskArtifactSnapshotRecord,
  locator: TaskArtifactResourceSetLocator,
): readonly TaskArtifactRef[] {
  const inventory = record.manifest.trees[locator.tree]
  if (!inventory) throw new Error(`TaskArtifactStore: snapshot has no tree ${locator.tree}`)
  return Object.freeze(
    inventory.files.map((file) =>
      TaskArtifactRefSchema.parse({
        snapshot: record.identity,
        tree: locator.tree,
        ...file,
      }),
    ),
  )
}

const stageRecords = new WeakMap<TaskArtifactStage, StageRecord>()

type PublicationTarget = Pick<TaskArtifactReadAuthority, "projectDirectory" | "taskID">
const publicationContext = new AsyncLocalStorage<ReadonlyMap<string, { held: boolean }>>()

// The outer publisher retains ownership through the synchronous Engine receipt.
// Nested store calls share that lease, but detached work cannot reuse a released lease.
export async function withTaskArtifactPublication<T>(
  targets: readonly PublicationTarget[], run: () => Promise<T>,
): Promise<T> {
  const keys = new Set<string>()
  for (const target of targets) {
    const root = ProjectRuntimePaths.taskRoot(target.projectDirectory, target.taskID)
    const collection = path.dirname(root)
    await assertManagedDirectoryPath({
      projectDirectory: target.projectDirectory, target: collection, create: true, context: "TaskArtifact publication",
    })
    keys.add(Filesystem.normalizeForCompare(path.join(await fs.realpath(collection), path.basename(root))))
  }
  const sorted = [...keys].sort()
  async function acquire(index: number): Promise<T> {
    const key = sorted[index]
    if (key === undefined) return run()
    const owners = publicationContext.getStore()
    if (owners?.get(key)?.held) return acquire(index + 1)
    return withProcessLock(key + ".artifact-publication", {
      realpath: false, retries: CROSS_PROCESS_LOCK_RETRY,
    }, async () => {
      const lease = { held: true }
      try {
        return await publicationContext.run(new Map(owners).set(key, lease), () => acquire(index + 1))
      } finally {
        lease.held = false
      }
    })
  }
  return acquire(0)
}

const ownerFile = ".database-owner"

async function writeOwner(directory: string) {
  await writeSyncedExclusiveFile(path.join(directory, ownerFile), Buffer.from(Database.Identity()), "TaskArtifact owner")
  await syncDirectoryMetadata(directory, "TaskArtifact owner")
}

async function readOwner(directory: string) {
  try {
    const file = path.join(directory, ownerFile)
    const info = await fs.lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) return ""
    return await fs.readFile(file, "utf8")
  } catch (cause) {
    if (!missing(cause)) throw cause
  }
}

async function ensureArtifactRoot(target: PublicationTarget) {
  const root = ProjectRuntimePaths.taskArtifactRoot(target.projectDirectory, target.taskID)
  await assertManagedDirectoryPath({
    projectDirectory: target.projectDirectory, target: path.dirname(root), create: true, context: "TaskArtifact owner",
  })
  try {
    await fs.mkdir(root)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause
    await assertManagedDirectoryPath({ projectDirectory: target.projectDirectory, target: root, create: false, context: "TaskArtifact owner" })
    if (await taskArtifactOwnership(root) === "foreign") throw new Error("TaskArtifact root belongs to another database")
    // A pre-existing unmarked root must never become eligible for recursive reclamation.
    return
  }
  await writeOwner(root)
}

export async function taskArtifactOwnership(root: string) {
  const owner = await readOwner(root)
  return owner === undefined ? "unmarked" : owner === Database.Identity() ? "current" : "foreign"
}

// A recursive reclamation must not sweep up snapshots copied from another
// database or published before ownership was recorded.
export async function ownsTaskArtifactSnapshots(root: string) {
  const directory = path.join(root, "snapshots")
  const info = await fs.lstat(directory).catch(cause => {
    if (missing(cause)) return undefined
    throw cause
  })
  if (!info) return true
  if (info.isSymbolicLink() || !info.isDirectory()) return false
  const owner = Database.Identity()
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || await readOwner(path.join(directory, entry.name)) !== owner) {
      return false
    }
  }
  return true
}

function catalogLockKey(scope: TaskArtifactReadAuthority): string {
  return `task-artifact-catalog:${scope.projectID}:${scope.taskID}`
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function committedPackageMediaType(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\u0000")
      ? "application/octet-stream"
      : "text/plain"
  } catch {
    return "application/octet-stream"
  }
}

function contentUUID(canonical: string): string {
  const digest = sha256(Buffer.from(canonical, "utf8"))
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

function stableTaskArtifactPublication(input: {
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

function canonicalDirectory(value: string): string {
  return Filesystem.normalizePath(path.resolve(value))
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function assertTaskArtifactReadAuthority(scope: TaskArtifactReadAuthority): void {
  const task = requireTask(scope.taskID)
  if (task.project_id !== scope.projectID) throw new Error("TaskArtifactStore: Task project ownership changed")
  const projectDirectory = taskPrimaryProjectRoot(scope.taskID, { activeProjectID: scope.projectID })
  if (canonicalDirectory(projectDirectory) !== canonicalDirectory(scope.projectDirectory)) {
    throw new Error("TaskArtifactStore: Task project root changed")
  }
}

/**
 * Re-verify the physical scope a package Tool writes into.
 *
 * The boundaries here are the ones an operating system can move under a live
 * execution: the Task's project ownership, its project root, and its runtime
 * root. A derived terminal status is deliberately not among them — a completed
 * Task continues in a new occurrence, and what protects an Artifact is its own
 * version, ownership, publication sequence, and committed-snapshot
 * verification, none of which a lifecycle word can stand in for.
 */
function assertTaskScope(scope: TaskToolExecutionScope): void {
  assertTaskArtifactReadAuthority(scope)
  if (
    canonicalDirectory(ProjectRuntimePaths.taskRoot(scope.projectDirectory, scope.taskID)) !==
    canonicalDirectory(scope.taskRuntimeDirectory)
  ) {
    throw new Error("TaskArtifactStore: Task runtime root changed")
  }
}

async function assertManagedDirectoryPath(input: {
  projectDirectory: string
  target: string
  create: boolean
  context: string
}): Promise<void> {
  if (!Filesystem.contains(input.projectDirectory, input.target)) {
    throw new Error(`${input.context}: managed path is outside the Task project`)
  }
  const relative = path.relative(input.projectDirectory, input.target)
  const segments = relative.split(path.sep).filter(Boolean)
  let current = input.projectDirectory
  for (const segment of segments) {
    current = path.join(current, segment)
    let info
    try {
      info = await fs.lstat(current)
    } catch (cause) {
      if (!missing(cause) || !input.create) throw cause
      try {
        await fs.mkdir(current)
      } catch (mkdirCause) {
        if ((mkdirCause as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") throw mkdirCause
      }
      info = await fs.lstat(current)
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`${input.context}: managed ancestor must be a real directory: ${current}`)
    }
  }
  const [realProject, realTarget] = await Promise.all([fs.realpath(input.projectDirectory), fs.realpath(input.target)])
  if (!Filesystem.contains(realProject, realTarget)) {
    throw new Error(`${input.context}: managed path resolves outside the Task project`)
  }
}

function exactStrings(actual: readonly string[], expected: readonly string[], context: string): void {
  if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index])) {
    throw new Error(`${context}: expected ${expected.join(",")}, found ${actual.join(",")}`)
  }
}

function sameFileIdentity(
  left: Readonly<Pick<BigIntStats, "dev" | "ino">>,
  right: Readonly<Pick<BigIntStats, "dev" | "ino">>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

type ResourceWindow = { offset: number; maxBytes: number }
type VerifiedWindow = ResourceWindow & { size: number; digest: string }
const RESOURCE_BLOCK_BYTES = 64 * 1024
// The manifest authenticates the whole resource. Only derive block hashes
// from those exact bytes. A cold reader streams once and retains no payload.
const verifiedBlocks = new Map<string, string[]>()

function rememberBlocks(digest: string, blocks: string[]) {
  verifiedBlocks.set(digest, blocks)
  if (verifiedBlocks.size > 64) verifiedBlocks.delete(verifiedBlocks.keys().next().value!)
}

function indexResource(bytes: Uint8Array) {
  const digest = sha256(bytes)
  const hashes: string[] = []
  for (let start = 0; start < bytes.byteLength; start += RESOURCE_BLOCK_BYTES) {
    hashes.push(sha256(bytes.subarray(start, start + RESOURCE_BLOCK_BYTES)))
  }
  rememberBlocks(digest, hashes)
  return digest
}

async function readVerifiedWindow(handle: fs.FileHandle, window: VerifiedWindow) {
  const { offset, maxBytes, size, digest } = window
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size || !Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError("Invalid artifact byte window")
  const end = Math.min(offset + maxBytes, size)
  const result = Buffer.alloc(end - offset)
  const expected = verifiedBlocks.get(digest)
  const hashes: string[] = []
  const full = expected ? undefined : createHash("sha256")
  const block = Buffer.allocUnsafe(RESOURCE_BLOCK_BYTES)
  const first = expected ? Math.floor(offset / block.length) * block.length : 0
  for (let pos = first; pos < (expected ? end : size); pos += block.length) {
    const length = Math.min(block.length, size - pos)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await handle.read(block, filled, length - filled, pos + filled)
      if (!bytesRead) throw new Error("TaskArtifactStore: resource truncated during read")
      filled += bytesRead
    }
    const bytes = block.subarray(0, length)
    const hash = sha256(bytes)
    if (expected && expected[pos / block.length] !== hash)
      throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    if (full) {
      full.update(bytes)
      hashes.push(hash)
    }
    const from = Math.max(pos, offset)
    const until = Math.min(pos + length, end)
    if (from < until) bytes.copy(result, from - offset, from - pos, until - pos)
  }
  if (full) {
    if (full.digest("hex") !== digest) throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    rememberBlocks(digest, hashes)
  }
  return result
}

async function readRegularFile(file: string, context: string, window?: VerifiedWindow): Promise<Uint8Array> {
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink()) throw new Error(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new Error(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let bytes: Uint8Array | undefined
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new Error(`${context}: opened file identity does not match its path`)
    }
    if (window && before.size !== BigInt(window.size))
      throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    bytes = window ? await readVerifiedWindow(handle, window) : await handle.readFile()
    const [after, lexicalAfter] = await Promise.all([handle.stat({ bigint: true }), fs.lstat(file, { bigint: true })])
    if (
      !after.isFile() ||
      after.nlink !== 1n ||
      !lexicalAfter.isFile() ||
      lexicalAfter.isSymbolicLink() ||
      lexicalAfter.nlink !== 1n ||
      !sameFileIdentity(before, after) ||
      !sameFileIdentity(after, lexicalAfter) ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(window?.size ?? bytes.byteLength) !== after.size
    ) {
      throw new Error(`${context}: file changed while it was read`)
    }
  } catch (cause) {
    primaryFailure = cause
  }
  let closeFailure: unknown
  try {
    await handle.close()
  } catch (cause) {
    closeFailure = cause
  }
  if (primaryFailure && closeFailure) {
    throw new AggregateError([primaryFailure, closeFailure], `${context}: read and descriptor cleanup both failed`)
  }
  if (primaryFailure) throw primaryFailure
  if (closeFailure) throw closeFailure
  if (!bytes) throw new Error(`${context}: file read produced no byte buffer`)
  return bytes
}

const STREAM_DIGEST_CHUNK_BYTES = 1024 * 1024
const BATCH_VERIFY_CONCURRENCY = 16

async function verifyRegularFileDigest(
  file: string,
  expectedBytes: number,
  expectedSHA256: string,
  context: string,
  scratch: Buffer = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES),
): Promise<void> {
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink()) throw new Error(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new Error(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let totalBytes = 0
  let digest = ""
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new Error(`${context}: opened file identity does not match its path`)
    }
    const hash = createHash("sha256")
    for (;;) {
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, totalBytes)
      if (bytesRead === 0) break
      hash.update(bytesRead === scratch.length ? scratch : scratch.subarray(0, bytesRead))
      totalBytes += bytesRead
    }
    digest = hash.digest("hex")
    const [after, lexicalAfter] = await Promise.all([handle.stat({ bigint: true }), fs.lstat(file, { bigint: true })])
    if (
      !after.isFile() ||
      after.nlink !== 1n ||
      !lexicalAfter.isFile() ||
      lexicalAfter.isSymbolicLink() ||
      lexicalAfter.nlink !== 1n ||
      !sameFileIdentity(before, after) ||
      !sameFileIdentity(after, lexicalAfter) ||
      before.size !== after.size ||
      BigInt(totalBytes) !== after.size
    ) {
      throw new Error(`${context}: file changed while it was read`)
    }
  } catch (cause) {
    primaryFailure = cause
  }
  let closeFailure: unknown
  try {
    await handle.close()
  } catch (cause) {
    closeFailure = cause
  }
  if (primaryFailure && closeFailure) {
    throw new AggregateError([primaryFailure, closeFailure], `${context}: read and descriptor cleanup both failed`)
  }
  if (primaryFailure) throw primaryFailure
  if (closeFailure) throw closeFailure
  if (totalBytes !== expectedBytes || digest !== expectedSHA256) {
    throw new Error("TaskArtifactStore: artifact bytes do not match ref")
  }
}

async function assertProjectFileAncestors(input: {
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

async function syncRegularFile(file: string, context: string): Promise<void> {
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

async function syncDirectoryMetadata(directory: string, context: string): Promise<void> {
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

async function writeSyncedExclusiveFile(file: string, bytes: Uint8Array, context: string): Promise<void> {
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
      const bytes = await readRegularFile(
        path.join(root, name),
        `TaskArtifactStore publication sequence ${name}`,
      )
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

async function reservePublicationSequence(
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

async function inventoryTree(root: string, context: string): Promise<readonly SnapshotFile[]> {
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
    ["manifest.json", ...trees, ...(entries.some(e => e.name === ownerFile && e.isFile()) ? [ownerFile] : [])]
      .sort(compareTaskArtifactPathsByUTF8),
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

function assertArtifactRef(manifest: TaskArtifactSnapshotManifest, ref: TaskArtifactRef): void {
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

async function verifySnapshotManifestAtRoot(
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

async function verifySnapshotAtRoot(
  scope: TaskArtifactReadAuthority,
  identityInput: TaskArtifactSnapshotIdentity,
  root: string,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  const verified = await verifySnapshotManifestAtRoot(scope, identityInput, root, validateScope)
  const identity = TaskArtifactSnapshotIdentitySchema.parse(identityInput)
  const { manifest } = verified
  const trees = Object.keys(manifest.trees)
  for (const tree of trees) {
    const actual = await inventoryTree(
      path.join(root, tree),
      `TaskArtifactStore snapshot ${identity.snapshot_id}/${tree}`,
    )
    const expected = manifest.trees[tree]!.files
    if (
      actual.length !== expected.length ||
      actual.some((file, index) => {
        const declared = expected[index]!
        return file.path !== declared.path || file.bytes !== declared.bytes || file.sha256 !== declared.sha256
      })
    ) {
      throw new Error(`TaskArtifactStore: snapshot inventory mismatch for tree ${tree}`)
    }
  }
  validateScope()
  return verified
}

async function verifyCommittedSnapshot(
  scope: TaskArtifactReadAuthority,
  identity: TaskArtifactSnapshotIdentity,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  return verifySnapshotAtRoot(
    scope,
    identity,
    ProjectRuntimePaths.taskArtifactSnapshotRoot(scope.projectDirectory, scope.taskID, identity.snapshot_id),
    validateScope,
  )
}

/** The canonical manifest is the commit point. Never rename a directory tree:
 * Windows cannot move it while a development server watches a child directory.
 * Both writers use this one publication protocol, including idempotent output. */
async function commitSnapshotFiles(input: {
  scope: TaskArtifactReadAuthority
  identity: TaskArtifactSnapshotIdentity
  stageRoot: string
  finalRoot: string
  validateScope: () => void
}): Promise<void> {
  const staged = await verifySnapshotAtRoot(input.scope, input.identity, input.stageRoot, input.validateScope)
  await assertManagedDirectoryPath({
    projectDirectory: input.scope.projectDirectory,
    target: path.dirname(input.finalRoot),
    create: true,
    context: "TaskArtifactStore publication",
  })
  input.validateScope()
  // An exclusive reservation is essential: cleanup must never own an existing
  // committed snapshot, even if another publisher chose the same identity.
  await fs.mkdir(input.finalRoot)
  try {
    await writeOwner(input.finalRoot)
    const directories = new Set<string>([input.finalRoot])
    for (const [tree, inventory] of Object.entries(staged.manifest.trees)) {
      for (const file of inventory.files) {
        const relative = path.join(tree, ...file.path.split("/"))
        const target = path.join(input.finalRoot, relative)
        await fs.mkdir(path.dirname(target), { recursive: true })
        for (let directory = path.dirname(target); directory !== input.finalRoot; directory = path.dirname(directory)) {
          directories.add(directory)
        }
        await Filesystem.renameDurableNoReplace(path.join(input.stageRoot, relative), target)
      }
    }
    for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
      await syncDirectoryMetadata(directory, "TaskArtifactStore prepared publication")
    }
    input.validateScope()
    await Filesystem.renameDurableNoReplace(
      path.join(input.stageRoot, "manifest.json"),
      path.join(input.finalRoot, "manifest.json"),
    )
    await syncDirectoryMetadata(path.dirname(input.finalRoot), "TaskArtifactStore snapshot catalog")
    await verifyCommittedSnapshot(input.scope, input.identity, input.validateScope)
    await removeExact(input.stageRoot, "TaskArtifactStore committed stage")
  } catch (cause) {
    try {
      await removeExact(input.finalRoot, "TaskArtifactStore failed publication")
    } catch (cleanupCause) {
      throw new AggregateError([cause, cleanupCause], `TaskArtifactStore publication left residue ${input.finalRoot}`)
    }
    throw cause
  }
}

async function verifyCommittedSnapshotManifest(
  scope: TaskArtifactReadAuthority,
  identity: TaskArtifactSnapshotIdentity,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  return verifySnapshotManifestAtRoot(
    scope,
    identity,
    ProjectRuntimePaths.taskArtifactSnapshotRoot(scope.projectDirectory, scope.taskID, identity.snapshot_id),
    validateScope,
  )
}

async function listCommittedSnapshotRecordsUnlocked(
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

export async function listTaskArtifactSnapshots(
  scope: TaskArtifactReadAuthority,
): Promise<readonly TaskArtifactSnapshotRecord[]> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return await listCommittedSnapshotRecordsUnlocked(scope)
  } finally {
    lock[Symbol.dispose]()
  }
}

/** Holds the immutable Task Artifact catalog read lock while a consumer
 * captures correlated authoritative facts from another single-source store. */
export async function withTaskArtifactSnapshotCatalog<T>(
  scope: TaskArtifactReadAuthority,
  callback: (records: readonly TaskArtifactSnapshotRecord[]) => T & { readonly then?: never },
): Promise<T> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return callback(await listCommittedSnapshotRecordsUnlocked(scope))
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function readTaskArtifactSnapshotManifest(
  input: TaskArtifactReadAuthority & { snapshot: TaskArtifactSnapshotIdentity },
): Promise<TaskArtifactSnapshotRecord> {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    const verified = await verifyCommittedSnapshotManifest(input, input.snapshot, () =>
      assertTaskArtifactReadAuthority(input),
    )
    return Object.freeze({
      identity: deepFreeze(input.snapshot) as TaskArtifactSnapshotIdentity,
      manifest: verified.manifest,
      manifestBytes: verified.manifestBytes,
    })
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function readTaskArtifactResourceSet(
  input: TaskArtifactReadAuthority & { resourceSet: TaskArtifactResourceSetLocator },
): Promise<readonly TaskArtifactRef[]> {
  const locator = TaskArtifactResourceSetLocatorSchema.parse(input.resourceSet)
  const record = await readTaskArtifactSnapshotManifest({ ...input, snapshot: locator.snapshot })
  return taskArtifactResourceSetRefs(record, locator)
}

type VerifiedDirectory = Readonly<{
  path: string
  identity: BigIntStats
}>

async function verifiedArtifactParentDirectories(root: string, tree: string, artifactPath: string) {
  const relativeDirectories = [tree, ...artifactPath.split("/").slice(0, -1)]
  const directories: VerifiedDirectory[] = []
  let current = root
  for (const segment of relativeDirectories) {
    current = path.join(current, segment)
    const identity = await fs.lstat(current, { bigint: true })
    if (!identity.isDirectory() || identity.isSymbolicLink()) {
      throw new Error(`TaskArtifactStore: artifact parent must be a real directory at ${current}`)
    }
    directories.push(Object.freeze({ path: current, identity }))
  }
  return directories
}

async function revalidateArtifactParentDirectories(directories: readonly VerifiedDirectory[]) {
  for (const directory of directories) {
    const current = await fs.lstat(directory.path, { bigint: true })
    if (!current.isDirectory() || current.isSymbolicLink() || !sameFileIdentity(directory.identity, current)) {
      throw new Error(`TaskArtifactStore: artifact parent changed during read at ${directory.path}`)
    }
  }
}

async function readVerifiedTaskArtifactRef(
  scope: TaskArtifactReadAuthority,
  refInput: TaskArtifactRef,
  validateScope: () => void,
  window?: ResourceWindow,
) {
  const ref = TaskArtifactRefSchema.parse(refInput)
  const before = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(before.manifest, ref)
  const parentDirectories = await verifiedArtifactParentDirectories(before.root, ref.tree, ref.path)
  const bytes = await readRegularFile(
    path.join(before.root, ref.tree, ...ref.path.split("/")),
    "TaskArtifactStore artifact",
    window && { ...window, size: ref.bytes, digest: ref.sha256 },
  )
  await revalidateArtifactParentDirectories(parentDirectories)
  if (!window && (bytes.byteLength !== ref.bytes || sha256(bytes) !== ref.sha256)) {
    throw new Error("TaskArtifactStore: artifact bytes do not match ref")
  }
  const after = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(after.manifest, ref)
  return { bytes, sha256: ref.sha256 }
}

export async function readTaskArtifactRef(input: TaskArtifactReadAuthority & { ref: TaskArtifactRef }) {
  return (await readTaskArtifactContent(input)).bytes
}

/** The digest always identifies the complete immutable resource, even for a verified window. */
export async function readTaskArtifactContent(
  input: TaskArtifactReadAuthority & { ref: TaskArtifactRef; window?: ResourceWindow },
) {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    return await readVerifiedTaskArtifactRef(
      input,
      input.ref,
      () => assertTaskArtifactReadAuthority(input),
      input.window,
    )
  } finally {
    lock[Symbol.dispose]()
  }
}

async function verifySingleTaskArtifactRefUnlocked(
  scope: TaskArtifactReadAuthority,
  refInput: TaskArtifactRef,
  validateScope: () => void,
): Promise<void> {
  const ref = TaskArtifactRefSchema.parse(refInput)
  const before = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(before.manifest, ref)
  const parentDirectories = await verifiedArtifactParentDirectories(before.root, ref.tree, ref.path)
  await verifyRegularFileDigest(
    path.join(before.root, ref.tree, ...ref.path.split("/")),
    ref.bytes,
    ref.sha256,
    "TaskArtifactStore artifact",
  )
  await revalidateArtifactParentDirectories(parentDirectories)
  const after = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(after.manifest, ref)
}

export async function verifyTaskArtifactRef(input: TaskArtifactReadAuthority & { ref: TaskArtifactRef }): Promise<void> {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    await verifySingleTaskArtifactRefUnlocked(input, input.ref, () => assertTaskArtifactReadAuthority(input))
  } finally {
    lock[Symbol.dispose]()
  }
}

async function verifyTaskArtifactRefsBatchUnlocked<T>(
  scope: TaskArtifactReadAuthority,
  items: readonly T[],
  selectRef: (item: T) => TaskArtifactRef,
  validateScope: () => void,
): Promise<{
  records: readonly TaskArtifactSnapshotRecord[]
  firstFailure: { item: T; error: unknown } | null
}> {
  const parsedRefs: TaskArtifactRef[] = []
  for (const item of items) {
    try {
      parsedRefs.push(TaskArtifactRefSchema.parse(selectRef(item)))
    } catch (error) {
      return { records: Object.freeze([]), firstFailure: { item, error } }
    }
  }
  const records = await listCommittedSnapshotRecordsUnlocked(scope, validateScope)
  if (items.length === 0) {
    return { records, firstFailure: null }
  }
  const recordByID = new Map(records.map((record) => [record.identity.snapshot_id, record]))
  const uniqueSnapshots = new Map<
    string,
    { identity: TaskArtifactSnapshotIdentity; root: string; firstIndex: number }
  >()
  for (const [index, ref] of parsedRefs.entries()) {
    const item = items[index]!
    try {
      if (ref.snapshot.project_id !== scope.projectID || ref.snapshot.task_id !== scope.taskID) {
        throw new Error("TaskArtifactStore: snapshot identity is outside the current Task")
      }
      const record = recordByID.get(ref.snapshot.snapshot_id)
      if (!record) {
        await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
        throw new Error(`TaskArtifactStore: missing committed snapshot ${ref.snapshot.snapshot_id}`)
      }
      if (record.identity.manifest_sha256 !== ref.snapshot.manifest_sha256) {
        throw new Error("TaskArtifactStore: manifest digest mismatch")
      }
      assertArtifactRef(record.manifest, ref)
      if (!uniqueSnapshots.has(ref.snapshot.snapshot_id)) {
        uniqueSnapshots.set(ref.snapshot.snapshot_id, {
          identity: ref.snapshot,
          root: ProjectRuntimePaths.taskArtifactSnapshotRoot(
            scope.projectDirectory,
            scope.taskID,
            ref.snapshot.snapshot_id,
          ),
          firstIndex: index,
        })
      }
    } catch (error) {
      return { records, firstFailure: { item, error } }
    }
  }

  const failures = new Array<unknown>(items.length)
  let earliestFailureIndex = items.length
  let cursor = 0
  const workerCount = Math.min(BATCH_VERIFY_CONCURRENCY, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      const scratch = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES)
      for (;;) {
        const index = cursor++
        if (index >= items.length || index >= earliestFailureIndex) return
        const ref = parsedRefs[index]!
        const root = uniqueSnapshots.get(ref.snapshot.snapshot_id)!.root
        try {
          const parentDirectories = await verifiedArtifactParentDirectories(root, ref.tree, ref.path)
          await verifyRegularFileDigest(
            path.join(root, ref.tree, ...ref.path.split("/")),
            ref.bytes,
            ref.sha256,
            "TaskArtifactStore artifact",
            scratch,
          )
          await revalidateArtifactParentDirectories(parentDirectories)
        } catch (error) {
          failures[index] = error
          if (index < earliestFailureIndex) earliestFailureIndex = index
        }
      }
    }),
  )
  if (earliestFailureIndex < items.length) {
    return {
      records,
      firstFailure: { item: items[earliestFailureIndex]!, error: failures[earliestFailureIndex] },
    }
  }

  const afterBySnapshotID = new Map<string, TaskArtifactSnapshotManifest>()
  await Promise.all(
    [...uniqueSnapshots.values()].map(async ({ identity, firstIndex }) => {
      try {
        const after = await verifyCommittedSnapshotManifest(scope, identity, validateScope)
        afterBySnapshotID.set(identity.snapshot_id, after.manifest)
      } catch (error) {
        if (failures[firstIndex] === undefined) failures[firstIndex] = error
        if (firstIndex < earliestFailureIndex) earliestFailureIndex = firstIndex
      }
    }),
  )
  if (earliestFailureIndex < items.length) {
    return {
      records,
      firstFailure: { item: items[earliestFailureIndex]!, error: failures[earliestFailureIndex] },
    }
  }
  for (const [index, ref] of parsedRefs.entries()) {
    try {
      assertArtifactRef(afterBySnapshotID.get(ref.snapshot.snapshot_id)!, ref)
    } catch (error) {
      return { records, firstFailure: { item: items[index]!, error } }
    }
  }
  validateScope()
  return { records, firstFailure: null }
}

export async function verifyTaskArtifactRefs(
  input: TaskArtifactReadAuthority & { refs: readonly TaskArtifactRef[] },
): Promise<void> {
  if (input.refs.length === 0) return
  if (input.refs.length === 1) {
    await verifyTaskArtifactRef({ ...input, ref: input.refs[0]! })
    return
  }
  const lock = await Lock.read(catalogLockKey(input))
  try {
    const result = await verifyTaskArtifactRefsBatchUnlocked(
      input,
      input.refs,
      (ref) => ref,
      () => assertTaskArtifactReadAuthority(input),
    )
    if (result.firstFailure) throw result.firstFailure.error
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function verifyTaskArtifactRefsWithSnapshotCatalog<T>(
  scope: TaskArtifactReadAuthority,
  items: readonly T[],
  selectRef: (item: T) => TaskArtifactRef,
): Promise<{
  records: readonly TaskArtifactSnapshotRecord[]
  firstFailure: { item: T; error: unknown } | null
}> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return await verifyTaskArtifactRefsBatchUnlocked(scope, items, selectRef, () =>
      assertTaskArtifactReadAuthority(scope),
    )
  } finally {
    lock[Symbol.dispose]()
  }
}

type EngineResourceFile = Readonly<{
  path: string
  mediaType: string
  bytes: Uint8Array
}>

async function publishEngineResourceSnapshot(input: {
  targetProjectID: string
  targetProjectDirectory: string
  targetTaskID: string
  allowUncommittedTarget: boolean
  producer: ArtifactProducer
  files: readonly EngineResourceFile[]
  context: string
}): Promise<TaskArtifactPublication> {
  if (input.files.length === 0) throw new Error(`${input.context} requires at least one resource`)
  const targetScope: TaskArtifactReadAuthority = {
    projectID: input.targetProjectID,
    projectDirectory: input.targetProjectDirectory,
    taskID: input.targetTaskID,
  }
  return withTaskArtifactPublication([targetScope], async () => {
    await ensureArtifactRoot(targetScope)
    const publicationLock = await Lock.write(catalogLockKey(targetScope))
    const snapshotID = randomUUID()
    const stageRoot = ProjectRuntimePaths.taskArtifactStageRoot(
      input.targetProjectDirectory,
      input.targetTaskID,
      snapshotID,
    )
    const finalRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(
      input.targetProjectDirectory,
      input.targetTaskID,
      snapshotID,
    )
    const tree = "resources"
    let published = false
    try {
      await assertManagedDirectoryPath({
        projectDirectory: input.targetProjectDirectory,
        target: path.dirname(stageRoot),
        create: true,
        context: `${input.context} stage`,
      })
      await fs.mkdir(stageRoot)
      await fs.mkdir(path.join(stageRoot, tree))
      const files = input.files.map((source) => {
        const resourcePath = TaskArtifactRelativePathSchema.parse(source.path)
        return {
          path: resourcePath,
          media_type: source.mediaType,
          bytes: source.bytes.byteLength,
          sha256: sha256(source.bytes),
          source,
        }
      })
      files.sort((left, right) => compareTaskArtifactPathsByUTF8(left.path, right.path))
      for (const [index, file] of files.entries()) {
        if (index > 0 && file.path === files[index - 1]!.path) {
          throw new Error(`${input.context} resource path is duplicated: ${file.path}`)
        }
        const target = path.join(stageRoot, tree, ...file.path.split("/"))
        await fs.mkdir(path.dirname(target), { recursive: true })
        await writeSyncedExclusiveFile(target, file.source.bytes, `${input.context} ${tree}/${file.path}`)
      }
      const manifestFiles = files.map(({ source: _source, ...file }) => file)
      const manifest = TaskArtifactSnapshotManifestSchema.parse({
        schema_version: 2,
        snapshot_kind: "engine_resource",
        project_id: input.targetProjectID,
        task_id: input.targetTaskID,
        snapshot_id: snapshotID,
        publication_sequence: await reservePublicationSequence(
          targetScope,
          input.allowUncommittedTarget ? () => undefined : () => assertTaskArtifactReadAuthority(targetScope),
        ),
        created_at_ms: Date.now(),
        producer: input.producer,
        trees: { [tree]: { files: manifestFiles } },
      })
      const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
      await writeSyncedExclusiveFile(path.join(stageRoot, "manifest.json"), manifestBytes, `${input.context} manifest`)
      await syncDirectoryMetadata(path.join(stageRoot, tree), `${input.context} resource tree`)
      await syncDirectoryMetadata(stageRoot, `${input.context} staged snapshot`)
      const identity = deepFreeze(
        TaskArtifactSnapshotIdentitySchema.parse({
          schema_version: 2,
          project_id: input.targetProjectID,
          task_id: input.targetTaskID,
          snapshot_id: snapshotID,
          manifest_sha256: sha256(manifestBytes),
        }),
      ) as TaskArtifactSnapshotIdentity
      await commitSnapshotFiles({
        scope: targetScope,
        identity,
        stageRoot,
        finalRoot,
        validateScope: input.allowUncommittedTarget
          ? () => undefined
          : () => assertTaskArtifactReadAuthority(targetScope),
      })
      published = true
      await syncDirectoryMetadata(path.dirname(finalRoot), `${input.context} snapshot catalog`)
      const artifacts = Object.freeze(
        manifestFiles.map(
          (file) =>
            deepFreeze({
              snapshot: identity,
              tree,
              ...file,
            }) as TaskArtifactRef,
        ),
      )
      return Object.freeze({ snapshot: identity, manifest, artifacts })
    } catch (cause) {
      const residue = published ? finalRoot : stageRoot
      try {
        await removeExact(residue, input.context)
      } catch (cleanupCause) {
        throw new AggregateError([cause, cleanupCause], `${input.context} failed and left residue ${residue}`)
      }
      throw cause
    } finally {
      publicationLock[Symbol.dispose]()
    }
  })
}

/**
 * Capture Host-produced files into one immutable target-owned resource
 * snapshot. The source files must already be inside this Task's runtime tree;
 * callers persist their Engine envelope only after this publication succeeds.
 */
export async function publishEngineArtifactResources(input: {
  projectID: string
  projectDirectory: string
  taskID: string
  producer: ArtifactProducer
  files: readonly {
    sourcePath: string
    resourcePath: string
    mediaType: string
  }[]
}): Promise<TaskArtifactPublication> {
  const authority = {
    projectID: input.projectID,
    projectDirectory: input.projectDirectory,
    taskID: input.taskID,
  }
  assertTaskArtifactReadAuthority(authority)
  const taskRuntimeRoot = path.resolve(ProjectRuntimePaths.taskRoot(input.projectDirectory, input.taskID))
  const resources = await Promise.all(
    input.files.map(async (file, index) => {
      const sourcePath = path.resolve(file.sourcePath)
      if (!Filesystem.contains(taskRuntimeRoot, sourcePath)) {
        throw new Error(`Engine Artifact resource source is outside Task runtime: ${file.sourcePath}`)
      }
      const [realTaskRoot, realSourcePath] = await Promise.all([fs.realpath(taskRuntimeRoot), fs.realpath(sourcePath)])
      if (!Filesystem.contains(realTaskRoot, realSourcePath)) {
        throw new Error(`Engine Artifact resource source resolves outside Task runtime: ${file.sourcePath}`)
      }
      return {
        path: `${String(index).padStart(4, "0")}/${TaskArtifactRelativePathSchema.parse(file.resourcePath)}`,
        mediaType: file.mediaType,
        bytes: await readRegularFile(sourcePath, "Engine Artifact resource source"),
      }
    }),
  )
  return publishEngineResourceSnapshot({
    targetProjectID: input.projectID,
    targetProjectDirectory: input.projectDirectory,
    targetTaskID: input.taskID,
    allowUncommittedTarget: false,
    producer: input.producer,
    files: resources,
    context: "Engine Artifact resource publication",
  })
}

export async function discardEngineArtifactResources(
  input: TaskArtifactReadAuthority & {
    snapshot: TaskArtifactSnapshotIdentity
  },
): Promise<boolean> {
  return withTaskArtifactPublication([input], () => discardUnreferencedSnapshot(input))
}

async function discardUnreferencedSnapshot(input: TaskArtifactReadAuthority & { snapshot: TaskArtifactSnapshotIdentity }) {
  assertTaskArtifactReadAuthority(input)
  if (input.snapshot.project_id !== input.projectID || input.snapshot.task_id !== input.taskID) {
    throw new Error("Engine Artifact resource cleanup snapshot is outside Task authority")
  }
  const lock = await Lock.write(catalogLockKey(input))
  try {
    // The catalog lock is intentionally non-reentrant. Verify through the
    // unlocked catalog reader while this write lock owns the complete Task
    // snapshot namespace.
    const records = await listCommittedSnapshotRecordsUnlocked(input)
    const record = records.find((candidate) => candidate.identity.snapshot_id === input.snapshot.snapshot_id)
    if (!record) {
      throw new Error("Engine Artifact resource cleanup snapshot does not exist")
    }
    if (
      record.identity.project_id !== input.snapshot.project_id ||
      record.identity.task_id !== input.snapshot.task_id ||
      record.identity.manifest_sha256 !== input.snapshot.manifest_sha256
    ) {
      throw new Error("Engine Artifact resource cleanup snapshot identity is stale")
    }
    if (record.manifest.snapshot_kind !== "engine_resource") {
      throw new Error("Engine Artifact resource cleanup refuses a catalog snapshot")
    }
    const root = ProjectRuntimePaths.taskArtifactSnapshotRoot(input.projectDirectory, input.taskID, input.snapshot.snapshot_id)
    const taskRoot = ProjectRuntimePaths.taskArtifactRoot(input.projectDirectory, input.taskID)
    if (await taskArtifactOwnership(taskRoot) === "foreign" || await taskArtifactOwnership(root) !== "current") return false
    const referenced = Database.readSnapshot(db => {
      const task = db.select({ project: EngineTaskTable.project_id }).from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, input.taskID)).get()
      if (task?.project !== input.projectID) return true
      for (const table of [EngineArtifactTable, EngineArtifactVersionTable]) {
        if (db.select({ task: table.task_id }).from(table).where(and(
          eq(table.task_id, input.taskID),
          sql`exists (select 1 from json_each(${table.payload}, '$.resources')
            where json_extract(value, '$.snapshot.snapshot_id') = ${input.snapshot.snapshot_id})`,
        )).get()) return true
      }
      return false
    })
    if (referenced) return false
    await removeExact(root, "Engine Artifact resource cleanup")
    await syncDirectoryMetadata(path.dirname(root), "Engine Artifact resource cleanup catalog")
    return true
  } finally {
    lock[Symbol.dispose]()
  }
}

/**
 * Publish one target-owned resource snapshot before the target Task row is
 * visible. This is intentionally separate from package-tool publication:
 * cross-Task import owns no live target Session yet, and its snapshot is an
 * exact resource dependency of the Engine receipt rather than a second
 * top-level Catalog Artifact.
 */
export async function publishImportedTaskArtifactResources(input: {
  sourceAuthority: TaskArtifactReadAuthority
  targetProjectID: string
  targetProjectDirectory: string
  targetTaskID: string
  producer: ArtifactProducer
  resources: readonly TaskArtifactRef[]
}): Promise<TaskArtifactPublication> {
  if (input.resources.length === 0) {
    throw new Error("Cross-Task Artifact import resource publication requires at least one resource")
  }
  const resources = input.resources.map((resource) => TaskArtifactRefSchema.parse(resource))
  for (const resource of resources) {
    if (
      resource.snapshot.project_id !== input.sourceAuthority.projectID ||
      resource.snapshot.task_id !== input.sourceAuthority.taskID
    ) {
      throw new Error("Cross-Task Artifact import resource is outside the source Task authority")
    }
  }
  const sourceBytes = await Promise.all(
    resources.map((resource) => readTaskArtifactRef({ ...input.sourceAuthority, ref: resource })),
  )
  return publishEngineResourceSnapshot({
    targetProjectID: input.targetProjectID,
    targetProjectDirectory: input.targetProjectDirectory,
    targetTaskID: input.targetTaskID,
    allowUncommittedTarget: true,
    producer: input.producer,
    files: resources.map((resource, index) => ({
      path: `${String(index).padStart(4, "0")}/${resource.tree}/${resource.path}`,
      mediaType: resource.media_type,
      bytes: sourceBytes[index]!,
    })),
    context: "Cross-Task Artifact import",
  })
}

async function removeExact(target: string, context: string): Promise<void> {
  try {
    await fs.rm(target, { recursive: true, force: true })
  } catch (cause) {
    throw new Error(`${context}: cleanup failed for ${target}`, { cause })
  }
}

export function createTaskArtifactStoreExecution(scope: TaskToolExecutionScope): TaskArtifactStoreExecution {
  const stages = new Set<StageRecord>()
  const materializations = new Map<string, MaterializationRecord>()
  const commitMaterializations = new Set<string>()
  const publications = new Map<string, TaskArtifactSnapshotIdentity>()
  const operations = new Set<Promise<unknown>>()
  let active = true
  const requireActive = () => {
    if (!active) throw new Error("TaskArtifactStore: execution is closed")
    assertTaskScope(scope)
  }
  const track = <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      requireActive()
    } catch (cause) {
      return Promise.reject(cause)
    }
    const pending = operation()
    operations.add(pending)
    void pending.then(
      () => operations.delete(pending),
      () => operations.delete(pending),
    )
    return pending
  }
  let result!: TaskArtifactStoreExecution

  const execution = {
    stage(input: { trees: readonly string[] }): Promise<TaskArtifactStage> {
      return track(() => withTaskArtifactPublication([scope], async () => {
        const trees = input.trees.map((tree) => TaskArtifactTreeNameSchema.parse(tree))
        if (trees.length === 0) throw new Error("TaskArtifactStore: stage requires at least one tree")
        const sorted = [...trees].sort(compareTaskArtifactPathsByUTF8)
        exactStrings(trees, sorted, "TaskArtifactStore stage trees")
        if (new Set(trees.map((tree) => tree.toLowerCase())).size !== trees.length) {
          throw new Error("TaskArtifactStore: stage tree names must not collide")
        }
        const snapshotID = randomUUID()
        const root = ProjectRuntimePaths.taskArtifactStageRoot(scope.projectDirectory, scope.taskID, snapshotID)
        await ensureArtifactRoot(scope)
        let rootCreated = false
        try {
          await assertManagedDirectoryPath({
            projectDirectory: scope.projectDirectory,
            target: path.dirname(root),
            create: true,
            context: "TaskArtifactStore stage",
          })
          await fs.mkdir(root)
          rootCreated = true
          const treeDirectories: Record<string, string> = {}
          for (const tree of trees) {
            const directory = path.join(root, tree)
            await fs.mkdir(directory)
            treeDirectories[tree] = directory
          }
          const handle = Object.freeze({ id: randomUUID(), treeDirectories: Object.freeze(treeDirectories) })
          const record = { execution: result, snapshotID, root, trees: Object.freeze([...trees]) }
          assertTaskScope(scope)
          stages.add(record)
          stageRecords.set(handle, record)
          return handle
        } catch (cause) {
          if (!rootCreated) throw cause
          try {
            await removeExact(root, "TaskArtifactStore stage")
          } catch (cleanupCause) {
            throw new AggregateError([cause, cleanupCause], "TaskArtifactStore stage creation and cleanup both failed")
          }
          throw cause
        }
      }))
    },

    publish(
      handle: TaskArtifactStage,
      input: {
        // Passed straight through to the manifest, whose schema accepts both
        // kinds; declaring only "catalog" understated what this already stores.
        snapshot_kind: "catalog" | "engine_resource"
        files: readonly TaskArtifactPublicationFile[]
        idempotent?: true
      },
    ): Promise<TaskArtifactPublication> {
      return track(() => withTaskArtifactPublication([scope], async () => {
        const publicationLock = await Lock.write(catalogLockKey(scope))
        try {
          const record = stageRecords.get(handle)
          if (!record || record.execution !== result || !stages.delete(record)) {
            throw new Error("TaskArtifactStore: stage handle is foreign, stale, or already consumed")
          }
          stageRecords.delete(handle)
          let finalRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(
            scope.projectDirectory,
            scope.taskID,
            record.snapshotID,
          )
          let published = false
          try {
            const files = TaskArtifactPublicationInventorySchema.parse(input.files)
            const declaredTrees = [...new Set(files.map((file) => file.tree))].sort(compareTaskArtifactPathsByUTF8)
            exactStrings(declaredTrees, record.trees, "TaskArtifactStore publication trees")
            const trees: Record<
              string,
              { files: Array<{ path: string; media_type: string; bytes: number; sha256: string }> }
            > = {}
            const artifactFiles: Array<{
              tree: string
              path: string
              media_type: string
              bytes: number
              sha256: string
            }> = []
            for (const tree of record.trees) {
              const inventory = await inventoryTree(
                path.join(record.root, tree),
                `TaskArtifactStore stage ${record.snapshotID}/${tree}`,
              )
              const declared = files.filter((file) => file.tree === tree)
              exactStrings(
                inventory.map((file) => file.path),
                declared.map((file) => file.path),
                `TaskArtifactStore publication inventory ${tree}`,
              )
              const treeFiles = inventory.map((file, index) => ({ ...file, media_type: declared[index]!.media_type }))
              trees[tree] = { files: treeFiles }
              artifactFiles.push(...treeFiles.map((file) => ({ tree, ...file })))
            }
            const packageRevision = artifactPackageRevision(scope.owner.packageRevision)
            const producer = ArtifactProducerSchema.parse({
              owner_kind: scope.owner.kind,
              expert_squad_id: scope.owner.expertSquadID,
              package_revision: packageRevision,
              agent_id: scope.owner.agentID,
              projection_hash: scope.owner.projectionHash,
              session_id: scope.sessionID,
              message_id: scope.messageID,
              tool_call_id: scope.toolCallID,
            })
            const stablePublication = stableTaskArtifactPublication({
              taskID: scope.taskID,
              snapshotKind: input.snapshot_kind,
              producer,
              trees,
            })
            const snapshotID = input.idempotent ? contentUUID(JSON.stringify(stablePublication)) : record.snapshotID
            finalRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(scope.projectDirectory, scope.taskID, snapshotID)
            if (input.idempotent) {
              const existingRoot = await fs.lstat(finalRoot).catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return undefined
                throw error
              })
              if (existingRoot) {
                if (!existingRoot.isDirectory() || existingRoot.isSymbolicLink()) {
                  throw new Error("TaskArtifactStore: idempotent snapshot target is not a real directory")
                }
                const existingManifestBytes = await readRegularFile(
                  path.join(finalRoot, "manifest.json"),
                  "TaskArtifactStore idempotent manifest",
                ).catch((cause) => {
                  if (missing(cause)) return undefined
                  throw cause
                })
                if (!existingManifestBytes) {
                  // The exact deterministic identity belongs to this producer.
                  // Under the Task catalog writer lock, a target without the
                  // commit manifest is an interrupted preparation, not output.
                  await assertManagedDirectoryPath({
                    projectDirectory: scope.projectDirectory,
                    target: finalRoot,
                    create: false,
                    context: "TaskArtifactStore interrupted idempotent publication",
                  })
                  await removeExact(finalRoot, "TaskArtifactStore interrupted idempotent publication")
                } else {
                  const existingManifest = TaskArtifactSnapshotManifestSchema.parse(
                    JSON.parse(Buffer.from(existingManifestBytes).toString("utf8")),
                  )
                  const existingStable = stableTaskArtifactPublication({
                    taskID: existingManifest.task_id,
                    snapshotKind: existingManifest.snapshot_kind,
                    producer: existingManifest.producer,
                    trees: existingManifest.trees,
                  })
                  if (JSON.stringify(existingStable) !== JSON.stringify(stablePublication)) {
                    throw new Error("TaskArtifactStore: idempotent snapshot identity collision")
                  }
                  const identity = TaskArtifactSnapshotIdentitySchema.parse({
                    schema_version: 2,
                    project_id: scope.projectID,
                    task_id: scope.taskID,
                    snapshot_id: snapshotID,
                    manifest_sha256: sha256(existingManifestBytes),
                  })
                  const committed = await verifySnapshotAtRoot(scope, identity, finalRoot, () => assertTaskScope(scope))
                  await removeExact(record.root, "TaskArtifactStore idempotent retry stage")
                  const artifacts = taskArtifactSnapshotResourceRefs({
                    identity,
                    manifest: committed.manifest,
                    manifestBytes: existingManifestBytes,
                  })
                  publications.set(identity.snapshot_id, identity)
                  return Object.freeze({
                    snapshot: deepFreeze(identity) as TaskArtifactSnapshotIdentity,
                    manifest: committed.manifest,
                    artifacts,
                  })
                }
              }
            }
            const manifest = TaskArtifactSnapshotManifestSchema.parse({
              schema_version: 2,
              snapshot_kind: input.snapshot_kind,
              project_id: scope.projectID,
              task_id: scope.taskID,
              snapshot_id: snapshotID,
              publication_sequence: await reservePublicationSequence(scope, () => assertTaskScope(scope)),
              created_at_ms: Date.now(),
              producer,
              trees,
            })
            const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
            for (const file of artifactFiles) {
              await syncRegularFile(
                path.join(record.root, file.tree, ...file.path.split("/")),
                `TaskArtifactStore publication ${file.tree}/${file.path}`,
              )
            }
            await writeSyncedExclusiveFile(
              path.join(record.root, "manifest.json"),
              manifestBytes,
              "TaskArtifactStore manifest",
            )
            for (const tree of record.trees) {
              await syncDirectoryMetadata(path.join(record.root, tree), `TaskArtifactStore publication tree ${tree}`)
            }
            await syncDirectoryMetadata(record.root, "TaskArtifactStore staged snapshot")
            const identity = deepFreeze(
              TaskArtifactSnapshotIdentitySchema.parse({
                schema_version: 2,
                project_id: scope.projectID,
                task_id: scope.taskID,
                snapshot_id: snapshotID,
                manifest_sha256: sha256(manifestBytes),
              }),
            ) as TaskArtifactSnapshotIdentity
            await commitSnapshotFiles({
              scope,
              identity,
              stageRoot: record.root,
              finalRoot,
              validateScope: () => assertTaskScope(scope),
            })
            published = true
            await syncDirectoryMetadata(path.dirname(finalRoot), "TaskArtifactStore snapshot catalog")
            const committed = await verifyCommittedSnapshot(scope, identity, () => assertTaskScope(scope))
            const artifacts = Object.freeze(
              artifactFiles.map((file) => deepFreeze({ snapshot: identity, ...file }) as TaskArtifactRef),
            )
            publications.set(identity.snapshot_id, identity)
            return Object.freeze({ snapshot: identity, manifest: committed.manifest, artifacts })
          } catch (cause) {
            const residue = published ? finalRoot : record.root
            try {
              await removeExact(residue, "TaskArtifactStore publish")
            } catch (cleanupCause) {
              throw new AggregateError(
                [cause, cleanupCause],
                `TaskArtifactStore publish failed and left residue ${residue}`,
              )
            }
            throw cause
          }
        } finally {
          publicationLock[Symbol.dispose]()
        }
      }))
    },

    resources(input: TaskArtifactResourceSetLocator): Promise<readonly TaskArtifactRef[]> {
      return track(async () => {
        const locator = TaskArtifactResourceSetLocatorSchema.parse(input)
        const verified = await verifyCommittedSnapshot(scope, locator.snapshot, () => assertTaskScope(scope))
        return taskArtifactResourceSetRefs(
          {
            identity: locator.snapshot,
            manifest: verified.manifest,
            manifestBytes: verified.manifestBytes,
          },
          locator,
        )
      })
    },

    materialize(input: { snapshot: TaskArtifactSnapshotIdentity; tree: string }): Promise<TaskArtifactMaterialization> {
      return track(async () => {
        const snapshot = deepFreeze(
          TaskArtifactSnapshotIdentitySchema.parse(input.snapshot),
        ) as TaskArtifactSnapshotIdentity
        const tree = TaskArtifactTreeNameSchema.parse(input.tree)
        const verified = await verifyCommittedSnapshot(scope, snapshot, () => assertTaskScope(scope))
        if (!verified.manifest.trees[tree]) throw new Error(`TaskArtifactStore: snapshot has no tree ${tree}`)
        const id = randomUUID()
        const directory = ProjectRuntimePaths.taskArtifactMaterializationRoot(scope.projectDirectory, scope.taskID, id)
        try {
          await assertManagedDirectoryPath({
            projectDirectory: scope.projectDirectory,
            target: path.dirname(directory),
            create: true,
            context: "TaskArtifactStore materialization",
          })
          await fs.cp(path.join(verified.root, tree), directory, { recursive: true, force: false, errorOnExist: true })
          const copied = await inventoryTree(directory, `TaskArtifactStore materialization ${id}`)
          const expected = verified.manifest.trees[tree]!.files
          if (
            copied.length !== expected.length ||
            copied.some((file, index) => {
              const declared = expected[index]!
              return file.path !== declared.path || file.bytes !== declared.bytes || file.sha256 !== declared.sha256
            })
          ) {
            throw new Error("TaskArtifactStore: materialized inventory mismatch")
          }
          await verifyCommittedSnapshot(scope, snapshot, () => assertTaskScope(scope))
          materializations.set(directory, Object.freeze({ directory, snapshot }))
          return Object.freeze({ id, directory })
        } catch (cause) {
          try {
            await removeExact(directory, "TaskArtifactStore materialization")
          } catch (cleanupCause) {
            throw new AggregateError(
              [cause, cleanupCause],
              `TaskArtifactStore materialization failed and left residue ${directory}`,
            )
          }
          throw cause
        }
      })
    },

    materializeGitCommit(input: { commit: string; tree: string }): Promise<TaskArtifactGitCommitMaterialization> {
      return track(async () => {
        const identity = { taskID: scope.taskID, cwd: scope.projectDirectory }
        const files = await committedTreeFiles({ identity, commit: input.commit, tree: input.tree })
        const directory = ProjectRuntimePaths.taskArtifactMaterializationRoot(
          scope.projectDirectory,
          scope.taskID,
          randomUUID(),
        )
        try {
          await assertManagedDirectoryPath({
            projectDirectory: scope.projectDirectory,
            target: path.dirname(directory),
            create: true,
            context: "TaskArtifactStore commit materialization",
          })
          await fs.mkdir(directory)
          let byteCount = 0
          await readCommittedBlobs({
            identity,
            commit: input.commit,
            files,
            async visit(file, bytes) {
              const target = path.join(directory, ...file.path.split("/"))
              await fs.mkdir(path.dirname(target), { recursive: true })
              await fs.writeFile(target, bytes, { flag: "wx", mode: file.executable ? 0o755 : 0o644 })
              byteCount += bytes.byteLength
            },
          })
          commitMaterializations.add(directory)
          return Object.freeze({ directory, file_count: files.length, byte_count: byteCount })
        } catch (cause) {
          try {
            await removeExact(directory, "TaskArtifactStore commit materialization")
          } catch (cleanupCause) {
            throw new AggregateError(
              [cause, cleanupCause],
              `TaskArtifactStore commit materialization failed and left residue ${directory}`,
            )
          }
          throw cause
        }
      })
    },

    verify(input: TaskArtifactSet): Promise<void> {
      return track(async () => {
        const artifactSet = TaskArtifactSetSchema.parse(input)
        const snapshot = artifactSet.manifest.snapshot
        const verified = await verifyCommittedSnapshot(scope, snapshot, () => assertTaskScope(scope))
        const expected = verified.manifest.trees[artifactSet.manifest.tree]?.files
        if (!expected) throw new Error(`TaskArtifactStore: snapshot has no tree ${artifactSet.manifest.tree}`)
        if (artifactSet.artifacts.length !== expected.length) {
          throw new Error("TaskArtifactStore: artifact set does not match the complete manifest tree inventory")
        }
        for (const [index, artifact] of artifactSet.artifacts.entries()) {
          const declared = expected[index]!
          if (
            artifact.path !== declared.path ||
            artifact.media_type !== declared.media_type ||
            artifact.bytes !== declared.bytes ||
            artifact.sha256 !== declared.sha256
          ) {
            throw new Error("TaskArtifactStore: artifact set does not match the complete manifest tree inventory")
          }
          assertArtifactRef(verified.manifest, artifact)
        }
      })
    },

    read(refInput: TaskArtifactRef): Promise<Uint8Array> {
      return track(async () => (await readVerifiedTaskArtifactRef(scope, refInput, () => assertTaskScope(scope))).bytes)
    },

    async close(): Promise<void> {
      if (!active) throw new Error("TaskArtifactStore: execution is already closed")
      active = false
      const failures: unknown[] = []
      const operationResults = await Promise.allSettled([...operations])
      for (const outcome of operationResults) {
        if (outcome.status === "rejected") failures.push(outcome.reason)
      }
      const snapshots = new Map(publications)
      for (const materialization of materializations.values()) {
        snapshots.set(materialization.snapshot.snapshot_id, materialization.snapshot)
      }
      for (const snapshot of snapshots.values()) {
        try {
          await verifyCommittedSnapshot(scope, snapshot, () => assertTaskScope(scope))
        } catch (cause) {
          failures.push(cause)
        }
      }
      const cleanup = [
        ...[...stages].map((stage) => stage.root),
        ...materializations.keys(),
        ...commitMaterializations,
      ]
      stages.clear()
      materializations.clear()
      commitMaterializations.clear()
      for (const target of cleanup) {
        try {
          await removeExact(target, "TaskArtifactStore execution")
        } catch (cause) {
          failures.push(cause)
        }
      }
      if (failures.length > 0)
        throw new AggregateError(failures, "TaskArtifactStore execution validation or cleanup failed")
    },
  }
  result = Object.freeze(execution) as TaskArtifactStoreExecution
  return result
}

/**
 * Publish files owned by the current Task product repository as one immutable
 * catalog snapshot. The model supplies only project-relative source paths;
 * the Host reads stable bytes and returns the exact refs it minted.
 */
export async function publishTaskArtifactProjectFiles(input: {
  scope: TaskToolExecutionScope
  files: readonly TaskArtifactProjectFile[]
  source:
    | Readonly<{ kind: "merged_primary_commit"; commit: string }>
    | Readonly<{ kind: "current_task_project" }>
}): Promise<TaskArtifactPublication> {
  if (input.scope.owner.kind !== "projected-scheduler" && input.scope.owner.kind !== "projected-worker") {
    throw new Error("TaskArtifactStore project-file publication requires a projected Task owner")
  }
  if (input.files.length === 0) {
    throw new Error("TaskArtifactStore project-file publication requires at least one file")
  }
  const execution = createTaskArtifactStoreExecution(input.scope)
  let publication: TaskArtifactPublication | undefined
  let primaryFailure: unknown
  try {
    const stage = await execution.stage({ trees: ["resources"] })
    const realProjectRoot =
      input.source.kind === "current_task_project" ? await fs.realpath(input.scope.projectDirectory) : undefined
    const inventory: TaskArtifactPublicationFile[] = []
    const canonicalFiles = input.files
      .map((file) => ({
        path: ProjectRelativePathSchema.parse(file.path),
        mediaType: file.mediaType,
      }))
      .toSorted((left, right) => compareTaskArtifactPathsByUTF8(left.path, right.path))
    const seen = new Set<string>()
    for (const file of canonicalFiles) {
      const sourceRelativePath = file.path
      const folded = sourceRelativePath.toLowerCase()
      if (seen.has(folded)) {
        throw new Error(`TaskArtifactStore project-file publication repeats path ${sourceRelativePath}`)
      }
      seen.add(folded)
      let sourceBytes: Uint8Array
      if (input.source.kind === "merged_primary_commit") {
        sourceBytes = await readTaskArtifactGitCommitFile({
          scope: input.scope,
          sourceCommit: input.source.commit,
          sourceRelativePath,
        })
      } else {
        const sourcePath = path.resolve(input.scope.projectDirectory, ...sourceRelativePath.split("/"))
        if (!Filesystem.contains(input.scope.projectDirectory, sourcePath)) {
          throw new Error(`TaskArtifactStore project-file source is outside the Task project: ${sourceRelativePath}`)
        }
        await assertProjectFileAncestors({
          projectDirectory: input.scope.projectDirectory,
          sourceRelativePath,
        })
        const realSourcePath = await fs.realpath(sourcePath)
        if (!Filesystem.contains(realProjectRoot!, realSourcePath)) {
          throw new Error(
            `TaskArtifactStore project-file source resolves outside the Task project: ${sourceRelativePath}`,
          )
        }
        sourceBytes = await readRegularFile(
          sourcePath,
          `TaskArtifactStore project-file source ${sourceRelativePath}`,
        )
      }
      // The immutable ref keeps the authoritative project-relative identity.
      // Prefixing an ordinal here made a frozen Campaign resource set differ
      // from the exact paths it was required to attest.
      const resourcePath = sourceRelativePath
      const targetPath = path.join(stage.treeDirectories.resources!, ...resourcePath.split("/"))
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      await writeSyncedExclusiveFile(
        targetPath,
        sourceBytes,
        `TaskArtifactStore project-file stage ${resourcePath}`,
      )
      inventory.push({
        tree: "resources",
        path: resourcePath,
        media_type: file.mediaType,
      })
    }
    publication = await execution.publish(stage, {
      snapshot_kind: "catalog",
      idempotent: true,
      files: inventory,
    })
  } catch (cause) {
    primaryFailure = cause
  }
  let cleanupFailure: unknown
  try {
    await execution.close()
  } catch (cause) {
    cleanupFailure = cause
  }
  if (primaryFailure && cleanupFailure) {
    throw new AggregateError(
      [primaryFailure, cleanupFailure],
      "TaskArtifactStore project-file publication and cleanup both failed",
    )
  }
  if (primaryFailure) throw primaryFailure
  if (cleanupFailure) throw cleanupFailure
  if (!publication) {
    throw new Error("TaskArtifactStore project-file publication completed without a snapshot")
  }
  return publication
}

/** Publish one exact committed package subtree as a package-root resource set. */
export async function publishTaskArtifactGitCommitSubtree(input: {
  scope: TaskToolExecutionScope
  sourceCommit: string
  sourceRoot: string
}): Promise<TaskArtifactCommitSubtreePublication> {
  if (input.scope.owner.kind !== "projected-worker") {
    throw new Error("TaskArtifactStore committed subtree publication requires a projected worker owner")
  }
  const files = await committedSubtreeFiles(input)
  const execution = createTaskArtifactStoreExecution(input.scope)
  let publication: TaskArtifactPublication | undefined
  let primaryFailure: unknown
  try {
    const stage = await execution.stage({ trees: ["package"] })
    const inventory: TaskArtifactPublicationFile[] = []
    for (const file of files) {
      const bytes = await readTaskArtifactGitCommitFile({
        scope: input.scope,
        sourceCommit: input.sourceCommit,
        sourceRelativePath: file.sourcePath,
      })
      if (bytes.byteLength !== file.size) {
        throw new Error(
          `TaskArtifactStore committed subtree size mismatch for ${file.sourcePath}: expected ${file.size}, received ${bytes.byteLength}`,
        )
      }
      const target = path.join(stage.treeDirectories.package!, ...file.path.split("/"))
      await fs.mkdir(path.dirname(target), { recursive: true })
      await writeSyncedExclusiveFile(target, bytes, `TaskArtifactStore committed subtree stage ${file.path}`)
      inventory.push({ tree: "package", path: file.path, media_type: committedPackageMediaType(bytes) })
    }
    publication = await execution.publish(stage, {
      snapshot_kind: "catalog",
      idempotent: true,
      files: inventory,
    })
  } catch (cause) {
    primaryFailure = cause
  }
  let cleanupFailure: unknown
  try {
    await execution.close()
  } catch (cause) {
    cleanupFailure = cause
  }
  if (primaryFailure && cleanupFailure) {
    throw new AggregateError(
      [primaryFailure, cleanupFailure],
      "TaskArtifactStore committed subtree publication and cleanup both failed",
    )
  }
  if (primaryFailure) throw primaryFailure
  if (cleanupFailure) throw cleanupFailure
  if (!publication) throw new Error("TaskArtifactStore committed subtree publication completed without a snapshot")
  return Object.freeze({
    publication,
    resourceSet: TaskArtifactResourceSetLocatorSchema.parse({ snapshot: publication.snapshot, tree: "package" }),
  })
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
}
