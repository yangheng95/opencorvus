import { DispatchOutcome, type DispatchOutcome as DispatchOutcomeResult } from "@/agent/dispatch-outcome"
import { reserveDetachedDispatchPipeline } from "./detached-dispatch"

export type RunDetachedDispatch = <T>(run: () => Promise<T>) => Promise<T>

export async function detachDispatchExecution(input: {
  disposeForwarding?: () => void
  execute: () => Promise<DispatchOutcomeResult>
  runDetached: RunDetachedDispatch
  runDetachedRecovery: RunDetachedDispatch
  committedLineage: Promise<{ sessionID: string; artifactID: string }>
  deliver: (input: { sessionID: string; outcome?: DispatchOutcomeResult; executionError?: unknown }) => Promise<void>
  onDeliveryFailure: (input: {
    sessionID: string
    outcome?: DispatchOutcomeResult
    executionError?: unknown
    error: unknown
  }) => void | Promise<void>
  onPipelineOwnerCleanupFailure: (input: { sessionID: string; error: unknown }) => void | Promise<void>
}): Promise<DispatchOutcomeResult> {
  // Until the Project actually invokes execute, the admission scope owns
  // abort forwarding. A committed lineage may win the race before that.
  let commitPipelineReservation: ReturnType<typeof reserveDetachedDispatchPipeline>
  try {
    commitPipelineReservation = reserveDetachedDispatchPipeline()
  } catch (error) {
    input.disposeForwarding?.()
    throw error
  }
  const execution = Promise.resolve()
    .then(() => input.runDetached(input.execute))
    .finally(input.disposeForwarding)
  let first:
    | { kind: "completed"; outcome: DispatchOutcomeResult }
    | { kind: "accepted"; lineage: { sessionID: string; artifactID: string } }
  try {
    first = await Promise.race([
      execution.then((outcome) => ({ kind: "completed" as const, outcome })),
      input.committedLineage.then((lineage) => ({ kind: "accepted" as const, lineage })),
    ])
  } catch (error) {
    commitPipelineReservation({
      pipeline: execution.then(
        () => undefined,
        () => undefined,
      ),
    })
    throw error
  }
  if (first.kind === "completed") {
    commitPipelineReservation({ pipeline: Promise.resolve() })
    return first.outcome
  }
  const supervisedPipeline = (async () => {
    const deliveryInput = await execution.then(
      (outcome) => ({ sessionID: first.lineage.sessionID, outcome }),
      (executionError) => ({ sessionID: first.lineage.sessionID, executionError }),
    )
    const deliverWithRecovery = async () => {
      try {
        await input.deliver(deliveryInput)
      } catch (error) {
        await input.onDeliveryFailure({ ...deliveryInput, error })
      }
    }
    const publishOwnerCleanupFailure = async (ownerError: unknown) => {
      await input.runDetachedRecovery(async () => {
        await input.onPipelineOwnerCleanupFailure({ sessionID: first.lineage.sessionID, error: ownerError })
      })
    }
    for (let ownerAttempt = 1; ownerAttempt <= 2; ownerAttempt += 1) {
      let callbackCompleted = false
      try {
        await input.runDetached(async () => {
          await deliverWithRecovery()
          callbackCompleted = true
        })
        return
      } catch (ownerError) {
        if (!callbackCompleted && ownerAttempt < 2) continue
        if (callbackCompleted) {
          await publishOwnerCleanupFailure(ownerError)
          return
        }
        let recoveryCompleted = false
        try {
          await input.runDetachedRecovery(async () => {
            await deliverWithRecovery()
            recoveryCompleted = true
          })
          return
        } catch (recoveryError) {
          if (recoveryCompleted) {
            await publishOwnerCleanupFailure(recoveryError)
            return
          }
          throw new AggregateError(
            [ownerError, recoveryError],
            `Detached dispatch ${first.lineage.sessionID} exhausted delivery owners`,
          )
        }
      }
    }
  })()
  commitPipelineReservation({
    pipeline: supervisedPipeline,
    dispatchLineageID: first.lineage.artifactID,
  })
  return DispatchOutcome.accepted({
    sessionID: first.lineage.sessionID,
    dispatchLineageID: first.lineage.artifactID,
  })
}
