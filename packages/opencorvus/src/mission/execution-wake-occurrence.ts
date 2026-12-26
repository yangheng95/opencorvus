import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, desc, eq, gt, lt, sql } from "@/storage/db"
import { MessageTable } from "@/session/session.sql"
import {
  MISSION_EXECUTION_CLOSURE_EVENT_TYPES,
  closureFromEvent,
  currentMissionExecutionClosureInTransaction,
  type MissionExecutionClosure,
} from "./execution-closure-facts"
import { MissionOperatorWakeReason } from "./operator-wake-reason"
import { MissionExecutionWakeInputConflictError, closedWakeError } from "./execution-closure-transactions"

// A later open or close on the same Session cannot identify the end of this wake.
function missionWakeOccurrence(db: Database.TxOrDb, sessionID: string, openedEventID: string) {
  const event = ProtocolStore.requireEvent(openedEventID)
  const opened = closureFromEvent(event)
  if (opened?.state !== "opened" || opened.sessionID !== sessionID) {
    throw new Error(`Mission wake event ${openedEventID} is not an opening of Session ${sessionID}`)
  }
  const table = ProtocolEventTable
  const following = and(eq(table.aggregate_type, "session"), eq(table.aggregate_id, sessionID), gt(table.seq, event.sequence))
  const next = db.select({ seq: table.seq }).from(table)
    .where(and(following, eq(table.type, MISSION_EXECUTION_CLOSURE_EVENT_TYPES.opened)))
    .orderBy(asc(table.seq)).limit(1).get()
  const row = db.select({ id: table.id }).from(table)
    .where(and(
      following,
      sql`${table.type} IN (${MISSION_EXECUTION_CLOSURE_EVENT_TYPES.closing}, ${MISSION_EXECUTION_CLOSURE_EVENT_TYPES.closed})`,
      next && lt(table.seq, next.seq),
    ))
    .orderBy(desc(table.seq)).limit(1).get()
  const terminal = row && requireMissionExecutionClosureEvent(row.id)
  if (terminal && (terminal.state === "opened" || terminal.missionID !== opened.missionID)) {
    throw new Error(`Mission closure ${terminal.eventID} conflicts with opening ${openedEventID}`)
  }
  return { opened, terminal }
}

export function assertMissionExecutionWakeAdmissionInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; missionID: string; closureEventID: string; operationID: string },
): void {
  Database.requireActiveTransaction("assertMissionExecutionWakeAdmissionInTransaction")
  const current = currentMissionExecutionClosureInTransaction(db, input.sessionID)
  if (current?.state === "opened" && current.missionID === input.missionID &&
    current.eventID === input.closureEventID && current.operationID === input.operationID) return

  const { opened, terminal } = missionWakeOccurrence(db, input.sessionID, input.closureEventID)
  if (opened.missionID !== input.missionID || opened.operationID !== input.operationID || !terminal) {
    throw new Error(`Mission ${input.missionID} wake occurrence changed before durable admission`)
  }
  throw closedWakeError(terminal,
    `Mission ${input.missionID} ${terminal.state} occurrence rejects wake persistence or Prompt ownership.`)
}

export function exactOperatorRequestClosure(input: {
  sessionID: string
  source: "mission.dispatch" | "mission.wake"
  requestID: string
  messageID: string
}):
  | {
      opened: Extract<MissionExecutionClosure, { state: "opened" }>
      requestFingerprint: string
      terminal?: Extract<MissionExecutionClosure, { state: "closing" | "closed" }>
    }
  | undefined {
  return Database.use((db) => {
    const message = db
      .select({ data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
      .get()
    let messageReason: MissionOperatorWakeReason | undefined
    if (message) {
      if (message.data.role !== "user") {
        throw new Error(`Mission operator request Message ${input.messageID} is not a user Message`)
      }
      const userData = message.data as typeof message.data & { extra?: Record<string, unknown> }
      const reason = MissionOperatorWakeReason.parse(userData.extra?.wake_reason)
      if (reason.requestID !== input.requestID) {
        throw new Error(`Mission operator request Message ${input.messageID} has conflicting ingress identity`)
      }
      messageReason = reason
    }
    const openedRows = db
      .select({ id: ProtocolEventTable.id })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "session"),
          eq(ProtocolEventTable.aggregate_id, input.sessionID),
          eq(ProtocolEventTable.type, MISSION_EXECUTION_CLOSURE_EVENT_TYPES.opened),
          ...(messageReason
            ? [eq(ProtocolEventTable.id, messageReason.openedEventID)]
            : [
                eq(ProtocolEventTable.source, input.source),
                sql`json_extract(${ProtocolEventTable.payload}, '$.requestID') = ${input.requestID}`,
              ]),
        ),
      )
      .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id))
      .limit(2)
      .all()
    if (openedRows.length > 1) {
      throw new Error(
        `Mission operator request ${input.requestID} has multiple opened authorities for Session ${input.sessionID}`,
      )
    }
    const openedRow = openedRows[0]
    if (!openedRow) return undefined
    const { opened, terminal } = missionWakeOccurrence(db, input.sessionID, openedRow.id)
    return { opened, requestFingerprint: messageReason?.requestFingerprint ?? opened.requestFingerprint, terminal }
  })
}

export function operatorRequestIdentityKey(input: {
  sessionID: string
  source: "mission.dispatch" | "mission.wake"
  requestID: string
}) {
  return `mission-operator-request\0${input.sessionID}\0${input.source}\0${input.requestID}`
}

export type MissionOperatorWakeIdentity = {
  missionID: string
  sessionID: string
  source: "mission.dispatch" | "mission.wake"
  requestID: string
}

export function assertExactOperatorRequestOpen(
  input: MissionOperatorWakeIdentity & { requestFingerprint: string },
  exactRequest: NonNullable<ReturnType<typeof exactOperatorRequestClosure>>,
  current: MissionExecutionClosure | undefined,
) {
  if (exactRequest.opened.missionID !== input.missionID) {
    throw new Error(`Mission operator request ${input.requestID} belongs to Mission ${exactRequest.opened.missionID}`)
  }
  if (exactRequest.requestFingerprint !== input.requestFingerprint) {
    throw new MissionExecutionWakeInputConflictError({
      message: `Mission ${input.missionID} operator request ${input.requestID} was already accepted with different input.`,
      missionID: input.missionID,
      sessionID: input.sessionID,
      requestID: input.requestID,
      acceptedFingerprint: exactRequest.requestFingerprint,
      receivedFingerprint: input.requestFingerprint,
      closureEventID: exactRequest.opened.eventID,
    })
  }
  if (current?.state === "opened" && exactRequest.opened.eventID === current.eventID) {
    return current
  }
  if (exactRequest.terminal) {
    throw closedWakeError(exactRequest.terminal,
      `Mission ${input.missionID} operator request ${input.requestID} already belongs to ${exactRequest.terminal.state} occurrence ${exactRequest.terminal.operationID}.`)
  }
  throw new Error(`Mission operator request ${input.requestID} was superseded without its terminal closure fact`)
}

export function requireMissionExecutionClosureEvent(eventID: string): MissionExecutionClosure {
  return closureFromEvent(ProtocolStore.requireEvent(eventID))!
}
