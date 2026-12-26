import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { Identifier } from "@/id/id"
import { and, eq } from "@/storage/db"
import { Database } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { insertEngineArtifact } from "./artifact"
import { isTaskStoppingInTransaction } from "./task-stop-fence"
import { AgentCoordinationActionOutcomeFactSchema } from "./agent-coordination-facts"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { taskDeletedInTransaction } from "./store"
import { AgentCoordinationActionSupersededError } from "./agent-coordination-errors"
import {
  type AgentCoordinationActionKind,
  type AgentCoordinationActionPayload,
  type AgentCoordinationActionRow,
  actionFactFromArtifact,
  outcomeFactFromArtifact,
  coordinationBoundary,
  actionRowFromArtifact,
} from "./coordination-projection"
import { actionErrorMessage } from "./agent-coordination-replay"

export function emitAgentCoordinationActionEventInTransaction(input: {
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
