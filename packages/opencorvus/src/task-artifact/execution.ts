import fs from "node:fs/promises"
import path from "node:path"
import { type TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"
import {
  type TaskArtifactStoreExecution,
  type StageRecord,
  type MaterializationRecord,
  type ExecutionContext,
  type TaskArtifactProjectFile,
  type TaskArtifactCommitSubtreePublication,
} from "./contracts"
import {
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactPublication,
  type TaskArtifactPublicationFile,
  compareTaskArtifactPathsByUTF8,
  TaskArtifactResourceSetLocatorSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import { assertTaskScope } from "./authority"
import { stageOperations } from "./stage"
import { publishOperations } from "./publish"
import { materializationOperations } from "./materialization"
import { readOperations } from "./execution-io"
import { verifyCommittedSnapshot } from "./verification"
import {
  removeExact,
  assertProjectFileAncestors,
  writeSyncedExclusiveFile,
  committedPackageMediaType,
} from "./filesystem"
import { ProjectRelativePathSchema } from "@opencorvus-ai/plugin/project-path"
import { readTaskArtifactGitCommitFile, committedSubtreeFiles } from "./committed-tree"
import { Filesystem } from "@/util/filesystem"
import { TASK_ARTIFACT_MAX_READ_BYTES, readRegularFile } from "./verified-window"

export function createTaskArtifactStoreExecution(scope: TaskToolExecutionScope): TaskArtifactStoreExecution {
  const stages = new Map<string, StageRecord>()
  const materializations = new Map<string, MaterializationRecord>()
  const commitMaterializations = new Set<string>()
  const publications = new Map<string, TaskArtifactSnapshotIdentity>()
  const operations = new Set<Promise<unknown>>()
  let active = true
  const requireActive = () => {
    if (!active) throw new Error("TaskArtifactStore: execution is closed")
    assertTaskScope(scope)
  }
  const track = <T,>(operation: () => Promise<T>): Promise<T> => {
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

  const context: ExecutionContext = {
    scope,
    stages,
    materializations,
    commitMaterializations,
    publications,
    track,
    owner: () => result,
  }
  const execution = {
    ...stageOperations(context),
    ...publishOperations(context),
    ...materializationOperations(context),
    ...readOperations(context),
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
      const cleanup = [...[...stages.values()].map((stage) => stage.root), ...materializations.keys(), ...commitMaterializations]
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
  source: Readonly<{ kind: "merged_primary_commit"; commit: string }> | Readonly<{ kind: "current_task_project" }>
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
        sourceBytes = await readRegularFile(sourcePath, `TaskArtifactStore project-file source ${sourceRelativePath}`, undefined, undefined, TASK_ARTIFACT_MAX_READ_BYTES)
      }
      // The immutable ref keeps the authoritative project-relative identity.
      // Prefixing an ordinal here made a frozen Campaign resource set differ
      // from the exact paths it was required to attest.
      const resourcePath = sourceRelativePath
      const targetPath = path.join(stage.treeDirectories.resources!, ...resourcePath.split("/"))
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      await writeSyncedExclusiveFile(targetPath, sourceBytes, `TaskArtifactStore project-file stage ${resourcePath}`)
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
