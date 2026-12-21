import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { WindowsSupervisorFailure } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { awaitWithAbort } from "@/util/abort"
import { type Handle } from "./contracts"
import { errorMessage, combineFailures } from "./errors"

export async function joinPhysicalAndOutputSettlement(handle: Pick<Handle, "exited" | "outputSettled">): Promise<void> {
  const [physical, output] = await Promise.allSettled([handle.exited.then(() => undefined), handle.outputSettled])
  const failures = [
    ...(physical.status === "rejected" ? [physical.reason] : []),
    ...(output.status === "rejected" ? [output.reason] : []),
  ]
  if (failures.length > 0) throw combineFailures("Process physical/output settlement failed", failures)
}

export async function waitForOwnedPhysicalSettlement(handle: Handle): Promise<number | WindowsSupervisorFailure> {
  try {
    return await handle.exited
  } catch (error) {
    // A terminal supervisor error with positive active-zero evidence still releases physical ownership.
    if (!(error instanceof WindowsSupervisorFailure) || error.receipt.active_processes !== 0) throw error
    return error
  }
}

export async function awaitSpawnAdmission(operation: Promise<Handle>, signal?: AbortSignal): Promise<Handle> {
  try {
    return await awaitWithAbort(operation, signal)
  } catch (primaryError) {
    try {
      const handle = await operation
      await disposeAndWaitForExit(handle, "late process admission")
    } catch (cleanupError) {
      if (cleanupError !== primaryError && cleanupError !== signal?.reason) {
        throw combineFailures("Process admission and late-handle cleanup failed", [primaryError, cleanupError])
      }
    }
    throw primaryError
  }
}

export async function awaitWithTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function terminateAndWaitForExit(
  handle: Handle,
  label: string,
  opts: { cleanupTimeoutMs?: number; exitTimeoutMs?: number; deadlineAt?: number } = {},
): Promise<number> {
  const deadlineAt = opts.deadlineAt ?? processSettlementDeadline(opts.cleanupTimeoutMs ?? opts.exitTimeoutMs)
  const remaining = Math.max(0, deadlineAt - Date.now())
  const [cleanup, exit] = await Promise.allSettled([
    awaitWithTimeout(handle.terminate(deadlineAt), remaining, label + " termination cleanup exceeded deadline"),
    awaitWithTimeout(handle.exited, remaining, label + " physical exit exceeded deadline"),
  ])
  if (cleanup.status === "rejected" || exit.status === "rejected") {
    const failures = [
      ...(cleanup.status === "rejected" ? [cleanup.reason] : []),
      ...(exit.status === "rejected" ? [exit.reason] : []),
    ]
    throw combineFailures(`${label} termination failed`, failures)
  }
  return exit.value
}

export async function disposeAndWaitForExit(
  handle: Handle,
  label: string,
  opts: { cleanupTimeoutMs?: number; deadlineAt?: number } = {},
): Promise<number> {
  // Exit includes the native physical-settlement receipt; output and request
  // cleanup are parts of that same disposal, not earlier independent deadlines.
  const deadlineAt = opts.deadlineAt ?? processSettlementDeadline(opts.cleanupTimeoutMs)
  const cleanupTimeoutMs = Math.max(1, deadlineAt - Date.now())
  const [cleanup, exit, output, settlement] = await Promise.allSettled([
    awaitWithTimeout(
      handle.dispose(deadlineAt),
      cleanupTimeoutMs,
      `${label} dispose cleanup did not finish within ${cleanupTimeoutMs}ms`,
    ),
    awaitWithTimeout(
      handle.exited,
      cleanupTimeoutMs,
      `${label} process did not exit within ${cleanupTimeoutMs}ms after disposal was requested`,
    ),
    awaitWithTimeout(
      handle.outputSettled,
      cleanupTimeoutMs,
      `${label} output did not settle within ${cleanupTimeoutMs}ms after disposal was requested`,
    ),
    awaitWithTimeout(
      handle.settled,
      cleanupTimeoutMs,
      `${label} supervisor settlement did not finish within ${cleanupTimeoutMs}ms after disposal was requested`,
    ),
  ])
  if (
    cleanup.status === "rejected" ||
    exit.status === "rejected" ||
    output.status === "rejected" ||
    settlement.status === "rejected"
  ) {
    throw combineFailures(`${label} disposal failed`, [
      ...(cleanup.status === "rejected" ? [cleanup.reason] : []),
      ...(exit.status === "rejected" ? [exit.reason] : []),
      ...(output.status === "rejected" ? [output.reason] : []),
      ...(settlement.status === "rejected" ? [settlement.reason] : []),
    ])
  }
  return exit.value
}

export async function requestDisposeAndWaitForPhysicalExit(
  handle: Handle,
  label: string,
  opts: { exitTimeoutMs?: number; deadlineAt?: number } = {},
): Promise<number | WindowsSupervisorFailure> {
  const deadlineAt = opts.deadlineAt ?? processSettlementDeadline(opts.exitTimeoutMs)
  const cleanup = handle.dispose(deadlineAt)
  void cleanup.catch((error) => {
    process.emitWarning(`${label} deferred cleanup failed after physical exit: ${errorMessage(error)}`)
  })
  return await awaitWithTimeout(
    waitForOwnedPhysicalSettlement(handle),
    Math.max(0, deadlineAt - Date.now()),
    `${label} process did not exit after disposal was requested`,
  )
}
