// Each consumer imports only its typed boundary. Installation is synchronous
// and single-assignment. The concrete operations may load their domain lazily.
function executionBinding<T extends object>(domain: string) {
  let binding: Readonly<T> | undefined
  return {
    install(operations: T) {
      if (binding) throw new Error("Duplicate execution composition for " + domain)
      binding = Object.freeze(operations)
    },
    get(): Readonly<T> {
      if (!binding) throw new Error("Missing application composition for " + domain)
      return binding
    },
  }
}

export const projectLifecycle = executionBinding<{
  recoverPermissions: typeof import("@/permission/authority-execution").resumeApprovedContinuations
  disposeScheduler: typeof import("@/scheduler").Scheduler.disposeGlobal
  recoverSkill: typeof import("@/skill/publication-recovery").convergeSkillReplacement
  discover: typeof import("@/expert-squad/registry").ExpertSquadRegistry.discoverAvailable
  sweep: typeof import("@/storage/attachment-store").AttachmentStore.sweep
  recoverResets: typeof import("@/worktree/reset-recovery").recoverAbandonedResets
}>("projectLifecycle")

export const projectExecution = executionBinding<{
  initialize: () => Promise<typeof import("@/project/initialization").InstanceBootstrap>
  cleanup: typeof import("@/project/initialization").initializeProjectCleanupControl
}>("projectExecution")

export const configEffects = executionBinding<{
  reconcilePlugins: typeof import("@/plugin/host/state-and-services").reconcilePlugins
  agents: () => Promise<
    Pick<typeof import("@/agent/native-agent-registry-lifecycle").NativeAgentRegistryLifecycle, "reset" | "resetAll">
  >
  validateModels: typeof import("@/config/model-reference-validation").validateConfigModelReferences
  validate: typeof import("@/config/candidate-validation").validateConfigCandidate
  provider: () => Promise<Pick<typeof import("@/provider/provider").Provider, "reset" | "resetAll">>
}>("configEffects")

export const inboxExecution = executionBinding<{
  runner: () => Promise<
    Pick<typeof import("@/session/inbox-runner").SessionInboxRunner, "wakeReleased" | "enqueueAndWake">
  >
}>("inboxExecution")

export const sessionExecution = executionBinding<{
  validateMounts: typeof import("@/expert-squad/prompt-profile-resolver").PromptProfileResolver.assertSkillMountConfig
  listLiveRootSessionSkillMounts: (
    projectID?: string,
  ) => Promise<ReturnType<typeof import("@/session/session-config").listLiveRootSessionSkillMounts>>
  reconcileSessionSkillMountsInProject: typeof import("@/session/session-config").reconcileSessionSkillMountsInProject
  archiveGoal: () => Promise<typeof import("@/continuous-goal/store").pauseContinuousGoalForArchive>
  prompt: () => Promise<
    Pick<
      typeof import("@/session/prompt/execution").SessionPrompt,
      | "messageOwner"
      | "hasGeneration"
      | "cancel"
      | "prompt"
      | "PromptInput"
      | "withPromptOwnerCapture"
      | "capturePromptOwner"
      | "waitForOwnedFinish"
      | "continuePersistedPrompt"
    >
  >
  terminalize: typeof import("@/session/interrupted-assistant-recovery").terminalizeRecoveredIncompleteAssistant
  harness: () => Promise<typeof import("@/session/harness-driver").SessionHarnessDriver>
  resumeWake: () => Promise<typeof import("@/session/wake").SessionWake.resumePersistedWakeWithReceipt>
  resumeShell: (input: { sessionID: string; resume_existing: true }) => Promise<unknown>
  resumePermission: typeof import("@/session/loop").SessionLoop.resumePermissionContinuation
  resumeQuestion: typeof import("@/session/loop").SessionLoop.resumeQuestionContinuation
  reconcileSubagentSettlement: (input: { childSessionID: string }) => Promise<void>
  listUnreconciledSettledBackgroundSubagents: (
    projectID?: string,
  ) => Promise<Array<{ projectID: string; directory: string; childSessionID: string }>>
  reconcileProjectSettledBackgroundSubagents: (projectID: string) => Promise<void>
}>("sessionExecution")

export const deploymentHealth = executionBinding<{
  record: typeof import("@/rsi/runtime-health").RsiRuntimeHealth.record
}>("deploymentHealth")

export const extensionExecution = executionBinding<{
  host: typeof import("@/plugin").Plugin.extensionHost
  microTools: () => Promise<typeof import("@/rsi/micro-tool-provider").RsiGenomeMicroToolExtension>
}>("extensionExecution")

export const missionExecution = executionBinding<{
  cancelChild: (taskID: string, origin: import("@/engine/cancellation-origin").TaskCancellationOrigin) => Promise<boolean>
  deleteSession: typeof import("@/task-api").EngineService.deleteSession
  recover: typeof import("@/mission/process-recovery").recoverMissionProcessSession
  dispatch: typeof import("@/mission/dispatch").dispatchMissionDraft
}>("missionExecution")

export const rolloutResources = executionBinding<{
  outputLocation: () => Promise<typeof import("@/project/task-runtime-root").sessionToolOutputLocation>
  artifacts: () => Promise<
    Pick<
      typeof import("@/interactive-artifact/persist"),
      "interactiveArtifactAttachments" | "validateInteractiveArtifact"
    >
  >
  attachments: () => Promise<
    Pick<
      typeof import("@/storage/attachment-store").AttachmentStore,
      | "nameFromAbsolutePath"
      | "ROUTE_PREFIX"
      | "readVerifiedReference"
      | "resolveAbsolute"
      | "prepareContent"
      | "describe"
      | "write"
      | "restoreSnapshot"
    >
  >
  readVerified: typeof import("@/storage/attachment-store").AttachmentStore.readVerifiedReference
}>("rolloutResources")

export const scheduleExecution = executionBinding<{
  recover: typeof import("@/scheduler/schedule-replay").recoverSchedule
}>("scheduleExecution")

export const stageFactories = executionBinding<{
  requirementsRegisterDecision: () => Promise<
    typeof import("@/requirements/output-tools").materializeRequirementsRegisterDecisionTool
  >
  buildMergeBack: () => Promise<typeof import("@/build/merge-back-tool").materializeBuildMergeBackTool>
  integrityRunCommand: () => Promise<typeof import("@/integrity/acceptance-tools").materializeIntegrityRunCommandTool>
  visualQaProblemDomRegion: () => Promise<
    typeof import("@/visual-qa/output-tools").materializeVisualQaProblemDomRegionTool
  >
  frontendCaptureVisualEvidence: () => Promise<
    typeof import("@/frontend-design/output-tools").materializeFrontendCaptureVisualEvidenceTool
  >
}>("stageFactories")
