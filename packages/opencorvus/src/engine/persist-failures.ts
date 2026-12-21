import { Identifier } from "@/id/id"
import { diagnosticExcerpt } from "@/util/utf8"
import { MAX_LOG_ERROR_TEXT_CHARS } from "@/util/log-safety"
import { Database, eq } from "@/storage/db"
import { Event } from "./model"
import { EngineArtifactTable } from "./engine.sql"
import type { ToolFailureCause } from "@/session/tool-failure-cause"
import { EngineProtocol } from "./protocol"
import { recordEngineArtifact } from "./artifact"
import { insertOrReuseExactEngineArtifact } from "./persist-research"

/**
 * Record an orchestrator stream-error fact as an append-only artifact.
 *
 * Used when the orchestrator's own LLM stream aborts mid-decision (provider
 * onError, stream-idle watchdog, mid-stream protocol violation). Per rule 23
 * we do NOT transition the task to terminal `failed` on a transient stream
 * error and we do NOT auto-rewake from this artifact — both would be
 * state-machine reactions. The orchestrator reads the artifact via describe
 * on its next external wake and decides for itself whether to retry,
 * re-dispatch, propose a new task, or fail_task.
 */
export function recordOrchestratorStreamError(input: {
  taskID: string
  reason: string
  errorName?: string
  sessionID?: string
  now: number
}) {
  return recordEngineArtifact({
    taskID: input.taskID,
    kind: "orchestrator-stream-error",
    label: "orchestrator-stream-error",
    payload: {
      reason: input.reason,
      ...(input.errorName ? { errorName: input.errorName } : {}),
      ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    },
    timeCreated: input.now,
  })
}

/** Persist a Host/runtime/tooling failure without converting it into an
 * expert, Session, Goal, or Task business conclusion. */
export type TaskInfrastructureErrorInput = {
  id?: string
  taskID: string
  component: string
  operation: string
  reason: string
  errorName?: string
  sessionID?: string
  context?: Record<string, unknown>
  now?: number
}

export function recordTaskInfrastructureErrorInTransaction(db: Database.TxOrDb, input: TaskInfrastructureErrorInput) {
  const now = input.now ?? Date.now()
  const artifactID = input.id ?? Identifier.ascending("artifact")
  const publication = insertOrReuseExactEngineArtifact(db, {
    id: artifactID,
    taskID: input.taskID,
    kind: "task-infrastructure-error",
    label: input.component,
    payload: {
      component: input.component,
      operation: input.operation,
      reason: input.reason,
      ...(input.errorName ? { errorName: input.errorName } : {}),
      ...(input.sessionID ? { sessionID: input.sessionID } : {}),
      ...(input.context ? { context: input.context } : {}),
    },
    timeCreated: now,
  })
  const artifact = db
    .select({
      digest: EngineArtifactTable.payload_sha256,
      catalogRevision: EngineArtifactTable.catalog_revision,
    })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.id, artifactID))
    .get()
  if (!artifact) throw new Error(`Task infrastructure error Artifact ${artifactID} was not persisted`)
  if (publication.inserted) {
    EngineProtocol.emitInTransaction(
      Event.TaskInfrastructureFailed,
      {
        taskID: input.taskID,
        component: input.component,
        operation: input.operation,
        summary: `${input.component} infrastructure failure`,
        details: diagnosticExcerpt(input.reason, MAX_LOG_ERROR_TEXT_CHARS),
        errorName: input.errorName,
        evidenceLocators: [
          {
            source: "engine_artifact",
            artifact_id: artifactID,
            catalog_revision: artifact.catalogRevision,
            expected_sha256: artifact.digest,
          },
        ],
      },
      {
        sessionID: input.sessionID,
        source: "host",
        target: "operator",
        causationID: artifactID,
        correlationID: artifactID,
      },
    )
  }
  return artifactID
}

/** Persist a Host/runtime/tooling failure without converting it into an
 * expert, Session, Goal, or Task business conclusion. */
export function recordTaskInfrastructureError(input: TaskInfrastructureErrorInput) {
  return Database.transaction((db) => recordTaskInfrastructureErrorInTransaction(db, input))
}

export function recordToolExecuteError(input: {
  taskID: string
  sessionID: string
  messageID: string
  partID: string
  toolName: string
  callID: string
  input: unknown
  failure: ToolFailureCause
  now: number
}) {
  return recordEngineArtifact({
    taskID: input.taskID,
    kind: "tool-execute-error",
    label: "tool-execute-error",
    payload: {
      sessionID: input.sessionID,
      messageID: input.messageID,
      partID: input.partID,
      toolName: input.toolName,
      callID: input.callID,
      input: input.input,
      failure: input.failure,
    },
    timeCreated: input.now,
  })
}
