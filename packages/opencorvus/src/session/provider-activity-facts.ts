import { Identifier } from "@/id/id"
import type { LLMActivityEvent } from "@/llm/activity"
import { Log } from "@/util/log"
import { Database, and, eq, isNull, sql } from "@/storage/db"
import {
  MessageTable,
  ProviderActivityAttemptTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  SessionTable,
} from "./session.sql"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "@/usage/usage.sql"
import { assertTaskRootAssistantActivationFenceInTransaction } from "@/engine/task-root-fact-store"

const log = Log.create({ service: "session.provider-activity" })

/** Stamped on the outcome recovery writes for a call whose owner is gone. It
 * is the one receipt no owning process authored, so it is also the one a late
 * real receipt may legitimately contradict. */
const PROVIDER_ACTIVITY_INTERRUPTION_ERROR_NAME = "ProcessExecutionInterruptedError"

function unmeasuredRequestIDForAttempt(activityID: string, attemptOrdinal: number): string {
  return attemptOrdinal <= 1 ? activityID : `${activityID}#attempt-${attemptOrdinal}`
}

function extractAssistantDimensions(messageData: unknown) {
  const messageRecord =
    messageData && typeof messageData === "object"
      ? (messageData as { role?: unknown; providerID?: unknown; modelID?: unknown; agent?: unknown })
      : undefined
  return {
    providerID:
      messageRecord?.role === "assistant" && typeof messageRecord.providerID === "string"
        ? messageRecord.providerID
        : null,
    modelID:
      messageRecord?.role === "assistant" && typeof messageRecord.modelID === "string"
        ? messageRecord.modelID
        : null,
    agentID:
      messageRecord?.role === "assistant" && typeof messageRecord.agent === "string"
        ? messageRecord.agent
        : null,
  }
}

export function recordProviderActivityEvent(assistantMessageID: string, event: LLMActivityEvent): void {
  if (
    event.type !== "started" &&
    event.type !== "attempt" &&
    event.type !== "retry" &&
    event.type !== "terminal"
  ) {
    return
  }
  // This is a cross-process write-ahead/terminal fact writer. Reserve the
  // SQLite writer before reading the existing request or outcome so a peer
  // writer cannot turn the later insert into a deferred read-to-write
  // SQLITE_BUSY failure before Provider execution begins.
  Database.immediateTransaction((db) => {
    if (event.type === "started") {
      assertTaskRootAssistantActivationFenceInTransaction(db, {
        assistantMessageID,
        now: event.ts,
      })
      const existing = db.select().from(ProviderActivityRequestTable)
        .where(eq(ProviderActivityRequestTable.id, event.id)).get()
      const message = db.select({ sessionID: MessageTable.session_id }).from(MessageTable)
        .where(eq(MessageTable.id, assistantMessageID)).get()
      if (!message || message.sessionID !== event.sessionID) {
        throw new Error(`Provider activity ${event.id} does not belong to assistant Message ${assistantMessageID}.`)
      }
      if (existing) {
        if (existing.assistant_message_id !== assistantMessageID) {
          throw new Error(`Provider activity ${event.id} already belongs to a different assistant Message.`)
        }
        return
      }
      db.insert(ProviderActivityRequestTable).values({
        id: event.id,
        assistant_message_id: assistantMessageID,
        time_created: event.ts,
      }).run()
      db.insert(ProviderActivityAttemptTable)
        .values({
          request_id: event.id,
          attempt: 1,
          time_started: event.ts,
        })
        .onConflictDoNothing()
        .run()
      return
    }

    if (event.type === "attempt") {
      const existing = db
        .select({ assistantMessageID: ProviderActivityRequestTable.assistant_message_id })
        .from(ProviderActivityRequestTable)
        .where(eq(ProviderActivityRequestTable.id, event.id))
        .get()
      if (!existing || existing.assistantMessageID !== assistantMessageID) {
        throw new Error(`Provider activity ${event.id} attempt has no matching request.`)
      }
      const attempt = Math.max(1, Math.trunc(event.attempt))
      db.insert(ProviderActivityAttemptTable)
        .values({
          request_id: event.id,
          attempt,
          time_started: event.ts,
        })
        .onConflictDoNothing()
        .run()
      return
    }

    if (event.type === "retry") {
      const existing = db
        .select({ assistantMessageID: ProviderActivityRequestTable.assistant_message_id })
        .from(ProviderActivityRequestTable)
        .where(eq(ProviderActivityRequestTable.id, event.id))
        .get()
      if (!existing || existing.assistantMessageID !== assistantMessageID) {
        throw new Error(`Provider activity ${event.id} retry has no matching request.`)
      }
      const failedAttempt = Math.max(1, Math.trunc(event.attempt))
      db.insert(ProviderActivityAttemptTable)
        .values({
          request_id: event.id,
          attempt: failedAttempt,
          time_started: event.ts,
        })
        .onConflictDoNothing()
        .run()
      const owner = db
        .select({
          sessionID: MessageTable.session_id,
          projectID: SessionTable.project_id,
          messageData: MessageTable.data,
          measuredCount: sql<number>`(SELECT count(*) FROM ${ProviderUsageEventTable} WHERE ${ProviderUsageEventTable.provider_activity_id} = ${event.id} AND (${ProviderUsageEventTable.billing_status} != 'unknown' OR ${ProviderUsageEventTable.total_tokens} > 0))`,
        })
        .from(MessageTable)
        .leftJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
        .where(eq(MessageTable.id, assistantMessageID))
        .get()
      const measuredAttempts = Number(owner?.measuredCount ?? 0)
      if (failedAttempt <= measuredAttempts) return
      const dimensions = extractAssistantDimensions(owner?.messageData)
      db.insert(ProviderUnmeasuredAttemptTable)
        .values({
          request_id: unmeasuredRequestIDForAttempt(event.id, failedAttempt),
          occurred_at: event.ts,
          project_id: owner?.projectID ?? null,
          session_id: owner?.sessionID ?? null,
          outcome: "failed",
          provider_id: dimensions.providerID,
          model_id: dimensions.modelID,
          agent_id: dimensions.agentID,
        })
        .onConflictDoNothing()
        .run()
      return
    }

    const requestWithOutcome = db
      .select({
        assistantMessageID: ProviderActivityRequestTable.assistant_message_id,
        existingID: ProviderActivityOutcomeTable.id,
        existingData: ProviderActivityOutcomeTable.data,
        recordedAttempts: sql<number>`coalesce((SELECT max(${ProviderActivityAttemptTable.attempt}) FROM ${ProviderActivityAttemptTable} WHERE ${ProviderActivityAttemptTable.request_id} = ${ProviderActivityRequestTable.id}), 1)`,
      })
      .from(ProviderActivityRequestTable)
      .leftJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
      .where(eq(ProviderActivityRequestTable.id, event.id))
      .get()
    if (!requestWithOutcome || requestWithOutcome.assistantMessageID !== assistantMessageID) {
      throw new Error(`Provider activity ${event.id} terminal receipt has no matching request.`)
    }
    const totalAttempts = Math.max(1, event.attempts ?? 1, Number(requestWithOutcome.recordedAttempts ?? 1))
    const id = Identifier.deterministic("part", `provider-activity-outcome\0${event.id}`)
    const data = {
      outcome: event.outcome,
      attempt_count: totalAttempts,
      ...(event.cls ? { error_class: event.cls } : {}),
      ...(event.error ? { error: event.error } : {}),
    }
    if (requestWithOutcome.existingID !== null && requestWithOutcome.existingData !== null) {
      if (
        requestWithOutcome.existingID !== id ||
        JSON.stringify(requestWithOutcome.existingData) !== JSON.stringify(data)
      ) {
        // Two owning processes claiming different results is the Host bug this
        // refuses. Recovery's own verdict is not that: it is written precisely
        // because no owner was left to write one, and an activation lease can
        // expire while the call it covers is still streaming. Throwing at the
        // late receipt would fault a Turn that recovery has already
        // terminalized, so the earlier verdict simply stands and the real
        // result is reported rather than lost silently.
        if (requestWithOutcome.existingData.error?.name === PROVIDER_ACTIVITY_INTERRUPTION_ERROR_NAME) {
          log.warn("provider activity returned after recovery declared its owner gone", {
            assistantMessageID,
            requestID: event.id,
            recoveredOutcome: requestWithOutcome.existingData.outcome,
            lateOutcome: event.outcome,
            lateErrorClass: event.cls,
          })
          return
        }
        throw new Error(`Provider activity ${event.id} has conflicting terminal receipts.`)
      }
      return
    }
    db.insert(ProviderActivityOutcomeTable).values({ id, request_id: event.id, data, time_created: event.ts }).run()
    const owner = db
      .select({
        sessionID: MessageTable.session_id,
        projectID: SessionTable.project_id,
        messageData: MessageTable.data,
        measuredCount: sql<number>`(SELECT count(*) FROM ${ProviderUsageEventTable} WHERE ${ProviderUsageEventTable.provider_activity_id} = ${event.id} AND (${ProviderUsageEventTable.billing_status} != 'unknown' OR ${ProviderUsageEventTable.total_tokens} > 0))`,
      })
      .from(MessageTable)
      .leftJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
      .where(eq(MessageTable.id, assistantMessageID))
      .get()
    const measuredAttempts = Number(owner?.measuredCount ?? 0)
    // When the activity terminated with `done`, the final attempt succeeded
    // even if the provider omitted token usage (which is already recorded as an
    // unknown zero-token usage receipt rather than an interrupted failure).
    const maxInterruptedAttempts = event.outcome === "done" ? Math.max(0, totalAttempts - 1) : totalAttempts
    const unmeasuredAttempts = Math.min(maxInterruptedAttempts, Math.max(0, totalAttempts - measuredAttempts))
    if (unmeasuredAttempts === 0) return
    // Prior failed attempts were already sealed as `failed` on each retry boundary;
    // `onConflictDoNothing()` preserves their truthful cause while sealing only the
    // still-unrecorded attempt(s) with the terminal outcome.
    const unmeasuredOutcome: "aborted" | "failed" = event.outcome === "aborted" ? "aborted" : "failed"
    const dimensions = extractAssistantDimensions(owner?.messageData)
    for (let attemptIndex = 0; attemptIndex < unmeasuredAttempts; attemptIndex += 1) {
      const unmeasuredRequestID = unmeasuredRequestIDForAttempt(event.id, attemptIndex + 1)
      db.insert(ProviderUnmeasuredAttemptTable)
        .values({
          request_id: unmeasuredRequestID,
          occurred_at: event.ts,
          project_id: owner?.projectID ?? null,
          session_id: owner?.sessionID ?? null,
          outcome: unmeasuredOutcome,
          provider_id: dimensions.providerID,
          model_id: dimensions.modelID,
          agent_id: dimensions.agentID,
        })
        .onConflictDoNothing()
        .run()
    }
  })
}

/**
 * Close every provider activity a dead process abandoned on this assistant.
 *
 * A provider call is bracketed by two immutable facts: the write-ahead request
 * and its exact terminal receipt. A process killed mid-call leaves the first
 * without the second, and the Task-root settlement fence — which refuses to
 * complete an assistant while any accepted activity is unsettled — then has no
 * fact that could ever satisfy it. The assistant can never complete, every
 * later reconcile re-enters the same refusal, and the Task can never accept
 * another operator Message: one crash wedges it permanently.
 *
 * Recovery therefore writes the missing half itself. `aborted` is the truthful
 * outcome rather than a placeholder: a provider call that never returned left
 * no durable effect outside the conversation, and the assistant that owns it is
 * being terminalized as interrupted by the same act. This is the exact
 * counterpart of the pending Tool Parts that recovery already drives to
 * `error`, whose outcome facts are why tool requests were never the half that
 * wedged.
 *
 * Liveness is the caller's to establish: a request row carries no process
 * coordinate, so it cannot be re-derived here. Every caller proves it
 * independently — an expired Task-root activation lease, a recovered Mission
 * Session, or a loop entry that has just taken ownership of the Session.
 *
 * Returns the settled request IDs so the caller reports the dirty state it
 * repaired instead of swallowing it.
 */
export function settleAbandonedProviderActivity(input: {
  assistantMessageID: string
  now: number
  reason: string
}): string[] {
  const request = ProviderActivityRequestTable
  const outcome = ProviderActivityOutcomeTable
  const abandoned = Database.use(db => db
    .select({ id: request.id })
    .from(request)
    .leftJoin(outcome, eq(outcome.request_id, request.id))
    .where(and(eq(request.assistant_message_id, input.assistantMessageID), isNull(outcome.request_id)))
    .all()
    .map(row => row.id))
  for (const id of abandoned) {
    recordProviderActivityEvent(input.assistantMessageID, {
      type: "terminal",
      id,
      ts: input.now,
      outcome: "aborted",
      cls: "external_abort",
      error: { name: PROVIDER_ACTIVITY_INTERRUPTION_ERROR_NAME, message: input.reason },
    })
  }
  return abandoned
}
