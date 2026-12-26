import { StringDecoder } from "node:string_decoder"
import { browserWorkerEnvironment } from "./worker-environment"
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
    readonly kind: "aborted" | "invalid_json" | "spawn" | "timeout" | "limit",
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
const MAX_REQUEST_BYTES = 16 * 1024 * 1024
const MAX_STDOUT_BYTES = 128 * 1024 * 1024
const MAX_STDERR_BYTES = 1024 * 1024

// Only this fixed loader and a module path appear in the OS process list.
// Source and structured input travel in one private, length-bounded frame.
const NODE_SIDECAR_BOOTSTRAP = String.raw`
const chunks = [];
let bytes = 0;
process.stdin.on("data", chunk => {
  bytes += chunk.length;
  if (bytes > ${MAX_REQUEST_BYTES}) process.exit(64);
  chunks.push(chunk);
});
process.stdin.on("end", () => {
  const {script, payload} = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  const playwright = process.argv[1];
  // Positional module arguments are local to the embedded script. They
  // never become executable arguments, including for the offline renderer.
  const argv = [process.execPath, "-", undefined, playwright];
  Object.defineProperty(argv, 2, {get: () => Buffer.from(JSON.stringify(payload)).toString("base64")});
  const scriptProcess = Object.create(process, {argv: {value: argv}});
  Function("require", "process", "readSidecarInput", script)(require, scriptProcess, () => payload);
});
`

function diagnosticRedactor(payload: unknown) {
  const proxy = payload && typeof payload === "object" && "browserProxy" in payload ? payload.browserProxy : undefined
  const credentials = proxy && typeof proxy === "object"
    ? ["username", "password"].flatMap(key => {
        const value = (proxy as Record<string, unknown>)[key]
        return typeof value === "string" && value ? [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)] : []
      })
    : []
  return (text: string) => {
    let clean = text.replace(/(\w+:\/\/)[^\s/@]+@/g, "$1[redacted]@")
    for (const credential of credentials) clean = clean.replaceAll(credential, "[redacted]")
    return clean
  }
}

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
  const request = JSON.stringify({ script: input.script, payload: payloadInput })
  if (Buffer.byteLength(request) > MAX_REQUEST_BYTES)
    throw new BrowserNodeSidecarError("limit", `${input.label} request exceeds ${MAX_REQUEST_BYTES} bytes`)
  const redact = diagnosticRedactor(payloadInput)
  let abortedDuringSpawn = false
  const onSpawnAbort = () => {
    abortedDuringSpawn = true
  }
  input.signal?.addEventListener("abort", onSpawnAbort, { once: true })
  let child: ProcessSupervisor.Handle
  try {
    child = await spawnSidecar(runtime)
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
    let overflow: BrowserNodeSidecarError | undefined
    function collect(source: "stdout" | "stderr", chunk: Buffer) {
      if (overflow) return
      const limit = source === "stdout" ? MAX_STDOUT_BYTES : MAX_STDERR_BYTES
      const size = source === "stdout" ? (stdoutBytes += chunk.length) : (stderrBytes += chunk.length)
      if (size > limit) {
        overflow = new BrowserNodeSidecarError("limit", `${input.label} ${source} exceeds ${limit} bytes`)
        void terminateChildTree(child).then(() => rejectRun?.(overflow))
        return
      }
      if (source === "stdout") stdout += stdoutDecoder.write(chunk)
      else stderr += stderrDecoder.write(chunk)
      resetInactivityTimer(source)
    }
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutDecoder = new StringDecoder("utf8")
    const stderrDecoder = new StringDecoder("utf8")
    child.stdout.on("data", chunk => collect("stdout", chunk))
    child.stderr.on("data", chunk => collect("stderr", chunk))
    const diagnostics = () => ({ stderr: redact(stderr), stdout: redact(stdout) })

    let aborted = false
    let abortError: BrowserNodeSidecarError | undefined
    const abortHandler = () => {
      if (aborted) return
      aborted = true
      abortError = new BrowserNodeSidecarError("aborted", abortReasonMessage(input.signal, input.label), diagnostics())
      void terminateChildTree(child).then((terminated) => {
        if (terminated) return
        abortError = new BrowserNodeSidecarError(
          "aborted",
          `${abortError?.message ?? `${input.label} aborted`}; child process did not exit within ${CHILD_CLEANUP_TIMEOUT_MS}ms after cleanup signal.`,
          diagnostics(),
        )
        rejectRun?.(abortError)
      })
    }
    input.signal?.addEventListener("abort", abortHandler, { once: true })
    if (input.signal?.aborted) {
      abortHandler()
    } else {
      child.stdin.once("error", () => rejectRun?.(new BrowserNodeSidecarError("spawn", `${input.label} input pipe failed`)))
      child.stdin.end(request)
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
          `${input.label} inactive for ${input.inactivityTimeoutMs}ms after ${lastActivity}. stderr=${redact(stderr).slice(-2000)}`,
          diagnostics(),
        )
        timeoutError = baseTimeoutError
        void terminateChildTree(child).then((terminated) => {
          if (!terminated) {
            timeoutError = new BrowserNodeSidecarError(
              "timeout",
              `${baseTimeoutError.message}; child process did not exit within ${CHILD_CLEANUP_TIMEOUT_MS}ms after cleanup signal.`,
              diagnostics(),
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

    if (overflow) throw overflow
    stdout += stdoutDecoder.end()
    stderr = redact(stderr + stderrDecoder.end())
    if ("error" in exit) {
      const error = exit.error
      if (error instanceof BrowserNodeSidecarError) throw error
      throw new BrowserNodeSidecarError(
        "spawn",
        redact(error instanceof Error ? error.message : String(error)),
        { stderr },
      )
    }
    if (aborted) {
      throw abortError ?? new BrowserNodeSidecarError("aborted", `${input.label} aborted`, diagnostics())
    }
    if (timeoutError) throw timeoutError

    let result: TResult
    try {
      result = JSON.parse(stdout) as TResult
      if (result && typeof result === "object" && "ok" in result && result.ok === false) {
        for (const key of ["message", "stack", "error"]) {
          const fields = result as Record<string, unknown>
          if (typeof fields[key] === "string") fields[key] = redact(fields[key])
        }
      }
    } catch {
      throw new BrowserNodeSidecarError(
        "invalid_json",
        `${input.label} returned invalid JSON. stderr=${stderr.trim()} stdout=${redact(stdout).slice(0, 500)}`,
        diagnostics(),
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

function command(runtime: BrowserNodeSidecarRuntime, env: NodeJS.ProcessEnv) {
  return {
    executable: runtime.nodeExecutable,
    args: ["-e", NODE_SIDECAR_BOOTSTRAP, runtime.playwrightRequirePath],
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
  return runBrowserNodeSidecar(input, runtime, input.payload, (selectedRuntime) =>
    ProcessSupervisor.spawnHostCommand({ ...command(selectedRuntime, browserWorkerEnvironment()), cwd }),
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
  let runtime: BrowserNodeSidecarRuntime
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
  } else {
    runtime = input.runtime ?? await resolveBrowserNodeSidecarRuntime()
  }
  return runBrowserNodeSidecar(input, runtime, payloadInput, (selectedRuntime) =>
    ProcessSupervisor.spawnTaskCommand(
      identity,
      command(selectedRuntime, execution.kind === "task_capsule" ? {} : browserWorkerEnvironment()),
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
