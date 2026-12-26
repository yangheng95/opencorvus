import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure-facts"
import { SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, eq, inArray } from "@/storage/db"

export type SchedulerMissionReservation =
  | { kind: "non_mission"; openedEventID: null; disposition: null; closureEventID: null }
  | { kind: "mission_not_opened"; missionID: string; openedEventID: null; disposition: null; closureEventID: null }
  | { kind: "active"; openedEventID: string; disposition: null; closureEventID: null }
  | { kind: "mission_closed"; openedEventID: null; disposition: "mission_closed"; closureEventID: string }

/** Reduce the Mission frontier while the scheduler occurrence holds SQLite's
 * writer reservation. The returned union is persisted with the immutable
 * run/fire, so a terminal target cannot become an unbound nullable row before
 * its receipt is written. */
export function schedulerMissionReservationInTransaction(
  db: Database.TxOrDb,
  sessionID?: string | null,
): SchedulerMissionReservation {
  if (!sessionID) return { kind: "non_mission", openedEventID: null, disposition: null, closureEventID: null }
  const session = db
    .select({ kind: SessionTable.kind, metadata: SessionTable.metadata })
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
  if (session?.kind !== "mission") {
    return { kind: "non_mission", openedEventID: null, disposition: null, closureEventID: null }
  }
  const current = currentMissionExecutionClosureInTransaction(db, sessionID)
  if (!current) {
    const metadata = session.metadata as { mission?: { id?: unknown } } | null | undefined
    const missionID = typeof metadata?.mission?.id === "string" ? metadata.mission.id : sessionID
    return { kind: "mission_not_opened", missionID, openedEventID: null, disposition: null, closureEventID: null }
  }
  if (current.state === "opened") {
    return { kind: "active", openedEventID: current.eventID, disposition: null, closureEventID: null }
  }
  return {
    kind: "mission_closed",
    openedEventID: null,
    disposition: "mission_closed",
    closureEventID: current.eventID,
  }
}

type ReservationFacts = {
  mission_opened_event_id: string | null
  mission_disposition: "mission_closed" | null
  mission_closure_event_id: string | null
}

export function schedulerMissionReservationReader(db: Database.TxOrDb, sessionIDs: string[], rows: ReservationFacts[]) {
  const sessions = sessionIDs.length
    ? db
        .select({ id: SessionTable.id, kind: SessionTable.kind })
        .from(SessionTable)
        .where(inArray(SessionTable.id, sessionIDs))
        .all()
    : []
  const liveKinds = new Map(sessions.map((row) => [row.id, row.kind] as const))
  const ids = rows.flatMap((row) =>
    [row.mission_opened_event_id, row.mission_closure_event_id].filter((id): id is string => id !== null),
  )
  const events = new Map(
    ids.length
      ? db
          .select({
            id: ProtocolEventTable.id,
            domain: ProtocolEventTable.aggregate_type,
            sessionID: ProtocolEventTable.aggregate_id,
            type: ProtocolEventTable.type,
          })
          .from(ProtocolEventTable)
          .where(inArray(ProtocolEventTable.id, ids))
          .all()
          .map((event) => [event.id, event] as const)
      : [],
  )
  return (sessionID: string, stored: ReservationFacts): SchedulerMissionReservation => {
    const liveKind = liveKinds.get(sessionID)
    const hasStoredMissionFacts = Boolean(
      stored.mission_opened_event_id || stored.mission_disposition || stored.mission_closure_event_id,
    )
    if (liveKind !== undefined && liveKind !== "mission") {
      if (hasStoredMissionFacts)
        throw new Error(`Non-Mission Session ${sessionID} carries Mission scheduler reservation authority`)
      return { kind: "non_mission", openedEventID: null, disposition: null, closureEventID: null }
    }
    if (liveKind === undefined && !hasStoredMissionFacts) {
      return { kind: "non_mission", openedEventID: null, disposition: null, closureEventID: null }
    }
    const opened = stored.mission_opened_event_id
    const closure = stored.mission_closure_event_id
    const event = events.get(opened ?? closure ?? "")
    if (event?.domain === "session" && event.sessionID === sessionID) {
      if (opened && !closure && !stored.mission_disposition && event.type === "mission.execution.opened")
        return { kind: "active", openedEventID: opened, disposition: null, closureEventID: null }
      if (
        !opened &&
        closure &&
        stored.mission_disposition === "mission_closed" &&
        (event.type === "mission.execution.closing" || event.type === "mission.execution.closed")
      )
        return { kind: "mission_closed", openedEventID: null, disposition: "mission_closed", closureEventID: closure }
    }
    throw new Error(`Mission Session ${sessionID} has no exact scheduler reservation authority`)
  }
}

export function assertSchedulerMissionReservationInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  stored: ReservationFacts,
) {
  return schedulerMissionReservationReader(db, [sessionID], [stored])(sessionID, stored)
}
