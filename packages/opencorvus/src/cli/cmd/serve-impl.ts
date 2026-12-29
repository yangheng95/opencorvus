import { local } from "../interactive/i18n"
import { CliValidationTypeError } from "../error"
import { coerceSingleString, parseCliPositiveInt } from "./attach-options"
import { ExitCode } from "../exit"
import { setStartupRecoveryHealth } from "../../server/health"
import { Scheduler } from "../../scheduler"
import { Server } from "../../server/server"
import * as fsp from "node:fs/promises"
import { renameSync, rmSync, writeFileSync, writeSync } from "node:fs"
import path from "node:path"
import { resolveNetworkOptions, type NetworkOptions } from "../network"
import { Flag } from "../../flag/flag"
import {
  clearServerShutdownHandler,
  registerServerShutdownHandler,
  type ServerShutdownRequest,
} from "../../server/shutdown"
import { recordCurrentProcessShutdownRequest } from "../../runtime/process-occurrence"
import { ProcessSupervisor } from "../../shell/process-supervisor"
import {
  childRestartHandoff,
  beginRestartHandoff,
  sendRestartHandoffMessage,
  waitForReleasedListener,
  waitForRestartBind,
} from "../../server/restart-handoff"
import { clearServerRestartHandler, registerServerRestartHandler, type RestartHandler } from "../../server/restart"
import { settleRuntimeAndQuiesceListener, stopServerWithTimeout } from "../../server/stop"
import { ManagedServerLifecycle } from "../../server/managed-server-lifecycle"
import { assertStartedTaskProjectRecoverySucceeded, recoverStartedTaskExecutions } from "../../engine/host-recovery"
import { Instance } from "../../project/instance"
import type { ArgumentsCamelCase } from "yargs"
import { Database } from "../../storage/db"
import { extractDatabaseFailureDiagnostics } from "../../storage/db-errors"
import {
  listenWithRecoveredServerRuntime,
  settleRecoveringServerRuntime,
  type ServerStartupProgress,
} from "../server-runtime"

/** Hide the console window on Windows using Win32 API. */
function hideConsoleWindow() {
  if (process.platform !== "win32") return
  try {
    const { dlopen, FFIType } = require("bun:ffi")
    const kernel32 = dlopen("kernel32.dll", {
      GetConsoleWindow: { returns: FFIType.ptr, args: [] },
    })
    const user32 = dlopen("user32.dll", {
      ShowWindow: { returns: FFIType.i32, args: [FFIType.ptr, FFIType.i32] },
    })
    const hwnd = kernel32.symbols.GetConsoleWindow()
    if (hwnd) user32.symbols.ShowWindow(hwnd, 0) // SW_HIDE
    kernel32.close()
    user32.close()
  } catch {}
}

export type ServeOptions = NetworkOptions & {
  "project-dir"?: string
  "startup-receipt"?: string
  "startup-occurrence"?: string
  "parent-pid"?: number
  "parent-process-instance-id"?: string
  "watchdog-interval-ms"?: number
}
const SERVE_STOP_TIMEOUT_MILLISECONDS = 5000

function startupReceipt(args: ServeOptions) {
  const target = coerceSingleString("--startup-receipt")(args["startup-receipt"])
  const occurrenceID = coerceSingleString("--startup-occurrence")(args["startup-occurrence"])
  if (target === undefined && occurrenceID === undefined) return
  if (!target || !occurrenceID) {
    throw new CliValidationTypeError(local(
      "--startup-receipt and --startup-occurrence must be provided together",
      "--startup-receipt 和 --startup-occurrence 必须同时提供",
    ))
  }
  return { target, occurrenceID }
}

function managedLifecycleInput(args: ServeOptions) {
  let parent: ReturnType<typeof ManagedServerLifecycle.parentInput>
  try {
    parent = ManagedServerLifecycle.parentInput({
      pid: args["parent-pid"],
      processInstanceID: coerceSingleString("--parent-process-instance-id")(args["parent-process-instance-id"]),
    })
  } catch (error) {
    if (error instanceof CliValidationTypeError) throw error
    throw new CliValidationTypeError(error instanceof Error ? error.message : String(error), { cause: error })
  }
  const watchdogIntervalMilliseconds = parseCliPositiveInt(args["watchdog-interval-ms"], "--watchdog-interval-ms")
  if (!parent && watchdogIntervalMilliseconds !== undefined) {
    throw new CliValidationTypeError(local(
      "--watchdog-interval-ms requires --parent-pid and --parent-process-instance-id",
      "--watchdog-interval-ms 需要同时提供 --parent-pid 和 --parent-process-instance-id",
    ))
  }
  return parent && { ...parent, watchdogIntervalMilliseconds }
}

const STARTUP_RECEIPT_TRANSIENT_REPLACE_CODES = new Set(["EPERM", "EACCES", "EBUSY"])
const STARTUP_RECEIPT_PROGRESS_REPLACE_ATTEMPTS = 6
const STARTUP_RECEIPT_PROGRESS_REPLACE_DELAY_MS = 5
const STARTUP_RECEIPT_TERMINAL_REPLACE_ATTEMPTS = 20
const STARTUP_RECEIPT_TERMINAL_REPLACE_DELAY_MS = 20
const STARTUP_RECEIPT_SYNC_WAIT = new Int32Array(new SharedArrayBuffer(4))

function isTransientReceiptReplaceError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const code = (error as { code?: unknown }).code
  return typeof code === "string" && STARTUP_RECEIPT_TRANSIENT_REPLACE_CODES.has(code)
}

function replaceReceiptFileSync(temporary: string, target: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temporary, target)
      return
    } catch (error) {
      if (!isTransientReceiptReplaceError(error) || attempt + 1 >= STARTUP_RECEIPT_PROGRESS_REPLACE_ATTEMPTS) {
        throw error
      }
      Atomics.wait(STARTUP_RECEIPT_SYNC_WAIT, 0, 0, STARTUP_RECEIPT_PROGRESS_REPLACE_DELAY_MS)
    }
  }
}

async function replaceReceiptFile(temporary: string, target: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fsp.rename(temporary, target)
      return
    } catch (error) {
      if (!isTransientReceiptReplaceError(error) || attempt + 1 >= STARTUP_RECEIPT_TERMINAL_REPLACE_ATTEMPTS) {
        throw error
      }
      await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RECEIPT_TERMINAL_REPLACE_DELAY_MS))
    }
  }
}

export function startupFailureDiagnostics(error: unknown, databasePath = Database.Path()) {
  const diagnostics = extractDatabaseFailureDiagnostics(error)
  if (
    diagnostics.errorCode &&
    !diagnostics.databasePath &&
    /^(SQLITE_|SCHEMA_|DATA_|DATABASE_)/.test(diagnostics.errorCode)
  ) {
    diagnostics.databasePath = databasePath
  }
  return diagnostics
}

// A managed launch owns one atomic terminal replacement. Reserve the occurrence
// before asynchronous I/O so late progress and competing terminal writes cannot win.
const terminalOccurrences = new Set<string>()

export function publishStartupProgressSync(args: ArgumentsCamelCase<ServeOptions>, progress: ServerStartupProgress) {
  const receipt = startupReceipt(args)
  if (!receipt) return
  const { target, occurrenceID } = receipt
  // Only the supervisor's occurrence receipt carries intermediate facts.
  // Other launchers (including the SDK) settle on the first published fact.
  if (
    terminalOccurrences.has(occurrenceID) ||
    path.basename(target) !== `${occurrenceID}.startup.json`
  )
    return
  const temporary = `${target}.${process.pid}.tmp`
  try {
    const body = JSON.stringify({
      schemaVersion: 1,
      occurrenceID,
      outcome: "starting",
      stage: progress.stage,
      ...("from" in progress ? { fromVersion: progress.from, toVersion: progress.to } : {}),
      ...("current" in progress ? { currentVersion: progress.current } : {}),
      updatedAtMs: Date.now(),
    })
    writeFileSync(temporary, body, "utf8")
    replaceReceiptFileSync(temporary, target)
  } catch {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // Neither progress publication nor its cleanup can abort startup.
    }
  }
}

export async function publishStartupReceipt(
  args: ArgumentsCamelCase<ServeOptions>,
  fact:
    | { outcome: "listening"; url: string; pid: number }
    | ({ outcome: "failed"; error: string } & ReturnType<typeof extractDatabaseFailureDiagnostics>),
) {
  const receipt = startupReceipt(args)
  if (!receipt || terminalOccurrences.has(receipt.occurrenceID)) return
  const { target, occurrenceID } = receipt
  const body = JSON.stringify({ schemaVersion: 1, occurrenceID, ...fact })
  const temporary = `${target}.${process.pid}.tmp`
  terminalOccurrences.add(occurrenceID)
  try {
    await fsp.writeFile(temporary, body, "utf8")
    await replaceReceiptFile(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => undefined)
    terminalOccurrences.delete(occurrenceID)
    // The receipt IS the readiness protocol for a managed launch. A publish
    // that fails silently leaves the launcher polling a file that will never
    // appear until it times out and kills a server that is actually serving,
    // so the failure is terminal for this launch rather than a log line.
    throw new Error(
      `Failed to publish the server startup receipt to ${target}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    )
  }
}

export async function completeBoundStartup(
  args: ArgumentsCamelCase<ServeOptions>,
  url: string,
  install: () => Promise<void>,
  cleanup: () => Promise<void>,
) {
  try {
    await install()
    await publishStartupReceipt(args, { outcome: "listening", url, pid: process.pid })
  } catch (error) {
    try {
      await cleanup()
    } catch (releaseError) {
      throw new AggregateError([error, releaseError], "Server startup and listener cleanup failed", { cause: error })
    }
    throw error
  }
}

async function publishStartupFailure(args: ArgumentsCamelCase<ServeOptions>, error: unknown) {
  try {
    await publishStartupReceipt(args, {
      outcome: "failed",
      error: (error instanceof Error ? error.message : String(error)).trim() || (error instanceof Error ? error.name : "Empty startup exception"),
      ...startupFailureDiagnostics(error),
    })
  } catch (publishError) {
    console.error("[serve] failed to publish the terminal startup receipt:", publishError)
  }
}

export function installServeDiagnostics() {
  const exception = (error: unknown) => console.error("[serve] uncaughtException:", error)
  const rejection = (error: unknown) => console.error("[serve] unhandledRejection:", error)
  process.on("uncaughtException", exception)
  process.on("unhandledRejection", rejection)
  return () => {
    process.off("uncaughtException", exception)
    process.off("unhandledRejection", rejection)
  }
}

export function initialWorkspaceMessage(directory: string) {
  return local("Initial default workspace for discovery", "工作区发现的初始默认工作区") + " " + directory
}

export async function handleServeCommand(args: ArgumentsCamelCase<ServeOptions>) {
  // Only a complete receipt destination can report subsequent admission failures.
  startupReceipt(args)
  // A launcher waiting on the receipt must learn about EVERY terminal
  // outcome, including the ones that happen before a listener is attempted:
  // an invalid managed argument, network option resolution, the restart
  // handoff. Without this, those failures were indistinguishable from a
  // server that was simply slow.
  const disposeDiagnostics = installServeDiagnostics()
  try {
    return await handleServeCommandInner(args, disposeDiagnostics)
  } catch (error) {
    await publishStartupFailure(args, error)
    throw error
  } finally {
    disposeDiagnostics()
  }
}

async function handleServeCommandInner(args: ArgumentsCamelCase<ServeOptions>, disposeDiagnostics: () => void) {
  const managed = managedLifecycleInput(args)
  // When launched as default entry (double-click), hide console window
  const isDefaultMode = !process.argv.slice(2).some((a) => a === "serve")
  if (isDefaultMode) {
    hideConsoleWindow()
  }

  const resolvedOptions = await resolveNetworkOptions(args)
  if (!Flag.OPENCORVUS_SERVER_PASSWORD) {
    console.log(
      local(
        "Warning · OPENCORVUS_SERVER_PASSWORD is unset. The server is unsecured.",
        "警告 · 未设置 OPENCORVUS_SERVER_PASSWORD，服务未启用密码保护。",
      ),
    )
  }
  const childHandoff = childRestartHandoff()
  const opts = childHandoff
    ? {
        ...resolvedOptions,
        hostname: childHandoff.hostname,
        port: childHandoff.port,
        randomPort: false,
      }
    : resolvedOptions

  // Resolve --project-dir: CLI argument > environment variable.
  const configuredProjectDir = args["project-dir"] || process.env.OPENCORVUS_PROJECT_DIR || undefined
  const projectDir = configuredProjectDir ? path.resolve(configuredProjectDir) : undefined
  if (projectDir) {
    process.env.OPENCORVUS_PROJECT_DIR = projectDir
    console.log(initialWorkspaceMessage(projectDir))
  }

  if (childHandoff) await waitForRestartBind(childHandoff)

  let preparedRuntime: Awaited<ReturnType<typeof listenWithRecoveredServerRuntime>>
  try {
    preparedRuntime = await listenWithRecoveredServerRuntime({
      options: opts,
      onStartupProgress: (progress) => publishStartupProgressSync(args, progress),
      recover: () => recoverStartedTasks(),
      disposeInstances: () => Instance.disposeAll(),
    })
  } catch (recoveryError) {
    if (childHandoff) {
      try {
        await sendRestartHandoffMessage(
          { type: "failed", error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError) },
          childHandoff,
        )
      } catch (handoffError) {
        throw new AggregateError([recoveryError, handoffError], "Server startup and restart notification failed", {
          cause: recoveryError,
        })
      }
    }
    // handleServeCommand publishes the terminal fact for every pre-bind failure.
    throw recoveryError
  }
  const observeStartedTaskRecovery = (recovery: Promise<void>) => {
    void recovery.catch((error) => {
      console.error("[serve] runtime project recovery failed after listener bind:", error)
    })
    return recovery
  }
  let startedTaskRecovery: Promise<void> = observeStartedTaskRecovery(preparedRuntime.recovery)

  let server = preparedRuntime.server
  const serverUrl = server.url.origin
  const previousServerUrl = process.env.OPENCORVUS_SERVER_URL
  process.env.OPENCORVUS_SERVER_URL = serverUrl

  const managedBudget = Server.managedShutdownBudgetMilliseconds()
  let shutdownRequestedAt: number | undefined
  const publishShutdown = (request: ServerShutdownRequest, phase: "admitted" | "failed" | "settled") =>
    recordCurrentProcessShutdownRequest({ ...request, phase, requestedAt: shutdownRequestedAt ?? Date.now() })
  let shutdownPromise: Promise<void> | null = null
  let restartAttempt: Promise<void> | undefined
  type RuntimeSettlement = Awaited<ReturnType<typeof settleRecoveringServerRuntime>>
  let processExecutionSettlement: Promise<RuntimeSettlement> | undefined
  let listenerSettlement: Promise<RuntimeSettlement> | undefined
  let completedSettlement: RuntimeSettlement | undefined
  let handoffRelease: Promise<void> | undefined
  let managedLifecycle: ManagedServerLifecycle.Handle | undefined
  const settleCurrentProcessExecution = (
    request: ServerShutdownRequest,
    onRuntimeCancellationRequested: () => void,
  ) => {
    if (processExecutionSettlement) return processExecutionSettlement
    const reason = `Server shutdown source=${request.source} reason=${request.reason}`
    const settlement = (async () => {
      // Settlement requests cancellation from the Session/Task owners that can
      // be holding recovery. Joining recovery first would deadlock restart.
      const terminated = await settleRecoveringServerRuntime({
        reason,
        recovery: startedTaskRecovery,
        disposeInstances: () => Instance.disposeAll(),
        onRuntimeCancellationRequested,
      })
      console.log(
        `[serve] settled process-owned prompts sessions=${terminated.sessions} toolParts=${terminated.toolParts}`,
      )
      return terminated
    })()
    processExecutionSettlement = settlement
    void settlement.catch(() => undefined)
    return settlement
  }
  const settleAndQuiesce = (request: ServerShutdownRequest, onListenerQuiesceStarted?: () => void) => {
    if (listenerSettlement) return listenerSettlement
    let transfer: Server.RuntimeTransferHandle | undefined
    const operation = settleRuntimeAndQuiesceListener({
      settle: (ready) => settleCurrentProcessExecution(request, ready),
      commitStopped: Server.releaseRuntimeHandoff,
      quiesce: () =>
        stopServerWithTimeout({
          stop: () => {
            transfer = Server.beginRuntimeTransfer(server)
            onListenerQuiesceStarted?.()
            return transfer.quiesced
          },
          timeoutMilliseconds: managedBudget ?? SERVE_STOP_TIMEOUT_MILLISECONDS,
          onStopError: (error) => {
            console.error("[serve] listener quiesce failed during shutdown:", error)
          },
          onTimeout: (error) => {
            // Standalone serve has no mandatory external physical deadline.
            // Preserve its original five-second failed-process boundary while
            // the incomplete listener/runtime promises retain this exact owner.
            try {
              writeSync(
                2,
                `[serve] listener quiesce timeout, escalating: ${managedBudget ?? SERVE_STOP_TIMEOUT_MILLISECONDS}\n[serve] shutdown failed: ${error.message}\n`,
              )
              publishShutdown(request, "failed")
            } finally {
              process.exit(ExitCode.FAILURE)
            }
          },
        }),
    }).then((terminated) => {
      // Publish a releasable receipt only after both owners joined. On a
      // quiesce failure the shared operation already rolled it back.
      completedSettlement = terminated
      return terminated
    })
    listenerSettlement = operation
    void operation.catch(() => {
      // Before a real transfer starts, the same listener is still available.
      // A completed failed settlement has no releasable handoff to retain.
      if (!transfer && listenerSettlement === operation) {
        listenerSettlement = undefined
        processExecutionSettlement = undefined
      }
    })
    return operation
  }
  const releaseRuntimeState = () => {
    if (handoffRelease) return handoffRelease
    const terminated = completedSettlement
    if (!terminated) throw new Error("Server runtime handoff is unavailable before settlement and listener drain")
    const operation = Server.releaseRuntimeHandoff(terminated.releaseHandoff).then(() => {
      completedSettlement = undefined
      managedLifecycle?.release()
      managedLifecycle = undefined
    })
    handoffRelease = operation
    void operation.catch(() => undefined)
    return operation
  }
  const requestShutdown = (request: ServerShutdownRequest) => {
    if (shutdownPromise) return shutdownPromise
    shutdownRequestedAt = Date.now()
    const timer =
      managedBudget === undefined
        ? undefined
        : setTimeout(() => {
            try {
              publishShutdown(request, "failed")
              writeSync(2, "[serve] managed shutdown deadline exceeded\n")
            } finally {
              process.exit(ExitCode.FAILURE)
            }
          }, managedBudget)
    const shutdown = (async () => {
      publishShutdown(request, "admitted")
      console.log(`[serve] shutdown requested via ${request.source}: ${request.reason}`)
      let restartFailure: unknown
      if (restartAttempt && request.source !== "internal-restart") {
        // Signals/managed shutdown join the already-admitted restart owner.
        // A restored listener then has its own freshly reset settlement.
        try {
          await restartAttempt
        } catch (error) {
          restartFailure = error
        }
      }
      await settleAndQuiesce(request)
      await releaseRuntimeState()
      if (restartFailure !== undefined) throw restartFailure
      publishShutdown(request, "settled")
    })()
      .catch((error) => {
        try {
          publishShutdown(request, "failed")
        } catch (evidence) {
          throw new AggregateError([error, evidence], "Shutdown and evidence publication failed")
        }
        throw error
      })
      .finally(() => {
        clearTimeout(timer)
        setStartupRecoveryHealth(undefined)
        disposeDiagnostics()
      })
    shutdownPromise = shutdown
    void shutdown.then(
      () => {
        clearServerShutdownHandler(requestShutdown)
        clearServerRestartHandler(restartHandler)
        setTimeout(() => process.exit(ExitCode.OK), 0)
      },
      (error) => {
        clearServerShutdownHandler(requestShutdown)
        clearServerRestartHandler(restartHandler)
        console.error("[serve] shutdown failed:", error)
        setTimeout(() => process.exit(ExitCode.FAILURE), 0)
      },
    )
    return shutdown
  }

  const actualPort = server.port!
  const actualHostname = server.hostname ?? opts.hostname
  const requestRestart = (reason: string) => {
    if (restartAttempt) return restartAttempt
    if (shutdownPromise) return Promise.reject(new Error("Server shutdown already owns the current listener"))
    const operation = beginRestartHandoff({
      hostname: actualHostname,
      port: actualPort,
      listenerOrigin: server.url.origin,
      settleAndQuiesce: async (onListenerQuiesceStarted) => {
        console.log("[serve] restart settling execution and quiescing current listener")
        await settleAndQuiesce({ source: "http-client", reason }, onListenerQuiesceStarted)
      },
      releaseRuntimeState,
      restoreListener: async () => {
        await waitForReleasedListener(actualHostname, actualPort)
        const listenOptions = { ...opts, hostname: actualHostname, port: actualPort, randomPort: false }
        const prepared = await listenWithRecoveredServerRuntime({
          options: listenOptions,
          recover: () => recoverStartedTasks(),
          disposeInstances: () => Instance.disposeAll(),
        })
        startedTaskRecovery = observeStartedTaskRecovery(prepared.recovery)
        const restoredServer = prepared.server
        try {
          if (managed && !managedLifecycle) {
            managedLifecycle = ManagedServerLifecycle.start({
              ...managed,
              onParentExit: (parentReason) => {
                void requestShutdown({ source: "managed-parent-watchdog", reason: parentReason })
              },
            })
          }
        } catch (error) {
          await restoredServer.stop(true).catch((stopError) => {
            throw new AggregateError([error, stopError], "Managed lifecycle restore and listener cleanup failed")
          })
          throw error
        }
        server = restoredServer
        processExecutionSettlement = undefined
        listenerSettlement = undefined
        completedSettlement = undefined
        handoffRelease = undefined
      },
    }).then(({ drained }) => {
      clearServerRestartHandler(restartHandler)
      void drained.then(
        () => {
          void requestShutdown({ source: "internal-restart", reason })
        },
        (error) => {
          console.error("[serve] restart request connection drain failed:", error)
          void requestShutdown({ source: "internal-restart", reason })
        },
      )
    })
    restartAttempt = operation
    void operation.catch(() => {
      if (restartAttempt === operation) restartAttempt = undefined
    })
    return operation
  }
  const restartHandler: RestartHandler = {
    async availability() {
      if (managed)
        return {
          available: false,
          reason: "managed_parent",
          message: "Restart this managed backend through its launcher",
        }
      if (process.pid === 1)
        return {
          available: false,
          reason: "init_process",
          message: "Restart this init process through its container or service owner",
        }
      if (process.platform === "win32") {
        try {
          await ProcessSupervisor.assertDetachedCommandAvailable()
        } catch (error) {
          return {
            available: false,
            reason:
              error instanceof ProcessSupervisor.DetachedCommandAvailabilityError
                ? error.reason
                : "ownership_unobservable",
            message: String(error),
          }
        }
      }
      return { available: true }
    },
    execute: requestRestart,
  }
  const signals: NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGBREAK"] : ["SIGINT", "SIGTERM"]
  const onSignal = (signal: NodeJS.Signals) => {
    void requestShutdown({ source: "process-signal", reason: signal })
  }

  function recoverStartedTasks() {
    setStartupRecoveryHealth({ status: "recovering", attempted: 0, initialized: 0, failures: [] })
    const scheduleRecoveryRetry = () => {
      Scheduler.register({
        id: "startup-project-recovery-retry",
        interval: 5_000,
        runAtStart: false,
        async run() {
          const retryResult = await recoverStartedTaskExecutions()
          if (retryResult.failures.length === 0) {
            setStartupRecoveryHealth(undefined)
            return
          }
          setStartupRecoveryHealth({
            status: "degraded",
            attempted: retryResult.attempted,
            initialized: retryResult.initialized,
            failures: retryResult.failures,
          })
        },
      })
    }
    return recoverStartedTaskExecutions()
      .then((result) => {
        console.log(
          `[serve] runtime project recovery startup_pass attempted=${result.attempted} initialized=${result.initialized} mission_attempted=${result.missionAttempted} mission_woken=${result.missionWoken} mission_completed=${result.missionCompleted} mission_coalesced=${result.missionCoalesced} mission_deferred=${result.missionDeferred} failures=${result.failures.length}`,
        )
        for (const failure of result.failures) {
          console.error(
            `[serve] runtime project recovery failed directory=${failure.directory || "<unresolved>"}: ${failure.error}`,
          )
        }
        if (result.failures.length > 0) {
          setStartupRecoveryHealth({
            status: "degraded",
            attempted: result.attempted,
            initialized: result.initialized,
            failures: result.failures,
          })
          scheduleRecoveryRetry()
        } else {
          setStartupRecoveryHealth(undefined)
        }
        assertStartedTaskProjectRecoverySucceeded(result)
        return Instance.converge({ maximumRetained: Flag.OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT })
      })
      .catch((error) => {
        if (!Array.isArray((error as AggregateError)?.errors)) {
          setStartupRecoveryHealth({
            status: "degraded",
            attempted: 0,
            initialized: 0,
            failures: [{ directory: "", error: error instanceof Error ? error.message : String(error) }],
          })
          scheduleRecoveryRetry()
        }
        throw error
      })
      .then((result) => {
        if (result.disposed.length > 0) {
          console.log(
            `[serve] idle Project runtime convergence retained=${result.retained} active=${result.active} disposed=${result.disposed.length}`,
          )
        }
      })
  }

  await completeBoundStartup(
    args,
    serverUrl,
    async () => {
      if (managed) {
        managedLifecycle = ManagedServerLifecycle.start({
          ...managed,
          onParentExit: (reason) => {
            void requestShutdown({ source: "managed-parent-watchdog", reason })
          },
        })
      }
      registerServerShutdownHandler(requestShutdown)
      registerServerRestartHandler(restartHandler)
      for (const signal of signals) process.on(signal, onSignal)
      if (childHandoff) await sendRestartHandoffMessage({ type: "ready", url: serverUrl }, childHandoff)
      if (shutdownPromise) throw new Error("Shutdown requested during startup")
    },
    async () => {
      clearServerShutdownHandler(requestShutdown)
      clearServerRestartHandler(restartHandler)
      for (const signal of signals) process.off(signal, onSignal)
      if (previousServerUrl === undefined) delete process.env.OPENCORVUS_SERVER_URL
      else process.env.OPENCORVUS_SERVER_URL = previousServerUrl
      try {
        // Server.stop owns cancellation, quiescence and runtime handoff release.
        await (shutdownPromise ?? server.stop(true))
        await startedTaskRecovery.catch(() => undefined)
      } finally {
        managedLifecycle?.release()
      }
    },
  )
  console.log(`opencorvus server listening on ${serverUrl}`)
  if (Server.overlayUiSource()?.kind !== "missing") {
    console.log(`overlay UI available at ${serverUrl}/ui/`)
  } else {
    console.log(
      `overlay UI unavailable (API-only mode: build packages/overlay with \`bun run --cwd packages/overlay build:vite\` and restart to enable ${serverUrl}/ui/)`,
    )
  }

  await new Promise(() => {})
}
