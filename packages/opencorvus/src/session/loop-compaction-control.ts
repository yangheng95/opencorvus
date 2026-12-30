import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { isExecutionCancellationError } from "./prompt/cancellation"
import type { Session } from "."
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { SessionCompaction } from "./compaction"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionControl } from "./control"
import { compactionControlKinds } from "./session.sql"
import { SessionEventLog } from "./event-log"
import { type ControlLeaseAcquisition, releaseControlLeaseOnErrorPath, renewControlLease } from "@/engine/control-lease"
import { Database } from "@/storage/db"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { clearAdmittedRewindInTransaction } from "@/engine/rewind"
import { DeclarativeHooks } from "@/hooks"
import { Provider } from "@/provider/provider"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import {
  compactionMaterial as compactionMaterialImpl,
  completedCompactionForSource as completedCompactionForSourceImpl,
} from "@/runtime/agent-loop"
import { terminalizeRecoveredIncompleteAssistant as terminalizeRecoveredIncompleteAssistantImpl } from "./interrupted-assistant-recovery"

export const actionableControlKinds: readonly SessionControl.Kind[] = compactionControlKinds

export const CompactionCancelledError = NamedError.create(
  "CompactionCancelledError",
  z.object({
    sessionID: z.string(),
    controlID: z.string().optional(),
    message: z.string(),
    source: z.string().optional(),
    requestID: z.string().optional(),
  }),
)

export function findCompactionCancelledError(
  error: unknown,
  fallback?: { sessionID: string; controlID?: string },
): InstanceType<typeof CompactionCancelledError> | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    if (CompactionCancelledError.isInstance(current)) {
      const nextSessionID = current.data.sessionID || fallback?.sessionID || ""
      const nextControlID = current.data.controlID ?? fallback?.controlID
      if (nextSessionID !== current.data.sessionID || nextControlID !== current.data.controlID) {
        return new CompactionCancelledError(
          {
            ...current.data,
            sessionID: nextSessionID,
            ...(nextControlID ? { controlID: nextControlID } : {}),
          },
          { cause: current },
        )
      }
      return current
    }
    if (isExecutionCancellationError(current)) {
      return new CompactionCancelledError(
        {
          sessionID: current.sessionID || fallback?.sessionID || "",
          ...(fallback?.controlID ? { controlID: fallback.controlID } : {}),
          message: current.origin.reason || current.message || "Compaction cancelled",
          source: current.origin.source,
          ...(current.origin.requestID ? { requestID: current.origin.requestID } : {}),
        },
        { cause: current },
      )
    }
    if (Message.AbortedError.isInstance(current)) {
      return new CompactionCancelledError(
        {
          sessionID: fallback?.sessionID ?? "",
          ...(fallback?.controlID ? { controlID: fallback.controlID } : {}),
          message: current.data.message || "Compaction cancelled",
        },
        { cause: current },
      )
    }
    if (typeof current === "object") {
      const record = current as { name?: unknown; data?: { message?: unknown }; cause?: unknown }
      if (record.name === "MessageAbortedError" && typeof record.data?.message === "string") {
        return new CompactionCancelledError(
          {
            sessionID: fallback?.sessionID ?? "",
            ...(fallback?.controlID ? { controlID: fallback.controlID } : {}),
            message: record.data.message,
          },
          { cause: current },
        )
      }
      current = record.cause
      continue
    }
    break
  }
  return undefined
}

function compactionControlErrorText(error: unknown): string {
  if (error && typeof error === "object") {
    const value = error as { name?: unknown; data?: { message?: unknown } }
    if (typeof value.name === "string" && typeof value.data?.message === "string") {
      return `${value.name}: ${value.data.message}`
    }
  }
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

type CompactionFailurePayload = NonNullable<Parameters<typeof SessionControl.fail>[0]["payload"]>

export function compactionControlFailurePayload(
  error: unknown,
  fallback?: { sessionID: string; controlID?: string },
): CompactionFailurePayload | undefined {
  if (SessionCompaction.EmptySessionCompactionError.isInstance(error)) {
    return { error_name: error.name, error_reason: "empty_session", error_message: error.data.message }
  }
  const cancelled = findCompactionCancelledError(error, fallback)
  if (cancelled) {
    return {
      error_name: CompactionCancelledError.name,
      error_reason: "cancelled",
      error_message: cancelled.data.message,
      error_data: cancelled.data as CompactionFailurePayload[string],
    }
  }
  const canonical =
    error && typeof error === "object" && "name" in error && "data" in error
      ? Message.Assistant.shape.error.unwrap().safeParse({
          name: (error as { name: unknown }).name,
          data: (error as { data: unknown }).data,
        })
      : undefined
  if (canonical?.success) {
    const { name, data } = canonical.data
    if (name === "CompactionSummaryInvalidError") {
      return {
        error_name: name,
        error_reason: data.reason,
        error_message: data.message,
        error_data: data as CompactionFailurePayload[string],
      }
    }
    if (name === "CompactionContinuationMissingError" || name === "APIError" || name === "ContextOverflowError") {
      return {
        error_name: name,
        error_message: data.message,
        error_data: data as CompactionFailurePayload[string],
      }
    }
  }
  if (Message.CompactionSummaryInvalidError.isInstance(error)) {
    return {
      error_name: "CompactionSummaryInvalidError",
      error_reason: error.data.reason,
      error_message: error.data.message,
      error_data: error.data as CompactionFailurePayload[string],
    }
  }
  if (Provider.ModelNotFoundError.isInstance(error)) {
    return {
      error_name: Provider.ModelNotFoundError.name,
      error_message: `Model not found: ${error.data.providerID}/${error.data.modelID}`,
      error_data: error.data as CompactionFailurePayload[string],
    }
  }
  if (ConfigCandidateValidationError.isInstance(error)) {
    return {
      error_name: ConfigCandidateValidationError.name,
      error_message: error.data.message,
      error_data: error.data as CompactionFailurePayload[string],
    }
  }
  if (error instanceof DeclarativeHooks.DeclarativeHookBlockedError) {
    const sanitized = error.toObject()
    return {
      error_name: sanitized.name,
      error_reason: sanitized.data.causeClass,
      error_message: sanitized.data.message,
      error_data: sanitized.data as CompactionFailurePayload[string],
    }
  }
  if (MissingModelConfigError.isInstance(error)) {
    return {
      error_name: MissingModelConfigError.name,
      error_message: error.data.message,
      error_data: error.data as CompactionFailurePayload[string],
    }
  }
  return undefined
}

export function isCompactionNotSmallerError(error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    if (Message.CompactionSummaryInvalidError.isInstance(current) && current.data.reason === "not_smaller") {
      return true
    }
    if (typeof current === "object") {
      const record = current as {
        name?: unknown
        errorName?: unknown
        errorReason?: unknown
        data?: { reason?: unknown }
        cause?: unknown
      }
      if (record.name === "CompactionSummaryInvalidError" && record.data?.reason === "not_smaller") {
        return true
      }
      if (record.errorName === "CompactionSummaryInvalidError" && record.errorReason === "not_smaller") {
        return true
      }
      current = record.cause
      continue
    }
    break
  }
  return false
}

export function isPersistedCompactionNotSmaller(payload: Record<string, unknown> | undefined): boolean {
  if (!payload) return false
  if (payload.outcome === "not_smaller") return true
  if (payload.error_name === "CompactionNotSmallerError") return true
  if (payload.error_name !== "CompactionSummaryInvalidError") return false
  if (payload.error_reason === "not_smaller") return true
  const data = payload.error_data
  return Boolean(data && typeof data === "object" && (data as { reason?: unknown }).reason === "not_smaller")
}

function compactionControlSettlementConflict(input: {
  control: SessionControl.Record
  intendedStatus: "consumed" | "failed"
  cause?: unknown
}): Error {
  return new Error(
    `Compaction control ${input.control.id} was no longer pending while settling ${input.intendedStatus}.`,
    input.cause === undefined ? undefined : { cause: input.cause },
  )
}

export async function executeCompactionControl(
  input: {
    control: SessionControl.Record
    sessionID: string
    ownerGeneration: string
    run: (leaseSignal: AbortSignal, controlAttempt: Session.CompactionControlAttempt) => Promise<SessionCompaction.ProcessResult>
  },
  acquireLease: (controlID: string, owner: string, duration: number) => ControlLeaseAcquisition,
): Promise<"continue" | "stop" | { status: "leased"; expiresAt: number }> {
  // A control attempt has its own lease ID. Its physical owner is this Prompt generation.
  const ownerOccurrenceID = input.ownerGeneration
  const ownerSignal = SessionPromptState.promptOwner(input.sessionID)
  const leaseMilliseconds = 120_000
  const acquired = acquireLease(input.control.id, ownerOccurrenceID, leaseMilliseconds)
  if (!acquired.acquired) return { status: "leased", expiresAt: acquired.lease.expires_at }
  const attempt = {
    target: "session_control" as const, targetID: input.control.id, leaseID: acquired.lease.id, ownerOccurrenceID,
  }
  const leaseAbort = new AbortController()
  const heartbeat = setInterval(() => {
    try {
      renewControlLease({ ...attempt, leaseMilliseconds })
    } catch (error) {
      leaseAbort.abort(error)
    }
  }, 30_000)
  heartbeat.unref?.()
  let result: SessionCompaction.ProcessResult | { status: "failed"; error: unknown }
  try {
    const unfinished = await MessageStore.byIDs({
      sessionID: input.sessionID,
      messageIDs: SessionPromptOwner.unfinishedAssistantMessageIDs(input.sessionID),
      partIDs: [],
    })
    const abandoned = unfinished.flatMap((message) =>
      message.info.role === "assistant" &&
      message.info.author === "compaction" &&
      message.info.parentID === input.control.payload.source_user_message_id &&
      message.info.time.completed === undefined
        ? [{ messageID: message.info.id, completedAt: Math.max(Date.now(), message.info.time.created + 1) }]
        : [],
    )
    if (abandoned.length > 0) {
      await terminalizeRecoveredIncompleteAssistant(input.sessionID, leaseAbort.signal, abandoned)
    }
    result = await input.run(leaseAbort.signal, attempt)
    if (result.status === "completed" && !result.publishedByAttempt) ownerSignal?.throwIfAborted()
  } catch (error) {
    result = { status: "failed", error }
  } finally {
    clearInterval(heartbeat)
  }

  let settled: SessionControl.Record | undefined
  try {
    leaseAbort.signal.throwIfAborted()
    const target = {
      id: input.control.id, sessionID: input.sessionID,
      lease: { leaseID: attempt.leaseID, ownerOccurrenceID },
    }
    settled = result.status === "failed"
      ? SessionControl.fail({
          ...target,
          error: compactionControlErrorText(result.error),
          payload: compactionControlFailurePayload(result.error, {
            sessionID: input.sessionID,
            controlID: input.control.id,
          }),
        })
      : result.status === "no_reduction"
        ? SessionControl.consume({
            ...target,
            payload: {
              ...input.control.payload,
              result_summary_message_id: result.summaryMessageID,
              outcome: "not_smaller",
              source_tokens: result.sourceTokens,
              summary_tokens: result.summaryTokens,
            },
          })
        : consumeCheckpoint(target, input.control, result)
  } catch (error) {
    // The terminal write and its handback rolled back together. Retire only this attempt.
    const handback = releaseControlLeaseOnErrorPath({ ...attempt, now: Date.now() })
    const errors = result.status === "failed" && !leaseAbort.signal.aborted ? [result.error, error] : [error]
    if ("error" in handback) errors.push(handback.error)
    if (errors.length > 1) throw new AggregateError(errors, "Compaction control settlement failed", { cause: errors[0] })
    throw error
  }
  if (!settled) {
    throw compactionControlSettlementConflict({
      control: input.control,
      intendedStatus: result.status === "failed" ? "failed" : "consumed",
      cause: result.status === "failed" ? result.error : undefined,
    })
  }
  if (result.status === "failed") {
    // Manual summary failures are durable terminal control outcomes settled by
    // control ID in deliverSummary so concurrent summary controls and later
    // ordinary turns in the same prompt generation are never cross-rejected or orphaned.
    if (input.control.kind === "manual_summarize" && !isExecutionCancellationError(result.error)) {
      return "stop"
    }
    throw result.error
  }
  return result.disposition
}

function consumeCheckpoint(
  target: { id: string; sessionID: string; lease: { leaseID: string; ownerOccurrenceID: string } },
  control: SessionControl.Record,
  result: SessionCompaction.ProcessSuccess,
) {
  const consume = () => SessionControl.consume({
    ...target, payload: { ...control.payload, result_summary_message_id: result.summaryMessageID },
  })
  // A newly published checkpoint already committed its rewind change. Reuse
  // has no publication write, so the leased receipt is its success boundary.
  const rewind = control.payload.rewind_event_id
  if (result.publishedByAttempt || typeof rewind !== "string") return consume()
  return Database.immediateTransaction(db => {
    const receipt = consume()
    if (!receipt) return
    SessionPromptOwner.requireGenerationInTransaction(db, target.sessionID, target.lease.ownerOccurrenceID)
    const summary = MessageStore.getInTransaction(db, { sessionID: target.sessionID, messageID: result.summaryMessageID })
    assertControlCheckpoint(control, summary)
    clearAdmittedRewindInTransaction(db, target.sessionID, rewind)
    return receipt
  })
}

export const completedCompactionForSource = completedCompactionForSourceImpl
export const compactionMaterial = compactionMaterialImpl

export const terminalizeRecoveredIncompleteAssistant = terminalizeRecoveredIncompleteAssistantImpl

export function summaryControlFailure(control: SessionControl.Record) {
  const { error_name, error_reason, error_message, error_data } = control.payload
  if (error_name === SessionCompaction.EmptySessionCompactionError.name &&
      error_reason === "empty_session" && typeof error_message === "string") {
    return new SessionCompaction.EmptySessionCompactionError({ sessionID: control.sessionID, message: error_message })
  }
  if (error_name === CompactionCancelledError.name) {
    const parsed = CompactionCancelledError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) {
      return new CompactionCancelledError({
        ...parsed.data,
        sessionID: parsed.data.sessionID || control.sessionID,
        controlID: parsed.data.controlID ?? control.id,
      })
    }
    return new CompactionCancelledError({
      sessionID: control.sessionID,
      controlID: control.id,
      message: typeof error_message === "string" ? error_message : "Compaction cancelled",
    })
  }
  if (error_name === Message.CompactionSummaryInvalidError.name) {
    const parsed = Message.CompactionSummaryInvalidError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new Message.CompactionSummaryInvalidError(parsed.data)
  }
  if (error_name === Message.CompactionContinuationMissingError.name) {
    const parsed = Message.CompactionContinuationMissingError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new Message.CompactionContinuationMissingError(parsed.data)
  }
  if (error_name === Message.APIError.name) {
    const parsed = Message.APIError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new Message.APIError(parsed.data)
  }
  if (error_name === Message.ContextOverflowError.name) {
    const parsed = Message.ContextOverflowError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new Message.ContextOverflowError(parsed.data)
  }
  if (error_name === Provider.ModelNotFoundError.name) {
    const parsed = Provider.ModelNotFoundError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new Provider.ModelNotFoundError(parsed.data)
  }
  if (error_name === ConfigCandidateValidationError.name) {
    const parsed = ConfigCandidateValidationError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new ConfigCandidateValidationError(parsed.data)
  }
  if (error_name === "DeclarativeHookBlockedError") {
    const data = error_data && typeof error_data === "object" ? (error_data as Record<string, unknown>) : undefined
    const event = typeof data?.event === "string" ? data.event : "PreCompact"
    const causeClass =
      data?.causeClass === "configuration" ||
      data?.causeClass === "policy" ||
      data?.causeClass === "command" ||
      data?.causeClass === "http" ||
      data?.causeClass === "timeout"
        ? data.causeClass
        : "policy"
    const httpStatus = typeof data?.httpStatus === "number" ? data.httpStatus : undefined
    const message = typeof data?.message === "string" ? data.message : "Request blocked by a declarative hook."
    return new DeclarativeHooks.DeclarativeHookBlockedError(event as never, "declarative", message, causeClass, httpStatus)
  }
  if (error_name === MissingModelConfigError.name) {
    const parsed = MissingModelConfigError.Schema.shape.data.safeParse(error_data)
    if (parsed.success) return new MissingModelConfigError(parsed.data)
  }
  const detail = typeof control.payload.error === "string" ? `: ${control.payload.error}` : ""
  const error = new Error(`Session ${control.sessionID} summary control ${control.id} failed${detail}`) as Error & {
    errorName?: string
    errorReason?: string
  }
  error.name = "SessionPromptSummaryControlError"
  if (typeof control.payload.error_name === "string") error.errorName = control.payload.error_name
  if (typeof control.payload.error_reason === "string") error.errorReason = control.payload.error_reason
  return error
}

export type SummaryTarget = {
  sessionID: string
  sourceMessageID: string
  controlID: string
}

export function summaryControl(input: SummaryTarget) {
  const control = SessionControl.get(input.controlID)
  if (!control || control.sessionID !== input.sessionID) {
    throw new Error(`Session ${input.sessionID} summary control ${input.controlID} is missing`)
  }
  if (
    !actionableControlKinds.includes(control.kind) ||
    control.payload.source_user_message_id !== input.sourceMessageID
  ) {
    throw new Error(
      `Session ${input.sessionID} summary control ${input.controlID} does not belong to source ${input.sourceMessageID}`,
    )
  }
  return control
}

export async function settledSummaryForControl(input: SummaryTarget, control = summaryControl(input)): Promise<Message.WithParts | undefined> {
  if (control.status === "pending") return undefined
  if (control.status === "failed") throw summaryControlFailure(control)
  const summaryMessageID = control.payload.result_summary_message_id
  if (typeof summaryMessageID !== "string") {
    throw new Error(`Session ${input.sessionID} summary control ${input.controlID} has no durable result binding`)
  }
  const summary = await MessageStore.get({ sessionID: input.sessionID, messageID: summaryMessageID })
  assertControlCheckpoint(control, summary)
  return summary
}

function assertControlCheckpoint(control: SessionControl.Record, summary: Message.WithParts) {
  if (control.payload.outcome === "not_smaller") {
    if (
      summary.info.role !== "assistant" ||
      summary.info.sessionID !== control.sessionID ||
      summary.info.parentID !== control.payload.source_user_message_id ||
      summary.info.summary === true ||
      summary.info.error !== undefined
    ) {
      throw new Error(
        `Session ${control.sessionID} summary control ${control.id} result ${summary.info.id} is not its valid no-reduction attempt`,
      )
    }
    return
  }
  if (
    summary.info.role !== "assistant" ||
    summary.info.sessionID !== control.sessionID ||
    summary.info.parentID !== control.payload.source_user_message_id ||
    !CompactionHandoff.isCheckpoint(summary)
  ) {
    throw new Error(
      `Session ${control.sessionID} summary control ${control.id} result ${summary.info.id} is not its valid summary`,
    )
  }
}

export function completedCompactionControlDisposition(input: {
  control: SessionControl.Record
  summary: Message.WithParts
  messages: Message.WithParts[]
}): "compact" | "reuse" {
  const material = compactionMaterial(input.messages, input.summary)
  if (material === "new") return "compact"
  const marker = input.summary.parts.find(
    (part): part is Message.CompactionPart => part.type === "compaction",
  )
  const requestedFocus =
    typeof input.control.payload.focus === "string" ? input.control.payload.focus.trim() || undefined : undefined
  const existingFocus = typeof marker?.focus === "string" ? marker.focus.trim() || undefined : undefined
  if (requestedFocus !== undefined && requestedFocus !== existingFocus) return "compact"
  if (material === "covered") return "reuse"
  if (input.control.sessionID !== input.summary.info.sessionID || !marker) {
    throw new Error("Compaction control and checkpoint must belong to the same Session")
  }
  // Settlement appends another event under the same control ID. Compare creation
  // with publication in one snapshot, independent of later receipts.
  const { sessionID, id } = input.control
  const [control, checkpoint] = Database.readSnapshot(() => [
    SessionEventLog.list(sessionID, { kinds: ["session_control"], refID: id, limit: 1 })[0],
    SessionEventLog.list(sessionID, { kinds: ["compaction_checkpoint"], refID: marker.id, limit: 1 })[0],
  ])
  if (!control || !checkpoint) throw new Error("Compaction control and checkpoint require canonical event identities")
  return control.seq > checkpoint.seq ? "compact" : "reuse"
}
