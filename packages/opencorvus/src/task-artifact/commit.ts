import path from "node:path"
import fs from "node:fs/promises"
import { type TaskArtifactReadAuthority } from "./contracts"
import {
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactPublication,
  TaskArtifactRelativePathSchema,
  compareTaskArtifactPathsByUTF8,
  TaskArtifactSnapshotManifestSchema,
  TaskArtifactSnapshotIdentitySchema,
  type TaskArtifactRef,
} from "@opencorvus-ai/plugin/task-artifact"
import { verifySnapshotAtRoot, verifyCommittedSnapshot } from "./verification"
import {
  assertManagedDirectoryPath,
  writeOwner,
  withTaskArtifactPublication,
  ensureArtifactRoot,
  assertTaskArtifactReadAuthority,
} from "./authority"
import { Filesystem } from "@/util/filesystem"
import {
  syncDirectoryMetadata,
  removeExact,
  catalogLockKey,
  sha256,
  writeSyncedExclusiveFile,
  deepFreeze,
} from "./filesystem"
import { type ArtifactProducer } from "@opencorvus-ai/plugin/artifact-catalog"
import { Lock } from "@/util/lock"
import { randomUUID } from "node:crypto"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { reservePublicationSequence } from "./snapshot-catalog"

export async function commitSnapshotFiles(input: {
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

type EngineResourceFile = Readonly<{
  path: string
  mediaType: string
  bytes: Uint8Array
}>

export async function publishEngineResourceSnapshot(input: {
  targetProjectID: string
  targetProjectDirectory: string
  targetTaskID: string
  signal?: AbortSignal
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
          input.signal,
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
  }, input.signal)
}
