import { ProcessSupervisor } from "@/shell/process-supervisor"
import { type Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js"
import { PassThrough, type Stream } from "node:stream"
import { type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { type StdioServerParameters, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js"
import { type ProcessAuthority } from "./contracts"

const STDIO_GRACEFUL_CLOSE_TIMEOUT_MS = 5_000

function supervisorStreamClosed(stream: NodeJS.ReadableStream | NodeJS.WritableStream | null): boolean {
  if (!stream) return true
  const state = stream as {
    closed?: boolean
    destroyed?: boolean
  }
  return Boolean(state.closed || state.destroyed)
}

async function waitForSupervisorStreamClose(
  stream: NodeJS.ReadableStream | NodeJS.WritableStream | null,
  label: string,
) {
  if (supervisorStreamClosed(stream)) return
  const closed = Promise.withResolvers<void>()
  const onClose = () => closed.resolve()
  stream?.once("close", onClose)
  try {
    await ProcessSupervisor.awaitWithTimeout(
      closed.promise,
      ProcessSupervisor.TERMINATION_EXIT_TIMEOUT_MS,
      `${label} did not close after process exit`,
    )
  } finally {
    stream?.off("close", onClose)
  }
}

export class StdioTransportClosedError extends Error {
  override name = "StdioTransportClosedError"
  constructor() { super("MCP stdio transport closed") }
}

export class SupervisedStdioClientTransport implements Transport {
  private readBuffer = new ReadBuffer()
  private handle?: ProcessSupervisor.Handle
  private lastHandle?: ProcessSupervisor.Handle
  private startup?: Promise<void>
  private readonly closed = new AbortController()
  private closePromise?: Promise<void>
  private stdinEnded = false
  private processDisposed = false
  private exitObserved?: Promise<void>
  private stderrStream: PassThrough | Stream | null = null

  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  constructor(
    private readonly server: StdioServerParameters,
    private readonly processAuthority: ProcessAuthority,
  ) {
    if (server.stderr === "pipe" || server.stderr === "overlapped") {
      this.stderrStream = new PassThrough()
    } else if (server.stderr && typeof server.stderr === "object") {
      this.stderrStream = server.stderr
    }
  }

  get stderr(): Stream | null {
    return this.stderrStream
  }

  get pid(): number | null {
    return this.handle?.pid ?? null
  }

  async start(): Promise<void> {
    if (this.startup || this.closed.signal.aborted)
      throw new Error("SupervisedStdioClientTransport already started or closed.")
    this.startup = this.spawn()
    await this.startup
    if (this.closed.signal.aborted) {
      await this.close()
      throw new StdioTransportClosedError()
    }
  }

  private async spawn() {
    const command = {
      executable: this.server.command,
      args: this.server.args ?? [],
      cwd: this.server.cwd,
      env: {
        ...getDefaultEnvironment(),
        ...this.server.env,
      },
      stdin: "pipe" as const,
      owner: "mcp-stdio",
    }
    const handle =
      this.processAuthority.kind === "task"
        ? await ProcessSupervisor.spawnTaskCommand(
            { taskID: this.processAuthority.taskID, cwd: this.processAuthority.cwd },
            command,
          )
        : await ProcessSupervisor.spawnHostCommand({ ...command, cwd: this.processAuthority.cwd })
    if (!this.closed.signal.aborted) this.handle = handle
    this.lastHandle = handle
    handle.stdin?.on("error", (error) => {
      if (!this.closed.signal.aborted) this.onerror?.(error)
    })
    handle.stdout?.on("data", (chunk: Buffer) => {
      this.readBuffer.append(chunk)
      this.processReadBuffer()
    })
    handle.stdout?.on("error", (error) => {
      this.onerror?.(error)
    })
    handle.stderr?.on("data", (chunk: Buffer) => {
      if (writableSupervisorStream(this.stderrStream)) {
        this.stderrStream.write(chunk)
      } else if (this.server.stderr === undefined || this.server.stderr === "inherit") {
        process.stderr.write(chunk)
      }
    })
    handle.stderr?.on("error", (error) => {
      this.onerror?.(error)
    })
    this.exitObserved = handle.exited
      .then(
        () => undefined,
        (error) => {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)))
        },
      )
      .finally(() => {
        this.closed.abort(new StdioTransportClosedError())
        if (this.handle === handle) this.handle = undefined
        if (this.stderrStream instanceof PassThrough) this.stderrStream.end()
        this.onclose?.()
      })
  }

  private processReadBuffer() {
    while (true) {
      try {
        const message = this.readBuffer.readMessage()
        if (message === null) break
        this.onmessage?.(message)
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  async close(): Promise<void> {
    this.closed.abort(new StdioTransportClosedError())
    this.closePromise ??= this.closeOnce().catch((error) => {
      this.closePromise = undefined
      throw error
    })
    return this.closePromise
  }

  private async closeOnce(): Promise<void> {
    // start() reports spawn failure to its caller. Close joins the physical
    // spawn only, so a late handle is disposed by this same retryable owner.
    await this.startup?.catch(() => undefined)
    const handle = this.handle ?? this.lastHandle
    this.handle = undefined
    this.readBuffer.clear()
    if (!handle) return
    if (!this.stdinEnded) {
      if (handle.stdin?.writable) handle.stdin.end()
      this.stdinEnded = true
      await ProcessSupervisor.awaitWithTimeout(
        handle.exited,
        STDIO_GRACEFUL_CLOSE_TIMEOUT_MS,
        `MCP stdio process ${handle.pid} did not exit after stdin close`,
      ).catch(() => undefined)
    }
    if (!this.processDisposed) {
      await ProcessSupervisor.disposeAndWaitForExit(handle, `MCP stdio process ${handle.pid}`)
      this.processDisposed = true
    }
    await this.exitObserved

    await Promise.all([
      waitForSupervisorStreamClose(handle.stdin, `MCP stdio process ${handle.pid} stdin`),
      waitForSupervisorStreamClose(handle.stdout, `MCP stdio process ${handle.pid} stdout`),
      waitForSupervisorStreamClose(handle.stderr, `MCP stdio process ${handle.pid} stderr`),
    ])
    await settleClosedProcessHandle()
    this.lastHandle = undefined
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      const stdin = this.handle?.stdin
      const signal = this.closed.signal
      if (!stdin || signal.aborted || supervisorStreamClosed(stdin)) {
        reject(new StdioTransportClosedError())
        return
      }
      let settled = false
      const finish = (error?: unknown) => {
        if (settled) return
        settled = true
        stdin.off("drain", drain)
        stdin.off("close", closed)
        stdin.off("error", finish)
        signal.removeEventListener("abort", closed)
        if (error === undefined) resolve()
        else reject(error)
      }
      const drain = () => finish()
      const closed = () => finish(new StdioTransportClosedError())
      stdin.once("close", closed)
      stdin.once("error", finish)
      signal.addEventListener("abort", closed, { once: true })
      try {
        let flushed = false
        let waitingDrain = false
        const maybeResolve = () => {
          if (flushed && !waitingDrain) finish()
        }
        const ok = stdin.write(serializeMessage(message), (writeError?: Error | null) => {
          if (writeError) {
            finish(writeError)
            return
          }
          flushed = true
          maybeResolve()
        })
        if (!ok) {
          waitingDrain = true
          stdin.once("drain", () => {
            waitingDrain = false
            maybeResolve()
          })
        }
      } catch (error) {
        finish(error)
      }
    })
  }
}

type WritableSupervisorStream = Stream & {
  write(chunk: Buffer): boolean
}

function writableSupervisorStream(stream: PassThrough | Stream | null): stream is WritableSupervisorStream {
  return !!stream && typeof (stream as WritableSupervisorStream).write === "function"
}

async function settleClosedProcessHandle() {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}
