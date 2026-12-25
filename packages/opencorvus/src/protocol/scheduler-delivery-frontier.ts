import { EngineTaskTable } from "@/engine/engine.sql"
import { SessionTable } from "@/session/session.sql"
import {
  and,
  asc,
  Database,
  eq,
  or,
  sql,
} from "@/storage/db"
import { ProtocolEventTable, ProtocolInboxTable } from "./protocol.sql"
import { latestControlLeaseGrantExpirySQL } from "@/engine/control-lease"
import { schedulerSessionWakeHasActiveOccurrenceSql, schedulerSessionWakeSettledSql } from "./session-wake-state"

export const SCHEDULER_MESSAGE_EVENT_TYPE = "scheduler.message"

const SCHEDULER_RECIPIENT_PAGE_LIMIT = 64
const SCHEDULER_PROJECT_PAGE_LIMIT = 64

function schedulerDeliveryHasNoTerminalReceipt() {
  return sql`NOT EXISTS (
    SELECT 1
    FROM protocol_delivery_receipt AS scheduler_terminal_receipt
    WHERE scheduler_terminal_receipt.inbox_id = ${ProtocolInboxTable.id}
      AND json_extract(scheduler_terminal_receipt.receipt, '$.kind') <> 'retry_wait'
  )`
}

export function schedulerDeliveryIsCurrentUnresolvedHead() {
  return sql`${schedulerDeliveryHasNoTerminalReceipt()} AND NOT EXISTS (
    SELECT 1
    FROM protocol_inbox AS scheduler_earlier_inbox
    JOIN protocol_event AS scheduler_earlier_event
      ON scheduler_earlier_event.id = scheduler_earlier_inbox.envelope_id
    WHERE scheduler_earlier_inbox.actor = ${ProtocolInboxTable.actor}
      AND scheduler_earlier_inbox.actor_id = ${ProtocolInboxTable.actor_id}
      AND scheduler_earlier_event.type = ${SCHEDULER_MESSAGE_EVENT_TYPE}
      AND (
        scheduler_earlier_event.seq < ${ProtocolEventTable.seq}
        OR (
          scheduler_earlier_event.seq = ${ProtocolEventTable.seq}
          AND scheduler_earlier_event.id < ${ProtocolEventTable.id}
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM protocol_delivery_receipt AS scheduler_earlier_terminal_receipt
        WHERE scheduler_earlier_terminal_receipt.inbox_id = scheduler_earlier_inbox.id
          AND json_extract(scheduler_earlier_terminal_receipt.receipt, '$.kind') <> 'retry_wait'
      )
  )`
}

export function schedulerDeliveryHeadIsDueAndUnleased(now: number) {
  return sql`${schedulerDeliveryHeadAvailableAt(now)} <= ${now}`
}

function schedulerDeliveryHeadAvailableAt(now: number) {
  const visibleAt = sql<number>`COALESCE((
      SELECT json_extract(scheduler_latest_retry.receipt, '$.visible_at')
      FROM protocol_delivery_receipt AS scheduler_latest_retry
      WHERE scheduler_latest_retry.inbox_id = ${ProtocolInboxTable.id}
        AND json_extract(scheduler_latest_retry.receipt, '$.kind') = 'retry_wait'
      ORDER BY scheduler_latest_retry.time_created DESC, scheduler_latest_retry.id DESC
      LIMIT 1
    ), ${ProtocolInboxTable.visible_at})`
  const leaseExpiresAt = sql<number>`COALESCE((
      SELECT CASE WHEN scheduler_latest_lease.expires_at > ${now}
        AND scheduler_latest_lease.expires_at = ${latestControlLeaseGrantExpirySQL(sql`scheduler_latest_lease.id`)}
        THEN scheduler_latest_lease.expires_at ELSE 0 END
      FROM engine_control_activation_lease AS scheduler_latest_lease
      WHERE scheduler_latest_lease.target = 'protocol_delivery'
        AND scheduler_latest_lease.target_id = ${ProtocolInboxTable.id}
      ORDER BY scheduler_latest_lease.time_activated DESC, scheduler_latest_lease.id DESC
      LIMIT 1
    ), 0)`
  return sql<number>`MAX(${visibleAt}, ${leaseExpiresAt})`
}

function schedulerSessionWakeHasRecoverableTerminalReceipt() {
  return sql`EXISTS (
      SELECT 1
      FROM protocol_delivery_receipt AS scheduler_session_wake_receipt
      WHERE scheduler_session_wake_receipt.inbox_id = ${ProtocolInboxTable.id}
        AND json_extract(scheduler_session_wake_receipt.receipt, '$.kind') = 'session_wake'
    )
    AND ${schedulerSessionWakeHasActiveOccurrenceSql()}
    AND NOT EXISTS (
      SELECT 1
      FROM protocol_delivery_receipt AS scheduler_session_wake_receipt
      WHERE scheduler_session_wake_receipt.inbox_id = ${ProtocolInboxTable.id}
        AND json_extract(scheduler_session_wake_receipt.receipt, '$.kind') = 'session_wake'
        AND ${schedulerSessionWakeSettledSql(sql`json_extract(scheduler_session_wake_receipt.receipt, '$.message_id')`)}
    )`
}

export function listPendingSchedulerRecipientIDs(input: {
  actor: "task" | "session"
  projectID?: string
  afterActorID?: string
  limit: number
  now?: number
}): string[] {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > SCHEDULER_RECIPIENT_PAGE_LIMIT) {
    throw new Error(`Scheduler recipient page limit must be between 1 and ${SCHEDULER_RECIPIENT_PAGE_LIMIT}`)
  }
  const now = input.now ?? Date.now()
  return Database.use((db) => {
    const rows =
      input.actor === "session"
        ? db
            .select({ actorID: ProtocolInboxTable.actor_id })
            .from(ProtocolInboxTable)
            .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
            .innerJoin(SessionTable, eq(SessionTable.id, ProtocolInboxTable.actor_id))
            .where(
              and(
                eq(ProtocolInboxTable.actor, "session"),
                eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
                ...(input.projectID ? [eq(SessionTable.project_id, input.projectID)] : []),
                ...(input.afterActorID ? [sql`${ProtocolInboxTable.actor_id} > ${input.afterActorID}`] : []),
                schedulerDeliveryIsCurrentUnresolvedHead(),
                schedulerDeliveryHeadIsDueAndUnleased(now),
              ),
            )
            .orderBy(asc(ProtocolInboxTable.actor_id))
            .limit(input.limit)
            .all()
        : db
            .select({ actorID: ProtocolInboxTable.actor_id })
            .from(ProtocolInboxTable)
            .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
            .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, ProtocolInboxTable.actor_id))
            .where(
              and(
                eq(ProtocolInboxTable.actor, "task"),
                eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
                ...(input.projectID ? [eq(EngineTaskTable.project_id, input.projectID)] : []),
                ...(input.afterActorID ? [sql`${ProtocolInboxTable.actor_id} > ${input.afterActorID}`] : []),
                schedulerDeliveryIsCurrentUnresolvedHead(),
                schedulerDeliveryHeadIsDueAndUnleased(now),
              ),
            )
            .orderBy(asc(ProtocolInboxTable.actor_id))
            .limit(input.limit)
            .all()
    return rows.map((row) => row.actorID)
  })
}

export function listPendingSchedulerProjectIDs(input: { afterProjectID?: string; limit: number }): string[] {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > SCHEDULER_PROJECT_PAGE_LIMIT) {
    throw new Error(`Scheduler Project page limit must be between 1 and ${SCHEDULER_PROJECT_PAGE_LIMIT}`)
  }
  return Database.use((db) => {
    const projectID = sql<string>`COALESCE(${SessionTable.project_id}, ${EngineTaskTable.project_id})`
    return db
      .select({ projectID })
      .from(ProtocolInboxTable)
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .leftJoin(
        SessionTable,
        and(eq(ProtocolInboxTable.actor, "session"), eq(SessionTable.id, ProtocolInboxTable.actor_id)),
      )
      .leftJoin(
        EngineTaskTable,
        and(eq(ProtocolInboxTable.actor, "task"), eq(EngineTaskTable.id, ProtocolInboxTable.actor_id)),
      )
      .where(
        and(
          eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
          sql`${projectID} IS NOT NULL`,
          ...(input.afterProjectID ? [sql`${projectID} > ${input.afterProjectID}`] : []),
          or(
            and(
              eq(ProtocolInboxTable.actor, "session"),
              or(schedulerDeliveryIsCurrentUnresolvedHead(), schedulerSessionWakeHasRecoverableTerminalReceipt()),
            ),
            and(eq(ProtocolInboxTable.actor, "task"), schedulerDeliveryIsCurrentUnresolvedHead()),
          ),
        ),
      )
      .groupBy(projectID)
      .orderBy(projectID)
      .limit(input.limit)
      .all()
      .map((row) => row.projectID)
  })
}

export function nextSchedulerDeliveryDueAt(projectID: string, now = Date.now()): number | undefined {
  return Database.use((db) => {
    const sessionDueAt = db
      .select({ dueAt: sql<number | null>`MIN(${schedulerDeliveryHeadAvailableAt(now)})` })
      .from(ProtocolInboxTable)
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .innerJoin(SessionTable, eq(SessionTable.id, ProtocolInboxTable.actor_id))
      .where(
        and(
          eq(SessionTable.project_id, projectID),
          eq(ProtocolInboxTable.actor, "session"),
          eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
          schedulerDeliveryIsCurrentUnresolvedHead(),
        ),
      )
      .get()?.dueAt
    const taskDueAt = db
      .select({ dueAt: sql<number | null>`MIN(${schedulerDeliveryHeadAvailableAt(now)})` })
      .from(ProtocolInboxTable)
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, ProtocolInboxTable.actor_id))
      .where(
        and(
          eq(EngineTaskTable.project_id, projectID),
          eq(ProtocolInboxTable.actor, "task"),
          eq(ProtocolEventTable.type, SCHEDULER_MESSAGE_EVENT_TYPE),
          schedulerDeliveryIsCurrentUnresolvedHead(),
        ),
      )
      .get()?.dueAt
    const due = [sessionDueAt, taskDueAt].filter((value): value is number => typeof value === "number")
    return due.length > 0 ? Math.min(...due) : undefined
  })
}
