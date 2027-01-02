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
import { Database, and, desc, eq, ne, sql } from "@/storage/db"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { SessionInboxEventTable, SessionInboxItemTable, SessionPromptOwnerTable, SessionTable } from "./session.sql"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"

import { createInboxView, cursorForView as captureCursor, type ViewCursor as InboxCursor } from "./inbox-view"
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
  export const ClearConflictError = replay.ClearConflictError
  export const MoveConflictError = replay.MoveConflictError
  export const SteerUnavailableError = replay.SteerUnavailableError
  export const RequestConflictError = replay.RequestConflictError
  export interface ActiveClaim<T = Entry> extends replay.ActiveClaim<T> {}
  export interface ProjectionState<T = Entry> extends replay.ProjectionState<T> {}
  export const EnqueueInput = replay.EnqueueInput
  export type EnqueueInput = replay.EnqueueInput
  export const hasPartsContent = replay.hasPartsContent
  export const literalText = replay.literalText

  function requestRow(db: Database.TxOrDb, sessionID: string, requestID: string) {
    return db.select().from(SessionInboxItemTable)
      .where(and(eq(SessionInboxItemTable.session_id, sessionID), eq(SessionInboxItemTable.request_id, requestID))).get()
  }

  export type AdmissionFailure = { itemID?: string; name: string; message: string; data?: unknown }

  // Match the last attempt for this item, not the session-wide parked diagnostic.
  // A new claim supersedes the old return even while that retry is still in flight.
  function latestSettlement(events: ReturnType<typeof readEvents>, itemID: string) {
    const claim = events.findLast(({ kind, payload }) =>
      kind === "claimed" && Array.isArray(payload.itemIDs) && payload.itemIDs.includes(itemID))
    if (!claim || typeof claim.payload.claimID !== "string") return
    const claimID = claim.payload.claimID
    const outcome = events.findLast(({ seq, kind, payload }) =>
      seq > claim.seq && (kind === "admitted" || kind === "returned") && payload.claimID === claimID)
    if (outcome?.kind === "admitted") return { disposition: "admitted" } as const
    if (outcome?.payload.reason !== "failed_before_admission") return
    const failure = outcome.payload.failure as AdmissionFailure | undefined
    if (!failure) return
    return { disposition: "returned", failure: { ...failure, itemID: failure.itemID ?? itemID, claimID } } as const
  }

  /** A removed item has no position, but its immutable request identity is still occupied.
   * An active claim is live even between removal from the lane and message admission. */
  export function requestOccurrence(sessionID: string, requestID: string) {
    return Database.readSnapshot(db => {
      const row = requestRow(db, sessionID, requestID)
      if (!row) return
      const events = readEvents(db, sessionID)
      const queue = readPositions(db, sessionID, events)
      const matches = (entry: Position) => entry.id === row.id
      const occurrence = { itemID: row.id, metadata: row.metadata }
      if (queue.activeClaim?.items.some(matches)) return { ...occurrence, disposition: "claimed" } as const
      const own = latestSettlement(events, row.id)
      if (queue.nextTurn.some(matches) || queue.nextStep.some(matches)) {
        const head = queue.nextStep[0] ?? queue.nextTurn[0]!
        let failure = head.id === row.id || own?.failure?.itemID === row.id
          ? own?.failure : latestSettlement(events, head.id)?.failure
        // The failed input in a steering batch may have been removed or retried independently.
        if (failure && failure.itemID !== head.id && failure.itemID !== row.id) {
          const sibling = failure.itemID
          const pending = queue.nextTurn.some(item => item.id === sibling) || queue.nextStep.some(item => item.id === sibling)
          failure = pending ? latestSettlement(events, sibling)?.failure : undefined
        }
        return { ...occurrence, disposition: "pending", admissionFailure: failure } as const
      }
      return { ...occurrence, disposition: own?.disposition === "admitted" ? "admitted" : "cancelled" } as const
    })
  }

  const views = createInboxView<
    Database.TxOrDb, Entry, ProjectionState, Queue, SessionPromptOwner.Authority,
    SessionPromptOwner.ObservedAuthority, ReturnType<typeof readEvents>[number]
  >({
    Database, SessionPromptOwner, SessionPromptState, SessionStatus, EditUnsupportedError,
    currentMissionExecutionClosureInTransaction, positionsForUpdate, materialize, readPositions, requestRow,
    operatorInputStop, findStrandedAdmittedInputInTransaction,
    stateTransaction: read => Database.transaction(read),
    clearWake(db, { sessionID, generation, sequence }) {
      const table = SessionPromptOwnerTable
      db.update(table).set({ inbox_wake_seq: 0 }).where(and(
        eq(table.session_id, sessionID), eq(table.generation, generation),
        eq(table.inbox_closing, false), eq(table.inbox_wake_seq, sequence),
      )).run()
    },
    session: (db, id) => db.select({ kind: SessionTable.kind, archived: SessionTable.time_archived })
      .from(SessionTable).where(eq(SessionTable.id, id)).get(),
    membershipEvents: (db, ids) => readEvents(db, ids, ne(SessionInboxEventTable.kind, "edited")),
    latest: (db, id) => db.select({ seq: SessionInboxEventTable.seq }).from(SessionInboxEventTable)
      .where(eq(SessionInboxEventTable.session_id, id)).orderBy(desc(SessionInboxEventTable.seq)).limit(1).get()?.seq ?? 0,
    publish: data => { void Bus.publish(Event.Updated, data) },
  })
  export type ViewCursor = InboxCursor
  export const cursorForView = captureCursor
  export const {
    subscribeWake, notifyWake, isMissionOperator,
    canEnqueueMissionSessionInTransaction, isSessionArchived, isSessionActive,
    afterCommit, state, view,
    updateAfter, pendingCount, hasPending,
    hasPendingNextStep, hasPendingThrough, shouldWakeFromStandby,
    requestResume, hasRequest, publishCurrentView,
    findStrandedAdmittedInput,
  } = views
  const {
    resumeEntry, sessionArchivedInTransaction, assertSessionNotArchivedInTransaction,
    buildViewInTransaction, localExecution, publishView,
    membership, requestWake, pendingThrough, acknowledgeWake,
  } = views

  export type NewItemAdmission = (db: Database.TxOrDb, state: ProjectionState<Position>) => void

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
    const metadata =
      input.variant === null
        ? { ...(input.metadata ?? {}), sessionInboxExplicitBaseVariant: true }
        : input.metadata ?? null
    const content = {
      session_id: input.sessionID,
      request_id: input.requestID ?? null,
      source_kind: input.sourceKind,
      author: input.author,
      agent: input.agent,
      model: input.model ?? null,
      variant: input.variant ?? null,
      parts: input.parts as unknown as Record<string, unknown>[],
      metadata,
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
    const text = input.text.trim() ? input.text : ""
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
      // An edited event replaces the entire message on replay. Replace or remove
      // only the contiguous user text range and carry every original file in order.
      const nextParts = [...target.parts]
      const first = nextParts.find((part) => part.type === "text")
      const textCount = nextParts.length - target.attachmentCount
      if (text) {
        nextParts.splice(first ? nextParts.indexOf(first) : 0, textCount, {
          ...first, type: "text", text,
        })
      } else if (first) {
        nextParts.splice(nextParts.indexOf(first), textCount)
      }
      if (!hasPartsContent(nextParts)) {
        throw new EditUnsupportedError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "Edited queue message must include non-whitespace text or an attachment",
        })
      }
      // Compare only this item's literal text. Moving it or editing a sibling
      // changes the queue revision without changing the editor's base.
      const saved = literalText(target.parts)
      if (saved === text) return { item: target, view: buildViewInTransaction(db, current, active) }
      if (saved !== input.expectedText) {
        throw new EditConflictError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "The queued message changed. Review the saved text before editing again.",
        })
      }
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
      if (send && input.kind === "send_now" && active) throw conflict()
      if (send && input.kind === "steer" && !active) {
        throw new SteerUnavailableError({
          sessionID: input.sessionID,
          itemID: input.itemID,
          message: "Current Session is not actively running; use send_now or resume instead",
        })
      }
      const steered = send && input.kind === "steer"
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
    expectedRevision?: number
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
      // A recovered claim also changes the set a user reviewed. The internal
      // interrupt path instead owns its generation's unadmitted inputs.
      if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
        throw new ClearConflictError({
          sessionID: input.sessionID,
          expectedRevision: input.expectedRevision,
          actualRevision: current.revision,
          message: "The pending queue changed. Review the current messages before clearing it.",
        })
      }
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
    failure?: AdmissionFailure
  }): View | undefined {
    const active = input.activeExecution ?? isSessionActive(input.sessionID)
    const viewAfter = Database.immediateTransaction((db) => {
      const current = positionsForUpdate(db, input.sessionID)
      const activeClaim = current.activeClaim
      if (activeClaim?.claimID !== input.claimID) return undefined
      replay.reclaimInTransaction(db, current, undefined, input.reason, input.failure)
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

}
