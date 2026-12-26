import { Identifier } from "@/id/id"
import { Database, and, asc, desc, eq, gt, inArray, lte, sql, type SQL } from "@/storage/db"
import { Context } from "@/util/context"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { runOutsideInstanceContext } from "@/project/instance"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "./protocol.sql"
import { ProtocolAggregate, type ProtocolKind } from "./schema"
import { requireTimelineOrderKeyDomain, timelineOrderKey } from "@/timeline/order"
import { projectLifecycleEvent, projectLifecycleEvents, projectSessionErrorEvent } from "./lifecycle-projection"
import { projectMailboxAcknowledgementPayload, projectMailboxAgentMessagePayload } from "@/engine/mailbox-event"
import {
  projectTeamBoardEventPayload,
  projectTeamMessagePayload,
  TEAM_BOARD_EVENT_TYPE,
  TEAM_MESSAGE_EVENT_TYPE,
} from "@/engine/team-collaboration-event"
import { assertControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineTaskTable } from "@/engine/engine.sql"
import { appendConversationLiveEvent } from "./conversation-live-buffer"

const eventLocks = new Map<string, Promise<void>>()
const log = Log.create({ service: "protocol.store" })

type Payload = Record<string, unknown>
type TaskLiveReplayResult = { expired: false; events: EventView[] } | { expired: true; event: EventView }

export type EventInput = {
  id?: string
  kind: ProtocolKind
  type: string
  aggregate: ProtocolAggregate
  aggregate_id: string
  task_id?: string | null
  session_id?: string | null
  interaction_id?: string | null
  stream_id?: string | null
  source: string
  target?: string | null
  causation_id?: string | null
  correlation_id?: string | null
  reply_to?: string | null
  deadline_ms?: number | null
  emitted_at?: number
  order_key?: string | null
  payload?: Payload | null
  seq?: number
}

type EventRow = typeof ProtocolEventTable.$inferSelect
export type ProtocolEventView = ReturnType<typeof eventView>
type EventView = ProtocolEventView
const physicalSessionDeletionAuthority = Symbol("physicalSessionDeletionAuthority")
type PhysicalSessionDeletionAuthority = {
  readonly [physicalSessionDeletionAuthority]: true
  readonly sessionID: string
  readonly cleanupOperationID: string
}
type EventFilter = {
  aggregate?: ProtocolAggregate
  taskID?: string
  sessionID?: string
  interactionID?: string
  types?: string[]
}
type EventSubscription = {
  filter?: EventFilter
  dispatch(event: EventView): Promise<void>
  close(): void
}

async function publishEventSideEffects(input: EventInput, event: EventView) {
  if (input.aggregate === "task" && TASK_LIVE_REPLAY_RETIRE_EVENT_TYPES.has(input.type)) {
    if (input.type === "task.deleted") ProtocolStore.forgetDeletedTaskLiveReplay(input.aggregate_id)
    else retireTaskLiveReplay(input.aggregate_id)
  }
  await dispatchEvent(event)
}

type ProjectionRow = Pick<
  EventRow,
  "id" | "type" | "aggregate_type" | "aggregate_id" | "session_id" | "seq" | "emitted_at" | "payload"
>

function executionSessionID(row: ProjectionRow) {
  const sessionID = row.aggregate_type === "session" ? row.aggregate_id : row.session_id
  if (!sessionID) throw new Error(`Protocol event ${row.id} (${row.type}) has no Session identity`)
  return sessionID
}

function projectProtocolContent(row: ProjectionRow): { orderKey: string; payload: Payload | null } {
  if (ProtocolStore.sessionExecutionEventTypes.has(row.type)) {
    const sessionID = executionSessionID(row)
    return row.type === "agent.execution.lifecycle"
      ? projectLifecycleEvent(row.payload ?? {}, sessionID)
      : projectSessionErrorEvent(row.payload ?? {}, sessionID)
  }
  return {
    orderKey: timelineOrderKey({ domain: "protocol", time: row.emitted_at, sequence: row.seq, id: row.id }),
    payload: row.payload,
  }
}

export function protocolTimelineOrderKey(row: ProjectionRow): string {
  return projectProtocolContent(row).orderKey
}

function insertProtocolEvent(
  input: EventInput,
  seq: number,
  now: number,
  physicalDeletion?: PhysicalSessionDeletionAuthority,
): EventView {
  const id = Identifier.ascending("protocol_event", input.id)
  const ordered = ProtocolStore.sessionExecutionEventTypes.has(input.type)
  const explicit = input.order_key?.trim()
  if (ordered) {
    if (!explicit) throw new Error(`ProtocolStore.appendEvent ${input.type} missing envelope order_key`)
    requireTimelineOrderKeyDomain(explicit, `ProtocolStore.appendEvent ${input.type} order_key`, "session")
  }
  if (typeof input.payload?.orderKey === "string" && input.payload.orderKey.trim()) {
    throw new Error(`ProtocolStore.appendEvent ${input.type} payload must not duplicate order_key`)
  }
  const relatedTaskID = input.aggregate === "task" ? null : (input.task_id ?? null)
  const relatedSessionID = input.aggregate === "session" ? null : (input.session_id ?? null)
  const sessionReferenceID = input.aggregate === "session" ? input.aggregate_id : relatedSessionID
  const exactPhysicalDeletion =
    physicalDeletion?.[physicalSessionDeletionAuthority] === true &&
    input.aggregate === "session" &&
    input.type === "session.deleted" &&
    input.aggregate_id === physicalDeletion.sessionID &&
    input.payload?.cleanupOperationID === physicalDeletion.cleanupOperationID
  return Database.use((db) => {
    let projectID: string | null = null
    const projectTaskID = input.aggregate === "task" ? input.aggregate_id : relatedTaskID
    if (projectTaskID) {
      projectID =
        db
          .select({ projectID: EngineTaskTable.project_id })
          .from(EngineTaskTable)
          .where(eq(EngineTaskTable.id, projectTaskID))
          .get()?.projectID ?? null
      if (input.aggregate === "task" && !projectID) {
        throw new Error(`Protocol Task event ${input.type} references missing Task ${projectTaskID}`)
      }
    }
    if (
      sessionReferenceID &&
      !exactPhysicalDeletion &&
      !ordered &&
      !db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, sessionReferenceID)).get()
    ) {
      throw new Error(`Protocol event ${input.type} references missing Session ${sessionReferenceID}`)
    }
    const row: EventRow = {
      id,
      kind: input.kind,
      type: input.type,
      aggregate_type: input.aggregate,
      aggregate_id: input.aggregate_id,
      project_id: projectID,
      task_id: relatedTaskID,
      session_id: relatedSessionID,
      interaction_id: input.interaction_id ?? null,
      stream_id: input.stream_id ?? null,
      source: input.source,
      target: input.target ?? null,
      causation_id: input.causation_id ?? null,
      correlation_id: input.correlation_id ?? null,
      reply_to: input.reply_to ?? null,
      seq,
      deadline_ms: input.deadline_ms ?? null,
      emitted_at: now,
      payload: input.payload ?? null,
    }
    // A caller can catch a projection failure and still commit its transaction.
    // Validate the exact row before it can occupy a durable sequence.
    const event = eventView(row)
    if (ordered && explicit !== event.orderKey) {
      throw new Error(`ProtocolStore.appendEvent ${input.type} order_key conflicts with its immutable input Message`)
    }
    db.insert(ProtocolEventTable).values(row).run()
    return event
  })
}

// ── Global subscription registry ──
// Subscriptions MUST be global (not per-Instance) because:
// 1. Database is a global singleton — events from any Instance land in the same DB.
// 2. SSE handlers register subscriptions from one Instance context, but events may
//    be written from a different Instance context (e.g. cross-Instance bridge in
//    task-message-protocol-bridge writes events in hostDirectory context while the
//    SSE client connected from a different directory).
// 3. matchesEvent() already filters by taskID/sessionID — Instance-level
//    isolation is redundant and causes real-time events to be silently dropped
//    when the writer and reader are in different Instance contexts.
const globalSubscriptions = new Set<EventSubscription>()
const subscriptionDeliveryContext = Context.create<EventSubscription>("protocol event subscription delivery")
const TASK_LIVE_REPLAY_MAX_EVENTS = 4096
const TASK_LIVE_REPLAY_MAX_AGE_MS = 30_000
const TASK_LIVE_REPLAY_SWEEP_MS = 10_000
const TASK_LIVE_EPOCH = Date.now()
const taskLiveSequences = new Map<string, number>()
const TASK_LIVE_REPLAY_MAX_BYTES = 8 * 1024 * 1024
const taskLiveReplayEvents = new Map<string, { events: EventView[]; bytes: number }>()
const taskLiveRetentionFloors = new Map<string, number>()
let taskLiveReplaySweepStarted = false
const TASK_LIVE_REPLAY_RETIRE_EVENT_TYPES = new Set(["task.settled", "task.stop.settled", "task.deleted"])

function eventKey(input: { aggregate: ProtocolAggregate; aggregate_id: string }) {
  return `${input.aggregate}:${input.aggregate_id}`
}

function payloadText(payload: Payload | null, key: string) {
  const value = payload?.[key]
  return typeof value === "string" && value ? value : undefined
}

function matchesEvent(event: EventView, filter?: EventFilter) {
  if (!filter) return true
  if (filter.aggregate && event.aggregate !== filter.aggregate) return false
  if (filter.taskID && event.taskID !== filter.taskID) return false
  if (filter.sessionID && event.sessionID !== filter.sessionID) return false
  if (filter.interactionID && event.interactionID !== filter.interactionID) return false
  if (filter.types && !filter.types.includes(event.type)) return false
  return true
}

async function dispatchEvent(event: EventView) {
  const deliveries: Promise<void>[] = []
  for (const subscription of globalSubscriptions) {
    if (!matchesEvent(event, subscription.filter)) continue
    deliveries.push(subscription.dispatch(event))
  }
  const settled = await Promise.allSettled(deliveries)
  const failures = settled
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => result.reason)
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} protocol subscriber delivery failure(s) for ${event.type}`)
  }
}

function eventView(row: EventRow, { orderKey, payload } = projectProtocolContent(row)) {
  const sessionID = row.aggregate_type === "session" ? row.aggregate_id : row.session_id
  const taskID = row.aggregate_type === "task" ? row.aggregate_id : (row.task_id ?? undefined)
  const projectedPayload: Payload | null | undefined = (() => {
    if (row.type === "mailbox.message") return projectMailboxAgentMessagePayload(row)
    if (row.type === "mailbox.acknowledged") return projectMailboxAcknowledgementPayload(row)
    if (row.type === TEAM_MESSAGE_EVENT_TYPE) return projectTeamMessagePayload(row)
    if (row.type === TEAM_BOARD_EVENT_TYPE) return projectTeamBoardEventPayload(row)
    return payload
  })()
  return {
    id: row.id,
    kind: row.kind,
    type: row.type,
    aggregate: row.aggregate_type,
    aggregateID: row.aggregate_id,
    // Aggregate identity is immutable protocol authority; typed correlations
    // are immutable non-owning locators for other aggregates.
    taskID,
    sessionID: sessionID ?? undefined,
    interactionID: row.interaction_id ?? undefined,
    streamID: row.stream_id ?? undefined,
    source: row.source,
    target: row.target ?? undefined,
    causationID: row.causation_id ?? undefined,
    correlationID: row.correlation_id ?? undefined,
    replyTo: row.reply_to ?? undefined,
    sequence: row.seq,
    orderKey,
    liveSequence: undefined as number | undefined,
    liveEpoch: undefined as number | undefined,
    deadlineMs: row.deadline_ms ?? undefined,
    summary: payloadText(row.payload, "summary") ?? row.type,
    payload: projectedPayload ?? undefined,
    time: {
      emitted: row.emitted_at,
      created: row.emitted_at,
      updated: row.emitted_at,
    },
  }
}

function markLiveReplayFloor(taskID: string, sequence: number) {
  if (sequence <= 0) return
  taskLiveRetentionFloors.set(taskID, Math.max(taskLiveRetentionFloors.get(taskID) ?? 0, sequence))
}

function replayBytes(event: EventView) {
  return Buffer.byteLength(JSON.stringify(event))
}

function trimTaskLiveReplay(taskID: string, now: number) {
  const replay = taskLiveReplayEvents.get(taskID)
  if (!replay) return
  const { events } = replay
  const minTime = now - TASK_LIVE_REPLAY_MAX_AGE_MS
  while (events.length && (events.length > TASK_LIVE_REPLAY_MAX_EVENTS ||
    replay.bytes > TASK_LIVE_REPLAY_MAX_BYTES || events[0]!.time.emitted < minTime)) {
    const expired = events.shift()!
    replay.bytes -= replayBytes(expired)
    markLiveReplayFloor(taskID, expired.liveSequence ?? 0)
  }
  if (events.length === 0) taskLiveReplayEvents.delete(taskID)
}

function compactTaskLiveReplay(now: number) {
  for (const taskID of [...taskLiveReplayEvents.keys()]) {
    trimTaskLiveReplay(taskID, now)
  }
}

function retireTaskLiveReplay(taskID: string) {
  // Terminal Tasks can reopen while the same SSE subscription remains mounted.
  // Payload retention ends here, but this process's live epoch and its clients'
  // cursors still own the sequence. Reusing earlier numbers silently drops the
  // new operator Message, assistant Parts and delivery on those subscriptions.
  markLiveReplayFloor(taskID, taskLiveSequences.get(taskID) ?? 0)
  taskLiveReplayEvents.delete(taskID)
}

function ensureTaskLiveReplaySweep() {
  if (taskLiveReplaySweepStarted) return
  taskLiveReplaySweepStarted = true
  const timer = setInterval(() => compactTaskLiveReplay(Date.now()), TASK_LIVE_REPLAY_SWEEP_MS)
  const unrefTimer = timer as { unref?: () => void }
  unrefTimer.unref?.()
}

function taskLiveReplayExpiredEvent(taskID: string, reason: string): EventView {
  const now = Date.now()
  const id = Identifier.ascending("protocol_event")
  return {
    id,
    kind: "event",
    type: "task.live_replay_expired",
    aggregate: "task",
    aggregateID: taskID,
    taskID,
    sessionID: undefined,
    interactionID: undefined,
    streamID: undefined,
    source: "protocol.live-replay",
    target: undefined,
    causationID: undefined,
    correlationID: undefined,
    replyTo: undefined,
    sequence: 0,
    orderKey: timelineOrderKey({ domain: "protocol", time: now, sequence: 0, id }),
    liveSequence: undefined,
    liveEpoch: undefined,
    deadlineMs: undefined,
    summary: reason,
    payload: {
      taskID,
      reason,
      liveEpoch: TASK_LIVE_EPOCH,
    },
    time: { emitted: now, created: now, updated: now },
  }
}

export namespace ProtocolStore {
  export function authorizePhysicalSessionDeletionInTransaction(input: {
    sessionID: string
    cleanupOperationID: string
    leaseID: string
    ownerOccurrenceID: string
    now: number
  }): PhysicalSessionDeletionAuthority {
    Database.requireActiveTransaction("ProtocolStore.authorizePhysicalSessionDeletionInTransaction")
    let ownerOperationID: unknown
    try {
      ownerOperationID = JSON.parse(input.ownerOccurrenceID).operationID
    } catch {
      throw new Error(`Physical deletion authority owner is malformed for Session ${input.sessionID}`)
    }
    if (ownerOperationID !== input.cleanupOperationID) {
      throw new Error(`Physical deletion authority does not match cleanup occurrence ${input.cleanupOperationID}`)
    }
    Database.use((db) => {
      assertControlLeaseInTransaction(db, {
        target: "session_deletion",
        targetID: input.sessionID,
        leaseID: input.leaseID,
        ownerOccurrenceID: input.ownerOccurrenceID,
        now: input.now,
      })
      const session = db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get()
      if (!session) throw new Error(`Physical deletion authority references missing Session ${input.sessionID}`)
    })
    return {
      [physicalSessionDeletionAuthority]: true,
      sessionID: input.sessionID,
      cleanupOperationID: input.cleanupOperationID,
    }
  }

  export function appendPhysicalSessionDeletedInTransaction(authority: PhysicalSessionDeletionAuthority) {
    Database.requireActiveTransaction("ProtocolStore.appendPhysicalSessionDeletedInTransaction")
    const input: EventInput = {
      kind: "event",
      type: "session.deleted",
      aggregate: "session",
      aggregate_id: authority.sessionID,
      source: "session.delete",
      payload: { cleanupOperationID: authority.cleanupOperationID },
    }
    const now = Date.now()
    const seq = nextAggregateSequence(input.aggregate, input.aggregate_id)
    const event = insertProtocolEvent(input, seq, now, authority)
    Database.effect(() => publishEventSideEffects(input, event))
    return event
  }

  export const projectEvent: (row: EventRow) => ProtocolEventView = eventView

  export function requireEvent(eventID: string) {
    const row = Database.use((db) =>
      db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.id, eventID)).get(),
    )
    if (!row) throw new Error(`Protocol event not found: ${eventID}`)
    return eventView(row)
  }

  function readEventWindow(select: (db: Database.TxOrDb) => EventRow[]) {
    return Database.readSnapshot((db) => {
      const rows = select(db)
      // Group only the identity reads. Delivery follows the caller's original event order.
      const lifecycle = rows.filter(row => row.type === "agent.execution.lifecycle")
      const content = new Map<EventRow, ReturnType<typeof projectLifecycleEvent>>()
      for (const [sessionID, group] of Map.groupBy(lifecycle, executionSessionID)) {
        const projected = projectLifecycleEvents(group.map(row => row.payload ?? {}), sessionID)
        group.forEach((row, index) => content.set(row, projected[index]!))
      }
      return rows.map(row => eventView(row, content.get(row)))
    })
  }

  function latestSessionRows(sessionIDs: string[], type: string, inputs?: string[]) {
    return (db: Database.TxOrDb) => {
      if (!sessionIDs.length || inputs?.length === 0) return []
      const events = ProtocolEventTable
      const inputID = sql<string>`json_extract(${events.payload}, '$.inputMessageID')`
      const matches = and(eq(events.type, type), inputs && inArray(inputID, inputs))
      const batch = inputs && inputs.length > 1
      // A sequence only orders events within its aggregate. Keep both indexed
      // scopes in one statement so a page sees all its inputs at the same cut.
      const identity = { aggregate_type: events.aggregate_type, aggregate_id: events.aggregate_id }
      const grouped = (scope: SQL | undefined) =>
        db.select({ ...identity, seq: sql<number>`max(${events.seq})`.as("seq") }).from(events)
          .where(and(scope, matches))
          .groupBy(events.aggregate_type, events.aggregate_id, ...(batch ? [inputID] : []))
      const session = and(eq(events.aggregate_type, "session"), inArray(events.aggregate_id, sessionIDs))
      const direct = (batch
        ? grouped(session)
        : db.select({ ...identity, seq: events.seq }).from(events)
            .where(and(session, matches)).orderBy(desc(events.seq)).limit(1)
      ).as("direct")
      const heads = db.select().from(direct).unionAll(grouped(inArray(events.session_id, sessionIDs))).as("heads")
      const query = db.select({ event: events }).from(heads)
        .innerJoin(events, and(
          eq(events.aggregate_type, heads.aggregate_type),
          eq(events.aggregate_id, heads.aggregate_id),
          eq(events.seq, heads.seq),
        ))
        .orderBy(desc(events.emitted_at), desc(events.id))
      if (!batch) return query.limit(1).all().map(({ event }) => event)
      const byInput = Map.groupBy(query.all(), ({ event }) => event.payload?.inputMessageID)
      return Array.from(byInput.values(), ([head]) => head!.event)
    }
  }

  /** The caller already owns the session and input rows. Status needs no actor or timeline projection. */
  export function latestExecutionStatusesInTransaction(db: Database.TxOrDb, inputs: ReadonlyMap<string, string>) {
    const select = latestSessionRows([...inputs.keys()], "agent.execution.lifecycle", [...inputs.values()])
    return select(db).map(row => {
      const sessionID = executionSessionID(row)
      if (inputs.get(sessionID) !== row.payload?.inputMessageID) {
        throw new Error(`Lifecycle event ${row.id} does not match the requested input of session ${sessionID}`)
      }
      return { sessionID, status: row.payload?.status, emittedAt: row.emitted_at }
    })
  }

  export function latestSessionEvent(sessionID: string, type: string) {
    return readEventWindow(latestSessionRows([sessionID], type)).at(0)
  }

  export function latestSessionOccurrenceEvent(sessionID: string, type: string, inputMessageID: string) {
    return readEventWindow(latestSessionRows([sessionID], type, [inputMessageID])).at(0)
  }

  export function latestSessionOccurrenceEvents(sessionID: string, type: string, inputMessageIDs: readonly string[]) {
    return readEventWindow(latestSessionRows([sessionID], type, [...new Set(inputMessageIDs)]))
  }

  export async function appendEvent(input: EventInput, existing?: () => ProtocolEventView | undefined) {
    const emitted_at = input.emitted_at ?? Date.now()
    return withKeyedLock(eventLocks, eventKey(input), async () =>
      // Resolve any prior receipt under the same cross-process writer that
      // reserves the sequence. Replays consume neither a sequence nor effects.
      Database.immediateTransaction(() => existing?.() ?? appendEventInTransaction({ ...input, emitted_at })),
    )
  }

  export function appendEventInTransaction(input: EventInput) {
    Database.requireActiveTransaction("ProtocolStore.appendEventInTransaction")
    const now = input.emitted_at ?? Date.now()
    const seq =
      typeof input.seq === "number" && input.seq > 0
        ? reserveExplicitAggregateSequence(input.aggregate, input.aggregate_id, input.seq)
        : nextAggregateSequence(input.aggregate, input.aggregate_id)
    const event = insertProtocolEvent(input, seq, now)
    Database.effect(() => publishEventSideEffects(input, event))
    return event
  }

  export const TASK_EVENT_PAGE_LIMIT = 500
  const MAX_TASK_EVENT_PAGE = 2000

  function taskEventsWhere(taskID: string, conditions: (SQL | undefined)[], limit = TASK_EVENT_PAGE_LIMIT) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TASK_EVENT_PAGE)
      throw new RangeError("Invalid task event page size")
    const events = ProtocolEventTable
    return readEventWindow((db) => {
      const query = db
        .select()
        .from(events)
        .where(and(eq(events.aggregate_type, "task"), eq(events.aggregate_id, taskID), ...conditions))
        .orderBy(asc(events.seq), asc(events.id))
      return query.limit(limit).all()
    })
  }

  export function listTaskEventsAfter(
    taskID: string,
    sequence: number,
    opts?: {
      until?: number
      limit?: number
      emittedFrom?: number | null
      emittedThrough?: number | null
    },
  ) {
    return taskEventsWhere(
      taskID,
      [
        gt(ProtocolEventTable.seq, sequence),
        opts?.emittedFrom == null ? undefined : sql`${ProtocolEventTable.emitted_at} >= ${opts.emittedFrom}`,
        opts?.emittedThrough == null ? undefined : lte(ProtocolEventTable.emitted_at, opts.emittedThrough),
        opts?.until === undefined ? undefined : lte(ProtocolEventTable.seq, opts.until),
      ],
      opts?.limit,
    )
  }

  export function* iterateTaskEvents(taskID: string, after: number, until = latestTaskSequence(taskID)) {
    while (after < until) {
      const page = listTaskEventsAfter(taskID, after, { until })
      yield* page
      if (page.length < TASK_EVENT_PAGE_LIMIT) return
      after = page.at(-1)!.sequence
    }
  }

  export function listTaskEvents(taskID: string) {
    return [...iterateTaskEvents(taskID, 0)]
  }

  export function taskExecutionEvents(
    taskID: string,
    scope: { sessionID?: string; from: number; before: number; after?: number },
    rewindCursor: number | null,
  ) {
    const events = ProtocolEventTable
    // At equal time a Session key follows every Message key. Lifecycle events
    // sit at their input, errors at Session creation. Only rewind uses emission.
    // Leave missing identities for readEventWindow to diagnose.
    const selected = sql`(
      case when ${events.type} = 'agent.execution.lifecycle' then
        (select ${MessageTable.time_created} from ${MessageTable}
          where ${MessageTable.id} = json_extract(${events.payload}, '$.inputMessageID')
            and ${MessageTable.session_id} = ${events.session_id})
      else
        (select ${SessionTable.time_created} from ${SessionTable} where ${SessionTable.id} = ${events.session_id})
      end between ${scope.from} and ${scope.before - 1}
    ) is not false`
    const rows = taskEventsWhere(
      taskID,
      [
        gt(events.seq, scope.after ?? 0),
        inArray(events.type, [...sessionExecutionEventTypes]),
        scope.sessionID ? eq(events.session_id, scope.sessionID) : undefined,
        rewindCursor == null ? undefined : lte(events.emitted_at, rewindCursor),
        selected,
      ],
      TASK_EVENT_PAGE_LIMIT + 1,
    )
    const eventsPage = rows.slice(0, TASK_EVENT_PAGE_LIMIT)
    return {
      events: eventsPage,
      nextEventSequence: rows.length > TASK_EVENT_PAGE_LIMIT ? eventsPage.at(-1)!.sequence : null,
    }
  }

  /** A connection can span aggregates with independent sequence spaces.
   * Read only the append range since this connection last delivered events.
   * The physical cursor never crosses a database reopen or goes on the wire. */
  function committedEventReader(accept: (row: EventRow) => boolean) {
    const row = sql<number>`rowid`
    const tip = () => Database.use((db) =>
      db.select({ position: row }).from(ProtocolEventTable).orderBy(desc(row)).limit(1).get()?.position ?? 0,
    )
    const epoch = Database.physicalConnectionEpoch()
    let position = tip()
    function drain(deliver: (event: EventView) => void) {
      if (epoch !== Database.physicalConnectionEpoch()) throw new Error("Protocol event database changed")
      const end = tip()
      if (end < position) throw new Error("Protocol event cursor invalidated")
      while (position < end) {
        if (epoch !== Database.physicalConnectionEpoch()) throw new Error("Protocol event database changed")
        let through = position
        const events = readEventWindow(db => {
          const page = db.select({ position: row, event: ProtocolEventTable }).from(ProtocolEventTable)
            .where(and(gt(row, position), lte(row, end))).orderBy(asc(row)).limit(128).all()
          // A page may be entirely foreign to this subscriber.
          through = page.at(-1)?.position ?? end
          return page.flatMap(item => accept(item.event) ? [item.event] : [])
        })
        position = through
        for (const event of events) deliver(event)
      }
    }
    return Object.assign(() => {
      const events: EventView[] = []
      drain(event => events.push(event))
      return events
    }, { drain })
  }

  export function createTaskEventReader() {
    return committedEventReader((event) => event.aggregate_type === "task")
  }

  export const sessionExecutionEventTypes: ReadonlySet<string> = new Set(["agent.execution.lifecycle", "session.error"])

  export function createSessionExecutionReader(ownsSession: (sessionID: string) => boolean) {
    return committedEventReader((event) => {
      if (!sessionExecutionEventTypes.has(event.type)) return false
      if (event.aggregate_type === "session") return ownsSession(event.aggregate_id)
      return event.aggregate_type === "task" && !!event.session_id && ownsSession(event.session_id)
    })
  }

  function compareTextBinary(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0
  }

  function compareEventRecencyDesc(
    a: Pick<EventRow, "seq" | "emitted_at" | "id">,
    b: Pick<EventRow, "seq" | "emitted_at" | "id">,
  ): number {
    return b.seq - a.seq || b.emitted_at - a.emitted_at || compareTextBinary(b.id, a.id)
  }

  /**
   * Returns the newest raw event that claims a Task through either envelope
   * identity. The cancellation read model validates both identities exactly;
   * querying only already-valid rows would hide a newer corrupted terminal
   * fact and silently project an older one.
   *
   * Split by canonical aggregate_type + task_id so SQLite uses
   * `protocol_event_aggregate_seq_idx` and `protocol_event_task_type_session_status_idx`
   * instead of falling back to a database-wide `protocol_event_type_idx` scan.
   */
  export function latestTaskEvent(taskID: string, type: string) {
    const row = Database.use((db) => {
      const candidates: EventRow[] = []
      for (const aggregate of ProtocolAggregate.options) {
        const match = db
          .select()
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, aggregate),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, type),
            ),
          )
          .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
          .limit(1)
          .get()
        if (match) candidates.push(match)
      }
      const taskOwned = db
        .select()
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
        .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
        .limit(1)
        .get()
      if (taskOwned) candidates.push(taskOwned)
      candidates.sort(compareEventRecencyDesc)
      return candidates[0]
    })
    return row ? eventView(row) : undefined
  }

  /**
   * Indexed dual-branch reader for task-scoped events of a single type.
   * Avoids combining `protocolEventBelongsToTask(taskID)` (`OR`) with `type = ?`,
   * which forces SQLite onto a full `protocol_event_type_idx` scan across all tasks.
   */
  export function listTaskScopedEventRowsByType(
    taskID: string,
    type: string,
    opts?: {
      order?: "emitted_asc" | "emitted_desc" | "seq_desc"
      limit?: number
      db?: Database.TxOrDb
    },
  ): EventRow[] {
    const order = opts?.order ?? "emitted_asc"
    const limit = typeof opts?.limit === "number" ? Math.max(1, opts.limit) : undefined
    const orderColumns =
      order === "emitted_desc"
        ? [desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id)]
        : order === "seq_desc"
          ? [desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id)]
          : [asc(ProtocolEventTable.emitted_at), asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id)]
    const query = (db: Database.TxOrDb) => {
      const aggregateQuery = db
        .select()
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.aggregate_type, "task"),
            eq(ProtocolEventTable.aggregate_id, taskID),
            eq(ProtocolEventTable.type, type),
          ),
        )
        .orderBy(...orderColumns)
      const taskOwnedQuery = db
        .select()
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
        .orderBy(...orderColumns)
      const combined = [
        ...(limit !== undefined ? aggregateQuery.limit(limit).all() : aggregateQuery.all()),
        ...(limit !== undefined ? taskOwnedQuery.limit(limit).all() : taskOwnedQuery.all()),
      ]
      const deduped: EventRow[] = []
      const seen = new Set<string>()
      for (const row of combined) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        deduped.push(row)
      }
      deduped.sort((a, b) => {
        if (order === "emitted_desc") return b.emitted_at - a.emitted_at || compareTextBinary(b.id, a.id)
        if (order === "seq_desc") return b.seq - a.seq || compareTextBinary(b.id, a.id)
        return a.emitted_at - b.emitted_at || a.seq - b.seq || compareTextBinary(a.id, b.id)
      })
      return limit !== undefined ? deduped.slice(0, limit) : deduped
    }
    return opts?.db ? query(opts.db) : Database.use(query)
  }

  /**
   * Indexed dual-branch count for task-scoped events of a single type.
   * The two branches are disjoint under `protocol_event_task_identity_shape`.
   */
  export function countTaskScopedEventsByType(taskID: string, type: string, db?: Database.TxOrDb): number {
    const query = (conn: Database.TxOrDb) => {
      const aggregateCount =
        conn
          .select({ count: sql<number>`count(*)` })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "task"),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, type),
            ),
          )
          .get()?.count ?? 0
      const taskOwnedCount =
        conn
          .select({ count: sql<number>`count(*)` })
          .from(ProtocolEventTable)
          .where(and(eq(ProtocolEventTable.task_id, taskID), eq(ProtocolEventTable.type, type)))
          .get()?.count ?? 0
      return aggregateCount + taskOwnedCount
    }
    return db ? query(db) : Database.use(query)
  }

  /**
   * Indexed dual-branch lookup for a single task-scoped event inside a transaction
   * (e.g. mailbox invocation idempotency via `protocol_event_mailbox_invocation_idx`
   * + `protocol_event_task_type_session_status_idx`).
   */
  export function findTaskScopedEventRowInTransaction(
    db: Database.TxOrDb,
    input: {
      taskID: string
      type: string
      sessionID?: string
      correlationID?: string
    },
  ): EventRow | undefined {
    const extra = [
      input.sessionID === undefined ? undefined : eq(ProtocolEventTable.session_id, input.sessionID),
      input.correlationID === undefined ? undefined : eq(ProtocolEventTable.correlation_id, input.correlationID),
    ]
    const aggregateMatch = db
      .select()
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.type, input.type),
          eq(ProtocolEventTable.aggregate_type, "task"),
          eq(ProtocolEventTable.aggregate_id, input.taskID),
          ...extra,
        ),
      )
      .get()
    if (aggregateMatch) return aggregateMatch
    return db
      .select()
      .from(ProtocolEventTable)
      .where(and(eq(ProtocolEventTable.type, input.type), eq(ProtocolEventTable.task_id, input.taskID), ...extra))
      .get()
  }

  export function latestTaskSequence(taskID: string) {
    const row = Database.use((db) =>
      db
        .select({ seq: ProtocolEventTable.seq })
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.aggregate_type, "task"), eq(ProtocolEventTable.aggregate_id, taskID)))
        .orderBy(desc(ProtocolEventTable.seq))
        .get(),
    )
    return row?.seq ?? 0
  }

  export function currentTaskLiveEpoch() {
    return TASK_LIVE_EPOCH
  }

  export function currentTaskLiveSequence(taskID: string) {
    return taskLiveSequences.get(taskID) ?? 0
  }

  /** A peer's committed Messages are outside this runtime's replay window.
   * Discard the stale payloads before directing readers to the durable tail. */
  export function forgetDeletedTaskLiveReplay(taskID: string) {
    taskLiveReplayEvents.delete(taskID)
    taskLiveSequences.delete(taskID)
    taskLiveRetentionFloors.delete(taskID)
  }

  export function expireTaskLiveReplayForPeer(taskID: string) {
    retireTaskLiveReplay(taskID)
    return taskLiveReplayExpiredEvent(taskID, "selected task conversation changed in another runtime")
  }

  export function listTaskLiveEventsAfter(
    taskID: string,
    liveSequence: number,
    opts?: { liveEpoch?: number },
  ): TaskLiveReplayResult {
    compactTaskLiveReplay(Date.now())
    const after = Math.max(0, Math.floor(Number(liveSequence) || 0))
    if ((after > 0 || opts?.liveEpoch !== undefined) && opts?.liveEpoch !== TASK_LIVE_EPOCH) {
      return {
        expired: true,
        event: taskLiveReplayExpiredEvent(taskID, "selected task live replay epoch changed"),
      }
    }
    if (after > (taskLiveSequences.get(taskID) ?? 0)) {
      return { expired: true, event: taskLiveReplayExpiredEvent(taskID, "selected task live replay cursor is ahead") }
    }
    // Zero without an epoch is a fresh subscription after conversation hydration.
    // A snapshot can also issue a valid zero cursor before the first live event:
    // its known epoch makes it a resume, subject to the same retention floor as
    // a positive cursor. Otherwise trimmed updates silently become a partial delta.
    const floor = taskLiveRetentionFloors.get(taskID) ?? 0
    const resuming = after > 0 || typeof opts?.liveEpoch === "number"
    if (resuming && after < floor) {
      return {
        expired: true,
        event: taskLiveReplayExpiredEvent(taskID, "selected task live replay retention expired"),
      }
    }
    const events = taskLiveReplayEvents.get(taskID)?.events ?? []
    return {
      expired: false,
      events: events.filter((event) => (event.liveSequence ?? 0) > after),
    }
  }

  export function subscribeEvents(callback: (event: EventView) => void | Promise<void>, filter?: EventFilter) {
    let closed = false
    let tail = Promise.resolve()
    const subscription: EventSubscription = {
      filter,
      dispatch(event) {
        if (closed) return Promise.resolve()
        const invoke = () =>
          subscriptionDeliveryContext.provide(subscription, async () => {
            await Database.runOutsideContext(() =>
              runOutsideInstanceContext(async () => {
                await callback(event)
              }),
            )
          })
        const nested = subscriptionDeliveryContext.tryUse() === subscription
        const delivery = nested ? invoke() : tail.then(invoke)
        if (!nested) tail = delivery.catch(() => undefined)
        return delivery.catch((error) => {
          log.error("protocol subscriber failed", {
            aggregate: event.aggregate,
            type: event.type,
            error: error instanceof Error ? error.message : String(error),
          })
          throw error
        })
      },
      close() {
        closed = true
      },
    }
    globalSubscriptions.add(subscription)
    const stop = () => {
      if (!globalSubscriptions.delete(subscription)) return
      subscription.close()
    }
    // A snapshot reader waits for exactly the deliveries already accepted by
    // this subscription, without waiting for future stream activity.
    return Object.assign(stop, { drain: () => tail })
  }

  /**
   * Push an event through live subscriptions WITHOUT writing to DB.
   * Used for events whose source of truth lives in another table — clients
   * see them live via SSE; on reconnect they hydrate from the canonical
   * store (message/part tables for `message.*` events) instead of replaying
   * an event log. Avoids the 双源 footgun where the same content is held in
   * two places (rule 23) and prevents `protocol_event.payload` blowing up
   * by re-snapshotting full message state on every update.
   */
  export function dispatchEphemeral(input: {
    type: string
    aggregate: ProtocolAggregate
    taskID?: string
    sessionID?: string
    source: string
    orderKey: string
    payload?: Payload | null
  }) {
    const now = Date.now()
    const orderKey = typeof input.orderKey === "string" ? input.orderKey.trim() : ""
    if (!orderKey) throw new Error(`ProtocolStore.dispatchEphemeral ${input.type} missing orderKey`)
    const taskID = input.aggregate === "task" ? input.taskID : undefined
    const aggregateID = input.aggregate === "task" ? taskID : input.sessionID
    const liveSequence = taskID ? (taskLiveSequences.get(taskID) ?? 0) + 1 : undefined
    if (taskID && liveSequence !== undefined) taskLiveSequences.set(taskID, liveSequence)
    const event: EventView = {
      id: Identifier.ascending("protocol_event"),
      kind: "event",
      type: input.type,
      aggregate: input.aggregate,
      aggregateID: aggregateID ?? "",
      taskID,
      sessionID: input.sessionID,
      interactionID: undefined,
      streamID: undefined,
      source: input.source,
      target: undefined,
      causationID: undefined,
      correlationID: undefined,
      replyTo: undefined,
      sequence: 0,
      orderKey,
      liveSequence,
      liveEpoch: taskID ? TASK_LIVE_EPOCH : undefined,
      deadlineMs: undefined,
      summary: payloadText(input.payload ?? null, "summary") ?? input.type,
      payload: input.payload ?? undefined,
      time: { emitted: now, created: now, updated: now },
    }
    if (taskID) {
      ensureTaskLiveReplaySweep()
      const replay = taskLiveReplayEvents.get(taskID) ?? { events: [], bytes: 0 }
      replay.bytes += replayBytes(event)
      appendConversationLiveEvent(replay.events, event, (previous) => {
        replay.bytes -= replayBytes(previous)
      })
      taskLiveReplayEvents.set(taskID, replay)
      trimTaskLiveReplay(taskID, now)
    }
    void dispatchEvent(event).catch((error) => {
      log.error("ephemeral protocol subscriber failed", {
        aggregate: event.aggregate,
        type: event.type,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  export function compactLiveReplay(now = Date.now()) {
    compactTaskLiveReplay(now)
  }

  export function liveReplayStats() {
    let events = 0
    for (const replay of taskLiveReplayEvents.values()) events += replay.events.length
    return {
      tasks: taskLiveReplayEvents.size,
      events,
      sequenceTasks: taskLiveSequences.size,
      retentionFloorTasks: taskLiveRetentionFloors.size,
      subscriptions: globalSubscriptions.size,
    }
  }
}

function nextAggregateSequence(aggregate: ProtocolAggregate, aggregateID: string) {
  Database.requireActiveTransaction("ProtocolStore.nextAggregateSequence")
  return Database.use(
    (db) =>
      db
        .select({ sequence: sql<number>`coalesce(max(${ProtocolEventTable.seq}), 0) + 1` })
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.aggregate_type, aggregate), eq(ProtocolEventTable.aggregate_id, aggregateID)))
        .get()!.sequence,
  )
}

function reserveExplicitAggregateSequence(aggregate: ProtocolAggregate, aggregateID: string, sequence: number) {
  Database.requireActiveTransaction("ProtocolStore.reserveExplicitAggregateSequence")
  const current = nextAggregateSequence(aggregate, aggregateID) - 1
  if (sequence <= current) {
    throw new Error(
      `Protocol aggregate ${aggregate}:${aggregateID} explicit sequence ${sequence} conflicts with current ${current}`,
    )
  }
  return sequence
}
