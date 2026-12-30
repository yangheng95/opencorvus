import { assertDirectoryIntegrity } from "./project-identity"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { disposeEntry, rollbackError } from "./instance-rollback"
import { hasCatalogOwner } from "@/skill/publication-owner"
import { projectLifecycle } from "@/application/execution"
import { Log } from "@/util/log"
import { Context as RuntimeContext } from "../util/context"
import { Project } from "./project"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { iife } from "@/util/iife"
import { Filesystem } from "@/util/filesystem"
import { ProjectOpenLifecycle } from "./open-lifecycle"
import {
  assertReplayOwner,
  ProjectInstanceContext,
  ProjectReplayContext,
  type InstanceContext as Context,
  type InstanceInit,
} from "./instance-context"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import { NotFoundError } from "@/storage/db"
import { sleepAbortable, awaitWithAbort } from "@/util/abort"

import {
  type CacheEntry,
  type Lease,
  entryTurnContext,
  acquireEntryTurn,
  runTeardownTurn,
  waitForLifecycleQuiet,
  lifecycleQuiet,
} from "./instance-turns"
import {
  cache,
  retainProjectIdentity,
  assertInheritedLeaseOpen,
  leaseContext,
  createLease,
  closeLease,
  startLeaseActivity,
  runLeaseLifecycle,
  ownsActiveContext,
  assertNoRecursiveLifecycle,
  runLeasePreparation,
  identityRetentionContext,
} from "./instance-leases"
import {
  ProjectAdmissionClosedError,
  type ActiveInstanceInput,
  type InstanceApi,
  type ProjectAdmissionResult,
  type ProjectDeletionAdmission,
} from "./instance-api"
import { InstanceProcessAdmissionClosedError } from "./instance-convergence"

import type { createInstancePreparation } from "./instance-preparation"
export function createInstanceAdmission(
  prep: ReturnType<typeof createInstancePreparation>,
  projectDeletionAdmissionTokens: WeakMap<ProjectDeletionAdmission, symbol>,
  assertNotDisposing: (
    directory?: string,
    ifProcessClosing?: "decline",
    ifProjectClosing?: "decline",
  ) => boolean,
  runInstanceBackgroundWork: (
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
    ownerSignal?: AbortSignal,
  ) => Promise<void>,
): Pick<
  InstanceApi,
  | "provide"
  | "tryProvide"
  | "withRetainedProjectIdentities"
  | "provideProjectIdentity"
  | "tryProvideProjectIdentity"
  | "tryProvideActive"
  | "forEachActive"
  | "ensureRegistered"
> {
  const {
    closedProjectAdmissions,
    instanceCacheKey,
    createCacheEntry,
    provideLeaseContext,
    ReplacedInstanceError,
    assertEntryCurrent,
    assertContextHealthy,
    assertProjectAdmissionOpen,
    assertEntryProjectAdmissionOpen,
    contextPreparationRequired,
    prepareContext,
    prepareCapabilityPreflight,
    prepareInheritedCapabilityPreflight,
    refreshedContext,
    runRegisteredBootstrap,
    bindOccurrence,
    touchEntry,
    retryRollbackCleanup,
  } = prep

  async function disposeInvalidDirectory(key: string, entry: CacheEntry) {
    await runTeardownTurn(entry, undefined, async () => {
      if (cache.get(key) !== entry) return
      const ctx = await entry.context
      const lease = createLease(key, entry, false)
      try {
        await leaseContext.provide(lease, () =>
          provideLeaseContext(lease, ctx, () =>
            runLeaseLifecycle(lease, "invalid project directory", () =>
              entry.rollback ? retryRollbackCleanup(key, entry, lease) : disposeEntry(key, entry, ctx),
            ),
          { allowRollback: true }),
        )
      } finally {
        await closeLease(lease)
      }
    })
  }

  async function captureDotGitFingerprint(directory: string): Promise<string> {
    const dotGitPath = path.join(directory, ".git")
    let info
    try {
      info = await stat(dotGitPath, { bigint: true })
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
      if (code === "ENOENT" || code === "ENOTDIR") return "none"
      throw error
    }
    const base = `${info.isDirectory() ? "dir" : info.isFile() ? "file" : "other"}:${info.dev}:${info.ino}:${info.birthtimeNs}`
    if (info.isFile()) {
      const pointer = await readFile(dotGitPath, "utf8").catch(() => "")
      return `${base}:${pointer.trim()}`
    }
    if (info.isDirectory()) {
      // Track canonical repository identity (`.git` directory + OpenCorvus marker +
      // common-dir pointer) rather than mutable `.git/HEAD`, which ordinary
      // operations like `git branch -m` or `git checkout` replace atomically.
      const markerPath = path.join(dotGitPath, "opencorvus")
      const [markerInfo, markerContent, commonDir] = await Promise.all([
        stat(markerPath, { bigint: true }).catch(() => undefined),
        readFile(markerPath, "utf8").catch(() => ""),
        readFile(path.join(dotGitPath, "commondir"), "utf8").catch(() => ""),
      ])
      return `${base}:m=${markerInfo ? `${markerInfo.dev}:${markerInfo.ino}:${markerInfo.birthtimeNs}:${markerContent.trim()}` : "none"}:c=${commonDir.trim()}`
    }
    return base
  }

  async function getOrCreateCacheEntry(
    directory: string,
    key: string,
    replayRunID?: string,
    persistRegistration?: boolean,
  ): Promise<CacheEntry> {
    const existing = cache.get(key)
    if (existing) {
      await existing.identityKnown
      if (persistRegistration !== false && existing.persisted === false) {
        // Promote an ephemeral non-registered entry by disposing it and running
        // authoritative durable registration for explicit open/create routes.
        await disposeInvalidDirectory(key, existing)
      } else {
        assertReplayOwner(existing.occurrence?.replayRoot ?? directory, existing.occurrence?.replayRunID, replayRunID)
        try {
          await assertDirectoryIntegrity(directory)
        } catch (error) {
          if (Project.DirectoryIntegrityError.isInstance(error) && cache.get(key) === existing) {
            // Park only this entry. disposeEntry evicts it after its serving leases drain,
            // so a replacement cannot inherit state from the vanished directory.
            const cleanup = disposeInvalidDirectory(key, existing).catch(cause => {
              Log.Default.error("invalid project directory disposal failed", { directory, cause })
            })
            if (existing.activeLeases.size === 0) await cleanup
          }
          throw error
        }
        const [currentOccurrence, currentDotGit] = await Promise.all([
          ProjectDirectoryAdmission.observeDirectory(directory),
          captureDotGitFingerprint(directory),
        ])
        const replaced =
          (existing.directoryOccurrence !== undefined &&
            !ProjectDirectoryAdmission.sameOccurrence(existing.directoryOccurrence, currentOccurrence)) ||
          (existing.dotGitFingerprint !== undefined && existing.dotGitFingerprint !== currentDotGit)
        if (replaced) {
          // Physical directory or `.git` root changed in place; retire the stale
          // cached entry and re-enter authoritative cold discovery (`409` on conflict).
          await disposeInvalidDirectory(key, existing)
        } else {
          retainProjectIdentity(key, existing)
          return existing
        }
      }
    }
    const ambient = ProjectReplayContext.current()
    if (ambient && instanceCacheKey(ambient.directory) === key) replayRunID ??= ambient.runID
    assertReplayOwner(directory, replayRunID, replayRunID)
    const create = () => {
      assertNotDisposing(directory)
      assertInheritedLeaseOpen(leaseContext.tryUse(), "create an instance")
      const entry = createDiscoveredCacheEntry(directory, key, replayRunID, persistRegistration)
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

  function createDiscoveredCacheEntry(
    directory: string,
    key: string,
    replayRunID?: string,
    persistRegistration?: boolean,
  ): CacheEntry {
    const existing = cache.get(key)
    if (existing && (persistRegistration === false || existing.persisted !== false)) return existing
    Log.Default.info("creating instance", { directory })
    let settleIdentity!: () => void
    const identityKnown = new Promise<void>((resolve) => {
      settleIdentity = resolve
    })
    const blockedProjectIDs = new Set(closedProjectAdmissions.keys())
    let created!: CacheEntry
    const contextPromise = iife(async () => {
      const discovered = await ProjectOpenLifecycle.stage(
        "project.from-directory",
        { directory },
        () => Project.fromDirectory(directory, { blockedProjectIDs, replayRunID, persistRegistration }),
      )
      created.persisted = discovered.persisted
      const [observedOccurrence, dotGitFingerprint] = await Promise.all([
        ProjectDirectoryAdmission.observeDirectory(directory),
        captureDotGitFingerprint(directory),
      ])
      created.directoryOccurrence = observedOccurrence
      created.dotGitFingerprint = dotGitFingerprint
      const context = refreshedContext(directory, discovered)
      assertReplayOwner(discovered.project.worktree, context.replayRunID, replayRunID)
      bindOccurrence(created, context)
      settleIdentity()
      assertEntryProjectAdmissionOpen(created)
      return context
    }).catch((error) => {
      settleIdentity()
      throw lifecycleError(error, `Instance project discovery for ${directory}`)
    })
    created = createCacheEntry(contextPromise, identityKnown)
    for (const admission of closedProjectAdmissions.values()) admission.discoveries.set(identityKnown, key)
    void identityKnown
      .finally(() => {
        for (const admission of closedProjectAdmissions.values()) admission.discoveries.delete(identityKnown)
      })
      .catch(() => undefined)
    void contextPromise.catch(() => {
      if (cache.get(key) === created) cache.delete(key)
    })
    cache.set(key, created)
    return created
  }

  /** A drain has not touched State or the shared context. Its old serving work
   * can need the catalog owner that is itself reading this identity. Keep that
   * dependency on the original serving-lease path until the teardown body starts.
   */
  async function waitForIdentityAdmission(entry: CacheEntry, signal?: AbortSignal): Promise<() => boolean> {
    if (lifecycleQuiet(entry)) return () => lifecycleQuiet(entry)
    const draining = () => entry.teardownParks.size > 0 && [...entry.teardownParks].every((park) => !park.entered)
    const ready = () => lifecycleQuiet(entry) || (hasCatalogOwner() && entry.exclusive.depth === 0 && draining())
    while (!ready()) {
      signal?.throwIfAborted()
      if (hasCatalogOwner() && draining() && entry.exclusive.depth > 0) {
        await awaitWithAbort(entry.exclusive.tail, signal)
      } else {
        await waitForLifecycleQuiet(entry, signal)
      }
    }
    return ready
  }

  const recoveryContext = RuntimeContext.create<CacheEntry>("instance-admission-recovery")

  // Publish before calling the capability. A continuation can itself re-enter
  // this project, in which case joining its own scan would deadlock.
  function recoverAfterAdmission(entry: CacheEntry, delay = 100): Promise<void> | undefined {
    if (recoveryContext.tryUse() === entry) return
    const recover = projectLifecycle.get().recoverPermissions
    if (entry.recovery) return entry.recovery
    const operation = Promise.resolve()
      .then(() => recoveryContext.provide(entry, recover))
      .then(({ retryable, live }) => {
        if (entry.recovery !== operation) return
        if (!retryable) {
          // A live continuation may lose its physical owner before the next admission.
          if (live) entry.recovery = undefined
          return
        }
        // Keep the settled claim during backoff so warm admissions neither
        // block nor start competing timers. Teardown releases a cancelled retry.
        void runInstanceBackgroundWork("post-admission recovery", async (signal) => {
          await sleepAbortable(delay, signal)
          signal.throwIfAborted()
          if (entry.recovery !== operation) return
          entry.recovery = undefined
          await recoverAfterAdmission(entry, Math.min(delay * 2, 5000))
        }).finally(() => {
          if (entry.recovery === operation) entry.recovery = undefined
        })
      })
      .catch((error) => {
        if (entry.recovery === operation) entry.recovery = undefined
        Log.Default.error("post-admission recovery failed", { projectID: entry.occurrence?.projectID, error })
      })
    entry.recovery = operation
    return operation
  }
  function admissionDeclineReason(error: unknown): "project_closing" | "process_closing" | undefined {
    const seen = new Set<unknown>()
    let current: unknown = error
    while (current !== undefined && current !== null && !seen.has(current)) {
      seen.add(current)
      if (current instanceof ProjectAdmissionClosedError) return "project_closing"
      if (Project.DurableAdmissionClosedError.isInstance(current)) return "project_closing"
      if (current instanceof InstanceProcessAdmissionClosedError) return "process_closing"
      if (
        current instanceof Error &&
        current.message === "Cannot enter an instance while global instance disposal is in progress"
      ) {
        return "process_closing"
      }
      current = current instanceof Error ? current.cause : undefined
    }
    return undefined
  }

  async function tryAdmit<R>(directory: string, run: () => Promise<R>): Promise<ProjectAdmissionResult<R>> {
    const resolved = Filesystem.resolve(directory)
    if (!assertNotDisposing(undefined, "decline", undefined)) {
      return { admitted: false, reason: "process_closing" }
    }
    if (!assertNotDisposing(resolved, undefined, "decline")) {
      return { admitted: false, reason: "project_closing" }
    }
    try {
      return { admitted: true, value: await run() }
    } catch (error) {
      const reason = admissionDeclineReason(error)
      if (reason) return { admitted: false, reason }
      throw error
    }
  }

  const admissionApi: Pick<
    InstanceApi,
    | "provide"
    | "tryProvide"
    | "withRetainedProjectIdentities"
    | "provideProjectIdentity"
    | "tryProvideProjectIdentity"
    | "tryProvideActive"
    | "forEachActive"
    | "ensureRegistered"
  > = {
    async ensureRegistered(): Promise<Context> {
      const current = ProjectInstanceContext.use()
      const key = instanceCacheKey(current.directory)
      const entry = cache.get(key)
      if (!entry || entry.persisted !== false) return current
      if (entry.registrationPromotion) return await entry.registrationPromotion
      const promotion = (async () => {
        if (entry.persisted !== false) return current
        assertNotDisposing(current.directory)
        const discovered = await ProjectOpenLifecycle.stage(
          "project.from-directory",
          { directory: current.directory },
          () =>
            Project.fromDirectory(current.directory, {
              blockedProjectIDs: new Set(closedProjectAdmissions.keys()),
              replayRunID: current.replayRunID,
              persistRegistration: true,
            }),
        )
        const next = refreshedContext(current.directory, discovered)
        assertReplayOwner(discovered.project.worktree, next.replayRunID, current.replayRunID)
        current.project = next.project
        current.projectGeneration = next.projectGeneration
        current.worktree = next.worktree
        current.git = next.git
        entry.occurrence = Object.freeze({
          projectID: current.project.id,
          projectGeneration: current.projectGeneration,
          replayRunID: current.replayRunID,
          replayRoot: current.project.worktree,
        })
        entry.persisted = discovered.persisted
        assertEntryProjectAdmissionOpen(entry)
        if (entry.initialized && entry.persisted !== false) {
          await runRegisteredBootstrap(current)
          await recoverAfterAdmission(entry)
        }
        return current
      })().finally(() => {
        if (entry.registrationPromotion === promotion) entry.registrationPromotion = undefined
      })
      entry.registrationPromotion = promotion
      return await promotion
    },
    async provide<R>(input: {
      directory: string
      replayRunID?: string
      persistRegistration?: boolean
      requireRegistered?: boolean
      init?: InstanceInit
      signal?: AbortSignal
      fn: () => R
    }): Promise<R> {
      input.signal?.throwIfAborted()
      // Normalize project directories once so cache keys and boundary checks stay stable.
      const directory = Filesystem.resolve(input.directory)
      assertNotDisposing(directory)
      const key = instanceCacheKey(directory)
      const inheritedLease = leaseContext.tryUse()
      if (inheritedLease?.key === key) {
        assertReplayOwner(
          inheritedLease.entry.occurrence?.replayRoot ?? directory,
          inheritedLease.entry.occurrence?.replayRunID,
          input.replayRunID,
        )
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
            assertEntryCurrent(key, entry)
            assertProjectAdmissionOpen(prepared)
            return prepared
          })
          return await provideLeaseContext(inheritedLease, ctx, async () => {
            if (input.init) await recoverAfterAdmission(inheritedLease.entry)
            return input.fn()
          })
        })
      }
      assertInheritedLeaseOpen(inheritedLease, "provide an instance")
      for (;;) {
        input.signal?.throwIfAborted()
        assertNotDisposing(directory)
        const entry = await awaitWithAbort(
          getOrCreateCacheEntry(directory, key, input.replayRunID, input.persistRegistration),
          input.signal,
        )
        touchEntry(entry)
        // Project discovery is the authority for this exact entry. Await it
        // before capability preflight so a deterministic discovery failure is
        // returned to the caller once. The context promise removes its failed
        // cache entry, and treating that self-removal as a concurrent cache
        // replacement here would otherwise rebuild the same entry forever.
        const initial = await awaitWithAbort(entry.context, input.signal)
        if (cache.get(key) !== entry) continue
        if (input.requireRegistered && entry.persisted === false) {
          if (entry.activeLeases.size === 0 && cache.get(key) === entry) {
            await disposeInvalidDirectory(key, entry).catch((cause) => {
              Log.Default.warn("ephemeral project instance disposal failed", { directory, cause })
            })
          }
          throw new NotFoundError({ message: `Project not found: ${directory}` })
        }
        assertReplayOwner(initial.project.worktree, entry.occurrence?.replayRunID, input.replayRunID)
        assertProjectAdmissionOpen(initial)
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
        assertNotDisposing(directory)
        assertProjectAdmissionOpen(initial)
        const lease = createLease(key, entry, !needsPreparation)
        try {
          if (needsPreparation) {
            try {
              await leaseContext.provide(lease, () =>
                provideLeaseContext(lease, initial, () => prepareContext(key, entry, lease, input.init, undefined)),
              )
            } catch (error) {
              if (error instanceof ReplacedInstanceError && cache.get(key) !== entry) continue
              throw error
            }
            // Revalidate the prepared context's exact lifecycle/cache/rollback
            // owner before serving. These checks and the serving flip are
            // synchronous, so another lifecycle turn cannot interleave before
            // this handle registers.
            if (!lifecycleQuiet(entry) || cache.get(key) !== entry || entry.rollback) continue
            assertContextHealthy(entry)
            input.signal?.throwIfAborted()
            lease.serving = true
          }
          return await leaseContext.provide(lease, () =>
            provideLeaseContext(lease, initial, async () => {
              if (input.init && entry.persisted !== false) await recoverAfterAdmission(entry)
              return input.fn()
            }),
          )
        } finally {
          await closeLease(lease)
          if (entry.persisted === false && entry.activeLeases.size === 0 && cache.get(key) === entry) {
            await disposeInvalidDirectory(key, entry).catch((cause) => {
              Log.Default.warn("ephemeral project instance disposal failed", { directory, cause })
            })
          }
        }
      }
    },
    async tryProvide<R>(input: {
      directory: string
      replayRunID?: string
      persistRegistration?: boolean
      requireRegistered?: boolean
      init?: InstanceInit
      signal?: AbortSignal
      fn: () => R
    }): Promise<ProjectAdmissionResult<R>> {
      input.signal?.throwIfAborted()
      return await tryAdmit(input.directory, () => admissionApi.provide(input))
    },
    async withRetainedProjectIdentities<R>(input: {
      directories: readonly string[]
      fn: () => Promise<R>
    }): Promise<R> {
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
    async provideProjectIdentity<R>(input: {
      directory: string
      persistRegistration?: boolean
      signal?: AbortSignal
      fn: () => R
    }): Promise<R> {
      input.signal?.throwIfAborted()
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
        const ctx = await awaitWithAbort(entry.context, input.signal)
        assertProjectAdmissionOpen(ctx)
        input.signal?.throwIfAborted()
        retainProjectIdentity(key, entry)
        return await provideLeaseContext(inheritedLease, ctx, async () => input.fn())
      }
      const effectivePersistRegistration =
        input.persistRegistration ?? (inheritedLease?.entry.persisted === false ? false : undefined)
      for (;;) {
        input.signal?.throwIfAborted()
        assertNotDisposing(directory)
        const entry = await getOrCreateCacheEntry(directory, key, undefined, effectivePersistRegistration)
        retainProjectIdentity(key, entry)
        touchEntry(entry)
        const ctx = await awaitWithAbort(entry.context, input.signal)
        if (cache.get(key) !== entry) continue
        if (entry.rollback) throw rollbackError(entry.rollback)
        assertProjectAdmissionOpen(ctx)
        const admitted = await waitForIdentityAdmission(entry, input.signal)
        if (cache.get(key) !== entry || !admitted()) continue
        input.signal?.throwIfAborted()
        assertNotDisposing(directory)
        assertProjectAdmissionOpen(ctx)
        const lease = createLease(key, entry, true)
        try {
          return await leaseContext.provide(lease, () => provideLeaseContext(lease, ctx, async () => input.fn()))
        } finally {
          await closeLease(lease)
          if (entry.persisted === false && entry.activeLeases.size === 0 && cache.get(key) === entry) {
            await disposeInvalidDirectory(key, entry).catch((cause) => {
              Log.Default.warn("ephemeral project identity disposal failed", { directory, cause })
            })
          }
        }
      }
    },
    async tryProvideProjectIdentity<R>(input: {
      directory: string
      persistRegistration?: boolean
      signal?: AbortSignal
      fn: () => R
    }): Promise<ProjectAdmissionResult<R>> {
      input.signal?.throwIfAborted()
      return await tryAdmit(input.directory, () => admissionApi.provideProjectIdentity(input))
    },
    async tryProvideActive<R>(input: ActiveInstanceInput<R>): Promise<Awaited<R> | undefined> {
      input.signal?.throwIfAborted()
      const directory = Filesystem.resolve(input.directory)
      const deletionAdmission = input.projectDeletionAdmission
      const assertDeletionAdmission = () => {
        if (!deletionAdmission) return
        const token = projectDeletionAdmissionTokens.get(deletionAdmission)
        if (token === undefined || closedProjectAdmissions.get(deletionAdmission.projectID)?.token !== token) {
          throw new Error(`Project ${deletionAdmission.projectID} deletion admission is not active`)
        }
      }
      assertDeletionAdmission()
      // Project deletion authority bypasses only this Project's directory gate.
      // Process-wide settlement and global disposal remain authoritative.
      const admittedByProcess = () =>
        deletionAdmission
          ? assertNotDisposing()
          : assertNotDisposing(directory, input.ifProcessClosing, input.ifProjectClosing)
      if (!admittedByProcess()) return undefined
      const key = instanceCacheKey(directory)
      const entry = cache.get(key)
      if (!entry) return undefined
      await awaitWithAbort(entry.identityKnown, input.signal)
      assertReplayOwner(entry.occurrence?.replayRoot ?? directory, entry.occurrence?.replayRunID, input.replayRunID)
      touchEntry(entry)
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
        assertDeletionAdmission()
        return await input.fn()
      }
      if (!deletionAdmission) {
        const entryProjectID = entry.occurrence?.projectID
        if (input.ifProjectClosing === "decline" && entryProjectID && closedProjectAdmissions.has(entryProjectID)) {
          return undefined
        }
        assertEntryProjectAdmissionOpen(entry)
      }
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
      if (!deletionAdmission) {
        if (input.ifProjectClosing === "decline" && closedProjectAdmissions.has(ctx.project.id)) return undefined
        assertProjectAdmissionOpen(ctx)
      }
      if (entry.initialized && input.admission !== "identity") assertContextHealthy(entry)
      input.signal?.throwIfAborted()
      assertDeletionAdmission()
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
        // Shared configuration scans cover discovered, live projects. Only the
        // owning run may enter an isolated workspace, including during teardown.
        if (cache.get(key) !== entry || !entry.occurrence || entry.occurrence.replayRunID) continue
        if (inheritedLease?.key === key) {
          if (inheritedLease.entry !== entry) continue
          if (entry.rollback) throw rollbackError(entry.rollback)
          if (!entry.initialized) continue
          const ctx = await entry.context
          assertProjectAdmissionOpen(ctx)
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
        assertProjectAdmissionOpen(ctx)
        if (cache.get(key) !== entry) continue
        if (!admitted()) continue
        if (!assertNotDisposing(undefined, input.ifProcessClosing)) return "declined"
        assertProjectAdmissionOpen(ctx)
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
  }
  return admissionApi
}
