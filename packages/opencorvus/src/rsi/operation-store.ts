import { currentEvidence } from "./evidence-projection"
import {
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  ControlLeaseFenceLostError,
  releaseControlLease,
  renewControlLease,
  type ControlLeaseFence,
} from "@/engine/control-lease"
import { currentRuntimeOccurrenceID, currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, eq, sql } from "@/storage/db"
import { isDeepStrictEqual } from "node:util"
import { ProjectTable } from "@/project/project.sql"
import { liveRsiOperation, RsiOperationTable as Ops } from "./rsi.sql"
import { RsiAuditLog, type RecordRsiAuditInput } from "./audit-log"
import { RsiConversation } from "./conversation"
import { projectRsiOperation, projectRsiOperations } from "./operation-view"
import { RsiBudgetLedger, type RsiAccountingContext } from "./budget-ledger"
import { assertMutationIdentity, canonicalRsiRequest } from "./contracts/mutations"
import { daemonLimits } from "./kernel-limits"
import { EvaluationPlan, verifierRevision } from "./evaluation-plan"
import { admitWindow } from "./trace-projection"
import { assertDeployment } from "./operator-policy"
import {
  RsiDomainError,
  errorStatuses,
  type RsiErrorCode,
  domainError,
  rsiScopeKey,
  RsiOperationDetailsSchema,
  type RsiMutation,
  type RsiOperation,
} from "./types"

export type Operation = typeof Ops.$inferSelect
export type OperationContext = RsiAccountingContext & { signal: AbortSignal; op: Operation }
export type Command = RsiMutation & Record<string, unknown>
// Programmatic producers can compute scope and projectID independently.
// Admission validates the pair before deriving the persisted scope key.
type EnqueueInput = Pick<RsiMutation, keyof RsiMutation> & Record<string, unknown>
type LocalJob = { abort: AbortController; promise: Promise<void>; fence?: ControlLeaseFence }
const jobs = new Map<string, LocalJob>()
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
  }
  // Another gateway may acquire and release this target while we wait for
  // the writer. Timestamp the claim only after entering the write transaction.
  const leaseID = Database.immediateTransaction((db) => {
    try {
      const grant = acquireControlLeaseInTransaction(db, { ...claim, now: Date.now() })
      if (!grant.acquired) throw new RsiDomainError("lease_busy")
      return grant.lease.id
    } catch (error) {
      if (error instanceof ControlLeaseFenceLostError) throw new RsiDomainError("lease_busy")
      throw error
    }
  })
  const fence = {
    ...claim,
    leaseID,
    get now() {
      return Date.now()
    },
  }
  const timer = setInterval(() => {
    try {
      renewControlLease(fence)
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

function recordEvolutionRequest(db: Database.TxOrDb, op: Operation) {
  const request = op.request
  const participant = request.automatic ? "gateway" : "user"
  RsiConversation.recordInTransaction(db, {
    correlationID: op.correlation_id,
    operationID: op.id,
    scopeKey: op.scope_key,
    role: participant,
    participant,
    kind: "request",
    status: "completed",
    content: typeof request.note === "string" ? request.note : "",
    metadata: {
      automatic: Boolean(request.automatic),
      mode: request.mode ?? "evolve",
      maxTier: request.maxTier ?? 2,
      targetModules: request.targetModules ?? null,
      scope: request.scope,
    },
  })
}

// scheduleGatewayCuration admits a patrol directly in the window transaction.
// Its first claim (or cancellation before claim) owns the actual Gateway request.
function recordPatrolRequest(db: Database.TxOrDb, op: Operation) {
  if (
    op.kind === "evolve" &&
    op.request.automatic &&
    !op.request.curation &&
    !RsiConversation.hasMessages(db, op.correlation_id)
  )
    recordEvolutionRequest(db, op)
}

export namespace RsiOperationStore {
  export function row(db: Database.TxOrDb, id: string) {
    const op = db.select().from(Ops).where(eq(Ops.id, id)).get()
    if (!op) throw new RsiDomainError("operation_not_found")
    return op
  }
  export function view(db: Database.TxOrDb, op: Operation): RsiOperation {
    return projectRsiOperation(db, op)
  }
  export function get(id: string) {
    return Database.use((db) => view(db, row(db, id)))
  }
  // A replay returns the originally admitted operation. Only a direct return
  // of the target itself carries its pre-existing terminal outcome.
  export function assertMutationResult(
    op: Pick<Operation, "id" | "scope_key" | "correlation_id">,
    result: Pick<RsiOperation, "state" | "reasonCode">,
    cancellationTargetID?: string,
  ) {
    if (op.id === cancellationTargetID) return
    const refs = { operationID: op.id, scopeKey: op.scope_key, correlationID: op.correlation_id }
    if (["queued", "running", "cancelling", "reconciling"].includes(result.state))
      throw new RsiDomainError("lease_busy", refs)
    if (["failed", "rejected", "conflict"].includes(result.state) && Object.hasOwn(errorStatuses, result.reasonCode))
      throw new RsiDomainError(result.reasonCode as RsiErrorCode, refs)
  }

  export function details(id: string) {
    return Database.transaction((db) => {
      const op = view(db, row(db, id))
      const chain = sql`SELECT id FROM rsi_operation WHERE correlation_id=${op.correlationID} AND scope_key=${op.scopeKey}`
      return RsiOperationDetailsSchema.parse({
        ...op,
        plans: db.all(
          sql`SELECT id,purpose,state,json_extract(frozen,'$.modelID') modelID,json_extract(frozen,'$.apiModelID') apiModelID FROM rsi_evaluation_plan WHERE op_id IN (${chain}) ORDER BY rowid`,
        ),
        runs: db.all(sql`SELECT r.id,r.plan_id planID,r.pair_id pairID,r.arm,r.rep,r.attempt,
          CASE WHEN r.started_ms IS NULL AND r.ended_ms IS NOT NULL THEN 'not_started'
            WHEN r.state='infra' AND json_extract(r.evidence_ref,'$.reason')=${EvaluationPlan.inputUnavailable}
              THEN ${EvaluationPlan.inputUnavailable}
            ELSE r.state END state,
          m.revision_id revisionID FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id)
          JOIN rsi_evaluation_plan p ON p.id=r.plan_id WHERE p.op_id IN (${chain}) ORDER BY r.rowid`),
        charges: db.all(
          sql`SELECT r.call_id callID,r.run_id runID,coalesce(res.priced_usage_id,u.usage_id) usageID,r.state,coalesce(u.micro,res.resolved_micro) micro
              FROM rsi_budget_reservation r
              LEFT JOIN rsi_usage_link u USING(call_id)
              LEFT JOIN rsi_budget_resolution res ON res.call_id=r.call_id AND res.kind='settle_uncertain'
              WHERE r.op_id IN (${chain}) ORDER BY r.created_ms`,
        ),
        edges: db.all(sql`SELECT src,rel,dst FROM rsi_evidence_edge WHERE op_id IN (${chain})`),
        audits: db.all(
          sql`SELECT seq,audit_id id,op_id operationID FROM rsi_event WHERE op_id IN (${chain}) ORDER BY seq`,
        ),
        activations: db.all(
          sql`SELECT id,prior_id priorID,commit_sha commitSha FROM rsi_activation WHERE id IN (${chain})`,
        ),
      })
    })
  }
  export function recent(key: string) {
    return Database.use((db) => {
      const rows = db
        .select()
        .from(Ops)
        .where(
          sql`scope_key=${key} AND kind NOT IN ('import','observe') AND ${liveRsiOperation()}`,
        )
        .orderBy(sql`updated_ms DESC, id`)
        .limit(12)
        .all()
      return projectRsiOperations(db, rows)
    })
  }
  export function enqueue(
    kind: string,
    request: EnqueueInput,
    correlationID: string = crypto.randomUUID(),
    validate?: (db: Database.TxOrDb, now: number) => void,
  ) {
    if (stopping) throw new RsiDomainError("provider_unavailable")
    assertMutationIdentity(request)
    const scope_key = rsiScopeKey(request.scope, request.projectID)
    if (request.expected.scopeKey !== scope_key) throw new RsiDomainError("invalid_request")
    const identity = canonicalRsiRequest(kind, request)
    return Database.immediateTransaction((db) => {
      const existing = db.get<{ id: string }>(
        sql`SELECT id FROM rsi_operation WHERE scope_key=${scope_key} AND idem=${request.idempotencyKey}`,
      )
      if (existing) {
        const prior = row(db, existing.id)
        if (
          prior.kind !== kind ||
          !isDeepStrictEqual(canonicalRsiRequest(prior.kind, prior.request), JSON.parse(JSON.stringify(identity)))
        )
          throw new RsiDomainError("idempotency_conflict")
        return { op: prior, created: false }
      }
      const target =
        kind === "cancel"
          ? db
              .select()
              .from(Ops)
              .where(sql`${Ops.id} = ${String(request.operationID)} AND ${liveRsiOperation()}`)
              .get()
          : undefined
      if (kind === "cancel" && (!target || target.scope_key !== scope_key)) {
        throw new RsiDomainError("operation_not_found")
      }
      if (target) {
        correlationID = target.correlation_id
        if (!["queued", "running", "reconciling", "staged"].includes(target.state)) {
          assertDeployment(db, request.expected, false)
          const now = Date.now()
          // Persist the immutable terminal-target cancellation receipt so the
          // idempotency key is reserved for this exact target on future replays
          // and cannot be reused to cancel another live operation.
          const targetReason =
            typeof target.result?.reasonCode === "string" && target.result.reasonCode
              ? target.result.reasonCode
              : "cancelled"
          const op = db
            .insert(Ops)
            .values({
              id: crypto.randomUUID(),
              scope_key,
              correlation_id: correlationID,
              idem: request.idempotencyKey,
              kind,
              request: identity,
              state: "done",
              phase: "done",
              result: {
                reasonCode: targetReason,
                targetOperationID: target.id,
                targetState: target.state,
                alreadyTerminal: true,
              },
              due_ms: now,
              created_ms: now,
              updated_ms: now,
            })
            .returning()
            .get()
          return { op, created: false }
        }
      }
      if (kind === "approve") {
        const staged = row(db, String(request.stagedOperationID))
        correlationID = staged.correlation_id
        if (staged.scope_key !== scope_key) throw new RsiDomainError("operation_not_found")
        if (staged.state === "superseded") throw new RsiDomainError("staged_superseded")
        if (staged.state !== "staged" || staged.commit_sha !== request.candidateCommit)
          throw new RsiDomainError("generation_not_promotable")
      }
      assertDeployment(db, request.expected, kind === "rollback")
      const now = Date.now()
      validate?.(db, now)
      const op = db
        .insert(Ops)
        .values({
          id: crypto.randomUUID(),
          scope_key,
          correlation_id: correlationID,
          idem: request.idempotencyKey,
          kind,
          request: identity,
          state: "queued",
          phase: "queued",
          due_ms: now,
          created_ms: now,
          updated_ms: now,
        })
        .returning()
        .get()
      if (kind === "evolve" && (request.mode === "curate" || request.automatic === true))
        op.result = { window: admitWindow(db, op) }
      if (kind === "evolve") recordEvolutionRequest(db, op)
      if (target) recordPatrolRequest(db, target)
      if (kind === "approve" || (target && RsiConversation.hasMessages(db, target.correlation_id))) {
        const conversationID = target?.correlation_id ?? op.correlation_id
        RsiConversation.recordInTransaction(db, {
          correlationID: conversationID,
          operationID: op.id,
          scopeKey: op.scope_key,
          role: "user",
          participant: "user",
          kind: "request",
          status: "completed",
          metadata: target
            ? { action: target.state === "staged" ? "reject" : "cancel", targetOperationID: target.id }
            : {
                action: "approve",
                stagedOperationID: request.stagedOperationID,
                candidateCommit: request.candidateCommit,
              },
        })
        RsiConversation.notifyStateInTransaction(db, conversationID)
      }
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
        result: { ...row(db, op.id).result, reasonCode },
        commit_sha: commit,
        updated_ms: now,
        lease_id: null,
      })
      .where(eq(Ops.id, op.id))
      .run()
    const scope = op.scope_key === "global" ? "global" : "project"
    const request = op.request as Command
    const actions: Record<string, RecordRsiAuditInput["action"]> = {
      cancel: "cancel",
      policy: "policy_update",
      approve: "generation_promote",
      rollback: "generation_rollback",
      circuit_break: "circuit_breaker_rollback",
      edit: "asset_edit",
      skill: "skill_action",
      revert: "generation_commit",
      budget_resolve: "budget_resolution",
    }
    const action =
      actions[op.kind] ??
      (request.mode === "curate"
        ? "daemon_maintenance"
        : request.mode === "crystallize"
          ? "skill_crystallize"
          : request.mode === "prune"
            ? "ablation_prune"
            : "evolution_cycle")
    const costMicro = RsiBudgetLedger.totals(db, { operationID: op.id }).cost
    const status = ["failed", "cancelled", "conflict"].includes(state) ? "error" : "completed"
    recordPatrolRequest(db, op)
    RsiConversation.settleStreamingInTransaction(db, op.id, status, op.correlation_id)
    if (op.kind === "evolve" || op.kind === "approve" || RsiConversation.hasMessages(db, op.correlation_id)) {
      RsiConversation.recordInTransaction(db, {
        correlationID: op.correlation_id,
        operationID: op.id,
        scopeKey: op.scope_key,
        role: "gateway",
        participant: "gateway",
        kind: "outcome",
        status,
        metadata: {
          state,
          reasonCode,
          commitSha: commit ?? null,
          baseCommitSha: request.expected?.commitSha ?? null,
          activationID: state === "activated" ? op.id : null,
          title: options.audit?.title ?? null,
          versionNotes: options.audit?.summary ?? null,
          notesSource: options.details?.notesSource ?? null,
          hypothesis: options.details?.hypothesis ?? null,
          tier: options.details?.tier ?? null,
          changedAssets: options.details?.changedAssets ?? null,
          requestedOperationID: options.details?.requestedOperationID ?? null,
          requestedMode: options.details?.requestedMode ?? null,
          costMicro,
        },
      })
      RsiConversation.notifyStateInTransaction(db, op.correlation_id)
    }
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
        costUsd: costMicro / 1e6,
        ...options.audit,
      },
      op.id,
      options.event ?? "audit",
    )
  }
  // Run under the caller's writer transaction. A sealed review cannot switch
  // to a replacement revision, even if the family itself stays eligible.
  export function reconcileStagedReview(db: Database.TxOrDb, key: string, now: number) {
    const review = db.get<{ id: string; deadline: number }>(sql`
      SELECT o.id,min(CASE WHEN ${currentEvidence} AND r.state='eligible' AND r.scope_key=o.scope_key
        AND json_extract(p.frozen,'$.verifierRevision')=${verifierRevision} THEN r.expires_ms ELSE 0 END) deadline
      FROM rsi_operation o JOIN rsi_evaluation_plan p ON p.op_id=o.id
        AND (p.id=json_extract(o.result,'$.replayPlanID') OR p.purpose='meta')
      JOIN rsi_plan_member m ON m.plan_id=p.id
      LEFT JOIN rsi_capsule_revision r ON r.id=m.revision_id
      WHERE o.scope_key=${key} AND o.state='staged'
      GROUP BY o.id`)
    if (!review) return
    if (review.deadline > now) return review.deadline
    finish(db, row(db, review.id), "superseded", "staged_superseded", { event: "supersede" })
  }

  export function supersede(db: Database.TxOrDb, key: string, cause: "stage" | "revision") {
    // Only a committed revision changes another scope's baseline. Every project
    // depends on global, and a skill promotion also pins its source project.
    const affected =
      cause === "stage"
        ? sql`scope_key=${key}`
        : sql`(${key}='global' OR scope_key=${key} OR json_extract(request,'$.source.scopeKey')=${key})`
    for (const op of db
      .select()
      .from(Ops)
      .where(sql`state='staged' AND ${affected}`)
      .all()) {
      finish(db, op, "superseded", "staged_superseded", { event: "supersede" })
    }
  }
  function settleEvaluation(db: Database.TxOrDb, op: Operation, outcome: "cancelled" | "infra", reason: string) {
    const running = db.all<{ id: string }>(sql`
      SELECT r.id FROM rsi_capsule_run r JOIN rsi_evaluation_plan p ON p.id=r.plan_id
      WHERE p.op_id=${op.id} AND r.state='running'`)
    for (const run of running) {
      const cost = RsiBudgetLedger.totals(db, { runID: run.id }).cost
      EvaluationPlan.recordAttempt(db, run.id, { result: outcome, reason }, cost)
    }
    db.run(
      sql`UPDATE rsi_capsule_run SET state=${outcome},ended_ms=${Date.now()} WHERE plan_id IN (SELECT id FROM rsi_evaluation_plan WHERE op_id=${op.id}) AND state='queued'`,
    )
    db.run(
      sql`UPDATE rsi_evaluation_plan SET state=${outcome} WHERE op_id=${op.id} AND state IN ('sealed','running','draining')`,
    )
  }

  // Global patrols share the same slots as live, non-replay projects.
  const liveScopes = sql`SELECT p.scope_key FROM rsi_genome_pointer p LEFT JOIN project pr ON pr.id=p.project_id
    WHERE p.scope_key='global' OR (p.scope_key='project:' || pr.id AND pr.replay_run_id IS NULL)`

  export function settleUnavailableScopes(db: Database.TxOrDb, deletingProjectID?: string) {
    const target =
      deletingProjectID !== undefined
        ? sql`scope_key=${"project:" + deletingProjectID}`
        : sql`scope_key NOT IN (${liveScopes})`
    for (const op of db
      .select()
      .from(Ops)
      .where(
        sql`${target}
      AND state IN ('queued','running','cancelling','reconciling','staged')`,
      )
      .all()) {
      const reason =
        deletingProjectID !== undefined ||
        (op.scope_key !== "global" && !db.get(sql`SELECT 1 FROM project WHERE id=${op.scope_key.slice(8)}`))
          ? "project_deleted"
          : "genome_unavailable"
      // Keep sent reservations uncertain for late billing, but revoke execution immediately.
      RsiBudgetLedger.reconcile(db, op.id)
      settleEvaluation(db, op, "cancelled", reason)
      finish(db, op, "cancelled", reason, { audit: { actor: "system", action: "cancel" } })
      Database.effect(() => jobs.get(op.id)?.abort.abort())
    }
    if (deletingProjectID !== undefined) {
      const liveScopeKey = `project:${deletingProjectID}`
      const generation =
        db
          .select({ generation: ProjectTable.generation })
          .from(ProjectTable)
          .where(eq(ProjectTable.id, deletingProjectID))
          .get()?.generation ?? crypto.randomUUID()
      // Retire project-scoped RSI operations under the deleted project generation
      // and namespace their idempotency keys while keeping scope_key intact for
      // composite foreign keys and historical audit records.
      db.run(sql`UPDATE rsi_operation
        SET idem=${`retired:${generation}:`} || idem,
            result=json_set(coalesce(result,'{}'),'$.retiredProjectGeneration',${generation})
        WHERE scope_key=${liveScopeKey}
          AND ${liveRsiOperation()}`)
      db.run(sql`DELETE FROM rsi_genome_pointer WHERE scope_key=${liveScopeKey}`)
      // Keep scope_key, audit and event history across the Project foreign key cascade.
      db.run(sql`UPDATE rsi_audit_log SET project_id=NULL WHERE project_id=${deletingProjectID}`)
    }
  }

  export function interrupt(db: Database.TxOrDb, op: Operation, error: unknown) {
    const bill = RsiBudgetLedger.reconcile(db, op.id)
    const cancelled = op.state === "cancelling"
    const outcome = cancelled ? "cancelled" : "infra"
    const reason =
      bill.cost > 0 && RsiBudgetLedger.overrun(db, op.scope_key)
        ? "quote_overrun"
        : cancelled
          ? "cancelled"
          : domainError(error).code
    settleEvaluation(db, op, outcome, reason)
    if (bill.blocking) {
      RsiConversation.settleStreamingInTransaction(db, op.id, "error", op.correlation_id)
      RsiConversation.notifyStateInTransaction(db, op.correlation_id)
      db.update(Ops)
        .set({
          state: "reconciling",
          phase: cancelled ? "cancelled" : "failed",
          result: { ...op.result, reasonCode: reason },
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
    if (op.state === "staged") {
      finish(db, op, "rejected", "approval_rejected")
      return
    }
    if (["queued", "running", "reconciling"].includes(op.state)) {
      db.update(Ops)
        .set({ state: "cancelling", phase: "cancel_requested", updated_ms: Date.now() })
        .where(eq(Ops.id, id))
        .run()
      if (op.state !== "running") interrupt(db, row(db, id), new Error("cancel"))
      else RsiConversation.notifyStateInTransaction(db, op.correlation_id)
      Database.effect(() => jobs.get(id)?.abort.abort())
    }
  }
  export function start() {
    stopping = false
  }
  export async function stop() {
    stopping = true
    const failures: unknown[] = []
    for (const [id, job] of jobs) {
      try {
        Database.immediateTransaction((db) => {
          const op = row(db, id)
          if (op.state === "running" && job.fence && op.lease_id === job.fence.leaseID) {
            assertControlLeaseInTransaction(db, job.fence)
            interrupt(db, op, new RsiDomainError("operation_interrupted"))
          }
        })
      } catch (error) {
        if (!(error instanceof ControlLeaseFenceLostError)) failures.push(error)
      } finally {
        job.abort.abort()
      }
    }
    await Promise.allSettled([...jobs.values()].map((j) => j.promise))
    if (failures.length) throw new AggregateError(failures, "RSI shutdown failed")
  }
  export function automaticCapacity(db: Database.TxOrDb, includeQueued: boolean) {
    const { n } = db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_operation
      WHERE scope_key IN (${liveScopes}) AND kind='evolve' AND json_extract(request,'$.automatic')=1
      AND (state IN ('running','cancelling') OR (${includeQueued ? 1 : 0} AND state='queued' AND due_ms<=${Date.now()}))`)!
    return daemonLimits.automaticParallelism - n
  }
  export function launch(
    op: Operation,
    execute: (ctx: OperationContext) => Promise<void>,
    onReviewExpiry?: (deadline: number) => void,
  ) {
    const current = jobs.get(op.id)
    if (current) return current.promise
    if (stopping) throw new RsiDomainError("provider_unavailable")
    const abort = new AbortController()
    const job: LocalJob = { abort, promise: Promise.resolve() }
    job.promise = withRsiLease(
      "operation",
      op.id,
      async (operationFence) => {
        const claimed = Database.immediateTransaction((db) => {
          assertControlLeaseInTransaction(db, operationFence)
          // Recovery and direct automatic requests share the same cross-process limit.
          if (op.kind === "evolve" && op.request.automatic === true && automaticCapacity(db, false) <= 0)
            throw new RsiDomainError("lease_busy")
          const running = db
            .update(Ops)
            .set({
              state: "running",
              phase: "preparing",
              result: sql`json_set(coalesce(result,'{}'),'$.owner',json(${JSON.stringify(currentRuntimeProcessOccurrence())}))`,
              attempt: sql`attempt+1`,
              lease_id: operationFence.leaseID,
              updated_ms: Date.now(),
            })
            .where(sql`id=${op.id} AND state='queued'`)
            .returning()
            .get()
          if (running) {
            recordPatrolRequest(db, running)
            if (running.attempt > 1)
              RsiConversation.settleStreamingInTransaction(db, running.id, "error", running.correlation_id)
            RsiConversation.notifyStateInTransaction(db, running.correlation_id)
          }
          return running
        })
        if (!claimed) return
        job.fence = operationFence
        const ctx: OperationContext = {
          op: claimed,
          operationID: op.id,
          correlationID: op.correlation_id,
          scopeKey: op.scope_key,
          operationFence,
          signal: abort.signal,
        }
        // Other gateways share the durable operation, never this AbortController.
        // Match the engine cancellation poll ceiling. Admission is still fenced transactionally.
        const monitor = setInterval(() => {
          try {
            if (Database.use((db) => RsiBudgetLedger.executionState(db, ctx)) === "cancelling") abort.abort()
          } catch (error) {
            abort.abort(error)
          }
        }, 250)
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
            const deadline = reconcileStagedReview(db, op.scope_key, Date.now())
            if (deadline !== undefined && onReviewExpiry) Database.effect(() => onReviewExpiry(deadline))
          })
        } catch (error) {
          Database.immediateTransaction((db) => {
            assertControlLeaseInTransaction(db, operationFence)
            const actual = row(db, op.id)
            if (actual.lease_id === operationFence.leaseID) {
              interrupt(db, actual, error)
              reconcileStagedReview(db, op.scope_key, Date.now())
            }
          })
        } finally {
          clearInterval(monitor)
          // Preflight checkouts belong to this operation attempt. Losing the
          // execution fence or cancelling a job is not a physical join.
          if (claimed.request.mode === "qualify") {
            Database.immediateTransaction((db) => {
              db.run(sql`UPDATE rsi_operation SET result=json_set(result,'$.settledAttempt',attempt)
                WHERE id=${claimed.id} AND attempt=${claimed.attempt}`)
            })
          }
        }
      },
      abort,
    ).finally(() => jobs.delete(op.id))
    jobs.set(op.id, job)
    return job.promise
  }
}
