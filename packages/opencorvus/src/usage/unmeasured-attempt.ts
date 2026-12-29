import { Database, and, eq, like, or, sql } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import {
  ProviderUnmeasuredAttemptTable,
  ProviderUsageEventTable,
  type UnmeasuredProviderAttemptOutcome,
} from "./usage.sql"

export interface UnmeasuredAttemptRecordInput {
  activityID: string
  attemptOrdinal: number
  occurredAt: number
  outcome: UnmeasuredProviderAttemptOutcome
  projectID?: string | null
  sessionID?: string | null
  providerID?: string | null
  modelID?: string | null
  agentID?: string | null
}

/** Stable primary key for the 1-based physical attempt ordinal of an LLM activity. */
export function unmeasuredAttemptRequestID(activityID: string, attemptOrdinal: number): string {
  const ordinal = Math.max(1, Math.floor(attemptOrdinal))
  return ordinal === 1 ? activityID : `${activityID}#attempt-${ordinal}`
}

export function countActivityUnmeasuredAttemptsInTransaction(
  db: Database.TxOrDb,
  activityID: string,
): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(ProviderUnmeasuredAttemptTable)
    .where(
      or(
        eq(ProviderUnmeasuredAttemptTable.request_id, activityID),
        like(ProviderUnmeasuredAttemptTable.request_id, `${activityID}#attempt-%`),
      ),
    )
    .get()
  return Number(row?.count ?? 0)
}

export function recordUnmeasuredAttemptInTransaction(
  db: Database.TxOrDb,
  input: UnmeasuredAttemptRecordInput,
): void {
  db.insert(ProviderUnmeasuredAttemptTable)
    .values({
      request_id: unmeasuredAttemptRequestID(input.activityID, input.attemptOrdinal),
      occurred_at: input.occurredAt,
      project_id: input.projectID ?? null,
      session_id: input.sessionID ?? null,
      outcome: input.outcome,
      provider_id: input.providerID ?? null,
      model_id: input.modelID ?? null,
      agent_id: input.agentID ?? null,
    })
    .onConflictDoNothing()
    .run()
}

/**
 * Durable unmeasured-attempt recorder for helper LLM activities that do not
 * own an assistant Message row (for example, project-memory organization,
 * rollout extraction, title generation, and compaction folding).
 */
export function recordStandaloneUnmeasuredAttempt(input: UnmeasuredAttemptRecordInput): void {
  if (!Database.hasOpenConnection() || Database.unavailable()) return
  Database.immediateTransaction((db) => {
    const measuredRow = db
      .select({
        count: sql<number>`count(*)`,
      })
      .from(ProviderUsageEventTable)
      .where(
        and(
          eq(ProviderUsageEventTable.provider_activity_id, input.activityID),
          sql`(${ProviderUsageEventTable.billing_status} != 'unknown' OR ${ProviderUsageEventTable.total_tokens} > 0)`,
        ),
      )
      .get()
    const measuredCount = Number(measuredRow?.count ?? 0)
    if (Math.max(1, Math.floor(input.attemptOrdinal)) <= measuredCount) return
    let resolvedSessionID: string | null = null
    let resolvedProjectID: string | null = input.projectID ?? null
    const candidateSessionID = input.sessionID?.trim()
    if (candidateSessionID) {
      const session = db
        .select({ id: SessionTable.id, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, candidateSessionID))
        .get()
      if (session) {
        resolvedSessionID = session.id
        resolvedProjectID = resolvedProjectID ?? session.projectID ?? null
      }
    }
    recordUnmeasuredAttemptInTransaction(db, {
      ...input,
      sessionID: resolvedSessionID,
      projectID: resolvedProjectID,
    })
  })
}
