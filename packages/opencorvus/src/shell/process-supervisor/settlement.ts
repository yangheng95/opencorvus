import { WindowsSupervisorFailure } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { awaitWithAbort } from "@/util/abort"
import { type Handle, TERMINATION_CLEANUP_TIMEOUT_MS, TERMINATION_EXIT_TIMEOUT_MS } from "./contracts"
import { errorMessage, combineFailures } from "./errors"

export async function joinPhysicalAndOutputSettlement(handle: Pick<Handle, "exited" | "outputSettled">): Promise<void> {
  const [physical, output] = await Promise.allSettled([handle.exited.then(() => undefined), handle.outputSettled])
  const failures = [
    ...(physical.status === "rejected" ? [physical.reason] : []),
    ...(output.status === "rejected" ? [output.reason] : []),
  ]
  if (failures.length > 0) throw combineFailures("Process physical/output settlement failed", failures)
}

export async function waitForOwnedPhysicalSettlement(handle: Handle): Promise<void> {
  try {
    await handle.exited
  } catch (error) {
    // A terminal supervisor error with positive active-zero evidence still releases physical ownership.
    if (!(error instanceof WindowsSupervisorFailure)) throw error
  }
  await Promise.allSettled([handle.settled])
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
  const remaining = (fallback: number) =>
    opts.deadlineAt === undefined ? fallback : Math.max(1, opts.deadlineAt - Date.now())
  const cleanupTimeoutMs = remaining(opts.cleanupTimeoutMs ?? TERMINATION_CLEANUP_TIMEOUT_MS)
  void handle.exited.catch(() => undefined)
  const cleanup = await Promise.allSettled([
    awaitWithTimeout(
      handle.terminate(),
      cleanupTimeoutMs,
      `${label} terminate cleanup did not finish within ${cleanupTimeoutMs}ms`,
    ),
  ]).then(([result]) => result!)
  const exitTimeoutMs = remaining(opts.exitTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS)
  const exit = await Promise.allSettled([
    awaitWithTimeout(
      handle.exited,
      exitTimeoutMs,
      `${label} terminate cleanup completed but process did not exit within ${exitTimeoutMs}ms`,
    ),
  ]).then(([result]) => result!)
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
  const deadlineAt = opts.deadlineAt ?? Date.now() + (opts.cleanupTimeoutMs ?? TERMINATION_CLEANUP_TIMEOUT_MS)
  const cleanupTimeoutMs = Math.max(1, deadlineAt - Date.now())
  const [cleanup, exit, output, settlement] = await Promise.allSettled([
    awaitWithTimeout(
      handle.dispose(),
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
  opts: { exitTimeoutMs?: number } = {},
): Promise<number> {
  const cleanup = handle.dispose()
  void cleanup.catch((error) => {
    process.emitWarning(`${label} deferred cleanup failed after physical exit: ${errorMessage(error)}`)
  })
  return await awaitWithTimeout(
    handle.exited,
    opts.exitTimeoutMs ?? TERMINATION_EXIT_TIMEOUT_MS,
    `${label} process did not exit after disposal was requested`,
  )
}
