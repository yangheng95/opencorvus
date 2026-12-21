import {
  type ProcessSpawnRequest,
  type ProcessSpawnedHandle,
  type ResolvedProcessFacadeOptions,
  type ProcessSpawner,
} from "./contracts.js"
import { ProcessAbortedError, ProcessDeadlineExceededError } from "./errors.js"
import { formatCommand, uniqueFailures, combinedFailure } from "./shared.js"
import { awaitSettlement } from "./settlement.js"
import { type ProcessControlLease, createProcessControlLease } from "./controls.js"

export function admissionError(request: ProcessSpawnRequest): Error | undefined {
  if (request.signal?.aborted)
    return new ProcessAbortedError(`Process aborted before spawn: ${formatCommand(request.command)}`)
  if (request.deadlineAt !== undefined && request.deadlineAt <= Date.now())
    return new ProcessDeadlineExceededError(`Process deadline exceeded before spawn: ${formatCommand(request.command)}`)
}

async function cleanupHandle(handle: ProcessSpawnedHandle) {
  const outcomes = await Promise.allSettled([Promise.resolve().then(() => handle.dispose()), handle.settled])
  const failures = uniqueFailures(outcomes.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])))
  if (failures.length) throw combinedFailure(failures, "Process cleanup failed")
}

export async function failAfterHandleCleanup(
  handle: ProcessSpawnedHandle,
  primary: unknown,
  message: string,
  options: ResolvedProcessFacadeOptions,
): Promise<never> {
  try {
    await awaitSettlement(cleanupHandle(handle), options)
  } catch (error) {
    throw combinedFailure([primary, error], message)
  }
  throw primary
}

export async function spawnWithAdmissionControls(
  spawner: ProcessSpawner,
  request: ProcessSpawnRequest & { occurrenceID: string },
  options: ResolvedProcessFacadeOptions,
): Promise<{ raw: ProcessSpawnedHandle; controls: ProcessControlLease }> {
  const immediate = admissionError(request)
  if (immediate) throw immediate
  const controls = createProcessControlLease(request)
  const { signal: _signal, deadlineAt: _deadlineAt, ...physicalRequest } = request
  const pending = Promise.resolve().then(() =>
    spawner({ ...physicalRequest, controlSignal: controls.signal, ...options }),
  )
  // Attach the cleanup owner before racing. The caller's budget limits only
  // its wait, never the lifetime of the physical disposal and settlement join.
  let decide!: (owner: "admitted" | "cleanup") => void
  const decision = new Promise<"admitted" | "cleanup">((resolve) => {
    decide = resolve
  })
  const cleanup = pending.then(async (handle) => {
    if ((await decision) === "cleanup") await cleanupHandle(handle)
  })
  void cleanup.catch(() => undefined)
  try {
    const raw = await Promise.race([pending, controls.failure])
    decide("admitted")
    return { raw, controls }
  } catch (error) {
    decide("cleanup")
    const controlled = admissionError(request)
    if (controlled || error instanceof ProcessAbortedError || error instanceof ProcessDeadlineExceededError) {
      const primary = controlled ?? error
      controls.release()
      try {
        await awaitSettlement(cleanup, options)
      } catch (cleanupError) {
        const expectedControlSettlement =
          cleanupError === primary ||
          cleanupError === controls.signal.reason ||
          (controls.signal.aborted && cleanupError instanceof Error && cleanupError.name === "AbortError")
        if (!expectedControlSettlement) {
          throw combinedFailure([primary, cleanupError], "Process admission control and cleanup failed")
        }
        throw primary
      }
      throw primary
    }
    controls.release()
    throw error
  }
}
