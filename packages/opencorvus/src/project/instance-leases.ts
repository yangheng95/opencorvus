import { Context as RuntimeContext } from "../util/context"
import { ProjectInstanceContext, withoutProjectInstanceContext, type InstanceContextAuthority } from "./instance-context"
import { withoutInstanceLifecycleContext } from "./instance-lifecycle-context"
import { type CacheEntry, type Lease, entryTurnContext, otherServingOpen, notifyServingObservers } from "./instance-turns"

interface LifecycleScope {
  key: string
  lease: Lease
  label: string
  closed: boolean
}

interface ActivityScope {
  lease: Lease
  closed: boolean
}

export const leaseContext = RuntimeContext.create<Lease>("instance-lease")
export const identityRetentionContext = RuntimeContext.create<{
  leases: Map<CacheEntry, Lease>
  closed: boolean
}>("instance-identity-retention")
export const lifecycleContext = RuntimeContext.create<LifecycleScope>("instance-lifecycle")
export const activityContext = RuntimeContext.create<ActivityScope>("instance-activity")
export const cache = new Map<string, CacheEntry>()

const INITIAL_LEASE_TAIL = Promise.resolve()

export function createLease(key: string, entry: CacheEntry, serving: boolean): Lease {
  let signalClosed!: () => void
  const closedSignal = new Promise<void>((resolve) => {
    signalClosed = resolve
  })
  const lease: Lease = {
    key,
    entry,
    serving,
    parkedForTeardown: false,
    preparationTail: INITIAL_LEASE_TAIL,
    lifecycleTail: INITIAL_LEASE_TAIL,
    activities: new Set(),
    closedSignal,
    signalClosed,
    closing: false,
    closed: false,
  }
  entry.activeLeases.add(lease)
  return lease
}

export function retainProjectIdentity(key: string, entry: CacheEntry): void {
  const scope = identityRetentionContext.tryUse()
  if (!scope || scope.closed || scope.leases.has(entry)) return
  // Each callback still owns its original serving lease. This existing
  // non-serving lease prevents idle eviction between callbacks in one scope.
  scope.leases.set(entry, createLease(key, entry, false))
}

export async function closeLease(lease: Lease) {
  if (lease.closing || lease.closed) throw new Error(`Instance cache lease closed more than once: ${lease.key}`)
  lease.closing = true
  try {
    for (;;) {
      const lifecycleTail = lease.lifecycleTail
      await lifecycleTail
      const activities = [...lease.activities]
      if (activities.length > 0) await Promise.allSettled(activities)
      if (lifecycleTail === lease.lifecycleTail && lease.activities.size === 0) break
    }
  } finally {
    lease.closed = true
    lease.entry.activeLeases.delete(lease)
    lease.signalClosed()
    notifyServingObservers(lease.entry)
    if (lease.serving && !otherServingOpen(lease.entry)) await lease.entry.rollback?.draining
  }
}

export function abandonLease(lease: Lease): void {
  if (lease.closed) return
  lease.closing = true
  lease.closed = true
  lease.entry.activeLeases.delete(lease)
  lease.signalClosed()
  notifyServingObservers(lease.entry)
}

export async function runLeaseLifecycle<T>(lease: Lease, label: string, run: () => Promise<T>): Promise<T> {
  if (lease.closed) throw new Error(`Cannot start ${label} on a closed instance cache lease: ${lease.key}`)
  if (lease.closing) {
    const activity = activityContext.tryUse()
    if (activity?.lease !== lease || activity.closed) {
      throw new Error(`Cannot start ${label} on a closing instance cache lease: ${lease.key}`)
    }
  }
  const active = lifecycleContext.tryUse()
  if (active?.key === lease.key && !active.closed) {
    throw new Error(`Cannot start ${label} recursively while ${active.label} is active for ${lease.key}`)
  }
  const previous = lease.lifecycleTail
  let finish!: () => void
  const turn = new Promise<void>((resolve) => {
    finish = resolve
  })
  lease.lifecycleTail = previous.then(() => turn)
  await previous
  const scope = createLeaseLifecycleScope(lease, label)
  try {
    return await scope.run(run)
  } finally {
    scope.close()
    finish()
  }
}

export function createLeaseLifecycleScope(lease: Lease, label: string) {
  const scope: LifecycleScope = { key: lease.key, lease, label, closed: true }
  return {
    async run<T>(run: () => Promise<T>): Promise<T> {
      const active = lifecycleContext.tryUse()
      if (active?.key === lease.key && !active.closed) {
        throw new Error(`Cannot start ${label} recursively while ${active.label} is active for ${lease.key}`)
      }
      scope.closed = false
      return lifecycleContext.provide(scope, run)
    },
    close() {
      scope.closed = true
    },
  }
}

export async function runLeaseTrackedOperation<T>(lease: Lease, label: string, run: () => Promise<T>): Promise<T> {
  if (lease.closed) throw new Error(`Cannot start ${label} on a closed instance cache lease: ${lease.key}`)
  if (lease.closing) {
    const activity = activityContext.tryUse()
    if (activity?.lease !== lease || activity.closed) {
      throw new Error(`Cannot start ${label} on a closing instance cache lease: ${lease.key}`)
    }
  }
  const previous = lease.lifecycleTail
  let finish!: () => void
  const turn = new Promise<void>((resolve) => {
    finish = resolve
  })
  lease.lifecycleTail = previous.then(() => turn)
  await previous
  try {
    return await run()
  } finally {
    finish()
  }
}

export async function runLeasePreparation<T>(lease: Lease, run: () => Promise<T>): Promise<T> {
  const previous = lease.preparationTail
  let finish!: () => void
  const turn = new Promise<void>((resolve) => {
    finish = resolve
  })
  lease.preparationTail = previous.then(() => turn)
  await previous
  try {
    return await run()
  } finally {
    finish()
  }
}

export function isInheritedLeaseOpen(): boolean {
  const lease = leaseContext.tryUse()
  if (!lease) return false
  if (lease.closed) return false
  if (!lease.closing) return true
  const active = lifecycleContext.tryUse()
  if (active?.lease === lease && !active.closed) return true
  const activity = activityContext.tryUse()
  if (activity?.lease === lease && !activity.closed) return true
  return false
}

export function assertInheritedLeaseOpen(lease: Lease | undefined, operation: string) {
  if (!lease) return
  if (lease.closed) throw new Error(`Cannot ${operation} through a closed instance cache lease: ${lease.key}`)
  if (!lease.closing) return
  const active = lifecycleContext.tryUse()
  if (active?.lease === lease && !active.closed) return
  const activity = activityContext.tryUse()
  if (activity?.lease === lease && !activity.closed) return
  throw new Error(`Cannot ${operation} through a closing instance cache lease: ${lease.key}`)
}

// Reads from the initializer already own this exact context. Waiting on
// its lifecycle tail here would wait for the current callback to return.
export function ownsActiveContext(key: string, lease: Lease | undefined): boolean {
  const active = lifecycleContext.tryUse()
  return lease?.key === key && active?.lease === lease && !active.closed && ProjectInstanceContext.tryUse() !== undefined
}

export function assertNoRecursiveLifecycle(key: string, operation: string) {
  const active = lifecycleContext.tryUse()
  if (active?.key === key && !active.closed) {
    throw new Error(`Cannot ${operation} recursively while ${active.label} is active for ${key}`)
  }
}

export function leaseAuthority(lease: Lease, options: { allowRollback: boolean }): InstanceContextAuthority {
  return {
    assertActive() {
      assertInheritedLeaseOpen(lease, "access instance context")
      if (cache.get(lease.key) !== lease.entry) {
        throw new Error(`Cannot access instance context after its cache owner was released: ${lease.key}`)
      }
      if (lease.entry.rollback && !options.allowRollback && !(lease.serving && lease.entry.rollback.draining)) {
        throw new Error(`Cannot access instance context while rollback cleanup is retained: ${lease.key}`)
      }
    },
  }
}

export function closeFinishedSyncStateLease(lease: Lease): void {
  if (lease.activities.size === 0 && lease.lifecycleTail === INITIAL_LEASE_TAIL) {
    abandonLease(lease)
    return
  }
  void closeLease(lease)
}

export function runOutsideInstanceContext<R>(fn: () => R): R {
  return identityRetentionContext.without(() =>
    leaseContext.without(() =>
      lifecycleContext.without(() =>
        activityContext.without(() =>
          entryTurnContext.without(() => withoutInstanceLifecycleContext(() => withoutProjectInstanceContext(fn))),
        ),
      ),
    ),
  )
}

export function registerInstanceHealthCheck(label: string, check: () => void): void {
  ProjectInstanceContext.use()
  const lease = leaseContext.use()
  if (lease.entry.healthChecks.has(label)) {
    throw new Error(`Instance health check is already registered: ${label}`)
  }
  lease.entry.healthChecks.set(label, check)
}

export function runAsInstanceActivity<R>(fn: () => Promise<R>): Promise<R> {
  const lease = leaseContext.use()
  assertInheritedLeaseOpen(lease, "start an instance activity")
  return startLeaseActivity(lease, fn)
}

export function runInActiveInstanceActivityIfPresent<R>(fn: () => Promise<R>): Promise<R> {
  const lease = leaseContext.tryUse()
  if (!lease) return fn()
  assertInheritedLeaseOpen(lease, "start an instance activity")
  return startLeaseActivity(lease, fn)
}

export function startLeaseActivity<R>(lease: Lease, fn: () => Promise<R>): Promise<R> {
  const scope: ActivityScope = { lease, closed: false }
  let started!: Promise<R>
  lifecycleContext.without(() =>
    activityContext.provide(scope, () => {
      try {
        started = Promise.resolve(fn())
      } catch (error) {
        started = Promise.reject(error)
      }
    }),
  )
  let activity!: Promise<R>
  activity = started.finally(() => {
    scope.closed = true
    lease.activities.delete(activity)
  })
  lease.activities.add(activity)
  return activity
}
