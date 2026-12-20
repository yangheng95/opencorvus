import {
  type ProcessSpawnRequest,
  type ProcessSpawnedHandle,
  type ResolvedProcessFacadeOptions,
  type ProcessHandle,
  type ProcessTerminalReason,
  type ProcessTerminalReceipt,
} from "./contracts.js"
import { formatCommand, combinedFailure, asError, uniqueFailures } from "./shared.js"
import { ProcessAbortedError, ProcessDeadlineExceededError } from "./errors.js"
import { scheduleDeadline } from "./clock.js"
import { awaitSettlement } from "./settlement.js"

export type ProcessControlLease = {
  readonly signal: AbortSignal
  readonly failure: Promise<never>
  reason(): "aborted" | "deadline_exceeded" | undefined
  release(): void
}

export function createProcessControlLease(request: ProcessSpawnRequest): ProcessControlLease {
  const controller = new AbortController()
  let controlReason: "aborted" | "deadline_exceeded" | undefined
  let released = false
  let rejectFailure!: (error: Error) => void
  const failure = new Promise<never>((_resolve, reject) => {
    rejectFailure = reject
  })
  void failure.catch(() => undefined)
  const abort = (reason: "aborted" | "deadline_exceeded") => {
    if (released || controlReason) return
    controlReason = reason
    const label = formatCommand(request.command)
    const error =
      reason === "aborted"
        ? new ProcessAbortedError(`Process aborted: ${label}`)
        : new ProcessDeadlineExceededError(`Process deadline exceeded: ${label}`)
    controller.abort(error)
    rejectFailure(error)
  }
  const abortFromRequest = () => abort("aborted")
  request.signal?.addEventListener("abort", abortFromRequest, { once: true })
  if (request.signal?.aborted) abortFromRequest()
  const cancelDeadline =
    request.deadlineAt === undefined
      ? undefined
      : scheduleDeadline(request.deadlineAt, () => abort("deadline_exceeded"))
  const expireIfDue = () => {
    if (request.deadlineAt !== undefined && request.deadlineAt <= Date.now()) abort("deadline_exceeded")
  }
  return {
    signal: controller.signal,
    failure,
    reason: () => {
      expireIfDue()
      return controlReason
    },
    release() {
      if (released) return
      expireIfDue()
      released = true
      cancelDeadline?.()
      request.signal?.removeEventListener("abort", abortFromRequest)
    },
  }
}

export function controlledHandle(
  raw: ProcessSpawnedHandle,
  controls: ProcessControlLease,
  options: ResolvedProcessFacadeOptions,
): ProcessHandle {
  let requestedReason: Exclude<ProcessTerminalReason, "exited"> | undefined
  let termination: Promise<ProcessTerminalReceipt> | undefined
  let controlFailureReject!: (error: Error) => void
  const controlFailure = new Promise<never>((_resolve, reject) => {
    controlFailureReject = reject
  })
  void controlFailure.catch(() => undefined)
  const terminal = Promise.race([
    raw.terminal.then((receipt) => {
      requestedReason ??= controls.reason()
      return { ...receipt, reason: requestedReason ?? receipt.reason }
    }),
    controlFailure,
  ])
  const settled = terminal
    .then(
      (receipt) =>
        awaitSettlement(
          Promise.allSettled([raw.outputSettled, raw.settled]).then((outcomes) => {
            const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
            if (failures.length) throw combinedFailure(failures, "Process output and physical settlement failed")
            return receipt
          }),
          options,
        ),
      async (primary) => {
        try {
          const outcomes = await awaitSettlement(Promise.allSettled([raw.outputSettled, raw.settled]), options)
          const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
          if (failures.length) throw combinedFailure(failures, "Process output and physical settlement failed")
        } catch (cleanup) {
          throw combinedFailure([primary, cleanup], "Process terminal and physical settlement failed")
        }
        throw primary
      },
    )
    .then((receipt) => receipt)
  void settled.catch(() => undefined)
  const joinControlOperation = async (
    operation: Promise<ProcessTerminalReceipt>,
    message: string,
  ): Promise<ProcessTerminalReceipt> => {
    const observedOperation = awaitSettlement(operation, options).catch((error) => {
      const failure = asError(error)
      controlFailureReject(failure)
      throw failure
    })
    const outcomes = await Promise.allSettled([observedOperation, settled])
    const failures = uniqueFailures(
      outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : [])),
    )
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, message)
    const settlement = outcomes[1]!
    if (settlement.status !== "fulfilled") throw new Error("Process control settlement was unavailable")
    return settlement.value
  }
  const terminate = (reason: Exclude<ProcessTerminalReason, "exited"> = "terminated") => {
    requestedReason ??= reason
    if (!termination) {
      termination = joinControlOperation(raw.terminate(reason), "Process termination and physical settlement failed")
      void termination.catch(() => undefined)
    }
    return termination
  }
  const abort = () => void terminate(controls.reason() ?? "aborted")
  let controlsReleased = false
  let controlReleaseResult: "released" | "aborted" | "deadline_exceeded" | undefined
  const releaseControls = () => {
    if (controlReleaseResult) return controlReleaseResult
    controlReleaseResult = controls.reason() ?? "released"
    if (controlsReleased) return controlReleaseResult
    controlsReleased = true
    controls.signal.removeEventListener("abort", abort)
    controls.release()
    return controlReleaseResult
  }
  void settled
    .finally(() => {
      releaseControls()
    })
    .catch(() => undefined)
  controls.signal.addEventListener("abort", abort, { once: true })
  if (controls.signal.aborted) abort()
  return {
    ...raw,
    terminal,
    settled,
    terminate,
    async dispose() {
      requestedReason ??= "terminated"
      return await joinControlOperation(raw.dispose(), "Process disposal and physical settlement failed")
    },
    releaseControls,
  }
}
