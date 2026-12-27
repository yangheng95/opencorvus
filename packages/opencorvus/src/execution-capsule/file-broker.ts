import { StringDecoder } from "node:string_decoder"
import { fileURLToPath } from "node:url"
import path from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { activeTaskExecutionCapsule } from "@/engine/task-execution-capsule-binding"
import { activeExecutionCapsuleRuntimeFact, ExecutionCapsuleRuntimeUnavailableError } from "./runtime"
import { EXECUTION_CAPSULE_FILE_WORKER_SOURCE } from "./file-worker-source"
import { Filesystem } from "@/util/filesystem"
import { PhysicalOperationScope } from "@/util/physical-operation-scope"

type Operation = keyof ToolFiles | "streamFile"
const operationPathIndexes: Partial<Record<Operation, readonly number[]>> = {
  access: [0],
  copyFile: [0, 1],
  cp: [0, 1],
  lstat: [0],
  mkdir: [0],
  mkdtemp: [0],
  readFile: [0],
  streamFile: [0],
  readdir: [0],
  realpath: [0],
  rename: [0, 1],
  rm: [0],
  stat: [0],
  writeFile: [0],
}

function encode(value: unknown): unknown {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { __bytes: Buffer.from(value).toString("base64") }
  }
  if (value instanceof URL) return fileURLToPath(value)
  if (Array.isArray(value)) return value.map(encode)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]))
  }
  return value
}

function fileType(value: Record<string, unknown>) {
  return {
    isBlockDevice: () => value.isBlockDevice === true,
    isCharacterDevice: () => value.isCharacterDevice === true,
    isDirectory: () => value.isDirectory === true,
    isFIFO: () => value.isFIFO === true,
    isFile: () => value.isFile === true,
    isSocket: () => value.isSocket === true,
    isSymbolicLink: () => value.isSymbolicLink === true,
  }
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode)
  if (!value || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  if (typeof record.__bytes === "string") return Buffer.from(record.__bytes, "base64")
  if (record.__dirent === true)
    return Object.freeze({ name: record.name, parentPath: record.parentPath, ...fileType(record) })
  if (record.__stats === true) {
    const fields = Object.fromEntries(
      Object.entries(record)
        .filter(([key]) => key !== "__stats" && !key.startsWith("is"))
        .map(([key, item]) => [
          key,
          item && typeof item === "object" && "__bigint" in item
            ? BigInt(String((item as { __bigint: unknown }).__bigint))
            : item,
        ]),
    )
    return Object.freeze({ ...fields, ...fileType(record) })
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decode(item)]))
}

function operationError(payload: Record<string, unknown>) {
  const error = new Error(String(payload.message ?? "Execution Capsule file operation failed")) as NodeJS.ErrnoException
  error.name = typeof payload.name === "string" ? payload.name : "Error"
  if (typeof payload.code === "string") error.code = payload.code
  if (typeof payload.path === "string") error.path = payload.path
  if (typeof payload.syscall === "string") error.syscall = payload.syscall
  return error
}

async function* decodeStream(stream: NodeJS.ReadableStream) {
  const decoder = new StringDecoder("utf8")
  for await (const chunk of stream) {
    if (chunk.length) PhysicalOperationScope.current()?.activity()
    yield decoder.write(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
  }
  yield decoder.end()
}

const STRICT_BASE64_FRAME = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const MAX_DECODED_FRAME_BYTES = 65_536

function decodeStrictFileFrame(encoded: string): Buffer {
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !STRICT_BASE64_FRAME.test(encoded)) {
    throw new Error("Invalid Capsule file frame encoding")
  }
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.length === 0 || bytes.length > MAX_DECODED_FRAME_BYTES) {
    throw new Error("Invalid Capsule file frame size")
  }
  return bytes
}

// The worker emits one bounded frame per chunk followed by its normal terminal receipt.
export async function collectFileFrames(stream: NodeJS.ReadableStream, consume: (bytes: Uint8Array) => void) {
  let pending = ""
  for await (const chunk of decodeStream(stream)) {
    pending += chunk
    let end: number
    while ((end = pending.indexOf("\n")) >= 0) {
      if (end > 90_000) throw new Error("Oversized Capsule file frame")
      consume(decodeStrictFileFrame(pending.slice(0, end)))
      PhysicalOperationScope.current()?.activity()
      pending = pending.slice(end + 1)
    }
    if (pending.length > 90_000) throw new Error("Invalid Capsule file stream")
  }
  return pending
}

export async function collect(stream: NodeJS.ReadableStream | null, limit = Infinity) {
  if (!stream) return ""
  let output = ""
  for await (const chunk of decodeStream(stream)) {
    if (output.length < limit) output += chunk.slice(0, limit - output.length)
  }
  return output
}

export async function executeCapsuleFileOperation(input: {
  taskID: string
  cwd: string
  args: unknown[]
  signal?: AbortSignal
} & ({ operation: "streamFile"; consume: (chunk: Uint8Array) => void } | { operation: keyof ToolFiles })): Promise<unknown> {
  const physical = PhysicalOperationScope.current()
  const signal = input.signal && physical ? AbortSignal.any([input.signal, physical.signal]) : input.signal ?? physical?.signal
  signal?.throwIfAborted()
  const runtime = await activeExecutionCapsuleRuntimeFact()
  if (!runtime) throw new ExecutionCapsuleRuntimeUnavailableError("Capsule file broker requires an active runtime")
  const capsule = await activeTaskExecutionCapsule({ taskID: input.taskID, cwd: input.cwd })
  if (!capsule) throw new ExecutionCapsuleRuntimeUnavailableError("Capsule file broker requires a Task binding")
  const mappedArgs = [...input.args]
  for (const index of operationPathIndexes[input.operation] ?? []) {
    const value = mappedArgs[index]
    const raw = value instanceof URL ? fileURLToPath(value) : value
    if (typeof raw !== "string" || !path.isAbsolute(raw)) continue
    const absolute = Filesystem.normalizePath(path.resolve(raw))
    mappedArgs[index] = Filesystem.contains(capsule.root, absolute)
      ? path.posix.join("/workspace", path.relative(capsule.root, absolute).split(path.sep).join("/"))
      : path.posix.join("/opencorvus-outside-root", Buffer.from(absolute).toString("hex"))
  }
  const handle = await ProcessSupervisor.spawnTaskCommand(
    { taskID: input.taskID, cwd: input.cwd },
    {
      executable: runtime.nodePath,
      args: ["-e", EXECUTION_CAPSULE_FILE_WORKER_SOURCE, "/workspace"],
      env: {},
      stdin: "pipe",
      owner: "task-file-broker",
      signal,
    },
  )
  physical?.own(handle.settled, () => ProcessSupervisor.disposeAndWaitForExit(handle, "task file broker"))
  const stdout = input.operation === "streamFile" && handle.stdout ? collectFileFrames(handle.stdout, input.consume) : collect(handle.stdout)
  const stderr = collect(handle.stderr, 65536)
  const streams = Promise.all([stdout, stderr])
  void streams.catch(() => undefined)
  let exitCode: number
  let output: string, errorOutput: string
  let primaryFailure: unknown
  let failed = false
  let inputFailure: Error | undefined
  const onInputError = (error: Error) => {
    inputFailure = error
  }
  handle.stdin?.on("error", onInputError)
  try {
    physical?.signal.throwIfAborted()
    handle.stdin?.end(JSON.stringify({ operation: input.operation, args: encode(mappedArgs) }))
    ;[exitCode, [output, errorOutput]] = await Promise.all([handle.exited, streams])
    signal?.throwIfAborted()
    if (inputFailure) throw inputFailure
    physical?.signal.throwIfAborted()
  } catch (error) {
    failed = true
    primaryFailure = error
    throw error
  } finally {
    const outcomes = await Promise.allSettled([
      ProcessSupervisor.disposeAndWaitForExit(handle, "task file broker"),
      streams,
    ])
    handle.stdin?.removeListener("error", onInputError)
    const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
    if (failures.length)
      throw ProcessSupervisor.combineFailures("File broker execution and cleanup failed", [
        ...new Set([...(failed ? [primaryFailure] : []), ...failures]),
      ])
  }
  let response: { ok: boolean; value?: unknown; error?: Record<string, unknown> }
  try {
    response = JSON.parse(output)
  } catch (cause) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Capsule file broker returned invalid output (exit ${exitCode}): ${errorOutput || (cause instanceof Error ? cause.message : String(cause))}`,
    )
  }
  if (!response.ok) throw operationError(response.error ?? {})
  if (exitCode !== 0) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Capsule file broker exited ${exitCode} after a success response: ${errorOutput}`,
    )
  }
  return decode(response.value)
}
