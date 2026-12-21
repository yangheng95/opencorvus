import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { disposeTaskExecutionCapsule } from "@/execution-capsule/runtime"
import { Lock } from "@/util/lock"
import { awaitWithAbort } from "@/util/abort"
import { type Handle, type TaskCancellationRole } from "./contracts"
import { awaitWithTimeout, waitForOwnedPhysicalSettlement } from "./settlement"

const taskSpawnRegistrations = new Map<string, Set<Promise<void>>>()
const taskLeaseKey = (taskID: string, role: TaskCancellationRole) => `task-process:${taskID}:${role}`
const RUNTIME_MANDATORY_SPAWN_LEASE_KEY = "runtime-task-process:mandatory"

function registerTaskSpawn(leaseKey: string): () => void {
  let settle!: () => void
  const registration = new Promise<void>((resolve) => (settle = resolve))
  const registrations = taskSpawnRegistrations.get(leaseKey) ?? new Set<Promise<void>>()
  registrations.add(registration)
  taskSpawnRegistrations.set(leaseKey, registrations)
  return () => {
    registrations.delete(registration)
    if (registrations.size === 0) taskSpawnRegistrations.delete(leaseKey)
    settle()
  }
}

export async function taskProcessReadLease(taskID: string, role: TaskCancellationRole, signal?: AbortSignal) {
  const runtimeReservation = role === "mandatory" ? Lock.reserveRead(RUNTIME_MANDATORY_SPAWN_LEASE_KEY) : undefined
  let runtimeAdmission: Disposable | undefined
  let finishRegistration: (() => void) | undefined
  const leaseKey = taskLeaseKey(taskID, role)
  let reservation: ReturnType<typeof Lock.reserveRead> | undefined
  try {
    runtimeAdmission = runtimeReservation ? await awaitWithAbort(runtimeReservation.acquired, signal) : undefined
    reservation = Lock.reserveRead(leaseKey, () => {
      finishRegistration = registerTaskSpawn(leaseKey)
    })
    const lease = await awaitWithAbort(reservation.acquired, signal)
    return {
      finishRegistration: (handle?: Handle) => {
        if (handle) {
          void waitForOwnedPhysicalSettlement(handle)
            .then(async () => {
              if (role === "auxiliary") await Promise.allSettled([handle.settled])
              lease[Symbol.dispose]()
            })
            .catch(() => undefined)
        } else {
          lease[Symbol.dispose]()
        }
        finishRegistration?.()
        runtimeAdmission?.[Symbol.dispose]()
      },
    }
  } catch (error) {
    finishRegistration?.()
    reservation?.cancel()
    runtimeReservation?.cancel()
    runtimeAdmission?.[Symbol.dispose]()
    throw error
  }
}

/** Holds the Task process write lease across the physical stop proof and the
 * terminal commit so no new mutating Task process can enter the gap. */
export function taskLeaseOperations(operations: {
  disposeLiveProcessesForTask(
    taskID: string,
    role?: TaskCancellationRole,
    physicalExitOnly?: boolean,
    deadlineAt?: number,
  ): Promise<void>
  mandatoryTaskIDs(): string[]
}) {
  async function withTaskCancellationBarrier<T>(
    taskID: string,
    terminalCommit: () => Promise<T>,
    options?: { signal?: AbortSignal; deadlineAt?: number },
  ): Promise<T> {
    options?.signal?.throwIfAborted()
    const deadlineAt = options?.deadlineAt ?? processSettlementDeadline()
    const join = <T>(operation: Promise<T>) =>
      awaitWithAbort(
        awaitWithTimeout(
          operation,
          Math.max(0, deadlineAt - Date.now()),
          "Task " + taskID + " process settlement deadline exceeded",
        ),
        options?.signal,
      )
    const leaseKey = taskLeaseKey(taskID, "mandatory")
    const reservation = Lock.reserveWrite(leaseKey)
    try {
      const registrations = taskSpawnRegistrations.get(leaseKey)
      if (registrations) await join(Promise.all([...registrations]))
      options?.signal?.throwIfAborted()
      await operations.disposeLiveProcessesForTask(taskID, "mandatory", true, deadlineAt)
      options?.signal?.throwIfAborted()
      await disposeTaskExecutionCapsule(taskID)
      options?.signal?.throwIfAborted()
      using lease = await join(reservation.acquired)
      if (operations.mandatoryTaskIDs().includes(taskID))
        throw new Error("Task still owns mandatory processes after cancellation: " + taskID)
      options?.signal?.throwIfAborted()
      return await terminalCommit()
    } catch (error) {
      reservation.cancel()
      throw error
    }
  }

  /** Stops every Task-owned mutating process before this backend relinquishes
   * its exact physical process occurrence. Prompt/tool settlement runs
   * first, so no new mandatory spawn may be admitted while this proof runs. */
  async function acquireRuntimeMandatorySettlementGate(): Promise<Disposable> {
    const reservation = Lock.reserveWrite(RUNTIME_MANDATORY_SPAWN_LEASE_KEY)
    let gate: Disposable | undefined
    try {
      const deadlineAt = processSettlementDeadline()
      gate = await awaitWithTimeout(
        reservation.acquired,
        deadlineAt - Date.now(),
        "Runtime process admission timed out",
      )
      const results = await Promise.allSettled(
        operations
          .mandatoryTaskIDs()
          .map((taskID) => withTaskCancellationBarrier(taskID, async () => undefined, { deadlineAt })),
      )
      const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
      if (failures.length) throw new AggregateError(failures, "Runtime process settlement failed")
      if (operations.mandatoryTaskIDs().length)
        throw new Error("Runtime still owns mandatory processes after settlement")
      return gate
    } catch (error) {
      reservation.cancel()
      gate?.[Symbol.dispose]()
      throw error
    }
  }

  async function withTaskCheckpointLease<T>(taskID: string, run: () => Promise<T>): Promise<T> {
    const deadlineAt = processSettlementDeadline()
    const mandatoryLeaseKey = taskLeaseKey(taskID, "mandatory")
    const auxiliaryLeaseKey = taskLeaseKey(taskID, "auxiliary")
    const mandatoryReservation = Lock.reserveWrite(mandatoryLeaseKey)
    const auxiliaryReservation = Lock.reserveWrite(auxiliaryLeaseKey)
    try {
      const registrations = [
        ...(taskSpawnRegistrations.get(mandatoryLeaseKey) ?? []),
        ...(taskSpawnRegistrations.get(auxiliaryLeaseKey) ?? []),
      ]
      if (registrations.length > 0)
        await awaitWithTimeout(
          Promise.all(registrations),
          deadlineAt - Date.now(),
          "Task checkpoint admission timed out",
        )
      await operations.disposeLiveProcessesForTask(taskID, undefined, false, deadlineAt)
      await disposeTaskExecutionCapsule(taskID)
      using mandatoryLease = await mandatoryReservation.acquired
      using auxiliaryLease = await auxiliaryReservation.acquired
      return await run()
    } catch (error) {
      mandatoryReservation.cancel()
      auxiliaryReservation.cancel()
      throw error
    }
  }

  return { withTaskCancellationBarrier, acquireRuntimeMandatorySettlementGate, withTaskCheckpointLease }
}
