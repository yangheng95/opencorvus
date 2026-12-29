import { readPermissionRequestFacts, PermissionLedgerIntegrityError, type PermissionRequestFacts } from "./ledger-facts"
import { Bus } from "@/bus"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { isDeepStrictEqual } from "node:util"
import { PermissionExecutionResultTable, PermissionLedgerTable, PermissionNestedOwnerTable } from "./permission.sql"
import { SessionTable } from "@/session/session.sql"
import { SessionEventLog } from "@/session/event-log"
import { assertSessionDeletionAdmissionInTransaction } from "@/session/deletion-cleanup"
import { Request, PermissionIdentityCollisionError, Decision, Event } from "./authority-contracts"
import { ledgerEventID } from "./authority-policy"


export type LedgerRow = typeof PermissionLedgerTable.$inferSelect

export function rowBase(request: Request) {
  return {
    request_id: request.id,
    project_id: request.projectID,
    session_id: request.sessionID,
    task_id: request.taskID,
    message_id: request.messageID,
    tool_call_id: request.toolCallID,
    mode: request.mode,
    policy_revision: request.policyRevision,
    provider_kind: request.providerKind,
    provider_id: request.providerID,
    provider_digest: request.providerDigest,
    tool_name: request.toolName,
    effect_class: request.effectClass,
    scope_version: request.scopeVersion,
    scope: request.scope,
    fingerprint: request.fingerprint,
    summary: request.summary,
  }
}

export function recordNestedOwnerInTransaction(
  db: Database.TxOrDb,
  request: Request,
  timeCreated: number,
): void {
  if (!request.parentToolCallID || !request.parentToolName) return
  db.insert(PermissionNestedOwnerTable)
    .values({
      request_id: request.id,
      parent_tool_call_id: request.parentToolCallID,
      parent_tool_name: request.parentToolName,
      time_created: timeCreated,
    })
    .onConflictDoNothing()
    .run()
}

export function appendEvent(
  request: Request,
  eventType: LedgerRow["event_type"],
  extra: Partial<typeof PermissionLedgerTable.$inferInsert> = {},
): LedgerRow {
  const row: typeof PermissionLedgerTable.$inferInsert = {
    id: ledgerEventID(),
    request_id: request.id,
    ...(eventType === "requested" ? rowBase(request) : {}),
    event_type: eventType,
    time_created: Date.now(),
    ...extra,
  }
  return Database.immediateTransaction((db) => {
    if (eventType === "requested") assertSessionDeletionAdmissionInTransaction(db, request.sessionID)
    const inserted = db.insert(PermissionLedgerTable).values(row).returning().get()
    if (eventType === "requested") recordNestedOwnerInTransaction(db, request, inserted.time_created)
    return inserted
  })
}

export function requestFacts(row: LedgerRow): PermissionRequestFacts {
  const facts = Database.use(db => readPermissionRequestFacts(db, row.request_id))
  if (!facts) throw new PermissionLedgerIntegrityError("request_owner_missing", row.request_id, [row.id])
  return facts
}

export function requestFromRow(row: LedgerRow): Request {
  return requestFacts(row).request
}

export function decisionFor(requestIDValue: string): LedgerRow | undefined {
  return Database.use(db => readPermissionRequestFacts(db, requestIDValue)?.authority)
}

export function readInvocationFacts(db: Database.TxOrDb, request: Request) {
  // The ledger reader already verifies the stored request ID against its material.
  const facts = readPermissionRequestFacts(db, request.id)
  const owner = facts?.request
  if (owner && (
    owner.projectID !== request.projectID ||
    owner.sessionID !== request.sessionID ||
    owner.messageID !== request.messageID ||
    owner.toolCallID !== request.toolCallID ||
    owner.fingerprint !== request.fingerprint
  )) throw new PermissionIdentityCollisionError(request.id, "request")
  return facts
}

export function assertAttemptIdentity(request: Request, attempt: string): void {
  const existing = Database.use((db) =>
    db.select().from(PermissionLedgerTable).where(eq(PermissionLedgerTable.attempt_id, attempt)).all(),
  )
  if (existing.some((row) => row.request_id !== request.id)) {
    throw new PermissionIdentityCollisionError(attempt, "attempt")
  }
  const storedResult = Database.use((db) =>
    db
      .select()
      .from(PermissionExecutionResultTable)
      .where(eq(PermissionExecutionResultTable.attempt_id, attempt))
      .get(),
  )
  if (!storedResult) return
  const succeeded = existing.find((row) => row.event_type === "execution_succeeded" && row.outcome_slot === attempt)
  if (!succeeded) {
    throw new PermissionIdentityCollisionError(attempt, "attempt")
  }
}

export function staleFor(requestIDValue: string): LedgerRow | undefined {
  return Database.use((db) =>
    db
      .select()
      .from(PermissionLedgerTable)
      .where(and(eq(PermissionLedgerTable.request_id, requestIDValue), eq(PermissionLedgerTable.event_type, "stale")))
      .get(),
  )
}

export function appendPermissionDecisionEventInTransaction(
  db: Database.TxOrDb,
  request: Request,
  row: typeof PermissionLedgerTable.$inferInsert,
  decision: Decision | "cancelled" | "stale",
): void {
  // Only project onto `session_event` when the owning Session exists and has
  // not recorded `session.deleted`; historical permission ledger rows outlive
  // deleted Sessions/Projects and trigger `deleted_session_event_no_insert`
  // rejects post-deletion inserts.
  const activeSession = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.id, request.sessionID),
        sql`NOT EXISTS (
          SELECT 1 FROM protocol_event
          WHERE aggregate_type = 'session'
            AND aggregate_id = ${SessionTable.id}
            AND type = 'session.deleted'
        )`,
      ),
    )
    .get()
  if (!activeSession) return
  SessionEventLog.appendInTransaction(db, {
    sessionID: request.sessionID,
    kind: "permission_decision",
    refID: request.id,
    timeCreated: row.time_created,
    payload: {
      request_id: request.id,
      ledger_event_id: row.id,
      event_type: row.event_type,
      tool: request.toolName,
      decision,
      ...(row.decision_scope ? { decision_scope: row.decision_scope } : {}),
      ...(row.actor_id ? { actor_id: row.actor_id } : {}),
      effect_class: request.effectClass,
      mode: request.mode,
      ...(row.reason ? { reason: row.reason } : {}),
    },
  })
}

export function settleDecisionInTransaction(
  db: Database.TxOrDb, request: Request,
  eventType: "allowed_once" | "grant_created" | "grant_used" | "denied" | "cancelled" | "stale",
  extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
): { settled: LedgerRow; won: boolean; decision: Decision } {
  const now = Date.now()
  const inserted = db.insert(PermissionLedgerTable).values({
    id: ledgerEventID(), request_id: request.id, event_type: eventType, time_created: now,
    ...extra, decision_slot: request.id,
  }).onConflictDoNothing({ target: PermissionLedgerTable.decision_slot }).returning().get()
  const facts = readPermissionRequestFacts(db, request.id)
  if (!facts?.authority) throw new PermissionLedgerIntegrityError("decision_slot_conflict", request.id)
  if (inserted && facts.authority.id !== inserted.id)
    throw new PermissionLedgerIntegrityError("decision_slot_conflict", request.id, [inserted.id, facts.authority.id])
  if (inserted) {
    appendPermissionDecisionEventInTransaction(db, request, inserted,
      eventType === "cancelled" || eventType === "stale" ? eventType : facts.decision)
  }
  return { settled: facts.authority, won: Boolean(inserted), decision: facts.decision }
}

export function settlePendingTerminationInTransaction(
  db: Database.TxOrDb,
  request: Request,
  status: "cancelled" | "stale",
  extra: Partial<typeof PermissionLedgerTable.$inferInsert>,
  owner: { projectID: string; directory: string },
  delivery: "automatic" | "caller" = "automatic",
) {
  const decision = settleDecisionInTransaction(db, request, status, extra)
  const publication = decision.won
    ? Bus.publishProjectOwnedInTransaction(Event.Terminated, {
        projectID: request.projectID,
        sessionID: request.sessionID,
        requestID: request.id,
        ledgerEventID: decision.settled.id,
        status,
      }, owner, delivery)
    : undefined
  return { ...decision, publication }
}

export function activeGrantRequest(db: Database.TxOrDb, grant: LedgerRow): Request | undefined {
  const facts = readPermissionRequestFacts(db, grant.request_id)
  if (facts?.authority?.id !== grant.id)
    throw new PermissionLedgerIntegrityError("grant_source_invalid", grant.request_id, [grant.id])
  if (facts.rows.some(row => row.source_event_id === grant.id &&
    (row.event_type === "revoked" || row.event_type === "expired"))) return undefined
  return facts.request
}

export function activeGrant(db: Database.TxOrDb, request: Request): LedgerRow | undefined {
  const requestGrantKey =
    request.scopeVersion === "3" && typeof request.scope.grant_key === "string" && request.scope.grant_key.length > 0
      ? request.scope.grant_key
      : undefined
  if (request.scopeVersion === "3" && !requestGrantKey) {
    return undefined
  }
  const owner = alias(PermissionLedgerTable, "owner")
  const ownerFilter =
    request.scopeVersion === "3"
      ? eq(sql<string>`json_extract(${owner.scope}, '$.grant_key')`, requestGrantKey!)
      : eq(owner.fingerprint, request.fingerprint)
  const grantRows = db
    .select({ grant: PermissionLedgerTable })
    .from(owner)
    .innerJoin(
      PermissionLedgerTable,
      and(
        eq(PermissionLedgerTable.request_id, owner.request_id),
        eq(PermissionLedgerTable.event_type, "grant_created"),
      ),
    )
    .where(
      and(
        eq(owner.event_type, "requested"),
        eq(owner.project_id, request.projectID),
        eq(owner.tool_name, request.toolName),
        eq(owner.scope_version, request.scopeVersion),
        eq(owner.provider_kind, request.providerKind),
        eq(owner.provider_id, request.providerID),
        eq(owner.provider_digest, request.providerDigest),
        eq(owner.effect_class, request.effectClass),
        ownerFilter,
      ),
    )
    .orderBy(desc(sql`${PermissionLedgerTable}.rowid`))
    .all()
  const seenGrantIDs = new Set<string>()
  const grants = grantRows
    .map((entry) => entry.grant)
    .filter((grant) => {
      if (seenGrantIDs.has(grant.id)) return false
      seenGrantIDs.add(grant.id)
      return true
    })
  return grants.find(grant => {
    const ownerReq = activeGrantRequest(db, grant)
    if (!ownerReq) return false
    if (
      ownerReq.projectID !== request.projectID ||
      ownerReq.scopeVersion !== request.scopeVersion ||
      ownerReq.providerKind !== request.providerKind ||
      ownerReq.providerID !== request.providerID ||
      ownerReq.providerDigest !== request.providerDigest ||
      ownerReq.toolName !== request.toolName ||
      ownerReq.effectClass !== request.effectClass
    ) {
      return false
    }
    const scopeMatches =
      request.scopeVersion === "3"
        ? ownerReq.scope.grant_key === requestGrantKey &&
          isDeepStrictEqual(ownerReq.scope.grant_pattern, request.scope.grant_pattern)
        : ownerReq.fingerprint === request.fingerprint && isDeepStrictEqual(ownerReq.scope, request.scope)
    return (
      scopeMatches &&
      (grant.decision_scope === "project" ||
        (grant.decision_scope === "task" && Boolean(request.taskID) && ownerReq.taskID === request.taskID))
    )
  })
}
