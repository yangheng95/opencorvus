import path from "node:path"
import fs from "node:fs/promises"
import { type ExecutionContext, type TaskArtifactGitCommitMaterialization } from "./contracts"
import {
  type TaskArtifactResourceSetLocator,
  type TaskArtifactRef,
  TaskArtifactResourceSetLocatorSchema,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactMaterialization,
  TaskArtifactSnapshotIdentitySchema,
  TaskArtifactTreeNameSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import { verifyCommittedSnapshot } from "./verification"
import { assertTaskScope, taskArtifactResourceSetRefs, assertManagedDirectoryPath } from "./authority"
import { deepFreeze, removeExact } from "./filesystem"
import { randomUUID } from "node:crypto"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { inventoryTree } from "./snapshot-catalog"
import { committedTreeFiles, readCommittedBlobs } from "./committed-tree"

export function materializationOperations({
  scope,
  materializations,
  commitMaterializations,
  track,
}: ExecutionContext) {
  return {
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
  }
}
