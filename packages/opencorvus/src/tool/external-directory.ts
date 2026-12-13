import path from "path"
import { realpath } from "node:fs/promises"
import { Tool } from "./tool"
import { Instance } from "../project/instance"
import { Session } from "../session"
import { Filesystem } from "../util/filesystem"
import { Sandbox } from "@/sandbox"
import { EffectiveConfig } from "@/config/effective"
import { readTaskProcessBinding, TASK_NATIVE_PROCESS_BINDING_PROTOCOL } from "@/engine/task-execution-capsule-binding"

type Kind = "file" | "directory"

type Options = {
  bypass?: boolean
  kind?: Kind
}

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

async function resolveThroughExistingAncestor(target: string): Promise<string> {
  let current = path.resolve(target)
  const missingSegments: string[] = []
  while (true) {
    try {
      return path.resolve(await realpath(current), ...missingSegments)
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

export async function assertBuildWriteDirectory(
  ctx: Tool.Context,
  target?: string,
  options?: { kind?: "write" | "cwd" },
) {
  if (!target) return
  let session: Awaited<ReturnType<typeof Session.get>> | undefined
  try {
    session = await Session.get(ctx.sessionID)
  } catch {
    session = undefined
  }
  if (session?.kind === "build") {
    const anchoredTarget = path.isAbsolute(target) ? target : path.resolve(session.directory, target)
    const [resolvedSessionDir, resolvedTarget] = await Promise.all([
      resolveThroughExistingAncestor(session.directory),
      resolveThroughExistingAncestor(anchoredTarget),
    ])
    if (!Filesystem.contains(resolvedSessionDir, resolvedTarget)) {
      throw new Error(
        `build session ${ctx.sessionID} cannot write outside its assigned directory ${session.directory}: ${target}`,
      )
    }
  }
  if (options?.kind !== "cwd") {
    let workspaceRoot: string | undefined
    try {
      workspaceRoot = Instance.directory
    } catch {
      workspaceRoot = undefined
    }
    if (workspaceRoot) {
      const cfg = await EffectiveConfig.effective(ctx.sessionID ? { sessionID: ctx.sessionID } : undefined)
        .catch(() => EffectiveConfig.effective())
        .catch(() => undefined)
      const basePolicy = Sandbox.resolvePolicy(workspaceRoot, {
        config: cfg?.sandbox,
        securityPreset: cfg?.security_preset,
        permissionMode: cfg?.permission_mode,
      })
      const policy =
        session?.kind === "build" && session.directory !== workspaceRoot
          ? {
              ...basePolicy,
              extraWritablePaths: [...basePolicy.extraWritablePaths, session.directory],
            }
          : basePolicy
      Sandbox.assertFileWriteAllowed(policy, target)
    }
  }
}

export async function assertExternalDirectory(ctx: Tool.Context, target?: string, _options?: Options) {
  if (!target) return

  const executionAuthority = Tool.requireExecutionAuthority(ctx)
  const taskID = executionAuthority.kind === "task" ? executionAuthority.taskID : undefined
  const binding = taskID ? readTaskProcessBinding(taskID) : undefined
  if (binding) {
    const candidate = await resolveThroughExistingAncestor(target)
    const root = await realpath(
      binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ? binding.workspace_root : binding.workspace.root,
    )
    assertResolvedTaskPathInWorkspace({ taskID: taskID!, candidate, root })
  }
}
