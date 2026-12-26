import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure-facts"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Database, and, asc, desc, eq, ne, sql, type SQL } from "@/storage/db"
import { canonicalJSONValue } from "@/util/canonical-digest"
import {
  SessionInboxEventTable,
  SessionInboxItemTable,
  SessionPromptOwnerTable,
  SessionTable,
  type SessionInboxEventKind,
  type SessionInboxLane,
  type SessionInboxSourceKind,
} from "./session.sql"
import { PromptInput } from "./prompt/schema"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"
import { sessionNotDeletedSql } from "./retention-read"

export namespace SessionInbox {
  export const Lane = z.enum(["next_turn", "next_step"])
  export type Lane = z.infer<typeof Lane>

  export const SourceKind = z.enum(["user", "mission", "goal_controller", "subagent", "tool_context"])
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

  export const View = z
    .object({
      sessionID: Identifier.schema("session"),
      revision: z.number().int().nonnegative(),
      nextTurn: z.array(Entry),
      nextStep: z.array(Entry),
      parked: z.boolean(),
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
  }

  export const EnqueueInput = z.object({
    sessionID: Identifier.schema("session"),
    requestID: z.string().trim().min(1).max(200).optional(),
    lane: Lane.default("next_turn"),
    sourceKind: SourceKind.default("user"),
    author: z.string().trim().min(1).default("user"),
    agent: z.string().trim().min(1).default("chat"),
    model: Entry.shape.model,
    variant: Entry.shape.variant,
    parts: PromptInput.shape.parts.min(1),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  export type EnqueueInput = z.input<typeof EnqueueInput>

  const wakeWaiters = new Map<string, Set<() => void>>()

  export function subscribeWake(sessionID: string, wake: () => void): () => void {
    let waiters = wakeWaiters.get(sessionID)
    if (!waiters) {
      waiters = new Set()
      wakeWaiters.set(sessionID, waiters)
    }
    waiters.add(wake)
    return () => {
      const current = wakeWaiters.get(sessionID)
      current?.delete(wake)
      if (current?.size === 0) wakeWaiters.delete(sessionID)
    }
  }

  export function notifyWake(sessionID: string): void {
    const waiters = wakeWaiters.get(sessionID)
    if (!waiters) return
    for (const wake of [...waiters]) wake()
  }

  export function hasPartsContent(parts: readonly PartInput[]): boolean {
    return parts.some((part) => part.type !== "text" || part.text.trim().length > 0)
  }

  export function literalText(parts: readonly PartInput[]): string {
    return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n")
  }

  function itemRowToEntry(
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

  type Position = Pick<Entry, "id" | "lane" | "timeUpdated"> & {
    enqueueSeq: number
    edit?: PartInput[]
    deletedChild?: boolean
  }

  type QueueEvent = Pick<typeof SessionInboxEventTable.$inferSelect, "seq" | "kind" | "payload" | "time_created"> & {
    enqueuedID: string | null
    deletedChild?: number
  }

  interface Queue {
    readonly sessionID: string
    revision: number
    nextTurn: Position[]
    nextStep: Position[]
    activeClaim?: ActiveClaim<Position>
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
        break
      }
    }
  }

  function readEvents(db: Database.TxOrDb, sessionID: string | readonly string[], filter?: SQL) {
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

  function replayPositions(sessionID: string, events: readonly QueueEvent[]): Queue {
    const queue: Queue = { sessionID, revision: 0, nextTurn: [], nextStep: [] }
    for (const event of events) applyEvent(queue, event)
    return queue
  }

  // Positional edits must replay against exactly the lanes used to calculate
  // their offsets. Record outstanding removals before the next mutation.
  function positionsForUpdate(db: Database.TxOrDb, sessionID: string, events = readEvents(db, sessionID)) {
    const queue = replayPositions(sessionID, events)
    retireDeletedChildWakes(db, queue)
    return queue
  }

  function readPositions(db: Database.TxOrDb, sessionID: string, events = readEvents(db, sessionID)): Queue {
    // Earlier writers could leave a deleted child's notification pending.
    // Replay moves and claims in full before deciding which positions are live.
    const queue = replayPositions(sessionID, events)
    queue.nextTurn = queue.nextTurn.filter(entry => !entry.deletedChild)
    queue.nextStep = queue.nextStep.filter(entry => !entry.deletedChild)
    return queue
  }

  function readOriginals(db: Database.TxOrDb, queue: Queue) {
    const { sessionID, nextTurn, nextStep, activeClaim } = queue
    const ids = [...nextTurn, ...nextStep, ...(activeClaim?.items ?? [])].map((entry) => entry.id)
    const rows = ids.length ? db.select().from(SessionInboxItemTable)
      .where(and(
        eq(SessionInboxItemTable.session_id, sessionID),
        sql`${SessionInboxItemTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      )).all() : []
    return new Map(rows.map((row) => [row.id, row]))
  }

  function materialize(db: Database.TxOrDb, queue: Queue, originals = readOriginals(db, queue)): ProjectionState {
    const { sessionID, revision, nextTurn, nextStep, activeClaim } = queue
    const hydrate = (position: Position) =>
      itemRowToEntry(originals.get(position.id)!, position.lane, position.edit, position.timeUpdated)
    return {
      sessionID,
      revision,
      nextTurn: nextTurn.map(hydrate),
      nextStep: nextStep.map(hydrate),
      ...(activeClaim ? { activeClaim: { ...activeClaim, items: activeClaim.items.map(hydrate) } } : {}),
    }
  }

  function appendEvent(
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

  export function isMissionOperator(item: Entry) {
    return item.sourceKind === "mission" && item.author === "user"
  }

  // A parked notification is valid work but cannot authorize a new Mission occurrence.
  function resumeEntry(db: Database.TxOrDb, state: ProjectionState, stoppedAt?: string) {
    const first = state.nextStep[0] ?? state.nextTurn[0]
    if (!first) return
    const current = currentMissionExecutionClosureInTransaction(db, state.sessionID)
    if (!current || current.state === "opened") return first
    if (current.state !== "closed" || current.source !== "mission.abort" || (stoppedAt && current.eventID !== stoppedAt)) return
    return state.nextStep.find(isMissionOperator) ?? state.nextTurn.find(isMissionOperator)
  }

  function capabilitiesForSessionInTransaction(db: Database.TxOrDb, state: ProjectionState, activeExecution: boolean): Capabilities {
    const session = db.select({ kind: SessionTable.kind }).from(SessionTable).where(eq(SessionTable.id, state.sessionID)).get()
    const writable = session?.kind === "assistant" || session?.kind === "mission"
    return {
      enqueue: writable,
      edit: writable,
      remove: writable,
      reorder: writable,
      steer: writable && activeExecution,
      resume: writable && !activeExecution && (session.kind !== "mission" || !!resumeEntry(db, state)),
      clear: writable,
    }
  }

  function buildViewInTransaction(db: Database.TxOrDb, state: ProjectionState, activeExecution: boolean): View {
    const hasPendingItems = state.nextTurn.length > 0 || state.nextStep.length > 0
    return {
      sessionID: state.sessionID,
      revision: state.revision,
      nextTurn: [...state.nextTurn],
      nextStep: [...state.nextStep],
      parked: !activeExecution && hasPendingItems,
      capabilities: capabilitiesForSessionInTransaction(db, state, activeExecution),
    }
  }

  function localExecution(sessionID: string): boolean | undefined {
    // The assistant row covers a single model step. A live local turn also
    // owns the gaps between those rows, including tool and prompt preparation.
    const phase = SessionPromptState.promptPhase(sessionID)
    if (phase !== "absent") return phase === "open" && SessionStatus.isActive(sessionID)
    return undefined
  }

  export function isSessionActive(sessionID: string): boolean {
    const local = localExecution(sessionID)
    if (local !== undefined) return local
    const active = SessionPromptOwner.activeExecution(sessionID)
    return !!active && !active.authority.inbox_closing
  }

  /** A nested queue write releases a savepoint. Only the outer commit may
   * signal subscribers or start a new, independently owned execution. */
  export function afterCommit(notify: () => void): void {
    if (!Database.hasActiveTransaction()) return notify()
    Database.effect(() => Database.runOutsideContext(notify))
  }

  function publishView(view: View, wake = false): void {
    afterCommit(() => {
      void Bus.publish(Event.Updated, {
        sessionID: view.sessionID,
        view,
        updatedAt: Date.now(),
      })
      if (wake) notifyWake(view.sessionID)
    })
  }

  export function state(sessionID: string): ProjectionState {
    return Database.transaction((db) => materialize(db, readPositions(db, sessionID)))
  }

  export function view(sessionID: string, options?: { activeExecution?: boolean }): View {
    const active = options?.activeExecution ?? isSessionActive(sessionID)
    // Items and events must belong to the same snapshot when a peer enqueues
    // between the two reads. Otherwise the cursor can skip the new item.
    return Database.transaction((db) => buildViewInTransaction(db, materialize(db, readPositions(db, sessionID)), active))
  }

  /** External commits include unrelated projects. Inspect only the indexed
   * tail before loading any queue contents or observing a prompt owner. */
  export function updateAfter(sessionID: string, revision: number) {
    const events = SessionInboxEventTable
    const latest = Database.use((db) => db.select({ seq: events.seq })
      .from(events).where(eq(events.session_id, sessionID)).orderBy(desc(events.seq)).limit(1).get())
    if (!latest || latest.seq <= revision) return
    return { sessionID, view: view(sessionID), updatedAt: Date.now() }
  }

  // Edits affect content and version, never lane or claim membership. Keep the
  // partial replay private so its revision cannot be used for writes or views.
  function membershipEvents(db: Database.TxOrDb, sessions: string | readonly string[]) {
    return readEvents(db, sessions, ne(SessionInboxEventTable.kind, "edited"))
  }

  function membership(sessionID: string) {
    return Database.use((db) => {
      const { nextTurn, nextStep, activeClaim } = readPositions(db, sessionID, membershipEvents(db, sessionID))
      return { nextTurn, nextStep, activeClaim }
    })
  }

  function countPending(
    { nextTurn, nextStep, activeClaim }: Pick<Queue, "nextTurn" | "nextStep" | "activeClaim">,
    options?: { includeClaim?: boolean },
  ) {
    return nextTurn.length + nextStep.length + (options?.includeClaim && activeClaim ? activeClaim.items.length : 0)
  }

  export function pendingCount(sessionID: string, options?: { includeClaim?: boolean }): number {
    return countPending(membership(sessionID), options)
  }

  export function hasPending(sessionID: string | readonly string[], options?: { includeClaim?: boolean }): boolean {
    if (typeof sessionID === "string") return pendingCount(sessionID, options) > 0
    if (!sessionID.length) return false
    return Database.use((db) => {
      const events = membershipEvents(db, sessionID)
      for (const [id, group] of Map.groupBy(events, row => row.sessionID)) {
        if (countPending(readPositions(db, id, group), options) > 0) return true
      }
      return false
    })
  }

  export function hasPendingNextStep(sessionID: string): boolean {
    return membership(sessionID).nextStep.length > 0
  }

  function requestWake(db: Database.TxOrDb, queue: Queue) {
    RuntimeExecutionSettlement.assertAdmissionOpen("session_wake_loop")
    SessionPromptOwner.requestInboxWake(db, queue.sessionID, queue.revision)
  }

  function pendingThrough(queue: Pick<Queue, "nextTurn" | "nextStep">, through: number) {
    const requested = (item: Position) => item.enqueueSeq <= through
    return queue.nextTurn.some(requested) || queue.nextStep.some(requested)
  }

  export function hasPendingThrough(sessionID: string, through: number): boolean {
    return through > 0 && pendingThrough(membership(sessionID), through)
  }

  function acknowledgeWake(db: Database.TxOrDb, owner: SessionPromptOwner.Authority) {
    const table = SessionPromptOwnerTable
    db.update(table).set({ inbox_wake_seq: 0 }).where(and(
      eq(table.session_id, owner.session_id), eq(table.generation, owner.generation),
      eq(table.inbox_closing, false), eq(table.inbox_wake_seq, owner.inbox_wake_seq),
    )).run()
  }

  /** Only an explicit wake issued to this physical owner can leave standby.
   * Later passive inputs must not inherit an already satisfied request. */
  export function shouldWakeFromStandby(sessionID: string, signal: AbortSignal): boolean {
    const owner = SessionPromptOwner.current(sessionID)
    if (!owner?.inbox_wake_seq || owner.inbox_closing || SessionPromptState.promptOwner(sessionID) !== signal ||
      SessionPromptState.localOwnerGeneration(sessionID, owner.directory) !== owner.generation) return false
    if (hasPendingThrough(sessionID, owner.inbox_wake_seq)) return true
    // A concurrent, newer wake must survive this owner's return to standby.
    Database.immediateTransaction(db => acknowledgeWake(db, owner))
    return false
  }

  export function requestResume(sessionID: string) {
    const active = isSessionActive(sessionID)
    return Database.immediateTransaction((db) => {
      const queue = positionsForUpdate(db, sessionID)
      const state = materialize(db, queue)
      const resumed = !!resumeEntry(db, state)
      if (resumed) requestWake(db, queue)
      return { resumed, view: buildViewInTransaction(db, state, resumed || active) }
    })
  }

  export type NewItemAdmission = (db: Database.TxOrDb, state: ProjectionState<Position>) => void

  function requestRow(db: Database.TxOrDb, sessionID: string, requestID: string) {
    return db.select().from(SessionInboxItemTable)
      .where(and(eq(SessionInboxItemTable.session_id, sessionID), eq(SessionInboxItemTable.request_id, requestID))).get()
  }

  export function hasRequest(sessionID: string, requestID: string) {
    return Database.use(db => Boolean(requestRow(db, sessionID, requestID)))
  }

  export function enqueue(rawInput: EnqueueInput, options?: { wakeup?: boolean; admitNew?: NewItemAdmission }): {
    item: Entry
    view: View
    deduplicated: boolean
    position: number
  } {
    const input = EnqueueInput.parse(rawInput)
    if (!hasPartsContent(input.parts)) {
      throw new EditUnsupportedError({
        sessionID: input.sessionID,
        itemID: input.requestID ?? "new",
        message: "Inbox message must include non-whitespace text or an attachment",
      })
    }
    // Compare the same immutable fields we insert. Edits and moves only change the projection.
    const content = {
      session_id: input.sessionID,
      request_id: input.requestID ?? null,
      source_kind: input.sourceKind,
      author: input.author,
      agent: input.agent,
      model: input.model ?? null,
      variant: input.variant ?? null,
      parts: input.parts as unknown as Record<string, unknown>[],
      metadata: input.metadata ?? null,
    }
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const events = readEvents(db, input.sessionID)
      if (input.requestID) {
        const existing = requestRow(db, input.sessionID, input.requestID)
        if (existing) {
          const { id, time_created: _created, ...original } = existing
          const enqueueEvent = events.find((event) => event.enqueuedID === id)
          const initialLane: Lane = enqueueEvent?.payload.lane === "next_step" ? "next_step" : "next_turn"
          if (initialLane !== input.lane || canonicalJSONValue(original) !== canonicalJSONValue(content)) {
            throw new RequestConflictError({
              sessionID: input.sessionID,
              requestID: input.requestID,
              message: `Inbox request ${input.requestID} was already accepted with different content`,
            })
          }
          const current = materialize(db, readPositions(db, input.sessionID, events))
          const liveEntry =
            current.nextTurn.find((entry) => entry.id === id) ??
            current.nextStep.find((entry) => entry.id === id) ??
            current.activeClaim?.items.find((entry) => entry.id === id) ??
            itemRowToEntry(existing, initialLane)
          const pos =
            liveEntry.lane === "next_step"
              ? current.nextStep.indexOf(liveEntry)
              : current.nextTurn.indexOf(liveEntry)
          return {
            item: liveEntry,
            view: buildViewInTransaction(db, current, active),
            deduplicated: true,
            position: pos,
          }
        }
      }

      const now = Date.now()
      const itemID = Identifier.ascending("session_inbox_item")
      const queue = positionsForUpdate(db, input.sessionID, events)
      // Exact replays above acknowledge the original receipt. Only a new
      // append needs approval from the current execution occurrence.
      options?.admitNew?.(db, queue)
      db.insert(SessionInboxItemTable)
        .values({ id: itemID, ...content, time_created: now })
        .run()
      appendEvent(db, queue, "enqueued", {
        itemID,
        lane: input.lane,
        ...(input.requestID ? { requestID: input.requestID } : {}),
      }, now)
      // The original lane belongs to request identity. Move a deferred steer
      // atomically so readers only ever see it at the tail of the next turn.
      const deferred = input.lane === "next_step" && options?.wakeup !== false &&
        SessionPromptOwner.currentInTransaction(db, input.sessionID)?.inbox_closing
      if (deferred) {
        appendEvent(db, queue, "moved", { itemID, toIndex: queue.nextTurn.length }, now)
      }
      if (options?.wakeup !== false) requestWake(db, queue)
      const updated = materialize(db, queue)
      const list = input.lane === "next_step" && !deferred ? updated.nextStep : updated.nextTurn
      const position = list.findIndex((entry) => entry.id === itemID)
      const item = list[position]!
      return {
        item,
        view: buildViewInTransaction(db, updated, active),
        deduplicated: false,
        position,
      }
    })
    if (!result.deduplicated) publishView(result.view, options?.wakeup !== false)
    return result
  }

  export function edit(input: {
    sessionID: string
    itemID: string
    expectedText: string
    text: string
  }): { item: Entry; view: View } {
    if (!input.text.trim()) {
      throw new EditUnsupportedError({
        sessionID: input.sessionID,
        itemID: input.itemID,
        message: "Edited queue message must include non-whitespace text",
      })
    }
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const queue = positionsForUpdate(db, input.sessionID)
      const originals = readOriginals(db, queue)
      const current = materialize(db, queue, originals)
      const target =
        current.nextTurn.find((entry) => entry.id === input.itemID) ??
        current.nextStep.find((entry) => entry.id === input.itemID)
      if (!target) {
        throw new ItemNotPendingError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: `Inbox item ${input.itemID} is no longer pending`,
        })
      }
      if (!target.editable) {
        throw new EditUnsupportedError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "Inline editing requires a single user text block or a file-only user message",
        })
      }
      // Compare only this item's literal text. Moving it or editing a sibling
      // changes the queue revision without changing the editor's base.
      const saved = literalText(target.parts)
      if (saved === input.text) return { item: target, view: buildViewInTransaction(db, current, active) }
      if (saved !== input.expectedText) {
        throw new EditConflictError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "The queued message changed. Review the saved text before editing again.",
        })
      }
      // An edited event replaces the entire message on replay. Replace only
      // the contiguous user text range and carry every original file in order.
      const nextParts = [...target.parts]
      const first = nextParts.find((part) => part.type === "text")
      nextParts.splice(first ? nextParts.indexOf(first) : 0, nextParts.length - target.attachmentCount, {
        ...first, type: "text", text: input.text,
      })
      appendEvent(db, queue, "edited", {
        itemID: input.itemID,
        parts: nextParts,
      })
      const updated = materialize(db, queue, originals)
      const edited =
        updated.nextTurn.find((entry) => entry.id === input.itemID) ??
        updated.nextStep.find((entry) => entry.id === input.itemID)!
      return { item: edited, view: buildViewInTransaction(db, updated, active) }
    })
    publishView(result.view)
    return result
  }

  // A new turn has no running step to steer. Keep the visible order and the
  // original enqueue identities, including when recovering a parked inbox.
  function prepareTurnQueue(db: Database.TxOrDb, current: Queue) {
    for (const [toIndex, entry] of [...current.nextStep].entries()) {
      appendEvent(db, current, "moved", { itemID: entry.id, toIndex })
    }
  }

  export function move(
    input: { sessionID: string; itemID: string } & (
      | { toIndex: number; expectedNeighborID?: string }
      | { kind: "steer" | "send_now" }
    ),
  ): { view: View; steered: boolean } {
    const send = "kind" in input
    const toIndex = send ? 0 : input.toIndex
    const neighborID = send ? undefined : input.expectedNeighborID
    if (!Number.isInteger(toIndex) || toIndex < 0) {
      throw new EditUnsupportedError({
        sessionID: input.sessionID,
        itemID: input.itemID,
        message: "Target queue index must be a non-negative integer",
      })
    }
    const conflict = () => new MoveConflictError({
      sessionID: input.sessionID,
      itemID: input.itemID,
      message: "The requested move no longer matches the queue order",
    })
    // Observe the process outside the write lock. Match its generation and
    // turn inside the same transaction as the decision to merge the lanes.
    const local = localExecution(input.sessionID)
    const observed = local === undefined ? SessionPromptOwner.observeCurrent(input.sessionID) : undefined
    const result = Database.immediateTransaction((db) => {
      let active = local
      if (active === undefined) {
        const owner = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, input.sessionID, observed)
        if (!owner.stable) throw conflict()
        active = !!owner.active && !owner.active.authority.inbox_closing
      }
      if (send && input.kind === "steer" && !active) {
        throw new SteerUnavailableError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "Current Session is not actively running; use send_now or resume instead",
        })
      }
      const steered = send && active
      const current = positionsForUpdate(db, input.sessionID)
      if (!active) prepareTurnQueue(db, current)
      const fromIndex = current.nextTurn.findIndex((entry) => entry.id === input.itemID)
      if (fromIndex < 0 && !current.nextStep.some((entry) => entry.id === input.itemID)) {
        throw new ItemNotPendingError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: `Inbox item ${input.itemID} is no longer pending`,
        })
      }
      if (steered) {
        if (fromIndex < 0) {
          throw new SteerUnavailableError({
            sessionID: input.sessionID,
            itemID: input.itemID,
            message: `Inbox item ${input.itemID} is already queued for next-step steering`,
          })
        }
        appendEvent(db, current, "promoted", { itemID: input.itemID })
      } else {
        // Neighbor identities bind arrow actions to the order actually shown.
        if (
          fromIndex < 0 ||
          (neighborID !== undefined && (Math.abs(fromIndex - toIndex) !== 1 || current.nextTurn[toIndex]?.id !== neighborID))
        ) {
          throw conflict()
        }
        appendEvent(db, current, "moved", { itemID: input.itemID, toIndex })
      }
      const state = materialize(db, current)
      if (send && !steered && resumeEntry(db, state)?.id !== input.itemID) {
        throw new SteerUnavailableError({
          sessionID: input.sessionID, itemID: input.itemID,
          message: "Select a queued operator message to resume a stopped Mission",
        })
      }
      if (send) requestWake(db, current)
      return { steered, view: buildViewInTransaction(db, state, active || send) }
    })
    publishView(result.view, result.steered)
    return result
  }

  export function remove(input: { sessionID: string; itemID: string }): { view: View } {
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, input.sessionID)
      const exists =
        current.nextTurn.some((entry) => entry.id === input.itemID) ||
        current.nextStep.some((entry) => entry.id === input.itemID)
      if (!exists) {
        throw new ItemNotPendingError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: `Inbox item ${input.itemID} is no longer pending`,
        })
      }
      appendEvent(db, current, "removed", { itemID: input.itemID })
      const updated = materialize(db, current)
      return { view: buildViewInTransaction(db, updated, active) }
    })
    publishView(result.view)
    return result
  }

  export function removePendingRequests(input: {
    sessionID: string
    sourceKind: SourceKind
    requestIDs: readonly string[]
  }): { removedCount: number; view?: View } {
    const { sessionID, sourceKind, requestIDs } = input
    const active = isSessionActive(sessionID)
    const result = Database.immediateTransaction((db) => {
      // A synchronous reader can collect the command before its notice is enqueued.
      const item = SessionInboxItemTable
      const targets = new Set(db.select({ id: item.id }).from(item).where(and(
        eq(item.session_id, sessionID), eq(item.source_kind, sourceKind),
        sql`${item.request_id} IN (SELECT value FROM json_each(${JSON.stringify(requestIDs)}))`,
      )).all().map(row => row.id))
      if (!targets.size) return
      const queue = positionsForUpdate(db, sessionID)
      const matching = [...queue.nextTurn, ...queue.nextStep].filter(entry => targets.has(entry.id))
      if (!matching.length) return
      for (const { id } of matching) appendEvent(db, queue, "removed", { itemID: id })
      return { removedCount: matching.length, view: buildViewInTransaction(db, materialize(db, queue), active) }
    })
    if (!result) return { removedCount: 0 }
    publishView(result.view)
    return result
  }

  // A claimed notification stays with its owner. If the owner returns it,
  // the child may have disappeared while the receipt was out of the queue.
  function retireDeletedChildWakes(db: Database.TxOrDb, queue: Queue) {
    const stale = [...queue.nextTurn, ...queue.nextStep].filter(entry => entry.deletedChild)
    for (const { id } of stale) appendEvent(db, queue, "removed", { itemID: id })
    return stale.length > 0
  }

  export function retireDeletedChildWakesInTransaction(db: Database.TxOrDb, parentID: string) {
    Database.requireActiveTransaction("SessionInbox.retireDeletedChildWakesInTransaction")
    return retireDeletedChildWakes(db, replayPositions(parentID, readEvents(db, parentID)))
  }

  function restoreClaim(db: Database.TxOrDb, queue: Queue, claimID: string, reason: string) {
    appendEvent(db, queue, "returned", { claimID, reason })
    retireDeletedChildWakes(db, queue)
  }

  function reclaimInTransaction(
    db: Database.TxOrDb,
    queue: Queue,
    observed: SessionPromptOwner.ObservedAuthority | undefined,
    interruptGeneration?: string,
  ) {
    const claim = queue.activeClaim
    if (!claim) return false
    const interrupted = claim.ownerGeneration === interruptGeneration
    const owner = SessionPromptOwner.currentInTransaction(db, queue.sessionID)
    const confirmedDead = observed?.authority.generation === claim.ownerGeneration && observed.observation === "dead_or_reused"
    if (!interrupted && owner?.generation === claim.ownerGeneration && !confirmedDead) return false
    restoreClaim(db, queue, claim.claimID, interrupted ? "abort_clear_inbox" : "dead_owner_recovery")
    return true
  }

  export function clear(input: {
    sessionID: string
    reason?: string
    interruptGeneration?: string
  }): { removedCount: number; view: View } {
    const active = isSessionActive(input.sessionID)
    const observed = SessionPromptOwner.observeCurrent(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, input.sessionID)
      // Include this interrupt's unadmitted inputs at the clear boundary.
      // A later cancellation callback can only return a still-active claim.
      reclaimInTransaction(db, current, observed, input.interruptGeneration)
      const itemIDs = [...current.nextStep.map((e) => e.id), ...current.nextTurn.map((e) => e.id)]
      if (itemIDs.length === 0) {
        return { removedCount: 0, view: buildViewInTransaction(db, materialize(db, current), active) }
      }
      appendEvent(db, current, "cleared", {
        itemIDs,
        ...(input.reason ? { reason: input.reason } : {}),
      })
      const updated = materialize(db, current)
      return { removedCount: itemIDs.length, view: buildViewInTransaction(db, updated, active) }
    })
    if (result.removedCount > 0) publishView(result.view)
    return result
  }

  /**
   * Atomically claim pending inbox items for the active prompt owner.
   * - `target = "next_step"`: drains all `nextStep` items (mid-turn steering + passive injections).
   * - `target = "next_turn"`: claims the first eligible input after carrying outstanding steers forward.
   */
  export function claim(input: {
    sessionID: string
    target: Lane
    ownerGeneration: string
    resumeMissionFrom?: string
  }): { claim: ActiveClaim; view: View } | undefined {
    const result = Database.immediateTransaction((db) => {
      SessionPromptOwner.requireGenerationInTransaction(db, input.sessionID, input.ownerGeneration)
      const queue = positionsForUpdate(db, input.sessionID)
      if (queue.activeClaim) {
        if (queue.activeClaim.ownerGeneration !== input.ownerGeneration) return undefined
        const current = materialize(db, queue)
        return {
          claim: current.activeClaim!,
          view: buildViewInTransaction(db, current, true),
          changed: false,
        }
      }
      if (input.target === "next_turn") prepareTurnQueue(db, queue)
      const pending = input.target === "next_turn" ? queue.nextTurn : queue.nextStep
      if (!pending.length) return undefined
      const originals = readOriginals(db, queue)
      let first = pending[0]!.id
      if (input.target === "next_turn" && input.resumeMissionFrom) {
        const entry = resumeEntry(db, materialize(db, queue, originals), input.resumeMissionFrom)
        if (!entry) throw new Error(`Mission ${input.sessionID} requires a current operator resume to admit its inbox`)
        first = entry.id
      }
      const claimID = Identifier.ascending("session_inbox_event")
      appendEvent(db, queue, "claimed", {
        claimID,
        ownerGeneration: input.ownerGeneration,
        targetLane: input.target,
        itemIDs: input.target === "next_turn" ? [first] : pending.map(entry => entry.id),
      })
      const updated = materialize(db, queue, originals)
      return {
        claim: updated.activeClaim!,
        view: buildViewInTransaction(db, updated, true),
        changed: true,
      }
    })
    if (!result) return undefined
    if (result.changed) publishView(result.view)
    return { claim: result.claim, view: result.view }
  }

  /** Record admission inside the same immediate transaction that persists canonical User Message(s). */
  export function markAdmittedInTransaction(
    db: Database.TxOrDb,
    input: {
      sessionID: string
      claimID: string
      admittedMessageIDs: readonly string[]
      now?: number
    },
  ): void {
    Database.requireActiveTransaction("SessionInbox.markAdmittedInTransaction")
    const current = positionsForUpdate(db, input.sessionID)
    if (current.activeClaim?.claimID !== input.claimID) {
      throw new Error(`Session ${input.sessionID} inbox claim ${input.claimID} is not active during admission`)
    }
    const generation = current.activeClaim.ownerGeneration
    appendEvent(db, current, "admitted", {
      claimID: input.claimID,
      admittedMessageIDs: [...input.admittedMessageIDs],
    }, input.now)
    const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
    if (owner?.generation === generation && owner.inbox_wake_seq && !pendingThrough(current, owner.inbox_wake_seq)) {
      acknowledgeWake(db, owner)
    }
    publishView(buildViewInTransaction(db, materialize(db, current), true))
  }

  /** Return an unadmitted active claim back to the head of `next_turn` in original order. */
  export function returnClaim(input: {
    sessionID: string
    claimID: string
    reason: string
    activeExecution?: boolean
  }): View | undefined {
    const active = input.activeExecution ?? isSessionActive(input.sessionID)
    const viewAfter = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, input.sessionID)
      if (current.activeClaim?.claimID !== input.claimID) return undefined
      restoreClaim(db, current, input.claimID, input.reason)
      return buildViewInTransaction(db, materialize(db, current), active)
    })
    if (viewAfter) publishView(viewAfter)
    return viewAfter
  }

  /**
   * Recover an unadmitted claim whose physical owner is gone or dead/reused.
   * Safe to call on startup, resume, or before reading/claiming.
   */
  export function recoverDeadOwnerClaim(sessionID: string): boolean {
    const claim = membership(sessionID).activeClaim
    if (!claim) return false
    const observedOwner = SessionPromptOwner.observeCurrent(sessionID)
    if (observedOwner?.authority.generation === claim.ownerGeneration && observedOwner.observation !== "dead_or_reused")
      return false

    const active = isSessionActive(sessionID)
    const recoveredView = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, sessionID)
      if (current.activeClaim?.claimID !== claim.claimID || !reclaimInTransaction(db, current, observedOwner)) return
      return buildViewInTransaction(db, materialize(db, current), active)
    })
    if (recoveredView) publishView(recoveredView)
    return Boolean(recoveredView)
  }

  /** Re-publish the current view (e.g., when transitioning into parked state after Stop). */
  export function publishCurrentView(sessionID: string): View {
    const currentView = view(sessionID)
    publishView(currentView)
    return currentView
  }
}
