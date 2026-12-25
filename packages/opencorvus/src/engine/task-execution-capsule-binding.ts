import { eq } from "drizzle-orm"
import { realpathSync } from "node:fs"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Ownership } from "@/engine/ownership"
import { activeExecutionCapsuleRuntimeFact, ExecutionCapsuleRuntimeUnavailableError } from "@/execution-capsule/runtime"
import { executionCapsuleSourceTreeDigest } from "@/execution-capsule/tree-digest"
import { insertEngineArtifact } from "./artifact"
import { EngineArtifactTable } from "./engine.sql"
import { listRecoverableTaskIDs } from "./store"
import {
  TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
  TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
  TaskExecutionCapsuleBindingPayloadSchema,
  TaskNativeProcessBindingPayloadSchema,
  TaskProcessBindingPayloadSchema,
  type TaskProcessBindingPayload,
} from "./task-creation-facts"
export {
  configuredTaskProcessMode,
  readTaskProcessBinding,
  activeTaskExecutionCapsule,
  type ResolvedTaskProcessExecution,
  resolveTaskProcessExecution,
  assertTaskNetworkCapability,
} from "./task-process-execution"
export {
  TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
  TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
  TaskExecutionCapsuleBindingPayloadSchema,
  TaskNativeProcessBindingPayloadSchema,
  TaskProcessBindingPayloadSchema,
  type TaskExecutionCapsuleBindingPayload,
  type TaskProcessBindingPayload,
} from "./task-creation-facts"

function physicalTaskRoot(directory: string): string {
  return Filesystem.normalizePath(realpathSync.native(directory))
}

export async function prepareTaskProcessBinding(input: {
  mode: "native" | "capsule"
  taskID: string
  projectID: string
  rootDirectory: string
  primaryWorktreeDir?: string
  packageRevisionSHA256: string
  timeCreated: number
}): Promise<TaskProcessBindingPayload> {
  const logicalRoot = Filesystem.resolve(input.rootDirectory)
  const root = physicalTaskRoot(input.rootDirectory)
  // Keep the same lock order as execution checkpoints, including native Tasks.
  const initialDigest = () => ProcessSupervisor.withTaskCheckpointLease(input.taskID, () =>
    ProjectGitLock.withLease(
      { projectID: input.projectID, primaryWorktreeDir: input.primaryWorktreeDir ?? logicalRoot },
      () => executionCapsuleSourceTreeDigest(root),
    ),
  )
  if (input.mode === "native") {
    return TaskNativeProcessBindingPayloadSchema.parse({
      protocol: TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
      task_id: input.taskID,
      project_id: input.projectID,
      package_revision_sha256: input.packageRevisionSHA256,
      mode: "native",
      logical_workspace_root: logicalRoot,
      workspace_root: root,
      initial_tree_sha256: await initialDigest(),
      time_created: input.timeCreated,
    })
  }
  const runtime = await activeExecutionCapsuleRuntimeFact()
  if (!runtime) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Task ${input.taskID} requires the configured Capsule deployment runtime`,
    )
  }
  if (!Filesystem.contains(runtime.outerVisibleRoot, root)) {
    throw new Error(`Task ${input.taskID} Capsule root ${root} is outside ${runtime.outerVisibleRoot}`)
  }
  return TaskExecutionCapsuleBindingPayloadSchema.parse({
    protocol: TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
    task_id: input.taskID,
    project_id: input.projectID,
    package_revision_sha256: input.packageRevisionSHA256,
    runtime_descriptor_sha256: runtime.descriptorSHA256,
    runtime_identity_sha256: runtime.runtimeIdentitySHA256,
    logical_workspace_root: logicalRoot,
    workspace: {
      root,
      initial_tree_sha256: await initialDigest(),
      access: "read_write",
    },
    network: runtime.network,
    resources: runtime.resources,
    time_created: input.timeCreated,
  })
}

export function insertTaskProcessBinding(input: {
  db: Database.TxOrDb
  payload: TaskProcessBindingPayload
}) {
  const payload = TaskProcessBindingPayloadSchema.parse(input.payload)
  insertEngineArtifact(input.db, {
    taskID: payload.task_id,
    kind: "task_execution_capsule_binding",
    label: "Task process authority binding",
    payload,
    timeCreated: payload.time_created,
    timeUpdated: payload.time_created,
  })
}

export function assertTaskProcessBindingCreation(input: {
  payload: TaskProcessBindingPayload
  taskID: string
  projectID: string
  rootDirectory: string
  primaryWorktreeDir?: string
  packageRevisionSHA256: string
  timeCreated: number
}): void {
  const payload = TaskProcessBindingPayloadSchema.parse(input.payload)
  const root = payload.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ? payload.workspace_root : payload.workspace.root
  if (
    payload.task_id !== input.taskID ||
    payload.project_id !== input.projectID ||
    payload.package_revision_sha256 !== input.packageRevisionSHA256 ||
    payload.time_created !== input.timeCreated ||
    payload.logical_workspace_root !== Filesystem.resolve(input.rootDirectory) ||
    physicalTaskRoot(root) !== physicalTaskRoot(input.rootDirectory)
  ) {
    throw new Error(`Task ${input.taskID} process binding conflicts with its creation transaction`)
  }
}

/** Durable physical-directory authority across dispatch recovery and prompt
 *  handoff gaps. A Task process binding is immutable for the Task lifetime. */
export function activeTaskProcessBindingRoots(input: {
  projectID: string
  diagnosticRoot: string
}): Array<{ taskID: string; directory: string }> {
  const roots: Array<{ taskID: string; directory: string }> = []
  const activeTaskIDs = new Set(listRecoverableTaskIDs({ projectID: input.projectID }))
  const { rows } = Database.use((db) => ({
    rows: db
      .select({ payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.kind, "task_execution_capsule_binding"))
      .all(),
  }))
  for (const row of rows) {
    const parsed = TaskProcessBindingPayloadSchema.safeParse(row.payload)
    if (!parsed.success) {
      throw Ownership.observationFailure({
        operation: "read-process-binding-authority",
        code: "INVALID_AUTHORITY",
        scope: "worktree-ownership",
        diagnosticPath: input.diagnosticRoot,
        cause: parsed.error,
        message: "Worktree ownership authority is invalid",
      })
    }
    const binding = parsed.data
    if (binding.project_id !== input.projectID || !activeTaskIDs.has(binding.task_id)) continue
    const root =
      binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ? binding.workspace_root : binding.workspace.root
    roots.push({ taskID: binding.task_id, directory: root })
  }
  return roots
}
