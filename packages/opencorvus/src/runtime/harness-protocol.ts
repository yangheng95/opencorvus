import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"

/**
 * Pure, transport-agnostic and business-domain-agnostic bidirectional Harness
 * Protocol (`Submission` / `Op` -> `HarnessEvent` stream).
 *
 * Architectural boundary (enforced by `check:module-topology`):
 * Zero imports from `orchestrator/*`, `engine/*`, `mission/*`, `expert-squad/*`,
 * `scheduler/*`, `protocol/*`, `agent/*`, or `session/*`.
 */

const HarnessModelRefSchema = z
  .object({
    providerID: z.string().min(1),
    modelID: z.string().min(1),
  })
  .strict()


const HarnessUserInputSchema = z
  .object({
    surface: z.string().min(1),
    text: z.string().min(1),
    structured: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

export const DEFAULT_SUBAGENT_WAIT_MS = 30_000
export const MAX_SUBAGENT_WAIT_MS = 120_000
export const SubagentSessionIDSchema = z.string().trim().min(1)
export const SubagentSessionIDsSchema = z.array(SubagentSessionIDSchema).min(1).max(16)

export function validateSubagentTargets(
  ctx: z.RefinementCtx,
  action: string,
  id: string | undefined,
  ids: string[] | undefined,
  waitMs: number | undefined,
  [single, batch, duration]: [string, string, string] = ["sessionID", "sessionIDs", "waitMs"],
) {
  const invalid = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message })
  if (action === "wait") {
    if (Boolean(id) === Boolean(ids)) {
      invalid(ids ? batch : single, `Specify exactly one of ${single} or ${batch} for wait`)
    }
    return
  }
  if (ids) invalid(batch, `${batch} can only be specified for wait`)
  if (waitMs !== undefined) invalid(duration, `${duration} can only be specified for wait`)
  if (action === "spawn" || action === "list") {
    if (id) invalid(single, `${single} cannot be specified for ${action}`)
  } else if (!id) {
    invalid(single, `${single} is required when action is '${action}'`)
  }
}

export const HarnessOpSchema = z
  .discriminatedUnion("type", [
    z
      .object({
        type: z.literal("user_turn"),
        submissionID: z.string().min(1).optional(),
        messageID: z.string().min(1).optional(),
        author: z.string().min(1).optional(),
        text: z.string().min(1).optional(),
        parts: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
        agent: z.string().min(1).optional(),
        model: HarnessModelRefSchema.optional(),
        variant: z.string().min(1).nullable().optional(),
        tools: z.record(z.string(), z.boolean()).optional(),
        includeMcpTools: z.boolean().optional(),
        format: z.record(z.string(), z.unknown()).optional(),
        extra: z.record(z.string(), z.unknown()).optional(),
        byteMaterializationProjectID: z.string().min(1).optional(),
        noReply: z.boolean().optional(),
        wait: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("steer"),
        submissionID: z.string().min(1).optional(),
        requestID: z.string().min(1).max(200).optional(),
        text: z.string().min(1).optional(),
        parts: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
        lane: z.enum(["next_step", "next_turn"]).optional(),
        sourceKind: z.enum(["user", "mission"]).optional(),
        author: z.string().min(1).optional(),
        agent: z.string().min(1).optional(),
        model: HarnessModelRefSchema.optional(),
        variant: z.string().min(1).nullable().optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        wakeup: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("interrupt"),
        submissionID: z.string().min(1).optional(),
        reason: z.string().min(1).optional(),
        clearInbox: z.boolean().optional(),
        stopBackground: z.boolean().optional(),
        expectedInputMessageID: z.string().min(1).optional(),
        expectedControlID: z.string().min(1).optional(),
        surface: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("compact"),
        submissionID: z.string().min(1).optional(),
        controlID: z.string().min(1).optional(),
        auto: z.boolean().optional(),
        focus: z.string().min(1).optional(),
        model: HarnessModelRefSchema.optional(),
        wait: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("permission_reply"),
        submissionID: z.string().min(1).optional(),
        requestID: z.string().min(1),
        decision: z.enum(["allow_once", "allow_task", "allow_project", "deny"]),
        actorID: z.string().regex(/\S/, "actorID must contain a non-whitespace character").trim().min(1).optional(),
        message: z.string().optional(),
        autoReply: z.boolean().optional(),
        userInput: HarnessUserInputSchema.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("fork"),
        submissionID: z.string().min(1).optional(),
        requestID: z.string().trim().min(1).optional(),
        messageID: z.string().min(1).optional(),
        throughMessageID: z.string().min(1).optional(),
        purpose: z.enum(["fork", "side-chat", "subagent"]).optional(),
        directory: z.string().min(1).optional(),
        isolation: z.enum(["shared", "worktree"]).optional(),
        settledOnly: z.boolean().optional(),
        title: z.string().trim().min(1).max(200).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subagent"),
        submissionID: z.string().min(1).optional(),
        action: z.enum(["list", "wait", "cancel", "discard"]),
        sessionID: SubagentSessionIDSchema.optional(),
        sessionIDs: SubagentSessionIDsSchema.optional(),
        waitMs: z.number().int().min(0).max(MAX_SUBAGENT_WAIT_MS).optional(),
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
    if (op.type === "subagent") validateSubagentTargets(ctx, op.action, op.sessionID, op.sessionIDs, op.waitMs)
    if (op.type === "user_turn" && !op.text && (!op.parts || op.parts.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["text"],
        message: "user_turn requires either non-empty text or parts",
      })
    }
    if (op.type === "steer" && !op.text && (!op.parts || op.parts.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["text"],
        message: "steer requires either non-empty text or parts",
      })
    }
    if (op.type === "fork" && op.messageID && op.throughMessageID) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["throughMessageID"],
        message: "fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both",
      })
    }
  })

export type HarnessOp = z.infer<typeof HarnessOpSchema>

const HarnessEventKindSchema = z.enum([
  "user_input",
  "assistant_turn",
  "tool_call",
  "tool_result",
  "compaction_checkpoint",
  "permission_decision",
  "session_control",
])

type HarnessEventKind = z.infer<typeof HarnessEventKindSchema>

const HarnessEventSchema = z
  .object({
    version: z.literal(1),
    sessionID: z.string().min(1),
    seq: z.number().int().positive(),
    kind: HarnessEventKindSchema,
    refID: z.string().min(1),
    timestamp: z.number().int(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict()

export type HarnessEvent = z.infer<typeof HarnessEventSchema>

const HarnessLiveEventTypeSchema = z.enum([
  "event",
  "text_delta",
  "reasoning_delta",
  "part_removed",
  "attempt_cleanup",
  "resync_required",
  "tool_progress",
  "permission_asked",
  "status",
  "error",
])

type HarnessLiveEventType = z.infer<typeof HarnessLiveEventTypeSchema>

const HarnessLiveStatusSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("idle") }).strict(),
  z.object({ type: z.literal("streaming") }).strict(),
  z
    .object({
      type: z.literal("retry"),
      attempt: z.number(),
      message: z.string(),
      next: z.number(),
    })
    .strict(),
  z
    .object({
      type: z.literal("terminal"),
      reason: z.enum(["completed", "coordinated", "error", "aborted"]),
      error: z.string().optional(),
      finalMessageID: z.string().optional(),
    })
    .strict(),
])


export const HarnessLiveEventSchema = z.discriminatedUnion("type", [
  z.object({
    version: z.literal(1), type: z.literal("part_removed"), sessionID: z.string().min(1),
    messageID: z.string().min(1), partID: z.string().min(1), partType: z.string().min(1),
    timestamp: z.number().int(),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("attempt_cleanup"), sessionID: z.string().min(1),
    messageID: z.string().min(1), attempt: z.number().int().positive(),
    disposition: z.enum(["retained", "revoked"]), partIDs: z.array(z.string().min(1)),
    timestamp: z.number().int(),
  }).strict(),
  z.object({
    version: z.literal(1), type: z.literal("resync_required"), sessionID: z.string().min(1),
    reason: z.literal("capacity"), timestamp: z.number().int(),
  }).strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("event"),
      sessionID: z.string().min(1),
      timestamp: z.number().int(),
      event: HarnessEventSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("text_delta"),
      sessionID: z.string().min(1),
      messageID: z.string().min(1),
      partID: z.string().min(1),
      delta: z.string(),
      value: z.string(),
      timestamp: z.number().int(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("reasoning_delta"),
      sessionID: z.string().min(1),
      messageID: z.string().min(1),
      partID: z.string().min(1),
      delta: z.string(),
      value: z.string(),
      timestamp: z.number().int(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("tool_progress"),
      sessionID: z.string().min(1),
      messageID: z.string().min(1),
      partID: z.string().min(1),
      callID: z.string().min(1),
      tool: z.string().min(1),
      status: z.enum(["pending", "running", "completed", "error"]),
      title: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      outputPreview: z.string().optional(),
      error: z.string().optional(),
      timestamp: z.number().int(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("permission_asked"),
      sessionID: z.string().min(1),
      requestID: z.string().min(1),
      messageID: z.string().min(1),
      toolCallID: z.string().min(1),
      toolName: z.string().min(1),
      effectClass: z.string().min(1),
      summary: z.string().min(1),
      choices: z.array(z.string().min(1)),
      projectGrantEligible: z.boolean(),
      timestamp: z.number().int(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("status"),
      sessionID: z.string().min(1),
      inputMessageID: z.string().min(1).optional(),
      status: HarnessLiveStatusSchema,
      timestamp: z.number().int(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("error"),
      sessionID: z.string().min(1),
      name: z.string().min(1),
      message: z.string(),
      summary: z.string().optional(),
      timestamp: z.number().int(),
    })
    .strict(),
]).meta({ ref: "HarnessLiveEvent" })

export type HarnessLiveEvent = z.infer<typeof HarnessLiveEventSchema>
export type HarnessTransientLiveEvent = Exclude<HarnessLiveEvent, { type: "event" }>

export interface HarnessSubmissionReceipt {
  readonly submissionID: string
  readonly sessionID: string
  readonly opType: HarnessOp["type"]
  readonly acceptedAt: number
  readonly latestSeq: number
  readonly detail?: Record<string, unknown>
}

export interface HarnessSessionSnapshot {
  readonly sessionID: string
  readonly title: string
  readonly directory: string
  readonly latestSeq: number
  readonly busy: boolean
  readonly pendingInboxCount: number
  readonly pendingDirectMessageCount?: number
  readonly activeBackgroundProcesses: number
  readonly activePersistentShells: number
  readonly managedSubagents: number
}

export interface RawDurableSessionEvent {
  readonly session_id: string
  readonly seq: number
  readonly kind: HarnessEventKind
  readonly ref_id: string
  readonly time_created: number
  readonly payload: Record<string, unknown>
}

export interface HarnessEventStreamOptions {
  /** Exclusive cursor, starting at zero when omitted. */
  readonly afterSeq?: number
  readonly kinds?: readonly HarnessEventKind[]
  readonly follow?: boolean
  readonly stopWhenIdle?: boolean
  /** Total frame limit, including transient frames. Zero closes the stream immediately. */
  readonly maxEvents?: number
  readonly signal?: AbortSignal
}

export interface HarnessEventStreamSource {
  listAfter(afterSeq: number, kinds: readonly HarnessEventKind[] | undefined, limit: number): Iterable<RawDurableSessionEvent>
  subscribeWake(listener: () => void): () => void
  subscribeExternalWake?(listener: () => void): () => void
  isTerminal?(): boolean
  isBusy?(): boolean
}

export interface HarnessLiveStreamOptions extends HarnessEventStreamOptions {
  readonly types?: readonly HarnessLiveEventType[]
}

export interface HarnessLiveEventSource extends HarnessEventStreamSource {
  subscribeLive(listener: (event: HarnessTransientLiveEvent) => void): () => void
}

export interface HarnessPort {
  readonly sessionID: string
  submit(op: HarnessOp, options?: { signal?: AbortSignal }): Promise<HarnessSubmissionReceipt>
  events(options?: HarnessEventStreamOptions): AsyncIterable<HarnessEvent>
  stream(options?: HarnessLiveStreamOptions): AsyncIterable<HarnessLiveEvent>
  snapshot(): Promise<HarnessSessionSnapshot>
}

function projectHarnessEvent(raw: RawDurableSessionEvent): HarnessEvent {
  return {
    version: 1,
    sessionID: raw.session_id,
    seq: raw.seq,
    kind: raw.kind,
    refID: raw.ref_id,
    timestamp: raw.time_created,
    payload: raw.payload,
  }
}

/** Durable replay stops at the initial cursor boundary unless follow is requested. */
export function createHarnessEventStream(source: HarnessEventStreamSource, options: HarnessEventStreamOptions = {}) {
  return streamFrames(source, options, projectHarnessEvent)
}

function durableFrame(row: RawDurableSessionEvent): HarnessLiveEvent {
  const event = projectHarnessEvent(row)
  return { version: 1, type: "event", sessionID: event.sessionID, timestamp: event.timestamp, event }
}

export function createHarnessLiveEventStream(source: HarnessLiveEventSource, options: HarnessLiveStreamOptions = {}) {
  const types = options.types?.length ? new Set(options.types) : undefined
  const durable = !types || types.has("event")
  return streamFrames<HarnessLiveEvent>(
    source,
    { ...options, follow: options.follow ?? true },
    durable ? durableFrame : undefined,
    durable && types?.size === 1
      ? undefined
      : (push) => source.subscribeLive((event) => {
          if (!types || types.has(event.type)) push(event)
        }),
  )
}

const streamBound = z.number().int().nonnegative()

// Reject empty or repeated text arguments before numeric coercion can turn them into valid cursors.
export const HarnessStreamQueryBoundSchema = numericInput(streamBound)

function harnessStreamBound(field: string, value: number) {
  if (!streamBound.safeParse(value).success) throw new RangeError(`${field} must be a nonnegative safe integer`)
  return value
}

/** Bound unsent live data independently of replay cursors and maxEvents.
 * Reserve one frame for a mandatory snapshot refresh after lossy eviction. */
class LiveBuffer {
  private readonly frames: { frame: HarnessTransientLiveEvent; bytes: number; critical: boolean }[] = []
  private bytes = 0
  private resync?: Extract<HarnessTransientLiveEvent, { type: "resync_required" }>
  private static readonly encoder = new TextEncoder()
  private static readonly maxBytes = 1024 * 1024
  private static readonly maxFrames = 256

  get length() { return this.frames.length + Number(Boolean(this.resync)) }

  private remove(index: number) {
    const removed = this.frames.splice(index, 1)[0]!
    this.bytes -= removed.bytes
    return removed.frame
  }

  push(event: HarnessTransientLiveEvent) {
    let frame = event
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      const index = this.frames.findLastIndex(({ frame: prior }) => prior.type === event.type &&
        prior.sessionID === event.sessionID && prior.messageID === event.messageID && prior.partID === event.partID)
      if (index >= 0) {
        const prior = this.remove(index)
        if (prior.type === event.type) frame = { ...event, delta: prior.delta + event.delta }
      }
    }
    const critical = frame.type === "error" || frame.type === "permission_asked" ||
      (frame.type === "status" && frame.status.type === "terminal") ||
      (frame.type === "tool_progress" && (frame.status === "completed" || frame.status === "error"))
    const size = () => LiveBuffer.encoder.encode(JSON.stringify(frame)).byteLength
    let bytes = size()
    if (this.resync && !critical) return
    if (this.frames.length >= LiveBuffer.maxFrames - 1 || this.bytes + bytes > LiveBuffer.maxBytes - 512) {
      this.resync ??= { version: 1, type: "resync_required", sessionID: event.sessionID, reason: "capacity", timestamp: Date.now() }
      // Old volatile frames cannot be replayed after a fresh snapshot.
      for (let i = this.frames.length - 1; i >= 0; i--) if (!this.frames[i]!.critical) this.remove(i)
      if (!critical) return
      if (bytes > LiveBuffer.maxBytes - 512) {
        if (frame.type === "tool_progress") {
          const { metadata, ...identity } = frame
          frame = { ...identity, title: frame.title?.slice(0, 512), error: frame.error?.slice(0, 4096) }
        } else if (frame.type === "error") {
          frame = { ...frame, message: frame.message.slice(0, 4096), summary: frame.summary?.slice(0, 4096) }
        } else if (frame.type === "status" && frame.status.type === "terminal") {
          frame = { ...frame, status: { ...frame.status, error: frame.status.error?.slice(0, 4096) } }
        } else if (frame.type === "permission_asked") {
          frame = { ...frame, summary: frame.summary.slice(0, 4096) }
        }
        bytes = size()
        if (bytes > LiveBuffer.maxBytes - 512) return
      }
      while (this.frames.length >= LiveBuffer.maxFrames - 1 || this.bytes + bytes > LiveBuffer.maxBytes - 512) {
        const sameKind = this.frames.findIndex(item => item.frame.type === frame.type)
        this.remove(sameKind < 0 ? 0 : sameKind)
      }
    }
    this.frames.push({ frame, bytes, critical })
    this.bytes += bytes
  }

  shift() {
    if (!this.resync) return this.remove(0)
    const signal = this.resync
    this.resync = undefined
    return signal
  }
}

async function* streamFrames<T extends HarnessLiveEvent | HarnessEvent>(
  source: HarnessEventStreamSource,
  options: HarnessEventStreamOptions,
  project: ((row: RawDurableSessionEvent) => T) | undefined,
  subscribeLive?: (push: (frame: HarnessTransientLiveEvent) => void) => () => void,
): AsyncGenerator<T, void, void> {
  const { follow, kinds, afterSeq = 0, maxEvents = Number.MAX_SAFE_INTEGER } = options
  const signal = follow && options.signal ? AbortSignal.any([options.signal]) : options.signal
  let cursor = harnessStreamBound("afterSeq", afterSeq)
  let remaining = harnessStreamBound("maxEvents", maxEvents)
  if (remaining === 0 || signal?.aborted) return

  const live = new LiveBuffer()
  let wakeQueued = false
  let resume: (() => void) | undefined
  const wake = () => {
    wakeQueued = true
    resume?.()
    resume = undefined
  }

  // Subscribe before replay. Aborting while the generator is suspended at yield
  // must release the source even if the consumer never requests another frame.
  using subscriptions = new DisposableStack()
  if (follow) {
    if (subscribeLive) {
      subscriptions.defer(subscribeLive((frame) => {
        if (signal?.aborted) return
        live.push(frame)
        wake()
      }))
    }
    subscriptions.defer(source.subscribeWake(wake))
    if (source.subscribeExternalWake) subscriptions.defer(source.subscribeExternalWake(wake))
    const abort = () => {
      wake()
      subscriptions.dispose()
    }
    signal?.addEventListener("abort", abort, { once: true })
    subscriptions.defer(() => signal?.removeEventListener("abort", abort))
  }

  function* batch(initial: boolean) {
    // Keep unsent frames in one bounded queue even while suspended at yield.
    if (!initial && subscribeLive) {
      for (let count = live.length; count > 0 && live.length; count--) yield live.shift() as T
    }
    if (!project) return
    for (const row of source.listAfter(cursor, kinds, remaining)) {
      if (row.seq <= cursor) continue
      cursor = row.seq
      yield project(row)
    }
  }

  let initial = true
  let final = false
  while (!signal?.aborted) {
    wakeQueued = false
    for (const frame of batch(initial)) {
      if (--remaining === 0) subscriptions.dispose()
      yield frame
      if (signal?.aborted || remaining === 0) return
    }
    if (!follow || final) return
    initial = false
    if (wakeQueued || live.length) continue
    if (source.isTerminal?.() || (options.stopWhenIdle && source.isBusy?.() === false)) {
      // Drain commits that raced the last read before observing the boundary.
      final = true
      continue
    }
    if (!wakeQueued && !signal?.aborted) await new Promise<void>((resolve) => { resume = resolve })
  }
}
