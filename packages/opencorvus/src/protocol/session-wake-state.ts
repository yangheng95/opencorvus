import { Message } from "@/session/message"
import { MessageTable, unfinishedLocalAssistantSql } from "@/session/session.sql"
import { and, eq, sql, type Database, type SQL } from "@/storage/db"
import { ProtocolDeliveryReceiptTable, ProtocolEventTable, ProtocolInboxTable } from "./protocol.sql"
import { SchedulerMessageWakeReason } from "./scheduler-message-wake-reason"
import {
  assistantAcceptsInputSql,
  completedReplyPredicateSql,
  operatorInputStoppedSql,
  settledRecoveryReplyPredicateSql,
} from "@/session/completed-reply"

const SCHEDULER_MESSAGE_EVENT_TYPE = "scheduler.message"

export function activeSchedulerMissionOpenedEventIDSql(): SQL<string> {
  return sql<string>`(
    SELECT CASE
      WHEN scheduler_prior_lifecycle.type = 'mission.execution.opened' THEN scheduler_prior_lifecycle.id
      ELSE NULL
    END
    FROM protocol_event AS scheduler_prior_lifecycle
    WHERE scheduler_prior_lifecycle.aggregate_type = 'session'
      AND scheduler_prior_lifecycle.aggregate_id = ${ProtocolInboxTable.actor_id}
      AND scheduler_prior_lifecycle.type IN (
        'mission.execution.opened',
        'mission.execution.closing',
        'mission.execution.closed'
      )
      AND scheduler_prior_lifecycle.seq < ${ProtocolEventTable.seq}
    ORDER BY scheduler_prior_lifecycle.seq DESC, scheduler_prior_lifecycle.id DESC
    LIMIT 1
  )`
}

export function schedulerSessionWakeHasActiveOccurrenceSql(): SQL {
  const openedEventID = activeSchedulerMissionOpenedEventIDSql()
  return sql`${openedEventID} IS NOT NULL AND ${openedEventID} = (
    SELECT scheduler_current_lifecycle.id
    FROM protocol_event AS scheduler_current_lifecycle
    WHERE scheduler_current_lifecycle.aggregate_type = 'session'
      AND scheduler_current_lifecycle.aggregate_id = ${ProtocolInboxTable.actor_id}
      AND scheduler_current_lifecycle.type IN (
        'mission.execution.opened',
        'mission.execution.closing',
        'mission.execution.closed'
      )
    ORDER BY scheduler_current_lifecycle.seq DESC, scheduler_current_lifecycle.id DESC
    LIMIT 1
  )`
}

export function schedulerSessionWakeSettledSql(userMessageID: SQL): SQL {
  return sql`(${operatorInputStoppedSql(sql`${ProtocolInboxTable.actor_id}`, userMessageID)} OR EXISTS (
    SELECT 1
    FROM message AS scheduler_settled_reply
    WHERE scheduler_settled_reply.session_id = ${ProtocolInboxTable.actor_id}
      AND ${settledRecoveryReplyPredicateSql({
        data: sql`scheduler_settled_reply.data`,
        messageID: sql`scheduler_settled_reply.id`,
        userMessageID,
      })}
  ))`
}

export function schedulerSessionWakeHasNoSettledReplySql(): SQL {
  return sql`NOT ${schedulerSessionWakeSettledSql(sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.message_id')`)}`
}

/**
 * Whether an unfinished assistant row belongs to an active unanswered
 * `scheduler.message` Session wake. Those wakes already have a single durable
 * recovery owner (`SchedulerMessageDeliveryService`), and appending a separate
 * `mission.process_recovery` user Message after their interrupted assistant
 * would advance the Session past the wake and prevent its retry from settling.
 */
export function assistantOwnedByActiveSchedulerSessionWakeSql(input: {
  sessionID: SQL
  assistantData: SQL
}): SQL {
  return sql`EXISTS (
    SELECT 1
    FROM ${ProtocolDeliveryReceiptTable}
    INNER JOIN ${ProtocolInboxTable}
      ON ${ProtocolInboxTable.id} = ${ProtocolDeliveryReceiptTable.inbox_id}
    INNER JOIN ${ProtocolEventTable}
      ON ${ProtocolEventTable.id} = ${ProtocolInboxTable.envelope_id}
    WHERE ${ProtocolInboxTable.actor} = 'session'
      AND ${ProtocolInboxTable.actor_id} = ${input.sessionID}
      AND ${ProtocolEventTable.type} = ${SCHEDULER_MESSAGE_EVENT_TYPE}
      AND json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.kind') = 'session_wake'
      AND ${assistantAcceptsInputSql({
        data: input.assistantData,
        userMessageID: sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.message_id')`,
      })}
      AND ${schedulerSessionWakeHasNoSettledReplySql()}
      AND ${schedulerSessionWakeHasActiveOccurrenceSql()}
  )`
}

/**
 * Whether the persisted wake Message is the one this scheduler delivery owns.
 *
 * Decoded through the scheduler Message branch composed into the broader
 * Session wake schema. The hand-written type assertion
 * this replaced named `source`/`eventID`/`inboxID` itself, so renaming a field
 * on the `scheduler.message` branch would have compiled here and quietly
 * matched nothing — and this predicate gates delivery settlement, so a silent
 * `false` surfaces as `SchedulerMessageConflictError` on every lawful
 * settlement rather than as the rename it actually was.
 */
export function schedulerWakeMessageMatchesInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string; eventID: string; inboxID: string },
): boolean {
  const message = db
    .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
    .from(MessageTable)
    .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
    .get()
  if (!message) return false
  // `data` never carries the row's own identity: `upsertMessageRow` splits `id`
  // and `sessionID` out into their SQL columns before writing the JSON. Decoding
  // the column alone therefore fails on every persisted row, so the identity has
  // to be put back the same way every other Message decode site does it.
  const info = Message.User.safeParse({ ...message.data, id: message.id, sessionID: message.sessionID })
  if (!info.success) return false
  const reason = SchedulerMessageWakeReason.safeParse(info.data.extra?.wake_reason)
  if (!reason.success) return false
  return reason.data.eventID === input.eventID && reason.data.inboxID === input.inboxID
}

/** An interrupted batch can have more than one accepted scheduler input.
 * Select only unfinished assistant rows that actually accepted this input. */
export function unfinishedSchedulerRepliesInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  messageID: string,
) {
  return db.select({ messageID: MessageTable.id }).from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, sessionID),
      unfinishedLocalAssistantSql(),
      assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${messageID}` }),
    )).all()
}

export function completedSchedulerWakeReplyExistsInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string },
): boolean {
  return Boolean(
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          completedReplyPredicateSql({
            data: sql`${MessageTable.data}`,
            messageID: sql`${MessageTable.id}`,
            userMessageID: sql`${input.messageID}`,
            includeFailedReply: true,
          }),
        ),
      )
      .get(),
  )
}
