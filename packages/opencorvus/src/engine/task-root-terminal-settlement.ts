import { Identifier } from "@/id/id"
import { ProtocolStore } from "@/protocol/store"
import { Message } from "@/session/message"
import { MessageTable } from "@/session/session.sql"
import { Database, and, eq } from "@/storage/db"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import {
  findDispatchSettlementByDispatchID,
  settleDispatchOrReturnExisting, type DispatchSettlementRow
} from "./dispatch-settlement"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { recordTaskInfrastructureErrorInTransaction } from "./persist"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { resolveDispatchOccurrenceAuthority } from "./dispatch-lineage"

export function requireTerminalLifecycleFinalMessageAuthority(input: {
  lifecycleID: string
  dispatchID: string
  sessionID: string
  inputMessageID: string
  finalMessageID: string
}): string {
  const final = Database.use((db) =>
    db
      .select({ id: MessageTable.id, data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, input.finalMessageID), eq(MessageTable.session_id, input.sessionID)))
      .get(),
  )
  if (!final) {
    throw new Error(
      `Terminal lifecycle ${input.lifecycleID} final Message ${input.finalMessageID} ` +
        `is not the completed reply for dispatch ${input.dispatchID}`,
    )
  }
  const parsedFinal = Message.Assistant.safeParse({ ...final.data, id: final.id, sessionID: input.sessionID })
  if (
    !parsedFinal.success ||
    parsedFinal.data.time.completed === undefined ||
    !parsedFinal.data.finish ||
    !Message.acceptsInputMessage(parsedFinal.data, input.inputMessageID)
  ) {
    throw new Error(
      `Terminal lifecycle ${input.lifecycleID} final Message ${input.finalMessageID} ` +
        `is not the completed reply for dispatch ${input.dispatchID}`,
    )
  }
  return input.finalMessageID
}

export function settleTerminalAgentLifecycleFailure(input: {
  taskID: string
  dispatchID: string
  sessionID: string
  lineageArtifactID: string
  descriptor: WorkerTurnDescriptor.Info
  lifecycle: NonNullable<ReturnType<typeof ProtocolStore.latestSessionOccurrenceEvent>>
  lifecycleStatus: {
    type: "terminal"
    reason: "error" | "aborted"
    error?: string
    final_message_id?: string
  }
}): DispatchSettlementRow {
  return Database.immediateTransaction((db) => {
    const existing = findDispatchSettlementByDispatchID({ taskID: input.taskID, dispatchID: input.dispatchID })
    if (existing) return existing
    const operation = "recover-terminal-agent-lifecycle"
    const errorName = input.lifecycleStatus.reason === "aborted" ? "AgentExecutionAbortedError" : "AgentExecutionError"
    const message =
      input.lifecycleStatus.error ??
      `Worker Session ${input.sessionID} ended with lifecycle reason ${input.lifecycleStatus.reason}`
    const finalMessageID = input.lifecycleStatus.final_message_id
      ? requireTerminalLifecycleFinalMessageAuthority({
          lifecycleID: input.lifecycle.id,
          dispatchID: input.dispatchID,
          sessionID: input.sessionID,
          inputMessageID: input.descriptor.payload.messageAuthority.user_message_id,
          finalMessageID: input.lifecycleStatus.final_message_id,
        })
      : undefined
    const infrastructureFactID = recordTaskInfrastructureErrorInTransaction(db, {
      id: Identifier.deterministic(
        "artifact",
        `terminal-agent-lifecycle-failure-v1\0${input.taskID}\0${input.dispatchID}\0${input.lifecycle.id}`,
      ),
      taskID: input.taskID,
      component: "dispatch-agent",
      operation,
      reason: message,
      errorName,
      sessionID: input.sessionID,
      context: {
        dispatchID: input.dispatchID,
        dispatchLineageID: input.lineageArtifactID,
        lifecycleEventID: input.lifecycle.id,
        lifecycleReason: input.lifecycleStatus.reason,
        inputMessageID: input.descriptor.payload.messageAuthority.user_message_id,
      },
      now: input.lifecycle.time.emitted,
    })
    const outcome = DispatchOutcome.infrastructureFailure({
      operation,
      message,
      errorName,
      sessionID: input.sessionID,
      ...(finalMessageID ? { finalMessageID } : {}),
      recoveryAuthority: resolveDispatchOccurrenceAuthority({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
      }),
      infrastructureError: exactEngineArtifactLocator({
        taskID: input.taskID,
        artifactID: infrastructureFactID,
      }),
      workerTurn: WorkerTurnDescriptor.settlementEvidence(input.descriptor),
      failureIssues: [
        {
          code: input.lifecycleStatus.reason,
          path: ["agent_execution_lifecycle", "status"],
          message,
        },
      ],
    })
    return settleDispatchOrReturnExisting({
      taskID: input.taskID,
      dispatchID: input.dispatchID,
      outcome,
      now: input.lifecycle.time.emitted,
    })
  })
}
