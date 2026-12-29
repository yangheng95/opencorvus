import { configEffects } from "@/application/execution"
import { prepareMcpReconciliation } from "./mcp-reconciliation"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { DurablePublicationStore } from "@opencorvus-ai/util/durable-publication"
import { CapabilityRules } from "@/capability/rules"
import { mergeProviderHeaders } from "@/provider/provider-fetch"
import { isDeepStrictEqual } from "node:util"
import { createInstanceState } from "../project/instance-state"
import { ProjectInstanceContext } from "../project/instance-context"
import { State } from "../project/state"
import { GlobalBus, GlobalDisposed } from "@/bus/global"
import { Filesystem } from "@/util/filesystem"
import { Lock } from "@/util/lock"
import {
  resetProjectState,
  resetAllProjectStates,
  stateSource,
  type LoadedState,
  projectSourcesAreCurrent,
} from "./project"
import {
  type SourceRevision,
  withConfigGenerationRead,
  configGenerationOwner,
  isReadOnlyConfigValidation,
} from "./generation"
import { Info } from "./schema"
import { type RuntimeTransition, ProjectConfigCommittedReconcileError, TestHooks, log, redactConfigForDiagnostics } from "./core"
import { currentGlobalState } from "./global"
import { Event } from "./parse"
import { configFileOwner } from "./file"

export const state = Object.assign(currentProjectState, {
  reset: resetProjectState,
  resetAll: resetAllProjectStates,
  inspectAll: stateSource.inspectAll,
})

export async function waitForDependencies() {
  let deps: LoadedState["deps"]
  if (isReadOnlyConfigValidation()) {
    const dir = ProjectInstanceContext.tryUse()?.directory
    const existing = dir ? stateSource.peek(dir) : undefined
    if (!existing) return
    deps = await existing.then((x) => x.deps)
  } else {
    deps = await state().then((x) => x.deps)
  }
  const outcomes = await SkillReadDiagnostics.phase("config.dependencies", () => Promise.all(deps))
  const errors = outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.error]))
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, "Multiple config dependency installations failed")
}

// A foreground read can refresh the cache while the preceding event is still being delivered.
let globalObservedRevision: SourceRevision | undefined

let pendingGlobalSettlementEvent = false

/** Collapse header collisions in declaration order before object keys lose their order. */
function withEffectiveHeaders<T extends { headers?: Record<string, string> }>(source: T) {
  return source.headers ? { ...source, headers: mergeProviderHeaders(source.headers) } : source
}

export function runtimeIdentity(config: Info) {
  const provider = config.provider && Object.fromEntries(
    Object.entries(config.provider).map(([id, item]) => [id, {
      ...item,
      ...(item.options && { options: withEffectiveHeaders(item.options) }),
      ...(item.models && {
        models: Object.fromEntries(Object.entries(item.models).map(([key, model]) => [key, withEffectiveHeaders(model)])),
      }),
    }]),
  )
  const agent = config.agent && Object.fromEntries(
    Object.entries(config.agent).map(([id, item]) => [
      id,
      item?.permission === undefined ? item : { ...item, permission: CapabilityRules.fromConfig(item.permission) },
    ]),
  )
  return { ...config, ...(provider && { provider }), ...(agent && { agent }) }
}

export function runtimeConfigsEqual(left: Info, right: Info): boolean {
  return isDeepStrictEqual(
    JSON.parse(JSON.stringify(runtimeIdentity(left))),
    JSON.parse(JSON.stringify(runtimeIdentity(right))),
  )
}

const pendingPeerTransitions = new Map<string, RuntimeTransition>()

const queuedPeerTargets = new Map<string, Info>()

const pendingPeerSettlements = new Map<string, Promise<void | { error: unknown }>>()

const writerRetryDirectories = new Set<string>()

// Observation survives config resets and ends with the Project instance.
const observeProject = createInstanceState(() => true, undefined, "config-peer-reader")

let peerConvergenceMonitor: ReturnType<typeof setInterval> | undefined

let peerConvergenceRunning = false

export async function publishGlobalConfigSettlement(): Promise<void> {
  await GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: GlobalDisposed.type,
      properties: {},
    },
  })
}

async function observeGlobalPeerState(): Promise<void> {
  await withConfigGenerationRead(async () => {
    if (!globalObservedRevision) return
    const current = await currentGlobalState()
    if (isDeepStrictEqual(current.revision, globalObservedRevision)) return
    globalObservedRevision = current.revision
    pendingGlobalSettlementEvent = true
  })
}

function projectRuntimeSettlementKey(directory: string): string {
  return `config-runtime-settlement:${Filesystem.normalizePath(directory)}`
}

async function prepareProjectRuntimeTransition(
  transition: RuntimeTransition,
  options: { resetDerivedCaches?: boolean; ownsTransition?: () => boolean } = {},
): Promise<() => Promise<void>> {
  const [Provider, NativeAgentRegistryLifecycle, { ChannelSupervisor }] = await Promise.all([
    configEffects.get().provider(),
    configEffects.get().agents(),
    import("@/channel/supervisor"),
  ])
  const reconcileMcp = await prepareMcpReconciliation({
    before: transition.before,
    after: transition.after,
    ownsTransition: options.ownsTransition,
  })
  return async () => {
    const resetDerivedCaches = options.resetDerivedCaches !== false
    // A superseded transition may already have mounted a different generation.
    await configEffects.get().reconcilePlugins(transition.after)
    const settled = await Promise.allSettled([
      reconcileMcp(),
      ...(resetDerivedCaches ? [Provider.reset(), NativeAgentRegistryLifecycle.reset()] : []),
      ChannelSupervisor.sync(transition.after),
    ])
    const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length > 0) throw new ProjectConfigCommittedReconcileError(failures, transition.after)
    const { CapabilityCatalogCache } = await import("@/capability/catalog")
    await CapabilityCatalogCache.invalidate([
      "project-config",
      "mcp-config",
      "skill-manager",
      "mission-skill-registry",
      "expert-squad-registry",
      "tool-registry",
    ])
    try {
      await GlobalBus.emitAndWait("event", {
        directory: transition.directory,
        payload: {
          type: Event.ProjectChanged.type,
          properties: redactConfigForDiagnostics(transition.after),
        },
      })
    } catch (error) {
      throw new ProjectConfigCommittedReconcileError([error], transition.after)
    }
  }
}

function advancePendingPeerTransition(directory: string, pending: RuntimeTransition): boolean {
  if (pendingPeerTransitions.get(directory) !== pending) return false
  const target = queuedPeerTargets.get(directory)
  queuedPeerTargets.delete(directory)
  if (!target || runtimeConfigsEqual(target, pending.after)) {
    pendingPeerTransitions.delete(directory)
    writerRetryDirectories.delete(directory)
    return false
  }
  pendingPeerTransitions.set(directory, {
    directory,
    before: pending.after,
    after: target,
  })
  return true
}

function queueCurrentConfigAfterPending(directory: string, config: Info): void {
  const pending = pendingPeerTransitions.get(directory)
  if (!pending) return
  if (runtimeConfigsEqual(pending.after, config)) {
    queuedPeerTargets.delete(directory)
    return
  }
  queuedPeerTargets.set(directory, structuredClone(config) as Info)
}

export async function settleProjectRuntimeTransition(
  transition: RuntimeTransition,
  options: { resetDerivedCaches?: boolean } = {},
): Promise<void> {
  await using _owner = await Lock.write(projectRuntimeSettlementKey(transition.directory))
  let settled: Info | undefined
  let effectiveTransition = transition
  while (true) {
    const pending = pendingPeerTransitions.get(transition.directory)
    if (!pending) break
    try {
      const apply = await prepareProjectRuntimeTransition(pending)
      await apply()
      settled = pending.after
    } catch (error) {
      if (!runtimeConfigsEqual(pending.after, transition.after)) {
        // The obsolete pending generation still failed on retry while a newer
        // committed config target exists. Supersede it from the last settled
        // baseline directly to the newer target so deterministic channel/plugin
        // validation errors never deadlock recovery patches, while preserving
        // ordered settlement whenever the pending generation recovers.
        pendingPeerTransitions.delete(transition.directory)
        queuedPeerTargets.delete(transition.directory)
        effectiveTransition = {
          directory: transition.directory,
          before: pending.before,
          after: transition.after,
        }
        break
      }
      queueCurrentConfigAfterPending(transition.directory, transition.after)
      writerRetryDirectories.add(transition.directory)
      ensurePeerConvergenceMonitor()
      schedulePendingPeerTransition(transition.directory)
      throw new ProjectConfigCommittedReconcileError([error], transition.after)
    }
    advancePendingPeerTransition(transition.directory, pending)
  }
  // Canonical reads while preparing a pending transition may have queued
  // this writer's target. Join its successful settlement in this same turn.
  if (settled && runtimeConfigsEqual(settled, effectiveTransition.after)) return
  pendingPeerTransitions.set(effectiveTransition.directory, effectiveTransition)
  try {
    const apply = await prepareProjectRuntimeTransition(effectiveTransition, options)
    await apply()
  } catch (error) {
    writerRetryDirectories.add(effectiveTransition.directory)
    ensurePeerConvergenceMonitor()
    schedulePendingPeerTransition(effectiveTransition.directory)
    throw error
  }
  advancePendingPeerTransition(effectiveTransition.directory, effectiveTransition)
}

async function runOutsideConfigOwners<T>(run: () => Promise<T>): Promise<T> {
  // A peer is an independent actor. Borrowing a live writer's owners would
  // let it settle that writer's credential stage before canonical commit.
  const [{ runOutsideSkillCatalogReferences }, { runOutsideConversationCapabilityReferences }] = await Promise.all([
    import("@/skill/reference-lock"),
    import("@/conversation/capability-transaction"),
  ])
  return configGenerationOwner.run(undefined, () =>
    configFileOwner.run(undefined, () =>
      DurablePublicationStore.runOutsideSubjectOwners(() =>
        runOutsideSkillCatalogReferences(() => runOutsideConversationCapabilityReferences(run)),
      ),
    ),
  )
}

function schedulePendingPeerTransition(directory: string): void {
  const pending = pendingPeerTransitions.get(directory)
  if (!pending) return
  if (pendingPeerSettlements.has(directory)) return
  let reschedulePending = false
  const settlement = Promise.all([import("@/project/instance"), import("@/storage/db")])
    .then(([{ Instance, runOutsideInstanceContext }, { Database }]) => {
      const settle = async () => {
        if (pendingPeerTransitions.get(directory) !== pending) return false
        // State admission may wait behind a Config writer's catalog owner.
        // Complete it before claiming the runtime turn that writer must join.
        await TestHooks.beforePeerRuntimePreparation?.({ directory, config: pending.after })
        const apply = await prepareProjectRuntimeTransition(pending, {
          ownsTransition: () => pendingPeerTransitions.get(directory) === pending,
        })
        await using _owner = await Lock.write(projectRuntimeSettlementKey(directory))
        if (pendingPeerTransitions.get(directory) !== pending) return false
        await TestHooks.beforePeerRuntimeSettlement?.({ directory, config: pending.after })
        await apply()
        reschedulePending = advancePendingPeerTransition(directory, pending)
        return true
      }
      return runOutsideConfigOwners(() =>
        Database.runOutsideContext(() =>
          runOutsideInstanceContext(async () =>
            writerRetryDirectories.has(directory)
              ? await Instance.provideProjectIdentity({ directory, fn: settle })
              : await Instance.tryProvideActive({ directory, fn: settle }),
          ),
        ),
      )
    })
    .then(async (settled) => {
      if (pendingPeerTransitions.get(directory) !== pending) return
      if (!settled) {
        // An identity-only writer can still be applying this transition.
        // Recheck under its runtime turn before retiring inactive peer work.
        await using _owner = await Lock.write(projectRuntimeSettlementKey(directory))
        if (pendingPeerTransitions.get(directory) !== pending) return
        if (writerRetryDirectories.has(directory)) {
          reschedulePending = true
          return
        }
        pendingPeerTransitions.delete(directory)
        queuedPeerTargets.delete(directory)
        writerRetryDirectories.delete(directory)
      }
    })
    .catch((error) => {
      const queued = queuedPeerTargets.get(directory)
      if (pendingPeerTransitions.get(directory) === pending && queued && !runtimeConfigsEqual(pending.after, queued)) {
        queuedPeerTargets.delete(directory)
        pendingPeerTransitions.set(directory, { directory, before: pending.before, after: queued })
        reschedulePending = true
      }
      log.warn("peer configuration runtime projection failed", {
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
      return { error }
    })
    .finally(() => {
      if (pendingPeerSettlements.get(directory) === settlement) pendingPeerSettlements.delete(directory)
      if (reschedulePending) schedulePendingPeerTransition(directory)
    })
  pendingPeerSettlements.set(directory, settlement)
}

async function readCurrentProjectState(directory: string): Promise<LoadedState> {
  function reuse(loaded: LoadedState) {
    queueCurrentConfigAfterPending(directory, loaded.config)
    schedulePendingPeerTransition(directory)
    return loaded
  }
  const cached = await SkillReadDiagnostics.readState("config", stateSource)
  if (await projectSourcesAreCurrent(cached)) return reuse(cached)
  await using _owner = await Lock.write(`config-source-cache:${Filesystem.normalizePath(directory)}`)
  const owned = await SkillReadDiagnostics.readState("config", stateSource)
  if (await projectSourcesAreCurrent(owned)) return reuse(owned)
  const before = structuredClone(owned.config) as Info
  await stateSource.reset()
  const next = await SkillReadDiagnostics.readState("config", stateSource)
  const transition: RuntimeTransition = {
    directory,
    before,
    after: structuredClone(next.config) as Info,
  }
  if (!runtimeConfigsEqual(transition.before, transition.after)) {
    if (pendingPeerTransitions.has(directory)) queueCurrentConfigAfterPending(directory, transition.after)
    else pendingPeerTransitions.set(directory, transition)
    schedulePendingPeerTransition(directory)
  }
  return next
}

export async function currentProjectState(): Promise<LoadedState> {
  return withConfigGenerationRead(async () => {
    await using _lifecycleOwner = await Lock.read("config-peer-state-lifecycle")
    const directory = ProjectInstanceContext.use().directory
    await TestHooks.afterProjectConfigAdmission?.({ directory })
    const loaded = await readCurrentProjectState(directory)
    if (!State.isDisposing(Filesystem.resolve(directory))) {
      observeProject()
      ensurePeerConvergenceMonitor()
    }
    return loaded
  })
}

/** Join the current Project's runtime transition outside configuration and catalog owners. */
export async function getForProjectRuntimeState(): Promise<LoadedState> {
  const directory = ProjectInstanceContext.use().directory
  while (true) {
    const loaded = await currentProjectState()
    const pending = pendingPeerTransitions.get(directory)
    if (!pending) return loaded
    schedulePendingPeerTransition(directory)
    const result = await pendingPeerSettlements.get(directory)
    if (result && pendingPeerTransitions.get(directory) === pending) throw result.error
  }
}

export async function getForProjectRuntime(): Promise<Info> {
  return (await getForProjectRuntimeState()).config
}

async function convergeLoadedPeerStates(): Promise<void> {
  if (peerConvergenceRunning) return
  peerConvergenceRunning = true
  try {
    await observeGlobalPeerState()
    const { Instance } = await import("@/project/instance")
    const scan = await Instance.forEachActive({
      ifProcessClosing: "decline",
      fn: async () => {
        const directory = Filesystem.resolve(ProjectInstanceContext.use().directory)
        if (!observeProject.peek(directory)) return
        try {
          await currentProjectState()
        } catch (error) {
          log.warn("peer configuration convergence failed", {
            directory,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    })
    // A partial scan cannot publish convergence.
    if (scan === "declined") return
    for (const directory of writerRetryDirectories) schedulePendingPeerTransition(directory)
    await Promise.all([...pendingPeerSettlements.values()])
    if (
      pendingGlobalSettlementEvent &&
      pendingPeerTransitions.size === 0 &&
      queuedPeerTargets.size === 0 &&
      pendingPeerSettlements.size === 0
    ) {
      await publishGlobalConfigSettlement()
      pendingGlobalSettlementEvent = false
    }
  } finally {
    peerConvergenceRunning = false
  }
}

let lastMonitorFailureMessage: string | undefined
let lastMonitorFailureLoggedAt = 0

function ensurePeerConvergenceMonitor(): void {
  if (peerConvergenceMonitor) return
  peerConvergenceMonitor = setInterval(() => {
    if (
      !globalObservedRevision &&
      observeProject.inspectAll().length === 0 &&
      !pendingGlobalSettlementEvent &&
      pendingPeerTransitions.size === 0 &&
      queuedPeerTargets.size === 0 &&
      pendingPeerSettlements.size === 0
    ) {
      clearInterval(peerConvergenceMonitor)
      peerConvergenceMonitor = undefined
      lastMonitorFailureMessage = undefined
      lastMonitorFailureLoggedAt = 0
      return
    }
    void Promise.all([import("@/project/instance"), import("@/storage/db")])
      .then(([{ runOutsideInstanceContext }, { Database }]) =>
        runOutsideConfigOwners(() =>
          Database.runOutsideContext(() => runOutsideInstanceContext(() => convergeLoadedPeerStates())),
        ),
      )
      .then(() => {
        lastMonitorFailureMessage = undefined
        lastMonitorFailureLoggedAt = 0
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        const now = Date.now()
        if (message !== lastMonitorFailureMessage || now - lastMonitorFailureLoggedAt >= 30_000) {
          lastMonitorFailureMessage = message
          lastMonitorFailureLoggedAt = now
          log.warn("peer configuration monitor failed", {
            error: message,
          })
        }
      })
  }, 250)
  peerConvergenceMonitor.unref()
}

export async function getGlobal() {
  return (await getGlobalState()).config
}

export async function getGlobalState() {
  return withConfigGenerationRead(async () => {
    const current = await currentGlobalState()
    globalObservedRevision ??= current.revision
    ensurePeerConvergenceMonitor()
    return {
      config: current.config,
      hookSourceFailures: current.hookSourceFailures,
    }
  })
}

export async function refreshGlobalObservation() {
  if (globalObservedRevision) globalObservedRevision = (await currentGlobalState()).revision
}
