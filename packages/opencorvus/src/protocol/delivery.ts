import {
  SchedulerMessageConflictError,
  dispositionAfterOpening,
  schedulerEnvelopeBoundary,
  missionSchedulerOccurrenceDispositionForEnvelopeInTransaction,
  type SchedulerDeliveryReceipt,
  schedulerDeliveryIdentity,
  encodeSchedulerEndpoint,
  decodeSchedulerEndpoint,
  endpointRecipient,
  requireEndpointAuthority,
  requireReplyAuthority,
  schedulerSourceBodyInTransaction,
} from "./delivery-authority"
import { SCHEDULER_MESSAGE_EVENT_TYPE, schedulerDeliveryIsCurrentUnresolvedHead, schedulerDeliveryHeadIsDueAndUnleased } from "./scheduler-delivery-frontier"
import { createHash } from "node:crypto"
import z from "zod"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { settledRecoveryReplyExistsInTransaction } from "@/session/completed-reply"
import {
  and,
  asc,
  Database,
  eq,
  inArray,
  sql,
} from "@/storage/db"
import { ProtocolDeliveryReceiptTable, ProtocolEventTable, ProtocolInboxTable } from "./protocol.sql"
import { projectProtocolDeliveryInTransaction, type ProtocolDeliveryRow } from "./delivery-projection"
import { acquireControlLeaseInTransaction, activeControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { ProtocolInboxDeliveryResult, SchedulerEndpoint, SchedulerMessageKind, SchedulerMessagePayload } from "./schema"
import { ProtocolStore } from "./store"
import {
  activeSchedulerMissionOpenedEventIDSql,
  completedSchedulerWakeReplyExistsInTransaction,
  schedulerSessionWakeHasActiveOccurrenceSql,
  schedulerSessionWakeHasNoSettledReplySql,
  schedulerWakeMessageMatchesInTransaction,
} from "./session-wake-state"

const SCHEDULER_WAKE_RECOVERY_PAGE_LIMIT = 64

export {
  SchedulerMessageConflictError,
  MissionSchedulerOccurrenceClosedError,
  type MissionSchedulerOccurrenceDisposition,
  missionSchedulerOccurrenceDispositionForEnvelope,
  missionSchedulerOccurrenceDisposition,
  assertMissionSchedulerOccurrenceAdmission,
  type SchedulerDeliveryReceipt,
  schedulerTargetOccurrenceIdentity,
  assertSchedulerTargetOccurrenceAvailableInTransaction,
  encodeSchedulerEndpoint,
  decodeSchedulerEndpoint,
  renderSchedulerParticipantMessage,
  taskSchedulerEndpoint,
  owningMissionSchedulerEndpoint,
  schedulerSourceBodyInTransaction,
} from "./delivery-authority"

function parseDeliveryRow(row: ProtocolDeliveryRow) {
  return {
    id: row.id,
    envelopeID: row.envelope_id,
    actor: row.actor,
    actorID: row.actor_id,
    status: row.status,
    leaseOwner: row.lease_owner ?? undefined,
    leaseUntil: row.lease_until ?? undefined,
    attempt: row.attempt,
    visibleAt: row.visible_at,
    lastError: row.last_error ?? undefined,
    deliveryResult: row.delivery_result ?? undefined,
    timeCompleted: row.time_completed ?? undefined,
  }
}

function requireDeliveryResultOccurrence(
  db: Database.TxOrDb,
  inbox: ProtocolDeliveryRow,
  result: z.infer<typeof ProtocolInboxDeliveryResult>,
) {
  if (result.kind === "dead_letter") return
  if (result.kind === "mission_closed") {
    const disposition =
      inbox.actor === "session"
        ? missionSchedulerOccurrenceDispositionForEnvelopeInTransaction(db, inbox.actor_id, inbox.envelope_id)
        : undefined
    if (disposition?.kind !== "mission_closed" || disposition.closureEventID !== result.closure_event_id) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler inbox ${inbox.id} mission_closed result does not name the first closure of its enqueue-time Mission occurrence.`,
        eventID: inbox.envelope_id,
      })
    }
    return
  }
  if (result.kind === "session_wake") {
    if (
      inbox.actor !== "session" ||
      !schedulerWakeMessageMatchesInTransaction(db, {
        sessionID: inbox.actor_id,
        messageID: result.message_id,
        eventID: inbox.envelope_id,
        inboxID: inbox.id,
      })
    ) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler inbox ${inbox.id} ${result.kind} result does not name its exact Message occurrence in the recipient Session.`,
        eventID: inbox.envelope_id,
      })
    }
    return
  }
  const message = db
    .select({ id: MessageTable.id, data: MessageTable.data })
    .from(MessageTable)
    .where(eq(MessageTable.id, result.message_id))
    .get()
  const ingress = db
    .select()
    .from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.id, result.ingress_id))
    .get()
  const messageData = message?.data as
    | {
        extra?: {
          task_root_message?: {
            taskID?: string
            kind?: string
            schedulerDelivery?: { eventID?: string; inboxID?: string }
          }
        }
      }
    | undefined
  const provenance = messageData?.extra?.task_root_message
  if (
    inbox.actor !== "task" ||
    !message ||
    !ingress ||
    ingress.task_id !== inbox.actor_id ||
    ingress.source !== "message" ||
    ingress.source_id !== result.message_id ||
    provenance?.taskID !== inbox.actor_id ||
    provenance.schedulerDelivery?.eventID !== inbox.envelope_id ||
    provenance.schedulerDelivery.inboxID !== inbox.id ||
    !["mission", "orchestrator"].includes(provenance.kind ?? "")
  ) {
    throw new SchedulerMessageConflictError({
      message: `Scheduler inbox ${inbox.id} task_ingress result does not name its exact Message and accepted ingress occurrence in the recipient Task.`,
      eventID: inbox.envelope_id,
    })
  }
}

export function enqueueSchedulerMessageInTransaction(
  db: Database.TxOrDb,
  input: {
    invocationID: string
    kind: z.input<typeof SchedulerMessageKind>
    source: z.input<typeof SchedulerEndpoint>
    target: z.input<typeof SchedulerEndpoint>
    subject: string
    sourceMessageID?: string
    sourcePartID?: string
    sourceSettlementEventID?: string
    correlationID?: string
    threadID?: string
    replyTo?: string
    now?: number
  },
): SchedulerDeliveryReceipt {
  Database.requireActiveTransaction("enqueueSchedulerMessageInTransaction")
  const source = SchedulerEndpoint.parse(input.source)
  const target = SchedulerEndpoint.parse(input.target)
  const kind = SchedulerMessageKind.parse(input.kind)
  requireEndpointAuthority(db, source, target)
  const sourceBody = schedulerSourceBodyInTransaction(db, {
    source,
    sourceMessageID: input.sourceMessageID,
    sourcePartID: input.sourcePartID,
    sourceSettlementEventID: input.sourceSettlementEventID,
  })
  const sourceBodySHA256 = createHash("sha256").update(sourceBody).digest("hex")
  const correlationID = input.correlationID?.trim() || input.invocationID
  const threadID = input.threadID?.trim() || correlationID
  const { eventID, inboxID } = schedulerDeliveryIdentity({
    invocationID: input.invocationID,
    kind,
    source,
    target,
  })
  const recipient = endpointRecipient(target)
  const expectedEventKind = kind === "request" ? "command" : kind === "reply" ? "reply" : "event"
  // Session aggregates own their identity in aggregate_id; only Task envelopes carry a related root Session.
  const expectedSessionID = target.kind === "mission_scheduler" ? null : target.root_session_id
  const expectedCausationID = input.replyTo ?? input.sourceSettlementEventID ?? null
  requireReplyAuthority({
    db,
    kind,
    source,
    target,
    replyTo: input.replyTo,
    correlationID,
    threadID,
  })
  const existingInbox = db.select().from(ProtocolInboxTable).where(eq(ProtocolInboxTable.id, inboxID)).get()
  const existingEvent = db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.id, eventID)).get()
  if (existingInbox || existingEvent) {
    if (
      !existingInbox ||
      !existingEvent ||
      existingInbox.envelope_id !== eventID ||
      existingInbox.actor !== recipient.actor ||
      existingInbox.actor_id !== recipient.actorID ||
      existingEvent.kind !== expectedEventKind ||
      existingEvent.type !== SCHEDULER_MESSAGE_EVENT_TYPE ||
      existingEvent.aggregate_type !== recipient.aggregate ||
      existingEvent.aggregate_id !== recipient.aggregateID ||
      existingEvent.task_id !== null ||
      existingEvent.session_id !== expectedSessionID ||
      existingEvent.source !== encodeSchedulerEndpoint(source) ||
      existingEvent.target !== encodeSchedulerEndpoint(target) ||
      existingEvent.correlation_id !== correlationID ||
      existingEvent.causation_id !== expectedCausationID ||
      existingEvent.reply_to !== (input.replyTo ?? null)
    ) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler invocation ${input.invocationID} conflicts with its persisted delivery.`,
        eventID,
      })
    }
    const parsedPayload = SchedulerMessagePayload.safeParse(existingEvent.payload)
    if (!parsedPayload.success) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler invocation ${input.invocationID} conflicts with its persisted delivery.`,
        eventID,
      })
    }
    const payload = parsedPayload.data
    if (
      payload.invocation_id !== input.invocationID ||
      payload.message_kind !== kind ||
      payload.thread_id !== threadID ||
      payload.subject !== input.subject ||
      payload.source_message_id !== input.sourceMessageID ||
      payload.source_part_id !== input.sourcePartID ||
      payload.source_settlement_event_id !== input.sourceSettlementEventID ||
      payload.source_body_sha256 !== sourceBodySHA256
    ) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler invocation ${input.invocationID} was replayed with different content.`,
        eventID,
      })
    }
    return {
      eventID,
      inboxID,
      threadID: payload.thread_id,
      status: projectProtocolDeliveryInTransaction(db, existingInbox).status,
      replayed: true,
    }
  }
  const now = input.now ?? Date.now()
  const payload = SchedulerMessagePayload.parse({
    protocol: "scheduler-message-v4",
    invocation_id: input.invocationID,
    message_kind: kind,
    thread_id: threadID,
    source_message_id: input.sourceMessageID,
    source_part_id: input.sourcePartID,
    source_settlement_event_id: input.sourceSettlementEventID,
    source_body_sha256: sourceBodySHA256,
    subject: input.subject,
  })
  ProtocolStore.appendEventInTransaction({
    id: eventID,
    kind: expectedEventKind,
    type: SCHEDULER_MESSAGE_EVENT_TYPE,
    aggregate: recipient.aggregate,
    aggregate_id: recipient.aggregateID,
    // Scheduler endpoint encoding is the immutable Task identity. Keeping this
    // optional projection null prevents physical Task deletion from cascading
    // away the scheduler audit event and its typed inbox disposition.
    task_id: null,
    session_id: expectedSessionID,
    source: encodeSchedulerEndpoint(source),
    target: encodeSchedulerEndpoint(target),
    correlation_id: correlationID,
    causation_id: expectedCausationID,
    reply_to: input.replyTo ?? null,
    emitted_at: now,
    payload,
  })
  db.insert(ProtocolInboxTable)
    .values({
      id: inboxID,
      envelope_id: eventID,
      actor: recipient.actor,
      actor_id: recipient.actorID,
      visible_at: now,
      time_created: now,
    })
    .run()
  return {
    eventID,
    inboxID,
    threadID,
    status: "pending",
    replayed: false,
  }
}

function findSchedulerDelivery(inboxID: string) {
  const row = Database.use((db) => {
    const persisted = db.select().from(ProtocolInboxTable).where(eq(ProtocolInboxTable.id, inboxID)).get()
    return persisted ? projectProtocolDeliveryInTransaction(db, persisted) : undefined
  })
  if (!row) return undefined
  const event = ProtocolStore.requireEvent(row.envelope_id)
  if (event.type !== SCHEDULER_MESSAGE_EVENT_TYPE || !event.target) {
    throw new Error(`Protocol inbox ${inboxID} does not reference a scheduler message`)
  }
  return {
    ...parseDeliveryRow(row),
    event,
    source: decodeSchedulerEndpoint(event.source),
    target: decodeSchedulerEndpoint(event.target),
    message: SchedulerMessagePayload.parse(event.payload),
  }
}

export function requireSchedulerDelivery(inboxID: string) {
  const delivery = findSchedulerDelivery(inboxID)
  if (!delivery) throw new Error(`Scheduler delivery not found: ${inboxID}`)
  return delivery
}

export function claimNextSchedulerDelivery(input: {
  actor: "task" | "session"
  actorID: string
  ownerID: string
  leaseMilliseconds: number
  now?: number
}) {
  // The preceding delivery can settle while this writer is waiting for its turn.
  return Database.immediateTransaction((db) => {
    const now = input.now ?? Date.now()
    const row = db
      .select({ inbox: ProtocolInboxTable })
      .from(ProtocolInboxTable)
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .where(
        and(
          eq(ProtocolInboxTable.actor, input.actor),
          eq(ProtocolInboxTable.actor_id, input.actorID),
          eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
          schedulerDeliveryIsCurrentUnresolvedHead(),
          schedulerDeliveryHeadIsDueAndUnleased(now),
        ),
      )
      .orderBy(asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id))
      .limit(1)
      .get()?.inbox
    if (!row) return undefined
    const acquired = acquireControlLeaseInTransaction(db, {
      target: "protocol_delivery",
      targetID: row.id,
      ownerOccurrenceID: input.ownerID,
      now,
      leaseMilliseconds: input.leaseMilliseconds,
    })
    if (acquired.acquired) return parseDeliveryRow(projectProtocolDeliveryInTransaction(db, row, now))
  })
}

export function settleSchedulerDeliveryInTransaction(
  db: Database.TxOrDb,
  input: { inboxID: string; ownerID: string; result: z.input<typeof ProtocolInboxDeliveryResult>; now?: number },
) {
  Database.requireActiveTransaction("settleSchedulerDeliveryInTransaction")
  const now = input.now ?? Date.now()
  const result = ProtocolInboxDeliveryResult.parse(input.result)
  const current = db.select().from(ProtocolInboxTable).where(eq(ProtocolInboxTable.id, input.inboxID)).get()
  if (!current) throw new Error(`Scheduler delivery not found: ${input.inboxID}`)
  const projected = projectProtocolDeliveryInTransaction(db, current, now)
  requireDeliveryResultOccurrence(db, projected, result)
  if (projected.delivery_result) {
    if (JSON.stringify(projected.delivery_result) !== JSON.stringify(result)) {
      throw new Error(`Scheduler delivery ${input.inboxID} conflicts with its immutable terminal receipt`)
    }
    return parseDeliveryRow(projected)
  }
  const lease = activeControlLeaseInTransaction(db, "protocol_delivery", input.inboxID, now)?.lease
  if (
    projected.status !== "leased" ||
    projected.lease_owner !== input.ownerID ||
    !lease ||
    lease.owner_occurrence_id !== input.ownerID
  )
    throw new Error(`Scheduler delivery ${input.inboxID} is not leased by ${input.ownerID}`)
  db.insert(ProtocolDeliveryReceiptTable)
    .values({ id: Identifier.ascending("protocol_inbox"), inbox_id: input.inboxID, receipt: result, time_created: now })
    .run()
  const releaseNow = Math.max(now, lease.time_activated)
  if (releaseNow < lease.expires_at) {
    releaseControlLeaseInTransaction(db, {
      target: "protocol_delivery",
      targetID: input.inboxID,
      leaseID: lease.id,
      ownerOccurrenceID: input.ownerID,
      now: releaseNow,
    })
  }
  return parseDeliveryRow(projectProtocolDeliveryInTransaction(db, current, now))
}

export function deadLetterSchedulerDelivery(input: { inboxID: string; ownerID: string; error: unknown; now?: number }) {
  const error = input.error instanceof Error ? input.error : new Error(String(input.error))
  return Database.immediateTransaction((db) =>
    settleSchedulerDeliveryInTransaction(db, {
      inboxID: input.inboxID,
      ownerID: input.ownerID,
      result: { kind: "dead_letter", error_name: error.name || "Error", message: error.message },
      now: input.now,
    }),
  )
}

export function rescheduleSchedulerDelivery(input: {
  inboxID: string
  ownerID: string
  error: unknown
  visibleAt: number
  now?: number
}) {
  const error = input.error instanceof Error ? input.error.message : String(input.error)
  return Database.immediateTransaction((db) => {
    const now = input.now ?? Date.now()
    const row = db.select({ inbox: ProtocolInboxTable, terminal: ProtocolDeliveryReceiptTable.id })
      .from(ProtocolInboxTable)
      .leftJoin(ProtocolDeliveryReceiptTable, and(
        eq(ProtocolDeliveryReceiptTable.inbox_id, ProtocolInboxTable.id),
        sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.kind') <> 'retry_wait'`,
      ))
      .where(eq(ProtocolInboxTable.id, input.inboxID)).get()
    const current = row?.inbox
    if (row?.terminal) return parseDeliveryRow(projectProtocolDeliveryInTransaction(db, row.inbox, now))
    const lease = activeControlLeaseInTransaction(db, "protocol_delivery", input.inboxID, now)?.lease
    if (!current || !lease || lease.owner_occurrence_id !== input.ownerID)
      throw new Error(`Scheduler delivery ${input.inboxID} is not leased by ${input.ownerID}`)
    db.insert(ProtocolDeliveryReceiptTable)
      .values({
        id: Identifier.ascending("protocol_inbox"),
        inbox_id: input.inboxID,
        receipt: { kind: "retry_wait", visible_at: input.visibleAt, error },
        time_created: now,
      })
      .run()
    // Hand the lease back with the receipt. Holding it until expiry would make
    // `DELIVERY_LEASE_MS` the real retry period and the caller's backoff dead
    // code, so a failure the caller wanted to retry in half a second waits two
    // minutes instead.
    releaseControlLeaseInTransaction(db, {
      target: "protocol_delivery",
      targetID: input.inboxID,
      leaseID: lease.id,
      ownerOccurrenceID: input.ownerID,
      now,
    })
    return parseDeliveryRow(projectProtocolDeliveryInTransaction(db, current, now))
  })
}

export function deadLetterSchedulerSessionDeliveriesInTransaction(
  db: Database.TxOrDb,
  input: { sessionIDs: readonly string[]; errorName: string; message: string; now?: number },
): number {
  Database.requireActiveTransaction("deadLetterSchedulerSessionDeliveriesInTransaction")
  if (input.sessionIDs.length === 0) return 0
  const now = input.now ?? Date.now()
  const rows = db
    .select()
    .from(ProtocolInboxTable)
    .where(and(eq(ProtocolInboxTable.actor, "session"), inArray(ProtocolInboxTable.actor_id, [...input.sessionIDs])))
    .all()
  return appendDeadLetterReceipts(db, rows, input.errorName, input.message, now)
}

export function deadLetterSchedulerTaskDeliveriesInTransaction(
  db: Database.TxOrDb,
  input: { taskIDs: readonly string[]; errorName: string; message: string; now?: number },
): number {
  Database.requireActiveTransaction("deadLetterSchedulerTaskDeliveriesInTransaction")
  if (input.taskIDs.length === 0) return 0
  const now = input.now ?? Date.now()
  const rows = db
    .select()
    .from(ProtocolInboxTable)
    .where(and(eq(ProtocolInboxTable.actor, "task"), inArray(ProtocolInboxTable.actor_id, [...input.taskIDs])))
    .all()
  return appendDeadLetterReceipts(db, rows, input.errorName, input.message, now)
}

export function deadLetterSchedulerSourceDeliveriesInTransaction(
  db: Database.TxOrDb,
  input: { sessionIDs: readonly string[]; errorName: string; message: string; now?: number },
): number {
  Database.requireActiveTransaction("deadLetterSchedulerSourceDeliveriesInTransaction")
  if (input.sessionIDs.length === 0) return 0
  const now = input.now ?? Date.now()
  const sourceMessageIDs = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(inArray(MessageTable.session_id, [...input.sessionIDs]))
    .all()
    .map((row) => row.id)
  if (sourceMessageIDs.length === 0) return 0
  const sourceEventIDs = db
    .select({ id: ProtocolEventTable.id })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
        inArray(sql`json_extract(${ProtocolEventTable.payload}, '$.source_message_id')`, sourceMessageIDs),
      ),
    )
    .all()
    .map((row) => row.id)
  if (sourceEventIDs.length === 0) return 0
  const rows = db.select().from(ProtocolInboxTable).where(inArray(ProtocolInboxTable.envelope_id, sourceEventIDs)).all()
  return appendDeadLetterReceipts(db, rows, input.errorName, input.message, now)
}

function appendDeadLetterReceipts(
  db: Database.TxOrDb,
  rows: Array<typeof ProtocolInboxTable.$inferSelect>,
  errorName: string,
  message: string,
  now: number,
): number {
  const unresolved = rows.filter((row) => {
    const status = projectProtocolDeliveryInTransaction(db, row, now).status
    return status === "pending" || status === "leased"
  })
  for (const row of unresolved) {
    db.insert(ProtocolDeliveryReceiptTable)
      .values({
        id: Identifier.ascending("protocol_inbox"),
        inbox_id: row.id,
        receipt: { kind: "dead_letter", error_name: errorName, message },
        time_created: now,
      })
      .run()
    const activeLease = activeControlLeaseInTransaction(db, "protocol_delivery", row.id, now)
    if (activeLease) {
      const releaseNow = Math.max(now, activeLease.lease.time_activated)
      if (releaseNow < activeLease.lease.expires_at) {
        releaseControlLeaseInTransaction(db, {
          target: "protocol_delivery",
          targetID: row.id,
          leaseID: activeLease.lease.id,
          ownerOccurrenceID: activeLease.lease.owner_occurrence_id,
          now: releaseNow,
        })
      }
    }
  }
  return unresolved.length
}

export function listUnansweredSchedulerSessionWakes(input: {
  projectID: string
  afterInboxID?: string
  limit: number
}): Array<{
  inboxID: string
  sessionID: string
  messageID: string
  openedEventID: string
}> {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > SCHEDULER_WAKE_RECOVERY_PAGE_LIMIT) {
    throw new Error(`Scheduler wake recovery page limit must be between 1 and ${SCHEDULER_WAKE_RECOVERY_PAGE_LIMIT}`)
  }
  return Database.use((db) => {
    // Exact occurrence validation belongs to schedulerSessionWakeNeedsRecovery
    // inside the isolated recipient, never to the page reader.
    return db
      .select({
        inboxID: ProtocolInboxTable.id,
        sessionID: ProtocolInboxTable.actor_id,
        messageID: sql<string>`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.message_id')`,
        openedEventID: activeSchedulerMissionOpenedEventIDSql(),
      })
      .from(ProtocolDeliveryReceiptTable)
      .innerJoin(ProtocolInboxTable, eq(ProtocolInboxTable.id, ProtocolDeliveryReceiptTable.inbox_id))
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .innerJoin(SessionTable, eq(SessionTable.id, ProtocolInboxTable.actor_id))
      .where(
        and(
          eq(SessionTable.project_id, input.projectID),
          eq(ProtocolInboxTable.actor, "session"),
          eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
          sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.kind') = 'session_wake'`,
          schedulerSessionWakeHasNoSettledReplySql(),
          schedulerSessionWakeHasActiveOccurrenceSql(),
          ...(input.afterInboxID ? [sql`${ProtocolInboxTable.id} > ${input.afterInboxID}`] : []),
        ),
      )
      .orderBy(asc(ProtocolInboxTable.id))
      .limit(input.limit)
      .all()
  })
}

/** Physical settlement of every durable scheduler delivery owned by one Session. */
export function auditSchedulerSessionDeliverySettlement(sessionID: string): {
  passed: boolean
  pendingInboxIDs: string[]
  leasedInboxIDs: string[]
  unansweredInboxIDs: string[]
  deadLetterInboxIDs: string[]
  invalidTerminalInboxIDs: string[]
} {
  return Database.use((db) => {
    const deliveries = db
      .select()
      .from(ProtocolInboxTable)
      .where(and(eq(ProtocolInboxTable.actor, "session"), eq(ProtocolInboxTable.actor_id, sessionID)))
      .all()
      .map((row) => projectProtocolDeliveryInTransaction(db, row))
    const pendingInboxIDs = deliveries
      .filter((delivery) => delivery.status === "pending")
      .map((delivery) => delivery.id)
      .sort()
    const leasedInboxIDs = deliveries
      .filter((delivery) => delivery.status === "leased")
      .map((delivery) => delivery.id)
      .sort()
    const deadLetterInboxIDs = deliveries
      .filter((delivery) => delivery.status === "dead_letter")
      .map((delivery) => delivery.id)
      .sort()
    const unansweredInboxIDs = deliveries
      .filter((delivery) => {
        if (delivery.status !== "delivered" || delivery.delivery_result?.kind !== "session_wake") return false
        const reply = {
          sessionID,
          messageID: delivery.delivery_result.message_id,
        }
        if (settledRecoveryReplyExistsInTransaction(db, reply)) return false
        const envelope = db
          .select({ type: ProtocolEventTable.type })
          .from(ProtocolEventTable)
          .where(eq(ProtocolEventTable.id, delivery.envelope_id))
          .get()
        if (envelope?.type !== SCHEDULER_MESSAGE_EVENT_TYPE) return true
        const opened = schedulerEnvelopeBoundary(db, sessionID, delivery.envelope_id)
        if (opened?.closure.state !== "opened") return true
        const disposition = dispositionAfterOpening(db, opened.closure, opened.sequence)
        return !(disposition.kind === "mission_closed" && completedSchedulerWakeReplyExistsInTransaction(db, reply))
      })
      .map((delivery) => delivery.id)
      .sort()
    const invalidTerminalInboxIDs = deliveries
      .filter((delivery) => {
        if (delivery.status !== "delivered" || !delivery.delivery_result) return false
        if (delivery.delivery_result.kind === "session_wake") return false
        if (delivery.delivery_result.kind !== "mission_closed") return true
        try {
          requireDeliveryResultOccurrence(db, delivery, delivery.delivery_result)
          return false
        } catch {
          return true
        }
      })
      .map((delivery) => delivery.id)
      .sort()
    return {
      passed:
        pendingInboxIDs.length === 0 &&
        leasedInboxIDs.length === 0 &&
        unansweredInboxIDs.length === 0 &&
        deadLetterInboxIDs.length === 0 &&
        invalidTerminalInboxIDs.length === 0,
      pendingInboxIDs,
      leasedInboxIDs,
      unansweredInboxIDs,
      deadLetterInboxIDs,
      invalidTerminalInboxIDs,
    }
  })
}

export function schedulerSessionWakeNeedsRecovery(input: {
  inboxID: string
  sessionID: string
  messageID: string
  openedEventID: string
}): boolean {
  return Database.use((db) => {
    const inbox = db.select().from(ProtocolInboxTable).where(eq(ProtocolInboxTable.id, input.inboxID)).get()
    if (!inbox || inbox.actor !== "session" || inbox.actor_id !== input.sessionID) return false
    const row = projectProtocolDeliveryInTransaction(db, inbox)
    const result = row.delivery_result
    if (row.status !== "delivered" || result?.kind !== "session_wake" || result.message_id !== input.messageID) {
      return false
    }
    if (
      !schedulerWakeMessageMatchesInTransaction(db, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        eventID: row.envelope_id,
        inboxID: input.inboxID,
      })
    ) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler inbox ${input.inboxID} recovery does not name its exact Message occurrence.`,
        eventID: row.envelope_id,
      })
    }
    const opened = schedulerEnvelopeBoundary(db, input.sessionID, row.envelope_id)
    if (opened?.closure.state !== "opened" || opened.closure.eventID !== input.openedEventID) {
      throw new SchedulerMessageConflictError({
        message: `Scheduler inbox ${input.inboxID} recovery changed its opened occurrence binding.`,
        eventID: row.envelope_id,
      })
    }
    const disposition = dispositionAfterOpening(db, opened.closure, opened.sequence)
    if (disposition.kind === "mission_closed") return false
    return !settledRecoveryReplyExistsInTransaction(db, {
      sessionID: input.sessionID,
      messageID: input.messageID,
    })
  })
}

export { listPendingSchedulerRecipientIDs, listPendingSchedulerProjectIDs, nextSchedulerDeliveryDueAt } from "./scheduler-delivery-frontier"
