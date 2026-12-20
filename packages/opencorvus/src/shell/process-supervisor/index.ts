import { disposeLiveProcessesForTask, mandatoryTaskIDs } from "./registry"
import { taskLeaseOperations } from "./task-leases"
export {
  spawnHostShell,
  spawnHostShellGated,
  spawnHostCommand,
  setFactoryForTest,
  setCommandFactoryForTest,
} from "./spawn"
export { spawnTaskShell, spawnTaskShellGated, spawnTaskCommand } from "./task-spawn"

export const { withTaskCancellationBarrier, acquireRuntimeMandatorySettlementGate, withTaskCheckpointLease } =
  taskLeaseOperations({ disposeLiveProcessesForTask, mandatoryTaskIDs })
export {
  type DetachedCommandContext,
  type NativeTransferReceipt,
  type OwnershipRelease,
  type TaskCancellationRole,
  type WindowsSandboxProfile,
  type SpawnOptions,
  type CommandSpawnOptions,
  type TaskProcessIdentity,
  type ShellStartAdmission,
  type Handle,
  TERMINATION_CLEANUP_TIMEOUT_MS,
  TERMINATION_EXIT_TIMEOUT_MS,
} from "./contracts"
export {
  ProcessOwnershipConflictError,
  ProcessOwnershipTransferredError,
  ProcessOwnershipUncertainError,
  DetachedCommandAvailabilityError,
  combineFailures,
  WindowsOrphanRequestArtifactUnknownError,
  summarizeCommandForDiagnostic,
} from "./errors"
export {
  awaitWithTimeout,
  terminateAndWaitForExit,
  disposeAndWaitForExit,
  requestDisposeAndWaitForPhysicalExit,
} from "./settlement"
export { createDetachedCommandContext, assertDetachedCommandAvailable } from "./windows-transfer"
export { type WindowsOrphanRequestRecoveryResult, recoverOrphanedWindowsRequests } from "./windows-recovery"
export { setWindowsOutputObserverForTest, setWindowsRequestObserverForTest } from "./windows-spawn"
export { disposeLiveProcessesUnder, metricsSnapshot, taskMetricsSnapshot } from "./registry"
export { terminateProcessTree, terminateOwnedChildProcessTree } from "./posix-tree"
