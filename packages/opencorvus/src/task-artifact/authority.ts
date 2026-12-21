import path from "node:path"
import fs from "node:fs/promises"
import { type TaskArtifactSnapshotRecord, type TaskArtifactReadAuthority } from "./contracts"
import {
  type TaskArtifactRef,
  TaskArtifactRefSchema,
  type TaskArtifactResourceSetLocator,
} from "@opencorvus-ai/plugin/task-artifact"
import { AsyncLocalStorage } from "node:async_hooks"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { withProcessLock, CROSS_PROCESS_LOCK_RETRY } from "@/util/process-lock"
import { writeSyncedExclusiveFile, syncDirectoryMetadata, missing, canonicalDirectory } from "./filesystem"
import { Database } from "@/storage/db"
import { requireTaskOwnerBinding } from "@/engine/store"
import { taskRootDirectory } from "@/engine/task-directory"
import { type TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"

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

export function taskArtifactResourceSetRefs(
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

type PublicationTarget = Pick<TaskArtifactReadAuthority, "projectDirectory" | "taskID">
const publicationContext = new AsyncLocalStorage<ReadonlyMap<string, { held: boolean }>>()

// The outer publisher retains ownership through the synchronous Engine receipt.
// Nested store calls share that lease, but detached work cannot reuse a released lease.
export async function withTaskArtifactPublication<T>(
  targets: readonly PublicationTarget[],
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const keys = new Set<string>()
  for (const target of targets) {
    signal?.throwIfAborted()
    // A lock next to a Task can itself be a valid Task ID and disappear during an ownership scan.
    const lock = ProjectRuntimePaths.taskArtifactPublicationLockTarget(target.projectDirectory, target.taskID)
    const lockRoot = path.dirname(lock)
    for (const directory of [ProjectRuntimePaths.taskCollectionRoot(target.projectDirectory), lockRoot]) {
      await assertManagedDirectoryPath({
        projectDirectory: target.projectDirectory,
        target: directory,
        create: true,
        context: "TaskArtifact publication",
      })
    }
    keys.add(Filesystem.normalizeForCompare(path.join(await fs.realpath(lockRoot), path.basename(lock))))
  }
  const sorted = [...keys].sort()
  async function acquire(index: number): Promise<T> {
    signal?.throwIfAborted()
    const key = sorted[index]
    if (key === undefined) return run()
    const owners = publicationContext.getStore()
    if (owners?.get(key)?.held) return acquire(index + 1)
    return withProcessLock(
      key,
      {
        realpath: false,
        retries: CROSS_PROCESS_LOCK_RETRY,
        signal,
      },
      async () => {
        const lease = { held: true }
        try {
          return await publicationContext.run(new Map(owners).set(key, lease), () => acquire(index + 1))
        } finally {
          lease.held = false
        }
      },
    )
  }
  return acquire(0)
}

export const ownerFile = ".database-owner"

export async function writeOwner(directory: string) {
  await writeSyncedExclusiveFile(
    path.join(directory, ownerFile),
    Buffer.from(Database.Identity()),
    "TaskArtifact owner",
  )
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

export async function ensureArtifactRoot(target: PublicationTarget) {
  const root = ProjectRuntimePaths.taskArtifactRoot(target.projectDirectory, target.taskID)
  await assertManagedDirectoryPath({
    projectDirectory: target.projectDirectory,
    target: path.dirname(root),
    create: true,
    context: "TaskArtifact owner",
  })
  try {
    await fs.mkdir(root)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause
    await assertManagedDirectoryPath({
      projectDirectory: target.projectDirectory,
      target: root,
      create: false,
      context: "TaskArtifact owner",
    })
    if ((await taskArtifactOwnership(root)) === "foreign")
      throw new Error("TaskArtifact root belongs to another database")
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
  const info = await fs.lstat(directory).catch((cause) => {
    if (missing(cause)) return undefined
    throw cause
  })
  if (!info) return true
  if (info.isSymbolicLink() || !info.isDirectory()) return false
  const owner = Database.Identity()
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      (await readOwner(path.join(directory, entry.name))) !== owner
    ) {
      return false
    }
  }
  return true
}

export function assertTaskArtifactReadAuthority(scope: TaskArtifactReadAuthority): void {
  const projectDirectory = Database.readSnapshot(() => {
    const task = requireTaskOwnerBinding(scope.taskID)
    if (task.project_id !== scope.projectID) throw new Error("TaskArtifactStore: Task project ownership changed")
    return taskRootDirectory(task)
  })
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
export function assertTaskScope(scope: TaskToolExecutionScope): void {
  assertTaskArtifactReadAuthority(scope)
  if (
    canonicalDirectory(ProjectRuntimePaths.taskRoot(scope.projectDirectory, scope.taskID)) !==
    canonicalDirectory(scope.taskRuntimeDirectory)
  ) {
    throw new Error("TaskArtifactStore: Task runtime root changed")
  }
}

export async function assertManagedDirectoryPath(input: {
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
