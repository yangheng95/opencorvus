import { settledRecoveryReplyPredicateSql } from "@/session/completed-reply"
import { Message } from "@/session/message"
import {
  MissionProcessRecoveryWakeReason,
  type MissionProcessRecoveryWakeReason as MissionProcessRecoveryReason,
} from "@/session/mission-process-recovery-schema"
import { MessageTable } from "@/session/session.sql"
import { Database, and, desc, eq, inArray, sql, type SQL } from "@/storage/db"

export type { MissionProcessRecoveryReason }

export type PersistedMissionProcessRecoveryWake = {
  messageID: string
  reason: MissionProcessRecoveryReason
}

export function readIncompleteMissionAssistantMessageIDs(
  sessionID: string,
  messageIDs: readonly string[],
): string[] {
  if (messageIDs.length === 0) return []
  return Database.use((db) =>
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          inArray(MessageTable.id, [...messageIDs]),
          sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
          sql`json_extract(${MessageTable.data}, '$.time.completed') IS NULL`,
        ),
      )
      .all()
      .map((row) => row.id)
      .toSorted(),
  )
}

/** Discovery and Prompt admission follow the current occurrence. Close settles the exact earlier opening. */
export function actionableMissionProcessRecoveryWakeSql(sessionID: SQL, openedEventID?: string): SQL {
  const opening = openedEventID ?? sql`(
    SELECT id FROM protocol_event
    WHERE aggregate_type = 'session' AND aggregate_id = ${sessionID}
      AND type IN ('mission.execution.opened', 'mission.execution.closing', 'mission.execution.closed')
    ORDER BY seq DESC, id DESC LIMIT 1
  )`
  return sql`(
    ${MessageTable.session_id} = ${sessionID}
    AND json_extract(${MessageTable.data}, '$.role') = 'user'
    AND json_extract(${MessageTable.data}, '$.extra.wake_reason.source') = 'mission.process_recovery'
    AND json_extract(${MessageTable.data}, '$.extra.wake_reason.version') = 3
    AND json_extract(${MessageTable.data}, '$.extra.wake_reason.openedEventID') = ${opening}
    AND NOT EXISTS (
      SELECT 1 FROM message AS terminal_recovery_reply
      WHERE terminal_recovery_reply.session_id = ${MessageTable.session_id}
        AND ${settledRecoveryReplyPredicateSql({
          data: sql`terminal_recovery_reply.data`,
          messageID: sql`terminal_recovery_reply.id`,
          userMessageID: sql`${MessageTable.id}`,
        })}
    )
  )`
}

export function readActionableMissionProcessRecoveryWake(input: {
  sessionID: string
  missionID: string
  openedEventID?: string
}): PersistedMissionProcessRecoveryWake | undefined {
  const rows = Database.use((db) =>
    db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
      .from(MessageTable)
      .where(actionableMissionProcessRecoveryWakeSql(sql`${input.sessionID}`, input.openedEventID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(2)
      .all(),
  )
  if (rows.length > 1) {
    throw new Error(
      `Mission ${input.missionID} opened event ${input.openedEventID ?? "(current)"} has multiple actionable recovery Messages`,
    )
  }
  const row = rows[0]
  if (!row) return undefined
  const info = Message.User.parse({ ...row.data, id: row.id, sessionID: row.sessionID })
  const parsed = MissionProcessRecoveryWakeReason.safeParse(info.extra?.wake_reason)
  if (
    !parsed.success ||
    parsed.data.source !== "mission.process_recovery" ||
    parsed.data.missionID !== input.missionID ||
    (input.openedEventID !== undefined && parsed.data.openedEventID !== input.openedEventID)
  ) {
    throw new Error(`Mission recovery Message ${row.id} does not match its strict durable reason`)
  }
  return { messageID: row.id, reason: parsed.data }
}
