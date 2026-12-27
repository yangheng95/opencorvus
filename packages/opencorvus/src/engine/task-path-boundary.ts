import path from "node:path"
import { realpath } from "node:fs/promises"
import { Filesystem } from "@/util/filesystem"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { readTaskProcessBinding, TASK_NATIVE_PROCESS_BINDING_PROTOCOL } from "@/engine/task-execution-capsule-binding"

export class TaskProcessBoundaryError extends Error {
  override readonly name = "TaskProcessBoundaryError"
  readonly code = "TASK_PROCESS_BOUNDARY_VIOLATION" as const
}

export function assertResolvedTaskPathInWorkspace(input: {
  taskID: string
  candidate: string
  root: string
}) {
  if (Filesystem.contains(input.root, input.candidate)) return
  throw new TaskProcessBoundaryError(
    `Task ${input.taskID} file target ${input.candidate} is outside exact process root ${input.root}`,
  )
}

function isMissingPathError(error: unknown): error is NodeJS.ErrnoException {
  const code = error instanceof Error && "code" in error ? error.code : undefined
  return code === "ENOENT" || code === "ENOTDIR"
}

export async function resolveThroughExistingAncestor(target: string): Promise<string> {
  const translated = Filesystem.windowsPath(target)
  let current = Filesystem.normalizeWindowsPath(path.resolve(translated))
  const missingSegments: string[] = []
  while (true) {
    try {
      return Filesystem.normalizeWindowsPath(path.resolve(await realpath(current), ...missingSegments))
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

/**
 * Enforce the exact Task process root boundary for a resolved path before
 * granting or executing an external read. Preserves the Task artifact-read
 * materialization root exception while letting callers handle session-owned
 * tool output exemptions first.
 */
export async function assertTaskProcessBoundPathInWorkspace(input: {
  taskID: string
  candidate: string
  activeProjectID?: string
  allowTaskReadMaterialization?: boolean
}): Promise<void> {
  const binding = readTaskProcessBinding(input.taskID)
  if (!binding) return
  const candidate = await resolveThroughExistingAncestor(input.candidate)
  if (input.allowTaskReadMaterialization) {
    try {
      const primary = taskPrimaryProjectRoot(input.taskID, { activeProjectID: input.activeProjectID })
      const reads = await resolveThroughExistingAncestor(
        ProjectRuntimePaths.taskArtifactReadMaterializationRoot(primary, input.taskID),
      )
      if (Filesystem.contains(reads, candidate)) return
    } catch {
      // Fall through to exact task process root check when primary root is unavailable.
    }
  }
  const root = await realpath(
    binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ? binding.workspace_root : binding.workspace.root,
  )
  assertResolvedTaskPathInWorkspace({ taskID: input.taskID, candidate, root })
}
