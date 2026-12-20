import { posixProcessTree } from "./posix-process-tree.js"
import { observeWindowsRequest, windowsTargetExitCode } from "./windows-supervisor-receipts.js"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createProcessFacade,
  type ProcessByteSink,
  type ProcessByteSource,
  type ProcessFacade,
  type ProcessSpawnedHandle,
  type ProcessSpawnerRequest,
  type ProcessSpawnRequest,
  type ProcessTerminalReason,
  type ProcessTerminalReceipt,
} from "./process.js"

const DEFAULT_GRACEFUL_TERMINATION_MS = 2_000
const DEFAULT_TERMINAL_WAIT_MS = 5_000

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ESRCH" ? false : code === "EPERM"
  }
}
async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!check()) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return !check()
}
async function terminateRootProcess(child: ChildProcess, gracefulMs: number): Promise<void> {
  const pid = child.pid
  if (!pid || !processIsRunning(pid)) return
  child.kill("SIGTERM")
  if (await waitUntil(() => processIsRunning(pid), gracefulMs)) return
  child.kill("SIGKILL")
  if (!(await waitUntil(() => processIsRunning(pid), DEFAULT_TERMINAL_WAIT_MS)))
    throw new Error(`Process ${pid} did not exit after SIGKILL`)
}
export function nodeProcessByteSource(stream: NodeJS.ReadableStream | null): ProcessByteSource | null {
  if (!stream) return null
  return {
    async *[Symbol.asyncIterator]() {
      for await (const value of stream as AsyncIterable<unknown>) {
        yield Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
      }
    },
  }
}

function resolveWindowsProcessSupervisor(): string {
  const configured = process.env.OPENCORVUS_PROCESS_SUPERVISOR
  const executable = "opencorvus-process-supervisor.exe"
  const candidates = [
    configured,
    path.join(path.dirname(fileURLToPath(import.meta.url)), executable),
    path.join(path.dirname(process.execPath), executable),
    path.join(path.dirname(process.execPath), "bin", executable),
    path.join(path.dirname(path.dirname(process.execPath)), executable),
  ]
  const resolved = candidates.find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)))
  if (!resolved) {
    throw new Error(
      "Windows owned_tree execution requires opencorvus-process-supervisor.exe or OPENCORVUS_PROCESS_SUPERVISOR",
    )
  }
  return resolved
}

async function runControlledWindowsProbe(input: {
  executable: string
  args: string[]
  controlSignal: AbortSignal
  environment?: ProcessSpawnRequest["env"]
  label: string
}): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  const probe = spawn(input.executable, input.args, {
    env: input.environment as NodeJS.ProcessEnv | undefined,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  let stdout = ""
  let stderr = ""
  probe.stdout?.setEncoding("utf8")
  probe.stderr?.setEncoding("utf8")
  probe.stdout?.on("data", (chunk) => (stdout += String(chunk)))
  probe.stderr?.on("data", (chunk) => (stderr += String(chunk)))
  const terminal = new Promise<{ error?: Error; exitCode?: number | null }>((resolve) => {
    let settled = false
    const settle = (outcome: { error?: Error; exitCode?: number | null }) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }
    probe.once("error", (error) => settle({ error }))
    probe.once("exit", (exitCode) => settle({ exitCode }))
  })
  const outputSettled = new Promise<void>((resolve) => {
    probe.once("close", () => resolve())
    probe.once("error", () => resolve())
  })
  let controlCleanup: Promise<never> | undefined
  let abort!: () => void
  const controlled = new Promise<never>((_resolve, reject) => {
    abort = () => {
      if (controlCleanup) return
      const primary = input.controlSignal.reason ?? new Error(`${input.label} was cancelled`)
      controlCleanup = Promise.allSettled([terminateRootProcess(probe, 0), terminal, outputSettled]).then(
        (outcomes) => {
          const cleanupFailures = Array.from(
            new Set(outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))),
          )
          reject(
            cleanupFailures.length
              ? new AggregateError([primary, ...cleanupFailures], `${input.label} cancellation failed`)
              : primary,
          )
          throw primary
        },
      )
      void controlCleanup.catch(() => undefined)
    }
    input.controlSignal.addEventListener("abort", abort, { once: true })
    if (input.controlSignal.aborted) abort()
  })
  try {
    const outcome = await Promise.race([Promise.all([terminal, outputSettled]).then(([value]) => value), controlled])
    if (input.controlSignal.aborted) return await controlled
    if (outcome.error) throw outcome.error
    return { stdout, stderr, exitCode: outcome.exitCode ?? null }
  } finally {
    input.controlSignal.removeEventListener("abort", abort)
  }
}

async function readWindowsProcessInstanceID(helper: string, pid: number, controlSignal: AbortSignal): Promise<string> {
  const result = await runControlledWindowsProbe({
    executable: helper,
    args: ["--process-instance-id", String(pid)],
    controlSignal,
    label: "Windows owner identity probe",
  })
  const identity = result.stdout.trim()
  if (result.exitCode !== 0 || !/^win32:\d+$/.test(identity)) {
    throw new Error(`Windows process supervisor could not identify owner process ${pid}: ${result.stderr.trim()}`)
  }
  return identity
}

async function resolveWindowsExecutable(
  executable: string,
  environment: ProcessSpawnRequest["env"],
  controlSignal: AbortSignal,
): Promise<string> {
  if (path.isAbsolute(executable) || executable.includes("\\") || executable.includes("/")) return executable
  const result = await runControlledWindowsProbe({
    executable: "where.exe",
    args: [executable],
    controlSignal,
    environment,
    label: `Windows executable resolution for ${executable}`,
  })
  const resolved = result.stdout
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean)
  if (result.exitCode !== 0 || !resolved) throw new Error(`Windows process executable is unavailable: ${executable}`)
  return resolved
}

async function spawnWindowsOwnedTree(request: ProcessSpawnerRequest): Promise<ProcessSpawnedHandle> {
  const helper = resolveWindowsProcessSupervisor()
  const directory = await mkdtemp(path.join(tmpdir(), "opencorvus-node-process-"))
  const requestPath = path.join(directory, "request.json")
  const readyPath = path.join(directory, "ready.json")
  const launchFailedPath = path.join(directory, "launch-failed.json")
  const settledPath = path.join(directory, "settled.json")
  const cancelPath = path.join(directory, "cancel")
  const requestID = request.occurrenceID
  let child: ChildProcess
  try {
    const ownerProcessInstanceID = await readWindowsProcessInstanceID(helper, process.pid, request.controlSignal)
    const executable = await resolveWindowsExecutable(request.command.executable, request.env, request.controlSignal)
    await writeFile(
      requestPath,
      JSON.stringify({
        kind: "command",
        ...(request.terminateChildrenOnRootExit ? { terminate_children_on_root_exit: true } : {}),
        executable,
        args: [...request.command.args],
        detached: false,
        cwd: request.cwd,
        cancel_file: cancelPath,
        ready_file: readyPath,
        launch_failed_file: launchFailedPath,
        settled_file: settledPath,
        request_id: requestID,
        owner_pid: process.pid,
        owner_process_instance_id: ownerProcessInstanceID,
        runtime_occurrence_id: requestID,
      }),
      "utf8",
    )
    child = spawn(helper, ["--request", requestPath], {
      env: request.env as NodeJS.ProcessEnv | undefined,
      shell: false,
      stdio: [request.stdin ?? "ignore", request.stdout ?? "pipe", request.stderr ?? "pipe"],
      windowsHide: request.windowsHide ?? true,
    })
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Windows process setup and request cleanup failed")
    }
    throw error
  }
  let helperExited = false
  let termination: Promise<ProcessTerminalReceipt> | undefined
  const helperTerminal = new Promise<ProcessTerminalReceipt>((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", (exitCode, signal) => {
      helperExited = true
      resolve({ occurrenceID: requestID, pid: child.pid ?? 0, reason: "exited", exitCode, signal })
    })
  })
  const outputSettled = new Promise<void>((resolve) => child.once("close", () => resolve()))
  if (!child.pid) {
    try {
      await helperTerminal
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
    throw new Error("Windows process supervisor has no pid after spawn")
  }
  const observation = observeWindowsRequest({
    directory,
    requestID,
    runtimeOccurrenceID: requestID,
    helperPID: child.pid,
    detached: false,
    ...(request.terminateChildrenOnRootExit ? { terminateChildrenOnRootExit: true } : {}),
  })
  const cancelAndJoinHelper = async (): Promise<void> => {
    const failures: unknown[] = []
    try {
      await observation.cancel()
    } catch (error) {
      failures.push(error)
    }
    if (!helperExited && !(await waitUntil(() => !helperExited, DEFAULT_TERMINAL_WAIT_MS))) {
      try {
        await terminateRootProcess(child, 0)
      } catch (error) {
        failures.push(error)
      }
    }
    const [terminalOutcome, outputOutcome] = await Promise.allSettled([helperTerminal, outputSettled])
    if (terminalOutcome.status === "rejected") failures.push(terminalOutcome.reason)
    if (outputOutcome.status === "rejected") failures.push(outputOutcome.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Windows process supervisor cleanup failed")
  }
  const ready = await observation.admit({
    exited: helperTerminal,
    signal: request.controlSignal,
    stopHelper: () => terminateRootProcess(child, 0),
    drain: () => {
      child.stdout?.resume()
      child.stderr?.resume()
    },
  })
  const physical = helperTerminal.then(() => observation.waitForSettlement())
  const terminal = physical.then(
    (receipt): ProcessTerminalReceipt => ({
      occurrenceID: requestID,
      pid: ready.target_pid,
      reason: "exited",
      exitCode: windowsTargetExitCode(receipt),
      signal: null,
    }),
  )
  const settled = (async () => {
    const [terminalOutcome, outputOutcome] = await Promise.allSettled([terminal, outputSettled])
    const [cleanupOutcome] = await Promise.allSettled([physical.then(() => observation.retire())])
    const failures = [
      ...(terminalOutcome.status === "rejected" ? [terminalOutcome.reason] : []),
      ...(outputOutcome.status === "rejected" ? [outputOutcome.reason] : []),
      ...(cleanupOutcome.status === "rejected" ? [cleanupOutcome.reason] : []),
    ]
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Windows process settlement failed")
    if (terminalOutcome.status !== "fulfilled") {
      throw new Error("Windows process supervisor terminal settlement was unavailable")
    }
    return terminalOutcome.value
  })()
  void settled.catch(() => undefined)
  const terminate = (reason: Exclude<ProcessTerminalReason, "exited"> = "terminated") => {
    if (!termination) {
      termination = cancelAndJoinHelper().then(async () => ({ ...(await settled), reason }))
      void termination.catch(() => undefined)
    }
    return termination
  }
  return {
    occurrenceID: requestID,
    pid: ready.target_pid,
    stdin: nodeProcessByteSink(child.stdin),
    stdout: nodeProcessByteSource(child.stdout),
    stderr: nodeProcessByteSource(child.stderr),
    terminal,
    outputSettled,
    settled,
    terminate,
    dispose: () => (helperExited ? settled : terminate("terminated")),
    unref() {
      child.unref()
    },
  }
}
export function nodeProcessByteSink(stream: NodeJS.WritableStream | null): ProcessByteSink | null {
  if (!stream) return null
  let closed = false
  return {
    async write(chunk) {
      if (closed || stream.write(chunk)) return
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          stream.removeListener("drain", drained)
          stream.removeListener("error", failed)
        }
        const drained = () => {
          cleanup()
          resolve()
        }
        const failed = (error: unknown) => {
          cleanup()
          reject(error)
        }
        stream.once("drain", drained)
        stream.once("error", failed)
      })
    },
    async close() {
      if (closed) return
      closed = true
      await new Promise<void>((resolve) => {
        if ((stream as NodeJS.WritableStream & { destroyed?: boolean }).destroyed) return resolve()
        const onError = () => resolve()
        stream.once("error", onError)
        stream.end(() => {
          stream.removeListener("error", onError)
          resolve()
        })
      })
    },
  }
}

export async function spawnNodeProcess(request: ProcessSpawnerRequest): Promise<ProcessSpawnedHandle> {
  const command = request.command
  if (!command.executable.trim()) throw new Error("Process executable is required")
  const ownership = request.ownership ?? "owned_process"
  if (ownership === "owned_tree" && process.platform === "win32") return spawnWindowsOwnedTree(request)
  const child = spawn(command.executable, [...command.args], {
    cwd: request.cwd,
    env: request.env as NodeJS.ProcessEnv | undefined,
    shell: false,
    stdio: [request.stdin ?? "ignore", request.stdout ?? "pipe", request.stderr ?? "pipe"],
    detached: ownership === "detached" || ownership === "owned_tree",
    windowsHide: request.windowsHide ?? true,
    windowsVerbatimArguments: request.windowsVerbatimArguments ?? false,
  })
  let physicallyExited = false
  let termination: Promise<ProcessTerminalReceipt> | undefined
  const baseTerminal = new Promise<ProcessTerminalReceipt>((resolve, reject) => {
    let settled = false
    const exited = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return
      settled = true
      physicallyExited = true
      resolve({ occurrenceID: request.occurrenceID, pid: child.pid ?? 0, reason: "exited", exitCode, signal })
    }
    child.once("error", reject)
    child.once("exit", exited)
    if (child.exitCode !== null || child.signalCode !== null) exited(child.exitCode, child.signalCode)
  })
  const outputSettled = new Promise<void>((resolve) => {
    let settled = false
    const closed = () => {
      if (settled) return
      settled = true
      resolve()
    }
    child.once("close", closed)
    queueMicrotask(() => {
      const streams = [child.stdin, child.stdout, child.stderr].filter(Boolean) as Array<{
        destroyed?: boolean
        readableEnded?: boolean
        writableEnded?: boolean
      }>
      if (
        (child.exitCode !== null || child.signalCode !== null) &&
        streams.every((stream) => stream.destroyed || stream.readableEnded || stream.writableEnded)
      ) {
        closed()
      }
    })
  })
  const tree =
    ownership === "owned_tree" && child.pid ? posixProcessTree(child.pid, "process group " + child.pid) : undefined
  let treeDone = false
  let treeCleanup: Promise<void> | undefined
  const cleanTree = () => {
    if (!tree || treeDone) return Promise.resolve()
    if (!treeCleanup) {
      const attempt = tree
        .terminate(request.gracefulTerminationMs ?? DEFAULT_GRACEFUL_TERMINATION_MS, child)
        .then(() => {
          treeDone = true
        })
      treeCleanup = attempt
      void attempt.catch(() => {
        if (treeCleanup === attempt) treeCleanup = undefined
      })
    }
    return treeCleanup
  }
  const terminal = baseTerminal.then(async (receipt) => {
    if (tree) {
      if (request.terminateChildrenOnRootExit) {
        await cleanTree()
      } else {
        await tree.waitForEmpty(() => treeDone)
        treeDone = true
      }
    }
    return receipt
  })
  let occurrenceSettled = false
  const baseSettled = Promise.all([terminal, outputSettled]).then(([receipt]) => {
    occurrenceSettled = true
    return receipt
  })
  void baseSettled.catch(() => undefined)
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      child.off("spawn", spawned)
      child.off("error", failed)
    }
    const spawned = () => {
      cleanup()
      resolve()
    }
    const failed = (error: Error) => {
      cleanup()
      // A failed spawn owns libuv handles until `close`, just like a process
      // that reached `spawn`. Do not admit the next occurrence while this
      // failed attempt can still publish terminal resource events.
      child.once("close", () => reject(error))
    }
    child.once("spawn", spawned)
    child.once("error", failed)
    // Node guarantees a positive pid only after successful OS admission. Bun's
    // compatibility layer may publish `spawn` before returning the ChildProcess,
    // so the already-bound pid is the equivalent success fact.
    if (child.pid) spawned()
  })
  if (!child.pid) throw new Error(`Process has no pid after spawn: ${[command.executable, ...command.args].join(" ")}`)
  const terminate = (reason: Exclude<ProcessTerminalReason, "exited"> = "terminated") => {
    if (!termination) {
      termination = (async () => {
        if (tree) {
          await cleanTree()
        } else if (!physicallyExited) {
          await terminateRootProcess(child, request.gracefulTerminationMs ?? DEFAULT_GRACEFUL_TERMINATION_MS)
        }
        return { ...(await baseSettled), reason }
      })()
      void termination.catch(() => undefined)
    }
    return termination
  }
  return {
    occurrenceID: request.occurrenceID,
    pid: child.pid,
    stdin: nodeProcessByteSink(child.stdin),
    stdout: nodeProcessByteSource(child.stdout),
    stderr: nodeProcessByteSource(child.stderr),
    terminal,
    outputSettled,
    settled: baseSettled,
    terminate,
    async dispose() {
      return occurrenceSettled ? await baseSettled : await terminate("terminated")
    },
    unref() {
      child.unref()
      ;(child.stdout as (NodeJS.ReadableStream & { unref?: () => void }) | null)?.unref?.()
      ;(child.stderr as (NodeJS.ReadableStream & { unref?: () => void }) | null)?.unref?.()
    },
  }
}

export const NodeProcess: ProcessFacade = createProcessFacade(spawnNodeProcess)
