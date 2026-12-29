import { applyMissionAcceptanceExtensionAtLease } from "@/mission/acceptance-extension"
import { Identifier } from "@/id/id"
import { completedReplyPredicateSql } from "@/session/completed-reply"
import {
  MessageTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
  SessionTable,
} from "@/session/session.sql"
import { Database, and, asc, count, eq, sql } from "@/storage/db"
import {
  EngineControlActivationLeaseTable,
  EngineTaskTable,
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
} from "./engine.sql"
import {
  latestTaskRootIngressLease,
  reduceTaskRootIngressFacts,
  taskRootIngressReleasesHeadOfLine,
  type TaskRootIngressProjection,
} from "./task-root-ingress-reducer"
import { listTaskStopWavesInTransaction, taskStopCoversIngress } from "./task-stop-fence"
import { taskStopExecutionError } from "./cancellation-projection"
import { TaskRootActivationSupersededError, TaskRootIngressIntegrityError } from "./task-root-ingress-integrity"
import { orchestratorControlOccurrenceIdentity } from "./control-message-identity"
import { requireExecutableTask } from "./task"
import { TaskDeletedError, taskDeletedInTransaction } from "./store"
import { Project } from "@/project/project"
import {
  acquireControlLeaseInTransaction,
  controlLeaseAuthorityInTransaction,
  isActiveControlLease,
  releaseControlLeaseInTransaction,
  renewControlLeaseInTransaction,
} from "./control-lease"
import { taskRootIngressReconciliationPageInTransaction, type TaskRootIngressFrontierCursor } from "./task-root-ingress-disposition"
import {
  type TaskRootIngressEvidenceReader,
  taskRootIngressFactsInTransaction,
} from "./task-root-ingress-facts"

export { DEFAULT_TASK_ROOT_INGRESS_POLICY } from "./task-root-ingress-identity"
export {
  type TaskRootIngressEvidence, type TaskRootIngressEvidenceReader, type AcceptTaskRootIngressInput,
  acceptTaskRootIngressInTransaction, taskRootIngressLeasesInTransaction, taskRootIngressFactsInTransaction,
  projectTaskRootIngress,
} from "./task-root-ingress-facts"

export type AcquireTaskRootIngressLeaseResult =
  | { acquired: true; activationID: string; expiresAt: number; predecessorID: string }
  | { acquired: false; projection: TaskRootIngressProjection; blockedByIngressID?: string }

export function acquireTaskRootIngressLease(input: {
  ingressID: string
  ownerOccurrenceID: string
  now?: number
  leaseMilliseconds: number
  readEvidence?: TaskRootIngressEvidenceReader
  /** Runtime-owner safety fences must commit atomically with activation. */
  assertControlOwnerInTransaction: (db: Database.TxOrDb) => void
}): AcquireTaskRootIngressLeaseResult {
  if (!Number.isSafeInteger(input.leaseMilliseconds) || input.leaseMilliseconds <= 0) {
    throw new Error("Task-root lease duration must be a positive safe integer")
  }
  return Database.immediateTransaction((db) => {
    const now = Date.now()
    const facts = taskRootIngressFactsInTransaction(db, input.ingressID, input.readEvidence)
    const task = requireExecutableTask(db, facts.ingress.taskID)
    Project.assertDurableAdmissionOpen(db, task.project_id)
    const projection = reduceTaskRootIngressFacts(facts, now)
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
          now,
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
      now,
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
          now,
        ),
      }
    }
    const application = applyMissionAcceptanceExtensionAtLease(db, input.ingressID, acquired.lease.id, now)
    if (application?.outcome.result.kind === "rejected") {
      releaseControlLeaseInTransaction(db, {
        target: "task_root_ingress",
        targetID: input.ingressID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID: acquired.lease.owner_occurrence_id,
        now,
      })
      return { acquired: false, projection: { state: "input_rejected", evidenceIDs: [application.artifactID] } }
    }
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
  leaseMilliseconds: number
}): number {
  return Database.immediateTransaction((db) => {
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
      now: Date.now(),
    })
    if (fence.ingressID !== input.ingressID || fence.ownerOccurrenceID !== input.ownerOccurrenceID) {
      throw new Error(`Task-root activation fence rejected lease renewal ${input.activationID}`)
    }
    return renewControlLeaseInTransaction(db, {
      target: "task_root_ingress",
      targetID: input.ingressID,
      leaseID: input.activationID,
      ownerOccurrenceID: input.ownerOccurrenceID,
      leaseMilliseconds: input.leaseMilliseconds,
    })
  })
}

// Each request has at most one outcome. A final reply can have no activities,
// but an expired lease can only finish activities it previously accepted.
function assistantActivityState(db: Database.TxOrDb, messageID: string) {
  const tools = db
    .select({ total: count(), settled: count(ToolPartOutcomeTable.id) })
    .from(ToolPartRequestTable)
    .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
    .where(eq(ToolPartRequestTable.message_id, messageID))
    .get()!
  const providers = db
    .select({ total: count(), settled: count(ProviderActivityOutcomeTable.id) })
    .from(ProviderActivityRequestTable)
    .leftJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
    .where(eq(ProviderActivityRequestTable.assistant_message_id, messageID))
    .get()!
  if (tools.total !== tools.settled || providers.total !== providers.settled) return "pending"
  return tools.total + providers.total > 0 ? "settled" : "empty"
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
  const latest = controlLeaseAuthorityInTransaction(db, "task_root_ingress", lease.target_id)
  const ingress = db
    .select()
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.id, lease.target_id))
    .get()
  if (!ingress) throw new Error(`Task-root activation ${input.activationID} has no accepted ingress`)
  if (taskDeletedInTransaction(db, ingress.task_id)) throw new TaskDeletedError(ingress.task_id)
  requireExecutableTask(db, ingress.task_id)
  const stops = listTaskStopWavesInTransaction(db, ingress.task_id)
  // Later stop waves also cover older prefixes. Keep the first request
  // that actually stopped this ingress, even after its lease was handed back.
  const frontier = { executionEpoch: ingress.execution_epoch, sequence: ingress.sequence }
  const settledStop = stops.find(wave => wave.settledEventID && taskStopCoversIngress(wave, frontier))
  const pendingStop = stops.find((wave) => !wave.settledEventID)
  const policy = db
    .select({ absoluteDeadline: EngineTaskRootIngressPolicyTable.absolute_deadline })
    .from(EngineTaskRootIngressPolicyTable)
    .where(eq(EngineTaskRootIngressPolicyTable.id, ingress.policy_id))
    .get()
  if (!policy) throw new Error(`Task-root ingress ${ingress.id} references missing policy ${ingress.policy_id}`)
  const activationConsumed = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        sql`json_extract(${MessageTable.data}, '$.activationID') = ${input.activationID}`,
        completedReplyPredicateSql({
          data: sql`${MessageTable.data}`,
          messageID: sql`${MessageTable.id}`,
          userMessageID: sql`json_extract(${MessageTable.data}, '$.parentID')`,
          includeFailedReply: true,
        }),
      ),
    )
    .all()
    .some((row) => assistantActivityState(db, row.id) !== "pending")
  if (
    latest?.lease.id !== lease.id ||
    (!input.allowAcceptedActivitySettlement && !isActiveControlLease(latest, input.now)) ||
    (!input.allowAcceptedActivitySettlement &&
      policy.absoluteDeadline !== null &&
      input.now >= policy.absoluteDeadline) ||
    activationConsumed ||
    settledStop ||
    (pendingStop !== undefined && !input.allowAcceptedActivitySettlement)
  ) {
    const superseded = activationConsumed || latest?.lease.id !== lease.id
    const stop = settledStop ?? pendingStop
    if (!superseded && stop && stop.requestEventID !== stop.settledEventID && taskStopCoversIngress(stop, frontier)) {
      throw taskStopExecutionError(ingress.task_id, stop, `Task-root activation ${input.activationID}`, ingress.id)
    }
    const permanent = superseded || settledStop !== undefined || latest.released
    const detail =
      `Task-root activation fence rejected ${input.activationID}; ` +
      `latest=${latest?.lease.id ?? "none"} released=${latest?.released} expiry=${lease.expires_at} deadline=${policy.absoluteDeadline ?? "none"} consumed=${activationConsumed} stopped=${Boolean(settledStop)} pendingStop=${pendingStop?.requestEventID ?? "none"}`
    throw permanent ? new TaskRootActivationSupersededError(ingress.id, detail) : new Error(detail)
  }
  return {
    ingressID: ingress.id,
    taskID: ingress.task_id,
    ownerOccurrenceID: lease.owner_occurrence_id,
    expiresAt: lease.expires_at,
  }
}

export function isTaskRootActivationConsumedByOwnReplyInTransaction(
  db: Database.TxOrDb,
  input: { ingressID: string; activationID: string },
): boolean {
  const lease = db
    .select()
    .from(EngineControlActivationLeaseTable)
    .where(eq(EngineControlActivationLeaseTable.id, input.activationID))
    .get()
  if (!lease || lease.target !== "task_root_ingress" || lease.target_id !== input.ingressID) return false
  const latest = controlLeaseAuthorityInTransaction(db, "task_root_ingress", lease.target_id)
  if (!latest || latest.lease.id !== lease.id || latest.released) return false
  const ingress = db
    .select()
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.id, lease.target_id))
    .get()
  if (!ingress || taskDeletedInTransaction(db, ingress.task_id)) return false
  const stops = listTaskStopWavesInTransaction(db, ingress.task_id)
  const stoppedIngress = stops.some(
    (wave) =>
      wave.settledEventID !== undefined &&
      taskStopCoversIngress(wave, { executionEpoch: ingress.execution_epoch, sequence: ingress.sequence }),
  )
  if (stoppedIngress || stops.some((wave) => !wave.settledEventID)) return false
  return db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        sql`json_extract(${MessageTable.data}, '$.activationID') = ${input.activationID}`,
        completedReplyPredicateSql({
          data: sql`${MessageTable.data}`,
          messageID: sql`${MessageTable.id}`,
          userMessageID: sql`json_extract(${MessageTable.data}, '$.parentID')`,
          includeFailedReply: true,
        }),
      ),
    )
    .all()
    .some((row) => assistantActivityState(db, row.id) !== "pending")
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
  if (acceptedActivitySettlementRequired && assistantActivityState(db, input.assistantMessageID) !== "settled") {
    throw new Error(
      `Task-root assistant ${input.assistantMessageID} cannot settle before every accepted activity has an exact outcome`,
    )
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
