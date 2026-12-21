import {
  ProjectedWorkerBindingSchema,
  sameProjectedWorkerBinding,
  type ProjectedWorkerBinding,
} from "@/agent/projected-worker-binding"
import type z from "zod"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { sameSelectedWorkflowBinding } from "./workflow-binding"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { Identifier } from "@/id/id"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { and, eq, sql } from "@/storage/db"
import { Database } from "@/storage/db"
import { EngineArtifactTable, EngineTaskTable, type EngineArtifactKind } from "./engine.sql"
import { insertEngineArtifact } from "./artifact"
import { findDispatchLineageBySession } from "./dispatch-lineage"
import { persistCoordinationIngressInTransaction } from "./task-root-ingress-delivery"
import { assertTaskEvidenceLocators } from "./evidence-locator"
import type { AgentCoordinationDecision } from "./agent-coordination-decision"
import { currentTaskIngressEpochInTransaction, isTaskStoppingInTransaction } from "./task-stop-fence"
import {
  AgentCoordinationActionFactSchema,
  AgentCoordinationActionOutcomeFactSchema,
  AgentCoordinationRequestFactSchema,
  AgentCoordinationWorkerToolInputSchema,
  AgentCoordinationResponseFactSchema,
  type AgentCoordinationRequestFact,
} from "./agent-coordination-facts"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { ToolPartRequestTable } from "@/session/session.sql"
import { AgentCoordinationFrontierConflictError, OperatorSteerRequestConflictError } from "./agent-coordination-errors"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { findDispatchLineageByDispatchIDInTransaction } from "./dispatch-lineage-facts"
import { taskDeletedInTransaction } from "./store"
import { AgentCoordinationActionSupersededError } from "./agent-coordination-errors"

export type { AgentCoordinationDecision } from "./agent-coordination-decision"

export {
  AgentCoordinationRedispatchBindingSchema,
  type AgentCoordinationRedispatchBinding,
} from "./agent-coordination-redispatch"
import {
  type AgentCoordinationActionKind,
  type AgentCoordinationActionPayload,
  type AgentCoordinationRequestRow,
  type AgentCoordinationResponseRow,
  type AgentCoordinationActionRow,
  requestForInvocationInTransaction,
  operatorSteerRequestInTransaction,
  requestFactFromArtifact,
  actionFactFromArtifact,
  outcomeFactFromArtifact,
  coordinationBoundary,
  coordinationProjectionInTransaction,
  requestRowFromArtifact,
  responseRowFromArtifact,
  actionKindForDecision,
  actionRowFromArtifact,
  assertAgentCoordinationActionPayload,
} from "./coordination-projection"
import { listPendingAgentCoordinationRequests, assertCurrentAgentCoordinationActionInTransaction } from "./agent-coordination-queries"
import {
  type AgentCoordinationSeverity,
  assertRequestedDecisionIsNotRedispatchActionLiteral,
  assertReplayMatchesExistingRequest,
  assertReplayMatchesExistingOperatorSteerRequest,
  assertReplayMatchesExistingResponse,
  redispatchBindingFromExistingAction,
  deriveAgentCoordinationRedispatchBinding,
  actionErrorMessage,
} from "./agent-coordination-replay"

export {
  listPendingAgentCoordinationRequests,
  countPendingAgentCoordinationRequests,
  findAgentCoordinationRequest,
  findAgentCoordinationResponse,
  findAgentCoordinationAction,
  findAgentCoordinationActionsByIDs,
  assertCurrentAgentCoordinationActionInTransaction,
  assertActiveAgentCoordinationActionInTransaction,
} from "./agent-coordination-queries"
export { assertOperatorSteerCoordinationRequestReplay } from "./agent-coordination-replay"

export { type AgentCoordinationRequestRow, type AgentCoordinationActionRow } from "./coordination-projection"

export function agentCoordinationQuestionID(actionID: string): string {
  return Identifier.ascending("question", `que_agent_coordination_${actionID}`)
}
export function agentCoordinationQuestionAskedOccurrenceID(actionID: string): string {
  return `bus-occurrence:agent-coordination-question:${actionID}`
}
export type AgentCoordinationSessionLineageSource = "task_session_tree" | "dispatch_lineage"

interface AgentCoordinationSessionLineage {
  source: AgentCoordinationSessionLineageSource
  executionEpoch: number
  dispatchLineageID?: string
}

class AgentCoordinationLineagePendingConflictError extends Error {
  readonly taskID: string
  readonly dispatchLineageID: string
  readonly requestIDs: string[]

  constructor(input: { taskID: string; dispatchLineageID: string; requestIDs: string[] }) {
    super(
      `Dispatch lineage ${input.dispatchLineageID} already has pending coordination request(s): ${input.requestIDs.join(", ")}`,
    )
    this.name = "AgentCoordinationLineagePendingConflictError"
    this.taskID = input.taskID
    this.dispatchLineageID = input.dispatchLineageID
    this.requestIDs = input.requestIDs
  }
}

function requireTask(taskID: string): void {
  const row = Database.use((db) =>
    db.select({ id: EngineTaskTable.id }).from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
  )
  if (!row) throw new Error(`Agent coordination task not found: ${taskID}`)
}

function emitAgentCoordinationActionEventInTransaction(input: {
  taskID: string
  sessionID: string
  payload: AgentCoordinationActionPayload
  summary: string
}): void {
  EngineProtocol.emitInTransaction(
    Event.AgentCoordinationActionUpdated,
    {
      taskID: input.taskID,
      requestID: input.payload.request_id,
      responseID: input.payload.response_id,
      actionID: input.payload.action_id,
      sessionID: input.sessionID,
      action: input.payload.action,
      status: input.payload.status,
      summary: input.summary,
    },
    {
      source: "orchestrator",
      target: input.payload.target_agent,
      correlationID: input.payload.request_id,
      causationID: input.payload.action_id,
    },
  )
}

export function resolveAgentCoordinationSessionLineage(input: {
  taskID: string
  sessionID: string
}): AgentCoordinationSessionLineage {
  const owningTask = taskIDForSession(input.sessionID)
  if (owningTask && owningTask !== input.taskID) {
    throw new Error(`Agent coordination session ${input.sessionID} belongs to task ${owningTask}, not ${input.taskID}`)
  }

  const dispatchLineage = findDispatchLineageBySession({ taskID: input.taskID, sessionID: input.sessionID })

  if (dispatchLineage) {
    return {
      source: "dispatch_lineage",
      executionEpoch: dispatchLineage.payload.execution_epoch,
      dispatchLineageID: dispatchLineage.artifactID,
    }
  }
  if (owningTask === input.taskID) {
    return {
      source: "task_session_tree",
      executionEpoch: Database.use((db) => currentTaskIngressEpochInTransaction(db, input.taskID)),
    }
  }
  throw new Error(`Agent coordination session ${input.sessionID} is not owned by task ${input.taskID}`)
}

export async function createAgentCoordinationRequest(input: {
  taskID: string
  sessionID: string
  agent: string
  workerBinding: ProjectedWorkerBinding
  messageID: string
  callID: string
  summary: string
  details: string
  blocking: boolean
  requestedDecision: string
  toolInput: z.input<typeof AgentCoordinationWorkerToolInputSchema>
  evidenceLocators?: EvidenceLocator[]
  severity?: AgentCoordinationSeverity
  deliverySliceSubject?: string
  now?: number
}): Promise<AgentCoordinationRequestRow> {
  requireTask(input.taskID)
  const evidenceLocators = await assertTaskEvidenceLocators({
    taskID: input.taskID,
    evidenceLocators: input.evidenceLocators ?? [],
  })
  assertRequestedDecisionIsNotRedispatchActionLiteral(input.requestedDecision)
  const severity = input.severity ?? (input.blocking ? "blocked" : "info")
  const workerBinding = ProjectedWorkerBindingSchema.parse(input.workerBinding)
  const toolInput = AgentCoordinationWorkerToolInputSchema.parse(input.toolInput)
  if (workerBinding.identity.agentID !== input.agent) {
    throw new Error(
      `Agent coordination request agent ${input.agent} does not match worker binding ${workerBinding.identity.agentID}`,
    )
  }

  const now = input.now ?? Date.now()
  const requestID = Identifier.ascending("artifact")

  let replay: AgentCoordinationRequestRow | undefined
  let payload: AgentCoordinationRequestFact | undefined
  try {
    Database.immediateTransaction((db) => {
      replay = requestForInvocationInTransaction(db, {
        taskID: input.taskID,
        sessionID: input.sessionID,
        messageID: input.messageID,
        callID: input.callID,
      })
      if (replay) {
        assertReplayMatchesExistingRequest({
          existing: replay,
          callID: input.callID,
          agent: input.agent,
          workerBinding,
          toolInput,
          summary: input.summary,
          details: input.details,
          blocking: input.blocking,
          requestedDecision: input.requestedDecision,
          evidenceLocators,
          severity,
          deliverySliceSubject: input.deliverySliceSubject,
        })
        return
      }

      const descriptor = WorkerTurnDescriptor.getInDatabase(db, {
        id: workerBinding.workerTurnDescriptorID,
        sessionID: input.sessionID,
      })
      if (!descriptor) {
        throw new Error(
          `Worker coordination handoff ${input.sessionID} requires exact descriptor ${workerBinding.workerTurnDescriptorID}`,
        )
      }
      const descriptorBinding = ProjectedWorkerBindingSchema.parse({
        identity: descriptor.payload.identity,
        expertSquadID: descriptor.payload.expertSquadID,
        workerTurnDescriptorID: descriptor.id,
        workerTurnDescriptorHash: descriptor.hash,
      })
      if (!sameProjectedWorkerBinding(workerBinding, descriptorBinding)) {
        throw new Error(`Worker coordination handoff ${input.sessionID} changed its persisted worker binding`)
      }
      const dispatchTurn = descriptor.payload.dispatchTurn
      if (!dispatchTurn) {
        throw new Error(`Worker coordination descriptor ${descriptor.id} has no dispatch Turn`)
      }
      const dispatchLineage = findDispatchLineageByDispatchIDInTransaction({
        db,
        taskID: input.taskID,
        dispatchID: dispatchTurn.current_dispatch_id,
      })
      if (
        !dispatchLineage ||
        dispatchLineage.payload.child_session_id !== input.sessionID ||
        dispatchLineage.payload.target_agent_id !== input.agent ||
        !sameSelectedWorkflowBinding(dispatchLineage.payload.workflow_binding, dispatchTurn.workflow_binding) ||
        (dispatchLineage.payload.workflow_node_id ?? null) !== (dispatchTurn.workflow_node_id ?? null) ||
        dispatchLineage.payload.workflow_occurrence_id !== dispatchTurn.workflow_occurrence_id ||
        dispatchLineage.payload.delivery_slice_revision_ids.length !== dispatchTurn.delivery_slice_revision_ids.length ||
        dispatchLineage.payload.delivery_slice_revision_ids.some(
          (revisionID, index) => revisionID !== dispatchTurn.delivery_slice_revision_ids[index],
        )
      ) {
        throw new Error(
          `Worker coordination descriptor ${descriptor.id} does not map to one exact dispatch lineage for ${input.sessionID}`,
        )
      }
      const lineage: AgentCoordinationSessionLineage = {
        source: "dispatch_lineage",
        executionEpoch: dispatchLineage.payload.execution_epoch,
        dispatchLineageID: dispatchLineage.artifactID,
      }
      const toolParts = db
        .select({ id: ToolPartRequestTable.id })
        .from(ToolPartRequestTable)
        .where(
          and(
            eq(ToolPartRequestTable.message_id, input.messageID),
            sql`json_extract(${ToolPartRequestTable.data}, '$.callID') = ${input.callID}`,
            sql`json_extract(${ToolPartRequestTable.data}, '$.tool') = 'request_orchestrator_decision'`,
          ),
        )
        .all()
      if (toolParts.length !== 1) {
        throw new Error(
          `Worker coordination request ${input.messageID}/${input.callID} requires one exact Tool Part; found ${toolParts.length}`,
        )
      }
      payload = AgentCoordinationRequestFactSchema.parse({
        request_id: requestID,
        task_id: input.taskID,
        execution_epoch: lineage.executionEpoch,
        session_id: input.sessionID,
        agent: input.agent,
        worker_binding: workerBinding,
        origin: "worker_handoff",
        message_id: input.messageID,
        tool_call_id: input.callID,
        tool_part_id: toolParts[0]!.id,
        tool_input: toolInput,
        ...(input.deliverySliceSubject ? { delivery_slice_subject: input.deliverySliceSubject } : {}),
        summary: input.summary,
        details: input.details,
        blocking: input.blocking,
        requested_decision: input.requestedDecision,
        ...(evidenceLocators.length > 0
          ? { evidence_locators: evidenceLocators }
          : {}),
        severity,
        created_at: now,
        session_lineage_source: lineage.source,
        dispatch_lineage_id: lineage.dispatchLineageID,
      })

      insertEngineArtifact(db, {
        id: requestID,
        taskID: input.taskID,
        kind: "agent_coordination_request" as EngineArtifactKind,
        label: "pending",
        payload,
        timeCreated: now,
      })
      EngineProtocol.emitInTransaction(
        Event.AgentCoordinationRequested,
        {
          taskID: input.taskID,
          requestID,
          sessionID: input.sessionID,
          agent: input.agent,
          blocking: input.blocking,
          severity,
          summary: input.summary,
        },
        {
          source: input.agent,
          target: "orchestrator",
          correlationID: requestID,
        },
      )
    })
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined
    if (code !== "SQLITE_CONSTRAINT_UNIQUE" || !payload?.dispatch_lineage_id) throw error
    const conflicts = listPendingAgentCoordinationRequests(input.taskID).filter(
      (request) => request.payload.dispatch_lineage_id === payload!.dispatch_lineage_id,
    )
    throw new AgentCoordinationLineagePendingConflictError({
      taskID: input.taskID,
      dispatchLineageID: payload.dispatch_lineage_id,
      requestIDs: conflicts.map((request) => request.payload.request_id),
    })
  }

  if (replay) return replay
  if (!payload) throw new Error(`Agent coordination request ${requestID} was not created`)
  return {
    artifactID: requestID,
    taskID: input.taskID,
    payload: { ...payload, status: "pending" },
    timeCreated: now,
    timeUpdated: now,
    createdNow: true,
  }
}

export async function createOperatorSteerCoordinationRequest(input: {
  taskID: string
  sessionID: string
  sessionKind: string
  operatorMessage: string
  deliverySliceSubject?: string
  operatorSteerID: string
  now?: number
}): Promise<AgentCoordinationRequestRow> {
  requireTask(input.taskID)
  const now = input.now ?? Date.now()
  const requestID = Identifier.schema("artifact").parse(input.operatorSteerID)
  const details = input.operatorMessage

  let replay: AgentCoordinationRequestRow | undefined
  let payload: AgentCoordinationRequestFact | undefined
  Database.immediateTransaction((db) => {
    const collision = db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, requestID)).get()
    if (collision && (collision.task_id !== input.taskID || collision.kind !== "agent_coordination_request")) {
      throw new OperatorSteerRequestConflictError({
        message: `Operator steer request ${requestID} already identifies another durable occurrence`,
        taskID: input.taskID,
        sessionID: input.sessionID,
        requestID,
        mismatches: [collision.task_id !== input.taskID ? "task_id" : "artifact_kind"],
      })
    }
    const task = db
      .select({ rootSessionID: EngineTaskTable.session_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, input.taskID))
      .get()
    if (!task?.rootSessionID) {
      throw new Error(`Operator steer task ${input.taskID} has no root Session for durable delivery`)
    }
    replay = operatorSteerRequestInTransaction(db, {
      taskID: input.taskID,
      operatorSteerID: requestID,
    })
    if (replay) {
      assertReplayMatchesExistingOperatorSteerRequest({
        existing: replay,
        taskID: input.taskID,
        sessionID: input.sessionID,
        requestID,
        operatorMessage: input.operatorMessage,
      })
      return
    }
    const target = WorkerTurnDescriptor.latestProjectedBindingForSessionInDatabase(db, {
      sessionID: input.sessionID,
      taskID: input.taskID,
      sessionKind: input.sessionKind,
    })
    if (!target) {
      throw new Error(`Operator steer session ${input.sessionID} has no persisted WorkerTurnDescriptor identity`)
    }
    const dispatchID = target.descriptor.payload.dispatchTurn?.current_dispatch_id
    if (!dispatchID) {
      throw new Error(`Operator steer descriptor ${target.descriptor.id} has no current dispatch identity`)
    }
    const lineage = findDispatchLineageByDispatchIDInTransaction({ db, taskID: input.taskID, dispatchID })
    if (
      !lineage ||
      lineage.payload.child_session_id !== input.sessionID ||
      lineage.payload.target_agent_id !== target.binding.identity.agentID
    ) {
      throw new Error(
        `Operator steer descriptor ${target.descriptor.id} does not map to one exact dispatch lineage for ${input.sessionID}`,
      )
    }
    const agent = target.binding.identity.agentID
    const summary = `Operator steer for ${agent} session ${input.sessionID}`
    payload = AgentCoordinationRequestFactSchema.parse({
      request_id: requestID,
      task_id: input.taskID,
      execution_epoch: lineage.payload.execution_epoch,
      session_id: input.sessionID,
      agent,
      worker_binding: target.binding,
      origin: "operator_steer",
      operator_steer_id: requestID,
      operator_message: input.operatorMessage,
      ...(input.deliverySliceSubject ? { delivery_slice_subject: input.deliverySliceSubject } : {}),
      summary,
      details,
      blocking: true,
      requested_decision: "operator_steer",
      severity: "blocked",
      created_at: now,
      session_lineage_source: "dispatch_lineage",
      dispatch_lineage_id: lineage.artifactID,
    })

    insertEngineArtifact(db, {
      id: requestID,
      taskID: input.taskID,
      kind: "agent_coordination_request" as EngineArtifactKind,
      label: "pending",
      payload,
      timeCreated: now,
    })
    EngineProtocol.emitInTransaction(
      Event.AgentCoordinationRequested,
      {
        taskID: input.taskID,
        requestID,
        sessionID: input.sessionID,
        agent,
        blocking: true,
        severity: "blocked",
        summary,
      },
      {
        source: "operator",
        target: "orchestrator",
        correlationID: requestID,
      },
    )
    persistCoordinationIngressInTransaction(db, {
      taskID: input.taskID,
      rootSessionID: task.rootSessionID,
      requestID,
      now,
    })
  })

  if (replay) return replay
  if (!payload) throw new Error(`Operator steer request ${requestID} was not created`)
  return {
    artifactID: requestID,
    taskID: input.taskID,
    payload: { ...payload, status: "pending" },
    timeCreated: now,
    timeUpdated: now,
    createdNow: true,
  }
}

export async function createAgentCoordinationResponse(input: {
  taskID: string
  requestID: string
  orchestratorSessionID: string
  orchestratorMessageID: string
  orchestratorToolCallID: string
  orchestratorToolPartID: string
  decision: AgentCoordinationDecision
  reason: string
  message?: string
  now?: number
}): Promise<AgentCoordinationResponseRow> {
  const now = input.now ?? Date.now()
  const responseID = Identifier.deterministic(
    "artifact",
    `agent-coordination-response.v1\0${input.taskID}\0${input.orchestratorToolPartID}`,
  )
  const actionID = Identifier.deterministic("artifact", `agent-coordination-action.v1\0${responseID}`)
  let result: AgentCoordinationResponseRow | undefined

  Database.immediateTransaction((db) => {
    const requestRow = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.requestID),
          eq(EngineArtifactTable.kind, "agent_coordination_request"),
        ),
      )
      .get()
    const request = requestRow ? requestRowFromArtifact(db, requestRow) : undefined
    if (!request) throw new Error(`Agent coordination request not found: ${input.requestID}`)
    const existingResponseRow = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, responseID),
          eq(EngineArtifactTable.kind, "agent_coordination_response"),
        ),
      )
      .get()
    if (existingResponseRow) {
      const existingResponse = responseRowFromArtifact(existingResponseRow)
      const existingActionRow = db
        .select()
        .from(EngineArtifactTable)
        .where(
          and(
            eq(EngineArtifactTable.task_id, input.taskID),
            eq(EngineArtifactTable.id, existingResponse.payload.action_id),
            eq(EngineArtifactTable.kind, "agent_coordination_action"),
          ),
        )
        .get()
      const existingAction = existingActionRow ? actionRowFromArtifact(db, existingActionRow) : undefined
      if (!existingAction) throw new Error(`Agent coordination response ${responseID} has no exact action plan`)
      assertReplayMatchesExistingResponse({
        existingResponse,
        existingAction,
        requestID: input.requestID,
        taskID: input.taskID,
        orchestratorSessionID: input.orchestratorSessionID,
        orchestratorMessageID: input.orchestratorMessageID,
        orchestratorToolCallID: input.orchestratorToolCallID,
        orchestratorToolPartID: input.orchestratorToolPartID,
        decision: input.decision,
        reason: input.reason,
        ...(input.message ? { message: input.message } : {}),
        ...(input.decision === "redispatch"
          ? { redispatchBinding: redispatchBindingFromExistingAction({ request, existingAction }) }
          : {}),
      })
      if (existingAction.payload.status === "superseded") {
        assertCurrentAgentCoordinationActionInTransaction(db, {
          taskID: input.taskID,
          actionID: existingAction.payload.action_id,
          executionEpoch: existingAction.payload.execution_epoch,
          action: existingAction.payload.action,
        })
        throw new Error(`Superseded agent coordination action ${existingAction.payload.action_id} was admitted`)
      }
      result = { ...existingResponse, createdNow: false }
      return
    }
    if (request.payload.status === "superseded") {
      const requestFact = requestFactFromArtifact(requestRow!)
      const currentEpoch = currentTaskIngressEpochInTransaction(db, input.taskID)
      const status = taskDeletedInTransaction(db, input.taskID)
        ? "deleted"
        : isTaskStoppingInTransaction(db, input.taskID)
          ? "cancelling"
          : "inactive"
      throw new AgentCoordinationActionSupersededError({
        message: `Agent coordination request ${input.requestID} is superseded`,
        taskID: input.taskID,
        actionID,
        expectedExecutionEpoch: requestFact.execution_epoch,
        currentExecutionEpoch: currentEpoch,
        currentTaskStatus: status,
      })
    }
    if (request.payload.status !== "pending") {
      const projection = coordinationProjectionInTransaction(db, requestFactFromArtifact(requestRow!))
      throw new AgentCoordinationFrontierConflictError({
        message: `Agent coordination request ${input.requestID} frontier ${projection.frontierID} is already claimed`,
        taskID: input.taskID,
        requestID: input.requestID,
        frontierID: projection.frontierID,
        mismatches: ["orchestrator_tool_part_id"],
      })
    }
    const requestFact = requestFactFromArtifact(requestRow!)
    const currentEpoch = currentTaskIngressEpochInTransaction(db, input.taskID)
    const deleted = taskDeletedInTransaction(db, input.taskID)
    const stopping = isTaskStoppingInTransaction(db, input.taskID)
    if (deleted || stopping) {
      const status = deleted ? "deleted" : "cancelling"
      throw new AgentCoordinationActionSupersededError({
        message: `Agent coordination request ${input.requestID} cannot accept ${input.decision}: Task ${input.taskID} is ${status}`,
        taskID: input.taskID,
        actionID,
        expectedExecutionEpoch: requestFact.execution_epoch,
        currentExecutionEpoch: currentEpoch,
        currentTaskStatus: status,
      })
    }
    const projection = coordinationProjectionInTransaction(db, requestFact)
    const redispatchBinding = deriveAgentCoordinationRedispatchBinding({
      decision: input.decision,
      request,
      db,
    })
    const factTime = Math.max(now, (projection.lastFailedOutcome?.created_at ?? requestFact.created_at) + 1)
    const payload = AgentCoordinationResponseFactSchema.parse({
      response_id: responseID,
      request_id: input.requestID,
      frontier_id: projection.frontierID,
      previous_failed_outcome_id: projection.previousFailedOutcomeID ?? null,
      action_id: actionID,
      task_id: input.taskID,
      execution_epoch: requestFact.execution_epoch,
      orchestrator_session_id: input.orchestratorSessionID,
      orchestrator_message_id: input.orchestratorMessageID,
      orchestrator_tool_call_id: input.orchestratorToolCallID,
      orchestrator_tool_part_id: input.orchestratorToolPartID,
      decision: input.decision,
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
      created_at: factTime,
    })
    const actionPayload = AgentCoordinationActionFactSchema.parse({
      action_id: actionID,
      request_id: input.requestID,
      response_id: responseID,
      task_id: input.taskID,
      execution_epoch: requestFact.execution_epoch,
      orchestrator_session_id: input.orchestratorSessionID,
      orchestrator_message_id: input.orchestratorMessageID,
      orchestrator_tool_call_id: input.orchestratorToolCallID,
      orchestrator_tool_part_id: input.orchestratorToolPartID,
      action: actionKindForDecision(input.decision),
      decision: input.decision,
      target_session_id: request.payload.session_id,
      target_agent: request.payload.agent,
      ...(request.payload.delivery_slice_subject
        ? { delivery_slice_subject: request.payload.delivery_slice_subject }
        : {}),
      reason: input.reason,
      ...(redispatchBinding ? { redispatch_binding: redispatchBinding } : {}),
      created_at: factTime,
    })
    assertAgentCoordinationActionPayload(actionPayload)
    insertEngineArtifact(db, {
      id: responseID,
      taskID: input.taskID,
      kind: "agent_coordination_response" as EngineArtifactKind,
      label: input.decision,
      payload,
      timeCreated: factTime,
    })
    insertEngineArtifact(db, {
      id: actionID,
      taskID: input.taskID,
      kind: "agent_coordination_action" as EngineArtifactKind,
      label: actionPayload.action,
      payload: actionPayload,
      timeCreated: factTime,
    })
    EngineProtocol.emitInTransaction(
      Event.AgentCoordinationResponded,
      {
        taskID: input.taskID,
        requestID: input.requestID,
        responseID,
        actionID,
        sessionID: request.payload.session_id,
        decision: input.decision,
        summary: input.reason,
      },
      {
        source: "orchestrator",
        target: request.payload.agent,
        correlationID: input.requestID,
        causationID: responseID,
      },
    )
    emitAgentCoordinationActionEventInTransaction({
      taskID: input.taskID,
      sessionID: request.payload.session_id,
      payload: { ...actionPayload, status: "pending" },
      summary: `Action ${actionPayload.action} is pending`,
    })
    result = {
      artifactID: responseID,
      taskID: input.taskID,
      payload,
      timeCreated: factTime,
      timeUpdated: factTime,
      createdNow: true,
    }
  })
  if (!result) throw new Error(`Agent coordination response transaction failed: ${input.requestID}`)
  return result
}

function coordinationOutcomeIdentity(input: {
  actionID: string
  action: AgentCoordinationActionKind
  status: "completed" | "failed"
  result?: Record<string, unknown>
  error?: string
}): string {
  const digest = canonicalDigestSource("agent-coordination-action-outcome.v1", input)
  return Identifier.deterministic("artifact", digest.bytes)
}

type AppendAgentCoordinationActionOutcomeInput = {
  taskID: string
  actionID: string
  status: "completed" | "failed"
  result?: Record<string, unknown>
  error?: unknown
  summary: string
  now?: number
}

function appendAgentCoordinationActionOutcomeInTransaction(
  db: Database.TxOrDb,
  input: AppendAgentCoordinationActionOutcomeInput,
): { row: AgentCoordinationActionRow; createdNow: boolean } {
  const now = input.now ?? Date.now()
  const error = input.status === "failed" ? actionErrorMessage(input.error) : undefined
  const actionRow = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, input.actionID),
        eq(EngineArtifactTable.kind, "agent_coordination_action"),
      ),
    )
    .get()
  if (!actionRow) throw new Error(`Agent coordination action not found: ${input.actionID}`)
  const action = actionFactFromArtifact(actionRow)
  const outcomeID = coordinationOutcomeIdentity({
    actionID: input.actionID,
    action: action.action,
    status: input.status,
    ...(input.result ? { result: input.result } : {}),
    ...(error ? { error } : {}),
  })
  const boundary = coordinationBoundary(db, input.taskID)
  if (boundary.supersedes(action)) {
    throw new AgentCoordinationActionSupersededError({
      message:
        `Agent coordination action ${input.actionID} is superseded for Task ${input.taskID}`,
      taskID: input.taskID,
      actionID: input.actionID,
      expectedExecutionEpoch: action.execution_epoch,
      currentExecutionEpoch: boundary.epoch,
      currentTaskStatus: taskDeletedInTransaction(db, input.taskID)
        ? "deleted"
        : isTaskStoppingInTransaction(db, input.taskID)
          ? "cancelling"
          : "inactive",
    })
  }
  const current = actionRowFromArtifact(db, actionRow)
  const existingOutcome = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, outcomeID),
        eq(EngineArtifactTable.kind, "agent_coordination_action_outcome"),
      ),
    )
    .get()
  if (existingOutcome) {
    const exact = outcomeFactFromArtifact(existingOutcome)
    if (
      exact.action_id !== input.actionID ||
      exact.status !== input.status ||
      canonicalDigestSource("agent-coordination-outcome-result.v1", exact.result ?? {}).bytes !==
        canonicalDigestSource("agent-coordination-outcome-result.v1", input.result ?? {}).bytes ||
      (exact.error ?? undefined) !== error
    ) {
      throw new Error(`Agent coordination outcome replay mismatch: ${outcomeID}`)
    }
    return { row: current, createdNow: false }
  }
  if (current.payload.status !== "pending") {
    throw new Error(`Agent coordination action ${input.actionID} is ${current.payload.status}`)
  }
  const factTime = Math.max(now, action.created_at)
  const payload = AgentCoordinationActionOutcomeFactSchema.parse({
    outcome_id: outcomeID,
    request_id: action.request_id,
    response_id: action.response_id,
    action_id: action.action_id,
    task_id: action.task_id,
    execution_epoch: action.execution_epoch,
    action: action.action,
    status: input.status,
    ...(input.result ? { result: input.result } : {}),
    ...(error ? { error } : {}),
    created_at: factTime,
  })
  insertEngineArtifact(db, {
    id: outcomeID,
    taskID: input.taskID,
    kind: "agent_coordination_action_outcome",
    label: input.status,
    payload,
    timeCreated: factTime,
  })
  const projected = actionRowFromArtifact(db, actionRow)
  emitAgentCoordinationActionEventInTransaction({
    taskID: input.taskID,
    sessionID: action.target_session_id,
    payload: projected.payload,
    summary: input.summary,
  })
  return { row: projected, createdNow: true }
}

function appendAgentCoordinationActionOutcome(
  input: AppendAgentCoordinationActionOutcomeInput,
): { row: AgentCoordinationActionRow; createdNow: boolean } {
  return Database.immediateTransaction((db) => appendAgentCoordinationActionOutcomeInTransaction(db, input))
}

export async function completeAgentCoordinationAction(input: {
  taskID: string
  actionID: string
  result?: Record<string, unknown>
  summary?: string
  now?: number
}): Promise<AgentCoordinationActionRow> {
  return appendAgentCoordinationActionOutcome({
    ...input,
    status: "completed",
    summary: input.summary ?? "agent coordination action completed",
  }).row
}

export function bindAgentCoordinationRedispatchSuccessorInTransaction(db: Database.TxOrDb, input: {
  taskID: string
  actionID: string
  dispatchID: string
  childSessionID: string
  targetAgentID: string
  bindSuccessor: () => Record<string, unknown>
  summary: string
  now?: number
}): { action: AgentCoordinationActionRow; createdNow: boolean } {
  const currentRow = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, input.actionID),
        eq(EngineArtifactTable.kind, "agent_coordination_action"),
      ),
    )
    .get()
  const current = currentRow ? actionRowFromArtifact(db, currentRow) : undefined
  if (!current) throw new Error(`Agent coordination action not found: ${input.actionID}`)
  if (current.payload.action !== "redispatch_worker") {
    throw new Error(`Agent coordination action ${input.actionID} is ${current.payload.action}, not redispatch_worker`)
  }
  if (current.payload.status === "completed") {
    const result = current.payload.result
    if (
      result?.dispatch_id !== input.dispatchID ||
      result.dispatch_session_id !== input.childSessionID ||
      result.dispatch_agent_id !== input.targetAgentID ||
      typeof result.dispatch_lineage_id !== "string"
    ) {
      throw new Error(`Agent coordination action ${input.actionID} is already bound to another redispatch successor`)
    }
    return { action: current, createdNow: false }
  }
  const result = input.bindSuccessor()
  const appended = appendAgentCoordinationActionOutcomeInTransaction(db, {
    taskID: input.taskID,
    actionID: input.actionID,
    status: "completed",
    result,
    summary: input.summary,
    now: input.now,
  })
  return { action: appended.row, createdNow: appended.createdNow }
}

export async function failAgentCoordinationAction(input: {
  taskID: string
  actionID: string
  error: unknown
  result?: Record<string, unknown>
  summary?: string
  now?: number
}): Promise<AgentCoordinationActionRow> {
  return appendAgentCoordinationActionOutcome({
    ...input,
    status: "failed",
    summary: input.summary ?? "agent coordination action failed",
  }).row
}
