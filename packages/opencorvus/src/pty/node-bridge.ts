import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { createInterface } from "node:readline"
import fs from "node:fs/promises"
import path from "node:path"
import {
  browserNodeExecutableName,
  isBunExecutable,
  packagedBrowserNodeRuntimePaths,
} from "@/browser/runtime/node-sidecar"
import { runtimePackageRequire } from "@/runtime/package-require"
import { observedProcessOccurrence } from "@/runtime/process-occurrence"
import { terminateWindowsProcessTree, type ProcessIdentity } from "@/shell/process-supervisor/windows-helper"
import { awaitWithAbort } from "@/util/abort"
import { Log } from "@/util/log"

const log = Log.create({ service: "pty" })
const NODE_BRIDGE_SCRIPT = String.raw`
const readline = require("node:readline")

const payload = JSON.parse(Buffer.from(process.argv[1], "base64").toString("utf8"))
const Pty = require(payload.nodePtyRequirePath)
let readySent = false
let exiting = false
function send(message, flushed) {
  process.stdout.write(JSON.stringify(message).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + "\n", flushed)
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
function emitStartupError(error) {
  if (exiting) return
  exiting = true
  send({ type: "startup_error", error: errorMessage(error) }, () => process.exit(1))
}
function emitReady() {
  if (readySent || exiting) return
  readySent = true
  // Windows owns the bridge process tree while waiting for ConPTY's inner
  // process creation to succeed before announcing readiness.
  send({ type: "ready", pid: process.platform === "win32" ? process.pid : proc.pid })
}
process.on("uncaughtException", (error) => {
  if (!readySent) {
    emitStartupError(error)
    return
  }
  if (exiting) return
  exiting = true
  send({ type: "error", error: errorMessage(error) }, () => process.exit(1))
})
let proc
try {
  proc = Pty.spawn(payload.command, payload.args, {
    name: "xterm-256color",
    cols: payload.cols,
    rows: payload.rows,
    cwd: payload.cwd,
    env: process.env,
    useConptyDll: false,
  })
  proc.on("error", (error) => {
    // POSIX terminal masters report EIO when the last slave closes.
    if (process.platform !== "win32" && error.code === "EIO") return
    if (!readySent) {
      emitStartupError(error)
      return
    }
    send({ type: "error", error: errorMessage(error) })
  })
  const agent = proc._agent
  if (process.platform === "win32") {
    if (!agent || typeof agent._completePtyConnection !== "function" || !agent._pendingPtyInfo) {
      throw new Error("ConPTY inner process readiness hooks are unavailable")
    }
    const complete = agent._completePtyConnection.bind(agent)
    agent._completePtyConnection = function () {
      try {
        complete()
        if (!Number.isSafeInteger(agent.innerPid) || agent.innerPid <= 0) {
          throw new Error("ConPTY did not report a running inner process")
        }
        emitReady()
      } catch (error) {
        emitStartupError(error)
      }
    }
  } else {
    emitReady()
  }
} catch (error) {
  emitStartupError(error)
}
if (proc) {
  proc.onData((data) => send({ type: "data", data }))
  proc.onExit((event) => {
    if (!readySent) {
      emitStartupError(new Error("PTY process exited before startup completed (code " + event.exitCode + ")"))
      return
    }
    send({ type: "exit", exitCode: event.exitCode }, () => process.exit(0))
  })
  const reader = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  reader.on("line", (line) => {
    try {
      const message = JSON.parse(line)
      if (message.type === "input") proc.write(message.data)
      if (message.type === "resize") proc.resize(message.cols, message.rows)
      if (message.type === "kill") proc.kill()
    } catch (error) {
      send({ type: "error", error: errorMessage(error) })
    }
  })
  process.on("SIGTERM", () => proc.kill())
}
`

export type PtyExitEvent = { exitCode: number | null }
export type ExitHandler = (event: PtyExitEvent) => void

export interface HostProcess {
  pid: number
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): Promise<void>
  onData(handler: (chunk: string) => void): void
  onError(handler: (error: Error) => void): void
  onExit(handler: ExitHandler): void
}

export interface PtyPreparedCommand {
  command: string
  args: string[]
  cwd: string
  directory: string
  url?: string
  port?: number
  hostname?: string
  /** Complete child environment, including caller-approved inheritance. */
  env: NodeJS.ProcessEnv
}

/** All detached starts retain the project that admitted them until handoff or cleanup. */
export class PtyBridgeOwner {
  private readonly stopped = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly bridgeCleanupPending = new Set<() => Promise<void>>()

  async start<T>(caller: AbortSignal | undefined, open: (signal: AbortSignal) => Promise<T>) {
    const signals = [this.stopped.signal, AbortSignal.timeout(15_000)]
    if (caller) signals.push(caller)
    const signal = AbortSignal.any(signals)
    signal.throwIfAborted()
    const operation = Promise.resolve().then(async () => {
      signal.throwIfAborted()
      await this.retryCleanup()
      signal.throwIfAborted()
      return open(signal)
    })
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  async failedStart(cause: unknown, cleanup: () => Promise<void>): Promise<never> {
    try {
      await cleanup()
    } catch (error) {
      this.bridgeCleanupPending.add(cleanup)
      throw new AggregateError([cause, error], "PTY bridge startup and cleanup failed")
    }
    throw cause
  }

  async stop() {
    this.stopped.abort(new Error("PTY host stopped during startup"))
    await Promise.allSettled(this.pending)
    await this.retryCleanup()
  }

  private async retryCleanup() {
    const pending = [...this.bridgeCleanupPending]
    if (pending.length === 0) return
    const results = await Promise.allSettled(
      pending.map(async (cleanup) => {
        await cleanup()
        this.bridgeCleanupPending.delete(cleanup)
      }),
    )
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length > 0) {
      throw new AggregateError(failures, `PTY bridge cleanup retry failed for ${failures.length} owner(s)`)
    }
  }
}

async function exists(file: string) {
  return fs
    .access(file)
    .then(() => true)
    .catch(() => false)
}

async function resolvePtyNodeRuntime() {
  const packaged = packagedBrowserNodeRuntimePaths()
  const require = runtimePackageRequire()
  const nodePtyRequirePath = require.resolve("@lydell/node-pty")
  if (await exists(packaged.nodeExecutable)) {
    const runtimeRoot = path.dirname(packaged.nodeExecutable)
    return {
      nodeExecutable: packaged.nodeExecutable,
      cwd: runtimeRoot,
      nodePtyRequirePath,
    }
  }
  if (isBunExecutable(process.execPath)) {
    return {
      nodeExecutable: process.env.OPENCORVUS_PTY_NODE ?? browserNodeExecutableName(process.platform),
      cwd: process.cwd(),
      nodePtyRequirePath,
    }
  }
  throw new Error(`PTY Node runtime is missing. Expected ${packaged.nodeExecutable} beside the opencorvus executable.`)
}

function encodeBridgeFrame(message: unknown): string {
  return JSON.stringify(message).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + "\n"
}

function bridgeMessage(child: ChildProcess, message: unknown) {
  if (!child.stdin?.writable || child.stdin.destroyed || child.exitCode !== null) return
  try {
    child.stdin.write(encodeBridgeFrame(message))
  } catch {
    // The bridge process can exit between the writable check and write.
  }
}

function bridgeExited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null
}

function unrefTimer(timer: ReturnType<typeof setTimeout>) {
  const unref = timer as { unref?: () => void }
  unref.unref?.()
}

async function waitForBridgeExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (bridgeExited(child)) return true
  return await new Promise<boolean>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.off("exit", onExit)
      resolve(false)
    }, timeoutMs)
    unrefTimer(timer)
    const onExit = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(true)
    }
    child.once("exit", onExit)
  })
}

async function forceKillBridgeChild(child: ChildProcess, owner: ProcessIdentity | undefined) {
  if (bridgeExited(child) || !child.pid) return
  if (process.platform === "win32") {
    if (!owner || owner.pid !== child.pid) {
      throw Object.assign(new Error("PTY bridge creation identity is unavailable"), { code: "owner_identity_required" })
    }
    try {
      await terminateWindowsProcessTree(owner, `PTY bridge process tree ${child.pid}`)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      const ownerUnavailable = error instanceof Error && error.message.includes(`owner ${child.pid} unavailable`)
      if (code !== "owner_identity_mismatch" && ownerUnavailable && (bridgeExited(child) || (await waitForBridgeExit(child, 250)))) {
        return
      }
      throw error
    }
    return
  }
  child.kill("SIGKILL")
  if (await waitForBridgeExit(child, 1_000)) return
  throw new Error(`PTY bridge process ${child.pid} did not exit after SIGKILL`)
}

async function terminateBridgeChild(child: ChildProcess, owner: ProcessIdentity | undefined) {
  if (bridgeExited(child)) return
  bridgeMessage(child, { type: "kill" })
  child.stdin?.end()
  if (await waitForBridgeExit(child, 2_000)) return
  if (process.platform === "win32") return forceKillBridgeChild(child, owner)
  child.kill("SIGTERM")
  if (await waitForBridgeExit(child, 1_000)) return
  await forceKillBridgeChild(child, owner)
}

async function waitForBridgeSpawn(child: ChildProcess, executable: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      child.off("spawn", onSpawn)
      child.off("error", onError)
      child.off("exit", onExit)
    }
    const onSpawn = () => {
      cleanup()
      resolve()
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup()
      reject(new Error(`PTY bridge ${executable} exited before startup with ${signal ?? code}`))
    }
    child.once("spawn", onSpawn)
    child.once("error", onError)
    child.once("exit", onExit)
  })
}

export async function nodeBridgePtyProcess(input: {
  bridges: PtyBridgeOwner
  signal: AbortSignal
  command: PtyPreparedCommand
  cols: number
  rows: number
  env: Record<string, string>
}): Promise<HostProcess> {
  const runtime = await awaitWithAbort(resolvePtyNodeRuntime(), input.signal)
  input.signal.throwIfAborted()
  const payload = Buffer.from(
    JSON.stringify({
      command: input.command.command,
      args: input.command.args,
      cwd: input.command.cwd,
      cols: input.cols,
      rows: input.rows,
      nodePtyRequirePath: runtime.nodePtyRequirePath,
    }),
    "utf8",
  ).toString("base64")
  const child = nodeSpawn(runtime.nodeExecutable, ["-e", NODE_BRIDGE_SCRIPT, payload], {
    cwd: runtime.cwd,
    env: input.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  let owner: ProcessIdentity | undefined
  try {
    const spawned = waitForBridgeSpawn(child, runtime.nodeExecutable)
    if (process.platform === "win32" && child.pid) owner = observedProcessOccurrence(child.pid)
    await awaitWithAbort(spawned, input.signal)
    if (process.platform === "win32" && child.pid && !owner) owner = observedProcessOccurrence(child.pid)
    return await attachBridge(child, owner, runtime.nodeExecutable, input.signal)
  } catch (error) {
    return input.bridges.failedStart(error, () => forceKillBridgeChild(child, owner))
  }
}

async function attachBridge(
  child: ReturnType<typeof nodeSpawn>,
  owner: ProcessIdentity | undefined,
  executable: string,
  signal: AbortSignal,
): Promise<HostProcess> {
  child.stdin?.on("error", () => {
    // The Pseudo Terminal (PTY) child may exit before a late kill/input message reaches stdin.
  })
  const dataHandlers: Array<(chunk: string) => void> = []
  const errorHandlers: Array<(error: Error) => void> = []
  const exitHandlers: ExitHandler[] = []
  const pendingData: string[] = []
  const pendingErrors: Error[] = []
  let pendingExit: { exitCode: number | null } | undefined
  let exited = false
  let bridgeReadySettled = false
  let terminalPID = 0
  let resolveBridgeReady: (() => void) | undefined
  let rejectBridgeReady: ((error: Error) => void) | undefined
  const bridgeReady = new Promise<void>((resolve, reject) => {
    resolveBridgeReady = () => {
      if (bridgeReadySettled) return
      bridgeReadySettled = true
      resolve()
    }
    rejectBridgeReady = (error) => {
      if (bridgeReadySettled) return
      bridgeReadySettled = true
      reject(error)
    }
  })

  const emitData = (chunk: string) => {
    if (dataHandlers.length === 0) {
      pendingData.push(chunk)
      return
    }
    for (const handler of dataHandlers) handler(chunk)
  }

  const emitError = (error: Error) => {
    if (errorHandlers.length === 0) {
      pendingErrors.push(error)
      return
    }
    for (const handler of errorHandlers) handler(error)
  }

  const emitExit = (event: { exitCode: number | null }) => {
    if (exitHandlers.length === 0) {
      pendingExit = event
      return
    }
    for (const handler of exitHandlers) handler(event)
  }

  let bridgeStderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk) => {
    const text = String(chunk)
    if (bridgeStderr.length < 4096) {
      bridgeStderr += text.slice(0, 4096 - bridgeStderr.length)
    }
    if (bridgeReadySettled) {
      log.warn("PTY bridge emitted stderr after startup", { text: text.slice(0, 400) })
    }
  })

  const reader = createInterface({ input: child.stdout!, crlfDelay: Infinity })
  reader.on("line", (line) => {
    let message:
      | { type: "ready"; pid: number }
      | { type: "startup_error"; error: string }
      | { type: "data"; data: string }
      | { type: "exit"; exitCode: number | null }
      | { type: "error"; error: string }
    try {
      message = JSON.parse(line) as typeof message
    } catch (error) {
      const parseError = new Error(
        `PTY bridge emitted invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      )
      log.warn("PTY bridge emitted non-JSON stdout line", { line: line.slice(0, 200), error: parseError.message })
      if (!bridgeReadySettled) {
        rejectBridgeReady?.(parseError)
      } else {
        emitError(parseError)
      }
      return
    }
    if (message.type === "ready") {
      if (!Number.isSafeInteger(message.pid) || message.pid <= 0) {
        rejectBridgeReady?.(new Error("Invalid PTY bridge ready process identity"))
        return
      }
      terminalPID = message.pid
      resolveBridgeReady?.()
      return
    }
    if (message.type === "startup_error") {
      rejectBridgeReady?.(new Error(`PTY bridge startup failed: ${message.error}`))
      return
    }
    if (message.type === "data") {
      emitData(message.data)
    }
    if (message.type === "error") {
      emitError(new Error(message.error))
    }
    if (message.type === "exit" && !exited) {
      exited = true
      emitExit({ exitCode: message.exitCode })
    }
  })
  child.on("close", (exitCode) => {
    const firstStderrLine = bridgeStderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("at "))
    const detail = firstStderrLine ? `: ${firstStderrLine.slice(0, 240)}` : ""
    rejectBridgeReady?.(new Error(`PTY bridge ${executable} exited before PTY startup with ${exitCode}${detail}`))
    if (exited) return
    exited = true
    emitExit({ exitCode })
  })
  child.on("error", (error) => {
    rejectBridgeReady?.(error)
    if (bridgeReadySettled) emitError(error)
  })

  await awaitWithAbort(bridgeReady, signal)
  signal.throwIfAborted()

  let termination: Promise<void> | undefined
  return {
    pid: terminalPID,
    write: (data) => bridgeMessage(child, { type: "input", data }),
    resize: (cols, rows) => bridgeMessage(child, { type: "resize", cols, rows }),
    kill: () => {
      if (termination) return termination
      const operation = terminateBridgeChild(child, owner)
      termination = operation
      void operation.catch(() => {
        if (termination === operation) {
          termination = undefined
        }
      })
      return operation
    },
    onData: (handler) => {
      dataHandlers.push(handler)
      for (const chunk of pendingData.splice(0)) handler(chunk)
    },
    onError: (handler) => {
      errorHandlers.push(handler)
      for (const error of pendingErrors.splice(0)) handler(error)
    },
    onExit: (handler) => {
      exitHandlers.push(handler)
      if (pendingExit) handler(pendingExit)
    },
  }
}
