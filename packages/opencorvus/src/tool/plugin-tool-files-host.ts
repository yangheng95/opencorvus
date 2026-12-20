import * as nativeFiles from "node:fs/promises"
import { readTextFilePage } from "./text-file"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { executeCapsuleFileOperation } from "@/execution-capsule/file-broker"
import { PhysicalOperationScope } from "@/util/physical-operation-scope"
import {
  readTaskProcessBinding,
  TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
} from "@/engine/task-execution-capsule-binding"

type FileOperationTracker = <T>(operation: () => Promise<T>) => Promise<T>

/**
 * Native implementation of the package-tool filesystem capability.
 * The capability interface is the stable ToolHost boundary; the Capsule
 * executor can replace this implementation without changing package code.
 */
export type ExecutionFiles = ToolFiles & { readTextPage: typeof readTextFilePage }

export function createPluginToolFilesHost(track: FileOperationTracker, scope: { taskID: string }): ExecutionFiles {
  const capsuleOperation = async (operation: keyof ToolFiles, args: unknown[]) => {
    const binding = readTaskProcessBinding(scope.taskID)
    if (binding.protocol !== TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL) {
      throw new Error(`Task ${scope.taskID} package-tool filesystem does not have a Capsule binding`)
    }
    return executeCapsuleFileOperation({
      taskID: scope.taskID,
      cwd: binding.workspace.root,
      operation,
      args,
    })
  }
  const operations = [
    "access",
    "copyFile",
    "cp",
    "lstat",
    "mkdir",
    "mkdtemp",
    "readFile",
    "readdir",
    "realpath",
    "rename",
    "rm",
    "stat",
    "writeFile",
  ] as const
  const host = Object.fromEntries(
    operations.map((operation) => [
      operation,
      (...args: unknown[]) =>
        track(async () => {
          const physical = PhysicalOperationScope.current()
          physical?.signal.throwIfAborted()
          const binding = readTaskProcessBinding(scope.taskID)
          const result = await (binding.protocol === TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL
            ? capsuleOperation(operation, args)
            : (nativeFiles[operation] as (...nativeArgs: unknown[]) => Promise<unknown>)(...args))
          physical?.activity()
          return result
        }),
    ]),
  )
  const readTextPage: typeof readTextFilePage = (file, input) =>
    track(async () => {
      const binding = readTaskProcessBinding(scope.taskID)
      if (binding.protocol !== TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL) return readTextFilePage(file, input)
      return readTextFilePage(file, {
        ...input,
        async stream(consume) {
          await executeCapsuleFileOperation({
            taskID: scope.taskID,
            cwd: binding.workspace.root,
            operation: "streamFile",
            args: [file],
            signal: input.signal,
            consume,
          })
        },
      })
    })
  return Object.freeze({ ...host, readTextPage }) as ExecutionFiles
}
