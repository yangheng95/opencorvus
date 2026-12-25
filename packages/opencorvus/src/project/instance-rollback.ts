import { Log } from "@/util/log"
import { State } from "./state"
import { GlobalBus } from "@/bus/global"
import { type InstanceContext as Context } from "./instance-context"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import { type RollbackOwner, type CacheEntry, type Lease } from "./instance-turns"
import { cache } from "./instance-leases"

function flattenErrors(errors: readonly unknown[]): Error[] {
  const result: Error[] = []
  for (const error of errors) {
    const values =
      error instanceof AggregateError
        ? flattenErrors(Array.from(error.errors))
        : [lifecycleError(error, "Instance rollback")]
    for (const value of values) if (!result.includes(value)) result.push(value)
  }
  return result
}

export function rollbackError(owner: RollbackOwner): Error {
  const errors = flattenErrors([owner.primaryError, ...owner.cleanupErrors])
  if (errors.length === 1) return errors[0]
  return new AggregateError(errors, `Instance bootstrap and rollback failed for ${owner.ctx.directory}`)
}

export function retainRollbackOwner(entry: CacheEntry, ctx: Context, primaryError: unknown): RollbackOwner {
  const failure = lifecycleError(primaryError, `Instance lifecycle for ${ctx.directory}`)
  const owner: RollbackOwner = { ctx, primaryError: failure, cleanupErrors: [] }
  entry.failure = { error: failure }
  entry.rollback = owner
  return owner
}

export function claimEntryFailure(entry: CacheEntry) {
  const failure = entry.failure
  entry.failure = undefined
  return failure
}

export function markEntryFailureReported(entry: CacheEntry, reported: unknown) {
  if (entry.failure?.error === reported) entry.failure = undefined
}

export function createRollbackCleanup(provideLeaseContext: <R>(
  lease: Lease, ctx: Context, fn: () => R, options: { allowRollback: boolean },
) => R) {
  async function retryRollbackCleanup(
    key: string,
    entry: CacheEntry,
    lease: Lease,
    owner = entry.rollback,
  ): Promise<void> {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance rollback cleanup")
    if (!owner || entry.rollback !== owner) return
    if (owner.cleanupAttempt) return await owner.cleanupAttempt
    const attempt = Promise.resolve()
      .then(() =>
        provideLeaseContext(lease, owner.ctx, () => State.dispose(owner.ctx.directory), { allowRollback: true }),
      )
      .then(() => {
        if (entry.rollback === owner) entry.rollback = undefined
        if (cache.get(key) === entry) cache.delete(key)
      })
      .catch((error) => {
        const cleanupError = lifecycleError(error, `Instance rollback cleanup for ${owner.ctx.directory}`)
        if (!owner.cleanupErrors.includes(cleanupError)) owner.cleanupErrors.push(cleanupError)
        const failure = rollbackError(owner)
        entry.failure = { error: failure }
        throw failure
      })
      .finally(() => {
        if (owner.cleanupAttempt === attempt) owner.cleanupAttempt = undefined
      })
    owner.cleanupAttempt = attempt
    return await attempt
  }

  async function rollbackContextTransaction(
    key: string,
    entry: CacheEntry,
    lease: Lease,
    ctx: Context,
    error: unknown,
  ): Promise<never> {
    const owner = retainRollbackOwner(entry, ctx, error)
    if (SchedulerTaskOwner.isActive()) throw owner.primaryError
    await retryRollbackCleanup(key, entry, lease, owner)
    throw owner.primaryError
  }

  return { retryRollbackCleanup, rollbackContextTransaction }
}

export async function disposeEntry(key: string, entry: CacheEntry, ctx: Context) {
  Log.Default.info("disposing instance", { directory: ctx.directory })
  try {
    await State.dispose(ctx.directory)
  } catch (error) {
    const owner = retainRollbackOwner(entry, ctx, error)
    throw owner.primaryError
  }
  if (entry.abandoned) return
  if (cache.get(key) === entry) cache.delete(key)
  GlobalBus.emit("event", {
    directory: ctx.directory,
    payload: {
      type: "server.instance.disposed",
      properties: {
        directory: ctx.directory,
      },
    },
  })
}
