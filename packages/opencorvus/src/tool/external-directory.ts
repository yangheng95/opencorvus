import path from "path"
import { lstat, realpath } from "node:fs/promises"
import { Tool } from "./tool"
import { Instance } from "../project/instance"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { taskPrimaryProjectRoot } from "../project/task-runtime-root"
import { Session } from "../session"
import { Filesystem } from "../util/filesystem"
import { Sandbox } from "@/sandbox"
import { isSessionOwnedToolOutputCanonicalPath } from "@/permission/invocation"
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

/** One live session and policy per invocation, with a separate check for each resolved path. */
export async function writeScope(ctx: Tool.Context, cwd?: string) {
  const session = await Session.getInProject({ sessionID: ctx.sessionID, projectID: Instance.project.id })
  const { config } = await Tool.sessionOptions(ctx)
  const workspaceRoot = Instance.directory
  const policy = Sandbox.resolvePolicy(workspaceRoot, { config: config.sandbox, securityPreset: config.security_preset, cwd })
  const buildRoot = session.kind === "build" ? await resolveThroughExistingAncestor(session.directory) : undefined
  const writePolicy =
    buildRoot && session.directory !== workspaceRoot
      ? { ...policy, extraWritablePaths: [...policy.extraWritablePaths, session.directory] }
      : policy

  async function checkBuildRoot(target: string) {
    if (!buildRoot) return
    const resolved = await resolveThroughExistingAncestor(path.resolve(session.directory, target))
    if (!Filesystem.contains(buildRoot, resolved)) {
      throw new Error(
        `build session ${session.id} cannot write outside its assigned directory ${session.directory}: ${target}`,
      )
    }
  }

  return {
    config,
    policy,
    async checkDirectory(target: string, allowTaskRead = false) {
      await checkBuildRoot(target)
      const authority = ctx.executionAuthority
      if (authority?.kind !== "task") return
      if (allowTaskRead && authority.sessionID === session.id) {
        const primary = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: session.projectID })
        const reads = ProjectRuntimePaths.taskArtifactReadMaterializationRoot(primary, authority.taskID)
        if (path.relative(reads, await resolveThroughExistingAncestor(target)) === "") return
      }
      await assertExternalDirectory(ctx, target)
    },
    async checkDirectoryChange(target: string, allowTaskRead = false) {
      await checkBuildRoot(target)
      const authority = ctx.executionAuthority
      if (allowTaskRead && authority?.kind === "task" && authority.sessionID === session.id) {
        const primary = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: session.projectID })
        const reads = ProjectRuntimePaths.taskArtifactReadMaterializationRoot(primary, authority.taskID)
        if (path.relative(reads, await resolveThroughExistingAncestor(target)) === "") return
      }
      if (authority?.kind === "task") await assertExternalDirectory(ctx, target)
      Sandbox.assertFileWriteAllowed(writePolicy, target)
    },
    async checkWrite(target: string) {
      await checkBuildRoot(target)
      const authority = ctx.executionAuthority
      if (session.kind === "frontend-design" && authority?.kind === "task" && authority.sessionID === session.id) {
        const primary = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: session.projectID })
        const skeleton = ProjectRuntimePaths.frontendDesignSkeletonDir(
          ProjectRuntimePaths.frontendDesignPaths(primary, authority.taskID),
        )
        if (Filesystem.contains(skeleton, target)) {
          // A linked ancestor (including a dangling link) must never relocate the Task-owned root.
          let current = primary
          for (const segment of path.relative(primary, target).split(path.sep)) {
            current = path.join(current, segment)
            const entry = await lstat(current).catch(error => {
              if (!isMissingPathError(error)) throw error
            })
            if (!entry) break
            if (entry.isSymbolicLink()) {
              throw new Sandbox.SandboxWriteDeniedError(policy.mode, target, `Linked design artifact path: ${current}`)
            }
          }
          return Sandbox.assertFileWriteAllowed({ ...policy, workspaceRoot: skeleton }, target)
        }
      }
      Sandbox.assertFileWriteAllowed(writePolicy, target)
    },
  }
}

export async function isSessionOwnedToolOutputTarget(ctx: Tool.Context, target: string): Promise<boolean> {
  const executionAuthority = Tool.requireExecutionAuthority(ctx)
  const taskID = executionAuthority.kind === "task" ? executionAuthority.taskID : undefined
  const candidate = await resolveThroughExistingAncestor(target)
  return isSessionOwnedToolOutputCanonicalPath(candidate, {
    sessionID: ctx.sessionID,
    taskID,
  })
}

export async function assertExternalDirectory(ctx: Tool.Context, target: string) {
  const replayRoot=Sandbox.replayRoot()
  if(replayRoot&&!Filesystem.contains(replayRoot,await resolveThroughExistingAncestor(target)))
    throw new TaskProcessBoundaryError("File target outside isolated replay workspace")
  const executionAuthority = Tool.requireExecutionAuthority(ctx)
  const taskID = executionAuthority.kind === "task" ? executionAuthority.taskID : undefined
  const binding = taskID ? readTaskProcessBinding(taskID) : undefined
  if (binding) {
    const candidate = await resolveThroughExistingAncestor(target)
    if (await isSessionOwnedToolOutputCanonicalPath(candidate, { sessionID: ctx.sessionID, taskID })) {
      return
    }
    const root = await realpath(
      binding.protocol === TASK_NATIVE_PROCESS_BINDING_PROTOCOL ? binding.workspace_root : binding.workspace.root,
    )
    assertResolvedTaskPathInWorkspace({ taskID: taskID!, candidate, root })
  }
}
