import { rollbackError, claimEntryFailure, markEntryFailureReported, disposeEntry } from "./instance-rollback"
import { projectLifecycle } from "@/application/execution"
import { Log } from "@/util/log"
import { Project } from "./project"
import { State } from "./state"
import { iife } from "@/util/iife"
import { Filesystem } from "@/util/filesystem"
import { ProjectInstanceContext, type InstanceContext as Context } from "./instance-context"
import { createInstanceState } from "./instance-state"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import { Flag } from "@/flag/flag"
import { waitForRuntimeSettlementIdle } from "@/runtime/execution-settlement"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"

import {
  type TurnRelease,
  type CacheEntry,
  type Lease,
  entryTurnContext,
  acquireEntryTurn,
  otherServingOpen,
  holdsEntryTurn,
  runTeardownTurn,
  tryClaimIdleEntryTurn,
  cancelInstanceBackgroundWork,
} from "./instance-turns"
import {
  cache,
  assertInheritedLeaseOpen,
  leaseContext,
  createLease,
  closeLease,
  runOutsideInstanceContext,
  createLeaseLifecycleScope,
  startLeaseActivity,
  runLeaseTrackedOperation,
  runLeaseLifecycle,
  assertNoRecursiveLifecycle,
  abandonLease,
} from "./instance-leases"
import type { ActiveInstanceInput, InstanceApi, ProjectDeletionAdmission } from "./instance-api"
import { createInstancePreparation, TEARDOWN_REQUIRED } from "./instance-preparation"
import { createInstanceAdmission } from "./instance-admission"

export type { ProjectDeletionAdmission, InstanceCacheConvergence } from "./instance-api"
const prep = createInstancePreparation(reenterActiveInstance)
const {
  closedProjectAdmissions,
  instanceCacheKey,
  seedProjectDeletionIdentity,
  withPreparationAuthority,
  provideLeaseContext,
  assertEntryCurrent,
  assertContextHealthy,
  refreshContextInTurn,
  prepareContextInTurn,
  needsProjectRefresh,
  retryRollbackCleanup,
} = prep

export { runOutsideInstanceContext, registerInstanceHealthCheck, runAsInstanceActivity } from "./instance-leases"

const projectDeletionAdmissionTokens = new WeakMap<ProjectDeletionAdmission, symbol>()

let convergenceTail = Promise.resolve()
let convergenceRequested = false
let scheduledMaximumRetained = 1
let scheduledConvergence: Promise<void> | undefined
const pendingEvictions = new Set<CacheEntry>()
const pendingEvictionSettlements = new Map<CacheEntry, Promise<void>>()
let beforeConvergenceDisposalForTest:
  | ((input: { directory: string; projectID?: string }) => void | Promise<void>)
  | undefined

const disposal = {
  all: undefined as Promise<void> | undefined,
}
let processSettlementGate: symbol | undefined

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

async function awaitSettlementPromise<T>(input: {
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
function acquireEntryTurnWithin(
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

function assertNotDisposing(directory?: string, ifProcessClosing?: "decline"): boolean {
  if (disposal.all || (processSettlementGate && !leaseContext.tryUse())) {
    if (ifProcessClosing === "decline") return false
    if (disposal.all) throw new Error("Cannot enter an instance while global instance disposal is in progress")
    throw new InstanceProcessAdmissionClosedError()
  }
  if (directory) {
    for (const [projectID, admission] of closedProjectAdmissions) {
      if (admission.directories.some((registered) => Filesystem.overlaps(registered, directory))) {
        throw new Error(`Project ${projectID} instance admission is closed during deletion`)
      }
    }
  }
  return true
}

function requestConvergenceIfOpen() {
  if (processSettlementGate || !assertNotDisposing(undefined, "decline")) return
  try {
    Instance.scheduleConvergence({ maximumRetained: scheduledMaximumRetained })
  } catch (error) {
    Log.Default.error("instance cache convergence rescheduling failed", { error })
  }
}

/**
 * Run work in the background of the current instance, cancelled by teardown.
 *
 * The work runs under its own serving lease, so its context stays valid for
 * exactly as long as it runs — a detached callback loses the context the
 * moment its scheduling scope ends. What makes that lease safe is the
 * cancellation: teardown aborts the work's signal before it drains serving
 * handles, so the work unwinds at its next checkpoint instead of being the
 * lease teardown waits on forever. That pairing is the difference between
 * this and `Instance.provide` from a fire-and-forget callback, which is a
 * deadlock against disposal.
 *
 * The work owns its own durable recovery. A cancelled or failed run is logged
 * and dropped here; whatever durable state the work maintains is what the
 * next trigger resumes from.
 * An optional state owner also cancels admission when work is queued during
 * teardown, after the instance has already cancelled earlier background work.
 * Completion always includes settlement of work that acquired its lease.
 */
export function runInstanceBackgroundWork(
  label: string,
  work: (signal: AbortSignal) => Promise<void>,
  ownerSignal?: AbortSignal,
): Promise<void> {
  // Only the instance context is required: schedulers such as a durable Bus
  // delivery replayed from the outbox run with a project identity but no
  // lease of their own, and background work must be schedulable from exactly
  // those places.
  const directory = ProjectInstanceContext.use().directory
  const entry = cache.get(instanceCacheKey(directory))
  if (!entry) {
    throw new Error(`Instance background work has no live instance for ${directory}`)
  }
  const controller = new AbortController()
  const signal = ownerSignal ? AbortSignal.any([controller.signal, ownerSignal]) : controller.signal
  entry.backgroundWork.add(controller)
  // A serving owner being drained cannot wait for new work queued behind
  // that same teardown. The exclusive lifecycle owner may still schedule its
  // newly initialized state's recovery; it has already drained serving work.
  if (entry.teardownParks.size > 0 && !holdsEntryTurn(entry)) {
    controller.abort(new Error("Instance background admission is closed during teardown"))
  }
  return runOutsideInstanceContext(() =>
    Instance.provide({
      directory,
      signal,
      fn: async () => {
        signal.throwIfAborted()
        // The controller guards exactly one entry. If that entry was replaced
        // or deleted between scheduling and admission — a teardown drained
        // and this provide re-created the instance — running here would put
        // uncancellable work on an entry whose teardown already cancelled,
        // which is the deadlock this primitive exists to prevent.
        if (cache.get(instanceCacheKey(directory)) !== entry) {
          throw signal.reason ?? new Error(`Instance background work outlived its instance: ${label}`)
        }
        await work(signal)
      },
    }),
  )
    .catch((error) => {
      if (signal.aborted && error === signal.reason) return
      Log.Default.warn("instance background work did not complete", {
        label,
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    })
    .finally(() => {
      entry.backgroundWork.delete(controller)
    })
    .then(() => undefined)
}

export function reenterActiveInstance<R>(
  input: Omit<ActiveInstanceInput<R>, "projectDeletionAdmission">,
): Promise<Awaited<R> | undefined> {
  return runOutsideInstanceContext(() => Instance.tryProvideActive(input))
}

export const Instance: InstanceApi = {
  acquireProcessSettlementGate(): Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> } {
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
  },
  ...createInstanceAdmission(prep, projectDeletionAdmissionTokens, assertNotDisposing, runInstanceBackgroundWork),
  async closeProjectAdmission(input) {
    if (closedProjectAdmissions.has(input.projectID)) {
      throw new Error(`Project ${input.projectID} instance admission is already closed`)
    }
    const token = Symbol(input.projectID)
    const discoveries = new Map(
      [...cache.entries()]
        .filter(([, entry]) => !entry.occurrence?.projectID)
        .map(([key, entry]) => [entry.identityKnown, key] as const),
    )
    const directories = input.directories.map((directory) => Filesystem.resolve(directory))
    closedProjectAdmissions.set(input.projectID, {
      token,
      directories,
      discoveries,
    })
    for (const discovery of discoveries.keys()) {
      void discovery.finally(() => discoveries.delete(discovery)).catch(() => undefined)
    }
    const seededEntries: Array<{ key: string; entry: CacheEntry }> = []
    const discardUnusedSeededEntries = () => {
      for (const { key, entry } of seededEntries) {
        if (cache.get(key) === entry && !entry.initialized) cache.delete(key)
      }
    }
    try {
      await Promise.allSettled(discoveries.keys())
      await waitForRuntimeSettlementIdle({
        snapshot: () =>
          [...pendingEvictionSettlements]
            .filter(([entry]) => entry.occurrence?.projectID === input.projectID)
            .map(([entry, settled]) => ({
              label: `project-convergence:${entry.occurrence?.projectID}`,
              settled,
            })),
        inactivityTimeoutMilliseconds: Flag.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS,
        inactivityError: (labels) =>
          new InstanceSettlementInactivityError(labels, Flag.OPENCORVUS_PROJECT_RUNTIME_DISPOSAL_TIMEOUT_MS),
      })
      await Promise.resolve()
      const occurrence = Project.occurrence(input.projectID)
      if (!occurrence) {
        throw new Error(`Project ${input.projectID} disappeared while closing deletion admission`)
      }
      for (const directory of directories) {
        const seeded = seedProjectDeletionIdentity(directory, occurrence.project, occurrence.generation)
        if (seeded) seededEntries.push(seeded)
      }
      const authority: ProjectDeletionAdmission = {
        projectID: input.projectID,
        [Symbol.dispose]() {
          // Once authority is returned, deletion settlement may initialize lazy
          // State on these identities. Retain any entries not formally disposed
          // so ordinary bootstrap or later convergence can own their cleanup.
          if (closedProjectAdmissions.get(input.projectID)?.token === token) {
            closedProjectAdmissions.delete(input.projectID)
          }
          projectDeletionAdmissionTokens.delete(authority)
        },
      }
      projectDeletionAdmissionTokens.set(authority, token)
      return authority
    } catch (error) {
      // No async work runs between seeding and authority publication, so entries
      // created by a failed pre-authority handshake are still safe to discard.
      discardUnusedSeededEntries()
      if (closedProjectAdmissions.get(input.projectID)?.token === token) {
        closedProjectAdmissions.delete(input.projectID)
      }
      throw error
    }
  },
  async disposeProjectEntries(projectID, inactivityTimeoutMilliseconds = 60_000) {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("Project instance disposal")
    if (leaseContext.tryUse()) {
      throw new Error("Cannot dispose Project instances from within an active instance callback")
    }
    const errors: unknown[] = []
    const processed = new Set<CacheEntry>()
    const admission = closedProjectAdmissions.get(projectID)
    if (!admission) throw new Error(`Project ${projectID} instance admission must be closed before disposal`)
    for (;;) {
      await waitForRuntimeSettlementIdle({
        snapshot: () =>
          [...admission.discoveries].map(([settled, key]) => ({
            label: `project-discovery:${key}`,
            settled,
          })),
        inactivityTimeoutMilliseconds,
        inactivityError: (labels) => new InstanceSettlementInactivityError(labels, inactivityTimeoutMilliseconds),
      })
      const targets = [...cache.entries()].filter(
        ([, entry]) => entry.occurrence?.projectID === projectID && !processed.has(entry),
      )
      // Project deletion is a teardown like any other: an in-flight background
      // model turn must be cancelled, not waited out of the inactivity budget.
      for (const [, entry] of targets) cancelInstanceBackgroundWork(entry, "project instance disposal")
      if (targets.length === 0) {
        if (admission.discoveries.size === 0) break
        continue
      }
      for (const [key, entry] of targets) {
        processed.add(entry)
        const waitForLeaseSettlement = () =>
          waitForRuntimeSettlementIdle({
            snapshot: () =>
              [...entry.activeLeases].map((lease) => ({
                label:
                  `project-instance:${key}:${lease.serving ? "serving" : "exclusive"}:` +
                  `activities=${lease.activities.size}`,
                settled: lease.closedSignal,
              })),
            inactivityTimeoutMilliseconds,
            inactivityError: (labels) => new InstanceSettlementInactivityError(labels, inactivityTimeoutMilliseconds),
          })
        await waitForLeaseSettlement()
        let release = await acquireEntryTurnWithin(entry, `project-instance-lock:${key}`, inactivityTimeoutMilliseconds)
        // A serving handle admitted between the settlement wait and the turn
        // grant still owns the shared context; hand the turn back and wait it
        // out under the same inactivity budget.
        while (otherServingOpen(entry)) {
          release()
          await waitForLeaseSettlement()
          release = await acquireEntryTurnWithin(entry, `project-instance-lock:${key}`, inactivityTimeoutMilliseconds)
        }
        const lease = createLease(key, entry, false)
        let abandoned = false
        try {
          const ctx = await awaitSettlementPromise({
            label: `project-context:${key}`,
            settled: entry.context,
            inactivityTimeoutMilliseconds,
          })
          if (cache.get(key) !== entry || ctx.project.id !== projectID) continue
          const disposal = entryTurnContext.provide(entry, () =>
            leaseContext.provide(lease, () =>
              provideLeaseContext(lease, ctx, () =>
                runLeaseLifecycle(lease, "Project instance disposal", async () => {
                  if (entry.rollback) await retryRollbackCleanup(key, entry, lease, entry.rollback)
                  else await disposeEntry(key, entry, ctx)
                }),
              ),
            ),
          )
          try {
            await awaitSettlementPromise({
              label: `project-instance-disposal:${key}`,
              settled: disposal,
              inactivityTimeoutMilliseconds,
            })
          } catch (error) {
            if (error instanceof InstanceSettlementInactivityError) {
              abandoned = true
              entry.abandoned = true
              State.abandon(ctx.directory)
              if (cache.get(key) === entry) cache.delete(key)
              abandonLease(lease)
              void disposal.catch(() => undefined)
            }
            throw error
          }
        } catch (error) {
          errors.push(error)
        } finally {
          try {
            if (!abandoned) await closeLease(lease)
          } finally {
            release()
          }
        }
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, `Failed to dispose Project ${projectID} Instance entries`)
  },
  get directory() {
    return ProjectInstanceContext.use().directory
  },
  get worktree() {
    return ProjectInstanceContext.use().worktree
  },
  get project() {
    return ProjectInstanceContext.use().project
  },
  get projectGeneration() {
    return ProjectInstanceContext.use().projectGeneration
  },
  current() {
    return ProjectInstanceContext.tryUse()
  },
  async refresh(directory = Instance.directory) {
    const resolved = Filesystem.resolve(directory)
    assertNotDisposing(resolved)
    assertInheritedLeaseOpen(leaseContext.tryUse(), "refresh an instance")
    const key = instanceCacheKey(resolved)
    assertNoRecursiveLifecycle(key, "refresh an instance")
    const entry = cache.get(key)
    if (!entry) throw new Error(`Cannot refresh inactive instance: ${resolved}`)
    const inheritedLease = leaseContext.tryUse()
    let lease: Lease
    let owned = false
    let chain: Lease | undefined
    if (inheritedLease?.key === key) {
      if (inheritedLease.entry !== entry) throw new Error(`Cannot refresh replaced instance cache entry: ${key}`)
      lease = inheritedLease
      chain = inheritedLease
    } else {
      lease = createLease(key, entry, false)
      owned = true
    }
    // Refresh can retire the shared context, so it runs as a teardown
    // turn: serving handles outside the ambient chain drain first, and the
    // chain itself is excused so an in-callback refresh stays live.
    const scope = createLeaseLifecycleScope(lease, "instance refresh")
    const run = () =>
      startLeaseActivity(lease, () =>
        runLeaseTrackedOperation(lease, "instance refresh", () =>
          runTeardownTurn(
            entry,
            chain,
            () =>
              scope.run(async () => {
                assertEntryCurrent(key, entry)
                if (entry.rollback) throw rollbackError(entry.rollback)
                const current = await entry.context
                if (needsProjectRefresh(current)) {
                  SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance refresh")
                  const prepared = await prepareContextInTurn(key, entry, lease, undefined, chain)
                  if (prepared === TEARDOWN_REQUIRED) {
                    throw new Error(`Instance refresh found open serving handles after draining: ${key}`)
                  }
                  return prepared
                }
                assertContextHealthy(entry)
                return refreshContextInTurn(key, entry, lease, undefined, true)
              }),
            withPreparationAuthority,
          ),
        ),
      )
    try {
      if (owned) {
        const current = await entry.context
        return await leaseContext.provide(lease, () => provideLeaseContext(lease, current, run))
      }
      return await run()
    } finally {
      scope.close()
      if (owned) await closeLease(lease)
    }
  },
  /**
   * Check if a path is within the project boundary.
   * Returns true if path is inside Instance.directory OR Instance.worktree.
   * Paths within the worktree but outside the working directory should not trigger external_directory permission.
   */
  containsPath(filepath: string) {
    if (Filesystem.contains(Instance.directory, filepath)) return true
    return Filesystem.contains(Instance.worktree, filepath)
  },
  state<S>(
    init: () => S,
    dispose: ((state: Awaited<S>) => Promise<void>) | undefined,
    label: string,
  ): State.Accessor<S> {
    return createInstanceState(init, dispose, label)
  },
  async dispose() {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance disposal")
    const inheritedLease = leaseContext.use()
    assertInheritedLeaseOpen(inheritedLease, "dispose an instance")
    const directory = Instance.directory
    const key = instanceCacheKey(directory)
    assertNoRecursiveLifecycle(key, "dispose an instance")
    const entry = cache.get(key)
    if (!entry) throw new Error(`Cannot dispose inactive instance: ${directory}`)
    if (inheritedLease.key !== key || inheritedLease.entry !== entry) {
      throw new Error(`Cannot dispose an instance outside its active cache lease: ${key}`)
    }
    // Disposal drains every serving handle except its own ambient chain, and
    // gates new admissions while it waits, so it can neither deadlock on its
    // caller nor starve behind a continuous admission stream.
    await runLeaseLifecycle(inheritedLease, "instance disposal", () =>
      runTeardownTurn(entry, inheritedLease, async () => {
        assertEntryCurrent(key, entry)
        if (entry.rollback) throw rollbackError(entry.rollback)
        const ctx = await entry.context
        await disposeEntry(key, entry, ctx)
      }),
    )
  },
  async converge(input) {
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
          (entry.occurrence && closedProjectAdmissions.has(entry.occurrence.projectID))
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
              await entryTurnContext.provide(entry, () =>
                leaseContext.provide(lease, () =>
                  provideLeaseContext(
                    lease,
                    entry.rollback!.ctx,
                    () =>
                      runLeaseLifecycle(lease, "instance rollback convergence", () =>
                        retryRollbackCleanup(key, entry, lease),
                      ),
                    { allowRollback: true },
                  ),
                ),
              )
              return { status: "disposed" as const, directory }
            }
            const ctx = await entry.context
            if (cache.get(key) !== entry) return { status: "replaced" as const, directory }
            if (entry.occurrence && closedProjectAdmissions.has(entry.occurrence.projectID)) {
              return { status: "retained" as const, directory: ctx.directory }
            }
            await beforeConvergenceDisposalForTest?.({
              directory: ctx.directory,
              projectID: entry.occurrence?.projectID,
            })
            await entryTurnContext.provide(entry, () =>
              leaseContext.provide(lease, () =>
                provideLeaseContext(lease, ctx, () =>
                  runLeaseLifecycle(lease, "instance cache convergence", () => disposeEntry(key, entry, ctx)),
                ),
              ),
            )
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
  },
  scheduleConvergence(input) {
    assertNotDisposing()
    scheduledMaximumRetained = Math.max(1, Math.floor(input.maximumRetained))
    convergenceRequested = true
    if (scheduledConvergence) return
    scheduledConvergence = Promise.resolve()
      .then(async () => {
        while (convergenceRequested) {
          convergenceRequested = false
          const result = await Instance.converge({ maximumRetained: scheduledMaximumRetained })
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
  },
  async disposeAll() {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("global instance disposal")
    if (leaseContext.tryUse()) {
      throw new Error("Cannot dispose all instances from within an active instance callback")
    }
    if (disposal.all) return disposal.all

    disposal.all = iife(async () => {
      Log.Default.info("disposing all instances")
      const entries = [...cache.entries()]
      const errors: unknown[] = []
      // Scheduled tasks can retain Project leases until their cancellation
      // settles. Cancel both owner classes before draining either: a scheduled
      // task may itself be waiting for instance-owned background work.
      for (const [, entry] of entries) cancelInstanceBackgroundWork(entry, "global instance disposal")
      await projectLifecycle.get().disposeScheduler()
      for (const [key, entry] of entries) {
        await Promise.all([...entry.activeLeases].map((lease) => lease.closedSignal))
        let release = await acquireEntryTurn(entry)
        // A lease admitted between the settlement wait and the turn grant is
        // waited out; global disposal already rejects new admissions, so this
        // converges.
        while (entry.activeLeases.size > 0) {
          release()
          await Promise.all([...entry.activeLeases].map((lease) => lease.closedSignal))
          release = await acquireEntryTurn(entry)
        }
        const lease = createLease(key, entry, false)
        try {
          let ctx: Context | undefined
          let contextError: unknown
          try {
            ctx = await entry.context
          } catch (error) {
            contextError = error
          }
          if (entry.rollback) {
            try {
              const owner = entry.rollback
              await entryTurnContext.provide(entry, () =>
                leaseContext.provide(lease, () =>
                  provideLeaseContext(lease, owner.ctx, () =>
                    runLeaseLifecycle(lease, "instance rollback disposal", () =>
                      retryRollbackCleanup(key, entry, lease, owner),
                    ),
                  ),
                ),
              )
            } catch (error) {
              errors.push(error)
              markEntryFailureReported(entry, error)
              continue
            }
            const failure = claimEntryFailure(entry)
            if (failure) errors.push(failure.error)
            if (contextError) errors.push(contextError)
            continue
          }
          if (contextError) {
            errors.push(contextError)
            if (cache.get(key) === entry) cache.delete(key)
            continue
          }
          if (!ctx || cache.get(key) !== entry) {
            const failure = claimEntryFailure(entry)
            if (failure) errors.push(failure.error)
            continue
          }
          await entryTurnContext.provide(entry, () =>
            leaseContext.provide(lease, () =>
              provideLeaseContext(lease, ctx!, () =>
                runLeaseLifecycle(lease, "global instance disposal", () => disposeEntry(key, entry, ctx!)),
              ),
            ),
          )
        } catch (error) {
          errors.push(error)
          markEntryFailureReported(entry, error)
        } finally {
          try {
            await closeLease(lease)
          } finally {
            release()
          }
        }
      }
      if (errors.length > 0) throw new AggregateError(errors, "One or more instances failed to dispose")
    }).finally(() => {
      disposal.all = undefined
    })

    return disposal.all
  },
}

export const InstanceTestHooks = {
  installBeforeConvergenceDisposal(
    hook: (input: { directory: string; projectID?: string }) => void | Promise<void>,
  ): Disposable {
    if (beforeConvergenceDisposalForTest) throw new Error("Instance convergence disposal hook is already installed")
    beforeConvergenceDisposalForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeConvergenceDisposalForTest === hook) beforeConvergenceDisposalForTest = undefined
      },
    }
  },
  isProjectAdmissionClosed(projectID: string): boolean {
    return closedProjectAdmissions.has(projectID)
  },
  async acquireCacheWriteLock(directory: string): Promise<Disposable> {
    const key = instanceCacheKey(Filesystem.resolve(directory))
    const entry = cache.get(key)
    if (!entry) throw new Error(`Cannot acquire a test cache lock for inactive instance: ${directory}`)
    const release = await acquireEntryTurn(entry)
    return { [Symbol.dispose]: release }
  },
}
