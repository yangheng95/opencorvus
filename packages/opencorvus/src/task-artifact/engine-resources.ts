import path from "node:path"
import fs from "node:fs/promises"
import { type ArtifactProducer } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  type TaskArtifactPublication,
  TaskArtifactRelativePathSchema,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactRef,
  TaskArtifactRefSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import { assertTaskArtifactReadAuthority, withTaskArtifactPublication, taskArtifactOwnership } from "./authority"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { joinAll, mapBounded } from "@/util/queue"
import { TASK_ARTIFACT_MAX_READ_BYTES, readRegularFile, BATCH_VERIFY_CONCURRENCY } from "./verified-window"
import { publishEngineResourceSnapshot } from "./commit"
import { type TaskArtifactReadAuthority } from "./contracts"
import { Lock } from "@/util/lock"
import { catalogLockKey, removeExact, syncDirectoryMetadata } from "./filesystem"
import { listCommittedSnapshotRecordsUnlocked } from "./snapshot-catalog"
import { Database, eq, and, sql } from "@/storage/db"
import { EngineTaskTable, EngineArtifactTable, EngineArtifactVersionTable } from "@/engine/engine.sql"
import { readTaskArtifactRef } from "./verification"

/**
 * Capture Host-produced files into one immutable target-owned resource
 * snapshot. The source files must already be inside this Task's runtime tree;
 * callers persist their Engine envelope only after this publication succeeds.
 */
export async function publishEngineArtifactResources(input: {
  projectID: string
  projectDirectory: string
  taskID: string
  signal?: AbortSignal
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
  const resources = await mapBounded(
    [...input.files.entries()], BATCH_VERIFY_CONCURRENCY, async ([index, file]) => {
      input.signal?.throwIfAborted()
      const sourcePath = path.resolve(file.sourcePath)
      if (!Filesystem.contains(taskRuntimeRoot, sourcePath)) {
        throw new Error(`Engine Artifact resource source is outside Task runtime: ${file.sourcePath}`)
      }
      const [realTaskRoot, realSourcePath] = await joinAll([fs.realpath(taskRuntimeRoot), fs.realpath(sourcePath)])
      if (!Filesystem.contains(realTaskRoot, realSourcePath)) {
        throw new Error(`Engine Artifact resource source resolves outside Task runtime: ${file.sourcePath}`)
      }
      return {
        path: `${String(index).padStart(4, "0")}/${TaskArtifactRelativePathSchema.parse(file.resourcePath)}`,
        mediaType: file.mediaType,
        bytes: await readRegularFile(sourcePath, "Engine Artifact resource source", undefined, input.signal, TASK_ARTIFACT_MAX_READ_BYTES),
      }
    },
  )
  return publishEngineResourceSnapshot({
    signal: input.signal,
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
    signal?: AbortSignal
  },
): Promise<boolean> {
  return withTaskArtifactPublication([input], () => discardUnreferencedSnapshot(input), input.signal)
}

async function discardUnreferencedSnapshot(
  input: TaskArtifactReadAuthority & { snapshot: TaskArtifactSnapshotIdentity; signal?: AbortSignal },
) {
  assertTaskArtifactReadAuthority(input)
  if (input.snapshot.project_id !== input.projectID || input.snapshot.task_id !== input.taskID) {
    throw new Error("Engine Artifact resource cleanup snapshot is outside Task authority")
  }
  const lock = await Lock.write(catalogLockKey(input))
  try {
    // The catalog lock is intentionally non-reentrant. Verify through the
    // unlocked catalog reader while this write lock owns the complete Task
    // snapshot namespace.
    const records = await listCommittedSnapshotRecordsUnlocked(input, undefined, input.signal)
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
    const root = ProjectRuntimePaths.taskArtifactSnapshotRoot(
      input.projectDirectory,
      input.taskID,
      input.snapshot.snapshot_id,
    )
    const taskRoot = ProjectRuntimePaths.taskArtifactRoot(input.projectDirectory, input.taskID)
    if ((await taskArtifactOwnership(taskRoot)) === "foreign" || (await taskArtifactOwnership(root)) !== "current")
      return false
    const referenced = Database.readSnapshot((db) => {
      const task = db
        .select({ project: EngineTaskTable.project_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, input.taskID))
        .get()
      if (task?.project !== input.projectID) return true
      for (const table of [EngineArtifactTable, EngineArtifactVersionTable]) {
        if (
          db
            .select({ task: table.task_id })
            .from(table)
            .where(
              and(
                eq(table.task_id, input.taskID),
                sql`exists (select 1 from json_each(${table.payload}, '$.resources')
            where json_extract(value, '$.snapshot.snapshot_id') = ${input.snapshot.snapshot_id})`,
              ),
            )
            .get()
        )
          return true
      }
      return false
    })
    if (referenced) return false
    input.signal?.throwIfAborted()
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
