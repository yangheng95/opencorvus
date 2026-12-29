import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import type { StreamActivityMonitor } from "@/util/stream-activity"
import { Database, and, eq, sql } from "@/storage/db"
import { MessageTable, SessionTable } from "./session.sql"
import { Identifier } from "@/id/id"
import { timelineOrderKey, timelineOrderKeyDomain } from "@/timeline/order"
import { runAsInstanceActivity } from "@/project/instance"
import { Context } from "@/util/context"
import { ExecutionCancellationOrigin } from "./prompt/cancellation"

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
        cancellation_origin: ExecutionCancellationOrigin.optional(),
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
        left.final_message_id === right.final_message_id &&
        left.cancellation_origin?.actor === right.cancellation_origin?.actor &&
        left.cancellation_origin?.source === right.cancellation_origin?.source &&
        left.cancellation_origin?.requestID === right.cancellation_origin?.requestID &&
        left.cancellation_origin?.targetSessionID === right.cancellation_origin?.targetSessionID
      )
    }
    return false
  }

  // Process-singleton execution facts are keyed by the physical Session and
  // the exact input message that caused the work. A reusable Session can own
  // many occurrences; one occurrence's terminal fact must never seal another.
  type ExecutionOccurrence = {
    inputMessageID: string
    owner?: WeakRef<AbortSignal>
    orderKey?: string
    precedingTerminalID?: string | null
    status?: Info
    taskID?: string
  }
  type ControlOccurrence = {
    controlID: string
    owner: WeakRef<AbortSignal>
    status?: Info
  }
  const executionOccurrences: Record<string, ExecutionOccurrence> = {}
  const controlOccurrences: Record<string, ControlOccurrence> = {}
  const activityMonitors: Record<string, StreamActivityMonitor> = {}
  const promptGenerationOwners: Record<string, { signal: AbortSignal; bindInput?: (id: string) => void }> = {}
  // The live owner above keeps its signal. A status receipt only needs to
  // recognize a caller that still holds that exact generation.
  const finishedPromptGenerationOwners: Record<string, WeakRef<AbortSignal>> = {}
  const generationRefs = new WeakMap<AbortSignal, WeakRef<AbortSignal>>()

  // A publication may roll back after release, even after the underlying
  // signal was collected. Compare stable identities, never two empty derefs.
  function generationRef(owner: AbortSignal) {
    const existing = generationRefs.get(owner)
    if (existing) return existing
    const ref = new WeakRef(owner)
    generationRefs.set(owner, ref)
    return ref
  }
  const continuingPromptOwners: Record<string, AbortSignal> = {}
  const publications: Record<string, { status: Info; taskID?: string; completion: Promise<void> }> = {}
  const dispatchChain = Context.create<{ statuses: readonly Info[]; initial?: ExecutionOccurrence }>("session-status-dispatch")
  const settlementWaiters = new Map<string, Set<() => void>>()
  const settledSessionOrder = new Set<string>()

  /** Cancellation can be a fresh owner's first event. Pin the predecessor
   * seen under the writer, including an empty slot. If another subscriber
   * fails, the restored occurrence can distinguish its own commit on retry. */
  export function isPrecedingGenerationTerminal(eventID: string | undefined): boolean {
    const initial = dispatchChain.tryUse()?.initial
    if (!initial) return false
    if (initial.precedingTerminalID === undefined) initial.precedingTerminalID = eventID ?? null
    return initial.precedingTerminalID === eventID
  }

  function hasActivePublication(sessionID: string): boolean {
    const prefix = `${sessionID}:`
    for (const key in publications) {
      if (key.startsWith(prefix)) return true
    }
    return false
  }

  function isEvictableSettledSession(sessionID: string): boolean {
    if (!executionOccurrences[sessionID] && !finishedPromptGenerationOwners[sessionID]) return false
    if (controlOccurrences[sessionID]) return false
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

  function isPreparingOccurrence(sessionID: string, occurrence: ExecutionOccurrence | undefined): boolean {
    if (!occurrence || occurrence.status !== undefined) return false
    const owner = occurrence.owner?.deref()
    if (!owner || owner.aborted) return false
    return promptGenerationOwners[sessionID]?.signal === owner
  }

  export function get(sessionID: string): Info {
    const control = controlOccurrences[sessionID]
    if (control) {
      const owner = control.owner.deref()
      if (owner && !owner.aborted && promptGenerationOwners[sessionID]?.signal === owner) {
        return control.status ?? { type: "streaming" }
      }
      delete controlOccurrences[sessionID]
    }
    const occurrence = executionOccurrences[sessionID]
    if (occurrence?.status) return occurrence.status
    if (isPreparingOccurrence(sessionID, occurrence)) return { type: "streaming" }
    return { type: "idle" }
  }

  export function getExecution(sessionID: string, inputMessageID: string): Info {
    const current = executionOccurrences[sessionID]
    if (current?.inputMessageID !== inputMessageID) return { type: "idle" }
    if (current.status) return current.status
    if (isPreparingOccurrence(sessionID, current)) return { type: "streaming" }
    return { type: "idle" }
  }

  /**
   * Begin a new prompt generation after the previous prompt owner has fully
   * released its slot. Terminal idempotency is generation-scoped: it blocks
   * late writes from the owner that produced that terminal, but it must not
   * seal a reusable Mission or scheduled session forever.
   */
  export function beginPromptGeneration(sessionID: string, owner: AbortSignal, bindInput?: (id: string) => void): void {
    settledSessionOrder.delete(sessionID)
    delete finishedPromptGenerationOwners[sessionID]
    delete continuingPromptOwners[sessionID]
    promptGenerationOwners[sessionID] = { signal: owner, bindInput }
  }

  /**
   * Mark a live prompt owner as transitioning directly into already-pending
   * work (e.g. a queued SessionInbox turn, compaction control, or runtime
   * wake) without entering standby. Cleared automatically once the next
   * occurrence streams, enters standby, terminates, or finishes.
   */
  export function markContinuingPromptGeneration(sessionID: string, owner: AbortSignal): void {
    if (promptGenerationOwners[sessionID]?.signal !== owner || owner.aborted) return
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
    return Boolean(continuing && continuing === promptGenerationOwners[sessionID]?.signal && !continuing.aborted)
  }

  export function beginExecutionOccurrence(sessionID: string, inputMessageID: string, owner?: AbortSignal): void {
    settledSessionOrder.delete(sessionID)
    delete controlOccurrences[sessionID]
    const current = executionOccurrences[sessionID]
    const ref = owner && generationRef(owner)
    const generation = promptGenerationOwners[sessionID]
    const bind = owner && generation?.signal === owner ? generation.bindInput : undefined
    const orderKey = bind ? Database.immediateTransaction(() => {
      const key = verifyExecutionInput(sessionID, inputMessageID)
      bind(inputMessageID)
      return key
    }) : verifyExecutionInput(sessionID, inputMessageID)
    if (current?.inputMessageID === inputMessageID && current.owner === ref) return
    executionOccurrences[sessionID] = { inputMessageID, owner: ref, orderKey }
    delete activityMonitors[sessionID]
    notifySettlementWaiters(sessionID)
  }

  /** Track a standalone Session control (e.g. manual_summarize) under its own
   * identity so its streaming/retry/cancellation never mutates or aborts a
   * previously settled user input occurrence. */
  export function beginControlOccurrence(sessionID: string, controlID: string, owner: AbortSignal): void {
    settledSessionOrder.delete(sessionID)
    controlOccurrences[sessionID] = { controlID, owner: generationRef(owner) }
    delete activityMonitors[sessionID]
    notifySettlementWaiters(sessionID)
  }

  export function clearControlOccurrence(sessionID: string, owner?: AbortSignal): void {
    const current = controlOccurrences[sessionID]
    if (!current) return
    if (owner && current.owner.deref() !== owner) return
    delete controlOccurrences[sessionID]
    notifySettlementWaiters(sessionID)
  }

  export function executionOccurrence(sessionID: string) {
    const occurrence = executionOccurrences[sessionID]
    if (!occurrence) return undefined
    const { inputMessageID, owner, status } = occurrence
    return { inputMessageID, owner: owner?.deref(), status }
  }

  /** Wait for one exact input-message generation to leave streaming/retry. */
  export async function waitForExecutionSettlement(input: {
    sessionID: string
    inputMessageID: string
    owner: AbortSignal
  }): Promise<void> {
    const settled = () => {
      const occurrence = executionOccurrences[input.sessionID]
      if (!occurrence || occurrence.inputMessageID !== input.inputMessageID || occurrence.owner?.deref() !== input.owner) {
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
    if (owner.aborted) return Promise.resolve()
    const occurrence = executionOccurrences[sessionID]
    if (!occurrence || occurrence.owner?.deref() !== owner) return Promise.resolve()
    return set(sessionID, { type: "idle" }, { promptGenerationOwner: owner, inputMessageID: occurrence.inputMessageID })
  }

  function clearReleasedActivity(sessionID: string) {
    const current = executionOccurrences[sessionID]
    if (!current?.owner || current.owner !== finishedPromptGenerationOwners[sessionID]) return
    // Failed delivery can restore an earlier streaming/retry observation.
    // Physical release ends liveness without inventing a lifecycle event.
    if (current.status && isExecuting(current.status)) delete current.status
    // Preparing owners may release without ever publishing a status.
    notifySettlementWaiters(sessionID)
  }

  export function finishPromptGeneration(sessionID: string, owner: AbortSignal): void {
    if (continuingPromptOwners[sessionID] === owner) delete continuingPromptOwners[sessionID]
    clearControlOccurrence(sessionID, owner)
    if (promptGenerationOwners[sessionID]?.signal !== owner) return
    delete promptGenerationOwners[sessionID]
    finishedPromptGenerationOwners[sessionID] = generationRef(owner)
    clearReleasedActivity(sessionID)
    touchSettledSession(sessionID)
  }

  export function list() {
    const keys = new Set([...Object.keys(executionOccurrences), ...Object.keys(controlOccurrences)])
    return Object.fromEntries([...keys].map((sessionID) => [sessionID, get(sessionID)]))
  }

  export function registerActivityMonitor(sessionID: string, monitor: StreamActivityMonitor): () => void {
    activityMonitors[sessionID] = monitor
    return () => {
      if (activityMonitors[sessionID] === monitor) {
        delete activityMonitors[sessionID]
        touchSettledSession(sessionID)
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
    delete controlOccurrences[sessionID]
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

  type PublishOptions = {
    promptGenerationOwner?: AbortSignal
    taskID?: string
    inputMessageID?: string
  }
  type Terminal = Extract<Info, { type: "terminal" }>

  export function set(sessionID: string, status: Info, options?: PublishOptions): Promise<void> {
    return publish(sessionID, status, options)?.completion ?? Promise.resolve()
  }

  /** A fenced settlement belongs to the exact input even if another prompt
   * has since taken the Session. Keep its receipt across that handoff. */
  export async function settle(
    sessionID: string,
    status: Terminal,
    options: { inputMessageID: string; taskID?: string },
    readTerminal: () => Terminal | undefined,
  ): Promise<Terminal> {
    const receipt = publish(sessionID, status, options, readTerminal)
    if (receipt?.status.type !== "terminal") {
      throw new Error(`settled Session ${sessionID} did not acquire a terminal lifecycle fact`)
    }
    await receipt.completion
    return receipt.status
  }

  function publish(
    sessionID: string,
    status: Info,
    options?: PublishOptions,
    readTerminal?: () => Terminal | undefined,
  ): { status: Info; completion?: Promise<void> } | undefined {
    const promptOwner = promptGenerationOwners[sessionID]?.signal
    if (
      !readTerminal &&
      ((promptOwner && options?.promptGenerationOwner !== promptOwner) ||
        (!promptOwner &&
          options?.promptGenerationOwner &&
          options.promptGenerationOwner !== finishedPromptGenerationOwners[sessionID]?.deref()))
    ) {
      return
    }
    const parsedStatus = Info.parse(status)
    if (!readTerminal && isExecuting(parsedStatus) && options?.promptGenerationOwner?.aborted) return
    if (!readTerminal && !options?.inputMessageID) {
      const control = controlOccurrences[sessionID]
      if (control && (!options?.promptGenerationOwner || control.owner.deref() === options.promptGenerationOwner)) {
        if (parsedStatus.type === "idle" || parsedStatus.type === "terminal") {
          delete controlOccurrences[sessionID]
          delete activityMonitors[sessionID]
          touchSettledSession(sessionID)
        } else {
          control.status = parsedStatus
          settledSessionOrder.delete(sessionID)
          delete continuingPromptOwners[sessionID]
        }
        notifySettlementWaiters(sessionID)
        return { status: parsedStatus }
      }
    }
    const inputMessageID = options?.inputMessageID ?? executionOccurrences[sessionID]?.inputMessageID
    if (!inputMessageID) {
      if (parsedStatus.type === "idle") delete activityMonitors[sessionID]
      return
    }
    const previous = executionOccurrences[sessionID]
    const occurrence = previous?.inputMessageID === inputMessageID ? previous : undefined
    const orderKey = occurrence?.orderKey ?? verifyExecutionInput(sessionID, inputMessageID)
    if (orderKey === undefined) return
    const key = occurrenceKey(sessionID, inputMessageID)
    const active = publications[key]
    // Use the exact parsed object, not the input ID: a successor can retry
    // the same input while the old owner's subscribers are still running.
    const known = occurrence ?? active
    const ancestors = dispatchChain.tryUse()?.statuses ?? []
    const pending = active && active.status === known?.status && !ancestors.includes(active.status)
      ? active.completion
      : undefined
    if (known?.status?.type === "terminal" && (occurrence || readTerminal)) {
      if (readTerminal && options?.taskID && known.taskID && options.taskID !== known.taskID) {
        throw new Error(`settled Session ${sessionID} belongs to task ${known.taskID}, not ${options.taskID}`)
      }
      // A peer can finish a later generation after this process settled.
      // While still in dispatch, even a committed event is not an acknowledgement.
      if (readTerminal && occurrence && active?.status !== known.status) {
        const latest = readTerminal()
        if (latest) occurrence.status = latest
      }
      const completion = !readTerminal && pending && !sameSessionStatus(known.status, parsedStatus)
        ? pending.catch(() => set(sessionID, parsedStatus, options))
        : pending
      return { status: known.status, completion }
    }
    if (known?.status && known.taskID === options?.taskID && sameSessionStatus(known.status, parsedStatus)) {
      return { status: known.status, completion: pending }
    }

    // A local publication must finish before its durable receipt can satisfy
    // a caller: another subscriber may still reject the publication.
    const restored = readTerminal?.()
    // Historical settlement publishes its own fact without replacing a live occurrence.
    if (!previous || occurrence) {
      executionOccurrences[sessionID] = {
        inputMessageID,
        owner: occurrence ? occurrence.owner : options?.promptGenerationOwner && generationRef(options.promptGenerationOwner),
        orderKey,
        taskID: options?.taskID,
        status: restored ?? parsedStatus,
      }
      if (parsedStatus.type === "idle") delete activityMonitors[sessionID]
      else {
        if (isExecuting(parsedStatus)) settledSessionOrder.delete(sessionID)
        delete continuingPromptOwners[sessionID]
      }
    }
    if (restored) {
      touchSettledSession(sessionID)
      return { status: restored }
    }
    const publication = { status: parsedStatus, taskID: options?.taskID, completion: Promise.resolve() }
    publications[key] = publication
    const finishPublication = (failed: boolean) => {
      if (publications[key] === publication) delete publications[key]
      if (failed && executionOccurrences[sessionID]?.status === parsedStatus) {
        if (previous) {
          executionOccurrences[sessionID] = previous
          clearReleasedActivity(sessionID)
        } else delete executionOccurrences[sessionID]
      }
      // Release may have happened while a subscriber held the last publication.
      // Recheck the actual generation, including after a rollback.
      touchSettledSession(sessionID)
    }
    try {
      // The Bus waits for its subscribers. Only those callbacks can confirm
      // this publication without waiting for it, even across nested awaits.
      publication.completion = runAsInstanceActivity(() =>
        dispatchChain.provide({
          statuses: [...ancestors, parsedStatus],
          initial: !readTerminal && occurrence?.owner && !occurrence.status ? occurrence : undefined,
        }, async () => {
          if (options?.taskID && parsedStatus.type === "terminal") {
            await Bus.waitForNamedPublicationDrain(`task-stop:${options.taskID}`)
          }
          await Bus.publish(Event.Status, {
            sessionID,
            inputMessageID,
            ...(options?.taskID ? { taskID: options.taskID } : {}),
            orderKey,
            status: parsedStatus,
          })
        }),
      ).then(
        () => finishPublication(false),
        (error) => {
          finishPublication(true)
          throw error
        },
      )
    } catch (error) {
      finishPublication(true)
      throw error
    }
    void publication.completion.catch(() => undefined)
    return publication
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
