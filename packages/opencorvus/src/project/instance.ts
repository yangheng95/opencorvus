import { Log } from "@/util/log"
import { Context as RuntimeContext } from "../util/context"
import { Project } from "./project"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { State } from "./state"
import { iife } from "@/util/iife"
import { GlobalBus } from "@/bus/global"
import { Filesystem } from "@/util/filesystem"
import path from "node:path"
import { ProjectRuntimePaths } from "./runtime-paths"
import { ProjectOpenLifecycle } from "./open-lifecycle"
import {
  ProjectInstanceContext,
  assertReplayOwner,
  ProjectReplayContext,
  provideProjectInstanceContext,
  withoutProjectInstanceContext,
  type InstanceContext as Context,
  type InstanceContextAuthority,
  type InstanceInit,
} from "./instance-context"
import { createInstanceState } from "./instance-state"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import {
  provideInstanceLifecycleContext,
  withoutInstanceLifecycleContext,
} from "./instance-lifecycle-context"
import { conversationCapabilityInitPreflight } from "@/conversation/capability-transaction"
import { Flag } from "@/flag/flag"
import { waitForRuntimeSettlementIdle } from "@/runtime/execution-settlement"
import { AwaitTimeoutError, withTimeout } from "@/util/await-with-timeout"
import { awaitWithAbort } from "@/util/abort"

type TurnRelease = () => void

/** A pending teardown (refresh or dispose) that is draining serving handles.
 *  While registered it gates new admissions, so a continuous admission stream
 *  cannot starve the teardown; ambient (inherited) chains bypass it because
 *  the teardown is waiting on exactly those chains to finish. */
interface TeardownPark {
  settled: Promise<void>
  entered: boolean
}

interface RollbackOwner {
  ctx: Context
  primaryError: Error
  cleanupErrors: Error[]
  cleanupAttempt?: Promise<void>
  draining?: Promise<void>
}

interface CacheEntry {
  replayRunID?: string
  replayRoot?: string
  context: Promise<Context>
  identityKnown: Promise<void>
  projectID?: string
  lastAccess: number
  initialized: boolean
  permissionRecoveryStarted: boolean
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

interface Lease {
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

type StateFactory = <S>(
  init: () => S,
  dispose: ((state: Awaited<S>) => Promise<void>) | undefined,
  label: string,
) => (() => S) & {
  reset(): Promise<void>
  resetAll(): Promise<void>
}

type ActiveInstanceInput<R> = {
  replayRunID?: string
  directory: string
  signal?: AbortSignal
  /** Cached cleanup identity or the default initialized runtime authority. */
  admission?: "identity" | "runtime"
  /** A periodic probe may treat process drain as an unavailable owner. */
  ifProcessClosing?: "decline"
  fn: () => R
  projectDeletionAdmission?: ProjectDeletionAdmission
}

type InstanceApi = {
  /** signal cancels waits for lease admission; an admitted callback and its
   * owned preparation/settlement still finish before the lease closes. */
  provide<R>(input: { directory: string; replayRunID?: string; init?: InstanceInit; signal?: AbortSignal; fn: () => R }): Promise<R>
  provideProjectIdentity<R>(input: { directory: string; fn: () => R }): Promise<R>
  /** Retain each encountered identity until this multi-stage operation settles. */
  withRetainedProjectIdentities<R>(input: { directories: readonly string[]; fn: () => Promise<R> }): Promise<R>
  tryProvideActive<R>(input: ActiveInstanceInput<R>): Promise<Awaited<R> | undefined>
  forEachActive(input: { ifProcessClosing?: "decline"; fn: () => void | Promise<void> }): Promise<"completed" | "declined">
  closeProjectAdmission(input: { projectID: string; directories: string[] }): Promise<ProjectDeletionAdmission>
  disposeProjectEntries(projectID: string, inactivityTimeoutMilliseconds?: number): Promise<void>
  readonly directory: string
  readonly worktree: string
  readonly project: Project.Info
  readonly projectGeneration: string
  current(): Context | undefined
  refresh(directory?: string): Promise<Context>
  containsPath(filepath: string): boolean
  state: StateFactory
  dispose(): Promise<void>
  disposeAll(): Promise<void>
  acquireProcessSettlementGate(): Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> }
  converge(input: { maximumRetained: number }): Promise<InstanceCacheConvergence>
  scheduleConvergence(input: { maximumRetained: number }): void
}

export interface ProjectDeletionAdmission extends Disposable {
  readonly projectID: string
}

const projectDeletionAdmissionTokens = new WeakMap<ProjectDeletionAdmission, symbol>()

export interface InstanceCacheConvergence {
  maximumRetained: number
  retained: number
  active: number
  disposed: string[]
  failures?: Array<{ directory: string; message: string }>
}

async function getOrCreateCacheEntry(directory: string, key: string, replayRunID?: string): Promise<CacheEntry> {
  const existing = cache.get(key)
  if (existing) {
    await existing.identityKnown
    assertReplayOwner(existing.replayRoot ?? directory, existing.replayRunID, replayRunID)
    retainProjectIdentity(key, existing)
    return existing
  }
  const ambient = ProjectReplayContext.current()
  if (ambient && instanceCacheKey(ambient.directory) === key) replayRunID ??= ambient.runID
  assertReplayOwner(directory, replayRunID, replayRunID)
  const create = () => {
    assertNotDisposing(directory)
    assertInheritedLeaseOpen(leaseContext.tryUse(), "create an instance")
    const entry = createDiscoveredCacheEntry(directory, key, replayRunID)
    retainProjectIdentity(key, entry)
    return entry
  }
  const inherited = ProjectDirectoryAdmission.current()
  if (
    inherited?.kind === "registration" &&
    inherited.directoryKey === (await ProjectDirectoryAdmission.key(directory))
  ) {
    return create()
  }
  const [outcome] = await ProjectDirectoryAdmission.registrationBatch({
    items: [directory],
    concurrency: 1,
    run: async () => {
      const entry = create()
      // Publish a pending discovery only under the directory queue that can
      // complete it, so another batch owner can safely join this exact entry.
      await entry.context
      return entry
    },
  })
  if (outcome!.status === "rejected") throw outcome!.reason
  return outcome!.value
}

function createDiscoveredCacheEntry(directory: string, key: string, replayRunID?: string): CacheEntry {
  const existing = cache.get(key)
  if (existing) return existing
  Log.Default.info("creating instance", { directory })
  let settleIdentity!: () => void
  const identityKnown = new Promise<void>((resolve) => {
    settleIdentity = resolve
  })
  const blockedProjectIDs = new Set(closedProjectAdmissions.keys())
  let created!: CacheEntry
  const contextPromise = iife(async () => {
    const { project, sandbox, generation } = await ProjectOpenLifecycle.stage(
      "project.from-directory",
      { directory },
      () => Project.fromDirectory(directory, { blockedProjectIDs, replayRunID }),
    )
    created.replayRunID = Project.replayOwner(project.id)
    created.replayRoot = project.worktree
    assertReplayOwner(project.worktree, created.replayRunID, replayRunID)
    created.projectID = project.id
    settleIdentity()
    assertEntryProjectAdmissionOpen(created)
    return { ...refreshedContext(directory, { project, sandbox, generation }), replayRunID: created.replayRunID }
  }).catch((error) => {
    settleIdentity()
    throw lifecycleError(error, `Instance project discovery for ${directory}`)
  })
  created = createCacheEntry(contextPromise, identityKnown)
  for (const admission of closedProjectAdmissions.values()) admission.discoveries.set(identityKnown, key)
  void identityKnown.finally(() => {
    for (const admission of closedProjectAdmissions.values()) admission.discoveries.delete(identityKnown)
  })
  void contextPromise.catch(() => {
    if (cache.get(key) === created) cache.delete(key)
  })
  cache.set(key, created)
  return created
}

const leaseContext = RuntimeContext.create<Lease>("instance-lease")
const identityRetentionContext = RuntimeContext.create<{
  leases: Map<CacheEntry, Lease>
  closed: boolean
}>("instance-identity-retention")
const lifecycleContext = RuntimeContext.create<LifecycleScope>("instance-lifecycle")
const activityContext = RuntimeContext.create<ActivityScope>("instance-activity")
/** The entry whose exclusive tail turn the current async chain holds. Nested
 *  lifecycle work started from inside a turn body (a capability preflight that
 *  provides its instance, an initializer that re-enters) must run directly
 *  instead of queueing behind its own turn. Detached work runs outside this
 *  context and queues normally. */
const entryTurnContext = RuntimeContext.create<CacheEntry>("instance-entry-turn")
const cache = new Map<string, CacheEntry>()
let accessSequence = 0
let convergenceTail = Promise.resolve()
let convergenceRequested = false
let scheduledMaximumRetained = 1
let scheduledConvergence: Promise<void> | undefined
const pendingEvictions = new Set<CacheEntry>()
const pendingEvictionSettlements = new Map<CacheEntry, Promise<void>>()
let beforeConvergenceDisposalForTest:
  | ((input: { directory: string; projectID?: string }) => void | Promise<void>)
  | undefined
const closedProjectAdmissions = new Map<
  string,
  { directories: string[]; token: symbol; discoveries: Map<Promise<void>, string> }
>()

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

function instanceCacheKey(directory: string) {
  return process.platform === "win32" ? directory.toLowerCase() : directory
}

function createCacheEntry(contextPromise: Promise<Context>, identityKnown: Promise<void>): CacheEntry {
  return {
    context: contextPromise,
    identityKnown,
    lastAccess: ++accessSequence,
    initialized: false,
    permissionRecoveryStarted: false,
    initRuns: new Map(),
    capabilityPreflights: new Set(),
    healthChecks: new Map(),
    activeLeases: new Set(),
    abandoned: false,
    exclusive: {
      tail: Promise.resolve(),
      depth: 0,
    },
    teardownParks: new Set(),
    servingObservers: new Set(),
    backgroundWork: new Set(),
  }
}

function seedProjectDeletionIdentity(
  directory: string,
  project: Project.Info,
  projectGeneration: string,
): { key: string; entry: CacheEntry } | undefined {
  const resolved = Filesystem.resolve(directory)
  const key = instanceCacheKey(resolved)
  if (cache.has(key)) return undefined
  const context: Context = {
    directory: resolved,
    // Instance.worktree is the exact execution sandbox, while Project.worktree
    // remains the registered repository root. This matches refreshedContext.
    worktree: resolved,
    project,
    projectGeneration,
    replayRunID: Project.replayOwner(project.id),
    git: Project.isGitRepo(project.worktree),
  }
  const entry = createCacheEntry(Promise.resolve(context), Promise.resolve())
  entry.projectID = project.id
  entry.replayRoot = project.worktree
  entry.replayRunID = context.replayRunID
  cache.set(key, entry)
  return { key, entry }
}

/**
 * The per-Project exclusive FIFO tail. Every lifecycle mutation — bootstrap,
 * initializer runs, refresh, rollback cleanup, disposal, capability preflight —
 * runs as one queued turn. Serving handles never hold a turn. Preparation
 * acquires its external catalog authority before entering this queue; teardown
 * drains serving work before retaining that authority for its body.
 */
function acquireEntryTurn(entry: CacheEntry): Promise<TurnRelease> {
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
function otherServingOpen(entry: CacheEntry, excluding?: Lease): boolean {
  for (const lease of entry.activeLeases) {
    if (!lease.serving || lease.closed) continue
    if (lease === excluding || lease.parkedForTeardown) continue
    return true
  }
  return false
}

function notifyServingObservers(entry: CacheEntry) {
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

function holdsEntryTurn(entry: CacheEntry): boolean {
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
async function runTeardownTurn<T>(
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
async function waitForLifecycleQuiet(entry: CacheEntry, signal?: AbortSignal): Promise<void> {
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

function lifecycleQuiet(entry: CacheEntry): boolean {
  return entry.teardownParks.size === 0 && entry.exclusive.depth === 0
}

/** A drain has not touched State or the shared context. Its old serving work
 * can need the catalog owner that is itself reading this identity. Keep that
 * dependency on the original serving-lease path until the teardown body starts.
 */
async function waitForIdentityAdmission(entry: CacheEntry, signal?: AbortSignal): Promise<() => boolean> {
  if (lifecycleQuiet(entry)) return () => lifecycleQuiet(entry)
  const { SkillManager } = await import("@/skill/manager")
  const draining = () => entry.teardownParks.size > 0 && [...entry.teardownParks].every((park) => !park.entered)
  const ready = () =>
    lifecycleQuiet(entry) || (SkillManager.hasCatalogOwner() && entry.exclusive.depth === 0 && draining())
  while (!ready()) {
    signal?.throwIfAborted()
    if (SkillManager.hasCatalogOwner() && draining() && entry.exclusive.depth > 0) {
      await awaitWithAbort(entry.exclusive.tail, signal)
    } else {
      await waitForLifecycleQuiet(entry, signal)
    }
  }
  return ready
}

async function withPreparationAuthority<T>(run: () => Promise<T>): Promise<T> {
  const { SkillManager } = await import("@/skill/manager")
  return SkillManager.withCatalogMutationOwner(run)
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

/** Claim a tail turn synchronously if this entry is fully idle: no queued or
 *  running turns, no leases, no parked teardown, and no registered background
 *  admission. Cache convergence uses this to dispose only entries that nobody
 *  is touching. */
function tryClaimIdleEntryTurn(entry: CacheEntry): TurnRelease | undefined {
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

const INITIAL_LEASE_TAIL = Promise.resolve()

function createLease(key: string, entry: CacheEntry, serving: boolean): Lease {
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

function retainProjectIdentity(key: string, entry: CacheEntry): void {
  const scope = identityRetentionContext.tryUse()
  if (!scope || scope.closed || scope.leases.has(entry)) return
  // Each callback still owns its original serving lease. This existing
  // non-serving lease prevents idle eviction between callbacks in one scope.
  scope.leases.set(entry, createLease(key, entry, false))
}

async function closeLease(lease: Lease) {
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

function abandonLease(lease: Lease): void {
  if (lease.closed) return
  lease.closing = true
  lease.closed = true
  lease.entry.activeLeases.delete(lease)
  lease.signalClosed()
  notifyServingObservers(lease.entry)
}

async function runLeaseLifecycle<T>(lease: Lease, label: string, run: () => Promise<T>): Promise<T> {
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

function createLeaseLifecycleScope(lease: Lease, label: string) {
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

async function runLeaseTrackedOperation<T>(lease: Lease, label: string, run: () => Promise<T>): Promise<T> {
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

async function runLeasePreparation<T>(lease: Lease, run: () => Promise<T>): Promise<T> {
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

function assertInheritedLeaseOpen(lease: Lease | undefined, operation: string) {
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
function ownsActiveContext(key: string, lease: Lease | undefined): boolean {
  const active = lifecycleContext.tryUse()
  return lease?.key === key && active?.lease === lease && !active.closed && ProjectInstanceContext.tryUse() !== undefined
}

function assertNoRecursiveLifecycle(key: string, operation: string) {
  const active = lifecycleContext.tryUse()
  if (active?.key === key && !active.closed) {
    throw new Error(`Cannot ${operation} recursively while ${active.label} is active for ${key}`)
  }
}

function leaseAuthority(lease: Lease, options: { allowRollback: boolean }): InstanceContextAuthority {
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

function closeFinishedSyncStateLease(lease: Lease): void {
  if (lease.activities.size === 0 && lease.lifecycleTail === INITIAL_LEASE_TAIL) {
    abandonLease(lease)
    return
  }
  void closeLease(lease)
}

function runInstanceStateInitializer<S>(
  callerLease: Lease,
  ctx: Context,
  options: { allowRollback: boolean },
  init: () => S,
): S {
  leaseAuthority(callerLease, options).assertActive()
  const stateLease = createLease(callerLease.key, callerLease.entry, callerLease.serving)
  let asyncSettling = false
  try {
    const initialized = lifecycleContext.without(() =>
      activityContext.without(() =>
        entryTurnContext.without(() =>
          leaseContext.provide(stateLease, () => provideLeaseContext(stateLease, ctx, init, options)),
        ),
      ),
    )
    let then: PromiseLike<unknown>["then"] | undefined
    if (
      initialized !== null &&
      (typeof initialized === "object" || typeof initialized === "function") &&
      typeof (initialized as unknown as PromiseLike<unknown>).then === "function"
    ) {
      then = (initialized as unknown as PromiseLike<unknown>).then
    }
    if (!then) return initialized
    const assimilate = then as (
      this: unknown,
      onfulfilled: (value: unknown) => unknown,
      onrejected: (reason: unknown) => unknown,
    ) => unknown
    const settled = new Promise<unknown>((resolve, reject) => assimilate.call(initialized, resolve, reject))
    asyncSettling = true
    const release = () => {
      void closeLease(stateLease)
    }
    void settled.then(release, release)
    return settled as S
  } finally {
    if (!asyncSettling) {
      closeFinishedSyncStateLease(stateLease)
    }
  }
}

function provideLeaseContext<R>(
  lease: Lease,
  ctx: Context,
  fn: () => R,
  options: { allowRollback: boolean } = { allowRollback: false },
): R {
  return provideInstanceLifecycleContext(
    {
      reenter: reenterActiveInstance,
      registerHealthCheck: registerInstanceHealthCheck,
      runAsActivity: runAsInstanceActivity,
      runOutside: runOutsideInstanceContext,
      runStateInitializer: <S>(init: () => S) => runInstanceStateInitializer(lease, ctx, options, init),
    },
    () => provideProjectInstanceContext(ctx, leaseAuthority(lease, options), fn),
  )
}

function assertEntryCurrent(key: string, entry: CacheEntry) {
  if (cache.get(key) !== entry) {
    if (entry.failure) throw entry.failure.error
    throw new Error(`Instance cache entry changed while acquiring its lifecycle lease: ${key}`)
  }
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

function assertContextHealthy(entry: CacheEntry) {
  for (const [label, check] of entry.healthChecks) {
    try {
      check()
    } catch (error) {
      throw lifecycleError(error, `Instance health check ${label}`)
    }
  }
}

function assertProjectAdmissionOpen(key: string, entry: CacheEntry, ctx: Context) {
  if (!closedProjectAdmissions.has(ctx.project.id)) return
  throw new Error(`Project ${ctx.project.id} instance admission is closed during deletion`)
}

function assertEntryProjectAdmissionOpen(entry: CacheEntry) {
  if (!entry.projectID || !closedProjectAdmissions.has(entry.projectID)) return
  throw new Error(`Project ${entry.projectID} instance admission is closed during deletion`)
}

function initializers(entry: CacheEntry, extra?: InstanceInit) {
  const result = [...entry.initRuns.keys()]
  if (extra && !entry.initRuns.has(extra)) result.push(extra)
  return result
}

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

function rollbackError(owner: RollbackOwner): Error {
  const errors = flattenErrors([owner.primaryError, ...owner.cleanupErrors])
  if (errors.length === 1) return errors[0]
  return new AggregateError(errors, `Instance bootstrap and rollback failed for ${owner.ctx.directory}`)
}

function retainRollbackOwner(entry: CacheEntry, ctx: Context, primaryError: unknown): RollbackOwner {
  const failure = lifecycleError(primaryError, `Instance lifecycle for ${ctx.directory}`)
  const owner: RollbackOwner = { ctx, primaryError: failure, cleanupErrors: [] }
  entry.failure = { error: failure }
  entry.rollback = owner
  return owner
}

function claimEntryFailure(entry: CacheEntry) {
  const failure = entry.failure
  entry.failure = undefined
  return failure
}

function markEntryFailureReported(entry: CacheEntry, reported: unknown) {
  if (entry.failure?.error === reported) entry.failure = undefined
}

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

const TEARDOWN_REQUIRED = Symbol("instance-teardown-required")

/** Replace this entry's project context in place: tear down State, apply the
 *  rediscovered project, and re-run every known initializer. Assumes the
 *  exclusive tail turn is held and serving is drained. */
async function refreshContextInTurn(
  key: string,
  entry: CacheEntry,
  lease: Lease,
  init: InstanceInit | undefined,
): Promise<Context> {
  const current = await entry.context
  const next = await Project.fromDirectory(current.directory)
  const refreshInitializers = initializers(entry, init)
  try {
    // Initializers may have registered recovery work that is still waiting for
    // this refresh turn to release the entry. Cancel that queued ownership
    // before its State disposer awaits the same recovery promise.
    cancelInstanceBackgroundWork(entry, "instance refresh")
    await provideLeaseContext(lease, current, () => State.dispose(current.directory))
  } catch (error) {
    const owner = retainRollbackOwner(entry, current, error)
    throw owner.primaryError
  }
  entry.initRuns = new Map()
  entry.capabilityPreflights = new Set()
  entry.healthChecks = new Map()
  applyContext(current, next)
  try {
    for (const initializer of refreshInitializers) await runCapabilityPreflight(entry, initializer)
    await provideLeaseContext(lease, current, () => bootstrapContext(current, entry, refreshInitializers))
    return current
  } catch (error) {
    return await rollbackContextTransaction(key, entry, lease, current, error)
  }
}

/** Context preparation body. Assumes the exclusive tail turn is held. Returns
 *  TEARDOWN_REQUIRED when a project refresh is due while serving handles
 *  outside the ambient `chain` are still open — the caller must then rejoin
 *  as a teardown turn, which drains serving before re-entering. */
async function prepareContextInTurn(
  key: string,
  entry: CacheEntry,
  lease: Lease,
  init: InstanceInit | undefined,
  chain: Lease | undefined,
): Promise<Context | typeof TEARDOWN_REQUIRED> {
  assertEntryCurrent(key, entry)
  if (entry.rollback) throw rollbackError(entry.rollback)
  const current = await entry.context
  if (entry.initialized) assertContextHealthy(entry)

  if (!entry.initialized) {
    try {
      await provideLeaseContext(lease, current, () => bootstrapContext(current, entry, init ? [init] : []))
      entry.initialized = true
      return current
    } catch (error) {
      return await rollbackContextTransaction(key, entry, lease, current, error)
    }
  }

  if (needsProjectRefresh(current)) {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance refresh")
    if (otherServingOpen(entry, chain)) return TEARDOWN_REQUIRED
    return await refreshContextInTurn(key, entry, lease, init)
  }

  if (!init || entry.initRuns.has(init)) return current
  try {
    await provideLeaseContext(lease, current, () => runContextInit(entry, init))
    return current
  } catch (error) {
    if (!otherServingOpen(entry, chain)) {
      return await runTeardownTurn(entry, chain, () => rollbackContextTransaction(key, entry, lease, current, error))
    }
    // A serving caller can be awaiting this failed initialization through
    // independent Task or Session work. Release the preparation turn and let
    // that caller unwind before disposing the state it still owns.
    const owner = retainRollbackOwner(entry, current, error)
    const cleanup = createLease(key, entry, false)
    owner.draining = runOutsideInstanceContext(() => runTeardownTurn(entry, undefined, async () => {
      if (entry.rollback !== owner || cache.get(key) !== entry) return
      await leaseContext.provide(cleanup, () => retryRollbackCleanup(key, entry, cleanup, owner))
    })).finally(async () => {
      owner.draining = undefined
      await closeLease(cleanup)
    })
    void owner.draining.catch(failure => Log.Default.error("late instance rollback failed", { key, failure }))
    throw owner.primaryError
  }
}

async function prepareContextExclusive(
  key: string,
  entry: CacheEntry,
  lease: Lease,
  init: InstanceInit | undefined,
  chain: Lease | undefined,
): Promise<Context> {
  const scope = createLeaseLifecycleScope(lease, "instance context preparation")
  const prepare = () => scope.run(() => prepareContextInTurn(key, entry, lease, init, chain))
  try {
    if (holdsEntryTurn(entry)) {
      // Nested lifecycle work inside our own turn body (a capability preflight
      // providing its instance, an initializer re-entering) runs directly —
      // queueing here would wait on the turn this chain already holds.
      for (;;) {
        const outcome = await prepare()
        if (outcome !== TEARDOWN_REQUIRED) return outcome
        // Nested refresh shares the teardown admission closure while serving
        // owners drain, including background work registered by cancellation.
        await runTeardownTurn(entry, chain, async () => undefined)
      }
    }
    // Metadata-only first activation has no Config-reading initializer. It can
    // serve during a global generation; a later shape refresh is teardown work.
    const requiresAuthority = entry.initialized || init !== undefined
    let release: TurnRelease | undefined
    const attempt = async () => {
      release = await acquireEntryTurn(entry)
      return entryTurnContext.provide(entry, async () => {
        if (!requiresAuthority && entry.initialized && needsProjectRefresh(await entry.context))
          return TEARDOWN_REQUIRED
        return prepare()
      })
    }
    let outcome: Context | typeof TEARDOWN_REQUIRED
    try {
      outcome = requiresAuthority ? await withPreparationAuthority(attempt) : await attempt()
    } finally {
      release?.()
    }
    if (outcome !== TEARDOWN_REQUIRED) return outcome
    return await runTeardownTurn(
      entry,
      chain,
      async () => {
        const prepared = await prepare()
        if (prepared === TEARDOWN_REQUIRED) {
          throw new Error(`Instance refresh found open serving handles after draining: ${key}`)
        }
        return prepared
      },
      withPreparationAuthority,
    )
  } finally {
    scope.close()
  }
}

/** Whether this entry still owes exclusive context preparation. Single source
 *  for `prepareContext`'s early return and for the admission fast path, so the
 *  two can never disagree about whether a tail turn is required. */
function contextPreparationRequired(entry: CacheEntry, current: Context, init?: InstanceInit): boolean {
  if (entry.rollback) return true
  if (!entry.initialized) return true
  if (needsProjectRefresh(current)) return true
  return Boolean(init) && !entry.initRuns.has(init!)
}

async function prepareContext(
  key: string,
  entry: CacheEntry,
  lease: Lease,
  init: InstanceInit | undefined,
  chain: Lease | undefined,
): Promise<Context> {
  const current = await entry.context
  if (entry.rollback) throw rollbackError(entry.rollback)
  if (entry.initialized) assertContextHealthy(entry)
  if (!contextPreparationRequired(entry, current, init)) return current
  return await startLeaseActivity(lease, () =>
    runLeaseTrackedOperation(lease, "instance context preparation", () =>
      prepareContextExclusive(key, entry, lease, init, chain),
    ),
  )
}

async function prepareCapabilityPreflight(key: string, entry: CacheEntry, init: InstanceInit) {
  const preflight = conversationCapabilityInitPreflight(init)
  if (!preflight || entry.capabilityPreflights.has(init)) return
  // Config writers retain the catalog owner while reading Project identities.
  // Waiting for that owner must precede reserving this Project's lifecycle turn.
  return withCapabilityPreflightAuthority(async () => {
    const release = await acquireEntryTurn(entry)
    const lease = createLease(key, entry, false)
    try {
      assertEntryCurrent(key, entry)
      const current = await entry.context
      if (entry.rollback) throw rollbackError(entry.rollback)
      await entryTurnContext.provide(entry, () =>
        leaseContext.provide(lease, () =>
          provideLeaseContext(lease, current, () =>
            runLeaseLifecycle(lease, "instance capability preflight", () => runCapabilityPreflight(entry, init)),
          ),
        ),
      )
    } finally {
      try {
        await closeLease(lease)
      } finally {
        release()
      }
    }
  })
}

async function withCapabilityPreflightAuthority<T>(run: () => Promise<T>): Promise<T> {
  const { withSkillCatalogReferenceRead } = await import("@/skill/reference-lock")
  const { withConversationCapabilityReferenceRead } = await import("@/conversation/capability-transaction")
  return withSkillCatalogReferenceRead(() => withConversationCapabilityReferenceRead(run))
}

async function runCapabilityPreflight(entry: CacheEntry, init: InstanceInit) {
  const preflight = conversationCapabilityInitPreflight(init)
  if (!preflight || entry.capabilityPreflights.has(init)) return
  await withCapabilityPreflightAuthority(async () => {
    if (entry.capabilityPreflights.has(init)) return
    await preflight()
    entry.capabilityPreflights.add(init)
  })
}

async function prepareInheritedCapabilityPreflight(key: string, entry: CacheEntry, lease: Lease, init: InstanceInit) {
  if (!conversationCapabilityInitPreflight(init)) return
  if (entry.capabilityPreflights.has(init)) {
    await lease.lifecycleTail
    return
  }
  // The preflight takes its own tail turn; the inherited serving handle never
  // blocks the tail, so no release-and-reacquire dance is needed.
  await runLeaseTrackedOperation(lease, "inherited instance capability preflight", async () => {
    if (entry.capabilityPreflights.has(init)) return
    await prepareCapabilityPreflight(key, entry, init)
  })
}

function needsProjectRefresh(ctx: Context) {
  const projectHasGit = Project.isGitRepo(ctx.project.worktree)
  return projectHasGit !== ctx.git ||
    ((ctx.project.id === "global" || ctx.worktree === "/") && Project.isGitRepo(ctx.directory))
}

async function bootstrapContext(ctx: Context, entry: CacheEntry, inits: readonly InstanceInit[]) {
  const lifecycleContext = { directory: ctx.directory, worktree: ctx.worktree, projectID: ctx.project.id }
  // Project metadata upkeep targets the primary project root so opening a
  // managed child worktree never dirties its branch with untracked control files
  // that would block merge_back.
  const managedWorktree =
    ctx.project.worktree !== "/" &&
    ProjectRuntimePaths.isManagedWorktreePath(
      Filesystem.resolve(ctx.project.worktree),
      Filesystem.resolve(ctx.directory),
    )
  const { ensureGitProjectMetadata } = await import("@/engine/git-project-metadata")
  await ProjectOpenLifecycle.stage("engine.git.ensure-project-metadata", lifecycleContext, () =>
    ensureGitProjectMetadata(managedWorktree ? ctx.project.worktree : ctx.directory),
  )
  const { ExpertSquadRegistry } = await import("@/expert-squad/registry")
  await ProjectOpenLifecycle.stage("expert-squad.discover", lifecycleContext, async () => {
    const result = await ExpertSquadRegistry.discoverAvailable(ctx.project.worktree)
    for (const issue of result.issues) {
      Log.Default.error("expert squad package quarantined during project open", {
        ...lifecycleContext,
        ...issue,
      })
    }
  })
  const { AttachmentStore } = await import("@/storage/attachment-store")
  await ProjectOpenLifecycle.stage("attachment-store.sweep", lifecycleContext, () =>
    AttachmentStore.sweep(ctx.project.id),
  )
  await ProjectOpenLifecycle.stage("instance.init", lifecycleContext, async () => {
    for (const init of inits) await runContextInit(entry, init)
  })
}

function refreshedContext(directory: string, next: Awaited<ReturnType<typeof Project.fromDirectory>>): Context {
  return {
    directory,
    worktree: next.sandbox,
    project: next.project,
    projectGeneration: next.generation,
    git: Project.isGitRepo(next.project.worktree),
  }
}

function applyContext(current: Context, next: Awaited<ReturnType<typeof Project.fromDirectory>>) {
  current.worktree = next.sandbox
  current.project = next.project
  current.projectGeneration = next.generation
  current.git = Project.isGitRepo(next.project.worktree)
}

async function runContextInit(entry: CacheEntry, init?: InstanceInit) {
  if (!init) return
  const current = entry.initRuns.get(init)
  if (current) return current
  const run = Promise.resolve()
    .then(init)
    .then(() => undefined)
    .catch((error) => {
      if (entry.initRuns.get(init) === run) entry.initRuns.delete(init)
      throw lifecycleError(error, "Instance initializer")
    })
  entry.initRuns.set(init, run)
  await run
}

async function disposeEntry(key: string, entry: CacheEntry, ctx: Context) {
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

function cancelInstanceBackgroundWork(entry: CacheEntry, reason: string): void {
  for (const controller of [...entry.backgroundWork]) {
    controller.abort(new Error(`Instance background work cancelled: ${reason}`))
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

export function runAsInstanceActivity<R>(fn: () => Promise<R>): Promise<R> {
  const lease = leaseContext.use()
  assertInheritedLeaseOpen(lease, "start an instance activity")
  return startLeaseActivity(lease, fn)
}

function startLeaseActivity<R>(lease: Lease, fn: () => Promise<R>): Promise<R> {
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
        if (convergenceRequested && !scheduledConvergence) {
          Instance.scheduleConvergence({ maximumRetained: scheduledMaximumRetained })
        }
      },
    }
  },
  async provide<R>(input: { directory: string; replayRunID?: string; init?: InstanceInit; signal?: AbortSignal; fn: () => R }): Promise<R> {
    input.signal?.throwIfAborted()
    // Normalize project directories once so cache keys and boundary checks stay stable.
    const directory = Filesystem.resolve(input.directory)
    assertNotDisposing(directory)
    const key = instanceCacheKey(directory)
    const inheritedLease = leaseContext.tryUse()
    if (inheritedLease?.key === key) {
      assertReplayOwner(inheritedLease.entry.replayRoot ?? directory, inheritedLease.entry.replayRunID, input.replayRunID)
    }
    if (!input.init && inheritedLease && ownsActiveContext(key, inheritedLease)) {
      assertInheritedLeaseOpen(inheritedLease, "provide an instance")
      if (cache.get(key) !== inheritedLease.entry) {
        throw new Error(`Cannot re-enter replaced instance cache entry: ${key}`)
      }
      if (inheritedLease.entry.rollback) throw rollbackError(inheritedLease.entry.rollback)
      return await input.fn()
    }
    assertNoRecursiveLifecycle(key, "provide an instance")
    if (inheritedLease?.key === key) {
      // A registered instance activity is part of the lease owner and remains
      // valid while closeLease waits for that activity to settle. Detached
      // fire-and-forget callbacks still fail this assertion because they have
      // neither an active lifecycle nor an active activity scope.
      assertInheritedLeaseOpen(inheritedLease, "provide an instance")
      return await startLeaseActivity(inheritedLease, async () => {
        const ctx = await runLeasePreparation(inheritedLease, async () => {
          const entry = cache.get(key)
          if (entry !== inheritedLease.entry) {
            throw new Error(`Cannot re-enter replaced instance cache entry: ${key}`)
          }
          if (entry.rollback) throw rollbackError(entry.rollback)
          if (input.init) await prepareInheritedCapabilityPreflight(key, entry, inheritedLease, input.init)
          else await inheritedLease.lifecycleTail
          assertInheritedLeaseOpen(inheritedLease, "prepare an inherited instance")
          // The inherited serving handle is the ambient chain: preparation that
          // must drain serving excuses it, keeping nested provide/refresh live.
          const prepared = await prepareContext(key, entry, inheritedLease, input.init, inheritedLease)
          assertProjectAdmissionOpen(key, entry, prepared)
          return prepared
        })
        return await provideLeaseContext(inheritedLease, ctx, async () => input.fn())
      })
    }
    assertInheritedLeaseOpen(inheritedLease, "provide an instance")
    for (;;) {
      input.signal?.throwIfAborted()
      assertNotDisposing(directory)
      const entry = await awaitWithAbort(getOrCreateCacheEntry(directory, key, input.replayRunID), input.signal)
      entry.lastAccess = ++accessSequence
      // Project discovery is the authority for this exact entry. Await it
      // before capability preflight so a deterministic discovery failure is
      // returned to the caller once. The context promise removes its failed
      // cache entry, and treating that self-removal as a concurrent cache
      // replacement here would otherwise rebuild the same entry forever.
      const initial = await awaitWithAbort(entry.context, input.signal)
      assertReplayOwner(initial.project.worktree, entry.replayRunID, input.replayRunID)
      assertProjectAdmissionOpen(key, entry, initial)
      if (input.init) {
        try {
          await prepareCapabilityPreflight(key, entry, input.init)
        } catch (error) {
          if (cache.get(key) !== entry) continue
          throw error
        }
      }
      if (cache.get(key) !== entry) continue
      if (entry.rollback?.draining) {
        await awaitWithAbort(entry.rollback.draining, input.signal)
        continue
      }
      if (entry.rollback) {
        SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance rollback cleanup")
        const release = await acquireEntryTurn(entry)
        const cleanupLease = createLease(key, entry, false)
        try {
          assertEntryCurrent(key, entry)
          const owner = entry.rollback
          if (owner) {
            await entryTurnContext.provide(entry, () =>
              leaseContext.provide(cleanupLease, () =>
                provideLeaseContext(cleanupLease, owner.ctx, () =>
                  runLeaseLifecycle(cleanupLease, "instance rollback cleanup", () =>
                    retryRollbackCleanup(key, entry, cleanupLease, owner),
                  ),
                ),
              ),
            )
          }
        } finally {
          try {
            await closeLease(cleanupLease)
          } finally {
            release()
          }
        }
        continue
      }
      // Pending teardowns and queued lifecycle turns get the entry to
      // themselves; admissions wait out the quiet period and re-validate.
      if (!lifecycleQuiet(entry)) {
        await waitForLifecycleQuiet(entry, input.signal)
        continue
      }
      // Every check between here and lease registration is synchronous, so a
      // lifecycle turn cannot interleave — a turn claimed first flips
      // lifecycleQuiet, and a handle registered first is what any later
      // teardown drains. Serving never touches the exclusive tail, so a busy
      // caller `fn` can never block other admissions.
      const needsPreparation = contextPreparationRequired(entry, initial, input.init)
      if (!needsPreparation) assertContextHealthy(entry)
      input.signal?.throwIfAborted()
      const lease = createLease(key, entry, !needsPreparation)
      try {
        if (needsPreparation) {
          await leaseContext.provide(lease, () =>
            provideLeaseContext(lease, initial, () => prepareContext(key, entry, lease, input.init, undefined)),
          )
          // Revalidate the prepared context's exact lifecycle/cache/rollback
          // owner before serving. These checks and the serving flip are
          // synchronous, so another lifecycle turn cannot interleave before
          // this handle registers.
          if (!lifecycleQuiet(entry) || cache.get(key) !== entry || entry.rollback) continue
          assertContextHealthy(entry)
          lease.serving = true
        }
        return await leaseContext.provide(lease, () =>
          provideLeaseContext(lease, initial, async () => {
            if (input.init && !entry.permissionRecoveryStarted) {
              const { PermissionAuthority } = await import("@/permission/authority")
              // Continuation recovery converges durable evidence; it is not a
              // precondition for serving this project. Marking the attempt
              // before it runs keeps a deterministic recovery fault from
              // re-running on every later admission, and swallowing it keeps
              // one unrecoverable ledger request from failing every
              // project-scoped route.
              entry.permissionRecoveryStarted = true
              try {
                await PermissionAuthority.resumeApprovedContinuations()
              } catch (error) {
                Log.Default.error("permission continuation recovery failed", {
                  directory: key,
                  error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
                })
              }
            }
            return input.fn()
          }),
        )
      } finally {
        await closeLease(lease)
      }
    }
  },
  async withRetainedProjectIdentities<R>(input: { directories: readonly string[]; fn: () => Promise<R> }): Promise<R> {
    const run = () => {
      for (const directory of input.directories) {
        const key = instanceCacheKey(Filesystem.resolve(directory))
        const entry = cache.get(key)
        if (entry) retainProjectIdentity(key, entry)
      }
      return input.fn()
    }
    const inherited = identityRetentionContext.tryUse()
    if (inherited && !inherited.closed) return await run()
    const scope = { leases: new Map<CacheEntry, Lease>(), closed: false }
    let result!: R
    let failure: { error: unknown } | undefined
    try {
      result = await identityRetentionContext.provide(scope, run)
    } catch (error) {
      failure = { error }
    }
    scope.closed = true
    const released = await Promise.allSettled([...scope.leases.values()].map(closeLease))
    scope.leases.clear()
    const errors = released.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
    if (failure) {
      if (errors.length)
        throw new AggregateError([failure.error, ...errors], "Project identity scope settlement failed")
      throw failure.error
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, "Project identity scope settlement failed")
    return result
  },
  async provideProjectIdentity<R>(input: { directory: string; fn: () => R }): Promise<R> {
    const directory = Filesystem.resolve(input.directory)
    assertNotDisposing(directory)
    const key = instanceCacheKey(directory)
    const inheritedLease = leaseContext.tryUse()
    assertInheritedLeaseOpen(inheritedLease, "provide project identity")
    if (!ownsActiveContext(key, inheritedLease)) assertNoRecursiveLifecycle(key, "provide project identity")
    if (inheritedLease?.key === key) {
      const entry = cache.get(key)
      if (entry !== inheritedLease.entry) throw new Error(`Cannot re-enter replaced instance cache entry: ${key}`)
      if (entry.rollback) throw rollbackError(entry.rollback)
      const ctx = await entry.context
      assertProjectAdmissionOpen(key, entry, ctx)
      retainProjectIdentity(key, entry)
      return await provideLeaseContext(inheritedLease, ctx, async () => input.fn())
    }
    for (;;) {
      assertNotDisposing(directory)
      const entry = await getOrCreateCacheEntry(directory, key)
      retainProjectIdentity(key, entry)
      entry.lastAccess = ++accessSequence
      const ctx = await entry.context
      if (cache.get(key) !== entry) continue
      if (entry.rollback) throw rollbackError(entry.rollback)
      assertProjectAdmissionOpen(key, entry, ctx)
      const admitted = await waitForIdentityAdmission(entry)
      if (cache.get(key) !== entry || !admitted()) continue
      assertNotDisposing(directory)
      assertProjectAdmissionOpen(key, entry, ctx)
      const lease = createLease(key, entry, true)
      try {
        return await leaseContext.provide(lease, () => provideLeaseContext(lease, ctx, async () => input.fn()))
      } finally {
        await closeLease(lease)
      }
    }
  },
  async tryProvideActive<R>(input: ActiveInstanceInput<R>): Promise<Awaited<R> | undefined> {
    input.signal?.throwIfAborted()
    const directory = Filesystem.resolve(input.directory)
    const deletionAdmission = input.projectDeletionAdmission
    if (deletionAdmission) {
      if (
        closedProjectAdmissions.get(deletionAdmission.projectID)?.token !==
        projectDeletionAdmissionTokens.get(deletionAdmission)
      ) {
        throw new Error(`Project ${deletionAdmission.projectID} deletion admission is not active`)
      }
    }
    // Project deletion authority bypasses only this Project's directory gate.
    // Process-wide settlement and global disposal remain authoritative.
    const admittedByProcess = () =>
      deletionAdmission ? assertNotDisposing() : assertNotDisposing(directory, input.ifProcessClosing)
    if (!admittedByProcess()) return undefined
    const key = instanceCacheKey(directory)
    const entry = cache.get(key)
    if (!entry) return undefined
    await awaitWithAbort(entry.identityKnown, input.signal)
    assertReplayOwner(entry.replayRoot ?? directory, entry.replayRunID, input.replayRunID)
    entry.lastAccess = ++accessSequence
    const inheritedLease = leaseContext.tryUse()
    assertInheritedLeaseOpen(inheritedLease, "provide an active instance")
    assertNoRecursiveLifecycle(key, "provide an active instance")
    if (inheritedLease?.key === key) {
      if (inheritedLease.entry !== entry) return undefined
      if (entry.rollback) throw rollbackError(entry.rollback)
      // Cleanup can retain an existing identity without executable capabilities.
      // Deletion additionally supplies its exact closed-admission authority.
      if (!entry.initialized && !deletionAdmission && input.admission !== "identity") return undefined
      const ctx = await entry.context
      if (deletionAdmission && ctx.project.id !== deletionAdmission.projectID) {
        throw new Error(`Project deletion admission does not own active entry ${ctx.project.id}`)
      }
      if (entry.initialized && input.admission !== "identity") assertContextHealthy(entry)
      return await input.fn()
    }
    if (!deletionAdmission) assertEntryProjectAdmissionOpen(entry)
    const admitted = await waitForIdentityAdmission(entry, input.signal)
    if (cache.get(key) !== entry) return undefined
    if (entry.rollback) throw rollbackError(entry.rollback)
    if (!entry.initialized && !deletionAdmission && input.admission !== "identity") return undefined
    const ctx = await awaitWithAbort(entry.context, input.signal)
    if (deletionAdmission && ctx.project.id !== deletionAdmission.projectID) {
      throw new Error(`Project deletion admission does not own active entry ${ctx.project.id}`)
    }
    if (cache.get(key) !== entry) return undefined
    if (!admitted()) return undefined
    if (!admittedByProcess()) return undefined
    if (!deletionAdmission) assertProjectAdmissionOpen(key, entry, ctx)
    if (entry.initialized && input.admission !== "identity") assertContextHealthy(entry)
    input.signal?.throwIfAborted()
    const lease = createLease(key, entry, true)
    try {
      return await leaseContext.provide(lease, () => provideLeaseContext(lease, ctx, async () => input.fn()))
    } finally {
      await closeLease(lease)
    }
  },
  async forEachActive(input) {
    if (!assertNotDisposing(undefined, input.ifProcessClosing)) return "declined"
    const inheritedLease = leaseContext.tryUse()
    assertInheritedLeaseOpen(inheritedLease, "iterate active instances")
    const entries = [...cache.entries()]
    for (const [key, entry] of entries) {
      if (cache.get(key) !== entry) continue
      if (inheritedLease?.key === key) {
        if (inheritedLease.entry !== entry) continue
        if (entry.rollback) throw rollbackError(entry.rollback)
        if (!entry.initialized) continue
        const ctx = await entry.context
        assertProjectAdmissionOpen(key, entry, ctx)
        if (cache.get(key) !== entry) continue
        assertContextHealthy(entry)
        await provideLeaseContext(inheritedLease, ctx, input.fn)
        continue
      }
      assertEntryProjectAdmissionOpen(entry)
      const admitted = await waitForIdentityAdmission(entry)
      if (cache.get(key) !== entry) continue
      if (entry.rollback) throw rollbackError(entry.rollback)
      if (!entry.initialized) continue
      const ctx = await entry.context
      assertProjectAdmissionOpen(key, entry, ctx)
      if (cache.get(key) !== entry) continue
      if (!admitted()) continue
      if (!assertNotDisposing(undefined, input.ifProcessClosing)) return "declined"
      assertProjectAdmissionOpen(key, entry, ctx)
      assertContextHealthy(entry)
      const lease = createLease(key, entry, true)
      try {
        await leaseContext.provide(lease, () => provideLeaseContext(lease, ctx, input.fn))
      } finally {
        await closeLease(lease)
      }
    }
    return "completed"
  },
  async closeProjectAdmission(input) {
    if (closedProjectAdmissions.has(input.projectID)) {
      throw new Error(`Project ${input.projectID} instance admission is already closed`)
    }
    const token = Symbol(input.projectID)
    const discoveries = new Map(
      [...cache.entries()]
        .filter(([, entry]) => !entry.projectID)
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
            .filter(([entry]) => entry.projectID === input.projectID)
            .map(([entry, settled]) => ({
              label: `project-convergence:${entry.projectID}`,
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
      const targets = [...cache.entries()].filter(([, entry]) => entry.projectID === projectID && !processed.has(entry))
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
    // Refresh mutates the shared context in place, so it runs as a teardown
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
                assertContextHealthy(entry)
                if (needsProjectRefresh(current)) {
                  SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance refresh")
                  const prepared = await prepareContextInTurn(key, entry, lease, undefined, chain)
                  if (prepared === TEARDOWN_REQUIRED) {
                    throw new Error(`Instance refresh found open serving handles after draining: ${key}`)
                  }
                  return prepared
                }
                const next = await Project.fromDirectory(current.directory)
                applyContext(current, next)
                return current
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
        if (entry.projectID && closedProjectAdmissions.has(entry.projectID)) continue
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
            if (entry.projectID && closedProjectAdmissions.has(entry.projectID)) {
              return { status: "retained" as const, directory: ctx.directory }
            }
            await beforeConvergenceDisposalForTest?.({ directory: ctx.directory, projectID: entry.projectID })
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
          void disposal.then((settled) =>
            Promise.resolve().then(() => {
              Log.Default.info("delayed Project runtime convergence settled", { directory, outcome: settled })
              if (scheduled && !processSettlementGate) {
                Instance.scheduleConvergence({ maximumRetained: scheduledMaximumRetained })
              }
            }),
          )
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
        if (convergenceRequested && !processSettlementGate) {
          Instance.scheduleConvergence({ maximumRetained: scheduledMaximumRetained })
        }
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
      const { Scheduler } = await import("@/scheduler")
      const errors: unknown[] = []
      // Scheduled tasks can retain Project leases until their cancellation
      // settles. Cancel both owner classes before draining either: a scheduled
      // task may itself be waiting for instance-owned background work.
      for (const [, entry] of entries) cancelInstanceBackgroundWork(entry, "global instance disposal")
      await Scheduler.disposeGlobal()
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
