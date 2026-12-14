import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import type { StreamActivityMonitor } from "@/util/stream-activity"
import { Database, and, eq, sql } from "@/storage/db"
import { MessageTable, SessionTable } from "./session.sql"
import { Identifier } from "@/id/id"
import { timelineOrderKey, timelineOrderKeyDomain } from "@/timeline/order"
import { runAsInstanceActivity } from "@/project/instance"

export function sessionLifecycleOrderKey(sessionID: string): string {
  const row = Database.use((db) =>
    db
      .select({ timeCreated: SessionTable.time_created })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
  if (!row) throw new Error(`session lifecycle ${sessionID} missing persisted row`)
  return timelineOrderKey({
    domain: "session",
    time: row.timeCreated,
    id: sessionID,
  })
}

export function executionLifecycleOrderKey(sessionID: string, inputMessageID: string): string {
  const row = Database.use((db) =>
    db
      .select({ timeCreated: MessageTable.time_created })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, inputMessageID), eq(MessageTable.session_id, sessionID)))
      .get(),
  )
  if (!row) {
    throw new Error(`execution lifecycle ${sessionID}/${inputMessageID} missing persisted input Message`)
  }
  return timelineOrderKey({
    domain: "session",
    time: row.timeCreated,
    id: inputMessageID,
  })
}

function isSessionOrderKey(value: string): boolean {
  try {
    return timelineOrderKeyDomain(value, "session lifecycle orderKey") === "session"
  } catch {
    return false
  }
}

export namespace SessionStatus {
  /**
   * Execution lifecycle fact for one exact input user message. Session rows
   * remain topology; this value describes work caused by an input occurrence.
   *
   *   streaming = LLM round-trip or direct user-shell execution in flight
   *   retry     = streaming, currently sleeping between provider retries
   *   idle      = between turns, awaiting user message / next wake (no spinner)
   *   terminal  = the physical Turn settled; reason explains why
   *
   * Replaces the per-phase `<phase>.completed` bus events that previously
   * served as the only terminal signal for subagent overlay cards.
   */
  export const Info = z
    .union([
      z.object({
        type: z.literal("idle"),
      }),
      z.object({
        type: z.literal("retry"),
        attempt: z.number(),
        message: z.string(),
        next: z.number(),
      }),
      z.object({
        type: z.literal("streaming"),
      }),
      z.object({
        type: z.literal("terminal"),
        reason: z.enum(["completed", "coordinated", "error", "aborted"]),
        error: z.string().optional(),
        final_message_id: Identifier.schema("message").optional(),
      }),
    ])
    .meta({
      ref: "SessionStatus",
    })
  export type Info = z.infer<typeof Info>

  export function isExecuting(status: Info): boolean {
    return status.type === "streaming" || status.type === "retry"
  }

  export const LifecycleOrderKey = z.string().min(1).refine(isSessionOrderKey, {
    message: "expected session orderKey",
  })

  export const Event = {
    Status: BusEvent.define(
      "agent.execution.lifecycle",
      z.object({
        sessionID: z.string(),
        inputMessageID: Identifier.schema("message"),
        taskID: z.string().min(1).optional(),
        orderKey: LifecycleOrderKey,
        status: Info,
      }),
    ),
  }

  export const MAX_RETAINED_SETTLED_SESSIONS = 512

  export function sameSessionStatus(left: Info, right: Info): boolean {
    if (left.type !== right.type) return false
    if (left.type === "idle" || left.type === "streaming") return true
    if (left.type === "retry" && right.type === "retry") {
      return left.attempt === right.attempt && left.message === right.message && left.next === right.next
    }
    if (left.type === "terminal" && right.type === "terminal") {
      return (
        left.reason === right.reason &&
        left.error === right.error &&
        left.final_message_id === right.final_message_id
      )
    }
    return false
  }

  // Process-singleton execution facts are keyed by the physical Session and
  // the exact input message that caused the work. A reusable Session can own
  // many occurrences; one occurrence's terminal fact must never seal another.
  type ExecutionOccurrence = {
    inputMessageID: string
    owner?: AbortSignal
    orderKey?: string
    status?: Info
    taskID?: string
  }
  const executionOccurrences: Record<string, ExecutionOccurrence> = {}
  const activityMonitors: Record<string, StreamActivityMonitor> = {}
  const promptGenerationOwners: Record<string, AbortSignal> = {}
  const finishedPromptGenerationOwners: Record<string, AbortSignal> = {}
  const continuingPromptOwners: Record<string, AbortSignal> = {}
  const publications: Record<string, { status: Info; completion: Promise<void> }> = {}
  const settlementWaiters = new Map<string, Set<() => void>>()
  const settledSessionOrder = new Set<string>()

  function hasActivePublication(sessionID: string): boolean {
    const prefix = `${sessionID}:`
    for (const key in publications) {
      if (key.startsWith(prefix)) return true
    }
    return false
  }

  function isEvictableSettledSession(sessionID: string): boolean {
    if (promptGenerationOwners[sessionID]) return false
    if (continuingPromptOwners[sessionID]) return false
    if (activityMonitors[sessionID]) return false
    if (settlementWaiters.has(sessionID)) return false
    if (isExecuting(get(sessionID))) return false
    if (hasActivePublication(sessionID)) return false
    return true
  }

  function evictSettledEntry(sessionID: string): void {
    settledSessionOrder.delete(sessionID)
    delete executionOccurrences[sessionID]
    delete finishedPromptGenerationOwners[sessionID]
  }

  export function pruneSettledSessions(maxRetained = MAX_RETAINED_SETTLED_SESSIONS): number {
    const cap = Math.max(0, Math.floor(maxRetained))
    let evicted = 0
    for (const sessionID of [...settledSessionOrder]) {
      if (settledSessionOrder.size <= cap) break
      if (!isEvictableSettledSession(sessionID)) {
        settledSessionOrder.delete(sessionID)
        continue
      }
      evictSettledEntry(sessionID)
      evicted += 1
    }
    return evicted
  }

  function touchSettledSession(sessionID: string): void {
    if (!isEvictableSettledSession(sessionID)) {
      settledSessionOrder.delete(sessionID)
      return
    }
    settledSessionOrder.delete(sessionID)
    settledSessionOrder.add(sessionID)
    if (settledSessionOrder.size > MAX_RETAINED_SETTLED_SESSIONS) {
      pruneSettledSessions(MAX_RETAINED_SETTLED_SESSIONS)
    }
  }

  function notifySettlementWaiters(sessionID: string): void {
    const waiters = settlementWaiters.get(sessionID)
    if (!waiters || waiters.size === 0) return
    for (const check of [...waiters]) check()
  }

  function occurrenceKey(sessionID: string, inputMessageID: string): string {
    return `${sessionID}:${inputMessageID}`
  }

  export function get(sessionID: string): Info {
    return executionOccurrences[sessionID]?.status ?? { type: "idle" }
  }

  export function getExecution(sessionID: string, inputMessageID: string): Info {
    const current = executionOccurrences[sessionID]
    return current?.inputMessageID === inputMessageID && current.status ? current.status : { type: "idle" }
  }

  /**
   * Begin a new prompt generation after the previous prompt owner has fully
   * released its slot. Terminal idempotency is generation-scoped: it blocks
   * late writes from the owner that produced that terminal, but it must not
   * seal a reusable Mission or scheduled session forever.
   */
  export function beginPromptGeneration(sessionID: string, owner: AbortSignal): void {
    settledSessionOrder.delete(sessionID)
    delete finishedPromptGenerationOwners[sessionID]
    delete continuingPromptOwners[sessionID]
    promptGenerationOwners[sessionID] = owner
  }

  /**
   * Mark a live prompt owner as transitioning directly into already-pending
   * work (e.g. a queued SessionInbox turn, compaction control, or runtime
   * wake) without entering standby. Cleared automatically once the next
   * occurrence streams, enters standby, terminates, or finishes.
   */
  export function markContinuingPromptGeneration(sessionID: string, owner: AbortSignal): void {
    if (promptGenerationOwners[sessionID] !== owner || owner.aborted) return
    continuingPromptOwners[sessionID] = owner
  }

  export function clearContinuingPromptGeneration(sessionID: string, owner?: AbortSignal): void {
    if (owner && continuingPromptOwners[sessionID] !== owner) return
    delete continuingPromptOwners[sessionID]
  }

  /**
   * Whether this process currently owns active execution for the Session:
   * either streaming/retrying an occurrence, or handing off continuously to
   * already-queued work under the same live prompt owner.
   */
  export function isActive(sessionID: string): boolean {
    if (isExecuting(get(sessionID))) return true
    const continuing = continuingPromptOwners[sessionID]
    return Boolean(continuing && continuing === promptGenerationOwners[sessionID] && !continuing.aborted)
  }

  export function beginExecutionOccurrence(sessionID: string, inputMessageID: string, owner?: AbortSignal): void {
    settledSessionOrder.delete(sessionID)
    const current = executionOccurrences[sessionID]
    if (current?.inputMessageID === inputMessageID && current.owner === owner) return
    const orderKey = verifyExecutionInput(sessionID, inputMessageID)
    executionOccurrences[sessionID] = { inputMessageID, owner, orderKey }
    delete activityMonitors[sessionID]
    notifySettlementWaiters(sessionID)
  }

  export function executionOccurrence(sessionID: string) {
    const occurrence = executionOccurrences[sessionID]
    if (!occurrence) return undefined
    const { inputMessageID, owner, status } = occurrence
    return { inputMessageID, owner, status }
  }

  /** Wait for one exact input-message generation to leave streaming/retry. */
  export async function waitForExecutionSettlement(input: {
    sessionID: string
    inputMessageID: string
    owner: AbortSignal
  }): Promise<void> {
    const settled = () => {
      const occurrence = executionOccurrences[input.sessionID]
      if (!occurrence || occurrence.inputMessageID !== input.inputMessageID || occurrence.owner !== input.owner) {
        return true
      }
      return !isExecuting(getExecution(input.sessionID, input.inputMessageID))
    }
    if (settled()) return
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        unsubscribe()
        const waiters = settlementWaiters.get(input.sessionID)
        if (waiters) {
          waiters.delete(check)
          if (waiters.size === 0) settlementWaiters.delete(input.sessionID)
        }
        resolve()
      }
      const check = () => {
        if (settled()) finish()
      }
      const waiters = settlementWaiters.get(input.sessionID) ?? new Set<() => void>()
      waiters.add(check)
      settlementWaiters.set(input.sessionID, waiters)
      const unsubscribe = Bus.subscribe(Event.Status, (event) => {
        if (event.properties.sessionID !== input.sessionID) return
        check()
      })
      check()
    })
  }

  /** Publish the accepted boundary of this prompt owner's exact execution occurrence. */
  export function settleAcceptedExecutionOccurrence(sessionID: string, owner: AbortSignal): Promise<void> {
    const occurrence = executionOccurrences[sessionID]
    if (!occurrence || occurrence.owner !== owner) return Promise.resolve()
    return set(sessionID, { type: "idle" }, { promptGenerationOwner: owner, inputMessageID: occurrence.inputMessageID })
  }

  export function finishPromptGeneration(sessionID: string, owner: AbortSignal): void {
    if (continuingPromptOwners[sessionID] === owner) delete continuingPromptOwners[sessionID]
    if (promptGenerationOwners[sessionID] !== owner) return
    delete promptGenerationOwners[sessionID]
    finishedPromptGenerationOwners[sessionID] = owner
    touchSettledSession(sessionID)
  }

  export function list() {
    return Object.fromEntries(Object.keys(executionOccurrences).map((sessionID) => [sessionID, get(sessionID)]))
  }

  export function registerActivityMonitor(sessionID: string, monitor: StreamActivityMonitor): () => void {
    activityMonitors[sessionID] = monitor
    return () => {
      if (activityMonitors[sessionID] === monitor) {
        delete activityMonitors[sessionID]
      }
    }
  }

  export function getActivity(sessionID: string) {
    const monitor = activityMonitors[sessionID]
    if (!monitor) return undefined
    const diagnostic = monitor.diagnostics()
    return {
      last_activity_at: diagnostic.lastActivityAt,
      paused: diagnostic.paused,
      pause_depth: diagnostic.pauseDepth,
      pause_owners: diagnostic.pauseOwners,
      timed_out: diagnostic.timedOut,
      abort_reason: diagnostic.abortReason,
    }
  }

  export function listActivity() {
    return Object.fromEntries(
      Object.keys(activityMonitors)
        .sort()
        .map((sessionID) => [sessionID, getActivity(sessionID)]),
    )
  }

  /** Renew one Session's inactivity window after a durable execution fact commits. */
  export function observeActivity(sessionID: string): void {
    activityMonitors[sessionID]?.observe()
  }

  export function abortActivityMonitor(sessionID: string, reason?: unknown) {
    activityMonitors[sessionID]?.abort(reason)
  }

  /**
   * Release every process-owned lifecycle resource for a session after its
   * database row has been physically deleted.
   */
  export function release(sessionID: string): void {
    const monitor = activityMonitors[sessionID]
    settledSessionOrder.delete(sessionID)
    delete activityMonitors[sessionID]
    delete promptGenerationOwners[sessionID]
    delete finishedPromptGenerationOwners[sessionID]
    delete continuingPromptOwners[sessionID]
    delete executionOccurrences[sessionID]
    for (const key of Object.keys(publications)) {
      if (key.startsWith(`${sessionID}:`)) delete publications[key]
    }
    notifySettlementWaiters(sessionID)
    if (!monitor) return
    try {
      monitor.abort(new DOMException("session deleted", "AbortError"))
    } finally {
      monitor.dispose()
    }
  }

  export function set(
    sessionID: string,
    status: Info,
    options?: {
      promptGenerationOwner?: AbortSignal
      taskID?: string
      inputMessageID?: string
      /**
       * The caller settled this occurrence against its durable facts — its
       * user Message and Task ledger — not against the live prompt. The
       * prompt-owner gate exists to stop a stale writer from clobbering the
       * live owner's status; a validated settlement is not a stale writer,
       * and silently dropping it would leave the durable occurrence without
       * its terminal publication.
       */
      settledOccurrence?: boolean
    },
  ): Promise<void> {
    const promptOwner = promptGenerationOwners[sessionID]
    if (
      !options?.settledOccurrence &&
      ((promptOwner && options?.promptGenerationOwner !== promptOwner) ||
        (!promptOwner &&
          options?.promptGenerationOwner &&
          options.promptGenerationOwner !== finishedPromptGenerationOwners[sessionID]))
    ) {
      return Promise.resolve()
    }
    const parsedStatus = Info.parse(status)
    if (
      !options?.settledOccurrence &&
      isExecuting(parsedStatus) &&
      options?.promptGenerationOwner?.aborted
    ) {
      return Promise.resolve()
    }
    const inputMessageID = options?.inputMessageID ?? executionOccurrences[sessionID]?.inputMessageID
    if (!inputMessageID) {
      if (parsedStatus.type === "idle") delete activityMonitors[sessionID]
      return Promise.resolve()
    }
    const previous = executionOccurrences[sessionID]
    const occurrence = previous?.inputMessageID === inputMessageID ? previous : undefined
    const orderKey = occurrence?.orderKey ?? verifyExecutionInput(sessionID, inputMessageID)
    if (orderKey === undefined) return Promise.resolve()
    const key = occurrenceKey(sessionID, inputMessageID)
    const current = occurrence?.status
    if (current?.type === "terminal") {
      const activePublication = publications[key]
      if (activePublication) {
        if (sameSessionStatus(activePublication.status, parsedStatus)) return activePublication.completion
        return activePublication.completion.catch(() => set(sessionID, parsedStatus, options))
      }
      return Promise.resolve()
    }
    if (current && occurrence?.taskID === options?.taskID && sameSessionStatus(current, parsedStatus)) {
      const pending = publications[key]
      return pending?.status === current ? pending.completion : Promise.resolve()
    }

    // Historical settlement publishes its own fact without replacing a live occurrence.
    if (!previous || occurrence) {
      executionOccurrences[sessionID] = {
        inputMessageID,
        owner: occurrence ? occurrence.owner : options?.promptGenerationOwner,
        orderKey,
        taskID: options?.taskID,
        status: parsedStatus,
      }
      if (parsedStatus.type === "idle") delete activityMonitors[sessionID]
      else {
        if (isExecuting(parsedStatus)) settledSessionOrder.delete(sessionID)
        delete continuingPromptOwners[sessionID]
      }
    }
    const restoreAfterPublicationFailure = () => {
      if (executionOccurrences[sessionID]?.status !== parsedStatus) return
      if (previous) executionOccurrences[sessionID] = previous
      else delete executionOccurrences[sessionID]
    }
    {
      // Bus subscribers can synchronously re-enter set() with this same fact.
      // During dispatch that nested write must complete immediately; awaiting
      // the outer publication would form a promise cycle through Bus.publish.
      const dispatchingPublication = { status: parsedStatus, completion: Promise.resolve() }
      publications[key] = dispatchingPublication
      let completion!: Promise<void>
      try {
        completion = runAsInstanceActivity(async () => {
          // The publication must be constructed inside the tracked activity.
          // Wrapping an already-started Bus Promise only tracks its lifetime;
          // it cannot retrofit AsyncLocal activity authority onto subscriber
          // continuations. The resolved placeholder remains visible while
          // the activity factory synchronously starts Bus dispatch, so a
          // re-entrant set() cannot await the publication that is waiting for
          // that same subscriber.
          await Bus.publish(Event.Status, {
            sessionID,
            inputMessageID,
            ...(options?.taskID ? { taskID: options.taskID } : {}),
            orderKey,
            status: parsedStatus,
          })
        })
          .then(() => {
            if (publications[key]?.completion === completion) {
              delete publications[key]
            }
            if (!isExecuting(parsedStatus)) {
              touchSettledSession(sessionID)
            }
          })
          .catch((error) => {
            if (publications[key]?.completion === completion) delete publications[key]
            restoreAfterPublicationFailure()
            throw error
          })
      } catch (error) {
        if (publications[key] === dispatchingPublication) delete publications[key]
        restoreAfterPublicationFailure()
        throw error
      }
      dispatchingPublication.completion = completion
      // Callers may deliberately publish without awaiting, but publication is
      // still a tracked Instance activity and therefore finishes before its
      // execution lease can close. Awaiting callers receive the same failure.
      void completion.catch(() => undefined)
      return completion
    }
  }

  function verifyExecutionInput(sessionID: string, inputMessageID: string) {
    const message = Database.use((db) =>
      db
        .select({
          timeCreated: MessageTable.time_created,
          pending: sql<number | null>`json_extract(${MessageTable.data}, '$.pendingDelivery')`,
        })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, inputMessageID), eq(MessageTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'user'`))
        .get(),
    )
    if (!message) {
      throw new Error(`Execution occurrence ${sessionID}/${inputMessageID} is not its durable user message`)
    }
    // Lifecycle facts freeze their input. A retry or summary can run before
    // the reply transaction consumes pendingDelivery. Only cache acceptance.
    if (message.pending === 1) return
    return timelineOrderKey({ domain: "session", time: message.timeCreated, id: inputMessageID })
  }
}
