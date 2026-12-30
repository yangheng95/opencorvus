import { assertSynchronousResult } from "@/storage/db-lifecycle"
import { type SyncResult, withMutationTransaction } from "./tool-result-writes"
import { upsertMessageRow, updatePartRow } from "./message-row-writers"
import z from "zod"
import { Database, NotFoundError, eq, and, sql } from "../storage/db"
import { MessageTable, PartTable, ProviderActivityRequestTable, ProviderActivityOutcomeTable, ToolPartRequestTable, ToolPartOutcomeTable } from "./session.sql"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { SystemPrompt } from "./system"
import { fn } from "@opencorvus-ai/util/fn"
import { assertControlLeaseInTransaction, ControlLeaseFenceLostError } from "@/engine/control-lease"
import { clearAdmittedRewindInTransaction } from "@/engine/rewind"
import { SessionControl } from "./control"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { toolResultControl, toolResultDisposition, type ToolResultDisposition } from "./tool-result-control"
import { SessionPromptOwner } from "./prompt/owner"
import { settleAbandonedProviderActivity } from "./provider-activity-facts"
import { Log } from "@/util/log"
import type { ExecutionCancellationOrigin } from "./prompt/cancellation"

const log = Log.create({ service: "session" })

export const updateMessage = fn(Message.Info, async (msg) => {
  return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true })
})

type RecoveryTarget = { sessionID: string; messageID: string }
type InterruptedTurn = { completedAt: number; interruption: Error }
type CancelledTurn = { completedAt: number; reason: string; cancellation?: ExecutionCancellationOrigin }

/** Close a recovered assistant from its current complete invocation facts.
 * The caller holds the existing physical Prompt owner through model handoff. */
export function completeRecoveredToolMessage(
  input: RecoveryTarget & { owner: SessionPromptOwner.Authority; cancelled?: CancelledTurn },
) {
  return Database.immediateTransaction((db) => {
    const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
    if (input.owner.session_id !== input.sessionID || owner?.generation !== input.owner.generation) {
      throw new HostProcessingFaultError(`Session ${input.sessionID} permission recovery owner changed before settlement`)
    }
    return settleRecoveredAssistant(db, input, undefined, input.cancelled)
  })
}

/** The previous physical owner has exited and all recoverable tool requests have been settled. */
export function completeInterruptedAssistant<T extends InterruptedTurn>(
  input: RecoveryTarget & {
    recoveryGeneration?: string
    assertOwner?: (db: Database.TxOrDb) => void
    cancelled?: CancelledTurn
  },
  turn: T,
): { status: "settled" | "completed"; info: Message.Assistant; disposition: ToolResultDisposition } {
  return Database.immediateTransaction((db) => {
    if (input.recoveryGeneration) {
      SessionPromptOwner.requireGenerationInTransaction(db, input.sessionID, input.recoveryGeneration)
    }
    input.assertOwner?.(db)
    const result = settleRecoveredAssistant(db, input, turn, input.cancelled)
    if (result.status === "waiting") throw new HostProcessingFaultError(`Assistant ${input.messageID} still owns unfinished tools`)
    return { status: result.status, info: result.info, disposition: result.disposition }
  })
}

function settleRecoveredAssistant(
  db: Database.TxOrDb,
  input: RecoveryTarget,
  turn?: InterruptedTurn,
  cancelled?: CancelledTurn,
): { status: "waiting" | "settled" | "completed"; info: Message.Assistant; disposition: ToolResultDisposition } {
  const row = db.select().from(MessageTable).where(and(
    eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID),
  )).get()
  if (!row) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
  const info = Message.Assistant.parse({ ...row.data, id: row.id, sessionID: row.session_id })
  if (info.time.completed !== undefined) {
    const completedAt = info.time.completed
    const openTimedParts = db
      .select({ id: PartTable.id, data: PartTable.data })
      .from(PartTable)
      .where(eq(PartTable.message_id, info.id))
      .all()
    for (const partRow of openTimedParts) {
      if (partRow.data.type !== "text" && partRow.data.type !== "reasoning") continue
      const existingTime = partRow.data.time
      if (!existingTime || existingTime.start === undefined || existingTime.end !== undefined) continue
      const closed = Message.Part.parse({
        ...partRow.data,
        id: partRow.id,
        sessionID: info.sessionID,
        messageID: info.id,
        time: { ...existingTime, end: Math.max(existingTime.start, completedAt) },
      })
      const { id: _partID, sessionID: _partSessionID, messageID: _partMessageID, orderKey: _partOrderKey, ...storedData } = closed
      db.update(PartTable)
        .set({ data: storedData as typeof PartTable.$inferInsert.data })
        .where(eq(PartTable.id, partRow.id))
        .run()
    }
    return { status: "settled", info, disposition: "continue" }
  }
  const tools = db.select({ request: ToolPartRequestTable.data, outcome: ToolPartOutcomeTable.data }).from(ToolPartRequestTable)
    .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
    .where(eq(ToolPartRequestTable.message_id, info.id)).all()
  if (tools.some((tool) => !tool.outcome)) return { status: "waiting", info, disposition: "continue" }
  let disposition: ToolResultDisposition = "continue"
  let handoff: Extract<ReturnType<typeof toolResultControl>, { kind: "handoff_drain" }> | undefined
  for (const { outcome } of tools) {
    if (outcome?.outcome !== "completed") continue
    const control = toolResultControl(outcome.metadata)
    if (control?.kind === "handoff_drain") {
      if (handoff && (handoff.request_id !== control.request_id || handoff.dispatch_lineage_id !== control.dispatch_lineage_id)) {
        throw new HostProcessingFaultError("Conflicting coordination handoff tool results in one assistant turn")
      }
      handoff = control
    }
    const next = toolResultDisposition(control)
    if (next === "park" || (next === "handoff" && disposition === "continue")) disposition = next
  }
  const now = turn?.completedAt ?? cancelled?.completedAt ?? Date.now()
  const abandoned = settleAbandonedProviderActivity({
    assistantMessageID: info.id, now,
    reason: turn?.interruption.message ?? `Previous Prompt owner ended before Provider activity for Message ${info.id} completed`,
  })
  if (abandoned.length > 0) {
    log.warn("settled Provider activity abandoned by a previous process", {
      sessionID: info.sessionID, messageID: info.id, requestIDs: abandoned,
    })
  }
  const providerOutcomes = db
    .select({ data: ProviderActivityOutcomeTable.data })
    .from(ProviderActivityRequestTable)
    .innerJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
    .where(eq(ProviderActivityRequestTable.assistant_message_id, info.id))
    .all()
  const providerFailure = providerOutcomes.find(({ data }) => data.outcome !== "done")
  // When settling under an accepted operator cancellation, retain the abandoned
  // provider activity diagnostic row without letting synthetic crash interruption
  // override the accepted abort verdict. Genuine prior non-interruption provider
  // failures still stand.
  const effectiveProviderFailure = cancelled
    ? providerOutcomes.find(
        ({ data }) => data.outcome !== "done" && data.error?.name !== "ProcessExecutionInterruptedError",
      )
    : providerFailure
  const allProviderActivitiesDone =
    abandoned.length === 0 && providerOutcomes.length > 0 && providerFailure === undefined
  const interruptionPhase = allProviderActivitiesDone
    ? ("post_provider_finalization" as const)
    : ("provider_stream" as const)
  if (effectiveProviderFailure && !info.error) {
    const failureName = effectiveProviderFailure.data.error?.name ?? "ProcessExecutionInterruptedError"
    const failureMessage =
      effectiveProviderFailure.data.error?.message ?? `Provider activity ${effectiveProviderFailure.data.outcome}`
    if (failureName === "ProcessExecutionInterruptedError") {
      info.error = new Message.ProcessExecutionInterruptedError({
        message: failureMessage,
        phase: "provider_stream",
      }).toObject()
    } else {
      const error = new Error(failureMessage)
      error.name = failureName
      info.error = Message.fromError(error, { providerID: info.providerID })
    }
  }
  const openTimedParts = db
    .select({ id: PartTable.id, data: PartTable.data })
    .from(PartTable)
    .where(eq(PartTable.message_id, info.id))
    .all()
  const coordinationSettled = tools.some(({ request, outcome }) =>
    request.tool === "respond_agent_coordination" &&
    (outcome?.outcome === "completed" ||
      (outcome?.outcome === "failed" && outcome.failure.kind === "agent-coordination-action-superseded")),
  )
  if (cancelled) {
    if (!info.error) {
      info.error = new Message.AbortedError({
        message: cancelled.reason,
        ...(cancelled.cancellation ? { cancellation: cancelled.cancellation } : {}),
      }).toObject()
    }
    disposition = "park"
  }
  const abortedToolOutcome = tools.find(
    ({ outcome }) =>
      outcome?.outcome === "failed" &&
      outcome.failure.kind === "MessageAbortedError" &&
      outcome.failure.name === "MessageAbortedError",
  )?.outcome
  if (!info.error && abortedToolOutcome?.outcome === "failed") {
    info.error = new Message.AbortedError({
      message: abortedToolOutcome.failure.message,
    }).toObject()
    disposition = "park"
  }
  if (!info.error && turn && !coordinationSettled && disposition === "continue") {
    const interruption = new Message.ProcessExecutionInterruptedError(
      {
        message:
          interruptionPhase === "post_provider_finalization"
            ? `${turn.interruption.message} (provider step already completed; finalization interrupted)`
            : turn.interruption.message,
        phase: interruptionPhase,
      },
      { cause: turn.interruption },
    )
    info.error = interruption.toObject()
  }
  for (const partRow of openTimedParts) {
    if (partRow.data.type !== "text" && partRow.data.type !== "reasoning") continue
    const existingTime = partRow.data.time
    if (!existingTime || existingTime.start === undefined || existingTime.end !== undefined) continue
    const closed = Message.Part.parse({
      ...partRow.data,
      id: partRow.id,
      sessionID: info.sessionID,
      messageID: info.id,
      time: { ...existingTime, end: Math.max(existingTime.start, now) },
    })
    updatePartRow(closed, { publish: true, allowAcceptedActivitySettlement: true }, db)
  }
  info.finish = info.error ? "error" : "tool-calls"
  info.time.completed = now
  const completed = upsertMessageRow(info, {
    publishCreated: false, publishUpdated: true, interruption: turn?.interruption,
  }) as Message.Assistant
  return { status: "completed", info: completed, disposition }
}

/**
 * Commit the prepared input context, assistant, accepted delivery batch
 * and synchronous owner callback together. No I/O in the callback.
 */
export async function beginAssistantReplyWithCommit<Result>(
  raw: z.input<typeof Message.Assistant>,
  commit: (db: Database.TxOrDb, inputs: readonly Message.User[]) => SyncResult<Result>,
  inputContext?: readonly Message.TextPart[],
) {
  const msg = Message.Assistant.parse(raw)
  const acceptedInputMessageIDs = msg.acceptedInputMessageIDs
  if (!acceptedInputMessageIDs) {
    throw new Error(`New assistant Message ${msg.id} is missing its accepted input Message identities`)
  }
  return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true, inputContext }, (db, inputs) =>
    assertSynchronousResult(commit(db, inputs), "Session.beginAssistantReplyWithCommit"),
  )
}

/** Persist one assistant Turn and consume its accepted delivery batch atomically. */
export const beginAssistantReply = fn(Message.Assistant, async (msg) =>
  beginAssistantReplyWithCommit(msg, () => undefined),
)

const CompactionControlAttempt = z.object({
  target: z.literal("session_control"),
  targetID: z.string(),
  ownerOccurrenceID: z.string(),
  leaseID: z.string(),
  signal: z.instanceof(AbortSignal).optional(),
})
export type CompactionControlAttempt = z.infer<typeof CompactionControlAttempt>

function assertCompactionAttempt(db: Database.TxOrDb, info: Message.Assistant, attempt?: CompactionControlAttempt) {
  if (!attempt) return
  assertControlLeaseInTransaction(db, { ...attempt, now: Date.now() })
  const control = SessionControl.get(attempt.targetID)
  if (control?.sessionID !== info.sessionID || control.status !== "pending" ||
      control.kind === "wake_reason" || control.payload.source_user_message_id !== info.parentID) {
    throw new ControlLeaseFenceLostError(`Compaction control ${attempt.targetID} no longer owns input ${info.parentID}`)
  }
  SessionPromptOwner.requireGenerationInTransaction(db, info.sessionID, attempt.ownerOccurrenceID)
  return control
}

export function writeCompactionPreparation(raw: Message.Assistant, attempt?: CompactionControlAttempt) {
  const info = Message.Assistant.parse(raw)
  return withMutationTransaction(db => {
    assertCompactionAttempt(db, info, attempt)
    return upsertMessageRow(info, { publishCreated: true, publishUpdated: true }) as Message.Assistant
  })
}

const PublishCompactionCheckpointInput = z.object({
  controlAttempt: CompactionControlAttempt.optional(),
  info: Message.Assistant,
  part: Message.CompactionPart,
})

export function writeCheckpoint(
  db: Database.TxOrDb,
  input: z.infer<typeof PublishCompactionCheckpointInput>,
  publish: boolean,
  options?: {
    snapshot?: boolean
    copiedPartTime?: number
  },
) {
  if (input.info.time.completed === undefined || !CompactionHandoff.isValidSummaryMessage(input.info)) {
    throw new Error(`Compaction checkpoint assistant ${input.info.id} must be a valid completed summary`)
  }
  if (input.part.sessionID !== input.info.sessionID || input.part.messageID !== input.info.id) {
    throw new Error(`Compaction checkpoint ${input.info.id} marker does not belong to its summary assistant`)
  }
  input.controlAttempt?.signal?.throwIfAborted()
  const control = assertCompactionAttempt(db, input.info, input.controlAttempt)
  const parent = db
    .select({ data: MessageTable.data })
    .from(MessageTable)
    .where(and(eq(MessageTable.id, input.info.parentID), eq(MessageTable.session_id, input.info.sessionID)))
    .get()
  if (!parent || parent.data.role !== "user") {
    throw new Error(`Compaction checkpoint ${input.info.id} parent must be a user message`)
  }
  const existingCheckpoint = db
    .select({ id: PartTable.id })
    .from(PartTable)
    .where(
      and(
        eq(PartTable.message_id, input.info.id),
        sql`json_extract(${PartTable.data}, '$.type') = 'compaction'`,
      ),
    )
    .get()
  if (existingCheckpoint && existingCheckpoint.id !== input.part.id) {
    throw new Error(`Compaction checkpoint assistant ${input.info.id} already owns checkpoint ${existingCheckpoint.id}`)
  }
  const continuationParts = MessageStore.getInTransaction(db, {
    sessionID: input.info.sessionID, messageID: input.info.id,
  }).parts
  const continuation = Message.compactionContinuationTextParts(continuationParts)
    .map((item) => item.text)
    .join("\n\n")
  if (!continuation.trim()) {
    throw new Error(`Compaction checkpoint assistant ${input.info.id} must contain final-step visible text`)
  }
  const coverage = input.part.covered_parts ?? []
  const sources = MessageStore.matching({
    sessionID: input.info.sessionID,
    messageIDs: coverage.map(entry => entry.messageID),
    partIDs: coverage.flatMap(entry => entry.parts.map(part => part.partID)),
  })
  const byID = new Map(sources.map(source => [source.info.id, source]))
  for (const entry of coverage) CompactionCoverage.assertSource(entry, byID.get(entry.messageID))
  const info = upsertMessageRow(input.info, {
    publishCreated: false,
    publishUpdated: publish,
    preserveCreated: options?.snapshot || options?.copiedPartTime !== undefined,
    snapshot: options?.snapshot,
  })
  const part = updatePartRow(
    input.part,
    {
      publish,
      completedCompactionCheckpoint: true,
      snapshot: options?.snapshot,
      copiedPartTime: options?.copiedPartTime,
    },
    db,
  ).outputPart as Message.CompactionPart
  const rewind = control?.payload.rewind_event_id
  if (typeof rewind === "string") clearAdmittedRewindInTransaction(db, input.info.sessionID, rewind)
  return { info, part }
}

export const publishCompactionCheckpoint = fn(PublishCompactionCheckpointInput, async (input) => {
  const { info, part } = withMutationTransaction(db => writeCheckpoint(db, input, true))
  // Refresh window-scoped context. The admitted calendar spans all windows.
  SystemPrompt.clearSession(input.info.sessionID)
  return { info, part }
})

/**
 * Write a message row to the database without publishing a Bus event.
 * Use this when the message needs to exist in the DB (e.g. as an FK target
 * for parts) but the notification should be deferred until the message is
 * fully assembled. Follow up with `updateMessage` to publish the event.
 */
export const saveMessage = fn(Message.Info, async (msg) => {
  return upsertMessageRow(msg, { publishCreated: false, publishUpdated: false })
})
