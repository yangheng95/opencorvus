import { ArtifactIntegrityError } from "./contracts"
import { ZodError } from "zod"
import { Identifier } from "@/id/id"
import { EngineArtifactEnvelopeSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import type { TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {
  EngineArtifactTable,
  EngineArtifactVersionTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { taskDeletionCondition, taskNotDeleted } from "@/engine/task-scope"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { and, Database, eq, gt, sql } from "@/storage/db"
import {
  discardEngineArtifactResources,
  taskArtifactOwnership,
  ownsTaskArtifactSnapshots,
  withTaskArtifactPublication,
  verifyTaskArtifactRefsWithSnapshotCatalog,
} from "@/task-artifact/store"
import { Filesystem } from "@/util/filesystem"

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
}

type RecoveryInput = { projectID: string; projectDirectory: string; signal?: AbortSignal }
type RecoveryFailure = Readonly<{
  taskID?: string
  status: "corrupt" | "operational_failure" | "cleanup_incomplete"
  error: Readonly<{ name: string; message: string; cause: string | null }>
}>

// Cancellation propagates the caller's exact reason. It is never a Task fault.
export type TaskArtifactBootstrapRecoveryReport =
  | Readonly<{ status: "completed"; removed: readonly string[] }>
  | Readonly<{ status: RecoveryFailure["status"]; failures: readonly RecoveryFailure[]; removed: readonly string[] }>

function describeRecoveryError(error: unknown, taskID?: string, cleanup = false): RecoveryFailure {
  const normalized = error instanceof Error ? error : new Error(String(error))
  const directCause = normalized.cause
  return Object.freeze({
    taskID,
    status: cleanup ? "cleanup_incomplete" :
      error instanceof ArtifactIntegrityError || error instanceof ZodError ? "corrupt" : "operational_failure",
    error: Object.freeze({
      name: normalized.name,
      message: normalized.message,
      cause:
        directCause === undefined
          ? null
          : directCause instanceof Error
            ? `${directCause.name}: ${directCause.message}`
            : String(directCause),
    }),
  })
}

/**
 * Project initialization owns availability, not Artifact repair. Run the
 * strict retention primitive once and preserve any integrity failure as a
 * structured report. Exact Artifact/resource consumers still use the strict
 * store and receive the original verification error; this boundary never
 * retries, substitutes bytes, or starts a second cleanup path.
 */
export async function recoverTaskArtifactsDuringBootstrap(input: RecoveryInput): Promise<TaskArtifactBootstrapRecoveryReport> {
  const failures: RecoveryFailure[] = []
  const removed: string[] = []
  try {
    await sweepTaskArtifacts(input, removed, failure => failures.push(failure))
  } catch (error) {
    input.signal?.throwIfAborted()
    failures.push(describeRecoveryError(error))
  }
  input.signal?.throwIfAborted()
  if (failures.length) return { status: failures[0]!.status, removed, failures }
  return { status: "completed", removed }
}

export async function removeUnreferencedTaskArtifactRoots(input: RecoveryInput): Promise<readonly string[]> {
  const removed: string[] = []
  await sweepTaskArtifacts(input, removed)
  return removed
}

// Discovery is only a candidate list. Recheck each owning database under
// the Task publication lease before reclaiming an unreachable subtree.
async function sweepTaskArtifacts(input: RecoveryInput, removed: string[], onFailure?: (issue: RecoveryFailure) => void) {
  input.signal?.throwIfAborted()
  const tasksRoot = ProjectRuntimePaths.taskCollectionRoot(input.projectDirectory)
  let taskEntries: import("node:fs").Dirent[]
  try {
    taskEntries = await fs.readdir(tasksRoot, { withFileTypes: true })
  } catch (cause) {
    if (missing(cause)) {
      taskEntries = []
    } else {
      throw cause
    }
  }
  const candidates = new Set(taskEntries.flatMap(entry =>
    entry.isDirectory() && !entry.isSymbolicLink() && Identifier.schema("task").safeParse(entry.name).success
      ? [entry.name] : [],
  ))
  const unresolved = new Set<string>()
  // Missing directories still require integrity verification if a receipt names them.
  Database.readSnapshot(db => {
    for (const table of [EngineArtifactTable, EngineArtifactVersionTable]) {
      const rows = db.selectDistinct({ id: table.task_id }).from(table)
        .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, table.task_id))
        .where(and(eq(EngineTaskTable.project_id, input.projectID), gt(table.catalog_resource_count, 0), taskNotDeleted)).all()
      for (const row of rows) {
        if (unresolved.has(row.id)) continue
        try {
          const directory = taskPrimaryProjectRoot(row.id, { activeProjectID: input.projectID })
          if (Filesystem.normalizeForCompare(directory) === Filesystem.normalizeForCompare(input.projectDirectory)) {
            candidates.add(row.id)
          }
        } catch (error) {
          if (!onFailure) throw error
          onFailure(describeRecoveryError(error, row.id))
          unresolved.add(row.id)
          candidates.delete(row.id)
        }
      }
    }
  })
  for (const taskID of candidates) {
    input.signal?.throwIfAborted()
    let cleanup = false
    try {
      const target = ProjectRuntimePaths.taskArtifactRoot(input.projectDirectory, taskID)
      await withTaskArtifactPublication([{ projectDirectory: input.projectDirectory, taskID }], async () => {
        input.signal?.throwIfAborted()
        const parent = await fs.lstat(path.dirname(target)).catch(cause => {
          if (missing(cause)) return undefined
          throw cause
        })
        if (parent && (!parent.isDirectory() || parent.isSymbolicLink())) {
          throw new ArtifactIntegrityError("TaskArtifact recovery parent is not a real directory: " + path.dirname(target))
        }
        const info = await fs.lstat(target).catch(cause => {
          if (missing(cause)) return undefined
          throw cause
        })
        if (info && (!info.isDirectory() || info.isSymbolicLink())) {
          throw new ArtifactIntegrityError(`TaskArtifact recovery target is not a real directory: ${target}`)
        }
        const owner = info ? await taskArtifactOwnership(target) : "unmarked"
        if (owner === "foreign") return
        const row = Database.use(db => db.select({
          project: EngineTaskTable.project_id,
          deleted: sql<number>`EXISTS (SELECT 1 FROM ${ProtocolEventTable} WHERE ${taskDeletionCondition(taskID)})`,
        }).from(EngineTaskTable)
          .where(eq(EngineTaskTable.id, taskID)).get())
        if (row === undefined && owner === "current" && await ownsTaskArtifactSnapshots(target)) {
          if (await taskArtifactOwnership(target) !== "current") return
          const stillUnreferenced = Database.readSnapshot(db =>
            !db.select({ id: EngineTaskTable.id }).from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get() &&
            [EngineArtifactTable, EngineArtifactVersionTable].every(table =>
              !db.select({ id: table.task_id }).from(table).where(eq(table.task_id, taskID)).get(),
            ),
          )
          if (!stillUnreferenced) return
          input.signal?.throwIfAborted()
          cleanup = true
          await fs.rm(target, { recursive: true, force: false })
          removed.push(target)
          return
        }
        if (row?.project !== input.projectID || Boolean(row.deleted)) return
        const projectDirectory = taskPrimaryProjectRoot(taskID, { activeProjectID: input.projectID })
        if (Filesystem.normalizeForCompare(projectDirectory) !== Filesystem.normalizeForCompare(input.projectDirectory)) return

        const envelopeRows = Database.readSnapshot((db) => [
          ...db
            .select({
              id: EngineArtifactTable.id,
              revision: EngineArtifactTable.catalog_revision,
              rawPayload: sql<Uint8Array>`CAST(COALESCE(${EngineArtifactTable.payload}, 'null') AS BLOB)`,
              payloadSHA256: EngineArtifactTable.payload_sha256,
            })
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, taskID),
                gt(EngineArtifactTable.catalog_resource_count, 0),
              ),
            )
            .all(),
          ...db
            .select({
              id: EngineArtifactVersionTable.artifact_id,
              revision: EngineArtifactVersionTable.catalog_revision,
              rawPayload: sql<Uint8Array>`CAST(COALESCE(${EngineArtifactVersionTable.payload}, 'null') AS BLOB)`,
              payloadSHA256: EngineArtifactVersionTable.payload_sha256,
            })
            .from(EngineArtifactVersionTable)
            .where(
              and(
                eq(EngineArtifactVersionTable.task_id, taskID),
                gt(EngineArtifactVersionTable.catalog_resource_count, 0),
              ),
            )
            .all(),
        ])
        const authority = {
          projectID: input.projectID,
          projectDirectory,
          taskID,
        }
        const referencedSnapshots = new Map<string, string>()
        const referencedResources = new Map<
          string,
          {
            artifactID: string
            resource: TaskArtifactRef
          }
        >()
        for (const row of envelopeRows) {
          if (createHash("sha256").update(row.rawPayload).digest("hex") !== row.payloadSHA256) {
            throw new ArtifactIntegrityError(
              `TaskArtifact recovery found corrupt Engine Artifact payload identity: ${row.id}@${row.revision}`,
            )
          }
          let decoded: unknown
          try {
            decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(row.rawPayload))
          } catch (cause) {
            throw new ArtifactIntegrityError(
              `TaskArtifact recovery found invalid Engine Artifact envelope bytes: ${row.id}@${row.revision}`,
              { cause },
            )
          }
          const envelope = EngineArtifactEnvelopeSchema.parse(decoded)
          for (const resource of envelope.resources) {
            if (resource.snapshot.project_id !== input.projectID || resource.snapshot.task_id !== taskID) {
              throw new ArtifactIntegrityError(
                `TaskArtifact recovery found a non-target-owned resource in Engine Artifact ${row.id}@${row.revision}`,
              )
            }
            const identity = JSON.stringify(resource.snapshot)
            const previous = referencedSnapshots.get(resource.snapshot.snapshot_id)
            if (previous && previous !== identity) {
              throw new ArtifactIntegrityError(
                `TaskArtifact recovery found conflicting identities for snapshot ${resource.snapshot.snapshot_id}`,
              )
            }
            referencedSnapshots.set(resource.snapshot.snapshot_id, identity)
            referencedResources.set(JSON.stringify(resource), {
              artifactID: `${row.id}@${row.revision}`,
              resource,
            })
          }
        }
        const { records, firstFailure } = await verifyTaskArtifactRefsWithSnapshotCatalog(
          authority,
          [...referencedResources.values()],
          (entry) => entry.resource,
          input.signal,
        )
        input.signal?.throwIfAborted()
        if (firstFailure) {
          const { artifactID, resource } = firstFailure.item
          const cause = firstFailure.error
          const Failure = cause instanceof ArtifactIntegrityError || cause instanceof ZodError || missing(cause)
            ? ArtifactIntegrityError : Error
          throw new Failure(
            `TaskArtifact recovery found an invalid resource reference in Engine Artifact ${artifactID}: ${resource.tree}/${resource.path}`,
            { cause: firstFailure.error },
          )
        }
        const committedSnapshotIDs = new Set(records.map((record) => record.identity.snapshot_id))
        for (const [snapshotID] of referencedSnapshots) {
          if (!committedSnapshotIDs.has(snapshotID)) {
            throw new ArtifactIntegrityError(`TaskArtifact recovery found a missing referenced snapshot: ${snapshotID}`)
          }
        }
        for (const record of records) {
          input.signal?.throwIfAborted()
          const referencedIdentity = referencedSnapshots.get(record.identity.snapshot_id)
          if (referencedIdentity && referencedIdentity !== JSON.stringify(record.identity)) {
            throw new ArtifactIntegrityError(
              `TaskArtifact recovery found a stale referenced snapshot identity: ${record.identity.snapshot_id}`,
            )
          }
          if (record.manifest.snapshot_kind !== "engine_resource" || referencedIdentity) continue
          cleanup = true
          const discarded = await discardEngineArtifactResources({ ...authority, snapshot: record.identity, signal: input.signal })
          cleanup = false
          if (discarded) removed.push(ProjectRuntimePaths.taskArtifactSnapshotRoot(projectDirectory, taskID, record.identity.snapshot_id))
        }
      }, input.signal)
    } catch (error) {
      input.signal?.throwIfAborted()
      if (!onFailure) throw error
      onFailure(describeRecoveryError(error, taskID, cleanup))
    }
  }
  return Object.freeze(removed.sort((left, right) => Buffer.from(left).compare(Buffer.from(right))))
}
