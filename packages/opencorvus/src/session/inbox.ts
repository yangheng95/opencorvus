import { createHash } from "node:crypto"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { Database, and, asc, desc, eq, sql } from "@/storage/db"
import { canonicalJSONValue } from "@/util/canonical-digest"
import {
  SessionInboxEventTable,
  SessionInboxItemTable,
  SessionTable,
  type SessionInboxEventKind,
  type SessionInboxLane,
  type SessionInboxSourceKind,
} from "./session.sql"
import { PromptInput } from "./prompt/schema"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"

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
    model: ModelSelection.optional(),
    parts: z.array(PartInput).min(1),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  export type EnqueueInput = z.input<typeof EnqueueInput>

  const wakeWaiters = new Map<string, Set<() => void>>()
  const postCancelWakeLatches = new Set<string>()
  let postCancelWakeHandler: ((sessionID: string, directory: string) => void) | undefined

  export function registerPostCancelWakeHandler(handler: (sessionID: string, directory: string) => void): void {
    postCancelWakeHandler = handler
  }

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

  export function latchPostCancelWake(sessionID: string): void {
    postCancelWakeLatches.add(sessionID)
  }

  export function consumePostCancelWakeLatch(sessionID: string): boolean {
    return postCancelWakeLatches.delete(sessionID) && hasPending(sessionID)
  }

  export function clearPostCancelWakeLatch(sessionID: string): void {
    postCancelWakeLatches.delete(sessionID)
  }

  export function replayPostCancelWakeIfLatched(sessionID: string, directory: string): boolean {
    if (!consumePostCancelWakeLatch(sessionID)) return false
    postCancelWakeHandler?.(sessionID, directory)
    return true
  }

  export function hasPartsContent(parts: readonly PartInput[]): boolean {
    return parts.some((part) => part.type !== "text" || part.text.trim().length > 0)
  }

  export function literalText(parts: readonly PartInput[]): string {
    return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n")
  }

  function summarizeParts(parts: readonly PartInput[]): {
    textPreview: string
    editable: boolean
    attachmentCount: number
  } {
    const textPieces: string[] = []
    let attachmentCount = 0
    for (const part of parts) {
      if (part.type === "text") {
        const trimmed = part.text.trim()
        if (trimmed) textPieces.push(trimmed)
      } else {
        attachmentCount += 1
      }
    }
    const textPreview = textPieces.join("\n").replace(/\s+/g, " ").trim()
    const editable = parts.length > 0 && attachmentCount === 0 && parts.every((part) => part.type === "text")
    return { textPreview, editable, attachmentCount }
  }

  function itemRowToEntry(
    row: typeof SessionInboxItemTable.$inferSelect,
    lane: Lane,
    overrideParts?: readonly PartInput[],
    timeUpdated = row.time_created,
  ): Entry {
    const parts = overrideParts ? [...overrideParts] : z.array(PartInput).parse(row.parts)
    const { textPreview, editable, attachmentCount } = summarizeParts(parts)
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
      parts,
      ...(metadata ? { metadata } : {}),
      textPreview,
      editable: row.author === "user" && editable,
      attachmentCount,
      timeCreated: row.time_created,
      timeUpdated,
    }
  }

  function enqueueFingerprint(input: {
    lane: Lane
    sourceKind: SourceKind
    author: string
    agent: string
    model?: ModelSelection
    parts: readonly PartInput[]
    metadata?: Record<string, unknown>
  }): string {
    const canonical = canonicalJSONValue({
      lane: input.lane,
      sourceKind: input.sourceKind,
      author: input.author,
      agent: input.agent,
      model: input.model ?? null,
      parts: input.parts,
      metadata: input.metadata ?? null,
    })
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex")
  }

  function itemRowFingerprint(row: typeof SessionInboxItemTable.$inferSelect, initialLane: Lane): string {
    return enqueueFingerprint({
      lane: initialLane,
      sourceKind: row.source_kind,
      author: row.author,
      agent: row.agent,
      model: row.model ?? undefined,
      parts: z.array(PartInput).parse(row.parts),
      metadata: row.metadata ?? undefined,
    })
  }

  type Position = Pick<Entry, "id" | "lane" | "timeUpdated"> & { edit?: PartInput[] }

  type QueueEvent = Pick<typeof SessionInboxEventTable.$inferSelect, "seq" | "kind" | "payload" | "time_created"> & {
    enqueuedID: string | null
  }

  /** Replay order and claims before reading the submitted bodies that are still needed. */
  function reduce(sessionID: string, events: readonly QueueEvent[]): ProjectionState<Position> {
    let nextTurn: Position[] = []
    let nextStep: Position[] = []
    let activeClaim: ActiveClaim<Position> | undefined
    let revision = 0

    const removeByID = (itemID: string): Position | undefined => {
      const turnIdx = nextTurn.findIndex((entry) => entry.id === itemID)
      if (turnIdx >= 0) return nextTurn.splice(turnIdx, 1)[0]
      const stepIdx = nextStep.findIndex((entry) => entry.id === itemID)
      if (stepIdx >= 0) return nextStep.splice(stepIdx, 1)[0]
    }

    for (const event of events) {
      revision = event.seq
      const payload = event.payload
      switch (event.kind) {
        case "enqueued": {
          const itemID = event.enqueuedID
          if (!itemID) continue
          const lane: Lane = payload.lane === "next_step" ? "next_step" : "next_turn"
          if (nextTurn.some((e) => e.id === itemID) || nextStep.some((e) => e.id === itemID)) continue
          const entry = { id: itemID, lane, timeUpdated: event.time_created }
          if (lane === "next_step") nextStep.push(entry)
          else nextTurn.push(entry)
          break
        }
        case "edited": {
          const itemID = String(payload.itemID ?? "")
          const parts = z.array(PartInput).safeParse(payload.parts)
          if (!parts.success) continue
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
          if (!removed) continue
          const clamped = Math.max(0, Math.min(rawIndex, nextTurn.length))
          nextTurn.splice(clamped, 0, { ...removed, lane: "next_turn", timeUpdated: event.time_created })
          break
        }
        case "promoted": {
          const itemID = String(payload.itemID ?? "")
          const turnIdx = nextTurn.findIndex((entry) => entry.id === itemID)
          if (turnIdx < 0) continue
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
          nextStep = []
          nextTurn = []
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
            activeClaim = {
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
          if (activeClaim?.claimID === claimID) activeClaim = undefined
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
          nextTurn = [...restored, ...nextTurn]
          activeClaim = undefined
          break
        }
      }
    }

    return {
      sessionID,
      revision,
      nextTurn,
      nextStep,
      ...(activeClaim ? { activeClaim } : {}),
    }
  }

  function readPositions(db: Database.TxOrDb, sessionID: string) {
    const event = SessionInboxEventTable
    const item = SessionInboxItemTable
    const events = db
      .select({
        seq: event.seq, kind: event.kind, payload: event.payload, time_created: event.time_created,
        enqueuedID: item.id,
      })
      .from(event)
      .leftJoin(item, and(
        eq(event.kind, "enqueued"),
        eq(item.session_id, event.session_id),
        eq(item.id, sql`json_extract(${event.payload}, '$.itemID')`),
      ))
      .where(eq(event.session_id, sessionID))
      .orderBy(asc(event.seq))
      .all()
    return reduce(sessionID, events)
  }

  function loadStateInTransaction(db: Database.TxOrDb, sessionID: string): ProjectionState {
    const { revision, nextTurn, nextStep, activeClaim } = readPositions(db, sessionID)
    const ids = [...nextTurn, ...nextStep, ...(activeClaim?.items ?? [])].map((entry) => entry.id)
    const rows = ids.length ? db.select().from(SessionInboxItemTable)
      .where(and(
        eq(SessionInboxItemTable.session_id, sessionID),
        sql`${SessionInboxItemTable.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      )).all() : []
    const originals = new Map(rows.map((row) => [row.id, row]))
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

  function appendEventInTransaction(
    db: Database.TxOrDb,
    input: {
      sessionID: string
      currentRevision: number
      kind: SessionInboxEventKind
      payload: Record<string, unknown>
      now?: number
    },
  ): { seq: number; timeCreated: number } {
    const seq = input.currentRevision + 1
    const timeCreated = input.now ?? Date.now()
    db.insert(SessionInboxEventTable)
      .values({
        id: Identifier.ascending("session_inbox_event"),
        session_id: input.sessionID,
        seq,
        kind: input.kind,
        payload: input.payload,
        time_created: timeCreated,
      })
      .run()
    return { seq, timeCreated }
  }

  function capabilitiesForSessionInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    activeExecution: boolean,
  ): Capabilities {
    const session = db.select({ kind: SessionTable.kind }).from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
    const writable = session?.kind === "assistant" || session?.kind === "mission"
    return {
      enqueue: writable,
      edit: writable,
      remove: writable,
      reorder: writable,
      steer: writable && activeExecution,
      resume: writable && !activeExecution,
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
      capabilities: capabilitiesForSessionInTransaction(db, state.sessionID, activeExecution),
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
    return localExecution(sessionID) ?? (SessionPromptOwner.activeExecution(sessionID) !== undefined)
  }

  function publishView(view: View): void {
    try {
      void Bus.publish(Event.Updated, {
        sessionID: view.sessionID,
        view,
        updatedAt: Date.now(),
      })
    } catch {
      // Outside an initialized Instance context (e.g., direct storage unit tests)
      // there is no live Bus subscriber to notify.
    }
  }

  export function state(sessionID: string): ProjectionState {
    return Database.transaction((db) => loadStateInTransaction(db, sessionID))
  }

  export function view(sessionID: string, options?: { activeExecution?: boolean }): View {
    const active = options?.activeExecution ?? isSessionActive(sessionID)
    // Items and events must belong to the same snapshot when a peer enqueues
    // between the two reads. Otherwise the cursor can skip the new item.
    return Database.transaction((db) => buildViewInTransaction(db, loadStateInTransaction(db, sessionID), active))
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

  export function hasPending(sessionID: string): boolean {
    const current = Database.transaction((db) => readPositions(db, sessionID))
    return current.nextTurn.length > 0 || current.nextStep.length > 0
  }

  export function hasPendingNextStep(sessionID: string): boolean {
    return Database.transaction((db) => readPositions(db, sessionID).nextStep.length > 0)
  }

  export type NewItemAdmission = (db: Database.TxOrDb, state: ProjectionState) => void

  export function enqueue(rawInput: EnqueueInput, options?: { deferSteer?: boolean; admitNew?: NewItemAdmission }): {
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
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      if (input.requestID) {
        const existing = db
          .select()
          .from(SessionInboxItemTable)
          .where(and(eq(SessionInboxItemTable.session_id, input.sessionID), eq(SessionInboxItemTable.request_id, input.requestID)))
          .get()
        if (existing) {
          const events = db
            .select()
            .from(SessionInboxEventTable)
            .where(eq(SessionInboxEventTable.session_id, input.sessionID))
            .orderBy(asc(SessionInboxEventTable.seq))
            .all()
          const enqueueEvent = events.find(
            (event) => event.kind === "enqueued" && String(event.payload.itemID ?? "") === existing.id,
          )
          const initialLane: Lane = enqueueEvent?.payload.lane === "next_step" ? "next_step" : "next_turn"
          const expectedFingerprint = itemRowFingerprint(existing, initialLane)
          const receivedFingerprint = enqueueFingerprint(input)
          if (expectedFingerprint !== receivedFingerprint) {
            throw new RequestConflictError({
              sessionID: input.sessionID,
              requestID: input.requestID,
              message: `Inbox request ${input.requestID} was already accepted with different content`,
            })
          }
          const current = loadStateInTransaction(db, input.sessionID)
          const liveEntry =
            current.nextTurn.find((entry) => entry.id === existing.id) ??
            current.nextStep.find((entry) => entry.id === existing.id) ??
            itemRowToEntry(existing, initialLane)
          const pos =
            liveEntry.lane === "next_step"
              ? current.nextStep.findIndex((entry) => entry.id === existing.id)
              : current.nextTurn.findIndex((entry) => entry.id === existing.id)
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
      const current = loadStateInTransaction(db, input.sessionID)
      // Exact replays above acknowledge the original receipt. Only a new
      // append needs approval from the current execution occurrence.
      options?.admitNew?.(db, current)
      db.insert(SessionInboxItemTable)
        .values({
          id: itemID,
          session_id: input.sessionID,
          request_id: input.requestID ?? null,
          source_kind: input.sourceKind,
          author: input.author,
          agent: input.agent,
          model: input.model ?? null,
          parts: input.parts as unknown as Record<string, unknown>[],
          metadata: input.metadata ?? null,
          time_created: now,
        })
        .run()
      const enqueued = appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "enqueued",
        payload: {
          itemID,
          lane: input.lane,
          ...(input.requestID ? { requestID: input.requestID } : {}),
        },
        now,
      })
      // The original lane belongs to request identity. Move a deferred steer
      // atomically so readers only ever see it at the tail of the next turn.
      const deferred = options?.deferSteer && input.lane === "next_step"
      if (deferred) {
        appendEventInTransaction(db, {
          sessionID: input.sessionID,
          currentRevision: enqueued.seq,
          kind: "moved",
          payload: { itemID, toIndex: current.nextTurn.length },
          now,
        })
      }
      const updated = loadStateInTransaction(db, input.sessionID)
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
    if (!result.deduplicated) {
      publishView(result.view)
      notifyWake(input.sessionID)
    }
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
      const current = loadStateInTransaction(db, input.sessionID)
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
          message: "Only text-only queued messages can be edited inline",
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
      const nextParts: PartInput[] = [{ type: "text", text: input.text }]
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "edited",
        payload: {
          itemID: input.itemID,
          parts: nextParts,
        },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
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
  function prepareTurnQueue(db: Database.TxOrDb, current: ProjectionState): ProjectionState {
    if (!current.nextStep.length) return current
    let revision = current.revision
    for (const [toIndex, entry] of current.nextStep.entries()) {
      revision = appendEventInTransaction(db, {
        sessionID: current.sessionID,
        currentRevision: revision,
        kind: "moved",
        payload: { itemID: entry.id, toIndex },
      }).seq
    }
    return loadStateInTransaction(db, current.sessionID)
  }

  export function move(
    input: { sessionID: string; itemID: string } & ({ toIndex: number; expectedNeighborID?: string } | { forResume: true }),
  ): { view: View } {
    const forResume = "forResume" in input
    const toIndex = forResume ? 0 : input.toIndex
    const neighborID = forResume ? undefined : input.expectedNeighborID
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
        active = owner.active !== undefined
      }
      if (forResume && active) throw conflict()
      const pending = loadStateInTransaction(db, input.sessionID)
      const current = active ? pending : prepareTurnQueue(db, pending)
      const fromIndex = current.nextTurn.findIndex((entry) => entry.id === input.itemID)
      if (fromIndex < 0 && !current.nextStep.some((entry) => entry.id === input.itemID)) {
        throw new ItemNotPendingError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: `Inbox item ${input.itemID} is no longer pending`,
        })
      }
      // Arrow actions refer to the neighbor shown to the user, even when
      // another view edits, claims or reorders messages before this write.
      if (
        fromIndex < 0 ||
        (neighborID !== undefined && (Math.abs(fromIndex - toIndex) !== 1 || current.nextTurn[toIndex]?.id !== neighborID))
      ) {
        throw conflict()
      }
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "moved",
        payload: { itemID: input.itemID, toIndex },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
      return { view: buildViewInTransaction(db, updated, active) }
    })
    publishView(result.view)
    return result
  }

  export function promoteToSteer(input: {
    sessionID: string
    itemID: string
    requireRunning?: boolean
  }): { item: Entry; view: View } {
    const active = isSessionActive(input.sessionID)
    if (input.requireRunning !== false && !active) {
      throw new SteerUnavailableError({
        sessionID: input.sessionID,
        itemID: input.itemID,
        message: "Current Session is not actively running; use send_now or resume instead",
      })
    }
    const result = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, input.sessionID)
      if (!current.nextTurn.some((entry) => entry.id === input.itemID)) {
        if (current.nextStep.some((entry) => entry.id === input.itemID)) {
          throw new SteerUnavailableError({
            sessionID: input.sessionID,
            itemID: input.itemID,
            message: `Inbox item ${input.itemID} is already queued for next-step steering`,
          })
        }
        throw new ItemNotPendingError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: `Inbox item ${input.itemID} is no longer pending`,
        })
      }
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "promoted",
        payload: { itemID: input.itemID },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
      const promoted = updated.nextStep.find((entry) => entry.id === input.itemID)!
      return { item: promoted, view: buildViewInTransaction(db, updated, active) }
    })
    publishView(result.view)
    notifyWake(input.sessionID)
    return result
  }

  export function remove(input: { sessionID: string; itemID: string }): { view: View } {
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, input.sessionID)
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
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "removed",
        payload: { itemID: input.itemID },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
      return { view: buildViewInTransaction(db, updated, active) }
    })
    publishView(result.view)
    return result
  }

  export function removePendingByRequestPrefix(input: {
    sessionID: string
    requestPrefix: string
  }): { removedCount: number; view: View } {
    const prefix = input.requestPrefix.trim()
    if (!prefix) return { removedCount: 0, view: view(input.sessionID) }
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, input.sessionID)
      const matching = [...current.nextTurn, ...current.nextStep].filter(
        (entry) => typeof entry.requestID === "string" && entry.requestID.startsWith(prefix),
      )
      if (matching.length === 0) {
        return { removedCount: 0, view: buildViewInTransaction(db, current, active) }
      }
      let rev = current.revision
      for (const entry of matching) {
        rev = appendEventInTransaction(db, {
          sessionID: input.sessionID,
          currentRevision: rev,
          kind: "removed",
          payload: { itemID: entry.id },
        }).seq
      }
      const updated = loadStateInTransaction(db, input.sessionID)
      return { removedCount: matching.length, view: buildViewInTransaction(db, updated, active) }
    })
    if (result.removedCount > 0) publishView(result.view)
    return result
  }

  export function clear(input: { sessionID: string; reason?: string }): { removedCount: number; view: View } {
    const active = isSessionActive(input.sessionID)
    const result = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, input.sessionID)
      const itemIDs = [...current.nextStep.map((e) => e.id), ...current.nextTurn.map((e) => e.id)]
      if (itemIDs.length === 0) {
        return { removedCount: 0, view: buildViewInTransaction(db, current, active) }
      }
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "cleared",
        payload: {
          itemIDs,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
      return { removedCount: itemIDs.length, view: buildViewInTransaction(db, updated, active) }
    })
    if (result.removedCount > 0) publishView(result.view)
    return result
  }

  /**
   * Atomically claim pending inbox items for the active prompt owner.
   * - `target = "next_step"`: drains all `nextStep` items (mid-turn steering + passive injections).
   * - `target = "next_turn"`: carries outstanding steers forward and claims just the head.
   */
  export function claim(input: {
    sessionID: string
    target: Lane
    ownerGeneration: string
  }): { claim: ActiveClaim; view: View } | undefined {
    const result = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, input.sessionID)
      if (current.activeClaim) {
        if (current.activeClaim.ownerGeneration === input.ownerGeneration) {
          return {
            claim: current.activeClaim,
            view: buildViewInTransaction(db, current, true),
            changed: false,
          }
        }
        return undefined
      }
      const queue = input.target === "next_turn" ? prepareTurnQueue(db, current) : current
      const selected = input.target === "next_turn" ? queue.nextTurn.slice(0, 1) : queue.nextStep
      if (selected.length === 0) return undefined
      const claimID = Identifier.ascending("session_inbox_event")
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: queue.revision,
        kind: "claimed",
        payload: {
          claimID,
          ownerGeneration: input.ownerGeneration,
          targetLane: input.target,
          itemIDs: selected.map((entry) => entry.id),
        },
      })
      const updated = loadStateInTransaction(db, input.sessionID)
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
  ): View {
    Database.requireActiveTransaction("SessionInbox.markAdmittedInTransaction")
    const current = loadStateInTransaction(db, input.sessionID)
    if (current.activeClaim?.claimID !== input.claimID) {
      throw new Error(`Session ${input.sessionID} inbox claim ${input.claimID} is not active during admission`)
    }
    appendEventInTransaction(db, {
      sessionID: input.sessionID,
      currentRevision: current.revision,
      kind: "admitted",
      payload: {
        claimID: input.claimID,
        admittedMessageIDs: [...input.admittedMessageIDs],
      },
      now: input.now,
    })
    return buildViewInTransaction(db, loadStateInTransaction(db, input.sessionID), true)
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
      const current = loadStateInTransaction(db, input.sessionID)
      if (current.activeClaim?.claimID !== input.claimID) return undefined
      appendEventInTransaction(db, {
        sessionID: input.sessionID,
        currentRevision: current.revision,
        kind: "returned",
        payload: {
          claimID: input.claimID,
          reason: input.reason,
        },
      })
      return buildViewInTransaction(db, loadStateInTransaction(db, input.sessionID), active)
    })
    if (viewAfter) publishView(viewAfter)
    return viewAfter
  }

  /**
   * Recover an unadmitted claim whose physical owner is gone or dead/reused.
   * Safe to call on startup, resume, or before reading/claiming.
   */
  export function recoverDeadOwnerClaim(sessionID: string): boolean {
    const observedState = state(sessionID)
    const claim = observedState.activeClaim
    if (!claim) return false
    const observedOwner = SessionPromptOwner.observeCurrent(sessionID)
    const ownerGoneOrDifferent =
      !observedOwner ||
      observedOwner.authority.generation !== claim.ownerGeneration ||
      observedOwner.observation === "dead_or_reused"
    if (!ownerGoneOrDifferent) return false

    const recoveredView = Database.immediateTransaction((db) => {
      const current = loadStateInTransaction(db, sessionID)
      if (current.activeClaim?.claimID !== claim.claimID) return undefined
      const currentOwner = SessionPromptOwner.currentInTransaction(db, sessionID)
      if (
        currentOwner &&
        currentOwner.generation === claim.ownerGeneration &&
        observedOwner?.authority.generation === currentOwner.generation &&
        observedOwner.observation !== "dead_or_reused"
      ) {
        return undefined
      }
      appendEventInTransaction(db, {
        sessionID,
        currentRevision: current.revision,
        kind: "returned",
        payload: {
          claimID: claim.claimID,
          reason: "dead_owner_recovery",
        },
      })
      const stillLive = currentOwner !== undefined && observedOwner?.observation !== "dead_or_reused"
      return buildViewInTransaction(db, loadStateInTransaction(db, sessionID), stillLive)
    })
    if (recoveredView) {
      publishView(recoveredView)
      return true
    }
    return false
  }

  /** Re-publish the current view (e.g., when transitioning into parked state after Stop). */
  export function publishCurrentView(sessionID: string, options?: { activeExecution?: boolean }): View {
    const currentView = view(sessionID, options)
    publishView(currentView)
    return currentView
  }
}
