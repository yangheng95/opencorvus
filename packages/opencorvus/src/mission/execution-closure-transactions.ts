import { createHash } from "node:crypto"
import z from "zod"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolDeliveryReceiptTable, ProtocolEventTable, ProtocolInboxTable } from "@/protocol/protocol.sql"
import { activeSchedulerMissionOpenedEventIDSql, schedulerSessionWakeHasNoSettledReplySql, schedulerWakeMessageMatchesInTransaction } from "@/protocol/session-wake-state"
import { Database, and, desc, eq, gt, lt, sql } from "@/storage/db"
import { Identifier } from "@/id/id"
import { NamedError } from "@opencorvus-ai/util/error"
import { assertSessionArchiveTarget } from "@/session/archive-target"
import { SessionTable } from "@/session/session.sql"
import { sessionDeletedInTransaction } from "@/session/retention-read"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Config } from "@/config/config"
import { Session } from "@/session"
import {
  MISSION_EXECUTION_CLOSURE_EVENT_TYPES,
  MissionExecutionOpenedPayload,
  MissionExecutionTerminalPayload,
  closureFromEvent,
  currentMissionExecutionClosureInTransaction,
  type MissionExecutionClosure,
} from "./execution-closure-facts"
import { Bus } from "@/bus"
import { currentMissionDeleteRetentionIntentInTransaction, ensureMissionDeleteRetentionIntentInTransaction } from "./retention-facts"

export const MissionExecutionClosingError = NamedError.create(
  "MissionExecutionClosingError",
  z
    .object({
      message: z.string(),
      missionID: z.string().min(1),
      sessionID: z.string().min(1),
      operationID: z.string().uuid(),
      closureEventID: z.string().min(1),
    })
    .strict(),
)

export const MissionExecutionWakeClosedError = NamedError.create(
  "MissionExecutionWakeClosedError",
  z
    .object({
      message: z.string(),
      missionID: z.string().min(1),
      sessionID: z.string().min(1),
      state: z.enum(["closing", "closed"]),
      operationID: z.string().uuid(),
      closureEventID: z.string().min(1),
    })
    .strict(),
)

export const MissionExecutionWakeNotOpenedError = NamedError.create(
  "MissionExecutionWakeNotOpenedError",
  z
    .object({
      message: z.string(),
      missionID: z.string().min(1),
      sessionID: z.string().min(1),
    })
    .strict(),
)

export const MissionExecutionWakeInputConflictError = NamedError.create(
  "MissionExecutionWakeInputConflictError",
  z
    .object({
      message: z.string(),
      missionID: z.string().min(1),
      sessionID: z.string().min(1),
      requestID: z.string().min(1),
      acceptedFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      receivedFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      closureEventID: Identifier.schema("protocol_event"),
    })
    .strict(),
)

const MissionOperatorAttachmentInput = z
  .object({
    type: z.literal("file"),
    mime: z.string(),
    url: z.string(),
    filename: z.string().nullable(),
    presentation: z.literal("attachment-index").nullable(),
  })
  .strict()

export const MissionOperatorAcceptedInput = z
  .object({
    text: z.string(),
    model: z.string().nullable(),
    variant: z.string().trim().min(1).nullable().optional(),
    attachments: z.array(MissionOperatorAttachmentInput),
    configPatch: Config.Overlay,
    context: z.record(z.string(), z.unknown()),
  })
  .strict()
export type MissionOperatorAcceptedInput = z.input<typeof MissionOperatorAcceptedInput>

// The request fingerprint covers the caller's patch. Resolve the old role selection
// only against the Session being updated, never against a later replay.
export function missionOperatorConfigPatch(current: Readonly<Config.Overlay>, patch: Config.Overlay): Config.Overlay {
  if (patch.agent !== undefined) return patch
  const mission = {
    ...(patch.model && current.agent?.mission?.model ? { model: null } : {}),
    ...(patch.variant !== undefined && current.agent?.mission?.variant ? { variant: null } : {}),
  }
  return Object.keys(mission).length ? { ...patch, agent: { mission } } : patch
}

export function missionOperatorAttachmentInputs(parts: readonly unknown[]) {
  return parts.map((part) => {
    const value = z
      .object({
        type: z.literal("file"),
        mime: z.string(),
        url: z.string(),
        filename: z.string().optional(),
        presentation: z.literal("attachment-index").optional(),
      })
      .passthrough()
      .parse(part)
    return MissionOperatorAttachmentInput.parse({
      type: "file",
      mime: value.mime,
      url: value.url,
      filename: value.filename ?? null,
      presentation: value.presentation ?? null,
    })
  })
}

export function operatorAcceptedInputFingerprint(input: MissionOperatorAcceptedInput): string {
  return canonicalDigestSource("mission-operator-accepted-input-v1", MissionOperatorAcceptedInput.parse(input)).sha256
}

export function deterministicOperationUUID(material: string): string {
  const bytes = createHash("sha256").update("opencorvus.mission.operator-operation.v1\0").update(material).digest()
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function currentMissionExecutionClosure(sessionID: string): MissionExecutionClosure | undefined {
  return Database.use((db) => currentMissionExecutionClosureInTransaction(db, sessionID))
}

export function assertMissionRetentionAdmissionInTransaction(
  db: Database.TxOrDb,
  input: {
    missionID: string
    sessionID: string
    closure: Extract<MissionExecutionClosure, { state: "closed" }>
  },
): void {
  Database.requireActiveTransaction("assertMissionRetentionAdmissionInTransaction")
  const session = db
    .select({ archivedAt: SessionTable.time_archived })
    .from(SessionTable)
    .where(eq(SessionTable.id, input.sessionID))
    .get()
  const deleted = sessionDeletedInTransaction(db, input.sessionID)
  const deleteGate = currentMissionDeleteRetentionIntentInTransaction(db, input.sessionID)
  if (session?.archivedAt === null && !deleted && !deleteGate) return
  throw closedWakeError(input.closure, deleted || deleteGate
    ? `Mission ${input.missionID} was deleted under closure event ${input.closure.eventID}.`
    : `Mission ${input.missionID} is archived under closure event ${input.closure.eventID}.`)
}

export function commitMissionRetentionGateInTransaction(
  db: Database.TxOrDb,
  input: {
    closure: Extract<MissionExecutionClosure, { state: "closing" }>
    settledAt: number
    expectedArchivedAt?: number
  },
): void {
  Database.requireActiveTransaction("commitMissionRetentionGateInTransaction")
  if (input.closure.source === "mission.archive") {
    const row = db
      .update(SessionTable)
      .set({ time_archived: input.settledAt, time_updated: input.settledAt })
      .where(eq(SessionTable.id, input.closure.sessionID))
      .returning()
      .get()
    if (!row) throw new Error(`Mission ${input.closure.missionID} Session disappeared before archive gate`)
    Bus.publishOwnedInTransaction(Session.Event.Updated, { info: Session.fromRow(row), archiveUpdated: true })
    return
  }
  if (input.closure.source === "mission.delete") {
    assertSessionArchiveTarget(db, input.closure.sessionID, input.expectedArchivedAt)
    ensureMissionDeleteRetentionIntentInTransaction(db, {
      missionID: input.closure.missionID,
      sessionID: input.closure.sessionID,
      requestID: input.closure.requestID,
      provenance: input.closure.provenance,
    })
  }
}

export function appendMissionExecutionClosureInTransaction(
  input:
    | (z.input<typeof MissionExecutionOpenedPayload> & {
        sessionID: string
        operationID: string
        eventID?: string
        state: "opened"
        source: string
      })
    | (z.input<typeof MissionExecutionTerminalPayload> & {
        sessionID: string
        operationID: string
        eventID?: string
        state: "closing" | "closed"
        source: string
      }),
): MissionExecutionClosure {
  Database.requireActiveTransaction("appendMissionExecutionClosureInTransaction")
  const payload =
    input.state === "opened"
      ? MissionExecutionOpenedPayload.parse({
          missionID: input.missionID,
          requestID: input.requestID,
          requestFingerprint: input.requestFingerprint,
        })
      : MissionExecutionTerminalPayload.parse({
          missionID: input.missionID,
          requestID: input.requestID,
          provenance: input.provenance,
        })
  const event = ProtocolStore.appendEventInTransaction({
    id: input.eventID,
    kind: "event",
    type: MISSION_EXECUTION_CLOSURE_EVENT_TYPES[input.state],
    aggregate: "session",
    aggregate_id: input.sessionID,
    session_id: null,
    source: input.source,
    correlation_id: input.operationID,
    payload,
  })
  return closureFromEvent(event)!
}

export function unansweredMissionSchedulerWakeInTransaction(
  db: Database.TxOrDb,
  closure: MissionExecutionClosure,
) {
  Database.requireActiveTransaction("unansweredMissionSchedulerWakeInTransaction")
  if (closure.state !== "closing") {
    throw new Error(`Mission wake terminal assertion requires closing state, got ${closure.state}`)
  }
  const closingEvent = db
    .select({ seq: ProtocolEventTable.seq, emittedAt: ProtocolEventTable.emitted_at })
    .from(ProtocolEventTable)
    .where(eq(ProtocolEventTable.id, closure.eventID))
    .get()
  if (!closingEvent) throw new Error(`Mission closure event ${closure.eventID} disappeared before terminal assertion`)
  const openedEvent = db
    .select({ id: ProtocolEventTable.id, seq: ProtocolEventTable.seq })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "session"),
        eq(ProtocolEventTable.aggregate_id, closure.sessionID),
        eq(ProtocolEventTable.type, MISSION_EXECUTION_CLOSURE_EVENT_TYPES.opened),
        lt(ProtocolEventTable.seq, closingEvent.seq),
      ),
    )
    .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id))
    .limit(1)
    .get()
  if (!openedEvent) {
    const impossibleWake = db
      .select({ inboxID: ProtocolInboxTable.id })
      .from(ProtocolInboxTable)
      .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
      .innerJoin(
        ProtocolDeliveryReceiptTable,
        eq(ProtocolDeliveryReceiptTable.inbox_id, ProtocolInboxTable.id),
      )
      .where(
        and(
          eq(ProtocolInboxTable.actor, "session"),
          eq(ProtocolInboxTable.actor_id, closure.sessionID),
          eq(ProtocolEventTable.type, "scheduler.message"),
          lt(ProtocolEventTable.seq, closingEvent.seq),
          sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.kind') = 'session_wake'`,
        ),
      )
      .limit(1)
      .get()
    if (impossibleWake) {
      throw new Error(
        `Draft Mission closure ${closure.eventID} found scheduler wake ${impossibleWake.inboxID} without an opened occurrence`,
      )
    }
    return
  }
  const userMessageID = sql<string>`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.message_id')`
  const unsettled = db
    .select({
      inboxID: ProtocolInboxTable.id,
      eventID: ProtocolInboxTable.envelope_id,
      messageID: userMessageID,
    })
    .from(ProtocolInboxTable)
    .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
    .innerJoin(
      ProtocolDeliveryReceiptTable,
      eq(ProtocolDeliveryReceiptTable.inbox_id, ProtocolInboxTable.id),
    )
    .where(
      and(
        eq(ProtocolInboxTable.actor, "session"),
        eq(ProtocolInboxTable.actor_id, closure.sessionID),
        eq(ProtocolEventTable.type, "scheduler.message"),
        gt(ProtocolEventTable.seq, openedEvent.seq),
        eq(activeSchedulerMissionOpenedEventIDSql(), openedEvent.id),
        lt(ProtocolEventTable.seq, closingEvent.seq),
        sql`json_extract(${ProtocolDeliveryReceiptTable.receipt}, '$.kind') = 'session_wake'`,
        schedulerSessionWakeHasNoSettledReplySql(),
      ),
    )
    .orderBy(ProtocolEventTable.seq, ProtocolInboxTable.id)
    .limit(1)
    .get()
  if (!unsettled) return
  if (
    !schedulerWakeMessageMatchesInTransaction(db, {
      sessionID: closure.sessionID,
      messageID: unsettled.messageID,
      eventID: unsettled.eventID,
      inboxID: unsettled.inboxID,
    })
  ) {
    throw new Error(
      `Scheduler inbox ${unsettled.inboxID} session wake Message occurrence is invalid during Mission closure`,
    )
  }
  return { ...unsettled, terminalAt: closingEvent.emittedAt }
}
export function closedWakeError(terminal: Extract<MissionExecutionClosure, { state: "closing" | "closed" }>, message: string) {
  const { missionID, sessionID, state, operationID, eventID: closureEventID } = terminal
  return new MissionExecutionWakeClosedError({ message, missionID, sessionID, state, operationID, closureEventID })
}
