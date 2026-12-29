import "@/application/composition"
import { SchedulerMessageDeliveryService } from "@/protocol/scheduler-message"
import { Server } from "@/server/server"
import { Database } from "@/storage/db"
import type { SchemaMigrationProgress } from "@/storage/schema-migration"
import {
  cachedRuntimeProcessOccurrenceObserver,
  currentRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
} from "@/runtime/process-occurrence"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { recoverOrphanedIsolatedCheckWorkspaces } from "@/project/isolated-check-workspace"
import { recoverProjectDeletionCleanup } from "@/project/deletion-cleanup"
import { recoverSessionDeletionCleanup } from "@/session/deletion-cleanup"
import { recoverProjectMaintenanceFences } from "@/project/deletion-registry"
import { ImplicitProject } from "@/project/implicit-project"
import { RunScriptTool } from "@/tool/run-script"
import { builtInGlobalTools } from "@/tool/global-tools"
import { Log } from "@/util/log"
import { Workspace } from "@/workspace/workspace"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ProjectMemory } from "@/memory/project-memory"

const log = Log.create({ service: "startup-recovery" })

export type ServerStartupProgress = SchemaMigrationProgress | { stage: "preparing_runtime" }

function reportUnreconciledArtifacts(
  subject: string,
  result: {
    quarantined: number
    retainedUnknown: number
    unreconciled: ReadonlyArray<
      Error & { disposition?: "retained" | "quarantined" | "quarantine_failed"; quarantineFailure?: unknown }
    >
  },
) {
  for (const unknown of result.unreconciled) {
    log.error(`${subject} artifact could not be reconciled`, {
      detail: unknown.message,
      cause: String(unknown.cause ?? ""),
      ...(unknown.disposition ? { disposition: unknown.disposition } : {}),
      ...(unknown.quarantineFailure === undefined ? {} : { quarantineFailure: String(unknown.quarantineFailure) }),
    })
  }
}

function reportUnreconciledFailures(subject: string, failures: ReadonlyArray<unknown>) {
  for (const failure of failures) {
    log.error(`${subject} could not be reconciled`, {
      detail: failure instanceof Error ? failure.message : String(failure),
      ...(failure instanceof AggregateError
        ? { causes: failure.errors.map((item) => (item instanceof Error ? item.message : String(item))) }
        : {}),
    })
  }
}

/** Complete bounded process-local integrity work before publishing a listener.
 * Task, Mission, and Session convergence is deliberately excluded: it may run
 * streamed model/tool turns and is owned by the post-bind recovery promise. */
export async function prepareServerRuntimeForListener(input: {
  disposeInstances(): Promise<void>
  onStartupProgress?: (progress: ServerStartupProgress) => void
}): Promise<{ occurrence: RuntimeProcessOccurrenceInfo; organizeGlobalMemoryOnStart: boolean }> {
  const occurrence = currentRuntimeProcessOccurrence()
  // Resolve the shared definitions alongside their protocol imports. Loading
  // them on the first turn can mix source revisions in a long-lived dev server
  // and cache a rejected registry for every project. Tool.init stays project-local.
  await builtInGlobalTools(RunScriptTool)

  // Opening owns its own rollback. Runtime settlement needs the database
  // itself, so entering it on an open failure would retry and mask the cause.
  Database.prepareClient(input.onStartupProgress)
  try {
    input.onStartupProgress?.({ stage: "preparing_runtime" })
  } catch {
    // Progress delivery is independent of listener admission.
  }
  try {
    // Project promotion changes both filesystem and database authority. It is
    // the first recovery owner and must settle before a listener can expose a
    // Project list or route any request into Instance.provide.
    const promotions = await ImplicitProject.recoverPromotions()
    if (promotions.forward + promotions.backward > 0) {
      log.info("project promotion recovery completed", promotions)
    }
    if (promotions.failures.length > 0) {
      throw new AggregateError(
        promotions.failures.map((failure) => new Error(failure)),
        "Project promotion recovery did not converge every open occurrence",
      )
    }
    // Anonymous creation residue is reclamation, not authority: a backend that
    // died mid-creation whose user never creates another anonymous Project
    // would otherwise keep that directory forever, because `create` is the
    // only other trigger. It reports rather than throws — a directory this
    // sweep cannot remove must not stop the listener from binding.
    const creations = await ImplicitProject.convergeCreations()
    if (creations.reclaimed.length > 0) {
      log.info("anonymous project creation recovery completed", { reclaimed: creations.reclaimed.length })
    }
    for (const failure of creations.failures) {
      log.error("anonymous project creation occurrence could not be settled", { detail: failure })
    }
    const observeProcessOccurrence = cachedRuntimeProcessOccurrenceObserver()
    const requestRecovery = await ProcessSupervisor.recoverOrphanedWindowsRequests({
      currentOccurrenceID: occurrence.occurrenceID,
      observeProcessOccurrence,
    })
    reportUnreconciledArtifacts("windows supervisor request", requestRecovery)
    const workspaceRecovery = await recoverOrphanedIsolatedCheckWorkspaces({
      currentOccurrenceID: occurrence.occurrenceID,
      observeProcessOccurrence,
    })
    reportUnreconciledArtifacts("isolated check-workspace", workspaceRecovery)
    const sessionDeletionRecovery = await recoverSessionDeletionCleanup(observeProcessOccurrence)
    reportUnreconciledFailures("session deletion cleanup", sessionDeletionRecovery.unreconciled)
    const deletionRecovery = await recoverProjectDeletionCleanup(observeProcessOccurrence)
    reportUnreconciledFailures("project deletion cleanup", deletionRecovery.unreconciled)
    const fenceRecovery = recoverProjectMaintenanceFences(observeProcessOccurrence, {
      preserveOperationIDs: new Set(deletionRecovery.retainedOperationIDs),
    })
    reportUnreconciledFailures("project maintenance fence", fenceRecovery.unreconciled)
    const workspaceLifecycles = await Workspace.recoverOpenLifecycles(observeProcessOccurrence)
    if (workspaceLifecycles.recovered > 0) {
      log.info("Workspace lifecycle recovery completed", { recovered: workspaceLifecycles.recovered })
    }
    reportUnreconciledFailures("Workspace lifecycle", workspaceLifecycles.failures)
    const reclaimedGlobalMemory = GlobalUserMemory.reclaimDeadLease(observeProcessOccurrence)
    if (reclaimedGlobalMemory.reclaimed) {
      log.info("reclaimed dead global memory organizer lease on startup", reclaimedGlobalMemory)
    }
    const reclaimedProjectMemory = ProjectMemory.reclaimDeadOrganizerLeases(observeProcessOccurrence)
    if (reclaimedProjectMemory.reclaimed.length > 0) {
      log.info("reclaimed dead project memory organizer leases on startup", {
        projects: reclaimedProjectMemory.reclaimed,
      })
    }
    Server.initializeGlobalAutomation()
    return { occurrence, organizeGlobalMemoryOnStart: reclaimedGlobalMemory.reclaimed && reclaimedGlobalMemory.hasChanges }
  } catch (preparationError) {
    try {
      const terminated = await Server.settleCurrentProcessExecution("Runtime preparation failed before listener bind", {
        disposeInstances: input.disposeInstances,
      })
      await Server.releaseRuntimeHandoff(terminated.releaseHandoff)
    } catch (cleanupError) {
      throw new AggregateError([preparationError, cleanupError], "Runtime preparation and cleanup failed")
    }
    throw preparationError
  }
}

export async function listenWithRecoveredServerRuntime(input: {
  options: Server.ListenOptions
  onStartupProgress?: (progress: ServerStartupProgress) => void
  recover(): Promise<void>
  disposeInstances(): Promise<void>
}): Promise<{
  server: ReturnType<typeof Server.listenPrepared>
  occurrence: RuntimeProcessOccurrenceInfo
  recovery: Promise<void>
}> {
  const prepared = await prepareServerRuntimeForListener(input)
  let server: ReturnType<typeof Server.listenPrepared>
  try {
    server = Server.listenPrepared(input.options, input.disposeInstances)
  } catch (listenerError) {
    if (!(listenerError instanceof Server.ListenerStartupError)) throw listenerError
    try {
      await listenerError.settled
    } catch (cleanupError) {
      throw new AggregateError([listenerError, cleanupError], "Listener bind and runtime cleanup failed")
    }
    throw listenerError
  }
  let recovery: Promise<void>
  try {
    // Durable claims isolate pollers from the one-shot recovery pass. Start the
    // global retry owner before any Project can hold that pass in a model Turn.
    SchedulerMessageDeliveryService.initGlobal()
    recovery = Promise.resolve().then(async () => {
      if (prepared.organizeGlobalMemoryOnStart) {
        void GlobalUserMemory.organize({ automatic: true }).catch((error) => {
          log.warn("startup global memory organizer retry deferred", {
            error: error instanceof Error ? error.message : String(error),
          })
        })
      }
      await input.recover()
    })
  } catch (initializationError) {
    try {
      await server.stop(true)
    } catch (cleanupError) {
      throw new AggregateError(
        [initializationError, cleanupError],
        "Post-bind runtime initialization and listener cleanup failed",
      )
    }
    throw initializationError
  }
  return {
    server,
    ...prepared,
    recovery,
  }
}

/** Require application recovery for callers that cannot operate partially.
 * A rejected recovery never leaks the listener that was published first. */
export async function requireRecoveredServerRuntime<
  T extends { server: ReturnType<typeof Server.listenPrepared>; recovery: Promise<void> },
>(runtime: T): Promise<T> {
  try {
    await runtime.recovery
    return runtime
  } catch (error) {
    try {
      await runtime.server.stop(true)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Application recovery and listener cleanup failed")
    }
    throw error
  }
}

/** Settle runtime owners before joining application recovery.
 * Long recovery work is itself owned by Session/Task/Instance settlement; the
 * cancellation request inside Server settlement is what lets that work end. */
export async function settleRecoveringServerRuntime(input: {
  reason: string
  recovery: Promise<void>
  disposeInstances(): Promise<void>
  onRuntimeCancellationRequested?: () => void
}) {
  const terminated = await Server.settleCurrentProcessExecution(input.reason, {
    disposeInstances: input.disposeInstances,
    onRuntimeCancellationRequested: input.onRuntimeCancellationRequested,
  })
  await input.recovery.catch(() => undefined)
  return terminated
}
