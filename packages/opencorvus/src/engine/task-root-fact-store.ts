import { MissionAcceptanceGapIntegrityError } from "@/mission/acceptance-ledger"
import { applyMissionAcceptanceExtensionAtLease, readMissionAcceptanceExtensionOutcome } from "@/mission/acceptance-extension"
import { Identifier } from "@/id/id"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import {
  MessageTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  SessionTable,
} from "@/session/session.sql"
import { Database, and, asc, desc, eq, lt, sql } from "@/storage/db"
import {
  EngineControlActivationLeaseTable,
  EngineArtifactTable,
  EngineTaskTable,
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  type EngineTaskRootIngressSource,
} from "./engine.sql"
import {
  latestTaskRootIngressLease,
  reduceTaskRootIngressFacts,
  taskRootIngressReleasesHeadOfLine,
  type ActivityOutcomeFact,
  type ActivityRequestFact,
  type AssistantTurnFact,
  type DecisionFact,
  type InteractionFact,
  type TaskLifecycleFact,
  type TaskRootIngressFacts,
  type TaskRootIngressProjection,
} from "./task-root-ingress-reducer"
import {
  currentTaskIngressEpochInTransaction,
  findPendingTaskStopWaveInTransaction,
  listTaskStopWavesInTransaction,
  taskStopCoversIngress,
} from "./task-stop-fence"
import { taskCancellationAuthorityExecutionErrorInTransaction } from "./cancellation-projection"
import {
  isTaskRootIngressIntegrityError,
  TaskRootActivationSupersededError,
  TaskRootIngressIntegrityError,
} from "./task-root-ingress-integrity"
import { orchestratorControlOccurrenceIdentity } from "./control-message-identity"
import { TaskDeletedError, taskDeletedInTransaction } from "./store"
import {
  DEFAULT_TASK_ROOT_INGRESS_POLICY,
  taskRootIngressID,
  taskRootIngressPolicyID,
} from "./task-root-ingress-identity"
export { DEFAULT_TASK_ROOT_INGRESS_POLICY } from "./task-root-ingress-identity"
import { Project } from "@/project/project"
import {
  acquireControlLeaseInTransaction,
  currentControlLeaseInTransaction,
  renewControlLeaseInTransaction,
} from "./control-lease"
import { exactDueTaskWaitForIngressInTransaction, supersedeCurrentTaskWaitsForIngressInTransaction } from "./task-wait"
import {
  taskRootIngressDispositionInTransaction,
  taskRootIngressReconciliationPageInTransaction,
  type TaskRootIngressFrontierCursor,
} from "./task-root-ingress-disposition"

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

export function ensureTaskRootIngressPolicyInTransaction(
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
  executionEpoch: number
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
  input: AcceptTaskRootIngressInput,
): typeof EngineTaskRootIngressTable.$inferSelect {
  if (taskDeletedInTransaction(db, input.taskID)) throw new TaskDeletedError(input.taskID)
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
  const task = db
    .select({ projectID: EngineTaskTable.project_id, sessionID: EngineTaskTable.session_id })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, input.taskID))
    .get()
  if (!task) throw new Error(`Task-root ingress Task does not exist: ${input.taskID}`)
  const currentEpoch = currentTaskIngressEpochInTransaction(db, input.taskID)
  if (currentEpoch !== input.executionEpoch) {
    throw new Error(
      `Task-root source ${input.source}:${input.sourceID} targets epoch ${input.executionEpoch}, current epoch is ${currentEpoch}`,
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
  const previous = db
    .select({ sequence: EngineTaskRootIngressTable.sequence })
    .from(EngineTaskRootIngressTable)
    .where(
      and(
        eq(EngineTaskRootIngressTable.task_id, input.taskID),
        eq(EngineTaskRootIngressTable.execution_epoch, input.executionEpoch),
      ),
    )
    .orderBy(desc(EngineTaskRootIngressTable.sequence))
    .get()
  const id = taskRootIngressID({ taskID: input.taskID, source: input.source, sourceID: input.sourceID })
  db.insert(EngineTaskRootIngressTable)
    .values({
      id,
      task_id: input.taskID,
      project_id: task.projectID,
      execution_epoch: input.executionEpoch,
      sequence: (previous?.sequence ?? 0) + 1,
      source: input.source,
      source_id: input.sourceID,
      inline_payload: input.inlinePayload ?? null,
      policy_id: policyID,
      time_accepted: input.now,
    })
    .run()
  const accepted = db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.id, id)).get()!
  supersedeCurrentTaskWaitsForIngressInTransaction(db, {
    taskID: input.taskID,
    executionEpoch: input.executionEpoch,
    ingressID: accepted.id,
    ...(dueWaitID ? { exceptWaitID: dueWaitID } : {}),
    now: input.now,
  })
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
    ...evidence,
  }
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

export type AcquireTaskRootIngressLeaseResult =
  | { acquired: true; activationID: string; expiresAt: number; predecessorID: string }
  | { acquired: false; projection: TaskRootIngressProjection; blockedByIngressID?: string }

export function acquireTaskRootIngressLease(input: {
  ingressID: string
  ownerOccurrenceID: string
  now: number
  leaseMilliseconds: number
  readEvidence?: TaskRootIngressEvidenceReader
  /** Runtime-owner safety fences must commit atomically with activation. */
  assertControlOwnerInTransaction: (db: Database.TxOrDb) => void
}): AcquireTaskRootIngressLeaseResult {
  if (!Number.isSafeInteger(input.leaseMilliseconds) || input.leaseMilliseconds <= 0) {
    throw new Error("Task-root lease duration must be a positive safe integer")
  }
  return Database.immediateTransaction((db) => {
    const facts = taskRootIngressFactsInTransaction(db, input.ingressID, input.readEvidence)
    const task = db
      .select({ projectID: EngineTaskTable.project_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, facts.ingress.taskID))
      .get()
    if (!task) throw new Error(`Task-root ingress ${input.ingressID} references a missing Task`)
    Project.assertDurableAdmissionOpen(db, task.projectID)
    const projection = reduceTaskRootIngressFacts(facts, input.now)
    if (projection.state !== "ready") return { acquired: false, projection }
    let after: TaskRootIngressFrontierCursor | undefined
    for (;;) {
      const prior = taskRootIngressReconciliationPageInTransaction(db, {
        taskID: facts.ingress.taskID,
        executionEpoch: facts.ingress.executionEpoch,
        beforeSequence: facts.ingress.sequence,
        ...(after ? { after } : {}),
        limit: 32,
      })
      if (prior.scannedCount === 0) break
      for (const candidate of prior.ingresses) {
        const preceding = reduceTaskRootIngressFacts(
          taskRootIngressFactsInTransaction(db, candidate.id, input.readEvidence),
          input.now,
        )
        if (!taskRootIngressReleasesHeadOfLine(preceding)) {
          return { acquired: false, projection, blockedByIngressID: candidate.id }
        }
      }
      if (!prior.next) break
      after = prior.next
    }
    const activationID = Identifier.ascending("activity")
    input.assertControlOwnerInTransaction(db)
    const acquired = acquireControlLeaseInTransaction(db, {
      target: "task_root_ingress",
      targetID: input.ingressID,
      ownerOccurrenceID: input.ownerOccurrenceID,
      now: input.now,
      leaseMilliseconds: input.leaseMilliseconds,
      leaseID: activationID,
      // `ready` after an activation means the reducer has proved that exact
      // activation consumed by immutable assistant/effect receipts. Name it
      // as the superseded physical owner; the primitive remains the one place
      // that decides whether a live lease may be replaced.
      supersedeLeaseID: latestTaskRootIngressLease(facts)?.id,
    })
    if (!acquired.acquired) {
      return {
        acquired: false,
        projection: reduceTaskRootIngressFacts(
          taskRootIngressFactsInTransaction(db, input.ingressID, input.readEvidence),
          input.now,
        ),
      }
    }
    const application = applyMissionAcceptanceExtensionAtLease(db, input.ingressID, acquired.lease.id, input.now)
    if (application?.outcome.result.kind === "rejected")
      return { acquired: false, projection: { state: "input_rejected", evidenceIDs: [application.artifactID] } }
    return {
      acquired: true,
      activationID: acquired.lease.id,
      expiresAt: acquired.lease.expires_at,
      predecessorID: facts.turns.at(-1)?.id ?? facts.ingress.id,
    }
  })
}

export function renewTaskRootIngressLease(input: {
  ingressID: string
  activationID: string
  ownerOccurrenceID: string
  now: number
  expiresAt: number
}): void {
  if (input.expiresAt <= input.now) throw new Error("Task-root lease renewal must extend into the future")
  Database.immediateTransaction((db) => {
    const ingress = db
      .select({ projectID: EngineTaskTable.project_id })
      .from(EngineTaskRootIngressTable)
      .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, EngineTaskRootIngressTable.task_id))
      .where(eq(EngineTaskRootIngressTable.id, input.ingressID))
      .get()
    if (!ingress) throw new Error(`Task-root ingress ${input.ingressID} has no Project authority`)
    Project.assertDurableAdmissionOpen(db, ingress.projectID)
    const fence = assertTaskRootActivationLeaseFenceInTransaction(db, {
      activationID: input.activationID,
      now: input.now,
    })
    if (fence.ingressID !== input.ingressID || fence.ownerOccurrenceID !== input.ownerOccurrenceID) {
      throw new Error(`Task-root activation fence rejected lease renewal ${input.activationID}`)
    }
    renewControlLeaseInTransaction(db, {
      target: "task_root_ingress",
      targetID: input.ingressID,
      leaseID: input.activationID,
      ownerOccurrenceID: input.ownerOccurrenceID,
      now: input.now,
      expiresAt: input.expiresAt,
    })
  })
}

export function assertTaskRootActivationLeaseFenceInTransaction(
  db: Database.TxOrDb,
  input: { activationID: string; now: number; allowAcceptedActivitySettlement?: boolean },
): { ingressID: string; taskID: string; ownerOccurrenceID: string; expiresAt: number } {
  const lease = db
    .select()
    .from(EngineControlActivationLeaseTable)
    .where(eq(EngineControlActivationLeaseTable.id, input.activationID))
    .get()
  if (!lease || lease.target !== "task_root_ingress") {
    throw new Error(`Task-root activation fence rejected unknown activation ${input.activationID}`)
  }
  const latest = currentControlLeaseInTransaction(db, "task_root_ingress", lease.target_id)
  const ingress = db
    .select()
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.id, lease.target_id))
    .get()
  if (!ingress) throw new Error(`Task-root activation ${input.activationID} has no accepted ingress`)
  if (taskDeletedInTransaction(db, ingress.task_id)) throw new TaskDeletedError(ingress.task_id)
  const stops = listTaskStopWavesInTransaction(db, ingress.task_id)
  const stoppedIngress = stops.some(
    (wave) =>
      wave.settledEventID !== undefined &&
      taskStopCoversIngress(wave, { executionEpoch: ingress.execution_epoch, sequence: ingress.sequence }),
  )
  const pendingStop = findPendingTaskStopWaveInTransaction(db, ingress.task_id)
  const policy = db
    .select({ absoluteDeadline: EngineTaskRootIngressPolicyTable.absolute_deadline })
    .from(EngineTaskRootIngressPolicyTable)
    .where(eq(EngineTaskRootIngressPolicyTable.id, ingress.policy_id))
    .get()
  if (!policy) throw new Error(`Task-root ingress ${ingress.id} references missing policy ${ingress.policy_id}`)
  const activationMessages = db
    .select()
    .from(MessageTable)
    .where(sql`json_extract(${MessageTable.data}, '$.activationID') = ${input.activationID}`)
    .all()
  const activationConsumed = activationMessages.some((row) => {
    const message = row.data as {
      role?: string
      time?: { completed?: number }
      finish?: string
      error?: unknown
    }
    if (message.role !== "assistant" || !message.time?.completed) return false
    const toolRequests = db
      .select({ id: ToolPartRequestTable.id })
      .from(ToolPartRequestTable)
      .where(eq(ToolPartRequestTable.message_id, row.id))
      .all()
    const providerRequests = db
      .select({ id: ProviderActivityRequestTable.id })
      .from(ProviderActivityRequestTable)
      .where(eq(ProviderActivityRequestTable.assistant_message_id, row.id))
      .all()
    const outstandingTool = toolRequests.some(
      (request) =>
        !db
          .select({ id: ToolPartOutcomeTable.id })
          .from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, request.id))
          .get(),
    )
    const outstandingProvider = providerRequests.some(
      (request) =>
        !db
          .select({ id: ProviderActivityOutcomeTable.id })
          .from(ProviderActivityOutcomeTable)
          .where(eq(ProviderActivityOutcomeTable.request_id, request.id))
          .get(),
    )
    return !outstandingTool && !outstandingProvider && (Boolean(message.error) || !message.finish?.includes("tool"))
  })
  if (
    latest?.id !== lease.id ||
    (!input.allowAcceptedActivitySettlement && lease.expires_at <= input.now) ||
    (!input.allowAcceptedActivitySettlement &&
      policy.absoluteDeadline !== null &&
      input.now >= policy.absoluteDeadline) ||
    activationConsumed ||
    stoppedIngress ||
    (pendingStop !== undefined && !input.allowAcceptedActivitySettlement)
  ) {
    const permanent = activationConsumed || stoppedIngress || latest?.id !== lease.id
    const detail =
      `Task-root activation fence rejected ${input.activationID}; ` +
      `latest=${latest?.id ?? "none"} expiry=${lease.expires_at} deadline=${policy.absoluteDeadline ?? "none"} consumed=${activationConsumed} stopped=${stoppedIngress} pendingStop=${pendingStop?.requestEventID ?? "none"}`
    if (!permanent) {
      const cancellation = taskCancellationAuthorityExecutionErrorInTransaction(
        db,
        ingress.task_id,
        `Task-root activation ${input.activationID}`,
      )
      if (cancellation) throw cancellation
    }
    throw permanent ? new TaskRootActivationSupersededError(ingress.id, detail) : new Error(detail)
  }
  return {
    ingressID: ingress.id,
    taskID: ingress.task_id,
    ownerOccurrenceID: lease.owner_occurrence_id,
    expiresAt: lease.expires_at,
  }
}

export function assertTaskRootAssistantActivationFenceInTransaction(
  db: Database.TxOrDb,
  input: {
    assistantMessageID: string
    now: number
    candidate?: { sessionID: string; parentID: string; activationID: string }
    allowAcceptedActivitySettlement?: boolean
  },
): void {
  const message = db
    .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
    .from(MessageTable)
    .where(eq(MessageTable.id, input.assistantMessageID))
    .get()
  const activationID =
    input.candidate?.activationID ??
    (message?.data && typeof message.data === "object" && "activationID" in message.data
      ? (message.data as { activationID?: unknown }).activationID
      : undefined)
  if (activationID === undefined) return
  if (typeof activationID !== "string" || !activationID) {
    throw new Error(`Assistant Message ${input.assistantMessageID} has invalid Task-root activation identity`)
  }
  let acceptedActivitySettlementRequired = false
  let fence: ReturnType<typeof assertTaskRootActivationLeaseFenceInTransaction>
  try {
    fence = assertTaskRootActivationLeaseFenceInTransaction(db, { activationID, now: input.now })
  } catch (strictFenceError) {
    if (!input.allowAcceptedActivitySettlement) throw strictFenceError
    fence = assertTaskRootActivationLeaseFenceInTransaction(db, {
      activationID,
      now: input.now,
      allowAcceptedActivitySettlement: true,
    })
    acceptedActivitySettlementRequired = true
  }
  const task = db
    .select({ sessionID: EngineTaskTable.session_id, projectID: EngineTaskTable.project_id })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, fence.taskID))
    .get()
  const assistant = input.candidate ?? (message?.data as { parentID?: unknown } | undefined)
  const sessionID = input.candidate?.sessionID ?? message?.sessionID
  const session =
    typeof sessionID === "string"
      ? db
          .select({ parentID: SessionTable.parent_id, projectID: SessionTable.project_id, kind: SessionTable.kind })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
      : undefined
  if (
    !task?.sessionID ||
    !session ||
    session.parentID !== task.sessionID ||
    session.projectID !== task.projectID ||
    session.kind !== "orchestrator" ||
    typeof assistant?.parentID !== "string"
  ) {
    throw new Error(`Assistant Message ${input.assistantMessageID} is outside Task-root activation ${activationID}`)
  }
  const parent = db
    .select({ data: MessageTable.data, sessionID: MessageTable.session_id })
    .from(MessageTable)
    .where(eq(MessageTable.id, assistant.parentID))
    .get()
  const control = (
    parent?.data as
      | { extra?: { orchestrator_control_ingress?: { ingress_id?: unknown; predecessor_id?: unknown } } }
      | undefined
  )?.extra?.orchestrator_control_ingress
  if (
    parent?.sessionID !== sessionID ||
    control?.ingress_id !== fence.ingressID ||
    typeof control.predecessor_id !== "string" ||
    orchestratorControlOccurrenceIdentity(fence.ingressID, control.predecessor_id).messageID !== assistant.parentID
  ) {
    throw new Error(`Assistant Message ${input.assistantMessageID} has invalid Task-root continuation parent`)
  }
  // These reject the write, which is the safety half and must stay. They are
  // typed so the Orchestrator can tell an integrity conflict — a durable,
  // operator-gated condition the control plane already reduces to `blocked` —
  // apart from an ordinary execution fault, and therefore stop terminally
  // failing the whole Task over one refused append.
  const peers = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(sql`json_extract(${MessageTable.data}, '$.activationID') = ${activationID}`)
    .all()
  if (peers.some((peer) => peer.id !== input.assistantMessageID)) {
    throw new TaskRootIngressIntegrityError(
      fence.ingressID,
      `Task-root activation ${activationID} has multiple assistant Messages`,
    )
  }
  // A compaction summary is a legitimate system-authored sibling: the
  // compaction writer parents it under the newest user Message, which in an
  // Orchestrator Session is the just-written control occurrence. It carries no
  // activation, no decisions and no Tool requests, so it cannot be the second
  // *turn* this conflict exists to refuse. Counting it here rejected the real
  // activation assistant — killing the Turn — while the summary itself passed
  // unfenced (no activationID), which inverted the guarantee: every Session
  // long enough to compact lost its Task to this check.
  // `IS` rather than `=`: a sibling missing its author field entirely must
  // stay counted, and under three-valued logic `NULL = 'compaction'` would
  // drop the whole row from the conflict instead of failing the exemption.
  const siblingAssistants = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      sql`json_extract(${MessageTable.data}, '$.role') = 'assistant' AND json_extract(${MessageTable.data}, '$.parentID') = ${assistant.parentID}
        AND NOT (json_extract(${MessageTable.data}, '$.author') IS 'compaction' AND json_extract(${MessageTable.data}, '$.activationID') IS NULL)`,
    )
    .all()
  if (siblingAssistants.some((peer) => peer.id !== input.assistantMessageID)) {
    throw new TaskRootIngressIntegrityError(
      fence.ingressID,
      `Task-root continuation ${assistant.parentID} has multiple assistant Messages`,
    )
  }
  if (acceptedActivitySettlementRequired) {
    const providerRequests = db
      .select({ id: ProviderActivityRequestTable.id })
      .from(ProviderActivityRequestTable)
      .where(eq(ProviderActivityRequestTable.assistant_message_id, input.assistantMessageID))
      .all()
    const toolRequests = db
      .select({ id: ToolPartRequestTable.id })
      .from(ToolPartRequestTable)
      .where(eq(ToolPartRequestTable.message_id, input.assistantMessageID))
      .all()
    const providerSettled = providerRequests.every((request) =>
      Boolean(
        db
          .select({ id: ProviderActivityOutcomeTable.id })
          .from(ProviderActivityOutcomeTable)
          .where(eq(ProviderActivityOutcomeTable.request_id, request.id))
          .get(),
      ),
    )
    const toolsSettled = toolRequests.every((request) =>
      Boolean(
        db
          .select({ id: ToolPartOutcomeTable.id })
          .from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, request.id))
          .get(),
      ),
    )
    if (providerRequests.length + toolRequests.length === 0 || !providerSettled || !toolsSettled) {
      throw new Error(
        `Task-root assistant ${input.assistantMessageID} cannot settle before every accepted activity has an exact outcome`,
      )
    }
  }
}

export function listTaskRootIngresses(taskID: string, executionEpoch: number) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineTaskRootIngressTable)
      .where(
        and(
          eq(EngineTaskRootIngressTable.task_id, taskID),
          eq(EngineTaskRootIngressTable.execution_epoch, executionEpoch),
        ),
      )
      .orderBy(asc(EngineTaskRootIngressTable.sequence), asc(EngineTaskRootIngressTable.id))
      .all(),
  )
}
