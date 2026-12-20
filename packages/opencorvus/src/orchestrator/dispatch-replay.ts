import { isDeepStrictEqual } from "node:util"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { bindAgentCoordinationRedispatchSuccessorInTransaction } from "@/engine/agent-coordination"
import { commitDispatchLineageSession, releaseDispatchAdmission, type DispatchAdmissionOwner } from "@/engine/dispatch-lineage"
import type { DispatchLineageRow } from "@/engine/dispatch-lineage-facts"
import { findDispatchSettlementByDispatchID } from "@/engine/dispatch-settlement"
import z from "zod"
import { DispatchOutcome, DispatchOutcomeSchema } from "@/agent/dispatch-outcome"

export function waitForDispatchClaimChange(signal: AbortSignal | undefined, milliseconds: number): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const aborted = () => {
      if (timer) clearTimeout(timer)
      reject(signal?.reason ?? new DOMException("Dispatch claim wait aborted", "AbortError"))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted)
      resolve()
    }, milliseconds)
    signal?.addEventListener("abort", aborted, { once: true })
  })
}

/**
 * Resolve one immutable write-ahead dispatch claim into a truthful replay.
 * A lineage alone is not acceptance: only its exact durable worker Turn or a
 * final settlement may complete the parent Tool occurrence.
 */
export function resolveDispatchReplay(lineage: DispatchLineageRow, admission?: DispatchAdmissionOwner) {
  const settlement = findDispatchSettlementByDispatchID({ taskID: lineage.taskID, dispatchID: lineage.dispatchID })
  let replayOutcome: z.infer<typeof DispatchOutcomeSchema>
  if (settlement) {
    if (admission && !releaseDispatchAdmission(admission)) {
      throw new Error(`Dispatch terminal replay could not consume admission ${admission.leaseID}`)
    }
    replayOutcome = settlement.payload.outcome
  } else {
    const sessionID = lineage.payload.child_session_id
    const descriptor = WorkerTurnDescriptor.findForDispatch({ sessionID, dispatchID: lineage.dispatchID })
    if (!descriptor) return
    if (!descriptor.payload.dispatchTurn) {
      throw new Error(`Dispatch ${lineage.dispatchID} durable Turn descriptor has no dispatch authority`)
    }
    commitAcceptedDispatchLineage(lineage, admission)
    replayOutcome = DispatchOutcome.accepted({ sessionID, dispatchLineageID: lineage.artifactID })
  }
  return { replayOutcome, adapterInput: Object.freeze({ ...lineage.payload.adapter_input }) }
}

export function commitAcceptedDispatchLineage(lineage: DispatchLineageRow, admission?: DispatchAdmissionOwner): void {
  const actionID = lineage.payload.coordination_action_id
  const expectedResult = actionID
    ? {
        dispatch_lineage_id: lineage.artifactID,
        dispatch_id: lineage.dispatchID,
        dispatch_agent_id: lineage.payload.target_agent_id,
        dispatch_session_id: lineage.payload.child_session_id,
        work_scope: lineage.payload.work_scope,
        dispatch_bound: true,
        awaiting_explicit_dispatch: false,
      }
    : undefined
  let bound: ReturnType<typeof bindAgentCoordinationRedispatchSuccessorInTransaction> | undefined
  commitDispatchLineageSession(
    lineage,
    admission,
    actionID && expectedResult
      ? (db) => {
          bound = bindAgentCoordinationRedispatchSuccessorInTransaction(db, {
            taskID: lineage.taskID,
            actionID,
            dispatchID: lineage.dispatchID,
            childSessionID: lineage.payload.child_session_id,
            targetAgentID: lineage.payload.target_agent_id,
            bindSuccessor: () => expectedResult,
            summary: `Completed explicit redispatch with immutable lineage for session ${lineage.payload.child_session_id}`,
          })
        }
      : undefined,
  )
  if (!actionID || !expectedResult) return
  if (!bound) throw new Error(`dispatch_agent coordination action ${actionID} was not settled`)
  const { redispatch_binding: _binding, ...settledResult } = bound.action.payload.result ?? {}
  if (!isDeepStrictEqual(settledResult, expectedResult)) {
    throw new Error(
      `dispatch_agent coordination action ${actionID} bound another redispatch successor: ` +
        `expected=${JSON.stringify(expectedResult)} actual=${JSON.stringify(settledResult)}`,
    )
  }
}
