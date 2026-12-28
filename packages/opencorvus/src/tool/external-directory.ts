import path from "path"
import { realpath } from "node:fs/promises"
import { Tool } from "./tool"
import { Instance } from "../project/instance"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { taskPrimaryProjectRoot } from "../project/task-runtime-root"
import { sessionWriteScope } from "@/permission/authority-policy"
import { Filesystem } from "../util/filesystem"
import { Sandbox } from "@/sandbox"
import { isSessionOwnedToolOutputCanonicalPath } from "@/permission/invocation"
import { readTaskProcessBinding, TASK_NATIVE_PROCESS_BINDING_PROTOCOL } from "@/engine/task-execution-capsule-binding"
import {
  TaskProcessBoundaryError,
  assertResolvedTaskPathInWorkspace,
  resolveThroughExistingAncestor,
} from "@/engine/task-path-boundary"

export { TaskProcessBoundaryError, assertResolvedTaskPathInWorkspace, resolveThroughExistingAncestor }

/** One live session and policy per invocation, with a separate check for each resolved path. */
export async function writeScope(ctx: Tool.Context, cwd?: string) {
  const { config } = await Tool.sessionOptions(ctx)
  const workspaceRoot = Instance.directory
  const policy = Sandbox.resolvePolicy(workspaceRoot, { config: config.sandbox, securityPreset: config.security_preset, cwd })
  const authority = ctx.executionAuthority
  const { session, writePolicy, checkBuildRoot, checkWrite } = await sessionWriteScope({
    sessionID: ctx.sessionID,
    taskID: authority?.kind === "task" && authority.sessionID === ctx.sessionID ? authority.taskID : undefined,
  }, policy)

  return {
    config,
    policy,
    checkWrite,
    async checkDirectory(target: string, allowTaskRead = false) {
      await checkBuildRoot(target)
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
      if (allowTaskRead && authority?.kind === "task" && authority.sessionID === session.id) {
        const primary = taskPrimaryProjectRoot(authority.taskID, { activeProjectID: session.projectID })
        const reads = ProjectRuntimePaths.taskArtifactReadMaterializationRoot(primary, authority.taskID)
        if (path.relative(reads, await resolveThroughExistingAncestor(target)) === "") return
      }
      if (authority?.kind === "task") await assertExternalDirectory(ctx, target)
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
