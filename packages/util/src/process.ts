import {
  type ProcessSpawner,
  type ProcessFacadeOptions,
  type ProcessFacade,
  type ResolvedProcessFacadeOptions,
} from "./process/contracts.js"
import { PROCESS_SETTLEMENT_TIMEOUT_MS, processSettlementDeadline } from "./process/defaults.js"
import { newOccurrenceID } from "./process/shared.js"
import { spawnWithAdmissionControls, failAfterHandleCleanup, admissionError } from "./process/admission.js"
import { controlledHandle } from "./process/controls.js"
import { runProcess } from "./process/run.js"
export { PROCESS_SETTLEMENT_TIMEOUT_MS, processSettlementDeadline } from "./process/defaults.js"
export {
  type ProcessOwnership,
  type ProcessStdio,
  type ProcessTerminalReason,
  type ProcessCommand,
  type ProcessEnvironment,
  type ProcessByteSource,
  type ProcessByteSink,
  type ProcessSpawnRequest,
  type ProcessTerminalReceipt,
  type ProcessSpawnedHandle,
  type ProcessHandle,
  type ProcessRunRequest,
  type ProcessRunResult,
  type ProcessSpawnerRequest,
  type ProcessSpawner,
  type ProcessFacade,
  type ProcessFacadeOptions,
} from "./process/contracts.js"
export {
  ProcessAbortedError,
  ProcessDeadlineExceededError,
  ProcessSettlementUncertainError,
  ProcessOutputObserverError,
  ProcessExecutionError,
  ProcessInactivityTimeoutError,
  ProcessOutputLimitError,
  ProcessRunFailedError,
} from "./process/errors.js"

export function createProcessFacade(
  spawner: ProcessSpawner,
  options: ProcessFacadeOptions = { settlementTimeoutMs: PROCESS_SETTLEMENT_TIMEOUT_MS },
): ProcessFacade {
  const timeoutMs = options.settlementTimeoutMs ?? PROCESS_SETTLEMENT_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new Error("Process settlement budget must be a positive safe integer")
  const facade: ProcessFacade = {
    async spawn(request) {
      const occurrenceID = request.occurrenceID?.trim() || newOccurrenceID()
      let deadlineAt: number | undefined
      const resolvedOptions: ResolvedProcessFacadeOptions = {
        settlementTimeoutMs: timeoutMs,
        settlementDeadline: () => deadlineAt ??= processSettlementDeadline(timeoutMs),
      }
      const boundRequest = { ...request, occurrenceID }
      const { raw, controls } = await spawnWithAdmissionControls(spawner, boundRequest, resolvedOptions)
      if (raw.occurrenceID !== occurrenceID) {
        controls.release()
        return await failAfterHandleCleanup(
          raw,
          new Error("Process spawner returned a different occurrence identity"),
          "Process occurrence validation and cleanup failed",
          resolvedOptions,
        )
      }
      const lateControl = admissionError(boundRequest)
      if (lateControl) {
        controls.release()
        return await failAfterHandleCleanup(
          raw,
          lateControl,
          "Process admission control and cleanup failed",
          resolvedOptions,
        )
      }
      return controlledHandle(raw, controls, resolvedOptions)
    },
    run(request) {
      return runProcess(facade, request)
    },
  }
  return facade
}
