import { type ProcessRunRequest, type ProcessRunResult, type ProcessFacade } from "./contracts.js"
import { formatCommand, concatBytes, combinedFailure } from "./shared.js"
import {
  ProcessAbortedError,
  ProcessDeadlineExceededError,
  ProcessInactivityTimeoutError,
  ProcessOutputLimitError,
  ProcessOutputObserverError,
  ProcessRunFailedError,
  ProcessExecutionError,
} from "./errors.js"
import { DEFAULT_OUTPUT_LIMIT } from "./defaults.js"
import { scheduleDeadline } from "./clock.js"
import { collectOutput, outputFailure, startInput } from "./output.js"

function deadlineFrom(request: Pick<ProcessRunRequest, "deadlineAt" | "timeoutMs">): number | undefined {
  const relative = request.timeoutMs === undefined ? undefined : Date.now() + request.timeoutMs
  if (request.deadlineAt === undefined) return relative
  return relative === undefined ? request.deadlineAt : Math.min(request.deadlineAt, relative)
}

function reasonError(result: ProcessRunResult, request: ProcessRunRequest): Error | undefined {
  const label = formatCommand(request.command)
  if (result.receipt.reason === "aborted") return new ProcessAbortedError(`Process aborted: ${label}`, result)
  if (result.receipt.reason === "deadline_exceeded")
    return new ProcessDeadlineExceededError(`Process deadline exceeded: ${label}`, result)
  if (result.receipt.reason === "inactivity_timeout")
    return new ProcessInactivityTimeoutError(
      request.inactivityTimeoutMessage ?? `Process became inactive: ${label}`,
      result,
    )
  if (result.receipt.reason === "output_limit")
    return new ProcessOutputLimitError(`Process output limit exceeded: ${label}`, result)
  return undefined
}

export async function runProcess(facade: ProcessFacade, request: ProcessRunRequest): Promise<ProcessRunResult> {
  const handle = await facade.spawn({
    ...request,
    deadlineAt: deadlineFrom(request),
    stdin: request.input === undefined ? (request.stdin ?? "ignore") : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  let cancelInactivityDeadline: (() => void) | undefined
  let outputBytes = 0
  let outputLimitReached = false
  const outputLimit = request.maxOutputBytes ?? DEFAULT_OUTPUT_LIMIT
  const refreshInactivity = () => {
    if (request.inactivityTimeoutMs === undefined) return
    cancelInactivityDeadline?.()
    cancelInactivityDeadline = scheduleDeadline(
      Date.now() + request.inactivityTimeoutMs,
      () => void handle.terminate("inactivity_timeout"),
    )
  }
  const retain = (chunk: Uint8Array) => {
    const remaining = Math.max(0, outputLimit - outputBytes)
    outputBytes += chunk.byteLength
    if (outputBytes > outputLimit && !outputLimitReached) {
      outputLimitReached = true
      void handle.terminate("output_limit")
    }
    return remaining === 0 ? undefined : chunk.subarray(0, remaining)
  }
  let stdout: Promise<Uint8Array> | undefined
  let stderr: Promise<Uint8Array> | undefined
  const stdoutChunks: Uint8Array[] = []
  const stderrChunks: Uint8Array[] = []
  let processSettled = false
  let inputFailure: { cause: unknown } | undefined
  let inputWriter: { cancel(): void } | undefined
  let primaryError: unknown
  let hasPrimaryError = false
  let byteSourceFailed = false
  let observerError: unknown
  let observerFailed = false
  const observe = (callback: ((chunk: Uint8Array) => void) | undefined) => (chunk: Uint8Array) => {
    if (observerFailed) return
    try {
      callback?.(chunk)
    } catch (error) {
      observerFailed = true
      observerError = error
      void handle.terminate().catch(() => undefined)
    }
  }
  try {
    await request.onSpawned?.(handle)
    if (!handle.stdout || !handle.stderr)
      throw new Error(`Process output is unavailable: ${formatCommand(request.command)}`)
    if (request.input !== undefined && !handle.stdin)
      throw new Error(`Process input is unavailable: ${formatCommand(request.command)}`)
    refreshInactivity()
    stdout = collectOutput(handle.stdout, refreshInactivity, retain, observe(request.onStdout), stdoutChunks)
    stderr = collectOutput(handle.stderr, refreshInactivity, retain, observe(request.onStderr), stderrChunks)
    const sourceFailed = () => {
      byteSourceFailed = true
    }
    const observerFailure = Promise.race([outputFailure(stdout, sourceFailed), outputFailure(stderr, sourceFailed)])
    void observerFailure.catch(() => undefined)
    inputWriter =
      request.input === undefined
        ? undefined
        : startInput(handle.stdin!, request.input, refreshInactivity, (error) => {
            if (processSettled) return
            inputFailure = { cause: error }
            void handle.terminate().catch(() => undefined)
          })
    const receipt = await Promise.race([handle.settled, observerFailure])
    processSettled = true
    inputWriter?.cancel()
    const [stdoutBytes, stderrBytes] = await Promise.all([stdout, stderr])
    if (inputFailure !== undefined) throw inputFailure.cause
    // Physical exit can precede the last buffered output chunk. Completed-run
    // policy is evaluated after both streams drain, without rewriting the
    // handle's physical terminal receipt or an earlier cancellation reason.
    const result: ProcessRunResult = {
      receipt: outputLimitReached && receipt.reason === "exited" ? { ...receipt, reason: "output_limit" } : receipt,
      stdout: stdoutBytes,
      stderr: stderrBytes,
    }
    const controlledError = reasonError(result, request)
    if (controlledError) throw controlledError
    if (observerFailed) throw new ProcessOutputObserverError(result, observerError)
    if (receipt.exitCode === 0 || request.nothrow) return result
    throw new ProcessRunFailedError(request.command, receipt, stdoutBytes, stderrBytes)
  } catch (error) {
    primaryError = error
    hasPrimaryError = true
    if (
      error instanceof ProcessAbortedError ||
      error instanceof ProcessDeadlineExceededError ||
      error instanceof ProcessInactivityTimeoutError ||
      error instanceof ProcessOutputLimitError ||
      error instanceof ProcessOutputObserverError ||
      error instanceof ProcessRunFailedError
    )
      throw error
    throw new ProcessExecutionError(
      error,
      concatBytes(stdoutChunks),
      concatBytes(stderrChunks),
      byteSourceFailed ? "output" : "execution",
    )
  } finally {
    processSettled = true
    inputWriter?.cancel()
    cancelInactivityDeadline?.()
    try {
      await handle.dispose()
    } catch (cleanupError) {
      throw new ProcessExecutionError(
        hasPrimaryError
          ? combinedFailure([primaryError, cleanupError], "Process execution and cleanup failed")
          : cleanupError,
        concatBytes(stdoutChunks),
        concatBytes(stderrChunks),
        byteSourceFailed ? "output" : "settlement",
      )
    }
  }
}
