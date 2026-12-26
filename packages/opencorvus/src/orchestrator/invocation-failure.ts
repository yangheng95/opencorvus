import { AgentRunError } from "@/runtime/run-error"
import type { Session } from "@/session"
import { publishSettledSessionTerminalStatus } from "@/session/status-publication"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"
import { Database, eq } from "@/storage/db"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { recordTaskInfrastructureError, recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import {
  recordTaskRootIngressDispositionInTransaction,
  taskRootIngressDispositionInTransaction,
} from "@/engine/task-root-ingress-disposition"
import { settleIdleTaskInTransaction } from "@/engine/task-idle-settlement"
import { NamedError } from "@opencorvus-ai/util/error"
import type { OrchestratorTaskErrorEnvelope } from "./error-envelope"

export const log = Log.create({ service: "orchestrator" })

/** Name carried by `TaskRootIngressIntegrityError` envelopes. Compared as a
 * string so this module keeps no engine-internal import. */
const TASK_ROOT_INTEGRITY_ERROR_NAME = "TaskRootIngressIntegrityError"

// The scheduler step budget lives on HostAgentRegistry's orchestrator record;
// SessionLoop consumes that exact host runtime through the composed native surface.

export function serializeOrchestratorTaskError(error: unknown): {
  envelope: OrchestratorTaskErrorEnvelope
  message: string
  taskError: string
} {
  const envelope = error instanceof AgentRunError ? hardErrorEnvelope(error) : orchestratorErrorEnvelope(error)
  const message = envelope.message
  return {
    envelope,
    message,
    // Human- and model-readable only. The JSON envelope that used to be
    // appended here had no reader anywhere in the repository, so it only ever
    // added noise to a visible error string.
    taskError: `Orchestrator error: ${message}`,
  }
}

function orchestratorErrorEnvelope(error: unknown): OrchestratorTaskErrorEnvelope {
  const candidate = error as { name?: unknown; message?: unknown; data?: unknown; constructor?: { name?: string } }
  const data = candidate && typeof candidate === "object" ? candidate.data : undefined
  const dataMessage =
    data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string"
      ? (data as { message: string }).message
      : undefined
  const message = dataMessage ?? (typeof candidate?.message === "string" ? candidate.message : String(error))
  const errorName =
    typeof candidate?.name === "string" && candidate.name.length > 0
      ? candidate.name
      : error instanceof Error && error.constructor.name
        ? error.constructor.name
        : "UnknownError"
  return {
    errorName,
    message,
    ...(error instanceof NamedError ? { data: (error as NamedError & { data: unknown }).data } : {}),
  }
}

function hardErrorEnvelope(error: AgentRunError): OrchestratorTaskErrorEnvelope {
  return error.cause === undefined ? orchestratorErrorEnvelope(error) : orchestratorErrorEnvelope(error.cause)
}

export async function recordOrchestratorSessionHardError(input: { taskID: string; sessionID: string; error: AgentRunError }) {
  return recordOrchestratorSessionErrorEnvelope({
    taskID: input.taskID,
    sessionID: input.sessionID,
    envelope: hardErrorEnvelope(input.error),
    summaryPrefix: "Orchestrator session hard error",
  })
}

export async function recordOrchestratorSessionErrorEnvelope(input: {
  taskID: string
  sessionID: string
  envelope: OrchestratorTaskErrorEnvelope
  summaryPrefix: string
}): Promise<void> {
  const now = Date.now()
  const reason = `${input.envelope.errorName}: ${input.envelope.message}`
  const { recordOrchestratorStreamError } = await import("@/engine/persist")
  recordOrchestratorStreamError({
    taskID: input.taskID,
    reason,
    errorName: input.envelope.errorName,
    sessionID: input.sessionID,
    now,
  })
}

function exhaustFailedIngressIfPresent(input: {
  taskID: string
  wakeID?: string
  reason: string
  errorName: string
  sessionID?: string
  now: number
}): void {
  if (!input.wakeID) return
  Database.immediateTransaction((db) => {
    const ingress = db
      .select({ id: EngineTaskRootIngressTable.id, executionEpoch: EngineTaskRootIngressTable.execution_epoch })
      .from(EngineTaskRootIngressTable)
      .where(eq(EngineTaskRootIngressTable.id, input.wakeID!))
      .get()
    if (!ingress) return
    const existingDisposition = taskRootIngressDispositionInTransaction(db, {
      taskID: input.taskID,
      ingressID: ingress.id,
    })
    if (existingDisposition) return
    const gateID = Identifier.deterministic("artifact", `task-control-operator-gate-v2\0${ingress.id}\0exhausted\0runtime`)
    recordTaskInfrastructureErrorInTransaction(db, {
      id: gateID,
      taskID: input.taskID,
      component: "orchestrator-runtime",
      operation: "surface-operator-gated-ingress",
      reason: input.reason,
      errorName: input.errorName,
      sessionID: input.sessionID,
      context: { ingressID: ingress.id, state: "exhausted", gateReason: "runtime_error" },
      now: input.now,
    })
    const disposition = recordTaskRootIngressDispositionInTransaction(db, {
      taskID: input.taskID,
      ingressID: ingress.id,
      executionEpoch: ingress.executionEpoch,
      disposition: "exhausted",
      evidenceIDs: [gateID],
      now: input.now,
    })
    if (disposition.created) {
      settleIdleTaskInTransaction(db, {
        taskID: input.taskID,
        ingressID: ingress.id,
        dispositionID: disposition.id,
        now: input.now,
      })
    }
  })
}

export async function settleOrchestratorStartupFailure(input: {
  taskID: string
  wakeID?: string
  session?: Session.Info
  envelope: OrchestratorTaskErrorEnvelope
  taskError: string
}): Promise<void> {
  const now = Date.now()
  const reason = `${input.envelope.errorName}: ${input.envelope.message}`
  recordTaskInfrastructureError({
    taskID: input.taskID,
    component: "orchestrator-runtime",
    operation: "prepare-first-message",
    reason,
    errorName: input.envelope.errorName,
    sessionID: input.session?.id,
    now,
  })
  if (input.envelope.errorName === TASK_ROOT_INTEGRITY_ERROR_NAME) {
    log.error("Task-root integrity fault ended Orchestrator startup; the Task stays open", {
      taskID: input.taskID,
      sessionID: input.session?.id,
      reason,
    })
    return
  }
  exhaustFailedIngressIfPresent({
    taskID: input.taskID,
    wakeID: input.wakeID,
    reason,
    errorName: input.envelope.errorName,
    sessionID: input.session?.id,
    now,
  })
}

export async function settleOrchestratorExecutionFailure(input: {
  taskID: string
  wakeID?: string
  session?: Session.Info
  inputMessageID?: string
  envelope: OrchestratorTaskErrorEnvelope
  taskError: string
}): Promise<void> {
  const now = Date.now()
  const reason = `${input.envelope.errorName}: ${input.envelope.message}`
  if (input.session) {
    if (!input.inputMessageID) {
      throw new Error(`Orchestrator execution failure for ${input.session.id} has no input message identity`)
    }
    await publishSettledSessionTerminalStatus({
      session: input.session,
      taskID: input.taskID,
      inputMessageID: input.inputMessageID,
      status: {
        type: "terminal",
        reason: "error",
        error: reason,
      },
    })
  }
  if (input.envelope.errorName === TASK_ROOT_INTEGRITY_ERROR_NAME) {
    log.error("Task-root integrity fault ended an Orchestrator Turn; the Task stays open", {
      taskID: input.taskID,
      sessionID: input.session?.id,
      reason,
    })
    return
  }
  exhaustFailedIngressIfPresent({
    taskID: input.taskID,
    wakeID: input.wakeID,
    reason,
    errorName: input.envelope.errorName,
    sessionID: input.session?.id,
    now,
  })
}
