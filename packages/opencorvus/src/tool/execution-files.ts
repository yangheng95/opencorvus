import { readBoundedRegularFile } from "@/task-artifact/verified-window"
import * as nativeFiles from "node:fs/promises"
import { readTextFilePage } from "./text-file"
import { Tool } from "./tool"
import { createPluginToolFilesHost, type ExecutionFiles } from "./plugin-tool-files-host"
import { Instance } from "@/project/instance"
import { cancellableBatch, FifoPermitPool } from "@/util/queue"

export const nativeToolFiles = Object.freeze({
  readTextPage: readTextFilePage,
  readBounded: readBoundedRegularFile,
  access: nativeFiles.access,
  copyFile: nativeFiles.copyFile,
  cp: nativeFiles.cp,
  lstat: nativeFiles.lstat,
  mkdir: nativeFiles.mkdir,
  mkdtemp: nativeFiles.mkdtemp,
  readFile: nativeFiles.readFile,
  readdir: nativeFiles.readdir,
  realpath: nativeFiles.realpath,
  rename: nativeFiles.rename,
  rm: nativeFiles.rm,
  rmdir: nativeFiles.rmdir,
  stat: nativeFiles.stat,
  writeFile: nativeFiles.writeFile,
}) as ExecutionFiles

export function executionFiles(
  ctx: Pick<Tool.Context, "executionAuthority">,
  trackTaskOperation: Parameters<typeof createPluginToolFilesHost>[0] = operation => operation(),
): ExecutionFiles {
  const authority = Tool.requireExecutionAuthority(ctx)
  return authority.kind === "task"
    ? createPluginToolFilesHost(trackTaskOperation, { taskID: authority.taskID })
    : nativeToolFiles
}

/** Each Task file operation can launch a broker. Let independent inputs
 * wait for their publication locks without occupying the broker slot. */
export function executionFileBatch(ctx: Tool.Context) {
  ctx.abort.throwIfAborted()
  const batch = cancellableBatch(ctx.abort)
  const workers = new FifoPermitPool(1)
  const files = executionFiles(ctx, operation => workers.run(operation, batch.signal))
  return { context: { ...ctx, abort: batch.signal }, files, join: batch.join }
}

export function executionProcessAuthority(
  ctx: Pick<Tool.Context, "executionAuthority">,
  cwd = Instance.directory,
): Readonly<{ kind: "host"; cwd: string }> | Readonly<{ kind: "task"; taskID: string; cwd: string }> {
  const authority = Tool.requireExecutionAuthority(ctx)
  return authority.kind === "task"
    ? Object.freeze({ kind: "task", taskID: authority.taskID, cwd })
    : Object.freeze({ kind: "host", cwd })
}

export function taskExecutionProcessIdentity(
  ctx: Pick<Tool.Context, "executionAuthority">,
  label: string,
  cwd = Instance.directory,
): Readonly<{ taskID: string; cwd: string }> {
  const authority = Tool.requireExecutionAuthority(ctx)
  if (authority.kind !== "task") {
    throw new Error(`${label} requires explicit Task execution authority`)
  }
  return Object.freeze({ taskID: authority.taskID, cwd })
}

export function taskExecutionID(ctx: Pick<Tool.Context, "executionAuthority">, label: string): string {
  const authority = Tool.requireExecutionAuthority(ctx)
  if (authority.kind !== "task") throw new Error(`${label} requires explicit Task execution authority`)
  return authority.taskID
}
