import { type AutomationRow } from "../automation-projection"
import { execute } from "./execute"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { fail } from "./failure"

export function executeWithRuntimeSettlement(
  job: AutomationRow,
  owner: string,
  now: number,
  executeFire: typeof execute = execute,
  lifecycleSignal?: AbortSignal,
  capacityRelease?: () => void,
  recordedFailure?: () => string,
): Promise<string> {
  const reservation = RuntimeExecutionSettlement.reserve(
    "scheduler_automation_fire",
    `automation-fire:${job.id}:${job.pending_fire_id ?? job.next_run}`,
  )
  const signal = lifecycleSignal ? AbortSignal.any([reservation.signal, lifecycleSignal]) : reservation.signal
  const operation = executeFire(job, owner, now, signal, capacityRelease).catch(async (error) => {
    let settled = false
    try {
      settled = await fail(job, owner, error, now)
    } catch (persistence) {
      throw new AggregateError([error, persistence], "Automation execution and failure settlement failed", {
        cause: error,
      })
    }
    if (settled && recordedFailure) return recordedFailure()
    throw error
  })
  reservation.settleWith(operation)
  return operation
}
