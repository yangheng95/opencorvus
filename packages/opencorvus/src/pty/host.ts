import type { PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { createInterface } from "node:readline"
import fs from "node:fs/promises"
import path from "node:path"
import {
  browserNodeExecutableName,
  isBunExecutable,
  packagedBrowserNodeRuntimePaths,
} from "@/browser/runtime/node-sidecar"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database } from "@/storage/db"
import { runtimePackageRequire } from "@/runtime/package-require"
import { observedProcessOccurrence } from "@/runtime/process-occurrence"
import { terminateWindowsProcessTree, type ProcessIdentity } from "@/shell/process-supervisor/windows-helper"
import { awaitWithAbort } from "@/util/abort"
import { Log } from "@/util/log"

const MAX_BUFFER_BYTES = 1_000_000
const BUFFER_CHUNK = 64 * 1024
const encoder = new TextEncoder()
const log = Log.create({ service: "pty" })
const NODE_BRIDGE_SCRIPT = String.raw`
const readline = require("node:readline")

const payload = JSON.parse(Buffer.from(process.argv[1], "base64").toString("utf8"))
const Pty = require(payload.nodePtyRequirePath)
let readySent = false
let exiting = false
function send(message, flushed) {
  process.stdout.write(JSON.stringify(message) + "\n", flushed)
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

type HostStatus = "idle" | "running" | "exited"
type PtyExitEvent = { exitCode: number | null }
type ExitHandler = (event: PtyExitEvent) => void

interface HostConnection {
  send(chunk: string | Uint8Array<ArrayBuffer>): void
  close(event: PtyStreamEnd): void
}

interface HostProcess {
  pid: number
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): Promise<void>
  onData(handler: (chunk: string) => void): void
  onError(handler: (error: Error) => void): void
  onExit(handler: ExitHandler): void
}

interface HostSession {
  id: string
  title: string
  command: PtyPreparedCommand
  process: HostProcess | null
  status: HostStatus
  cols: number
  rows: number
  buffer: string
  bufferCursor: number
  cursor: number
  connections: Set<HostConnection>
  exitHandlers: Set<ExitHandler>
  exitCode: number | null
  createdAt: number
  updatedAt: number
}

export interface PtyPreparedCommand {
  command: string
  args: string[]
  cwd: string
  directory: string
  url?: string
  port?: number
  hostname?: string
  /** Complete child environment, including any caller-approved inheritance. */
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

const state = createInstanceState(
  () => ({
    sessions: new Map<string, HostSession>(),
    bridges: new PtyBridgeOwner(),
  }),
  async (s) => {
    const failures: unknown[] = []
    try {
      await s.bridges.stop()
    } catch (error) {
      failures.push(error)
    }
    for (const session of s.sessions.values()) {
      try {
        await closeSession(session, "PTY host stopped")
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `PTY host cleanup failed for ${failures.length} owner(s)`)
    }
    s.sessions.clear()
  },
  "pty-host",
)

function meta({ cursor, from, truncated }: ReturnType<typeof readPtyBuffer>) {
  const json = JSON.stringify({ cursor, from, truncated })
  const bytes = encoder.encode(json)
  const out = new Uint8Array(bytes.length + 1)
  out[0] = 0
  out.set(bytes, 1)
  return out
}

function appendBuffer(session: HostSession, chunk: string) {
  session.cursor += chunk.length
  session.buffer += chunk
  while (Buffer.byteLength(session.buffer, "utf8") > MAX_BUFFER_BYTES) {
    const remove = Math.max(1, Math.floor(session.buffer.length / 4))
    session.buffer = sliceUtf16(session.buffer, remove)
    session.bufferCursor = session.cursor - session.buffer.length
  }
  session.updatedAt = Date.now()
  for (const connection of session.connections) {
    try {
      connection.send(chunk)
    } catch {
      session.connections.delete(connection)
    }
  }
}

export function readPtyBuffer(session: Pick<HostSession, "cursor" | "buffer" | "bufferCursor">, cursor = 0) {
  const end = session.cursor
  const requested = cursor === -1 ? end : Number.isSafeInteger(cursor) ? Math.max(0, cursor) : 0
  const data = sliceUtf16(session.buffer, Math.max(0, requested - session.bufferCursor))
  return { data, cursor: end, from: end - data.length, truncated: requested < session.bufferCursor }
}

function info(session: HostSession | null) {
  if (!session) {
    return {
      id: null,
      running: false,
      status: "idle" as const,
      cols: null,
      rows: null,
      url: null,
      directory: Instance.current()?.directory ?? null,
      title: null,
      command: null,
      args: null,
      pid: null,
      exitCode: null,
      createdAt: null,
      updatedAt: null,
    }
  }
  return {
    id: session.id,
    running: session.status === "running" && !!session.process,
    status: session.status,
    cols: session.cols,
    rows: session.rows,
    url: session.command.url,
    directory: session.command.directory,
    title: session.title,
    command: session.command.command,
    args: session.command.args,
    pid: session.process?.pid ?? 0,
    exitCode: session.exitCode,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

async function closeSession(session: HostSession, reason: string) {
  const closeFailures: unknown[] = []
  for (const connection of [...session.connections]) {
    try {
      connection.close({ type: "close", code: 1000, reason })
      session.connections.delete(connection)
    } catch (error) {
      closeFailures.push(error)
    }
  }
  const process = session.process
  let processFailure: unknown
  try {
    await process?.kill()
  } catch (error) {
    processFailure = error
  }
  if (!processFailure) {
    if (session.process === process) session.process = null
    session.status = "exited"
    session.updatedAt = Date.now()
  }
  const failures = [...closeFailures, ...(processFailure ? [processFailure] : [])]
  if (failures.length > 0) {
    throw new AggregateError(failures, `PTY session ${session.id} cleanup failed`)
  }
}

function assertSize(cols: number, rows: number) {
  if (!Number.isInteger(cols) || cols < 1 || cols > 500) throw new Error("cols must be an integer from 1 to 500")
  if (!Number.isInteger(rows) || rows < 1 || rows > 200) throw new Error("rows must be an integer from 1 to 200")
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

function bridgeMessage(child: ChildProcess, message: unknown) {
  if (!child.stdin?.writable || child.stdin.destroyed || child.exitCode !== null) return
  try {
    child.stdin.write(JSON.stringify(message) + "\n")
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

async function nodeBridgePtyProcess(input: {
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


async function spawnPrepared(owner: ReturnType<typeof state>, signal: AbortSignal, input: {
  command: PtyPreparedCommand
  cols: number
  rows: number
  title?: string
  onData?: (id: string, chunk: string) => void
  onExit?: (id: string, event: PtyExitEvent) => void
}) {
  assertSize(input.cols, input.rows)
  const now = Date.now()
  const session: HostSession = {
    id: Identifier.ascending("pty"),
    title: input.title ?? "Pseudo Terminal",
    command: input.command,
    process: null,
    status: "running",
    cols: input.cols,
    rows: input.rows,
    buffer: "",
    bufferCursor: 0,
    cursor: 0,
    connections: new Set(),
    exitHandlers: new Set(),
    exitCode: null,
    createdAt: now,
    updatedAt: now,
  }
  if (input.onExit) session.exitHandlers.add((event) => input.onExit!(session.id, event))
  const env = Object.fromEntries(
    Object.entries({
      ...input.command.env,
      OPENCORVUS_PTY_HOST: "1",
    }).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
  // Long-lived PTY child listeners outlive the creating HTTP request lease; detach
  // them from request-scoped Instance/Database AsyncLocalStorage contexts on spawn.
  const proc = await Database.runOutsideContext(() =>
    runOutsideInstanceContext(() =>
      nodeBridgePtyProcess({
        bridges: owner.bridges,
        signal,
        command: input.command,
        cols: input.cols,
        rows: input.rows,
        env,
      }),
    ),
  )
  session.process = proc
  proc.onData((chunk) => {
    appendBuffer(session, chunk)
    input.onData?.(session.id, chunk)
  })
  proc.onError((error) => {
    log.warn("PTY process error", {
      id: session.id,
      command: session.command.command,
      error,
    })
    appendBuffer(session, `\r\n[PTY error] ${error.message}\r\n`)
  })
  proc.onExit((event) => {
    session.status = "exited"
    session.process = null
    session.exitCode = event.exitCode
    session.updatedAt = Date.now()
    for (const connection of [...session.connections]) {
      try {
        connection.close({ type: "exit", exitCode: event.exitCode })
        session.connections.delete(connection)
      } catch (error) {
        log.warn("PTY connection close failed after process exit", {
          id: session.id,
          error,
        })
      }
    }
    for (const handler of session.exitHandlers) {
      try {
        handler(event)
      } catch (error) {
        log.warn("PTY exit handler failed", {
          id: session.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    session.exitHandlers.clear()
    if (session.connections.size === 0 && owner.sessions.get(session.id) === session) {
      owner.sessions.delete(session.id)
    }
  })
  return session
}

export namespace PtyHost {
  export type Info = ReturnType<typeof info>
  export type PreparedConnection = {
    attach(input: HostConnection): {
      onMessage(data: string): void
      onClose(): void
    }
  }

  export async function startPrepared(input: {
    signal?: AbortSignal
    command: PtyPreparedCommand
    cols?: number
    rows?: number
    title?: string
    onData?: (id: string, chunk: string) => void
    onExit?: (id: string, event: PtyExitEvent) => void
  }) {
    const s = state()
    return s.bridges.start(input.signal, async (signal) => {
      const session = await spawnPrepared(s, signal, {
        ...input, cols: input.cols ?? 100, rows: input.rows ?? 30,
      })
      if (session.status === "running") s.sessions.set(session.id, session)
      return info(session)
    })
  }

  export function list() {
    return Array.from(state().sessions.values()).map((session) => info(session))
  }

  export function get(id: string) {
    return info(state().sessions.get(id) ?? null)
  }

  export function preparePtyConnect(input: { id: string; cursor?: number }): PreparedConnection {
    const s = state()
    const session = s.sessions.get(input.id)
    if (!session?.process || session.status !== "running" || session.id !== input.id) {
      throw new Error("PTY session not found")
    }
    return {
      attach(connection) {
        if (!session.process || session.status !== "running") {
          connection.close(session.status === "exited"
            ? { type: "exit", exitCode: session.exitCode }
            : { type: "close", code: 4404, reason: "PTY session is not running" })
          return {
            onMessage() {},
            onClose() {},
          }
        }
        const retained = readPtyBuffer(session, input.cursor)
        session.connections.add(connection)
        if (retained.data) {
          for (let i = 0; i < retained.data.length;) {
            const chunk = sliceUtf16(retained.data, i, i + BUFFER_CHUNK)
            connection.send(chunk)
            i += chunk.length
          }
        }
        connection.send(meta(retained))
        return {
          onMessage(data) {
            if (!session.process || session.status !== "running") return
            session.process.write(data)
            session.updatedAt = Date.now()
          },
          onClose() {
            session.connections.delete(connection)
          },
        }
      },
    }
  }

  export function inputPty(input: { id: string; data: string }) {
    const session = state().sessions.get(input.id)
    if (!session?.process || session.status !== "running") return
    session.process.write(input.data)
    session.updatedAt = Date.now()
    return true
  }

  export function rename(input: { id: string; title: string }) {
    const session = state().sessions.get(input.id)
    if (!session || session.id !== input.id) throw new Error("PTY session not found")
    session.title = input.title
    session.updatedAt = Date.now()
    return info(session)
  }

  export function resizePty(input: { id: string; cols: number; rows: number }) {
    assertSize(input.cols, input.rows)
    const session = state().sessions.get(input.id)
    if (!session?.process || session.status !== "running") throw new Error("PTY session not found")
    session.process.resize(input.cols, input.rows)
    session.cols = input.cols
    session.rows = input.rows
    session.updatedAt = Date.now()
    return info(session)
  }

  export async function remove(input: { id: string }) {
    const s = state()
    const session = s.sessions.get(input.id)
    if (!session) return true
    await closeSession(session, "PTY session removed")
    s.sessions.delete(input.id)
    return true
  }
}
