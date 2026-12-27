import { isDeepStrictEqual } from "node:util"
import path from "node:path"
import fs from "node:fs/promises"
import { type ExecutionContext } from "./contracts"
import {
  type TaskArtifactStage,
  type TaskArtifactPublicationFile,
  type TaskArtifactPublication,
  TaskArtifactPublicationInventorySchema,
  compareTaskArtifactPathsByUTF8,
  TaskArtifactSnapshotManifestSchema,
  TaskArtifactSnapshotIdentitySchema,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactRef,
} from "@opencorvus-ai/plugin/task-artifact"
import {
  withTaskArtifactPublication,
  assertManagedDirectoryPath,
  assertTaskScope,
  taskArtifactSnapshotResourceRefs,
} from "./authority"
import { ArtifactSpace } from "@/artifact-space"
import { Database } from "@/storage/db"
import { Lock } from "@/util/lock"
import {
  catalogLockKey,
  exactStrings,
  stableTaskArtifactPublication,
  contentUUID,
  missing,
  removeExact,
  sha256,
  deepFreeze,
  syncRegularFile,
  writeSyncedExclusiveFile,
  syncDirectoryMetadata,
} from "./filesystem"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { inventoryTree, reservePublicationSequence } from "./snapshot-catalog"
import { artifactPackageRevision } from "@/session/runtime-contract"
import { ArtifactProducerSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { readRegularFile } from "./verified-window"
import { verifySnapshotAtRoot, verifyCommittedSnapshot } from "./verification"
import { commitSnapshotFiles } from "./commit"

export function publishOperations({ scope, stages, publications, owner, track }: ExecutionContext) {
  return {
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
      return track(() =>
        withTaskArtifactPublication([scope], async () => {
          const publicationLock = await Lock.write(catalogLockKey(scope))
          try {
            // Capsule RPC copies the handle. Only this execution can redeem its
            // opaque ID and the original immutable tree mapping, exactly once.
            const record = stages.get(handle?.id)
            if (!record || record.execution !== owner() || !isDeepStrictEqual(record.handle, handle)) {
              throw new Error("TaskArtifactStore: stage handle is foreign, stale, or already consumed")
            }
            stages.delete(record.handle.id)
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
                    const committed = await verifySnapshotAtRoot(scope, identity, finalRoot, () =>
                      assertTaskScope(scope),
                    )
                    await removeExact(record.root, "TaskArtifactStore idempotent retry stage")
                    const artifacts = taskArtifactSnapshotResourceRefs({
                      identity,
                      manifest: committed.manifest,
                      manifestBytes: existingManifestBytes,
                    })
                    publications.set(identity.snapshot_id, identity)
                    if (committed.manifest.snapshot_kind === "catalog") {
                      Database.transaction((db) => {
                        ArtifactSpace.syncTaskArtifactSnapshotInTransaction(db, {
                          taskID: scope.taskID,
                          snapshot: identity,
                          manifest: committed.manifest,
                          resources: artifacts,
                        })
                      })
                    }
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
              if (committed.manifest.snapshot_kind === "catalog") {
                Database.transaction((db) => {
                  ArtifactSpace.syncTaskArtifactSnapshotInTransaction(db, {
                    taskID: scope.taskID,
                    snapshot: identity,
                    manifest: committed.manifest,
                    resources: artifacts,
                  })
                })
              }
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
        }),
      )
    },
  }
}
