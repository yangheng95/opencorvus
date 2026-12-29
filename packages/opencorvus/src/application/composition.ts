import "./project-composition"
import { scheduleExecution, missionExecution, sessionExecution, inboxExecution, projectExecution } from "./execution"
import { installDefaultControlPlaneToolLoaders } from "@/tool/control-plane-tool-composition"

// Install before exposing any command, project lease, or recovery driver.
// Loading an operation must not itself start a project or select a profile.
installDefaultControlPlaneToolLoaders()

projectExecution.install({
  initialize: async () => (await import("@/project/initialization")).InstanceBootstrap,
  cleanup: async () => (await import("@/project/initialization")).initializeProjectCleanupControl(),
})

inboxExecution.install({
  runner: async () => (await import("@/session/inbox-runner")).SessionInboxRunner,
})

sessionExecution.install({
  validateMounts: async (input) =>
    (await import("@/expert-squad/prompt-profile-resolver")).PromptProfileResolver.assertSkillMountConfig(input),
  listLiveRootSessionSkillMounts: async (projectID) =>
    (await import("@/session/session-config")).listLiveRootSessionSkillMounts(projectID),
  reconcileSessionSkillMountsInProject: async (input) =>
    (await import("@/session/session-config")).reconcileSessionSkillMountsInProject(input),
  archiveGoal: async () => (await import("@/continuous-goal/store")).pauseContinuousGoalForArchive,
  prompt: async () => (await import("@/session/prompt/execution")).SessionPrompt,
  terminalize: async (...args) =>
    (await import("@/session/interrupted-assistant-recovery")).terminalizeRecoveredIncompleteAssistant(...args),
  harness: async () => (await import("@/session/harness-driver")).SessionHarnessDriver,
  resumeWake: async () => (await import("@/session/wake")).SessionWake.resumePersistedWakeWithReceipt,
  resumeShell: async (input) => (await import("@/session/loop")).SessionLoop.loop(input),
  resumePermission: async (request, options) =>
    (await import("@/session/loop")).SessionLoop.resumePermissionContinuation(request, options),
  resumeQuestion: async (request, terminal, options) =>
    (await import("@/session/loop")).SessionLoop.resumeQuestionContinuation(request, terminal, options),
  reconcileSubagentSettlement: async (input) =>
    (await import("@/session/background-wakeup")).BackgroundWakeup.reconcileSubagentSettlement(input),
  listUnreconciledSettledBackgroundSubagents: async (projectID) =>
    (await import("@/session/background-wakeup")).BackgroundWakeup.listUnreconciledSettledBackgroundSubagents(projectID),
  reconcileProjectSettledBackgroundSubagents: async (projectID) =>
    (await import("@/session/background-wakeup")).BackgroundWakeup.reconcileProjectSettledBackgroundSubagents(projectID),
})

missionExecution.install({
  cancelChild: async (taskID, origin) => (await import("@/task-api")).EngineService.cancelTask(taskID, { origin }),
  deleteSession: async (...args) => (await import("@/task-api")).EngineService.deleteSession(...args),
  recover: async (...args) => (await import("@/mission/process-recovery")).recoverMissionProcessSession(...args),
  dispatch: async (...args) => (await import("@/mission/dispatch")).dispatchMissionDraft(...args),
})

scheduleExecution.install({
  recover: async (...args) => (await import("@/scheduler/schedule-replay")).recoverSchedule(...args),
})
