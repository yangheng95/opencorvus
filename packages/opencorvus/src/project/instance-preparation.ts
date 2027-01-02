import { createRollbackCleanup, rollbackError, retainRollbackOwner } from "./instance-rollback"
import { withCatalogMutationOwner } from "@/skill/publication-owner"
import { projectLifecycle } from "@/application/execution"
import { Log } from "@/util/log"
import { Project } from "./project"
import { captureDotGitFingerprint } from "./project-identity"
import { State } from "./state"
import { Filesystem } from "@/util/filesystem"
import { ProjectRuntimePaths } from "./runtime-paths"
import { ProjectOpenLifecycle } from "./open-lifecycle"
import {
  assertReplayOwner,
  provideProjectInstanceContext,
  type InstanceContext as Context,
  type InstanceInit,
} from "./instance-context"
import { SchedulerTaskOwner } from "../scheduler/task-owner"
import { lifecycleError } from "./lifecycle-error"
import { provideInstanceLifecycleContext } from "./instance-lifecycle-context"
import { conversationCapabilityInitPreflight } from "@/conversation/capability-transaction"

import {
  type TurnRelease,
  type CacheEntry,
  type Lease,
  entryTurnContext,
  acquireEntryTurn,
  otherServingOpen,
  holdsEntryTurn,
  runTeardownTurn,
  cancelInstanceBackgroundWork,
} from "./instance-turns"
import {
  cache,
  retainProjectIdentity,
  leaseContext,
  leaseAuthority,
  createLease,
  lifecycleContext,
  activityContext,
  closeLease,
  closeFinishedSyncStateLease,
  registerInstanceHealthCheck,
  runAsInstanceActivity,
  runOutsideInstanceContext,
  createLeaseLifecycleScope,
  startLeaseActivity,
  runLeaseTrackedOperation,
  runLeaseLifecycle,
} from "./instance-leases"
import { ProjectAdmissionClosedError, type ActiveInstanceInput } from "./instance-api"

export const TEARDOWN_REQUIRED = Symbol("instance-teardown-required")

export function createInstancePreparation(
  reenterActiveInstance: <R>(
    input: Omit<ActiveInstanceInput<R>, "projectDeletionAdmission">,
  ) => Promise<Awaited<R> | undefined>,
) {
  let accessSequence = 0

  const closedProjectAdmissions = new Map<
    string,
    { directories: string[]; token: symbol; discoveries: Map<Promise<void>, string> }
  >()

  function instanceCacheKey(directory: string) {
    return process.platform === "win32" ? directory.toLowerCase() : directory
  }

  function createCacheEntry(contextPromise: Promise<Context>, identityKnown: Promise<void>): CacheEntry {
    return {
      context: contextPromise,
      identityKnown,
      lastAccess: ++accessSequence,
      initialized: false,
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
    bindOccurrence(entry, context)
    cache.set(key, entry)
    return { key, entry }
  }

  async function withPreparationAuthority<T>(run: () => Promise<T>): Promise<T> {
    return withCatalogMutationOwner(run)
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

  const { retryRollbackCleanup, rollbackContextTransaction } = createRollbackCleanup(provideLeaseContext)

  class ReplacedInstanceError extends Error {}

  function assertEntryCurrent(key: string, entry: CacheEntry) {
    if (cache.get(key) !== entry) {
      if (entry.failure) throw entry.failure.error
      throw new ReplacedInstanceError(`Instance cache entry changed while acquiring its lifecycle lease: ${key}`)
    }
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

  function assertProjectAdmissionOpen(ctx: Context) {
    if (!closedProjectAdmissions.has(ctx.project.id)) return
    throw new ProjectAdmissionClosedError(ctx.project.id)
  }

  function assertEntryProjectAdmissionOpen(entry: CacheEntry) {
    const id = entry.occurrence?.projectID
    if (!id || !closedProjectAdmissions.has(id)) return
    throw new ProjectAdmissionClosedError(id)
  }

  function initializers(entry: CacheEntry, extra?: InstanceInit) {
    const result = [...entry.initRuns.keys()]
    if (extra && !entry.initRuns.has(extra)) result.push(extra)
    return result
  }

  /** Rediscover under the exclusive turn after draining the serving leases.
   * Only metadata of this same occurrence may be refreshed in place. */
  async function refreshContextInTurn(
    key: string,
    entry: CacheEntry,
    lease: Lease,
    init: InstanceInit | undefined,
    metadataOnly = false,
  ): Promise<Context> {
    const current = await entry.context
    const next = refreshedContext(
      current.directory,
      await Project.fromDirectory(current.directory, {
        replayRunID: current.replayRunID,
        blockedProjectIDs: new Set(closedProjectAdmissions.keys()),
        persistRegistration: entry.persisted,
      }),
    )
    assertReplayOwner(next.project.worktree, next.replayRunID, current.replayRunID)
    const replace = !sameOccurrence(entry, next)
    if (!replace && !current.git && next.git) {
      entry.dotGitFingerprint = await captureDotGitFingerprint(current.directory)
    }
    if (metadataOnly && !replace) {
      updateMetadata(current, next)
      return current
    }
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance refresh")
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
    if (replace) return replaceOccurrence(key, entry, next, refreshInitializers)
    entry.initRuns = new Map()
    entry.capabilityPreflights = new Set()
    entry.healthChecks = new Map()
    updateMetadata(current, next)
    try {
      for (const initializer of refreshInitializers) await runCapabilityPreflight(entry, initializer)
      await provideLeaseContext(lease, current, () => bootstrapContext(current, entry, refreshInitializers))
      entry.initialized = true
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
    // Retire obsolete owners before running health checks or bootstrapping a
    // previously identity-only entry against a superseded registration.
    if (needsProjectRefresh(current, entry, chain)) {
      SchedulerTaskOwner.assertCanStartLifecycleDisposal("instance refresh")
      if (otherServingOpen(entry, chain)) return TEARDOWN_REQUIRED
      return await refreshContextInTurn(key, entry, lease, init)
    }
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
      owner.draining = runOutsideInstanceContext(() =>
        runTeardownTurn(entry, undefined, async () => {
          if (entry.rollback !== owner || cache.get(key) !== entry) return
          await leaseContext.provide(cleanup, () => retryRollbackCleanup(key, entry, cleanup, owner))
        }),
      ).finally(async () => {
        owner.draining = undefined
        await closeLease(cleanup)
      })
      void owner.draining.catch((failure) => Log.Default.error("late instance rollback failed", { key, failure }))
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
          if (!requiresAuthority && needsProjectRefresh(await entry.context)) return TEARDOWN_REQUIRED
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
  function contextPreparationRequired(entry: CacheEntry, current: Context, init?: InstanceInit, chain?: Lease): boolean {
    if (entry.rollback) return true
    if (!entry.initialized) return true
    if (needsProjectRefresh(current, entry, chain)) return true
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
    if (!contextPreparationRequired(entry, current, init, chain)) {
      assertContextHealthy(entry)
      return current
    }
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

  function needsProjectRefresh(ctx: Context, entry?: CacheEntry, chain?: Lease) {
    if (entry?.persisted === false) return false
    if (
      Project.occurrence(ctx.project.id)?.generation !== ctx.projectGeneration ||
      Project.replayOwner(ctx.project.id) !== ctx.replayRunID
    )
      return true
    const projectHasGit = Project.isGitRepo(ctx.project.worktree)
    // The physical Git probe remains authoritative. Rebuilding capabilities
    // must wait for the serving owner to finish receiving its decisions.
    if (entry?.dotGitFingerprint === "none" && !ctx.git && projectHasGit && otherServingOpen(entry, chain)) {
      return false
    }
    return (
      projectHasGit !== ctx.git ||
      ((ctx.project.id === "global" || ctx.worktree === "/") && Project.isGitRepo(ctx.directory))
    )
  }

  async function runRegisteredBootstrap(ctx: Context) {
    const lifecycleContext = { directory: ctx.directory, worktree: ctx.worktree, projectID: ctx.project.id }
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
    await ProjectOpenLifecycle.stage("attachment-store.sweep", lifecycleContext, () =>
      projectLifecycle.get().sweep(ctx.project.id),
    )
  }

  async function bootstrapContext(ctx: Context, entry: CacheEntry, inits: readonly InstanceInit[]) {
    const lifecycleContext = { directory: ctx.directory, worktree: ctx.worktree, projectID: ctx.project.id }
    // Project metadata upkeep targets the primary project root so opening a
    // managed child worktree never dirties its branch with untracked control files
    // that would block merge_back.
    if (entry.persisted !== false) {
      await runRegisteredBootstrap(ctx)
    }
    await ProjectOpenLifecycle.stage("expert-squad.discover", lifecycleContext, async () => {
      const result = await projectLifecycle.get().discover(ctx.project.worktree)
      for (const issue of result.issues) {
        Log.Default.error("expert squad package quarantined during project open", {
          ...lifecycleContext,
          ...issue,
        })
      }
    })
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
      replayRunID: Project.replayOwner(next.project.id),
      git: Project.isGitRepo(next.project.worktree),
      persisted: next.persisted,
    }
  }

  function updateMetadata(current: Context, next: Context) {
    current.project = next.project
    current.git = next.git
    current.worktree = next.worktree
  }

  function bindOccurrence(entry: CacheEntry, context: Context) {
    if (entry.occurrence) throw new Error("Instance occurrence already bound")
    entry.occurrence = Object.freeze({
      projectID: context.project.id,
      projectGeneration: context.projectGeneration,
      replayRunID: context.replayRunID,
      replayRoot: context.project.worktree,
    })
  }

  function sameOccurrence(entry: CacheEntry, next: Context) {
    const owner = entry.occurrence
    return (
      owner?.projectID === next.project.id &&
      owner.projectGeneration === next.projectGeneration &&
      owner.replayRunID === next.replayRunID
    )
  }

  async function replaceOccurrence(key: string, previous: CacheEntry, next: Context, inits: readonly InstanceInit[]) {
    assertEntryCurrent(key, previous)
    const entry = createCacheEntry(Promise.resolve(next), Promise.resolve())
    bindOccurrence(entry, next)
    assertEntryProjectAdmissionOpen(entry)
    const release = await acquireEntryTurn(entry)
    const lease = createLease(key, entry, false)
    try {
      assertEntryProjectAdmissionOpen(entry)
      cache.set(key, entry)
      retainProjectIdentity(key, entry)
      // The old lifecycle remains scoped to its retired lease. The replacement
      // owns a distinct turn and lease even though it shares the directory key.
      return await lifecycleContext.without(() =>
        entryTurnContext.provide(entry, () =>
          leaseContext.provide(lease, () =>
            provideLeaseContext(lease, next, () =>
              runLeaseLifecycle(lease, "instance occurrence replacement", async () => {
                try {
                  for (const init of inits) await runCapabilityPreflight(entry, init)
                  await bootstrapContext(next, entry, inits)
                  entry.initialized = true
                  return next
                } catch (error) {
                  return rollbackContextTransaction(key, entry, lease, next, error)
                }
              }),
            ),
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
  function touchEntry(entry: CacheEntry) {
    entry.lastAccess = ++accessSequence
  }
  return {
    closedProjectAdmissions,
    instanceCacheKey,
    createCacheEntry,
    seedProjectDeletionIdentity,
    withPreparationAuthority,
    provideLeaseContext,
    ReplacedInstanceError,
    assertEntryCurrent,
    assertContextHealthy,
    assertProjectAdmissionOpen,
    assertEntryProjectAdmissionOpen,
    refreshContextInTurn,
    prepareContextInTurn,
    contextPreparationRequired,
    prepareContext,
    prepareCapabilityPreflight,
    prepareInheritedCapabilityPreflight,
    needsProjectRefresh,
    refreshedContext,
    runRegisteredBootstrap,
    bindOccurrence,
    touchEntry,
    retryRollbackCleanup,
  }
}
