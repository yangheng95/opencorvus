import { Plugin } from "../plugin"
import { File } from "../file"
import { Instance } from "./instance"
import { Log } from "@/util/log"
import { Truncate } from "../tool/truncation"
import { Config } from "@/config/config"
import { ProjectOpenLifecycle } from "./open-lifecycle"
import { installDefaultControlPlaneToolLoaders } from "@/tool/control-plane-tool-composition"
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
  const profile = resolveRuntimeProfile()
  Log.Default.info("bootstrapping", { directory: Instance.directory, runtimeProfile: profile.id })
  installDefaultControlPlaneToolLoaders()
  const lifecycleContext = {
    directory: Instance.directory,
    worktree: Instance.worktree,
    projectID: Instance.project.id,
  }
  await ProjectOpenLifecycle.stage("plugin.init", lifecycleContext, () => Plugin.init())
  const extensionHost = await Plugin.extensionHost()
  await ProjectOpenLifecycle.stage("file.init", lifecycleContext, () => File.init())
  Truncate.init()

  const registerStudioSubsystem = async (
    id: string,
    enabled: boolean,
    mount: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void,
  ) => {
    if (!enabled || extensionHost.hasExtension(id)) return
    await extensionHost.register({
      id,
      kind: "subsystem",
      profiles: ["studio-full"],
      async register(ctx) {
        const handle = await mount()
        if (handle) {
          ctx.registerService(id, Object.freeze(handle))
        }
      },
    })
  }

  if (!profile.features.taskControlPlane) {
    // cli-minimal mounts only core AgentLoop, tools, SessionEventLog, Plugin/Hooks,
    // File, Truncate, durable Bus publication flush, and interrupted permission
    // attempt reconciliation — zero Studio control-plane static imports or daemons.
    const [{ Bus }, { PermissionAuthority }] = await Promise.all([
      import("../bus"),
      import("@/permission/authority"),
    ])
    Bus.resumeDurablePublications()
    await ProjectOpenLifecycle.stage("permission.reconcile-interrupted-attempts", lifecycleContext, async () => {
      PermissionAuthority.reconcileInterruptedAttempts()
    })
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
    { Bus },
    { reconcileBuildObservationCleanups },
    { EngineEventLog },
    { EngineInteraction },
    { PermissionAuthority },
    { Command },
    { Project },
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
    import("../bus"),
    import("@/engine/build-observation-cleanup"),
    import("@/engine/event-log"),
    import("@/engine/interaction"),
    import("@/permission/authority"),
    import("../command"),
    import("./project"),
  ])

  EngineService.bindTaskExecutionDirectoryInitializer(InstanceBootstrap)
  SchedulerMessageDeliveryService.bindSessionWake(SessionWake)
  SchedulerMessageDeliveryService.bindTaskDeliveryMaterializer(EngineService.materializeClaimedSchedulerMessageToTask)
  configureTaskIngressRunner(runTaskLoop)
  await registerStudioSubsystem("studio:file-watcher", profile.features.fileWatcher, async () => {
    const { FileWatcher } = await import("../file/watcher")
    await ProjectOpenLifecycle.stage("file-watcher.init", lifecycleContext, () => FileWatcher.init())
    return { subsystem: "file-watcher", FileWatcher }
  })
  await registerStudioSubsystem("studio:vcs", profile.features.vcs, async () => {
    const { Vcs } = await import("./vcs")
    await ProjectOpenLifecycle.stage("vcs.init", lifecycleContext, () => Vcs.init())
    return { subsystem: "vcs", Vcs }
  })
  await registerStudioSubsystem("studio:project-gc", profile.features.backgroundGC, async () => {
    // ProjectGC removes only orphan snapshot/session-diff caches. User-owned
    // Project rows and their Task runtime trees require explicit destruction.
    const { ProjectGC } = await import("./gc")
    ProjectGC.init()
    return { subsystem: "project-gc", ProjectGC }
  })
  const taskArtifactRecovery = await ProjectOpenLifecycle.stage(
    "task-artifact.recover-unreferenced",
    lifecycleContext,
    () =>
      recoverTaskArtifactsDuringBootstrap({
        projectID: Instance.project.id,
        projectDirectory: Instance.directory,
      }),
  )
  if (taskArtifactRecovery.status === "corrupt") {
    Log.Default.error("task artifact corruption isolated during project open", {
      ...lifecycleContext,
      ...taskArtifactRecovery.error,
    })
  }
  await registerStudioSubsystem("studio:worktree-gc", profile.features.backgroundGC, async () => {
    // Periodic sweep of unbound Task dispatch worktrees proven clean, old, and free of
    // in-transit commits.
    const { WorktreeGC } = await import("../worktree/gc")
    WorktreeGC.init()
    return { subsystem: "worktree-gc", WorktreeGC }
  })
  await registerStudioSubsystem("studio:schedulers", profile.features.schedulers, async () => {
    const [{ AutomationService }, { EventService }] = await Promise.all([
      import("../scheduler/automation-service"),
      import("../scheduler/event-service"),
    ])
    AutomationService.init()
    EventService.init({ sessionWake: SessionWake })
    return { subsystem: "schedulers", AutomationService, EventService }
  })
  await registerStudioSubsystem("studio:continuous-goals", profile.features.continuousGoals, async () => {
    const { initializeContinuousGoals } = await import("@/continuous-goal/controller")
    initializeContinuousGoals()
    return { subsystem: "continuous-goals" }
  })
  await registerStudioSubsystem("studio:memory-organizer", profile.features.memoryOrganizer, async () => {
    const { ProjectMemoryOrganizer } = await import("@/memory/project-memory-organizer")
    ProjectMemoryOrganizer.init()
    return { subsystem: "memory-organizer", ProjectMemoryOrganizer }
  })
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
  Bus.resumeDurablePublications()
  await ProjectOpenLifecycle.stage("build-observation.reconcile-cleanup", lifecycleContext, () =>
    reconcileBuildObservationCleanups({ projectID: Instance.project.id }),
  )
  await ProjectOpenLifecycle.stage("engine-task.reconcile-pending-cancellations", lifecycleContext, async () => {
    await EngineService.reconcilePendingTaskCancellations()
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
  // The terminal profile and the managed channel runtime are optional
  // subsystems: each protects a real invariant by refusing to start on bad
  // config, but neither is required to open a Project. Letting either failure
  // propagate would mean an uninstalled shell or a broken channel adapter
  // makes the whole Project permanently unopenable.
  await registerStudioSubsystem("studio:terminal-profile", profile.features.terminalProfile, async () => {
    const { TerminalProfile } = await import("@/system-terminal/profile")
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
    return { subsystem: "terminal-profile", TerminalProfile }
  })
  await registerStudioSubsystem("studio:channel-supervisor", profile.features.channelSupervisor, async () => {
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
  })
  Bus.subscribe(Command.Event.Executed, async (payload) => {
    if (payload.properties.name === Command.Default.INIT) {
      await Project.setInitialized(Instance.project.id)
    }
  })
}, validateInstanceConversationCapabilities)
