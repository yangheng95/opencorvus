import { Global } from "../global"
import { Plugin } from "../plugin"
import { Instance, runInstanceBackgroundWork } from "./instance"
import { Log } from "@/util/log"
import { Truncate } from "../tool/truncation"
import { Config } from "@/config/config"
import { joinAll } from "@/util/queue"
import { ProjectOpenLifecycle } from "./open-lifecycle"
import { markConversationCapabilityTransactionalInit } from "@/conversation/capability-transaction"
import { resolveRuntimeProfile } from "@/runtime/extension-host"

async function validateInstanceConversationCapabilities() {
  const lifecycleContext = {
    directory: Instance.directory,
    worktree: Instance.worktree,
    projectID: Instance.project.id,
  }
  await ProjectOpenLifecycle.stage("config.validate", lifecycleContext, async () => {
    const { validateConfigCandidate } = await import("@/config/candidate-validation")
    await validateConfigCandidate({
      config: await Config.get(),
      root: "config",
      projectDirectory: Instance.project.worktree,
      projectOwnedCapabilities: true,
      allowExternallyRemovedSkills: true,
      allowBrokenActiveProfile: true,
    })
  })
}

async function reconcileRequestedTaskCancellation(taskID: string): Promise<void> {
  const { EngineService } = await import("@/task-api")
  await EngineService.reconcilePendingTaskCancellation(taskID)
}

/** Existing cleanup drivers retain accepted stop intents without admitting model work. */
export async function initializeProjectCleanupControl(): Promise<void> {
  const [{ configureTaskCancellationReconciler, reconcileTaskControlPlane }, { initializeMissionProjectReconciliation }] =
    await Promise.all([
      import("@/engine/task-root-ingress-delivery"),
      import("@/engine/host-recovery"),
    ])
  configureTaskCancellationReconciler(reconcileRequestedTaskCancellation)
  initializeMissionProjectReconciliation()
  await reconcileTaskControlPlane()
}

export const InstanceBootstrap = markConversationCapabilityTransactionalInit(async function InstanceBootstrap() {
  await Global.bootstrap()
  const profile = resolveRuntimeProfile()
  const { configureDelivery } = await import("../bus/bus-delivery-phases")
  const { recoverReadyDeliveryOwners } = await import("../bus/bus-durable-runtime")
  configureDelivery({ ...profile.features, taskControlPlane: false, schedulers: false, memoryOrganizer: false })
  Log.Default.info("bootstrapping", { directory: Instance.directory, runtimeProfile: profile.id })
  const lifecycleContext = {
    directory: Instance.directory,
    worktree: Instance.worktree,
    projectID: Instance.project.id,
  }
  await ProjectOpenLifecycle.stage("plugin.init", lifecycleContext, () => Plugin.init())
  const extensionHost = await Plugin.extensionHost()
  Truncate.init()

  const registerStudioSubsystem = async (
    id: string,
    featureKey: keyof typeof profile.features,
    mount: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void,
  ) => {
    if (!profile.features[featureKey] || extensionHost.hasExtension(id)) return
    await extensionHost.register({
      id,
      kind: "subsystem",
      requiredFeatures: [featureKey],
      async register(ctx) {
        const handle = await mount()
        if (handle) {
          ctx.registerService(id, Object.freeze(handle))
        }
      },
    })
  }

  const mountIndependentWorkspaceSubsystems = async () => {
    await joinAll([
      registerStudioSubsystem("studio:file-watcher", "fileWatcher", async () => {
        const { FileWatcher } = await import("../file/watcher")
        await ProjectOpenLifecycle.stage("file-watcher.init", lifecycleContext, () => FileWatcher.init())
        return { subsystem: "file-watcher", FileWatcher }
      }),
      registerStudioSubsystem("studio:vcs", "vcs", async () => {
        const { Vcs } = await import("./vcs")
        await ProjectOpenLifecycle.stage("vcs.init", lifecycleContext, () => Vcs.init())
        return { subsystem: "vcs", Vcs }
      }),
      registerStudioSubsystem("studio:project-gc", "backgroundGC", async () => {
        // ProjectGC removes only orphan snapshot/session-diff caches. User-owned
        // Project rows and their Task runtime trees require explicit destruction.
        const { ProjectGC } = await import("./gc")
        ProjectGC.init()
        return { subsystem: "project-gc", ProjectGC }
      }),
    ])
  }

  const mountIndependentPostGcSubsystems = async () => {
    await joinAll([
      registerStudioSubsystem("studio:worktree-gc", "backgroundGC", async () => {
        // Periodic sweep of unbound Task dispatch worktrees proven clean, old, and free of
        // in-transit commits.
        const { WorktreeGC } = await import("../worktree/gc")
        WorktreeGC.init()
        return { subsystem: "worktree-gc", WorktreeGC }
      }),
      registerStudioSubsystem("studio:memory-organizer", "memoryOrganizer", async () => {
        const [{ ProjectMemoryOrganizer }, { CrossSessionMemoryCoordinator }, { GatewayRsiDaemon }] = await Promise.all([
          import("@/memory/project-memory-organizer"),
          import("@/memory/cross-session-coordinator"),
          import("@/rsi/gateway-daemon"),
        ])
        ProjectMemoryOrganizer.init()
        CrossSessionMemoryCoordinator.init()
        GatewayRsiDaemon.ensureStarted()
        return { subsystem: "memory-organizer", ProjectMemoryOrganizer, CrossSessionMemoryCoordinator, GatewayRsiDaemon }
      }),
    ])
  }

  const mountIndependentEdgeSubsystems = async () => {
    // The terminal profile and the managed channel runtime are optional
    // subsystems: each protects a real invariant by refusing to start on bad
    // config, but neither is required to open a Project. Letting either failure
    // propagate would mean an uninstalled shell or a broken channel adapter
    // makes the whole Project permanently unopenable.
    await joinAll([
      registerStudioSubsystem("studio:terminal-profile", "terminalProfile", async () => {
        const { TerminalProfile } = await import("@/system-terminal/profile")
        const [{ ProjectRuntimePaths }, { Filesystem }] = await Promise.all([
          import("./runtime-paths"),
          import("@/util/filesystem"),
        ])
        const managedWorktree =
          Instance.project.worktree !== "/" &&
          ProjectRuntimePaths.isManagedWorktreePath(
            Filesystem.resolve(Instance.project.worktree),
            Filesystem.resolve(Instance.directory),
          )
        if (!managedWorktree) {
          await ProjectOpenLifecycle.stage("terminal-profile.ensure-default", lifecycleContext, async () => {
            try {
              await TerminalProfile.ensureProjectDefaultProfile()
            } catch (error) {
              // A host without a resolvable shell is an explicit degraded terminal
              // outcome. Config commit or runtime-settlement failures are not: they
              // must fail this stage so Instance rollback remains the one cleanup
              // authority instead of reporting a partially committed stage complete.
              if (!(error instanceof TerminalProfile.ConfigError)) throw error
              Log.Default.warn("default terminal profile unavailable; Project opens without one", {
                ...lifecycleContext,
                error: error.message,
              })
            }
          })
        }
        return { subsystem: "terminal-profile", TerminalProfile }
      }),
      registerStudioSubsystem("studio:channel-supervisor", "channelSupervisor", async () => {
        const { ChannelSupervisor } = await import("@/channel/supervisor")
        await ProjectOpenLifecycle.stage("channel-supervisor.sync", lifecycleContext, async () => {
          try {
            await ChannelSupervisor.sync(await Config.get())
          } catch (error) {
            Log.Default.error("managed channel runtime sync failed; Project opens without it", {
              ...lifecycleContext,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        })
        return { subsystem: "channel-supervisor", ChannelSupervisor }
      }),
    ])
  }

  if (!profile.features.taskControlPlane) {
    // Non-Task-Control-Plane profiles (e.g. `cli-minimal` and custom profiles
    // composed from it) skip Task/Engine/Orchestrator control-plane imports
    // while still honoring independent feature flags (`fileWatcher`, `vcs`,
    // `backgroundGC`, `memoryOrganizer`, `terminalProfile`, `channelSupervisor`).
    await mountIndependentWorkspaceSubsystems()
    await mountIndependentPostGcSubsystems()
    const PermissionAuthority = await import("@/permission/authority-execution")
    await recoverReadyDeliveryOwners(profile.features)
    await ProjectOpenLifecycle.stage("permission.reconcile-interrupted-attempts", lifecycleContext, async () => {
      PermissionAuthority.reconcileInterruptedAttempts()
    })
    await mountIndependentEdgeSubsystems()
    return
  }

  const [
    { EngineService },
    { SchedulerMessageDeliveryService },
    { SessionWake },
    { configureTaskIngressRunner },
    { runTaskLoop },
    { recoverTaskArtifactsDuringBootstrap },
    { ensureTaskMessageProtocolBridge },
    { ensureSessionProtocolBridge },
    { ensureMissionCallerReceiptBridge },
    { reconcileBuildObservationCleanups },
    { EngineEventLog },
    { EngineInteraction },
    PermissionAuthority,
  ] = await Promise.all([
    import("@/task-api"),
    import("@/protocol/scheduler-message"),
    import("@/session/wake"),
    import("@/engine/task-root-ingress-delivery"),
    import("@/orchestrator/loop"),
    import("@/task-artifact/recovery"),
    import("@/orchestrator/protocol/message-bridge"),
    import("@/protocol/session-mirror"),
    import("@/mission/caller-receipt"),
    import("@/engine/build-observation-cleanup"),
    import("@/engine/event-log"),
    import("@/engine/interaction"),
    import("@/permission/authority-execution"),
  ])

  EngineService.bindTaskExecutionDirectoryInitializer(InstanceBootstrap)
  SchedulerMessageDeliveryService.bindSessionWake(SessionWake)
  SchedulerMessageDeliveryService.bindTaskDeliveryMaterializer(EngineService.materializeClaimedSchedulerMessageToTask)
  configureTaskIngressRunner(runTaskLoop)
  await mountIndependentWorkspaceSubsystems()
  // Maintenance owns a serving lease after the exclusive initialization turn.
  // Exact consumers always verify their own bytes. Publication and reclamation
  // serialize on the same per-Task lease, independent of the Skill catalog.
  void runInstanceBackgroundWork("task-artifact.recover-unreferenced", async signal => {
    const report = await ProjectOpenLifecycle.stage("task-artifact.recover-unreferenced", lifecycleContext, () =>
      recoverTaskArtifactsDuringBootstrap({
        projectID: Instance.project.id, projectDirectory: Instance.directory, signal,
      }),
    )
    if (report.status !== "completed") {
      for (const failure of report.failures) {
        Log.Default.error("task artifact recovery failed during project open", { ...lifecycleContext, ...failure })
      }
    }
  })
  await mountIndependentPostGcSubsystems()
  await joinAll([
    registerStudioSubsystem("studio:schedulers", "schedulers", async () => {
      const [{ AutomationService }, { EventService }] = await Promise.all([
        import("../scheduler/automation-service"),
        import("../scheduler/event-service"),
      ])
      AutomationService.init()
      EventService.init({ sessionWake: SessionWake })
      return { subsystem: "schedulers", AutomationService, EventService }
    }),
    registerStudioSubsystem("studio:continuous-goals", "continuousGoals", async () => {
      const { initializeContinuousGoals } = await import("@/continuous-goal/controller")
      initializeContinuousGoals()
      return { subsystem: "continuous-goals" }
    }),
  ])
  // Durable subscribers must exist before any persisted outbox occurrence is
  // resumed. In particular, message.moved is the single source/target
  // projection fact; draining it before its durable bridge registers would
  // permanently discard the only live-replay recovery occurrence.
  ensureTaskMessageProtocolBridge()
  ensureSessionProtocolBridge()
  ensureMissionCallerReceiptBridge()
  // Interaction subscribers own the Question/Permission → Interaction
  // locator materialization and therefore must be registered before replay.
  EngineService.init()
  await recoverReadyDeliveryOwners(profile.features)
  await ProjectOpenLifecycle.stage("build-observation.reconcile-cleanup", lifecycleContext, () =>
    reconcileBuildObservationCleanups({ projectID: Instance.project.id }),
  )
  // Reconcile pending Task cancellations outside the exclusive Project open
  // turn: cancellation cleanup enters the primary worktree under an independent
  // identity and would deadlock waiting on this initialization turn if awaited
  // synchronously here. `runInstanceBackgroundWork` runs after initialization
  // releases its exclusive turn and is automatically cancelled during teardown.
  // The durable task.stop.requested fence remains active until task.stop.settled commits.
  void runInstanceBackgroundWork("engine-task.reconcile-pending-cancellations", async (signal) => {
    signal.throwIfAborted()
    await ProjectOpenLifecycle.stage("engine-task.reconcile-pending-cancellations", lifecycleContext, () =>
      EngineService.reconcilePendingTaskCancellations(),
    )
  })
  EngineEventLog.init()
  await ProjectOpenLifecycle.stage("engine-interaction.reconcile-recovered-waiters", lifecycleContext, () =>
    EngineInteraction.reconcileRecoveredPendingWaiters({
      projectID: Instance.project.id,
      timeResolved: Date.now(),
    }),
  )
  await ProjectOpenLifecycle.stage("permission.reconcile-interrupted-attempts", lifecycleContext, async () => {
    PermissionAuthority.reconcileInterruptedAttempts()
  })
  // Install recovery discovery during open. Every admitted scan later owns a
  // separate serving lease for its full duration; a recovered Turn therefore
  // cannot delay initialization or outlive the Project context it reads.
  await ProjectOpenLifecycle.stage("task-control.reconcile", lifecycleContext, () =>
    initializeProjectCleanupControl(),
  )
  await mountIndependentEdgeSubsystems()
}, validateInstanceConversationCapabilities)
