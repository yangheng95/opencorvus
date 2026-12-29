import { Context as RuntimeContext } from "../util/context"
import { awaitWithAbort } from "@/util/abort"
import type { InstanceContext as Context, InstanceInit } from "./instance-context"
import type { ProjectDirectoryAdmission } from "./directory-admission"

export type TurnRelease = () => void

/** A pending teardown (refresh or dispose) that is draining serving handles.
 *  While registered it gates new admissions, so a continuous admission stream
 *  cannot starve the teardown; ambient (inherited) chains bypass it because
 *  the teardown is waiting on exactly those chains to finish. */
interface TeardownPark {
  settled: Promise<void>
  entered: boolean
}

export interface RollbackOwner {
  ctx: Context
  primaryError: Error
  cleanupErrors: Error[]
  cleanupAttempt?: Promise<void>
  draining?: Promise<void>
}

export interface CacheEntry {
  occurrence?: Readonly<{
    projectID: string
    projectGeneration: string
    replayRunID?: string
    replayRoot: string
  }>
  context: Promise<Context>
  identityKnown: Promise<void>
  persisted?: boolean
  registrationPromotion?: Promise<Context>
  directoryOccurrence?: ProjectDirectoryAdmission.DirectoryOccurrence
  dotGitFingerprint?: string
  lastAccess: number
  initialized: boolean
  recovery?: Promise<void>
  initRuns: Map<InstanceInit, Promise<void>>
  capabilityPreflights: Set<InstanceInit>
  healthChecks: Map<string, () => void>
  activeLeases: Set<Lease>
  failure?: { error: Error }
  rollback?: RollbackOwner
  abandoned: boolean
  exclusive: {
    tail: Promise<void>
    depth: number
  }
  teardownParks: Set<TeardownPark>
  servingObservers: Set<() => void>
  /**
   * Abort controllers for instance background work. Teardown cancels these
   * BEFORE draining serving handles: the work holds a serving lease so its
   * context stays valid, and without this cancellation that same lease is
   * what teardown would wait on forever.
   */
  backgroundWork: Set<AbortController>
}

export interface Lease {
  key: string
  entry: CacheEntry
  /** Serving handles run caller `fn`s under the shared context and are what
   * teardown drains. Non-serving leases retain identity during lifecycle work
   * and operations spanning several callbacks; they do not own a tail turn. */
  serving: boolean
  /** Set while this serving chain is itself parked inside a teardown drain, so
   *  two ambient teardowns waiting on each other both proceed to the tail. */
  parkedForTeardown: boolean
  preparationTail: Promise<void>
  lifecycleTail: Promise<void>
  activities: Set<Promise<unknown>>
  closedSignal: Promise<void>
  signalClosed: () => void
  closing: boolean
  closed: boolean
}

/** The entry whose exclusive tail turn the current async chain holds. Nested
 *  lifecycle work started from inside a turn body (a capability preflight that
 *  provides its instance, an initializer that re-enters) must run directly
 *  instead of queueing behind its own turn. Detached work runs outside this
 *  context and queues normally. */
export const entryTurnContext = RuntimeContext.create<CacheEntry>("instance-entry-turn")

/**
 * The per-Project exclusive FIFO tail. Every lifecycle mutation — bootstrap,
 * initializer runs, refresh, rollback cleanup, disposal, capability preflight —
 * runs as one queued turn. Serving handles never hold a turn. Preparation
 * acquires its external catalog authority before entering this queue; teardown
 * drains serving work before retaining that authority for its body.
 */
export function acquireEntryTurn(entry: CacheEntry): Promise<TurnRelease> {
  entry.exclusive.depth += 1
  const previous = entry.exclusive.tail
  let finish!: () => void
  const turn = new Promise<void>((resolve) => {
    finish = resolve
  })
  entry.exclusive.tail = previous.then(() => turn)
  return previous.then(() => {
    let released = false
    return () => {
      if (released) throw new Error("Instance exclusive turn released more than once")
      released = true
      entry.exclusive.depth -= 1
      finish()
    }
  })
}

/** True while any serving handle other than `excluding` is open. Chains that
 *  are themselves parked inside a teardown drain do not count: they provably
 *  touch nothing until the tail serializes them, and counting them would let
 *  two ambient teardowns wait on each other forever. */
export function otherServingOpen(entry: CacheEntry, excluding?: Lease): boolean {
  for (const lease of entry.activeLeases) {
    if (!lease.serving || lease.closed) continue
    if (lease === excluding || lease.parkedForTeardown) continue
    return true
  }
  return false
}

export function notifyServingObservers(entry: CacheEntry) {
  for (const observer of [...entry.servingObservers]) observer()
}

function waitForServingDrain(entry: CacheEntry, excluding?: Lease): Promise<void> {
  if (!otherServingOpen(entry, excluding)) return Promise.resolve()
  return new Promise((resolve) => {
    const observer = () => {
      if (otherServingOpen(entry, excluding)) return
      entry.servingObservers.delete(observer)
      resolve()
    }
    entry.servingObservers.add(observer)
  })
}

export function holdsEntryTurn(entry: CacheEntry): boolean {
  return entryTurnContext.tryUse() === entry
}

/** Wait until serving handles other than the ambient `chain` are closed. The
 *  chain is flagged as parked while it waits so two teardowns waiting on each
 *  other's chains both proceed to the tail. */
async function drainOtherServing(entry: CacheEntry, chain: Lease | undefined): Promise<void> {
  while (otherServingOpen(entry, chain)) {
    if (chain) {
      chain.parkedForTeardown = true
      notifyServingObservers(entry)
    }
    try {
      await waitForServingDrain(entry, chain)
    } finally {
      if (chain) chain.parkedForTeardown = false
    }
  }
}

/**
 * Run a teardown-grade operation: acquire a tail turn, and if serving handles
 * other than the ambient `chain` are still open, release the turn, park until
 * they drain, and rejoin the tail. The park is registered for the whole call,
 * so admissions arriving after the teardown began queue behind it instead of
 * starving it, while the excused ambient chain keeps running to completion.
 */
export async function runTeardownTurn<T>(
  entry: CacheEntry,
  chain: Lease | undefined,
  fn: () => Promise<T>,
  withAuthority?: <R>(operation: () => Promise<R>) => Promise<R>,
): Promise<T> {
  let settlePark!: () => void
  const park: TeardownPark = {
    entered: false,
    settled: new Promise<void>((resolve) => {
      settlePark = resolve
    }),
  }
  entry.teardownParks.add(park)
  try {
    // Close registration before notifying existing work: an abort listener
    // may synchronously enqueue another background operation.
    cancelInstanceBackgroundWork(entry, "instance teardown")
    if (holdsEntryTurn(entry)) {
      await drainOtherServing(entry, chain)
      park.entered = true
      return await fn()
    }
    for (;;) {
      await drainOtherServing(entry, chain)
      let release: TurnRelease | undefined
      const attempt = async (): Promise<{ settled: true; value: T } | { settled: false }> => {
        release = await acquireEntryTurn(entry)
        // An existing authority owner can serve identity reads while this
        // park drains. Recheck those leases under the actual tail turn.
        if (otherServingOpen(entry, chain)) {
          release()
          release = undefined
          return { settled: false }
        }
        park.entered = true
        return { settled: true, value: await entryTurnContext.provide(entry, fn) }
      }
      try {
        const result = withAuthority ? await withAuthority(attempt) : await attempt()
        if (result.settled) return result.value
      } finally {
        release?.()
      }
    }
  } finally {
    entry.teardownParks.delete(park)
    settlePark()
  }
}

/** Admissions wait here until no teardown is parked and no tail turn is queued
 *  or running, then re-validate synchronously. Serving is deliberately not a
 *  condition: serving never blocks serving. */
export async function waitForLifecycleQuiet(entry: CacheEntry, signal?: AbortSignal): Promise<void> {
  for (;;) {
    signal?.throwIfAborted()
    if (entry.teardownParks.size > 0) {
      await awaitWithAbort(Promise.all([...entry.teardownParks].map((park) => park.settled)), signal)
      continue
    }
    if (entry.exclusive.depth > 0) {
      await awaitWithAbort(entry.exclusive.tail, signal)
      continue
    }
    return
  }
}

export function lifecycleQuiet(entry: CacheEntry): boolean {
  return entry.teardownParks.size === 0 && entry.exclusive.depth === 0
}

/** Claim a tail turn synchronously if this entry is fully idle: no queued or
 *  running turns, no leases, no parked teardown, and no registered background
 *  admission. Cache convergence uses this to dispose only entries that nobody
 *  is touching. */
export function tryClaimIdleEntryTurn(entry: CacheEntry): TurnRelease | undefined {
  if (
    entry.exclusive.depth > 0 ||
    entry.activeLeases.size > 0 ||
    entry.teardownParks.size > 0 ||
    entry.backgroundWork.size > 0
  ) {
    return undefined
  }
  entry.exclusive.depth += 1
  let finish!: () => void
  const turn = new Promise<void>((resolve) => {
    finish = resolve
  })
  entry.exclusive.tail = entry.exclusive.tail.then(() => turn)
  let released = false
  return () => {
    if (released) throw new Error("Instance idle exclusive turn released more than once")
    released = true
    entry.exclusive.depth -= 1
    finish()
  }
}

export function cancelInstanceBackgroundWork(entry: CacheEntry, reason: string): void {
  for (const controller of [...entry.backgroundWork]) {
    controller.abort(new Error(`Instance background work cancelled: ${reason}`))
  }
}
