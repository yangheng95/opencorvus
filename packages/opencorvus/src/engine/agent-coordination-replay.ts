import { sameProjectedWorkerBinding, type ProjectedWorkerBinding } from "@/agent/projected-worker-binding"
import type z from "zod"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { sameSelectedWorkflowBinding } from "./workflow-binding"
import { and, eq } from "@/storage/db"
import type { Database } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { parseDispatchLineagePayload } from "./dispatch-lineage-facts"
import type { AgentCoordinationDecision } from "./agent-coordination-decision"
import type { AgentCoordinationWorkerToolInputSchema } from "./agent-coordination-facts"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { AgentCoordinationFrontierConflictError, OperatorSteerRequestConflictError } from "./agent-coordination-errors"
import {
  AgentCoordinationRedispatchBindingSchema,
  type AgentCoordinationRedispatchBinding,
} from "./agent-coordination-redispatch"
import {
  type AgentCoordinationRequestRow,
  type AgentCoordinationResponseRow,
  type AgentCoordinationActionRow,
} from "./coordination-projection"

export type AgentCoordinationSeverity = "info" | "blocked" | "failure"

export function actionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function assertRequestedDecisionIsNotRedispatchActionLiteral(value: string): void {
  const normalized = value.trim().toLowerCase()
  if (normalized === "redispatch" || normalized === "redispatch_worker") {
    throw new Error(
      "Agent coordination requested_decision must describe the scheduling question, not the redispatch response action literal.",
    )
  }
}

function sameRedispatchBinding(left: unknown, right: AgentCoordinationRedispatchBinding | undefined): boolean {
  const parsed = AgentCoordinationRedispatchBindingSchema.safeParse(left)
  if (!parsed.success || !right) return !parsed.success && right === undefined
  return (
    sameProjectedWorkerBinding(parsed.data, right) &&
    parsed.data.sourceDispatchLineageID === right.sourceDispatchLineageID &&
    parsed.data.sourceDispatchID === right.sourceDispatchID &&
    sameSelectedWorkflowBinding(parsed.data.workflowBinding, right.workflowBinding) &&
    parsed.data.workflowNodeID === right.workflowNodeID &&
    parsed.data.workflowOccurrenceID === right.workflowOccurrenceID &&
    JSON.stringify(parsed.data.deliverySliceRevisionIDs) === JSON.stringify(right.deliverySliceRevisionIDs)
  )
}

function normalizeRedispatchBinding(
  value: unknown,
  expectedAgent: string,
): AgentCoordinationRedispatchBinding | undefined {
  const parsed = AgentCoordinationRedispatchBindingSchema.safeParse(value)
  if (!parsed.success || parsed.data.identity.agentID !== expectedAgent) return undefined
  return parsed.data
}

export function deriveAgentCoordinationRedispatchBinding(input: {
  decision: AgentCoordinationDecision
  request: AgentCoordinationRequestRow
  db: Database.TxOrDb
}): AgentCoordinationRedispatchBinding | undefined {
  if (input.decision !== "redispatch") return undefined
  const sourceDispatchLineageID = input.request.payload.dispatch_lineage_id
  if (!sourceDispatchLineageID) {
    throw new Error(
      `Agent coordination redispatch request ${input.request.payload.request_id} has no original dispatch lineage`,
    )
  }
  const sourceRow = input.db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.request.payload.task_id),
        eq(EngineArtifactTable.id, sourceDispatchLineageID),
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
      ),
    )
    .get()
  if (!sourceRow) {
    throw new Error(`Agent coordination redispatch source lineage ${sourceDispatchLineageID} does not exist`)
  }
  const source = parseDispatchLineagePayload(sourceRow.payload, sourceRow.id)
  if (
    source.child_session_id !== input.request.payload.session_id ||
    source.target_agent_id !== input.request.payload.agent ||
    !sameProjectedWorkerBinding(input.request.payload.worker_binding, {
      ...input.request.payload.worker_binding,
      identity: source.projected_worker_identity,
    })
  ) {
    throw new Error(
      `Agent coordination redispatch source lineage ${sourceDispatchLineageID} does not match the frozen request`,
    )
  }
  return AgentCoordinationRedispatchBindingSchema.parse({
    ...input.request.payload.worker_binding,
    sourceDispatchLineageID,
    sourceDispatchID: source.dispatch_id,
    workflowBinding: source.workflow_binding,
    workflowNodeID: source.workflow_node_id,
    workflowOccurrenceID: source.workflow_occurrence_id,
    deliverySliceRevisionIDs: source.delivery_slice_revision_ids,
  })
}

export function redispatchBindingFromExistingAction(input: {
  request: AgentCoordinationRequestRow
  existingAction: AgentCoordinationActionRow
}): AgentCoordinationRedispatchBinding | undefined {
  if (input.existingAction.payload.action !== "redispatch_worker") return undefined
  const rawBinding = input.existingAction.payload.result?.redispatch_binding
  if (!rawBinding || typeof rawBinding !== "object" || Array.isArray(rawBinding)) {
    throw new Error(
      `Agent coordination redispatch action ${input.existingAction.payload.action_id} has malformed redispatch_binding`,
    )
  }
  const binding = normalizeRedispatchBinding(rawBinding, input.request.payload.agent)
  if (!binding) {
    throw new Error(
      `Agent coordination redispatch action ${input.existingAction.payload.action_id} has invalid redispatch_binding`,
    )
  }
  return binding
}

export function assertReplayMatchesExistingResponse(input: {
  existingResponse: AgentCoordinationResponseRow
  existingAction: AgentCoordinationActionRow
  requestID: string
  taskID: string
  orchestratorSessionID: string
  orchestratorMessageID: string
  orchestratorToolCallID: string
  orchestratorToolPartID: string
  decision: AgentCoordinationDecision
  reason: string
  message?: string
  redispatchBinding?: AgentCoordinationRedispatchBinding
}): void {
  const response = input.existingResponse.payload
  const action = input.existingAction.payload
  const mismatches: string[] = []
  if (response.request_id !== input.requestID) mismatches.push("request_id")
  if (response.task_id !== input.taskID) mismatches.push("task_id")
  if (response.orchestrator_session_id !== input.orchestratorSessionID) mismatches.push("orchestrator_session_id")
  if (response.orchestrator_message_id !== input.orchestratorMessageID) mismatches.push("orchestrator_message_id")
  if (response.orchestrator_tool_call_id !== input.orchestratorToolCallID) mismatches.push("orchestrator_tool_call_id")
  if (response.orchestrator_tool_part_id !== input.orchestratorToolPartID) mismatches.push("orchestrator_tool_part_id")
  if (response.decision !== input.decision) mismatches.push("decision")
  if (response.reason !== input.reason) mismatches.push("reason")
  if ((response.message ?? undefined) !== (input.message ?? undefined)) mismatches.push("message")
  if (!sameRedispatchBinding(action.redispatch_binding, input.redispatchBinding)) {
    mismatches.push("redispatch_binding")
  }
  if (mismatches.length > 0) {
    throw new AgentCoordinationFrontierConflictError({
      message: `Agent coordination response replay mismatch for ${input.requestID}: ${mismatches.join(", ")}`,
      taskID: input.taskID,
      requestID: input.requestID,
      frontierID: input.existingResponse.payload.frontier_id,
      mismatches,
    })
  }
}

function sameEvidenceLocatorList(
  left: readonly EvidenceLocator[] | undefined,
  right: readonly EvidenceLocator[] | undefined,
): boolean {
  const leftList = left ?? []
  const rightList = right ?? []
  if (leftList.length !== rightList.length) return false
  return leftList.every((value, index) => JSON.stringify(value) === JSON.stringify(rightList[index]))
}

export function assertReplayMatchesExistingRequest(input: {
  existing: AgentCoordinationRequestRow
  callID?: string
  agent: string
  workerBinding: ProjectedWorkerBinding
  summary: string
  details: string
  blocking: boolean
  requestedDecision: string
  toolInput: z.input<typeof AgentCoordinationWorkerToolInputSchema>
  evidenceLocators?: EvidenceLocator[]
  severity: AgentCoordinationSeverity
  deliverySliceSubject?: string
}): void {
  const payload = input.existing.payload
  const mismatches: string[] = []
  if (payload.origin !== "worker_handoff") mismatches.push("origin")
  if ((payload.tool_call_id ?? "") !== (input.callID ?? "")) mismatches.push("tool_call_id")
  if (payload.agent !== input.agent) mismatches.push("agent")
  if (!sameProjectedWorkerBinding(payload.worker_binding, input.workerBinding)) mismatches.push("worker_binding")
  if (
    canonicalDigestSource("agent-coordination-worker-tool-input.v1", payload.tool_input ?? {}).bytes !==
    canonicalDigestSource("agent-coordination-worker-tool-input.v1", input.toolInput).bytes
  ) {
    mismatches.push("tool_input")
  }
  if (payload.summary !== input.summary) mismatches.push("summary")
  if (payload.details !== input.details) mismatches.push("details")
  if (payload.blocking !== input.blocking) mismatches.push("blocking")
  if (payload.requested_decision !== input.requestedDecision) mismatches.push("requested_decision")
  if (!sameEvidenceLocatorList(payload.evidence_locators, input.evidenceLocators)) {
    mismatches.push("evidence_locators")
  }
  if (payload.severity !== input.severity) mismatches.push("severity")
  if ((payload.delivery_slice_subject ?? undefined) !== (input.deliverySliceSubject ?? undefined)) {
    mismatches.push("delivery_slice_subject")
  }
  if (mismatches.length === 0) return
  throw new Error(
    `Agent coordination request replay for message ${payload.message_id} conflicts with existing request ${payload.request_id}: ${mismatches.join(", ")}`,
  )
}

export function assertReplayMatchesExistingOperatorSteerRequest(input: {
  existing: AgentCoordinationRequestRow
  taskID: string
  sessionID: string
  requestID: string
  operatorMessage: string
}): void {
  const payload = input.existing.payload
  const mismatches: string[] = []
  if (payload.origin !== "operator_steer") mismatches.push("origin")
  if (payload.task_id !== input.taskID) mismatches.push("task_id")
  if (payload.session_id !== input.sessionID) mismatches.push("session_id")
  if (payload.operator_steer_id !== input.requestID) mismatches.push("request_id")
  if ((payload.operator_message ?? "") !== input.operatorMessage) mismatches.push("operator_message")
  if (mismatches.length === 0) return
  throw new OperatorSteerRequestConflictError({
    message: `Operator steer request ${input.requestID} conflicts with its immutable accepted request: ${mismatches.join(", ")}`,
    taskID: input.taskID,
    sessionID: input.sessionID,
    requestID: input.requestID,
    mismatches,
  })
}

export function assertOperatorSteerCoordinationRequestReplay(input: {
  existing: AgentCoordinationRequestRow
  taskID: string
  sessionID: string
  requestID: string
  operatorMessage: string
}): AgentCoordinationRequestRow {
  assertReplayMatchesExistingOperatorSteerRequest(input)
  return input.existing
}
