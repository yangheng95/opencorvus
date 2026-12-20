import { bindMissionClosingChildTaskCanceller } from "@/mission/execution-close-effects"
import { bindMissionRetentionSessionDeleter } from "@/mission/retention"
import { orchestratorState } from "@/engine/orchestrator-state"
import { EngineInteraction } from "@/engine/interaction"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { createTaskCancellationService } from "./cancellation"
import {
  getCrossTaskArtifactImportMappings,
  getTask,
  getProgress,
  getBrief,
  getBoard,
  getTaskRootIngressDebug,
  readArtifactCatalog,
  createArtifactCatalogSearchBatch,
  requireMissionArtifactSource,
  requireMissionArtifactInspectionSource,
  readMissionTaskArtifact,
  getProjectBoard,
  getGlobalTaskBoard,
  getSessionTrace,
  getTaskTrace,
  listProtocolEvents,
  listTaskInteractions,
} from "./queries"
import {
  bindTaskExecutionDirectoryInitializer,
  createTask,
  preflightTaskCreation,
  preflightGlobalTaskCreation,
} from "./creation"
import { updateGoalTitle, replaceGoalContract, deleteGoal } from "./goals"
import {
  materializeClaimedSchedulerMessageToTask,
  operatorSteerAgentSession,
  handleTaskMessage,
  deliverContinuousGoalMessage,
  getTaskOperatorModelContext,
} from "./messages"
import { replyInteraction, rejectInteraction, replyUserInteraction, rejectUserInteraction } from "./interactions"
import { extendMissionTaskAcceptance, resumeMissionTask } from "./mission"
import { createTaskRetentionService } from "./retention"
import { updateTaskChecks, updateTaskBudget, updateTaskTitle, setTaskPinned } from "./metadata"

export {
  TaskEmptyMessageError,
  ExternalChildTaskLineageError,
  TaskArtifactDeletionCommittedError,
  SessionDeleteResult,
  SessionDeletionInProgressError,
  MissionTaskResumeLifecycleConflictError,
  MissionTaskResumeEvidenceError,
  TaskBoundSessionDeletionError,
  type TaskCancellationSettlementOptions,
  type CancelTaskOptions,
  type DestructiveTaskOptions,
} from "./contracts"
export { CANCEL_PROMPT_SETTLE_INACTIVITY_MS, CANCEL_INGRESS_SETTLE_INACTIVITY_MS } from "./cancellation"
export { TaskExecutionDirectoryInitializerTestHooks, TaskCreationCommitTestHooks } from "./creation"
export { OperatorSteerTestHooks } from "./messages"

function init() {
  const current = orchestratorState()
  if (!current.booted) {
    EngineInteraction.subscribe()
    current.booted = true
  }
}

// Bind the lifecycle lease owner once. Explicit stops, recovery, retention
// and Mission cleanup all join the same cancellation operation for a Task.
const cancellation = createTaskCancellationService((db, input) => {
  const claim = acquireControlLeaseInTransaction(db, { target: "lifecycle", ...input })
  return claim.acquired ? claim.lease.id : undefined
})

export const EngineService = {
  ...cancellation,
  ...createTaskRetentionService(cancellation.cancelTask),
  bindTaskExecutionDirectoryInitializer,
  init,
  materializeClaimedSchedulerMessageToTask,
  createTask,
  preflightTaskCreation,
  preflightGlobalTaskCreation,
  getCrossTaskArtifactImportMappings,
  getTask,
  getProgress,
  getBrief,
  getBoard,
  getTaskRootIngressDebug,
  readArtifactCatalog,
  createArtifactCatalogSearchBatch,
  requireMissionArtifactSource,
  requireMissionArtifactInspectionSource,
  readMissionTaskArtifact,
  getProjectBoard,
  getGlobalTaskBoard,
  getSessionTrace,
  getTaskTrace,
  listProtocolEvents,
  listTaskInteractions,
  updateTaskChecks,
  updateGoalTitle,
  replaceGoalContract,
  deleteGoal,
  updateTaskBudget,
  updateTaskTitle,
  setTaskPinned,
  operatorSteerAgentSession,
  replyInteraction,
  rejectInteraction,
  replyUserInteraction,
  rejectUserInteraction,
  extendMissionTaskAcceptance,
  resumeMissionTask,
  handleTaskMessage,
  deliverContinuousGoalMessage,
  getTaskOperatorModelContext,
}

bindMissionClosingChildTaskCanceller((taskID, origin) => EngineService.cancelTask(taskID, { origin }))
bindMissionRetentionSessionDeleter(async (sessionID, input) => {
  await EngineService.deleteSession(sessionID, input)
  return true
})
