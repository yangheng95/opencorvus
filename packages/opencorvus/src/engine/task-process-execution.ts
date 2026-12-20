import { and, eq } from "drizzle-orm"
import { realpath } from "node:fs/promises"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { TASK_PROCESS_MODE_ENV } from "@/runtime/task-process-deployment"
import {
  activeExecutionCapsuleRuntimeFact,
  ExecutionCapsuleRuntimeUnavailableError,
  type TaskExecutionCapsuleRequest,
} from "@/execution-capsule/runtime"
import { EngineArtifactTable } from "./engine.sql"
import {
  TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
  TaskProcessBindingPayloadSchema,
  type TaskExecutionCapsuleBindingPayload,
  type TaskProcessBindingPayload,
} from "./task-creation-facts"

export function configuredTaskProcessMode(): "native" | "capsule" {
  const mode = process.env[TASK_PROCESS_MODE_ENV]
  if (mode === "native" || mode === "capsule") return mode
  throw new ExecutionCapsuleRuntimeUnavailableError(
    `${TASK_PROCESS_MODE_ENV} must explicitly declare native or capsule Task execution`,
  )
}

export function readTaskProcessBinding(taskID: string): TaskProcessBindingPayload {
  const rows = Database.use((db) =>
    db
      .select({ payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, "task_execution_capsule_binding"),
        ),
      )
      .all(),
  )
  if (rows.length !== 1) throw new Error(`Task ${taskID} has ${rows.length} process authority bindings`)
  return TaskProcessBindingPayloadSchema.parse(rows[0]!.payload)
}

async function assertCurrentRuntimeBinding(binding: TaskExecutionCapsuleBindingPayload) {
  const runtime = await activeExecutionCapsuleRuntimeFact()
  if (!runtime) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Task ${binding.task_id} Execution Capsule runtime descriptor is unavailable`,
    )
  }
  if (
    binding.runtime_descriptor_sha256 !== runtime.descriptorSHA256 ||
    binding.runtime_identity_sha256 !== runtime.runtimeIdentitySHA256 ||
    binding.network !== runtime.network ||
    JSON.stringify(binding.resources) !== JSON.stringify(runtime.resources)
  ) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Task ${binding.task_id} Execution Capsule binding does not match the active runtime`,
    )
  }
}

export async function activeTaskExecutionCapsule(input: {
  taskID: string
  cwd: string
}): Promise<TaskExecutionCapsuleRequest | undefined> {
  const processBinding = readTaskProcessBinding(input.taskID)
  const deploymentMode = configuredTaskProcessMode()
  const descriptorActive = Boolean(process.env.OPENCORVUS_EXECUTION_CAPSULE_DESCRIPTOR?.trim())
  if (processBinding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL) {
    if (deploymentMode !== "native" || descriptorActive) {
      throw new ExecutionCapsuleRuntimeUnavailableError(
        `Task ${input.taskID} native process binding cannot run under an active Capsule descriptor`,
      )
    }
    return undefined
  }
  if (deploymentMode !== "capsule" || !descriptorActive) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Task ${input.taskID} Execution Capsule runtime descriptor is unavailable`,
    )
  }
  const binding = processBinding
  await assertCurrentRuntimeBinding(binding)
  return Object.freeze({
    taskID: input.taskID,
    root: binding.workspace.root,
    cwd: input.cwd,
    network: binding.network,
  })
}

export type ResolvedTaskProcessExecution =
  | Readonly<{ kind: "task_native"; taskID: string; cwd: string }>
  | Readonly<{ kind: "task_capsule"; capsule: TaskExecutionCapsuleRequest }>

export async function resolveTaskProcessExecution(input: {
  taskID: string
  cwd: string
}): Promise<ResolvedTaskProcessExecution> {
  const binding = readTaskProcessBinding(input.taskID)
  const deploymentMode = configuredTaskProcessMode()
  const descriptorActive = Boolean(process.env.OPENCORVUS_EXECUTION_CAPSULE_DESCRIPTOR?.trim())
  if (binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL) {
    if (deploymentMode !== "native" || descriptorActive) {
      throw new ExecutionCapsuleRuntimeUnavailableError(
        `Task ${input.taskID} native process binding cannot run under an active Capsule descriptor`,
      )
    }
    const boundRoot = Filesystem.normalizePath(await realpath(binding.workspace_root))
    const cwd = Filesystem.normalizePath(await realpath(input.cwd))
    if (!Filesystem.contains(boundRoot, cwd)) {
      throw new ExecutionCapsuleRuntimeUnavailableError(
        `Task ${input.taskID} process cwd ${cwd} is outside immutable native root ${boundRoot}`,
      )
    }
    return Object.freeze({ kind: "task_native", taskID: input.taskID, cwd })
  }
  const capsule = await activeTaskExecutionCapsule(input)
  if (!capsule) {
    throw new ExecutionCapsuleRuntimeUnavailableError(`Task ${input.taskID} Execution Capsule resolution failed`)
  }
  return Object.freeze({ kind: "task_capsule", capsule })
}

export function assertTaskNetworkCapability(input: { taskID: string; capability: string }): void {
  const binding = readTaskProcessBinding(input.taskID)
  if (binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL) return
  if (binding.network === "none") {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Task ${input.taskID} Capsule network capability is none; ${input.capability} is unavailable`,
    )
  }
}
