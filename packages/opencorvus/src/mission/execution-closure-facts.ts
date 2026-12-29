import z from "zod"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { Database, and, asc, desc, eq, gt, inArray, lt } from "@/storage/db"
import { MissionExecutionCloseProvenance, MissionExecutionCloseSource, MissionExecutionOpenSource } from "./execution-closure-schema"

export const MISSION_EXECUTION_CLOSURE_EVENT_TYPES = {
  opened: "mission.execution.opened",
  closing: "mission.execution.closing",
  closed: "mission.execution.closed",
} as const

export const MissionExecutionOpenedPayload = z
  .object({
    missionID: z.string().min(1),
    requestID: z.string().min(1),
    requestFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()

export const MissionExecutionTerminalPayload = z
  .object({
    missionID: z.string().min(1),
    requestID: z.string().min(1),
    provenance: MissionExecutionCloseProvenance,
  })
  .strict()

type MissionExecutionClosureBase = {
  missionID: string
  requestID: string
  eventID: string
  sessionID: string
  operationID: string
}

export type MissionExecutionClosure =
  | (MissionExecutionClosureBase & {
      state: "opened"
      source: "mission.dispatch" | "mission.wake"
      requestFingerprint: string
    })
  | (MissionExecutionClosureBase & {
      state: "closing"
      source: z.infer<typeof MissionExecutionCloseSource>
      provenance: z.infer<typeof MissionExecutionCloseProvenance>
    })
  | (MissionExecutionClosureBase & {
      state: "closed"
      source: z.infer<typeof MissionExecutionCloseSource>
      provenance: z.infer<typeof MissionExecutionCloseProvenance>
    })

export function closureFromEvent(event: ProtocolEventView | undefined): MissionExecutionClosure | undefined {
  if (!event) return undefined
  const state = (
    Object.entries(MISSION_EXECUTION_CLOSURE_EVENT_TYPES) as Array<
      [keyof typeof MISSION_EXECUTION_CLOSURE_EVENT_TYPES, string]
    >
  ).find(([, type]) => type === event.type)?.[0]
  if (
    !state ||
    event.aggregate !== "session" ||
    event.aggregateID !== event.sessionID ||
    !event.sessionID ||
    !event.correlationID
  ) {
    throw new Error(`Mission execution closure event ${event.id} has conflicting Session identity`)
  }
  if (state === "opened") {
    return {
      ...MissionExecutionOpenedPayload.parse(event.payload),
      eventID: event.id,
      sessionID: event.sessionID,
      operationID: z.string().uuid().parse(event.correlationID),
      state,
      source: MissionExecutionOpenSource.parse(event.source),
    }
  }
  const terminal = {
    ...MissionExecutionTerminalPayload.parse(event.payload),
    eventID: event.id,
    sessionID: event.sessionID,
    operationID: z.string().uuid().parse(event.correlationID),
    source: MissionExecutionCloseSource.parse(event.source),
  }
  return state === "closing" ? { ...terminal, state: "closing" } : { ...terminal, state: "closed" }
}

// A sequence is unique within its aggregate. Project the selected row in this
// transaction, including when an earlier occurrence is being replayed.
export function missionExecutionBoundaryInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  position?: { before: number } | { after: number } | { eventID: string },
) {
  const events = ProtocolEventTable
  const bound = position && (
    "eventID" in position ? eq(events.id, position.eventID) :
    "before" in position ? lt(events.seq, position.before) : gt(events.seq, position.after)
  )
  const row = db.select().from(events)
    .where(and(
      eq(events.aggregate_type, "session"),
      eq(events.aggregate_id, sessionID),
      inArray(events.type, Object.values(MISSION_EXECUTION_CLOSURE_EVENT_TYPES)),
      bound,
    ))
    .orderBy(position && "after" in position ? asc(events.seq) : desc(events.seq)).limit(1).get()
  if (!row) return undefined
  return { closure: closureFromEvent(ProtocolStore.projectEvent(row))!, sequence: row.seq }
}

export function currentMissionExecutionClosureInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
): MissionExecutionClosure | undefined {
  return missionExecutionBoundaryInTransaction(db, sessionID)?.closure
}

export function findMissionExecutionCloseByRequestInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    missionID: string
    source: z.infer<typeof MissionExecutionCloseSource>
    requestID: string
  },
): Extract<MissionExecutionClosure, { state: "closing" | "closed" }> | undefined {
  const events = ProtocolEventTable
  const rows = db
    .select()
    .from(events)
    .where(
      and(
        eq(events.aggregate_type, "session"),
        eq(events.aggregate_id, input.sessionID),
        eq(events.source, input.source),
        inArray(events.type, [
          MISSION_EXECUTION_CLOSURE_EVENT_TYPES.closing,
          MISSION_EXECUTION_CLOSURE_EVENT_TYPES.closed,
          "mission.closure.replayed",
          ...(input.source === "mission.archive" ? ["mission.archive.applied"] : []),
        ]),
      ),
    )
    .orderBy(desc(events.seq))
    .all()
  let closingMatch: Extract<MissionExecutionClosure, { state: "closing" }> | undefined
  for (const row of rows) {
    if (row.type === "mission.archive.applied" || row.type === "mission.closure.replayed") {
      const event = ProtocolStore.projectEvent(row)
      const payload = event.payload as { missionID?: unknown; requestID?: unknown } | undefined
      if (payload?.missionID === input.missionID && payload?.requestID === input.requestID) {
        return {
          state: "closed",
          eventID: event.id,
          missionID: input.missionID,
          sessionID: input.sessionID,
          operationID: event.correlationID ?? event.id,
          source: input.source,
          requestID: input.requestID,
          provenance: { kind: "request", surface: "api", reason: input.source === "mission.archive" ? "Archive" : "Abort" },
        }
      }
      continue
    }
    const closure = closureFromEvent(ProtocolStore.projectEvent(row))
    if (!closure || (closure.state !== "closing" && closure.state !== "closed")) continue
    if (closure.missionID !== input.missionID || closure.requestID !== input.requestID) continue
    if (closure.state === "closed") return closure
    closingMatch ??= closure
  }
  if (!closingMatch) return undefined
  const settledRow = db
    .select()
    .from(events)
    .where(
      and(
        eq(events.aggregate_type, "session"),
        eq(events.aggregate_id, input.sessionID),
        eq(events.type, MISSION_EXECUTION_CLOSURE_EVENT_TYPES.closed),
        eq(events.correlation_id, closingMatch.operationID),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1)
    .get()
  if (settledRow) {
    const settled = closureFromEvent(ProtocolStore.projectEvent(settledRow))
    if (settled?.state === "closed") return settled
  }
  return closingMatch
}
