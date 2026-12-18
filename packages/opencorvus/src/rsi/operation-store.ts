import {
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLease,
  renewControlLease,
  type ControlLeaseFence,
} from "@/engine/control-lease"
import { currentRuntimeOccurrenceID, currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, eq, sql } from "@/storage/db"
import { isDeepStrictEqual } from "node:util"
import { RsiOperationTable as Ops, RsiAuditLogTable, RsiEventTable } from "./rsi.sql"
import { RsiAuditLog, toAuditItem, type RecordRsiAuditInput } from "./audit-log"
import { RsiBudgetLedger, type RsiAccountingContext } from "./budget-ledger"
import { assertDeployment } from "./operator-policy"
import {
  RsiDomainError,
  domainError,
  rsiScopeKey,
  RsiOperationSchema,
  type RsiMutation,
  type RsiOperation,
} from "./types"

export type Operation = typeof Ops.$inferSelect
export type OperationContext = RsiAccountingContext & { signal: AbortSignal; op: Operation }
export type Command = RsiMutation & Record<string, unknown>
const jobs = new Map<string, { abort: AbortController; promise: Promise<void> }>()
let stopping = false

export async function withRsiLease<T>(
  kind: "daemon" | "operation" | "publish" | "recover",
  key: string,
  fn: (fence: ControlLeaseFence) => Promise<T>,
  abort = new AbortController(),
) {
  const leaseMilliseconds = kind === "operation" ? 90000 : 60000
  const claim = {
    target: kind === "daemon" ? ("automation" as const) : ("lifecycle" as const),
    targetID: "rsi:" + kind + ":" + key,
    ownerOccurrenceID: currentRuntimeOccurrenceID(),
    leaseMilliseconds,
    now: Date.now(),
  }
  const grant = acquireControlLease(claim)
  if (!grant.acquired) throw new RsiDomainError("lease_busy")
  const fence = {
    ...claim,
    leaseID: grant.lease.id,
    get now() {
      return Date.now()
    },
  }
  const timer = setInterval(() => {
    try {
      renewControlLease(fence)
      if (kind === "operation" && Database.use((db) => RsiOperationStore.row(db, key).state) === "cancelling")
        abort.abort()
    } catch (e) {
      abort.abort(e)
    }
  }, leaseMilliseconds / 3)
  try {
    return await fn(fence)
  } finally {
    clearInterval(timer)
    releaseControlLease(fence)
  }
}

export namespace RsiOperationStore {
  export function row(db: Database.TxOrDb, id: string) {
    const op = db.select().from(Ops).where(eq(Ops.id, id)).get()
    if (!op) throw new RsiDomainError("operation_not_found")
    return op
  }
  export function view(db: Database.TxOrDb, op: Operation): RsiOperation {
    const totals = RsiBudgetLedger.totals(db, { operationID: op.id })
    const event = db.get<{ audit_id: string; seq: number }>(
      sql`SELECT audit_id,seq FROM rsi_event WHERE op_id=${op.id} ORDER BY seq DESC LIMIT 1`,
    )
    return RsiOperationSchema.parse({
      operationID: op.id,
      scopeKey: op.scope_key,
      correlationID: op.correlation_id,
      state: op.state,
      phase: op.phase,
      reasonCode: op.result?.reasonCode ?? op.phase,
      candidateCommit: op.commit_sha,
      activationID: op.state === "activated" ? op.id : null,
      auditID: event?.audit_id ?? null,
      eventSeq: event?.seq ?? null,
      costMicro: totals.cost,
      pendingMicro: totals.pending,
      evidence: op.basis,
      evaluation: op.result?.evaluation ?? null,
    })
  }
  export function get(id: string) {
    return Database.use((db) => view(db, row(db, id)))
  }
  export function recent(key: string) {
    return Database.use((db) =>
      db
        .all<{
          id: string
        }>(
          sql`SELECT id FROM rsi_operation WHERE scope_key=${key} AND kind NOT IN ('import','observe') ORDER BY updated_ms DESC LIMIT 12`,
        )
        .map((x) => view(db, row(db, x.id))),
    )
  }
  export function enqueue(kind: string, request: Command, correlationID: string = crypto.randomUUID()) {
    if (stopping) throw new RsiDomainError("provider_unavailable")
    if (request.scope === "project" && !request.projectID) throw new RsiDomainError("project_identity_required")
    if (request.scope === "global" && request.projectID !== null) throw new RsiDomainError("invalid_request")
    const scope_key = rsiScopeKey(request.scope, request.projectID)
    if (request.expected.scopeKey !== scope_key) throw new RsiDomainError("invalid_request")
    return Database.immediateTransaction((db) => {
      const existing = db.get<{ id: string }>(
        sql`SELECT id FROM rsi_operation WHERE scope_key=${scope_key} AND idem=${request.idempotencyKey}`,
      )
      if (existing) {
        const prior = row(db, existing.id)
        if (prior.kind !== kind || !isDeepStrictEqual(prior.request, JSON.parse(JSON.stringify(request))))
          throw new RsiDomainError("idempotency_conflict")
        return { op: prior, created: false }
      }
      if (kind === "cancel") {
        const target = row(db, String(request.operationID))
        if (target.scope_key !== scope_key) throw new RsiDomainError("operation_not_found")
      }
      if (kind === "approve") {
        const staged = row(db, String(request.stagedOperationID))
        if (staged.scope_key !== scope_key) throw new RsiDomainError("operation_not_found")
        if (staged.state === "superseded") throw new RsiDomainError("staged_superseded")
        if (staged.state !== "staged" || staged.commit_sha !== request.candidateCommit)
          throw new RsiDomainError("generation_not_promotable")
      }
      assertDeployment(db, request.expected)
      const now = Date.now()
      const op = db
        .insert(Ops)
        .values({
          id: crypto.randomUUID(),
          scope_key,
          correlation_id: correlationID,
          idem: request.idempotencyKey,
          kind,
          request,
          state: "queued",
          phase: "queued",
          due_ms: now,
          created_ms: now,
          updated_ms: now,
        })
        .returning()
        .get()
      return { op, created: true }
    })
  }
  export function finish(
    db: Database.TxOrDb,
    op: Operation,
    state: RsiOperation["state"],
    reasonCode: string,
    options: {
      commit?: string | null
      details?: Record<string, unknown>
      audit?: Partial<RecordRsiAuditInput>
      event?: string
    } = {},
  ) {
    const now = Date.now()
    const commit = options.commit ?? op.commit_sha
    db.update(Ops)
      .set({
        state,
        phase: state,
        result: { ...op.result, reasonCode },
        commit_sha: commit,
        updated_ms: now,
        lease_id: null,
      })
      .where(eq(Ops.id, op.id))
      .run()
    const scope = op.scope_key === "global" ? "global" : "project"
    const request = op.request as Command
    const actions: Record<string, RecordRsiAuditInput["action"]> = {
      policy: "policy_update",
      approve: "generation_promote",
      rollback: "generation_rollback",
      circuit_break: "circuit_breaker_rollback",
      edit: "asset_edit",
      skill: "skill_action",
      revert: "generation_commit",
    }
    const action =
      actions[op.kind] ??
      (request.mode === "crystallize"
        ? "skill_crystallize"
        : request.mode === "prune"
          ? "ablation_prune"
          : "evolution_cycle")
    return RsiAuditLog.recordInTransaction(
      db,
      {
        scope,
        projectID: scope === "project" ? op.scope_key.slice(8) : null,
        action,
        actor: op.kind === "circuit_break" ? "circuit_breaker" : request.automatic ? "daemon" : "user",
        status:
          state === "staged"
            ? "staged"
            : state === "failed"
              ? "error"
              : state === "noop"
                ? "noop"
                : ["activated", "promoted", "done"].includes(state)
                  ? "ok"
                  : "rejected",
        commitSha: commit,
        previousCommitSha: request.expected?.commitSha,
        title: op.kind,
        summary: reasonCode,
        details: { ...options.details, state, reasonCode },
        costUsd: RsiBudgetLedger.totals(db, { operationID: op.id }).cost / 1e6,
        ...options.audit,
      },
      op.id,
      options.event ?? "audit",
    )
  }
  export function supersede(db: Database.TxOrDb, key: string) {
    for (const op of db
      .select()
      .from(Ops)
      .where(sql`state='staged' AND (${key}='global' OR scope_key=${key})`)
      .all()) {
      finish(db, op, "superseded", "staged_superseded", { event: "supersede" })
    }
  }
  export function interrupt(db: Database.TxOrDb, op: Operation, error: unknown) {
    const bill = RsiBudgetLedger.reconcile(db, op.id)
    const cancelled = op.state === "cancelling"
    const outcome = cancelled ? "cancelled" : "infra"
    db.run(
      sql`UPDATE rsi_capsule_run SET state=${outcome},ended_ms=${Date.now()} WHERE plan_id IN (SELECT id FROM rsi_evaluation_plan WHERE op_id=${op.id}) AND state IN ('queued','running')`,
    )
    db.run(
      sql`UPDATE rsi_evaluation_plan SET state=${outcome} WHERE op_id=${op.id} AND state IN ('sealed','running','draining')`,
    )
    const reason =
      bill.cost > 0 && RsiBudgetLedger.overrun(db, op.scope_key)
        ? "quote_overrun"
        : cancelled
          ? "cancelled"
          : domainError(error).code
    if (bill.open) {
      db.update(Ops)
        .set({
          state: "reconciling",
          phase: cancelled ? "cancelled" : "failed",
          result: { reasonCode: reason },
          updated_ms: Date.now(),
          lease_id: null,
        })
        .where(eq(Ops.id, op.id))
        .run()
      return
    }
    const status = reason === "quote_overrun" ? 503 : domainError(error).status
    finish(
      db,
      op,
      cancelled ? "cancelled" : status === 409 ? "conflict" : status >= 500 ? "failed" : "rejected",
      reason,
      { details: domainError(error).context },
    )
  }
  export function cancel(db: Database.TxOrDb, id: string, scopeKey: string) {
    const op = row(db, id)
    if (op.scope_key !== scopeKey) throw new RsiDomainError("operation_not_found")
    if (["queued", "running", "reconciling"].includes(op.state)) {
      db.update(Ops)
        .set({ state: "cancelling", phase: "cancel_requested", updated_ms: Date.now() })
        .where(eq(Ops.id, id))
        .run()
      if (op.state !== "running") interrupt(db, row(db, id), new Error("cancel"))
      Database.effect(() => jobs.get(id)?.abort.abort())
    }
  }
  export function start() {
    stopping = false
  }
  export async function stop() {
    stopping = true
    for (const [id, job] of jobs) {
      Database.immediateTransaction((db) => cancel(db, id, row(db, id).scope_key))
      job.abort.abort()
    }
    await Promise.allSettled([...jobs.values()].map((j) => j.promise))
  }
  export function launch(op: Operation, execute: (ctx: OperationContext) => Promise<void>) {
    const current = jobs.get(op.id)
    if (current) return current.promise
    if (stopping) throw new RsiDomainError("provider_unavailable")
    const abort = new AbortController()
    const promise = withRsiLease(
      "operation",
      op.id,
      async (operationFence) => {
        const claimed = Database.immediateTransaction((db) => {
          assertControlLeaseInTransaction(db, operationFence)
          return db
            .update(Ops)
            .set({
              state: "running",
              phase: "preparing",
              result: { ...op.result, owner: currentRuntimeProcessOccurrence() },
              attempt: sql`attempt+1`,
              lease_id: operationFence.leaseID,
              updated_ms: Date.now(),
            })
            .where(sql`id=${op.id} AND state='queued'`)
            .returning()
            .get()
        })
        if (!claimed) return
        const ctx: OperationContext = {
          op: claimed,
          operationID: op.id,
          correlationID: op.correlation_id,
          scopeKey: op.scope_key,
          operationFence,
          signal: abort.signal,
        }
        // Publish the in-process cancellation handle before any user callback can run.
        await Promise.resolve()
        try {
          await RsiBudgetLedger.run(ctx, () => execute(ctx))
          Database.immediateTransaction((db) => {
            const current = row(db, op.id)
            if (current.state === "cancelling" && current.lease_id === operationFence.leaseID) {
              assertControlLeaseInTransaction(db, operationFence)
              interrupt(db, current, abort.signal.reason)
            }
          })
        } catch (error) {
          Database.immediateTransaction((db) => {
            assertControlLeaseInTransaction(db, operationFence)
            const actual = row(db, op.id)
            if (actual.lease_id === operationFence.leaseID) interrupt(db, actual, error)
          })
        }
      },
      abort,
    ).finally(() => jobs.delete(op.id))
    jobs.set(op.id, { abort, promise })
    return promise
  }
  export function events(after: number, limit: number) {
    return Database.use((db) => {
      const min = db.get<{ seq: number | null }>(sql`SELECT min(seq) seq FROM rsi_event`)?.seq
      if (
        after &&
        ((min && after < min - 1) ||
          (!min && db.get(sql`SELECT 1 FROM sqlite_sequence WHERE name='rsi_event' AND seq>=${after}`)))
      )
        throw new RsiDomainError("event_cursor_expired")
      return db
        .select({ event: RsiEventTable, audit: RsiAuditLogTable })
        .from(RsiEventTable)
        .innerJoin(RsiAuditLogTable, eq(RsiEventTable.audit_id, RsiAuditLogTable.id))
        .where(sql`seq>${after}`)
        .orderBy(RsiEventTable.seq)
        .limit(limit)
        .all()
        .map(({ event, audit }) => ({
          seq: event.seq,
          operationID: event.op_id,
          kind: event.kind,
          audit: toAuditItem(audit),
        }))
    })
  }
}
