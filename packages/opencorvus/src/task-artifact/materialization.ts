import path from "node:path"
import fs from "node:fs/promises"
import {
  ArtifactIntegrityError,
  type ExecutionContext,
  type TaskArtifactGitCommitMaterialization,
  type TaskArtifactReadAuthority,
} from "./contracts"
import {
  type TaskArtifactResourceSetLocator,
  type TaskArtifactRef,
  TaskArtifactResourceSetLocatorSchema,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactMaterialization,
  TaskArtifactSnapshotIdentitySchema,
  TaskArtifactTreeNameSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import { readTaskArtifactContent, verifyCommittedSnapshot } from "./verification"
import { sameFileIdentity, verifyRegularFileDigest } from "./file-digest"
import { Filesystem } from "@/util/filesystem"
import { assertTaskScope, taskArtifactResourceSetRefs, assertManagedDirectoryPath } from "./authority"
import { deepFreeze, removeExact } from "./filesystem"
import { randomUUID } from "node:crypto"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { inventoryTree } from "./snapshot-catalog"
import { committedTreeFiles, readCommittedBlobs } from "./committed-tree"

export function materializedArtifactFilename(sha256: string, artifactPath: string): string {
  // The physical component is ASCII. Keep the immutable identity and reserve the extension first.
  const name = path.basename(artifactPath).replaceAll(/[^A-Za-z0-9._-]/gu, "_")
  const prefix = `${sha256}-`
  const budget = 255 - Buffer.byteLength(prefix)
  const { name: stem, ext } = path.parse(name)
  const extension = ext.length < budget ? ext : ""
  return prefix + stem.slice(0, budget - extension.length) + extension
}

export async function materializeTaskArtifactResource(input: TaskArtifactReadAuthority & { ref: TaskArtifactRef }) {
  const { bytes, sha256 } = await readTaskArtifactContent(input)
  const directory = ProjectRuntimePaths.taskArtifactReadMaterializationRoot(input.projectDirectory, input.taskID)
  const managed = { projectDirectory: input.projectDirectory, target: directory, context: "artifact_read materialization" }
  await assertManagedDirectoryPath({ ...managed, create: true })
  const target = path.join(directory, materializedArtifactFilename(sha256, input.ref.path))
  const stage = path.join(directory, `.${sha256}-${randomUUID()}.tmp`)
  const handle = await fs.open(stage, "wx", 0o600)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.chmod(0o444)
    } finally {
      await handle.close()
    }
    await assertManagedDirectoryPath({ ...managed, create: false })
    try {
      await Filesystem.renameNoReplace(stage, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  } finally {
    await fs.rm(stage, { force: true })
  }

  // A concurrent publisher may have won. Verify the winner before repairing permissions.
  const identity = await fs.lstat(target, { bigint: true })
  try {
    await verifyRegularFileDigest(target, bytes.byteLength, sha256, managed.context)
  } catch (cause) {
    if (!(cause instanceof ArtifactIntegrityError)) throw cause
    throw new Error("artifact_read materialized cache path does not match the immutable locator", { cause })
  }
  if ((identity.mode & 0o777n) !== 0o444n) {
    const existing = await fs.open(target, "r")
    try {
      const current = await existing.stat({ bigint: true })
      if (!current.isFile() || current.nlink !== 1n || !sameFileIdentity(identity, current))
        throw new ArtifactIntegrityError("artifact_read materialized cache file changed before chmod")
      await existing.chmod(0o444)
    } finally {
      await existing.close()
    }
  }
  await assertManagedDirectoryPath({ ...managed, create: false })
  return { path: target, bytes: bytes.byteLength, sha256 }
}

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
