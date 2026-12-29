import {
  projectLifecycle,
  configEffects,
  deploymentHealth,
  extensionExecution,
  rolloutResources,
  stageFactories,
} from "./execution"

// Standalone compaction prepares project resources and validates configuration
// without starting a conversation or a task control driver.
projectLifecycle.install({
  recoverPermissions: async () => {
    const permissions = await (await import("@/permission/authority-execution")).resumeApprovedContinuations()
    const questions = await (await import("@/question")).Question.recoverStandaloneQuestions()
    return {
      resumed: permissions.resumed + questions.resumed,
      live: permissions.live + questions.live,
      retired: permissions.retired,
      retryable: permissions.retryable + questions.retryable,
    }
  },
  disposeScheduler: async () => (await import("@/scheduler")).Scheduler.disposeGlobal(),
  recoverSkill: async (entry) => (await import("@/skill/publication-recovery")).convergeSkillReplacement(entry),
  discover: async (...args) => (await import("@/expert-squad/registry")).ExpertSquadRegistry.discoverAvailable(...args),
  sweep: async (...args) => (await import("@/storage/attachment-store")).AttachmentStore.sweep(...args),
  recoverResets: async (input) => (await import("@/worktree/reset-recovery")).recoverAbandonedResets(input),
})

configEffects.install({
  validateModels: async (...args) => (await import("@/config/model-reference-validation")).validateConfigModelReferences(...args),
  reconcilePlugins: async config => (await import("@/plugin/host/state-and-services")).reconcilePlugins(config),
  agents: async () => (await import("@/agent/native-agent-registry-lifecycle")).NativeAgentRegistryLifecycle,
  validate: async (input) => (await import("@/config/candidate-validation")).validateConfigCandidate(input),
  provider: async () => (await import("@/provider/provider")).Provider,
})

deploymentHealth.install({
  record: async (input) => (await import("@/rsi/runtime-health")).RsiRuntimeHealth.record(input),
})

extensionExecution.install({
  host: async () => (await import("@/plugin")).Plugin.extensionHost(),
  microTools: async () => (await import("@/rsi/micro-tool-provider")).RsiGenomeMicroToolExtension,
})

rolloutResources.install({
  outputLocation: async () => (await import("@/project/task-runtime-root")).sessionToolOutputLocation,
  artifacts: () => import("@/interactive-artifact/persist"),
  attachments: async () => (await import("@/storage/attachment-store")).AttachmentStore,
  readVerified: async (input) =>
    (await import("@/storage/attachment-store")).AttachmentStore.readVerifiedReference(input),
})

stageFactories.install({
  requirementsRegisterDecision: async () =>
    (await import("@/requirements/output-tools")).materializeRequirementsRegisterDecisionTool,
  buildMergeBack: async () => (await import("@/build/merge-back-tool")).materializeBuildMergeBackTool,
  integrityRunCommand: async () => (await import("@/integrity/acceptance-tools")).materializeIntegrityRunCommandTool,
  visualQaProblemDomRegion: async () =>
    (await import("@/visual-qa/output-tools")).materializeVisualQaProblemDomRegionTool,
  frontendCaptureVisualEvidence: async () =>
    (await import("@/frontend-design/output-tools")).materializeFrontendCaptureVisualEvidenceTool,
})
