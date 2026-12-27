import {
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactHost,
  type TaskArtifactStage,
  type TaskArtifactSnapshotManifest,
  type TaskArtifactPublicationFile,
  type TaskArtifactPublication,
  type TaskArtifactResourceSetLocator,
} from "@opencorvus-ai/plugin/task-artifact"
import { type TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"

/** A verified storage invariant was violated. Transport and worker faults remain operational. */
export class ArtifactIntegrityError extends Error {}

/** The requested committed snapshot directory does not exist in this Task's artifact store. */
export class TaskArtifactSnapshotNotFoundError extends Error {
  override readonly name = "TaskArtifactSnapshotNotFoundError"
}

/** A caller supplied a snapshot digest or resource reference that does not match an intact committed snapshot manifest. */
export class TaskArtifactLocatorMismatchError extends ArtifactIntegrityError {
  override readonly name = "TaskArtifactLocatorMismatchError"
}

export type SnapshotFile = Readonly<{
  path: string
  bytes: number
  sha256: string
}>

export type StageRecord = {
  handle: TaskArtifactStage
  execution: TaskArtifactStoreExecution
  snapshotID: string
  root: string
  trees: readonly string[]
}

export type MaterializationRecord = Readonly<{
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

export type TaskArtifactGitCommitMaterialization = Readonly<{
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

export type TaskArtifactProjectFile = Readonly<{
  path: string
  mediaType: string
}>

export type TaskArtifactCommitSubtreePublication = Readonly<{
  resourceSet: TaskArtifactResourceSetLocator
  publication: TaskArtifactPublication
}>

export type ExecutionContext = Readonly<{
  scope: TaskToolExecutionScope
  stages: Map<string, StageRecord>
  materializations: Map<string, MaterializationRecord>
  commitMaterializations: Set<string>
  publications: Map<string, TaskArtifactSnapshotIdentity>
  track: <T>(operation: () => Promise<T>) => Promise<T>
  owner: () => TaskArtifactStoreExecution
}>
