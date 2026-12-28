import { NonRegularFileError, readBoundedRegularFile } from "@/task-artifact/verified-window"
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
export type ExecutionFiles = ToolFiles & {
  rmdir(path: string): Promise<void>
  readBounded: typeof readBoundedRegularFile
  readTextPage: typeof readTextFilePage
}

export function createPluginToolFilesHost(track: FileOperationTracker, scope: { taskID: string }): ExecutionFiles {
  const capsuleOperation = async (operation: keyof ToolFiles | "rmdir", args: unknown[]) => {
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
    "rmdir",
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
  const readBounded: typeof readBoundedRegularFile = (file, maxBytes, label, signal) =>
    track(async () => {
      const binding = readTaskProcessBinding(scope.taskID)
      if (binding.protocol !== TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL)
        return readBoundedRegularFile(file, maxBytes, label, signal)
      const info = (await capsuleOperation("stat", [file])) as Awaited<ReturnType<typeof nativeFiles.stat>>
      if (!info.isFile()) throw new NonRegularFileError(`${label} is not a regular file`)
      const size = Number(info.size)
      if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes)
        throw new RangeError(`${label} exceeds ${maxBytes} bytes`)
      const bytes = Buffer.allocUnsafe(size)
      let offset = 0
      await executeCapsuleFileOperation({
        taskID: scope.taskID,
        cwd: binding.workspace.root,
        operation: "streamFile",
        args: [file],
        signal,
        consume(chunk) {
          signal?.throwIfAborted()
          if (chunk.length > size - offset) throw new Error(`${label} changed during read`)
          bytes.set(chunk, offset)
          offset += chunk.length
        },
      })
      const after = (await capsuleOperation("stat", [file])) as typeof info
      if (
        offset !== size ||
        after.size !== info.size ||
        info.ino !== after.ino ||
        info.dev !== after.dev ||
        info.mtimeMs !== after.mtimeMs ||
        info.ctimeMs !== after.ctimeMs
      )
        throw new Error(`${label} changed during read`)
      return bytes
    })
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
  return Object.freeze({ ...host, readTextPage, readBounded }) as ExecutionFiles
}
