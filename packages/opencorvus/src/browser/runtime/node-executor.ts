import { ProcessSupervisor } from "@/shell/process-supervisor"
import { activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"
import { type BrowserNodeSidecarRuntime, resolveBrowserNodeSidecarRuntime } from "./node-sidecar"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"

export interface BrowserNodeSidecarRunResult<TResult> {
  result: TResult
  stderr: string
  exitCode: number | null
  signal: NodeJS.Signals | null
}

export class BrowserNodeSidecarError extends Error {
  constructor(
    readonly kind: "aborted" | "invalid_json" | "spawn" | "timeout",
    message: string,
    readonly detail: {
      stderr?: string
      stdout?: string
    } = {},
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "BrowserNodeSidecarError"
  }
}

const CHILD_CLEANUP_TIMEOUT_MS = 5_000

async function terminateChildTree(child: ProcessSupervisor.Handle, timeoutMs = CHILD_CLEANUP_TIMEOUT_MS): Promise<boolean> {
  try {
    await ProcessSupervisor.terminateAndWaitForExit(child, `browser node sidecar process tree ${child.pid}`, {
      cleanupTimeoutMs: timeoutMs,
      exitTimeoutMs: timeoutMs,
    })
    return true
  } catch {
    return false
  }
}

type BrowserNodeSidecarInput = {
  runtime?: BrowserNodeSidecarRuntime
  script: string
  payload: unknown
  inactivityTimeoutMs: number
  signal?: AbortSignal
  label: string
}

export type BrowserNodeSidecarAuthority =
  | Readonly<{ kind: "host"; cwd: string }>
  | Readonly<{ kind: "task"; taskID: string; cwd: string }>

type BrowserNodeSpawner = (
  runtime: BrowserNodeSidecarRuntime,
  payload: unknown,
) => Promise<ProcessSupervisor.Handle>

function abortReasonMessage(signal: AbortSignal | undefined, label: string): string {
  return signal?.reason instanceof Error ? signal.reason.message : `${label} aborted`
}

export function applyCapsuleBrowserExecutable(payloadInput: unknown, browserExecutablePath: string): unknown {
  if (!payloadInput || typeof payloadInput !== "object" || Array.isArray(payloadInput)) return payloadInput
  const record = payloadInput as Record<string, unknown>
  const hasTopLevel = "executablePath" in record
  const launchOptions =
    record.launchOptions && typeof record.launchOptions === "object" && !Array.isArray(record.launchOptions)
      ? (record.launchOptions as Record<string, unknown>)
      : undefined
  if (!hasTopLevel && !launchOptions) return payloadInput
  return {
    ...record,
    ...(hasTopLevel ? { executablePath: browserExecutablePath } : {}),
    ...(launchOptions ? { launchOptions: { ...launchOptions, executablePath: browserExecutablePath } } : {}),
  }
}

async function runBrowserNodeSidecar<TResult>(
  input: BrowserNodeSidecarInput,
  runtime: BrowserNodeSidecarRuntime,
  payloadInput: unknown,
  spawnSidecar: BrowserNodeSpawner,
): Promise<BrowserNodeSidecarRunResult<TResult>> {
  if (input.signal?.aborted) {
    throw new BrowserNodeSidecarError("aborted", abortReasonMessage(input.signal, input.label))
  }
  const payload = Buffer.from(JSON.stringify(payloadInput), "utf8").toString("base64")
  let abortedDuringSpawn = false
  const onSpawnAbort = () => {
    abortedDuringSpawn = true
  }
  input.signal?.addEventListener("abort", onSpawnAbort, { once: true })
  let child: ProcessSupervisor.Handle
  try {
    child = await spawnSidecar(runtime, payload)
  } finally {
    input.signal?.removeEventListener("abort", onSpawnAbort)
  }
  try {
    if (abortedDuringSpawn || input.signal?.aborted) {
      const baseMessage = abortReasonMessage(input.signal, input.label)
      const terminated = await terminateChildTree(child)
      throw new BrowserNodeSidecarError(
        "aborted",
        terminated
          ? baseMessage
          : `${baseMessage}; child process did not exit within ${CHILD_CLEANUP_TIMEOUT_MS}ms after cleanup signal.`,
      )
    }
    if (!child.stdin || !child.stdout || !child.stderr) {
      throw new BrowserNodeSidecarError("spawn", `${input.label} supervisor did not expose stdio pipes`)
    }

    let stdout = ""
    let stderr = ""
    let lastActivity = "start"
    let rejectRun: ((error: unknown) => void) | undefined
    child.stdout.setEncoding?.("utf8")
    child.stderr.setEncoding?.("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
      resetInactivityTimer("stdout")
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
      resetInactivityTimer("stderr")
    })

    let aborted = false
    let abortError: BrowserNodeSidecarError | undefined
    const abortHandler = () => {
      if (aborted) return
      aborted = true
      abortError = new BrowserNodeSidecarError("aborted", abortReasonMessage(input.signal, input.label), {
        stderr,
        stdout,
      })
      void terminateChildTree(child).then((terminated) => {
        if (terminated) return
        abortError = new BrowserNodeSidecarError(
          "aborted",
          `${abortError?.message ?? `${input.label} aborted`}; child process did not exit within ${CHILD_CLEANUP_TIMEOUT_MS}ms after cleanup signal.`,
          { stderr, stdout },
        )
        rejectRun?.(abortError)
      })
    }
    input.signal?.addEventListener("abort", abortHandler, { once: true })
    if (input.signal?.aborted) {
      abortHandler()
    } else {
      ;(child.stdin as NodeJS.WritableStream & { end(value: string): void }).end(input.script)
    }
    let timeoutError: BrowserNodeSidecarError | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearInactivityTimer = () => {
      if (!timer) return
      clearTimeout(timer)
      timer = undefined
    }
    const resetInactivityTimer = (source: string) => {
      lastActivity = source
      clearInactivityTimer()
      timer = setTimeout(() => {
        const baseTimeoutError = new BrowserNodeSidecarError(
          "timeout",
          `${input.label} inactive for ${input.inactivityTimeoutMs}ms after ${lastActivity}. stderr=${stderr.slice(-2000)}`,
          { stderr, stdout },
        )
        timeoutError = baseTimeoutError
        void terminateChildTree(child).then((terminated) => {
          if (!terminated) {
            timeoutError = new BrowserNodeSidecarError(
              "timeout",
              `${baseTimeoutError.message}; child process did not exit within ${CHILD_CLEANUP_TIMEOUT_MS}ms after cleanup signal.`,
              { stderr, stdout },
              { cause: baseTimeoutError },
            )
          }
          rejectRun?.(timeoutError)
        })
      }, input.inactivityTimeoutMs)
    }
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      rejectRun = reject
      resetInactivityTimer("start")
      Promise.all([child.exited, child.outputSettled]).then(([code]) => {
        clearInactivityTimer()
        resolve({ code, signal: null })
      }, reject)
    })
      .catch((error) => ({
        code: 1,
        signal: null,
        error,
      }))
      .finally(() => {
        rejectRun = undefined
        input.signal?.removeEventListener("abort", abortHandler)
        clearInactivityTimer()
      })

    if ("error" in exit) {
      const error = exit.error
      if (error instanceof BrowserNodeSidecarError) throw error
      throw new BrowserNodeSidecarError(
        "spawn",
        error instanceof Error ? error.message : String(error),
        { stderr },
        { cause: error },
      )
    }
    if (aborted) {
      throw abortError ?? new BrowserNodeSidecarError("aborted", `${input.label} aborted`, { stderr, stdout })
    }
    if (timeoutError) throw timeoutError

    let result: TResult
    try {
      result = JSON.parse(stdout) as TResult
    } catch (error) {
      throw new BrowserNodeSidecarError(
        "invalid_json",
        `${input.label} returned invalid JSON. stderr=${stderr.trim()} stdout=${stdout.slice(0, 500)}`,
        { stderr, stdout },
        { cause: error },
      )
    }

    return {
      result,
      stderr,
      exitCode: exit.code,
      signal: exit.signal,
    }
  } finally {
    await child.dispose()
  }
}

function command(runtime: BrowserNodeSidecarRuntime, payload: unknown, env: NodeJS.ProcessEnv) {
  return {
    executable: runtime.nodeExecutable,
    args: ["-", String(payload), runtime.playwrightRequirePath],
    env,
    stdin: "pipe" as const,
    owner: "browser-node-sidecar",
    gracefulTerminationMs: CHILD_CLEANUP_TIMEOUT_MS,
  }
}

export async function runHostBrowserNodeSidecar<TResult>(
  cwd: string,
  input: BrowserNodeSidecarInput,
): Promise<BrowserNodeSidecarRunResult<TResult>> {
  if (input.signal?.aborted) {
    throw new BrowserNodeSidecarError("aborted", abortReasonMessage(input.signal, input.label))
  }
  const runtime = input.runtime ?? (await resolveBrowserNodeSidecarRuntime())
  return runBrowserNodeSidecar(input, runtime, input.payload, (selectedRuntime, payload) =>
    ProcessSupervisor.spawnHostCommand({ ...command(selectedRuntime, payload, process.env), cwd }),
  )
}

export async function runTaskBrowserNodeSidecar<TResult>(
  identity: ProcessSupervisor.TaskProcessIdentity,
  input: BrowserNodeSidecarInput,
): Promise<BrowserNodeSidecarRunResult<TResult>> {
  if (input.signal?.aborted) {
    throw new BrowserNodeSidecarError("aborted", abortReasonMessage(input.signal, input.label))
  }
  const execution = await resolveTaskProcessExecution(identity)
  let runtime = input.runtime ?? (await resolveBrowserNodeSidecarRuntime())
  let payloadInput = input.payload
  if (execution.kind === "task_capsule") {
    const capsuleRuntime = await activeExecutionCapsuleRuntimeFact()
    if (!capsuleRuntime) throw new BrowserNodeSidecarError("spawn", "Browser Capsule runtime is unavailable")
    runtime = {
      nodeExecutable: capsuleRuntime.nodePath,
      playwrightRequirePath: capsuleRuntime.browserPlaywrightRequirePath,
      packaged: true,
    }
    payloadInput = applyCapsuleBrowserExecutable(payloadInput, capsuleRuntime.browserExecutablePath)
  }
  return runBrowserNodeSidecar(input, runtime, payloadInput, (selectedRuntime, payload) =>
    ProcessSupervisor.spawnTaskCommand(
      identity,
      command(selectedRuntime, payload, execution.kind === "task_capsule" ? {} : process.env),
    ),
  )
}

export function runExplicitBrowserNodeSidecar<TResult>(
  authority: BrowserNodeSidecarAuthority,
  input: BrowserNodeSidecarInput,
): Promise<BrowserNodeSidecarRunResult<TResult>> {
  return authority.kind === "task"
    ? runTaskBrowserNodeSidecar({ taskID: authority.taskID, cwd: authority.cwd }, input)
    : runHostBrowserNodeSidecar(authority.cwd, input)
}
