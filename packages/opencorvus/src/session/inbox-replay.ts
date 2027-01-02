import z from "zod"
import { nonBlankUnicodeString } from "@/util/unicode-schema"
import { NamedError } from "@opencorvus-ai/util/error"
import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { Database, and, asc, desc, eq, gt, sql, type SQL } from "@/storage/db"
import { MessageTable, sessionInboxLanes, sessionInboxSourceKinds, SessionInboxEventTable, SessionInboxItemTable, type SessionInboxEventKind } from "./session.sql"
import { assistantAcceptsInputSql, operatorInputStoppedSql } from "./completed-reply"
import { PromptInput, hasMeaningfulPromptParts } from "./prompt/schema"
import { sessionNotDeletedSql } from "./retention-read"

export const Lane = z.enum(sessionInboxLanes)
export type Lane = z.infer<typeof Lane>

export const SourceKind = z.enum(sessionInboxSourceKinds)
export type SourceKind = z.infer<typeof SourceKind>

export const PartInput = PromptInput.shape.parts.element
export type PartInput = z.infer<typeof PartInput>

export const ModelSelection = z.object({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
})
export type ModelSelection = z.infer<typeof ModelSelection>

export const Entry = z
  .object({
    id: Identifier.schema("session_inbox_item"),
    sessionID: Identifier.schema("session"),
    requestID: z.string().min(1).optional(),
    lane: Lane,
    sourceKind: SourceKind,
    author: z.string().min(1),
    agent: z.string().min(1),
    model: ModelSelection.optional(),
    variant: z.string().trim().min(1).optional(),
    parts: z.array(PartInput),
    metadata: z.record(z.string(), z.unknown()).optional(),
    textPreview: z.string(),
    editable: z.boolean(),
    attachmentCount: z.number().int().nonnegative(),
    timeCreated: z.number().int().positive(),
    timeUpdated: z.number().int().positive(),
  })
  .meta({ ref: "SessionInboxEntry" })
export type Entry = z.infer<typeof Entry>

export const Capabilities = z
  .object({
    enqueue: z.boolean(),
    edit: z.boolean(),
    remove: z.boolean(),
    reorder: z.boolean(),
    steer: z.boolean(),
    resume: z.boolean(),
    clear: z.boolean(),
  })
  .meta({ ref: "SessionInboxCapabilities" })
export type Capabilities = z.infer<typeof Capabilities>

export const ParkedFailure = z
  .object({
    reason: z.string(),
    name: z.string().optional(),
    message: z.string().optional(),
  })
  .meta({ ref: "SessionInboxParkedFailure" })
export type ParkedFailure = z.infer<typeof ParkedFailure>

export const View = z
  .object({
    sessionID: Identifier.schema("session"),
    revision: z.number().int().nonnegative(),
    nextTurn: z.array(Entry),
    nextStep: z.array(Entry),
    parked: z.boolean(),
    lastFailure: ParkedFailure.optional(),
    capabilities: Capabilities,
  })
  .meta({ ref: "SessionInboxView" })
export type View = z.infer<typeof View>

export const Event = {
  Updated: BusEvent.define(
    "session.inbox.updated",
    z.object({
      sessionID: Identifier.schema("session"),
      view: View,
      updatedAt: z.number().int().positive(),
    }),
  ),
}

export const ItemNotPendingError = NamedError.create(
  "SessionInboxItemNotPendingError",
  z.object({
    sessionID: z.string(),
    itemID: z.string(),
    message: z.string(),
  }),
)

export const EditUnsupportedError = NamedError.create(
  "SessionInboxEditUnsupportedError",
  z.object({
    sessionID: z.string(),
    itemID: z.string(),
    message: z.string(),
  }),
)

export const EditConflictError = NamedError.create(
  "SessionInboxEditConflictError",
  z.object({
    sessionID: z.string(),
    itemID: z.string(),
    message: z.string(),
  }),
)

export const ClearConflictError = NamedError.create(
  "SessionInboxClearConflictError",
  z.object({
    sessionID: z.string(),
    expectedRevision: z.number().int().nonnegative(),
    actualRevision: z.number().int().nonnegative(),
    message: z.string(),
  }),
)

export const MoveConflictError = NamedError.create(
  "SessionInboxMoveConflictError",
  z.object({
    sessionID: z.string(),
    itemID: z.string(),
    message: z.string(),
  }),
)

export const SteerUnavailableError = NamedError.create(
  "SessionInboxSteerUnavailableError",
  z.object({
    sessionID: z.string(),
    itemID: z.string(),
    message: z.string(),
  }),
)

export const RequestConflictError = NamedError.create(
  "SessionInboxRequestConflictError",
  z.object({
    sessionID: z.string(),
    requestID: z.string(),
    message: z.string(),
  }),
)

export interface ActiveClaim<T = Entry> {
  readonly claimID: string
  readonly ownerGeneration: string
  readonly targetLane: Lane
  readonly items: readonly T[]
  readonly timeCreated: number
}

export interface ProjectionState<T = Entry> {
  readonly sessionID: string
  readonly revision: number
  readonly nextTurn: readonly T[]
  readonly nextStep: readonly T[]
  readonly activeClaim?: ActiveClaim<T>
  readonly lastFailure?: ParkedFailure
}

export const EnqueueInput = z.object({
  sessionID: Identifier.schema("session"),
  requestID: nonBlankUnicodeString({ maxLength: 200, blankMessage: "requestID must not be blank" }).optional(),
  lane: Lane.default("next_turn"),
  sourceKind: SourceKind.default("user"),
  author: z.string().trim().min(1).default("user"),
  agent: z.string().trim().min(1).default("chat"),
  model: Entry.shape.model,
  variant: z.string().trim().min(1).nullable().optional(),
  parts: PromptInput.shape.parts.min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
})
export type EnqueueInput = z.input<typeof EnqueueInput>

export const hasPartsContent = hasMeaningfulPromptParts

export function literalText(parts: readonly PartInput[]): string {
  return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n")
}

export function itemRowToEntry(
  row: typeof SessionInboxItemTable.$inferSelect,
  lane: Lane,
  overrideParts?: readonly PartInput[],
  timeUpdated = row.time_created,
): Entry {
  const parts = overrideParts ? [...overrideParts] : z.array(PartInput).parse(row.parts)
  const body = parts.filter((part) => part.type === "text")
  const attachmentCount = parts.length - body.length
  // One editor represents one contiguous user body. Files between captions
  // carry meaning, and a file-only submission gets a leading instruction.
  const start = parts.findIndex((part) => part.type === "text")
  const editable = row.author === "user" && parts.length > 0 && body.every((part, index) =>
    parts[start + index] === part &&
    (part.kind === undefined || part.kind === "user_content") &&
    (part.source === undefined || part.source === "user"),
  )
  const textPreview = body.map((part) => part.text).join("\n").replace(/\s+/g, " ").trim()
  const metadata = overrideParts ? UserInputProvenance.edit(row.metadata ?? undefined, literalText(parts)) : row.metadata
  return {
    id: row.id,
    sessionID: row.session_id,
    ...(row.request_id ? { requestID: row.request_id } : {}),
    lane,
    sourceKind: row.source_kind,
    author: row.author,
    agent: row.agent,
    ...(row.model ? { model: row.model } : {}),
    ...(row.variant ? { variant: row.variant } : {}),
    parts,
    ...(metadata ? { metadata } : {}),
    textPreview,
    editable,
    attachmentCount,
    timeCreated: row.time_created,
    timeUpdated,
  }
}

export type Position = Pick<Entry, "id" | "lane" | "timeUpdated"> & {
  enqueueSeq: number
  edit?: PartInput[]
  deletedChild?: boolean
}

type QueueEvent = Pick<typeof SessionInboxEventTable.$inferSelect, "seq" | "kind" | "payload" | "time_created"> & {
  enqueuedID: string | null
  deletedChild?: number
}

export interface Queue {
  readonly sessionID: string
  revision: number
  nextTurn: Position[]
  nextStep: Position[]
  activeClaim?: ActiveClaim<Position>
  lastFailure?: ParkedFailure
}

/** One transaction-local projection for both replay and freshly inserted events. */
function applyEvent(queue: Queue, event: QueueEvent) {
  queue.revision = event.seq
  const { nextTurn, nextStep, activeClaim } = queue
  const removeByID = (itemID: string): Position | undefined => {
    const turnIdx = nextTurn.findIndex((entry) => entry.id === itemID)
    if (turnIdx >= 0) return nextTurn.splice(turnIdx, 1)[0]
    const stepIdx = nextStep.findIndex((entry) => entry.id === itemID)
    if (stepIdx >= 0) return nextStep.splice(stepIdx, 1)[0]
  }

  const payload = event.payload
  switch (event.kind) {
    case "enqueued": {
      const itemID = event.enqueuedID
      if (!itemID) return
      const lane: Lane = payload.lane === "next_step" ? "next_step" : "next_turn"
      if (nextTurn.some((e) => e.id === itemID) || nextStep.some((e) => e.id === itemID)) return
      const entry = { id: itemID, lane, enqueueSeq: event.seq, timeUpdated: event.time_created, deletedChild: !!event.deletedChild }
      if (lane === "next_step") nextStep.push(entry)
      else nextTurn.push(entry)
      break
    }
    case "edited": {
      const itemID = String(payload.itemID ?? "")
      const parts = z.array(PartInput).safeParse(payload.parts)
      if (!parts.success) return
      const entry = nextTurn.find((item) => item.id === itemID) ?? nextStep.find((item) => item.id === itemID)
      if (entry) {
        entry.edit = parts.data
        entry.timeUpdated = event.time_created
      }
      break
    }
    case "moved": {
      const itemID = String(payload.itemID ?? "")
      const rawIndex = typeof payload.toIndex === "number" ? Math.trunc(payload.toIndex) : 0
      const removed = removeByID(itemID)
      if (!removed) return
      const clamped = Math.max(0, Math.min(rawIndex, nextTurn.length))
      nextTurn.splice(clamped, 0, { ...removed, lane: "next_turn", timeUpdated: event.time_created })
      break
    }
    case "promoted": {
      const itemID = String(payload.itemID ?? "")
      const turnIdx = nextTurn.findIndex((entry) => entry.id === itemID)
      if (turnIdx < 0) return
      const [entry] = nextTurn.splice(turnIdx, 1)
      nextStep.push({ ...entry!, lane: "next_step", timeUpdated: event.time_created })
      break
    }
    case "removed": {
      const itemID = String(payload.itemID ?? "")
      removeByID(itemID)
      break
    }
    case "cleared": {
      nextStep.length = 0
      nextTurn.length = 0
      queue.lastFailure = undefined
      break
    }
    case "claimed": {
      const claimID = String(payload.claimID ?? "")
      const ownerGeneration = String(payload.ownerGeneration ?? "")
      const targetLane: Lane = payload.targetLane === "next_step" ? "next_step" : "next_turn"
      const itemIDs = Array.isArray(payload.itemIDs) ? payload.itemIDs.map(String) : []
      const claimedItems: Position[] = []
      for (const itemID of itemIDs) {
        const removed = removeByID(itemID)
        if (removed) claimedItems.push(removed)
      }
      if (claimID && claimedItems.length > 0) {
        queue.activeClaim = {
          claimID,
          ownerGeneration,
          targetLane,
          items: claimedItems,
          timeCreated: event.time_created,
        }
      }
      break
    }
    case "admitted": {
      const claimID = String(payload.claimID ?? "")
      if (activeClaim?.claimID === claimID) queue.activeClaim = undefined
      queue.lastFailure = undefined
      break
    }
    case "returned": {
      const claimID = String(payload.claimID ?? "")
      if (activeClaim?.claimID !== claimID) break
      const existingIDs = new Set([...nextTurn.map((e) => e.id), ...nextStep.map((e) => e.id)])
      const restored = activeClaim.items
        .filter((entry) => !existingIDs.has(entry.id))
        .map((entry) => ({
          ...entry,
          lane: "next_turn" as const,
          timeUpdated: event.time_created,
        }))
      queue.nextTurn = [...restored, ...nextTurn]
      queue.activeClaim = undefined
      const reason = typeof payload.reason === "string" ? payload.reason : ""
      if (reason === "failed_before_admission") {
        const failure = payload.failure as { name?: unknown; message?: unknown } | undefined
        queue.lastFailure = {
          reason,
          ...(typeof failure?.name === "string" && failure.name ? { name: failure.name } : {}),
          ...(typeof failure?.message === "string" && failure.message ? { message: failure.message } : {}),
        }
      } else {
        queue.lastFailure = undefined
      }
      break
    }
  }
}

export function readEvents(db: Database.TxOrDb, sessionID: string | readonly string[], filter?: SQL) {
  const event = SessionInboxEventTable
  const item = SessionInboxItemTable
  const childID = sql`json_extract(${item.metadata}, '$.backgroundWakeup.childSessionID')`
  return db
    .select({
      sessionID: event.session_id, seq: event.seq, kind: event.kind, payload: event.payload, time_created: event.time_created,
      enqueuedID: item.id,
      deletedChild: sql<number>`CASE WHEN ${item.source_kind} = 'subagent' THEN NOT (${sessionNotDeletedSql(childID)}) ELSE 0 END`,
    })
    .from(event)
    .leftJoin(item, and(
      eq(event.kind, "enqueued"),
      eq(item.session_id, event.session_id),
      eq(item.id, sql`json_extract(${event.payload}, '$.itemID')`),
    ))
    .where(and(typeof sessionID === "string"
      ? eq(event.session_id, sessionID)
      : sql`${event.session_id} IN (SELECT value FROM json_each(${JSON.stringify(sessionID)}))`, filter))
    .orderBy(asc(event.session_id), asc(event.seq))
    .all()
}

export function replayPositions(sessionID: string, events: readonly QueueEvent[]): Queue {
  const queue: Queue = { sessionID, revision: 0, nextTurn: [], nextStep: [] }
  for (const event of events) applyEvent(queue, event)
  return queue
}

// Positional edits must replay against exactly the lanes used to calculate
// their offsets. Record outstanding removals before the next mutation.
export function positionsForUpdate(db: Database.TxOrDb, sessionID: string, events = readEvents(db, sessionID)) {
  const queue = replayPositions(sessionID, events)
  retireDeletedChildWakes(db, queue)
  return queue
}

export function readPositions(db: Database.TxOrDb, sessionID: string, events = readEvents(db, sessionID)): Queue {
  // Earlier writers could leave a deleted child's notification pending.
  // Replay moves and claims in full before deciding which positions are live.
  const queue = replayPositions(sessionID, events)
  queue.nextTurn = queue.nextTurn.filter(entry => !entry.deletedChild)
  queue.nextStep = queue.nextStep.filter(entry => !entry.deletedChild)
  return queue
}

/** A claim remains exclusive only while its exact physical generation owns it. */
export function reclaimInTransaction(
  db: Database.TxOrDb,
  queue: Queue,
  retainedGeneration?: string,
  reason = "dead_owner_recovery",
  failure?: { name: string; message: string },
) {
  const claim = queue.activeClaim
  if (!claim || claim.ownerGeneration === retainedGeneration) return false
  appendEvent(db, queue, "returned", { claimID: claim.claimID, reason, ...(failure ? { failure } : {}) })
  retireDeletedChildWakes(db, queue)
  return true
}

export function readOriginals(db: Database.TxOrDb, queue: Queue) {
  const { sessionID, nextTurn, nextStep, activeClaim } = queue
  const ids = [...nextTurn, ...nextStep, ...(activeClaim?.items ?? [])].map((entry) => entry.id)
  const rows = ids.length ? db.select().from(SessionInboxItemTable)
    .where(and(
      eq(SessionInboxItemTable.session_id, sessionID),
      sql`${SessionInboxItemTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    )).all() : []
  return new Map(rows.map((row) => [row.id, row]))
}

export function materialize(db: Database.TxOrDb, queue: Queue, originals = readOriginals(db, queue)): ProjectionState {
  const { sessionID, revision, nextTurn, nextStep, activeClaim, lastFailure } = queue
  const hydrate = (position: Position) =>
    itemRowToEntry(originals.get(position.id)!, position.lane, position.edit, position.timeUpdated)
  return {
    sessionID,
    revision,
    nextTurn: nextTurn.map(hydrate),
    nextStep: nextStep.map(hydrate),
    ...(activeClaim ? { activeClaim: { ...activeClaim, items: activeClaim.items.map(hydrate) } } : {}),
    ...(lastFailure ? { lastFailure } : {}),
  }
}

export function appendEvent(
  db: Database.TxOrDb,
  queue: Queue,
  kind: SessionInboxEventKind,
  payload: Record<string, unknown>,
  now = Date.now(),
) {
  const event = { seq: queue.revision + 1, kind, payload, time_created: now }
  db.insert(SessionInboxEventTable).values({
    ...event,
    id: Identifier.ascending("session_inbox_event"),
    session_id: queue.sessionID,
  }).run()
  applyEvent(queue, { ...event, enqueuedID: kind === "enqueued" ? String(payload.itemID) : null })
}

// A claimed notification stays with its owner. If the owner returns it,
// the child may have disappeared while the receipt was out of the queue.
export function retireDeletedChildWakes(db: Database.TxOrDb, queue: Queue) {
  const stale = [...queue.nextTurn, ...queue.nextStep].filter(entry => entry.deletedChild)
  for (const { id } of stale) appendEvent(db, queue, "removed", { itemID: id })
  return stale.length > 0
}

/**
 * Locate the latest inbox-admitted user input that never received an assistant
 * reply and was not stopped by an operator. Used to reconcile crashes between
 * inbox admission (`skipPendingDelivery: true`) and first assistant creation.
 */
export function findStrandedAdmittedInputInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
): { messageID: string; claimID: string } | undefined {
  const latestAdmitted = db
    .select({
      seq: SessionInboxEventTable.seq,
      payload: SessionInboxEventTable.payload,
    })
    .from(SessionInboxEventTable)
    .where(and(eq(SessionInboxEventTable.session_id, sessionID), eq(SessionInboxEventTable.kind, "admitted")))
    .orderBy(desc(SessionInboxEventTable.seq))
    .limit(1)
    .get()
  if (!latestAdmitted) return undefined
  const payload = latestAdmitted.payload as { claimID?: unknown; admittedMessageIDs?: unknown }
  const claimID = typeof payload?.claimID === "string" ? payload.claimID : undefined
  const admittedIDs = Array.isArray(payload?.admittedMessageIDs)
    ? payload.admittedMessageIDs.filter((id): id is string => typeof id === "string" && id.length > 0)
    : []
  const messageID = admittedIDs.at(-1)
  if (!claimID || !messageID) return undefined

  const userRow = db
    .select({ id: MessageTable.id, time_created: MessageTable.time_created })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        eq(MessageTable.id, messageID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
      ),
    )
    .get()
  if (!userRow) return undefined

  const newerUser = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        sql`(${MessageTable.time_created} > ${userRow.time_created} OR (${MessageTable.time_created} = ${userRow.time_created} AND ${MessageTable.id} > ${userRow.id}))`,
      ),
    )
    .limit(1)
    .get()
  if (newerUser) return undefined

  const hasAssistant = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${messageID}` }),
      ),
    )
    .limit(1)
    .get()
  if (hasAssistant) return undefined

  const stopped = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(and(eq(MessageTable.id, messageID), operatorInputStoppedSql(sql`${sessionID}`, sql`${messageID}`)))
    .limit(1)
    .get()
  if (stopped) return undefined

  return { messageID, claimID }
}

/**
 * Check whether a persisted direct user input still lacks any assistant reply
 * and has not been superseded by a newer user turn or operator stop.
 */
export function isStrandedDirectInputInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  messageID: string,
): boolean {
  const userRow = db
    .select({ id: MessageTable.id, time_created: MessageTable.time_created })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        eq(MessageTable.id, messageID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
      ),
    )
    .get()
  if (!userRow) return false

  const newerUser = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        sql`(${MessageTable.time_created} > ${userRow.time_created} OR (${MessageTable.time_created} = ${userRow.time_created} AND ${MessageTable.id} > ${userRow.id}))`,
      ),
    )
    .limit(1)
    .get()
  if (newerUser) return false

  const hasAssistant = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${messageID}` }),
      ),
    )
    .limit(1)
    .get()
  if (hasAssistant) return false

  const stopped = db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(and(eq(MessageTable.id, messageID), operatorInputStoppedSql(sql`${sessionID}`, sql`${messageID}`)))
    .limit(1)
    .get()
  return !stopped
}
