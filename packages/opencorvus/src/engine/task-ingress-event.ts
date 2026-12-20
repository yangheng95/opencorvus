import { MissionAcceptanceGapIntegrityError, readTaskAcceptanceLedgerArtifact } from "@/mission/acceptance-ledger"
import { readMissionAcceptanceExtensionRequest, readMissionAcceptanceExtensionOutcome } from "@/mission/acceptance-extension"
import { ZodError } from "zod"
import { OrchestratorEventSchema, type OrchestratorEvent } from "./orchestrator-event"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Message } from "@/session/message"
import { MessageTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { MissionTaskResumeReceiptIntegrityError, readMissionTaskResumeReceipt } from "@/mission/acceptance-resume-receipt"
import { requireMissionTaskLineageAuthority } from "./cross-task-artifact-import"
import { TaskRootMessageProvenance } from "@/protocol/task-root-message-schema"
import { EngineArtifactTable, EngineTaskRootIngressTable, EngineTaskTable } from "./engine.sql"
import { TaskRootIngressIntegrityError } from "./task-root-ingress-integrity"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { resolveDispatchOccurrenceAuthority } from "./dispatch-lineage"

export function eventForIngress(ingress: typeof EngineTaskRootIngressTable.$inferSelect): OrchestratorEvent {
  if (ingress.source === "inline") return OrchestratorEventSchema.parse(ingress.inline_payload)
  if (ingress.source === "task") {
    const task = Database.use((db) =>
      db
        .select({ id: EngineTaskTable.id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, ingress.source_id))
        .get(),
    )
    if (!task || task.id !== ingress.task_id)
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root ingress ${ingress.id} references missing Task creation ${ingress.source_id}`,
      )
    return OrchestratorEventSchema.parse({ taskCreation: { taskID: task.id } })
  }
  if (ingress.source === "engine_artifact") {
    const artifact = Database.use((db) =>
      db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, ingress.source_id)).get(),
    )
    if (!artifact || artifact.task_id !== ingress.task_id)
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root ingress ${ingress.id} references invalid Engine Artifact ${ingress.source_id}`,
      )
    if (artifact.kind === "agent_coordination_request")
      return OrchestratorEventSchema.parse({ coordinationRequest: { requestID: artifact.id } })
    if (artifact.kind === "task-infrastructure-error") {
      const payload = artifact.payload as {
        operation?: string
        reason?: string
        errorName?: string
        sessionID?: string
        context?: { dispatchID?: string }
      }
      const dispatchID = payload.context?.dispatchID
      if (!payload.operation || !payload.reason || !dispatchID)
        return OrchestratorEventSchema.parse({ processRecovery: { recoveryFactID: artifact.id } })
      return OrchestratorEventSchema.parse({
        dispatchInfrastructureFailure: {
          infrastructureFactID: artifact.id,
          outcome: DispatchOutcome.infrastructureFailure({
            operation: payload.operation,
            message: payload.reason,
            errorName: payload.errorName,
            sessionID: payload.sessionID,
            recoveryAuthority: resolveDispatchOccurrenceAuthority({ taskID: ingress.task_id, dispatchID }),
            infrastructureError: {
              source: "engine_artifact",
              artifact_id: artifact.id,
              catalog_revision: artifact.catalog_revision,
              expected_sha256: artifact.payload_sha256,
            },
          }),
        },
      })
    }
    return OrchestratorEventSchema.parse({ processRecovery: { recoveryFactID: artifact.id } })
  }
  if (ingress.source === "protocol_event") {
    const event = Database.use((db) =>
      db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.id, ingress.source_id)).get(),
    )
    if (!event)
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root ingress ${ingress.id} references missing Protocol Event ${ingress.source_id}`,
      )
    if (event.type === "agent.execution.lifecycle") {
      const payload = event.payload as Record<string, unknown>
      const sessionID = event.session_id
      const inputMessageID = typeof payload.inputMessageID === "string" ? payload.inputMessageID : undefined
      if (!sessionID || !inputMessageID) {
        throw new TaskRootIngressIntegrityError(
          ingress.id,
          `Agent lifecycle Protocol Event ${event.id} has no exact Session/input Message authority`,
        )
      }
      const descriptor = WorkerTurnDescriptor.findForMessageAuthority({ sessionID, inputMessageID })
      const dispatchID = descriptor?.payload.dispatchTurn?.current_dispatch_id
      if (!descriptor || descriptor.payload.lifecycle.taskID !== ingress.task_id || !dispatchID) {
        throw new TaskRootIngressIntegrityError(
          ingress.id,
          `Agent lifecycle Protocol Event ${event.id} has no exact Worker Turn dispatch authority`,
        )
      }
      return OrchestratorEventSchema.parse({
        note: `Agent lifecycle ${event.id}`,
        agentLifecycleDelivery: { eventID: event.id, sessionID, dispatchID },
      })
    }
    return OrchestratorEventSchema.parse({ note: `Protocol occurrence ${event.id}` })
  }
  return eventForTaskRootMessage(ingress)
}

export function eventForTaskRootMessage(ingress: typeof EngineTaskRootIngressTable.$inferSelect): OrchestratorEvent {
  const row = Database.use((db) =>
    db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
      .from(MessageTable)
      .where(eq(MessageTable.id, ingress.source_id))
      .get(),
  )
  if (!row)
    throw new TaskRootIngressIntegrityError(
      ingress.id,
      `Task-root ingress ${ingress.id} references missing Message ${ingress.source_id}`,
    )
  const parsedMessage = Message.Info.safeParse({ ...row.data, id: row.id, sessionID: row.sessionID })
  if (!parsedMessage.success)
    throw new TaskRootIngressIntegrityError(ingress.id, `Task-root Message ${row.id} is malformed`)
  const message = parsedMessage.data
  if (message.role !== "user")
    throw new TaskRootIngressIntegrityError(
      ingress.id,
      `Task-root ingress ${ingress.id} source Message is not participant-authored input`,
    )
  const parsedProvenance = TaskRootMessageProvenance.safeParse(message.extra?.task_root_message)
  if (!parsedProvenance.success)
    throw new TaskRootIngressIntegrityError(
      ingress.id,
      `Task-root ingress ${ingress.id} source Message ${message.id} has no well-formed Task-root provenance`,
    )
  const provenance = parsedProvenance.data
  if (provenance.kind === "mission" && provenance.source === "mission.acceptance_extension") {
    try {
      const recorded = Database.use((db) =>
        readMissionAcceptanceExtensionRequest(db, ingress.task_id, { ingressID: ingress.id }),
      )
      if (!recorded)
        throw new MissionAcceptanceGapIntegrityError(
          ingress.task_id,
          "Mission extension Message has no durable request",
        )
      const request = recorded.request
      const task = requireMissionTaskLineageAuthority({
        sourceTaskID: ingress.task_id,
        projectID: Instance.project.id,
        importer: { missionID: request.mission_id, sessionID: request.mission_session_id },
      })
      if (
        provenance.taskID !== ingress.task_id ||
        message.author !== "mission" ||
        message.sessionID !== task.session_id ||
        request.message_id !== message.id
      )
        throw new MissionAcceptanceGapIntegrityError(
          ingress.task_id,
          "Mission extension request and Message occurrence differ",
        )
      const application = Database.use((db) => readMissionAcceptanceExtensionOutcome(db, ingress.task_id, ingress.id))
      if (application && application.outcome.request_artifact_id !== recorded.artifactID)
        throw new MissionAcceptanceGapIntegrityError(
          ingress.task_id,
          "Extension application refers to a different request",
        )
      if (application?.outcome.result.kind === "applied") {
        const ledger = readTaskAcceptanceLedgerArtifact(ingress.task_id, application.outcome.result.ledger_artifact_id)
        if (
          ledger.revision.previous_revision_artifact_id !== request.expected_ledger_artifact_id ||
          canonicalJSONValue(ledger.revision.gap) !== canonicalJSONValue(request.acceptance_gap)
        )
          throw new MissionAcceptanceGapIntegrityError(
            ingress.task_id,
            "Extension application does not identify the exact ledger",
          )
        return OrchestratorEventSchema.parse({
          missionAcceptanceExtension: {
            missionID: request.mission_id,
            missionSessionID: request.mission_session_id,
            messageID: message.id,
            panelMessageID: request.panel_message_id,
            toolCallID: request.tool_call_id,
            toolPartID: request.tool_part_id,
            reviewedTaskObservation: request.acceptance_gap.reviewed_task_observation,
            acceptanceLedgerRevisionArtifactID: ledger.artifactID,
            acceptanceGap: ledger.revision.gap,
          },
        })
      }
    } catch (error) {
      if (!(error instanceof MissionAcceptanceGapIntegrityError) && !(error instanceof ZodError)) throw error
      throw new TaskRootIngressIntegrityError(ingress.id, error.message)
    }
  }
  if (provenance.kind === "mission" && provenance.source === "mission.acceptance_resume") {
    let recorded: ReturnType<typeof readMissionTaskResumeReceipt>
    try {
      recorded = readMissionTaskResumeReceipt(ingress.task_id, { ingressID: ingress.id })
    } catch (error) {
      if (!(error instanceof MissionTaskResumeReceiptIntegrityError)) throw error
      throw new TaskRootIngressIntegrityError(ingress.id, error.message)
    }
    if (!recorded)
      throw new TaskRootIngressIntegrityError(ingress.id, "Mission resume Message has no exact durable receipt")
    const receipt = recorded.receipt
    let ledger: ReturnType<typeof readTaskAcceptanceLedgerArtifact>
    try {
      ledger = readTaskAcceptanceLedgerArtifact(ingress.task_id, receipt.acceptance_ledger_revision_artifact_id)
    } catch (error) {
      if (!(error instanceof MissionAcceptanceGapIntegrityError) && !(error instanceof ZodError)) throw error
      throw new TaskRootIngressIntegrityError(ingress.id, error.message)
    }
    const task = requireMissionTaskLineageAuthority({
      sourceTaskID: ingress.task_id,
      projectID: Instance.project.id,
      importer: { missionID: receipt.mission_id, sessionID: receipt.mission_session_id },
    })
    if (
      provenance.taskID !== ingress.task_id ||
      message.author !== "mission" ||
      message.sessionID !== task.session_id ||
      receipt.message_id !== message.id ||
      receipt.wake_id !== message.id ||
      canonicalJSONValue(ledger.revision.gap) !== canonicalJSONValue(receipt.acceptance_gap) ||
      canonicalJSONValue(receipt.prior_task_observation) !==
        canonicalJSONValue(receipt.acceptance_gap.reviewed_task_observation)
    ) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        "Mission resume receipt, Message and acceptance ledger do not identify the same occurrence",
      )
    }
    return OrchestratorEventSchema.parse({
      missionAcceptanceResume: {
        missionID: receipt.mission_id,
        missionSessionID: receipt.mission_session_id,
        messageID: receipt.message_id,
        panelMessageID: receipt.panel_message_id,
        toolCallID: receipt.tool_call_id,
        toolPartID: receipt.tool_part_id,
        reviewedTaskObservation: receipt.prior_task_observation,
        acceptanceLedgerRevisionArtifactID: receipt.acceptance_ledger_revision_artifact_id,
        acceptanceGap: ledger.revision.gap,
      },
    })
  }
  return OrchestratorEventSchema.parse({
    note: `Task-root Message ${message.id}`,
    rootMessage: {
      messageID: message.id,
      kind: provenance.kind,
      ...(provenance.schedulerDelivery ? { schedulerDelivery: provenance.schedulerDelivery } : {}),
    },
  })
}
