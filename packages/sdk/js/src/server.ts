import { randomUUID } from "node:crypto"
import { ProcessAbortedError, ProcessDeadlineExceededError } from "@opencorvus-ai/util/process"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
export { StartupReceiptError } from "./startup-receipt.js"
import { StartupReceiptError, createStartupReceiptChannel, type StartupReceipt } from "./startup-receipt.js"
import { type ConfigGetResponse } from "./gen/types.gen.js"
import { DEFAULT_SERVER_HOST, DEFAULT_SERVER_PORT } from "./defaults.js"
import { BoundedDiagnosticTail } from "./server-diagnostic-tail.js"

type Config = ConfigGetResponse

/** A server-reported launch failure, including the recovery evidence from this occurrence. */
export class ServerStartupError extends Error {
  override readonly name = "ServerStartupError"
  readonly errorCode?: string
  readonly databasePath?: string
  readonly backupPath?: string

  constructor(receipt: Extract<StartupReceipt, { outcome: "failed" }>) {
    super(receipt.error)
    this.errorCode = receipt.errorCode
    this.databasePath = receipt.databasePath
    this.backupPath = receipt.backupPath
  }
}

export type ServerOptions = {
  username?: string
  password?: string
  hostname?: string
  port?: number
  signal?: AbortSignal
  timeout?: number
  config?: Config
}

export type OpenCorvusServer = {
  url: string
  close(): Promise<void>
}

export function combineServerStartupFailures(primary: unknown, cleanupFailures: readonly unknown[]): unknown {
  const flattenedCleanup = cleanupFailures.flatMap((failure) =>
    failure instanceof AggregateError ? Array.from(failure.errors) : [failure],
  )
  const failures = Array.from(new Set([primary, ...flattenedCleanup]))
  return failures.length === 1 ? primary : new AggregateError(failures, "Server startup and cleanup failed")
}

function resolveCommand() {
  return process.env.OPENCORVUS_BIN_PATH || "opencorvus"
}

export async function createOpenCorvusServer(options?: ServerOptions): Promise<OpenCorvusServer> {
  const env = { ...process.env }
  if (options?.username !== undefined) env.OPENCORVUS_SERVER_USERNAME = options.username
  if (options?.password !== undefined) env.OPENCORVUS_SERVER_PASSWORD = options.password
  const hostname = options?.hostname === undefined ? DEFAULT_SERVER_HOST : options.hostname.trim()
  const port = options?.port ?? options?.config?.server?.port ?? DEFAULT_SERVER_PORT
  const startupTimeoutMs = options?.timeout ?? 5_000
  if (!hostname) {
    throw new RangeError("createOpenCorvusServer requires a non-empty hostname")
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`createOpenCorvusServer requires port to be an integer in [0, 65535], got ${port}`)
  }
  if (!Number.isFinite(startupTimeoutMs) || startupTimeoutMs <= 0) {
    throw new RangeError(
      `createOpenCorvusServer requires timeout to be a positive finite number, got ${startupTimeoutMs}`,
    )
  }
  options = {
    ...options,
    hostname,
    port,
    timeout: startupTimeoutMs,
  }

  // Readiness is a framed receipt this launcher owns, never a line of the
  // server's human output.
  const startupOccurrenceID = randomUUID()
  const receipt = await createStartupReceiptChannel(startupOccurrenceID)
  const startupDeadlineAt = Date.now() + startupTimeoutMs
  let openedServer: OpenCorvusServer | undefined
  let cleanupAdmittedProcess: (() => Promise<void>) | undefined
  try {
    const args = [
      `serve`,
      `--hostname=${options.hostname}`,
      `--port=${options.port}`,
      `--startup-receipt=${receipt.path}`,
      `--startup-occurrence=${startupOccurrenceID}`,
    ]
    if (options.config?.logLevel) args.push(`--log-level=${options.config.logLevel}`)
    const config = options.config === undefined ? env.OPENCORVUS_CONFIG_CONTENT : JSON.stringify(options.config)

    let proc: Awaited<ReturnType<typeof NodeProcess.spawn>>
    try {
      proc = await NodeProcess.spawn({
        command: { executable: resolveCommand(), args },
        ownership: "owned_tree",
        terminateChildrenOnRootExit: true,
        signal: options.signal,
        deadlineAt: startupDeadlineAt,
        env: {
          ...env,
          ...(config === undefined ? {} : { OPENCORVUS_CONFIG_CONTENT: config }),
        },
      })
    } catch (error) {
      if (error instanceof ProcessDeadlineExceededError)
        throw new Error(`Timeout waiting for server to start after ${startupTimeoutMs}ms`)
      if (error instanceof ProcessAbortedError) throw new Error("Aborted")
      throw error
    }
    // Give the host one turn to publish any immediate child error/exit before
    // readiness polling and the startup deadline begin competing for I/O.
    await new Promise<void>((resolve) => setImmediate(resolve))
    let stopTask: Promise<void> | undefined
    let outputObservationSettled: Promise<void> = Promise.resolve()
    const stopProcess = () => {
      if (!stopTask) {
        stopTask = Promise.allSettled([proc.dispose(), outputObservationSettled])
          .then((outcomes) => {
            const failures = Array.from(
              new Set(outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))),
            )
            if (failures.length === 1) throw failures[0]
            if (failures.length > 1) throw new AggregateError(failures, "Server process and output cleanup failed")
          })
          // `close` proves the child and pipes settled; one host turn then
          // releases the adapter's libuv registrations before another server
          // occurrence can be admitted in this process.
          .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
          .then(() => undefined)
      }
      return stopTask
    }
    cleanupAdmittedProcess = stopProcess

    const url = await new Promise<string>((resolve, reject) => {
      let state: "pending" | "stopping_failure" | "ready" | "failed" = "pending"
      const diagnostics = new BoundedDiagnosticTail()
      const receiptObservation = new AbortController()
      const cleanupStartup = () => {
        receiptObservation.abort()
      }
      const withDiagnostics = (error: Error) => {
        const diagnostic = diagnostics.snapshot()
        if (diagnostic.text.trim()) {
          error.message += diagnostic.truncated
            ? `\nServer output (truncated=true, retained_bytes=${diagnostic.retainedBytes}): ${diagnostic.text}`
            : `\nServer output: ${diagnostic.text}`
        }
        return error
      }
      const failStartupAfterCleanup = (error: Error) => {
        if (state !== "pending") return
        state = "stopping_failure"
        cleanupStartup()
        void stopProcess().then(
          () => {
            state = "failed"
            reject(withDiagnostics(error))
          },
          () => {
            state = "failed"
            // The outer startup owner joins this memoized cleanup exactly once
            // and constructs the ordered primary+cleanup failure contract.
            reject(withDiagnostics(error))
          },
        )
      }
      const finishStartup = (serverUrl: string) => {
        if (state !== "pending") return
        const release = proc.releaseControls()
        if (release !== "released") {
          failStartupAfterCleanup(
            new Error(
              release === "deadline_exceeded"
                ? `Timeout waiting for server to start after ${startupTimeoutMs}ms`
                : "Aborted",
            ),
          )
          return
        }
        state = "ready"
        cleanupStartup()
        diagnostics.clear()
        // The caller signal and timeout own startup admission only. Once the
        // framed readiness receipt is accepted, normal server lifetime is
        // governed exclusively by `close()`.
        resolve(serverUrl)
      }
      // Server output is retained for diagnostics only; it decides nothing.
      const observeOutput = async (source: typeof proc.stdout) => {
        if (!source) return
        const append = diagnostics.stream()
        try {
          for await (const chunk of source) {
            if (state === "pending" || state === "stopping_failure") append(chunk)
          }
        } finally {
          if (state === "pending" || state === "stopping_failure") append()
        }
      }
      void receipt.wait(receiptObservation.signal).then(
        (published) => {
          if (receiptObservation.signal.aborted) return
          if (published.outcome === "listening") {
            if (published.pid !== proc.pid) {
              failStartupAfterCleanup(
                new StartupReceiptError(`Server startup receipt pid ${published.pid} does not match spawned process ${proc.pid}`),
              )
              return
            }
            finishStartup(published.url)
          } else failStartupAfterCleanup(new ServerStartupError(published))
        },
        (error) => {
          if (!receiptObservation.signal.aborted)
            failStartupAfterCleanup(error instanceof Error ? error : new Error(String(error)))
        },
      )
      outputObservationSettled = Promise.all([
        observeOutput(proc.stdout),
        observeOutput(proc.stderr),
      ]).then(() => undefined)
      void outputObservationSettled.catch((error) =>
        failStartupAfterCleanup(error instanceof Error ? error : new Error(String(error))),
      )
      void proc.terminal.then(
        (terminal) => {
          if (state !== "pending") return
          if (terminal.reason === "deadline_exceeded") {
            failStartupAfterCleanup(new Error(`Timeout waiting for server to start after ${startupTimeoutMs}ms`))
            return
          }
          if (terminal.reason === "aborted") {
            failStartupAfterCleanup(new Error("Aborted"))
            return
          }
          // A failed launch can publish and exit between receipt polls. Once the
          // process is gone, only a failure receipt can explain its exit.
          cleanupStartup()
          void receipt.read().then(
            (published) =>
              failStartupAfterCleanup(
                published?.outcome === "failed"
                  ? new ServerStartupError(published)
                  : new Error(`Server exited with code ${terminal.exitCode}`),
              ),
            (error) => failStartupAfterCleanup(error instanceof Error ? error : new Error(String(error))),
          )
        },
        (error) => failStartupAfterCleanup(error instanceof Error ? error : new Error(String(error))),
      )
    })

    openedServer = {
      url,
      async close() {
        await stopProcess()
      },
    }
  } catch (error) {
    const cleanupFailures: unknown[] = []
    try {
      await cleanupAdmittedProcess?.()
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError)
    }
    try {
      await receipt.dispose()
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError)
    }
    if (cleanupFailures.length) throw combineServerStartupFailures(error, cleanupFailures)
    throw error
  }
  try {
    // The launcher owns the receipt channel on EVERY exit path: a timeout,
    // a child that died, a spawn error and an abort each leave a directory
    // holding the bound URL behind otherwise.
    await receipt.dispose()
  } catch (cleanupError) {
    try {
      await openedServer?.close()
    } catch (processCleanupError) {
      throw new AggregateError(
        [cleanupError, processCleanupError],
        "Server receipt and admitted process cleanup failed",
      )
    }
    throw cleanupError
  }
  return openedServer!
}
