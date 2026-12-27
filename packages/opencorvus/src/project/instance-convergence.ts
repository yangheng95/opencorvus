import { Log } from "@/util/log"
import type { InstanceContext } from "./instance-context"
import { cache, leaseContext, createLease, closeLease } from "./instance-leases"
import { type CacheEntry, type TurnRelease, type Lease, acquireEntryTurn, tryClaimIdleEntryTurn, cancelInstanceBackgroundWork } from "./instance-turns"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import { Flag } from "@/flag/flag"
import { waitForRuntimeSettlementIdle } from "@/runtime/execution-settlement"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"

export class InstanceProcessAdmissionClosedError extends Error {
  override readonly name = "InstanceProcessAdmissionClosedError"

  constructor() {
    super("Instance process admission is closed during runtime settlement")
  }
}

export class InstanceSettlementInactivityError extends Error {
  override readonly name = "InstanceSettlementInactivityError"

  constructor(
    readonly labels: string[],
    readonly inactivityTimeoutMilliseconds: number,
  ) {
    super(
      `Instance settlement made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
        `active authorities: ${labels.join(", ") || "unknown"}`,
    )
  }
}

export async function awaitSettlementPromise<T>(input: {
  label: string
  settled: Promise<T>
  inactivityTimeoutMilliseconds: number
}): Promise<T> {
  return await withTimeout(input.settled, input.inactivityTimeoutMilliseconds, input.label).catch((error) => {
    if (!(error instanceof AwaitTimeoutError)) throw error
    throw new InstanceSettlementInactivityError([input.label], input.inactivityTimeoutMilliseconds)
  })
}

/** Acquire a tail turn, bounded. Lifecycle disposers own settlement budgets;
 *  when the tail does not free up within the budget the caller gets a named
 *  inactivity error instead of a silent hang. An expired waiter releases its
 *  turn the moment it is granted so the queue keeps moving. */
export function acquireEntryTurnWithin(
  entry: CacheEntry,
  label: string,
  inactivityTimeoutMilliseconds: number,
): Promise<TurnRelease> {
  return new Promise((resolve, reject) => {
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      reject(new InstanceSettlementInactivityError([label], inactivityTimeoutMilliseconds))
    }, inactivityTimeoutMilliseconds)
    ;(timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.()
    void acquireEntryTurn(entry).then((release) => {
      if (expired) {
        release()
        return
      }
      clearTimeout(timer)
      resolve(release)
    })
  })
}

export function createInstanceConvergence({
  assertNotDisposing, admissionClosed, cleanupRollback, disposeIdle,
}: {
  assertNotDisposing(directory?: string, ifProcessClosing?: "decline"): boolean
  admissionClosed(projectID: string): boolean
  cleanupRollback(key: string, entry: CacheEntry, lease: Lease): Promise<void>
  disposeIdle(key: string, entry: CacheEntry, lease: Lease, context: InstanceContext): Promise<void>
}) {
  let convergenceTail = Promise.resolve()
  let convergenceRequested = false
  let scheduledMaximumRetained = 1
  let scheduledConvergence: Promise<void> | undefined
  const pendingEvictions = new Set<CacheEntry>()
  const pendingEvictionSettlements = new Map<CacheEntry, Promise<void>>()
  let beforeConvergenceDisposalForTest:
    | ((input: { directory: string; projectID?: string }) => void | Promise<void>)
    | undefined
  let processSettlementGate: symbol | undefined

  function requestConvergenceIfOpen() {
    if (processSettlementGate || !assertNotDisposing(undefined, "decline")) return
    try {
      scheduleConvergence({ maximumRetained: scheduledMaximumRetained })
    } catch (error) {
      Log.Default.error("instance cache convergence rescheduling failed", { error })
    }
  }

  function acquireProcessSettlementGate(): Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> } {
    if (processSettlementGate) throw new Error("Instance process settlement is already in progress")
    const token = Symbol("instance-process-settlement")
    processSettlementGate = token
    return {
      async waitForIdle(inactivityTimeoutMilliseconds) {
        if (processSettlementGate !== token) throw new Error("Instance process settlement gate is no longer active")
        // Background work owns serving leases and needs this cancellation to
        // unwind. Broadcast to every Project before joining any lease; disposal
        // runs only after this process-wide drain has completed.
        for (const entry of cache.values()) cancelInstanceBackgroundWork(entry, "process settlement")
        await waitForRuntimeSettlementIdle({
          snapshot: () =>
            [...cache.entries()].flatMap(([key, entry]) =>
              [...entry.activeLeases].map((lease) => ({
                label:
                  `instance:${key}:${lease.serving ? "serving" : "exclusive"}:` +
                  `activities=${lease.activities.size}:closing=${String(lease.closing)}`,
                settled: lease.closedSignal,
              })),
            ),
          inactivityTimeoutMilliseconds,
          inactivityError: (labels) => new InstanceSettlementInactivityError(labels, inactivityTimeoutMilliseconds),
        })
      },
      [Symbol.dispose]() {
        if (processSettlementGate !== token) return
        processSettlementGate = undefined
        if (convergenceRequested && !scheduledConvergence) requestConvergenceIfOpen()
      },
    }
  }

  async function converge(input: { maximumRetained: number }) {
    assertNotDisposing()
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance cache convergence")
    if (leaseContext.tryUse()) {
      throw new Error("Cannot converge the instance cache from within an active instance callback")
    }
    const operation = convergenceTail.then(async () => {
      const maximumRetained = Math.max(1, Math.floor(input.maximumRetained))
      const disposed: string[] = []
      const failures: Array<{ directory: string; message: string }> = []
      const candidates = [...cache.entries()].sort(
        ([leftKey, left], [rightKey, right]) => left.lastAccess - right.lastAccess || leftKey.localeCompare(rightKey),
      )
      for (const [key, entry] of candidates) {
        if (cache.size - pendingEvictions.size <= maximumRetained) break
        if (cache.get(key) !== entry || pendingEvictions.has(entry)) continue
        if (
          entry.occurrence?.replayRunID ||
          (entry.occurrence && admissionClosed(entry.occurrence.projectID))
        )
          continue
        const release = tryClaimIdleEntryTurn(entry)
        if (!release) continue
        pendingEvictions.add(entry)
        const lease = createLease(key, entry, false)
        const directory = entry.rollback?.ctx.directory ?? key
        const disposal = (async () => {
          try {
            if (entry.rollback) {
              await cleanupRollback(key, entry, lease)
              return { status: "disposed" as const, directory }
            }
            const ctx = await entry.context
            if (cache.get(key) !== entry) return { status: "replaced" as const, directory }
            if (entry.occurrence && admissionClosed(entry.occurrence.projectID)) {
              return { status: "retained" as const, directory: ctx.directory }
            }
            await beforeConvergenceDisposalForTest?.({
              directory: ctx.directory,
              projectID: entry.occurrence?.projectID,
            })
            await disposeIdle(key, entry, lease, ctx)
            return { status: "disposed" as const, directory: ctx.directory }
          } catch (error) {
            return {
              status: "failed" as const,
              directory,
              message: lifecycleError(error, `Instance convergence for ${directory}`).message,
            }
          } finally {
            try {
              await closeLease(lease)
            } finally {
              release()
              pendingEvictions.delete(entry)
            }
          }
        })()
        const evictionSettlement = disposal.then(() => undefined)
        pendingEvictionSettlements.set(entry, evictionSettlement)
        void evictionSettlement
          .finally(() => {
            if (pendingEvictionSettlements.get(entry) === evictionSettlement) {
              pendingEvictionSettlements.delete(entry)
            }
          })
          .catch(() => undefined)
        let timeout: ReturnType<typeof setTimeout> | undefined
        const outcome = await Promise.race([
          disposal,
          new Promise<{ status: "timed-out"; directory: string; message: string }>((resolve) => {
            timeout = setTimeout(
              () =>
                resolve({
                  status: "timed-out",
                  directory,
                  message: `Instance convergence for ${directory} did not settle within ${Flag.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS}ms`,
                }),
              Flag.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS,
            )
            timeout.unref()
          }),
        ])
        if (timeout) clearTimeout(timeout)
        if (outcome.status === "disposed") disposed.push(outcome.directory)
        if (outcome.status === "failed" || outcome.status === "timed-out") {
          failures.push({ directory: outcome.directory, message: outcome.message })
        }
        if (outcome.status === "timed-out") {
          const scheduled = !!scheduledConvergence
          void disposal
            .then((settled) => {
              Log.Default.info("delayed Project runtime convergence settled", { directory, outcome: settled })
              if (scheduled) requestConvergenceIfOpen()
            })
            .catch((error) => Log.Default.error("delayed Project runtime convergence failed", { directory, error }))
        }
      }
      let active = 0
      for (const entry of cache.values()) if (entry.activeLeases.size > 0) active += 1
      return {
        maximumRetained,
        retained: cache.size,
        active,
        disposed,
        ...(failures.length > 0 ? { failures } : {}),
      }
    })
    convergenceTail = operation.then(
      () => undefined,
      () => undefined,
    )
    return await operation
  }
  function scheduleConvergence(input: { maximumRetained: number }) {
    assertNotDisposing()
    scheduledMaximumRetained = Math.max(1, Math.floor(input.maximumRetained))
    convergenceRequested = true
    if (scheduledConvergence) return
    scheduledConvergence = Promise.resolve()
      .then(async () => {
        while (convergenceRequested) {
          convergenceRequested = false
          const result = await converge({ maximumRetained: scheduledMaximumRetained })
          if (result.disposed.length > 0 || result.failures?.length) {
            Log.Default.info("converged idle Project runtimes", result)
          }
        }
      })
      .catch((error) => {
        if (error instanceof InstanceProcessAdmissionClosedError) return
        Log.Default.error("scheduled instance cache convergence failed", { error })
      })
      .finally(() => {
        scheduledConvergence = undefined
        if (convergenceRequested) requestConvergenceIfOpen()
      })
  }

  function installBeforeConvergenceDisposal(
    hook: (input: { directory: string; projectID?: string }) => void | Promise<void>,
  ): Disposable {
    if (beforeConvergenceDisposalForTest) throw new Error("Instance convergence disposal hook is already installed")
    beforeConvergenceDisposalForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeConvergenceDisposalForTest === hook) beforeConvergenceDisposalForTest = undefined
      },
    }
  }

  return {
    acquireProcessSettlementGate, converge, scheduleConvergence, installBeforeConvergenceDisposal,
    pendingEvictionSettlements,
    isSettling: () => processSettlementGate !== undefined,
  }
}
