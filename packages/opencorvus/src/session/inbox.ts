import * as replay from "./inbox-replay"
import {
  itemRowToEntry,
  type Position,
  type Queue,
  readEvents,
  replayPositions,
  positionsForUpdate,
  readPositions,
  readOriginals,
  materialize,
  appendEvent,
  retireDeletedChildWakes,
  findStrandedAdmittedInputInTransaction,
} from "./inbox-replay"
import { operatorInputStop } from "./completed-reply"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure-facts"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Database, and, desc, eq, ne, sql } from "@/storage/db"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { SessionInboxEventTable, SessionInboxItemTable, SessionPromptOwnerTable, SessionTable } from "./session.sql"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"

export namespace SessionInbox {
  export const Lane = replay.Lane
  export type Lane = replay.Lane
  export const SourceKind = replay.SourceKind
  export type SourceKind = replay.SourceKind
  export const PartInput = replay.PartInput
  export type PartInput = replay.PartInput
  export const ModelSelection = replay.ModelSelection
  export type ModelSelection = replay.ModelSelection
  export const Entry = replay.Entry
  export type Entry = replay.Entry
  export const Capabilities = replay.Capabilities
  export type Capabilities = replay.Capabilities
  export const View = replay.View
  export type View = replay.View
  export const Event = replay.Event
  export const ItemNotPendingError = replay.ItemNotPendingError
  export const EditUnsupportedError = replay.EditUnsupportedError
  export const EditConflictError = replay.EditConflictError
  export const MoveConflictError = replay.MoveConflictError
  export const SteerUnavailableError = replay.SteerUnavailableError
  export const RequestConflictError = replay.RequestConflictError
  export interface ActiveClaim<T = Entry> extends replay.ActiveClaim<T> {}
  export interface ProjectionState<T = Entry> extends replay.ProjectionState<T> {}
  export const EnqueueInput = replay.EnqueueInput
  export type EnqueueInput = replay.EnqueueInput
  export const hasPartsContent = replay.hasPartsContent
  export const literalText = replay.literalText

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

  export function canEnqueueMissionSessionInTransaction(
    db: Database.TxOrDb,
    state: Pick<ProjectionState<unknown>, "sessionID" | "nextTurn" | "nextStep" | "activeClaim">,
  ): boolean {
    const closure = currentMissionExecutionClosureInTransaction(db, state.sessionID)
    if (closure?.state === "opened") return true
    return Boolean(
      closure?.state === "closed" &&
        closure.source === "mission.abort" &&
        (state.activeClaim || state.nextTurn.length || state.nextStep.length),
    )
  }

  function sessionArchivedInTransaction(db: Database.TxOrDb, sessionID: string): boolean {
    const row = db
      .select({ archived: SessionTable.time_archived })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get()
    return row?.archived !== null && row?.archived !== undefined
  }

  export function isSessionArchived(sessionID: string): boolean {
    return Database.use((db) => sessionArchivedInTransaction(db, sessionID))
  }

  function assertSessionNotArchivedInTransaction(db: Database.TxOrDb, sessionID: string, itemID = "new"): void {
    if (sessionArchivedInTransaction(db, sessionID)) {
      throw new EditUnsupportedError({
        sessionID,
        itemID,
        message: `Session ${sessionID} is archived and cannot accept or execute inbox turns until restored`,
      })
    }
  }

  function capabilitiesForSessionInTransaction(db: Database.TxOrDb, state: ProjectionState, activeExecution: boolean): Capabilities {
    const session = db
      .select({ kind: SessionTable.kind, archived: SessionTable.time_archived })
      .from(SessionTable)
      .where(eq(SessionTable.id, state.sessionID))
      .get()
    const archived = session?.archived !== null && session?.archived !== undefined
    const writable = session?.kind === "assistant" || session?.kind === "mission"
    const executable = writable && !archived
    const canEnqueue =
      executable &&
      (session?.kind === "assistant" ||
        (session?.kind === "mission" && canEnqueueMissionSessionInTransaction(db, state)))
    return {
      enqueue: canEnqueue,
      edit: writable,
      remove: writable,
      reorder: writable,
      steer: executable && activeExecution,
      resume: executable && !activeExecution && (session.kind !== "mission" || !!resumeEntry(db, state)),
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

  const MAX_PUBLISHED_VIEW_CACHE = 256
  const lastPublishedViews = new Map<string, { signature: string; updatedAt: number }>()

  function viewSignature(currentView: View): string {
    return JSON.stringify([
      currentView.revision,
      currentView.parked,
      currentView.capabilities.enqueue,
      currentView.capabilities.steer,
      currentView.capabilities.resume,
      currentView.nextStep.map((entry) => entry.id),
      currentView.nextTurn.map((entry) => entry.id),
    ])
  }

  function recordPublishedView(currentView: View, deduplicate: boolean): number | undefined {
    const prev = lastPublishedViews.get(currentView.sessionID)
    const signature = viewSignature(currentView)
    if (deduplicate && prev?.signature === signature) return undefined
    const updatedAt = Math.max(Date.now(), (prev?.updatedAt ?? 0) + 1)
    lastPublishedViews.delete(currentView.sessionID)
    lastPublishedViews.set(currentView.sessionID, { signature, updatedAt })
    if (lastPublishedViews.size > MAX_PUBLISHED_VIEW_CACHE) {
      const oldest = lastPublishedViews.keys().next().value
      if (oldest !== undefined) lastPublishedViews.delete(oldest)
    }
    return updatedAt
  }

  function publishView(currentView: View, wake = false, deduplicate = false): void {
    afterCommit(() => {
      const updatedAt = recordPublishedView(currentView, deduplicate)
      if (updatedAt !== undefined) {
        void Bus.publish(Event.Updated, {
          sessionID: currentView.sessionID,
          view: currentView,
          updatedAt,
        })
      }
      if (wake) notifyWake(currentView.sessionID)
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

  export type ViewCursor = {
    revision: number
    parked?: boolean
    steer?: boolean
    resume?: boolean
  }

  /** External commits include unrelated projects. Inspect only the indexed
   * tail before loading any queue contents or observing a prompt owner. */
  export function updateAfter(sessionID: string, cursor: number | ViewCursor) {
    const revision = typeof cursor === "number" ? cursor : cursor.revision
    const events = SessionInboxEventTable
    const latest = Database.use((db) => db.select({ seq: events.seq })
      .from(events).where(eq(events.session_id, sessionID)).orderBy(desc(events.seq)).limit(1).get())
    if (!latest) return
    if (latest.seq > revision) {
      const nextView = view(sessionID)
      const updatedAt = recordPublishedView(nextView, false) ?? Date.now()
      return { sessionID, view: nextView, updatedAt }
    }
    if (typeof cursor === "number") return
    const nextView = view(sessionID)
    const stateChanged =
      (cursor.parked !== undefined && nextView.parked !== cursor.parked) ||
      (cursor.steer !== undefined && nextView.capabilities.steer !== cursor.steer) ||
      (cursor.resume !== undefined && nextView.capabilities.resume !== cursor.resume)
    if (!stateChanged) return
    const updatedAt = recordPublishedView(nextView, false) ?? Date.now()
    return { sessionID, view: nextView, updatedAt }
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

  function requestWake(db: Database.TxOrDb, queue: Queue, observed?: SessionPromptOwner.ObservedAuthority) {
    RuntimeExecutionSettlement.assertAdmissionOpen("session_wake_loop")
    SessionPromptOwner.requestInboxWake(db, queue.sessionID, queue.revision, observed)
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
    while (true) {
      const local = localExecution(sessionID)
      const observed = local === undefined ? SessionPromptOwner.observeCurrent(sessionID) : undefined
      const attempt = Database.immediateTransaction((db) => {
        let active = local
        if (active === undefined) {
          const owner = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, sessionID, observed)
          if (!owner.stable) return undefined
          active = !!owner.active && !owner.active.authority.inbox_closing
        }
        const queue = positionsForUpdate(db, sessionID)
        assertSessionNotArchivedInTransaction(db, sessionID, "resume")
        const state = materialize(db, queue)
        const resumed = !!resumeEntry(db, state)
        if (resumed) requestWake(db, queue, observed)
        return { resumed, view: buildViewInTransaction(db, state, resumed || active) }
      })
      if (attempt) return attempt
    }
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
    const result = (() => {
      while (true) {
        const local = localExecution(input.sessionID)
        const observed = local === undefined ? SessionPromptOwner.observeCurrent(input.sessionID) : undefined
        const attempt = Database.immediateTransaction((db) => {
          let active = local
          if (active === undefined) {
            const owner = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, input.sessionID, observed)
            if (!owner.stable) return undefined
            active = !!owner.active && !owner.active.authority.inbox_closing
          }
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
              const queue = positionsForUpdate(db, input.sessionID, events)
              reclaimInTransaction(db, queue, observed)
              const current = materialize(db, queue)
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
          assertSessionNotArchivedInTransaction(db, input.sessionID, input.requestID ?? "new")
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
          if (options?.wakeup !== false) requestWake(db, queue, observed)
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
        if (attempt) return attempt
      }
    })()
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
      if (send) assertSessionNotArchivedInTransaction(db, input.sessionID, input.itemID)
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
      if (send) requestWake(db, current, observed)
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

  export function retireDeletedChildWakesInTransaction(db: Database.TxOrDb, parentID: string) {
    Database.requireActiveTransaction("SessionInbox.retireDeletedChildWakesInTransaction")
    return retireDeletedChildWakes(db, replayPositions(parentID, readEvents(db, parentID)))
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
    const confirmedDead = observed?.observation === "dead_or_reused" &&
      SessionPromptOwner.sameAuthority(owner, observed.authority)
    return replay.reclaimInTransaction(db, queue, confirmedDead || interrupted ? undefined : owner?.generation,
      interrupted ? "abort_clear_inbox" : "dead_owner_recovery")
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
  }): { claim: ActiveClaim; view: View; wakeSeq: number } | undefined {
    const result = Database.immediateTransaction((db) => {
      SessionPromptOwner.requireGenerationInTransaction(db, input.sessionID, input.ownerGeneration)
      const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
      const wakeSeq = owner?.generation === input.ownerGeneration ? owner.inbox_wake_seq : 0
      if (sessionArchivedInTransaction(db, input.sessionID)) return undefined
      const queue = positionsForUpdate(db, input.sessionID)
      if (queue.activeClaim) {
        if (queue.activeClaim.ownerGeneration !== input.ownerGeneration) return undefined
        const current = materialize(db, queue)
        return {
          claim: current.activeClaim!,
          view: buildViewInTransaction(db, current, true),
          wakeSeq,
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
        wakeSeq,
        changed: true,
      }
    })
    if (!result) return undefined
    if (result.changed) publishView(result.view)
    return { claim: result.claim, view: result.view, wakeSeq: result.wakeSeq }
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
    failedWakeSeq?: number
    activeExecution?: boolean
  }): View | undefined {
    const active = input.activeExecution ?? isSessionActive(input.sessionID)
    const viewAfter = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, input.sessionID)
      const activeClaim = current.activeClaim
      if (activeClaim?.claimID !== input.claimID) return undefined
      replay.reclaimInTransaction(db, current, undefined, input.reason)
      if (input.reason === "failed_before_admission" && input.failedWakeSeq) {
        const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
        if (
          owner &&
          owner.generation === activeClaim.ownerGeneration &&
          owner.inbox_wake_seq > 0 &&
          owner.inbox_wake_seq === input.failedWakeSeq
        ) {
          acknowledgeWake(db, owner)
        }
      }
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
  export function publishCurrentView(sessionID: string, options?: { ifChanged?: boolean }): View {
    const currentView = view(sessionID)
    publishView(currentView, false, options?.ifChanged === true)
    return currentView
  }

  /**
   * Find an inbox-admitted user input stranded by a crash before its first
   * assistant row was persisted (excluding operator-stopped inputs).
   */
  export function findStrandedAdmittedInput(sessionID: string): { messageID: string; claimID: string } | undefined {
    const found = Database.readSnapshot((db) => findStrandedAdmittedInputInTransaction(db, sessionID))
    if (!found) return undefined
    if (operatorInputStop(sessionID, found.messageID)) return undefined
    return found
  }
}
