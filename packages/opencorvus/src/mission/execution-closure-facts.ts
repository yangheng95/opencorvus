import z from "zod"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { Database, and, desc, eq, sql } from "@/storage/db"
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

export function currentMissionExecutionClosureInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
): MissionExecutionClosure | undefined {
  const row = db
    .select({ id: ProtocolEventTable.id })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "session"),
        eq(ProtocolEventTable.aggregate_id, sessionID),
        sql`${ProtocolEventTable.type} IN (${sql.join(
          Object.values(MISSION_EXECUTION_CLOSURE_EVENT_TYPES).map((type) => sql`${type}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id))
    .limit(1)
    .get()
  return closureFromEvent(row ? ProtocolStore.requireEvent(row.id) : undefined)
}
