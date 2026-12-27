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
  type WindowsSandboxProfile,
  type SpawnOptions,
  type CommandSpawnOptions,
  type TaskProcessIdentity,
  type Handle,
  TERMINATION_CLEANUP_TIMEOUT_MS,
  TERMINATION_EXIT_TIMEOUT_MS,
} from "./contracts"
export {
  ProcessOwnershipTransferredError,
  DetachedCommandAvailabilityError,
  combineFailures,
  summarizeCommandForDiagnostic,
} from "./errors"
export {
  awaitWithTimeout,
  terminateAndWaitForExit,
  disposeAndWaitForExit,
  requestDisposeAndWaitForPhysicalExit,
} from "./settlement"
export { createDetachedCommandContext, assertDetachedCommandAvailable } from "./windows-transfer"
export { recoverOrphanedWindowsRequests } from "./windows-recovery"
export { setWindowsOutputObserverForTest, setWindowsRequestObserverForTest } from "./windows-spawn"
export { disposeLiveProcessesUnder, metricsSnapshot, taskMetricsSnapshot } from "./registry"
