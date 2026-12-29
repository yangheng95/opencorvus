import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"

export type ViewCursor = {
  revision: number
  enqueue?: boolean
  parked?: boolean
  steer?: boolean
  resume?: boolean
}

type Capabilities = {
  enqueue: boolean; edit: boolean; remove: boolean; reorder: boolean
  steer: boolean; resume: boolean; clear: boolean
}
type ParkedFailure = { reason: string; name?: string; message?: string }
type InboxView<T> = {
  sessionID: string
  revision: number
  nextTurn: T[]
  nextStep: T[]
  parked: boolean
  lastFailure?: ParkedFailure
  capabilities: Capabilities
}

export function cursorForView({ revision, parked, capabilities }: InboxView<unknown>): ViewCursor {
  const { enqueue, steer, resume } = capabilities
  return { revision, parked, enqueue, steer, resume }
}

type Lanes<T> = { nextTurn: readonly T[]; nextStep: readonly T[]; activeClaim?: { items: readonly T[] } }
type Position = { enqueueSeq: number }
type Owner = { session_id: string; inbox_closing: boolean; inbox_wake_seq: number; generation: string; directory: string }
type Read<Db> = <T>(read: (db: Db) => T, ...sync: T extends PromiseLike<unknown> ? [never] : []) => T

export function createInboxView<
  Db, Entry extends { id: string; sourceKind: string; author: string },
  ProjectionState extends Lanes<Entry> & { sessionID: string; revision: number; lastFailure?: ParkedFailure },
  Queue extends Lanes<Position> & { sessionID: string; revision: number; activeClaim?: { claimID: string; ownerGeneration: string; items: readonly Position[] } }, Authority extends Owner, Observation,
  Row extends { sessionID: string },
>({
  Database, SessionPromptOwner, SessionPromptState, SessionStatus, EditUnsupportedError, session: readSession,
  currentMissionExecutionClosureInTransaction, positionsForUpdate, materialize, readPositions, requestRow,
  membershipEvents, stateTransaction, clearWake, operatorInputStop, findStrandedAdmittedInputInTransaction, latest, publish,
}: {
  Database: {
    use: Read<Db>; transaction: Read<Db>; readSnapshot: Read<Db>; immediateTransaction: Read<Db>
    hasActiveTransaction(): boolean; effect(fn: () => void): void; runOutsideContext(fn: () => void): void
  }
  SessionPromptOwner: {
    activeExecution(id: string): { authority: { inbox_closing: boolean } } | undefined
    current(id: string): Authority | undefined
    observeCurrent(id: string): Observation | undefined
    requestInboxWake(db: Db, id: string, revision: number, observed?: Observation): void
    pendingDeadOwnerWakeThroughInTransaction(db: Db, id: string, observed?: Observation): number
    activeExecutionForObservedOwnerInTransaction(
      db: Db,
      id: string,
      observed?: Observation,
      options?: { activeClaimOwnerGeneration?: string },
    ):
      { stable: false } | { stable: true; active?: { authority: { inbox_closing: boolean } } }
  }
  SessionPromptState: {
    promptPhase(id: string): string
    promptOwner(id: string): AbortSignal | undefined
    localOwnerGeneration(id: string, directory: string): string | undefined
  }
  SessionStatus: { isActive(id: string): boolean }
  EditUnsupportedError: new (data: { sessionID: string; itemID: string; message: string }) => Error
  session(db: Db, id: string): { kind: string; archived: number | null } | undefined
  currentMissionExecutionClosureInTransaction(db: Db, id: string):
    { state: string; eventID: string; source?: string } | undefined
  positionsForUpdate(db: Db, id: string): Queue
  materialize(db: Db, queue: Queue): ProjectionState
  readPositions(db: Db, id: string, events?: Row[]): Queue
  requestRow(db: Db, id: string, request: string): unknown
  membershipEvents(db: Db, ids: string | readonly string[]): Row[]
  stateTransaction(read: (db: Db) => ProjectionState): ProjectionState
  clearWake(db: Db, expected: { sessionID: string; generation: string; sequence: number }): void
  operatorInputStop(id: string, messageID: string): unknown
  findStrandedAdmittedInputInTransaction(db: Db, id: string): { messageID: string; claimID: string } | undefined
  latest(db: Db, id: string): number
  publish(data: { sessionID: string; view: InboxView<Entry>; updatedAt: number }): void
}) {
  type View = InboxView<Entry>
  const wakeWaiters = new Map<string, Set<() => void>>()

  function subscribeWake(sessionID: string, wake: () => void): () => void {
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

  function notifyWake(sessionID: string): void {
    const waiters = wakeWaiters.get(sessionID)
    if (!waiters) return
    for (const wake of [...waiters]) wake()
  }

  function isMissionOperator(item: Entry) {
    return item.sourceKind === "mission" && item.author === "user"
  }

  // A parked notification is valid work but cannot authorize a new Mission occurrence.
  function resumeEntry(db: Db, state: ProjectionState, stoppedAt?: string) {
    const first = state.nextStep[0] ?? state.nextTurn[0]
    if (!first) return
    const current = currentMissionExecutionClosureInTransaction(db, state.sessionID)
    if (!current || current.state === "opened") return first
    if (current.state !== "closed" || current.source !== "mission.abort" || (stoppedAt && current.eventID !== stoppedAt)) return
    return state.nextStep.find(isMissionOperator) ?? state.nextTurn.find(isMissionOperator)
  }

  function canEnqueueMissionSessionInTransaction(
    db: Db,
    state: Lanes<unknown> & { sessionID: string },
  ): boolean {
    const closure = currentMissionExecutionClosureInTransaction(db, state.sessionID)
    if (closure?.state === "opened") return true
    return Boolean(
      closure?.state === "closed" &&
        closure.source === "mission.abort" &&
        (state.activeClaim || state.nextTurn.length || state.nextStep.length),
    )
  }

  function sessionArchivedInTransaction(db: Db, sessionID: string): boolean {
    const row = readSession(db, sessionID)
    return row?.archived !== null && row?.archived !== undefined
  }

  function isSessionArchived(sessionID: string): boolean {
    return Database.use((db) => sessionArchivedInTransaction(db, sessionID))
  }

  function assertSessionNotArchivedInTransaction(db: Db, sessionID: string, itemID = "new"): void {
    if (sessionArchivedInTransaction(db, sessionID)) {
      throw new EditUnsupportedError({
        sessionID,
        itemID,
        message: `Session ${sessionID} is archived and cannot accept or execute inbox turns until restored`,
      })
    }
  }

  function capabilitiesForSessionInTransaction(
    db: Db,
    state: ProjectionState,
    activeExecution: boolean,
    recoveringWake: boolean,
  ): Capabilities {
    const session = readSession(db, state.sessionID)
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
      resume: executable && !activeExecution && !recoveringWake && (session.kind !== "mission" || !!resumeEntry(db, state)),
      clear: writable,
    }
  }

  function buildViewInTransaction(
    db: Db,
    state: ProjectionState,
    activeExecution: boolean,
    recovery?: { queue: Queue; observed?: Observation },
  ): View {
    const hasPendingItems = state.nextTurn.length > 0 || state.nextStep.length > 0
    const deadWakeThrough =
      !activeExecution && hasPendingItems && recovery?.observed
        ? SessionPromptOwner.pendingDeadOwnerWakeThroughInTransaction(db, state.sessionID, recovery.observed)
        : 0
    const recoveringWake = deadWakeThrough > 0 && pendingThrough(recovery!.queue, deadWakeThrough)
    const parked = !activeExecution && !recoveringWake && hasPendingItems
    return {
      sessionID: state.sessionID,
      revision: state.revision,
      nextTurn: [...state.nextTurn],
      nextStep: [...state.nextStep],
      parked,
      ...(parked && state.lastFailure ? { lastFailure: state.lastFailure } : {}),
      capabilities: capabilitiesForSessionInTransaction(db, state, activeExecution, recoveringWake),
    }
  }

  function localExecution(sessionID: string): boolean | undefined {
    // The assistant row covers a single model step. A live local turn also
    // owns the gaps between those rows, including tool and prompt preparation.
    const phase = SessionPromptState.promptPhase(sessionID)
    if (phase !== "absent") return phase === "open" && SessionStatus.isActive(sessionID)
    return undefined
  }

  function isSessionActive(sessionID: string): boolean {
    const local = localExecution(sessionID)
    if (local === true) return true
    while (true) {
      const observed = SessionPromptOwner.observeCurrent(sessionID)
      const attempt = Database.transaction((db) => {
        const queue = readPositions(db, sessionID)
        const owner = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, sessionID, observed, {
          activeClaimOwnerGeneration: queue.activeClaim?.ownerGeneration,
        })
        if (!owner.stable) return undefined
        return !!owner.active && !owner.active.authority.inbox_closing
      })
      if (attempt !== undefined) return attempt
    }
  }

  /** A nested queue write releases a savepoint. Only the outer commit may
   * signal subscribers or start a new, independently owned execution. */
  function afterCommit(notify: () => void): void {
    if (!Database.hasActiveTransaction()) return notify()
    Database.effect(() => Database.runOutsideContext(notify))
  }

  const MAX_PUBLISHED_VIEW_CACHE = 256
  const lastPublishedViews = new Map<string, { signature: string; updatedAt: number }>()

  function viewSignature(currentView: View): string {
    return JSON.stringify([
      cursorForView(currentView),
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
        publish({
          sessionID: currentView.sessionID,
          view: currentView,
          updatedAt,
        })
      }
      if (wake) notifyWake(currentView.sessionID)
    })
  }

  function state(sessionID: string): ProjectionState {
    return stateTransaction(db => materialize(db, readPositions(db, sessionID)))
  }

  function view(sessionID: string, options?: { activeExecution?: boolean }): View {
    // Items, events, and owner observation must belong to the same snapshot when a
    // peer enqueues or dies between reads. Otherwise the cursor or recovery state can drift.
    if (options?.activeExecution !== undefined) {
      const active = options.activeExecution
      const observed = active ? undefined : SessionPromptOwner.observeCurrent(sessionID)
      return Database.transaction((db) => {
        const queue = readPositions(db, sessionID)
        return buildViewInTransaction(db, materialize(db, queue), active, { queue, observed })
      })
    }
    const local = localExecution(sessionID)
    if (local === true) {
      return Database.transaction((db) => {
        const queue = readPositions(db, sessionID)
        return buildViewInTransaction(db, materialize(db, queue), true)
      })
    }
    while (true) {
      const observed = SessionPromptOwner.observeCurrent(sessionID)
      const attempt = Database.transaction((db) => {
        const queue = readPositions(db, sessionID)
        const owner = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, sessionID, observed, {
          activeClaimOwnerGeneration: queue.activeClaim?.ownerGeneration,
        })
        if (!owner.stable) return undefined
        const active = !!owner.active && !owner.active.authority.inbox_closing
        return buildViewInTransaction(db, materialize(db, queue), active, { queue, observed })
      })
      if (attempt) return attempt
    }
  }

  function updateAfter(sessionID: string, cursor: number | ViewCursor) {
    if (typeof cursor === "number" && Database.use(db => latest(db, sessionID)) <= cursor) return
    const nextView = view(sessionID)
    if (typeof cursor !== "number") {
      const next = cursorForView(nextView)
      if (next.revision < cursor.revision) return
      const same = (key: keyof ViewCursor) => cursor[key] === undefined || cursor[key] === next[key]
      if (same("revision") && same("parked") && same("enqueue") && same("steer") && same("resume")) return
    }
    const updatedAt = recordPublishedView(nextView, false) ?? Date.now()
    return { sessionID, view: nextView, updatedAt }
  }

  // Edits affect content and version, never lane or claim membership. Keep the
  // partial replay private so its revision cannot be used for writes or views.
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

  function pendingCount(sessionID: string, options?: { includeClaim?: boolean }): number {
    return countPending(membership(sessionID), options)
  }

  function hasPending(sessionID: string | readonly string[], options?: { includeClaim?: boolean }): boolean {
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

  function hasPendingNextStep(sessionID: string): boolean {
    return membership(sessionID).nextStep.length > 0
  }

  function requestWake(db: Db, queue: Queue, observed?: Observation) {
    RuntimeExecutionSettlement.assertAdmissionOpen("session_wake_loop")
    SessionPromptOwner.requestInboxWake(db, queue.sessionID, queue.revision, observed)
  }

  function pendingThrough(queue: Pick<Queue, "nextTurn" | "nextStep">, through: number) {
    const requested = (item: Position) => item.enqueueSeq <= through
    return queue.nextTurn.some(requested) || queue.nextStep.some(requested)
  }

  function hasPendingThrough(sessionID: string, through: number): boolean {
    return through > 0 && pendingThrough(membership(sessionID), through)
  }

  function acknowledgeWake(db: Db, owner: Authority) {
    clearWake(db, { sessionID: owner.session_id, generation: owner.generation, sequence: owner.inbox_wake_seq })
  }

  /** Only an explicit wake issued to this physical owner can leave standby.
   * Later passive inputs must not inherit an already satisfied request. */
  function shouldWakeFromStandby(sessionID: string, signal: AbortSignal): boolean {
    const owner = SessionPromptOwner.current(sessionID)
    if (!owner?.inbox_wake_seq || owner.inbox_closing || SessionPromptState.promptOwner(sessionID) !== signal ||
      SessionPromptState.localOwnerGeneration(sessionID, owner.directory) !== owner.generation) return false
    if (hasPendingThrough(sessionID, owner.inbox_wake_seq)) return true
    // A concurrent, newer wake must survive this owner's return to standby.
    Database.immediateTransaction(db => acknowledgeWake(db, owner))
    return false
  }

  function requestResume(sessionID: string) {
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
        const currentView = buildViewInTransaction(db, state, active, { queue, observed })
        const resumed = currentView.capabilities.resume && !!resumeEntry(db, state)
        if (resumed) requestWake(db, queue, observed)
        return { resumed, view: resumed ? buildViewInTransaction(db, state, true, { queue, observed }) : currentView }
      })
      if (attempt) return attempt
    }
  }

  function hasRequest(sessionID: string, requestID: string) {
    return Database.use(db => Boolean(requestRow(db, sessionID, requestID)))
  }

  /** Re-publish the current view (e.g., when transitioning into parked state after Stop). */
  function publishCurrentView(sessionID: string, options?: { ifChanged?: boolean }): View {
    const currentView = view(sessionID)
    publishView(currentView, false, options?.ifChanged === true)
    return currentView
  }

  /**
   * Find an inbox-admitted user input stranded by a crash before its first
   * assistant row was persisted (excluding operator-stopped inputs).
   */
  function findStrandedAdmittedInput(sessionID: string): { messageID: string; claimID: string } | undefined {
    const found = Database.readSnapshot((db) => findStrandedAdmittedInputInTransaction(db, sessionID))
    if (!found) return undefined
    if (operatorInputStop(sessionID, found.messageID)) return undefined
    return found
  }

  return {
    subscribeWake, notifyWake, isMissionOperator,
    canEnqueueMissionSessionInTransaction, isSessionArchived, isSessionActive,
    afterCommit, state, view,
    updateAfter, pendingCount, hasPending,
    hasPendingNextStep, hasPendingThrough, shouldWakeFromStandby,
    requestResume, hasRequest, publishCurrentView,
    findStrandedAdmittedInput, resumeEntry, sessionArchivedInTransaction,
    assertSessionNotArchivedInTransaction, buildViewInTransaction, localExecution,
    publishView, membership, requestWake,
    pendingThrough, acknowledgeWake,
  }
}
