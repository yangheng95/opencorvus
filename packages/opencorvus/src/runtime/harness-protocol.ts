import z from "zod"

/**
 * Pure, transport-agnostic and business-domain-agnostic bidirectional Harness
 * Protocol (`Submission` / `Op` -> `HarnessEvent` stream).
 *
 * Architectural boundary (enforced by `check:module-topology`):
 * Zero imports from `orchestrator/*`, `engine/*`, `mission/*`, `expert-squad/*`,
 * `scheduler/*`, `protocol/*`, `agent/*`, or `session/*`.
 */

export const HarnessModelRefSchema = z
  .object({
    providerID: z.string().min(1),
    modelID: z.string().min(1),
  })
  .strict()

export type HarnessModelRef = z.infer<typeof HarnessModelRefSchema>

export const HarnessUserInputSchema = z
  .object({
    surface: z.string().min(1),
    text: z.string().min(1),
    structured: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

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
        variant: z.string().min(1).optional(),
        system: z.array(z.string()).optional(),
        tools: z.record(z.string(), z.boolean()).optional(),
        includeMcpTools: z.boolean().optional(),
        format: z.record(z.string(), z.unknown()).optional(),
        extra: z.record(z.string(), z.unknown()).optional(),
        byteMaterializationProjectID: z.string().min(1).optional(),
        noReply: z.boolean().optional(),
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
        surface: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("compact"),
        submissionID: z.string().min(1).optional(),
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
        actorID: z.string().min(1).optional(),
        message: z.string().optional(),
        autoReply: z.boolean().optional(),
        userInput: HarnessUserInputSchema.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("fork"),
        submissionID: z.string().min(1).optional(),
        messageID: z.string().min(1).optional(),
        purpose: z.enum(["fork", "side-chat"]).optional(),
        directory: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subagent"),
        submissionID: z.string().min(1).optional(),
        action: z.enum(["list", "wait", "cancel", "discard"]),
        sessionID: z.string().min(1).optional(),
        sessionIDs: z.array(z.string().min(1)).min(1).max(16).optional(),
        waitMs: z.number().int().min(0).max(120_000).optional(),
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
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
  })

export type HarnessOp = z.infer<typeof HarnessOpSchema>

export const HarnessEventKindSchema = z.enum([
  "user_input",
  "assistant_turn",
  "tool_call",
  "tool_result",
  "compaction_checkpoint",
  "permission_decision",
  "session_control",
])

export type HarnessEventKind = z.infer<typeof HarnessEventKindSchema>

export const HarnessEventSchema = z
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
  readonly afterSeq?: number
  readonly kinds?: readonly HarnessEventKind[]
  readonly follow?: boolean
  readonly stopWhenIdle?: boolean
  readonly maxEvents?: number
  readonly signal?: AbortSignal
}

export interface HarnessEventStreamSource {
  listAfter(afterSeq: number, kinds?: readonly HarnessEventKind[]): readonly RawDurableSessionEvent[]
  subscribeWake(listener: () => void): () => void
  subscribeExternalWake?(listener: () => void): () => void
  isBusy?(): boolean
}

export interface HarnessPort {
  readonly sessionID: string
  submit(op: HarnessOp, options?: { signal?: AbortSignal }): Promise<HarnessSubmissionReceipt>
  events(options?: HarnessEventStreamOptions): AsyncIterable<HarnessEvent>
  snapshot(): Promise<HarnessSessionSnapshot>
}

export function projectHarnessEvent(raw: RawDurableSessionEvent): HarnessEvent {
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

/**
 * Cursor-resumable, zero-polling async event stream projected directly from
 * the append-only session event source. Replays all committed events after
 * `afterSeq` in strictly monotonic `seq` order and optionally follows live
 * wake notifications until `maxEvents`, `stopWhenIdle`, or `signal` abort.
 */
export async function* createHarnessEventStream(
  source: HarnessEventStreamSource,
  options?: HarnessEventStreamOptions,
): AsyncGenerator<HarnessEvent, void, void> {
  let cursor = Math.max(0, options?.afterSeq ?? 0)
  let emitted = 0
  const maxEvents =
    options?.maxEvents !== undefined && options.maxEvents > 0
      ? Math.floor(options.maxEvents)
      : Number.POSITIVE_INFINITY
  const follow = options?.follow === true
  const stopWhenIdle = options?.stopWhenIdle === true
  const signal = options?.signal

  const drainBatch = (): HarnessEvent[] => {
    if (signal?.aborted || emitted >= maxEvents) return []
    const rows = source.listAfter(cursor, options?.kinds)
    const batch: HarnessEvent[] = []
    for (const row of rows) {
      if (row.seq <= cursor) continue
      cursor = row.seq
      batch.push(projectHarnessEvent(row))
      emitted += 1
      if (emitted >= maxEvents) break
    }
    return batch
  }

  for (const event of drainBatch()) {
    yield event
  }

  if (!follow || emitted >= maxEvents || signal?.aborted) {
    return
  }

  let notifyPending: (() => void) | undefined
  let wakeQueued = false
  const trigger = () => {
    wakeQueued = true
    const waiter = notifyPending
    notifyPending = undefined
    waiter?.()
  }

  const unsubLocal = source.subscribeWake(trigger)
  const unsubExternal = source.subscribeExternalWake ? source.subscribeExternalWake(trigger) : () => {}
  const onAbort = () => trigger()
  signal?.addEventListener("abort", onAbort, { once: true })

  try {
    while (!signal?.aborted && emitted < maxEvents) {
      const nextBatch = drainBatch()
      if (nextBatch.length > 0) {
        for (const event of nextBatch) {
          yield event
        }
        if (emitted >= maxEvents || signal?.aborted) break
        continue
      }
      if (stopWhenIdle && source.isBusy && !source.isBusy()) {
        // Re-check once after observing idle so events committed right before idle are never missed.
        const finalBatch = drainBatch()
        for (const event of finalBatch) {
          yield event
        }
        break
      }
      if (!wakeQueued) {
        await new Promise<void>((resolve) => {
          notifyPending = resolve
        })
      }
      wakeQueued = false
    }
  } finally {
    signal?.removeEventListener("abort", onAbort)
    unsubLocal()
    unsubExternal()
  }
}
