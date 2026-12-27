import { MissionAcceptanceGapIntegrityError } from "@/mission/acceptance-ledger"
import { readMissionAcceptanceExtensionOutcome } from "@/mission/acceptance-extension"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { MessageTable } from "@/session/session.sql"
import { Database, and, asc, eq, sql } from "@/storage/db"
import {
  EngineControlActivationLeaseTable,
  EngineArtifactTable,
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  type EngineTaskRootIngressSource,
} from "./engine.sql"
import {
  reduceTaskRootIngressFacts,
  type ActivityOutcomeFact,
  type ActivityRequestFact,
  type AssistantTurnFact,
  type DecisionFact,
  type InteractionFact,
  type TaskLifecycleFact,
  type TaskRootIngressExhaustedReason,
  type TaskRootIngressFacts,
  type TaskRootIngressProjection,
} from "./task-root-ingress-reducer"
import { latestTaskIngressFrontierInTransaction, listTaskStopWavesInTransaction } from "./task-stop-fence"
import { isTaskRootIngressIntegrityError } from "./task-root-ingress-integrity"
import { requireExecutableTask } from "./task"
import { TaskDeletedError, taskDeletedInTransaction } from "./store"
import { taskRootIngressID, taskRootIngressPolicyID } from "./task-root-ingress-identity"
import { latestControlLeaseGrantExpirySQL } from "./control-lease"
import { exactDueTaskWaitForIngressInTransaction, settleTaskWaitsForIngressInTransaction } from "./task-wait"
import { taskRootIngressDispositionInTransaction } from "./task-root-ingress-disposition"

export type TaskRootIngressEvidence = {
  /** Completed turns in control-message predecessor order, starting at the ingress. */
  turns: readonly AssistantTurnFact[]
  decisions: readonly DecisionFact[]
  interactions: readonly InteractionFact[]
  activityRequests: readonly ActivityRequestFact[]
  activityOutcomes: readonly ActivityOutcomeFact[]
}

export type TaskRootIngressEvidenceReader = (
  db: Database.TxOrDb,
  ingress: typeof EngineTaskRootIngressTable.$inferSelect,
  leases: TaskRootIngressFacts["leases"],
) => TaskRootIngressEvidence

const EMPTY_EVIDENCE: TaskRootIngressEvidence = {
  turns: [],
  decisions: [],
  interactions: [],
  activityRequests: [],
  activityOutcomes: [],
}

/** Frozen acceptance defaults. Each accepted ingress references its immutable
 * content-addressed copy, so later configuration changes cannot rewrite retry
 * or deadline semantics. */
function assertPolicy(input: { semanticTurnLimit: number; activationLimit: number; absoluteDeadline?: number }): void {
  if (!Number.isSafeInteger(input.semanticTurnLimit) || input.semanticTurnLimit <= 0) {
    throw new Error("Task-root semantic Turn limit must be a positive safe integer")
  }
  if (!Number.isSafeInteger(input.activationLimit) || input.activationLimit <= 0) {
    throw new Error("Task-root activation limit must be a positive safe integer")
  }
  if (
    input.absoluteDeadline !== undefined &&
    (!Number.isSafeInteger(input.absoluteDeadline) || input.absoluteDeadline <= 0)
  ) {
    throw new Error("Task-root absolute deadline must be a positive safe integer")
  }
}

function ensureTaskRootIngressPolicyInTransaction(
  db: Database.TxOrDb,
  input: { semanticTurnLimit: number; activationLimit: number; absoluteDeadline?: number; now: number },
): string {
  assertPolicy(input)
  const id = taskRootIngressPolicyID(input)
  db.insert(EngineTaskRootIngressPolicyTable)
    .values({
      id,
      semantic_turn_limit: input.semanticTurnLimit,
      activation_limit: input.activationLimit,
      absolute_deadline: input.absoluteDeadline ?? null,
      time_created: input.now,
    })
    .onConflictDoNothing()
    .run()
  const exact = db
    .select()
    .from(EngineTaskRootIngressPolicyTable)
    .where(eq(EngineTaskRootIngressPolicyTable.id, id))
    .get()
  if (
    !exact ||
    exact.semantic_turn_limit !== input.semanticTurnLimit ||
    exact.activation_limit !== input.activationLimit ||
    exact.absolute_deadline !== (input.absoluteDeadline ?? null)
  ) {
    throw new Error(`Task-root policy identity collision: ${id}`)
  }
  return id
}

export type AcceptTaskRootIngressInput = {
  taskID: string
  executionEpoch: number | "current"
  source: EngineTaskRootIngressSource
  sourceID: string
  inlinePayload?: Record<string, unknown>
  semanticTurnLimit: number
  activationLimit: number
  absoluteDeadline?: number
  now: number
}

export function acceptTaskRootIngressInTransaction(
  db: Database.TxOrDb,
  request: AcceptTaskRootIngressInput,
): typeof EngineTaskRootIngressTable.$inferSelect {
  if (taskDeletedInTransaction(db, request.taskID)) throw new TaskDeletedError(request.taskID)
  const row = requireExecutableTask(db, request.taskID)
  const task = { projectID: row.project_id, sessionID: row.session_id }
  const frontier = latestTaskIngressFrontierInTransaction(db, request.taskID)
  const input = { ...request, executionEpoch: request.executionEpoch === "current" ? frontier.epoch : request.executionEpoch }
  if (!Number.isSafeInteger(input.executionEpoch) || input.executionEpoch <= 0) {
    throw new Error("Task-root ingress execution epoch must be a positive safe integer")
  }
  if (!input.sourceID.trim()) throw new Error("Task-root ingress requires an exact source identity")
  if ((input.source === "inline") !== Boolean(input.inlinePayload)) {
    throw new Error("Task-root inline payload exists exactly when source is inline")
  }
  const existing = db
    .select()
    .from(EngineTaskRootIngressTable)
    .where(
      and(
        eq(EngineTaskRootIngressTable.task_id, input.taskID),
        eq(EngineTaskRootIngressTable.source, input.source),
        eq(EngineTaskRootIngressTable.source_id, input.sourceID),
      ),
    )
    .get()
  if (existing) {
    if (existing.execution_epoch !== input.executionEpoch) {
      throw new Error(
        `Task-root source ${input.source}:${input.sourceID} was already accepted in epoch ${existing.execution_epoch}`,
      )
    }
    const expectedInline = input.inlinePayload ?? null
    if (JSON.stringify(existing.inline_payload) !== JSON.stringify(expectedInline)) {
      throw new Error(`Task-root source ${input.source}:${input.sourceID} replay changed its immutable payload`)
    }
    const policy = db
      .select()
      .from(EngineTaskRootIngressPolicyTable)
      .where(eq(EngineTaskRootIngressPolicyTable.id, existing.policy_id))
      .get()
    if (
      !policy ||
      policy.semantic_turn_limit !== input.semanticTurnLimit ||
      policy.activation_limit !== input.activationLimit ||
      policy.absolute_deadline !== (input.absoluteDeadline ?? null)
    ) {
      throw new Error(`Task-root source ${input.source}:${input.sourceID} replay changed its immutable policy`)
    }
    return existing
  }
  if (frontier.epoch !== input.executionEpoch) {
    throw new Error(
      `Task-root source ${input.source}:${input.sourceID} targets epoch ${input.executionEpoch}, current epoch is ${frontier.epoch}`,
    )
  }
  if (input.source === "message") {
    const source = db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(eq(MessageTable.id, input.sourceID))
      .get()
    if (!source) throw new Error(`Task-root ingress source Message does not exist: ${input.sourceID}`)
    if (!task?.sessionID || source.sessionID !== task.sessionID) {
      throw new Error(`Task-root ingress source Message ${input.sourceID} is outside Task ${input.taskID} root Session`)
    }
  }
  if (input.source === "protocol_event") {
    const source = db
      .select({
        id: ProtocolEventTable.id,
        aggregate: ProtocolEventTable.aggregate_type,
        aggregateID: ProtocolEventTable.aggregate_id,
      })
      .from(ProtocolEventTable)
      .where(eq(ProtocolEventTable.id, input.sourceID))
      .get()
    if (!source) throw new Error(`Task-root ingress source Protocol Event does not exist: ${input.sourceID}`)
    if (source.aggregate !== "task" || source.aggregateID !== input.taskID) {
      throw new Error(
        `Task-root ingress source Protocol Event ${input.sourceID} belongs to ${source.aggregate}:${source.aggregateID}`,
      )
    }
  }
  if (input.source === "task" && input.sourceID !== input.taskID)
    throw new Error(`Task-root Task source must equal Task identity`)
  if (input.source === "engine_artifact") {
    const source = db
      .select({ taskID: EngineArtifactTable.task_id })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.id, input.sourceID))
      .get()
    if (!source || source.taskID !== input.taskID)
      throw new Error(`Task-root ingress Engine Artifact ${input.sourceID} is outside Task ${input.taskID}`)
  }
  const dueWaitID = exactDueTaskWaitForIngressInTransaction(db, input)
  const policyID = ensureTaskRootIngressPolicyInTransaction(db, input)
  const accepted = db.insert(EngineTaskRootIngressTable)
    .values({
      id: taskRootIngressID(input),
      task_id: input.taskID,
      project_id: task.projectID,
      execution_epoch: frontier.epoch,
      sequence: frontier.sequence + 1,
      source: input.source,
      source_id: input.sourceID,
      inline_payload: input.inlinePayload ?? null,
      policy_id: policyID,
      time_accepted: input.now,
    })
    .returning()
    .get()
  settleTaskWaitsForIngressInTransaction(db, accepted, dueWaitID)
  return accepted
}

function lifecycleFacts(db: Database.TxOrDb, taskID: string): TaskLifecycleFact[] {
  const facts: TaskLifecycleFact[] = []
  for (const wave of listTaskStopWavesInTransaction(db, taskID)) {
    if (wave.requestEventID !== wave.settledEventID) {
      facts.push({
        id: wave.requestEventID,
        kind: "stop_requested",
        stoppedThroughEpoch: wave.stoppedThroughEpoch,
        stoppedThroughSequence: wave.stoppedThroughSequence,
        sequence: wave.requestedSeq,
        time: wave.requestedAt,
      })
    }
    if (wave.settledEventID) {
      facts.push({
        id: wave.settledEventID,
        kind: "stop_settled",
        stoppedThroughEpoch: wave.stoppedThroughEpoch,
        stoppedThroughSequence: wave.stoppedThroughSequence,
        ...(wave.requestEventID !== wave.settledEventID ? { causationID: wave.requestEventID } : {}),
        sequence: wave.settledSeq ?? wave.requestedSeq,
        time: wave.settledAt ?? wave.requestedAt,
      })
    }
  }
  const deleted = db
    .select({
      id: ProtocolEventTable.id,
      sequence: ProtocolEventTable.seq,
      time: ProtocolEventTable.emitted_at,
    })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        eq(ProtocolEventTable.type, "task.deleted"),
      ),
    )
    .get()
  if (deleted) {
    facts.push({
      id: deleted.id,
      kind: "deleted",
      sequence: deleted.sequence,
      time: deleted.time,
    })
  }
  return facts.toSorted((left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id))
}

export function taskRootIngressLeasesInTransaction(db: Database.TxOrDb, ingressID: string) {
  const lease = EngineControlActivationLeaseTable
  return db
    .select({
      id: lease.id,
      targetID: lease.target_id,
      ownerOccurrenceID: lease.owner_occurrence_id,
      timeActivated: lease.time_activated,
      expiresAt: lease.expires_at,
      released: sql<boolean>`${lease.expires_at} < ${latestControlLeaseGrantExpirySQL(sql`${lease.id}`)}`.mapWith(Boolean),
    })
    .from(lease)
    .where(and(eq(lease.target, "task_root_ingress"), eq(lease.target_id, ingressID)))
    .orderBy(asc(lease.time_activated), asc(lease.id))
    .all()
}

export function taskRootIngressFactsInTransaction(
  db: Database.TxOrDb,
  ingressID: string,
  readEvidence: TaskRootIngressEvidenceReader = () => EMPTY_EVIDENCE,
): TaskRootIngressFacts {
  const ingress = db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.id, ingressID)).get()
  if (!ingress) throw new Error(`Task-root ingress not found: ${ingressID}`)
  const policy = db
    .select()
    .from(EngineTaskRootIngressPolicyTable)
    .where(eq(EngineTaskRootIngressPolicyTable.id, ingress.policy_id))
    .get()
  if (!policy) throw new Error(`Task-root ingress ${ingressID} references missing policy ${ingress.policy_id}`)
  const leases = taskRootIngressLeasesInTransaction(db, ingressID)
  let evidence: TaskRootIngressEvidence
  let integrityViolation: { message: string } | undefined
  try {
    evidence = readEvidence(db, ingress, leases)
  } catch (error) {
    if (!isTaskRootIngressIntegrityError(error)) throw error
    evidence = EMPTY_EVIDENCE
    integrityViolation = { message: error.message }
  }
  const disposition = taskRootIngressDispositionInTransaction(db, {
    taskID: ingress.task_id,
    ingressID: ingress.id,
  })
  let extension: ReturnType<typeof readMissionAcceptanceExtensionOutcome>
  try {
    extension = readMissionAcceptanceExtensionOutcome(db, ingress.task_id, ingressID)
  } catch (error) {
    if (!(error instanceof MissionAcceptanceGapIntegrityError)) throw error
    integrityViolation = { message: error.message }
  }
  const exhaustedReason =
    disposition?.disposition === "exhausted"
      ? readRecordedExhaustedReasonInTransaction(db, disposition.evidence_ids)
      : undefined
  return {
    ...(extension?.outcome.result.kind === "rejected"
      ? { inputRejected: { evidenceIDs: [extension.artifactID] } }
      : {}),
    ...(integrityViolation ? { integrityViolation } : {}),
    ingress: {
      id: ingress.id,
      taskID: ingress.task_id,
      executionEpoch: ingress.execution_epoch,
      sequence: ingress.sequence,
      policyID: ingress.policy_id,
      timeAccepted: ingress.time_accepted,
    },
    policy: {
      id: policy.id,
      semanticTurnLimit: policy.semantic_turn_limit,
      activationLimit: policy.activation_limit,
      ...(policy.absolute_deadline === null ? {} : { absoluteDeadline: policy.absolute_deadline }),
    },
    lifecycle: lifecycleFacts(db, ingress.task_id),
    leases,
    ...(disposition?.disposition === "operator_abandoned"
      ? { operatorAbandoned: { evidenceIDs: disposition.evidence_ids } }
      : {}),
    ...(disposition?.disposition === "exhausted"
      ? {
          exhaustedDisposition: {
            evidenceIDs: disposition.evidence_ids,
            ...(exhaustedReason ? { reason: exhaustedReason } : {}),
          },
        }
      : {}),
    ...evidence,
  }
}

function readRecordedExhaustedReasonInTransaction(
  db: Database.TxOrDb,
  evidenceIDs: readonly string[],
): TaskRootIngressExhaustedReason | undefined {
  for (const id of evidenceIDs) {
    const row = db
      .select({ payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.id, id))
      .get()
    const payload = row?.payload
    if (!payload || typeof payload !== "object") continue
    const context = (payload as { context?: unknown }).context
    if (!context || typeof context !== "object") continue
    const gateReason = (context as { gateReason?: unknown }).gateReason
    if (
      gateReason === "runtime_error" ||
      gateReason === "semantic_limit" ||
      gateReason === "activation_limit" ||
      gateReason === "deadline"
    ) {
      return gateReason
    }
  }
  return undefined
}

export function projectTaskRootIngress(
  ingressID: string,
  now: number,
  readEvidence?: TaskRootIngressEvidenceReader,
): TaskRootIngressProjection {
  return Database.transaction((db) =>
    reduceTaskRootIngressFacts(taskRootIngressFactsInTransaction(db, ingressID, readEvidence), now),
  )
}
