import { replayDeadline } from "./kernel-limits"
import { AsyncLocalStorage } from "node:async_hooks"
import { Decimal } from "decimal.js"
import { assertControlLeaseInTransaction, type ControlLeaseFence } from "@/engine/control-lease"
import type { Provider } from "@/provider/provider"
import { Database, eq, sql, type SQL } from "@/storage/db"
import {
  RsiBudgetReservationTable as Reservation,
  RsiBudgetResolutionTable as Resolution,
  RsiUsageLinkTable as Link,
} from "./rsi.sql"
import { pointer, toMicroUsd } from "./operator-policy"
import { RsiDomainError } from "./types"

export interface RsiAccountingContext {
  operationID: string
  correlationID: string
  scopeKey: string
  runID?: string
  stepRoot?: string
  decision?: { decisionID: string; maxModelCalls: number; deadlineMs: number }
  stopReplay?: AbortController
  maxCost?: number
  experiment?: { arm: string; cap: number }
  model?: { modelProviderID: string; modelID: string; apiModelID: string; priceRevision: string }
  operationFence: ControlLeaseFence
}
export interface RsiCallQuote {
  providerID: string
  modelID: string
  apiModelID: string
  priceRevision: string
  maxInputTokens: number
  maxOutputTokens: number
  maxCacheReadTokens: number
  maxCacheWriteTokens: number
  maxMicroUsd: number
}
const accounting = new AsyncLocalStorage<RsiAccountingContext>()
export namespace RsiBudgetLedger {
  export function run<T>(ctx: RsiAccountingContext, fn: () => T) {
    return accounting.run(ctx, fn)
  }
  export function current() {
    return accounting.getStore()
  }
  // A scheduler callback can outlive the async context which first armed it.
  // Only a persisted replay session may inherit a run's reservation authority.
  export function forSession(sessionID: string) {
    const owner = Database.use((db) =>
      db.get<{ runID: string; root: string | null }>(sql`
      WITH RECURSIVE ancestry(id,parent_id,project_id,run_id) AS (
        SELECT s.id,s.parent_id,p.id,p.replay_run_id FROM session s JOIN project p ON p.id=s.project_id
          WHERE s.id=${sessionID} AND p.replay_run_id IS NOT NULL
        UNION
        SELECT s.id,s.parent_id,s.project_id,a.run_id FROM session s JOIN ancestry a ON s.id=a.parent_id AND s.project_id=a.project_id
      ) SELECT run_id runID,max(id) FILTER(WHERE parent_id IS NULL) root FROM ancestry GROUP BY run_id`),
    )
    if (!owner?.runID) return
    const ctx = current()
    if (!owner.root || !ctx || ctx.runID !== owner.runID) throw new RsiDomainError("evaluation_incomplete")
    return { ...ctx, stepRoot: owner.root }
  }
  export function quote(model: Provider.Model, maxOutput?: number): RsiCallQuote {
    const n = model.limit.input ?? model.limit.context
    const m = Math.min(maxOutput ?? model.limit.output, model.limit.output)
    if (!model.cost.available || ![n, m].every((x) => Number.isSafeInteger(x) && x > 0))
      throw new RsiDomainError("pricing_unavailable")
    const tiers: Pick<typeof model.cost, "input" | "output" | "cache">[] = [model.cost]
    if (n > 200000 && model.cost.experimentalOver200K) tiers.push(model.cost.experimentalOver200K)
    const caps = tiers.map((rate) => {
      const rates = [rate.input, rate.cache.read, rate.cache.write]
      if (![...rates, rate.output].every((v) => Number.isFinite(v) && v >= 0))
        throw new RsiDomainError("pricing_unavailable")
      // Normalized input, cache reads and cache writes partition the context.
      return new Decimal(Math.max(...rates)).mul(n).add(new Decimal(rate.output).mul(m)).ceil()
    })
    const maxMicroUsd = Decimal.max(...caps).toNumber()
    if (!Number.isSafeInteger(maxMicroUsd)) throw new RsiDomainError("pricing_unavailable")
    return {
      providerID: model.providerID,
      modelID: model.id,
      apiModelID: model.api.id,
      priceRevision: JSON.stringify(tiers),
      maxInputTokens: n,
      maxOutputTokens: m,
      maxCacheReadTokens: n,
      maxCacheWriteTokens: n,
      maxMicroUsd,
    }
  }
  export function totals(
    db: Database.TxOrDb,
    filter: { scopeKey?: string; day?: string; operationID?: string; runID?: string; planID?: string },
  ) {
    const conditions: SQL[] = []
    if (filter.operationID !== undefined) conditions.push(sql`r.op_id=${filter.operationID}`)
    if (filter.runID !== undefined) conditions.push(sql`r.run_id=${filter.runID}`)
    if (filter.planID !== undefined)
      conditions.push(sql`r.run_id IN (SELECT id FROM rsi_capsule_run WHERE plan_id=${filter.planID})`)
    if (filter.day !== undefined) conditions.push(sql`r.day=${filter.day}`)
    if (filter.scopeKey !== undefined) conditions.push(sql`o.scope_key=${filter.scopeKey}`)
    const joinOp = filter.scopeKey !== undefined ? sql` JOIN rsi_operation o ON o.id=r.op_id` : sql.empty()
    const whereClause = conditions.length > 0 ? sql` WHERE ${sql.join(conditions, sql` AND `)}` : sql.empty()
    const row = db.get<{
      cost: number
      pending: number
      uncertain: number
      invalid: number
      open: number
      blocking: number
    }>(sql`
 SELECT coalesce(sum(CASE WHEN r.state='opening' THEN r.cap_micro WHEN r.state='settled' THEN coalesce(u.micro,res.resolved_micro) ELSE 0 END),0) cost,
 coalesce(sum(CASE WHEN r.state IN ('held','sent','uncertain') THEN r.cap_micro ELSE 0 END),0) pending,
 coalesce(sum(CASE WHEN r.state='uncertain' THEN r.cap_micro ELSE 0 END),0) uncertain,
 count(*) FILTER(WHERE r.state='settled' AND coalesce(u.micro,res.resolved_micro) IS NULL) invalid,
 count(*) FILTER(WHERE r.state IN ('held','sent','uncertain')) open,
 count(*) FILTER(WHERE r.state IN ('held','sent') OR
    (r.state='uncertain' AND (r.cap_micro>0 OR json_extract(r.quote,'$.maxMicroUsd') IS NOT 0))) blocking
 FROM rsi_budget_reservation r${joinOp}
 LEFT JOIN rsi_usage_link u ON r.call_id=u.call_id
 LEFT JOIN rsi_budget_resolution res ON res.call_id=r.call_id AND res.kind='settle_uncertain'${whereClause}`)!
    if (row.invalid) throw new RsiDomainError("budget_ledger_inconsistent")
    return { ...row, committed: row.cost + row.pending }
  }
  export function executionState(db: Database.TxOrDb, ctx: RsiAccountingContext) {
    assertControlLeaseInTransaction(db, { ...ctx.operationFence, now: Date.now() })
    const op = db.get<{ state: "running" | "cancelling" }>(
      sql`SELECT state FROM rsi_operation WHERE id=${ctx.operationID} AND scope_key=${ctx.scopeKey}
          AND state IN ('running','cancelling') AND lease_id=${ctx.operationFence.leaseID}`,
    )
    if (!op) throw new RsiDomainError("lease_busy")
    return op.state
  }
  export function assertRunning(db: Database.TxOrDb, ctx: RsiAccountingContext, now?: number) {
    if (executionState(db, ctx) === "cancelling") throw new RsiDomainError("operation_cancelled")
    if (!ctx.runID) return
    ctx.stopReplay?.signal.throwIfAborted()
    const plan = db.get<{
      id: string
      cap_micro: number
      frozen: string
      deadline_ms: number
      long: number
      started_ms: number | null
    }>(
      sql`SELECT p.id,p.cap_micro,p.frozen,p.deadline_ms,r.started_ms,json_extract(m.context_ref,'$.long') long FROM rsi_capsule_run r
           JOIN rsi_evaluation_plan p ON p.id=r.plan_id JOIN rsi_plan_member m USING(plan_id,pair_id)
           WHERE r.id=${ctx.runID} AND r.state='running' AND p.state='running' AND p.op_id=${ctx.operationID}`,
    )
    if (!plan || plan.started_ms === null) throw new RsiDomainError("evaluation_incomplete")
    // A task can wake while the timer callback is waiting to run or while
    // the mission is shutting down. Check the durable clock at admission.
    const deadlineMs = replayDeadline(plan.deadline_ms, plan.started_ms, !!plan.long)
    if ((now ?? Date.now()) >= deadlineMs) throw new DOMException("Replay deadline exceeded", "TimeoutError")
    return { ...plan, deadlineMs }
  }
  export function overrun(db: Database.TxOrDb, scopeKey: string) {
    return !!db.get(
      sql`SELECT 1 FROM rsi_budget_reservation r
          JOIN rsi_operation o ON o.id=r.op_id
          LEFT JOIN rsi_usage_link u ON u.call_id=r.call_id
          LEFT JOIN rsi_budget_resolution s ON s.call_id=r.call_id AND s.kind='settle_uncertain'
          LEFT JOIN rsi_budget_resolution a ON a.call_id=r.call_id AND a.kind='acknowledge_overrun'
          WHERE o.scope_key=${scopeKey}
            AND coalesce(u.micro,s.resolved_micro)>r.cap_micro
            AND a.id IS NULL
          LIMIT 1`,
    )
  }
  // One task includes its orchestrator, every delegated worker and later wakes.
  function steps(db: Database.TxOrDb, ctx: RsiAccountingContext, plan: NonNullable<ReturnType<typeof assertRunning>>) {
    const frozen = JSON.parse(plan.frozen) as import("./evaluation-plan").FrozenPlan
    const limit = plan.long ? frozen.stepLimits.long : frozen.stepLimits.regular
    if (!ctx.runID || !ctx.stepRoot || !Number.isSafeInteger(limit) || limit < 1)
      throw new RsiDomainError("evaluation_incomplete")
    const used = db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_budget_reservation
      WHERE run_id=${ctx.runID} AND json_extract(quote,'$.stepRoot')=${ctx.stepRoot} AND state!='released'`)!.n
    return { frozen, limit, used }
  }
  export function replayStepBudget(ctx: RsiAccountingContext) {
    return Database.transaction((db) => {
      const plan = assertRunning(db, ctx)
      if (!plan) throw new RsiDomainError("evaluation_incomplete")
      const { limit, used } = steps(db, ctx, plan)
      return { limit, used, deadlineMs: plan.deadlineMs }
    })
  }
  export function replayStepBudgetForSession(sessionID: string) {
    const ctx = forSession(sessionID)
    return ctx && replayStepBudget(ctx)
  }
  export function reserve(
    ctx: RsiAccountingContext,
    stepKey: string,
    attempt: number,
    quote: RsiCallQuote,
    now?: number,
  ) {
    const cap = quote.maxMicroUsd
    if (!Number.isSafeInteger(cap) || cap < 0 || !quote.priceRevision) throw new RsiDomainError("pricing_unavailable")
    const reservation = Database.immediateTransaction((db) => {
      const at = now ?? Date.now()
      const day = new Date(at).toISOString().slice(0, 10)
      const plan = assertRunning(db, ctx, at)
      const { scopeKey, operationID, runID } = ctx
      if (ctx.decision) {
        const { decisionID, maxModelCalls, deadlineMs } = ctx.decision
        if (!Number.isSafeInteger(deadlineMs) || at >= deadlineMs) throw new RsiDomainError("timeout")
        if (!decisionID || !Number.isSafeInteger(maxModelCalls) || maxModelCalls < 1)
          throw new RsiDomainError("invalid_request")
        const used = db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_budget_reservation
          WHERE op_id=${operationID} AND json_extract(quote,'$.decisionID')=${decisionID} AND state!='released'`)!.n
        if (used >= maxModelCalls) throw new RsiDomainError("replay_step_limit")
      }
      const { policy, daily_micro } = pointer(db, scopeKey)
      if (ctx.experiment) {
        const spent = db.get<{
          micro: number
        }>(sql`SELECT coalesce(sum(CASE WHEN b.state='settled' THEN coalesce(l.micro,res.resolved_micro) ELSE b.cap_micro END),0) micro
          FROM rsi_budget_reservation b
          LEFT JOIN rsi_usage_link l USING(call_id)
          LEFT JOIN rsi_budget_resolution res ON res.call_id=b.call_id AND res.kind='settle_uncertain'
          WHERE b.op_id=${operationID} AND b.state!='released' AND json_extract(b.quote,'$.metaArm')=${ctx.experiment.arm}`)!.micro
        if (spent + cap > ctx.experiment.cap) throw new RsiDomainError("operation_cost_cap_exceeded")
      }
      let operationCommitted: number | undefined
      const committedForOperation = () => (operationCommitted ??= totals(db, { operationID }).committed)
      if (ctx.maxCost !== undefined && committedForOperation() + cap > ctx.maxCost)
        throw new RsiDomainError("operation_cost_cap_exceeded")
      if (
        ctx.model &&
        (quote.providerID !== ctx.model.modelProviderID ||
          quote.modelID !== ctx.model.modelID ||
          quote.apiModelID !== ctx.model.apiModelID ||
          quote.priceRevision !== ctx.model.priceRevision)
      )
        throw new RsiDomainError("model_identity_mismatch")
      if (plan) {
        const { frozen: f, limit, used } = steps(db, ctx, plan)
        if (used >= limit) return
        if (quote.providerID !== f.modelProviderID || quote.modelID !== f.modelID || quote.apiModelID !== f.apiModelID)
          throw new RsiDomainError("model_identity_mismatch")
        if (quote.priceRevision !== f.priceRevision) throw new RsiDomainError("pricing_unavailable")
        if (totals(db, { planID: plan.id }).committed + cap > plan.cap_micro)
          throw new RsiDomainError("operation_cost_cap_exceeded")
      }
      const gateway = pointer(db, "global").policy.gatewayDailyLimitMicro
      if (cap && overrun(db, scopeKey)) throw new RsiDomainError("quote_overrun")
      if (
        cap &&
        (totals(db, { scopeKey, day }).committed + cap > daily_micro ||
          (gateway != null && totals(db, { day }).committed + cap > gateway))
      )
        throw new RsiDomainError("genome_budget_exhausted")
      if (
        cap &&
        ((policy.operationLimitMicro != null && committedForOperation() + cap > policy.operationLimitMicro) ||
          (policy.planLimitMicro != null &&
            (runID !== undefined ? totals(db, { operationID, runID }).committed : committedForOperation()) + cap >
              policy.planLimitMicro))
      )
        throw new RsiDomainError("operation_cost_cap_exceeded")
      const callID = crypto.randomUUID()
      db.insert(Reservation)
        .values({
          call_id: callID,
          op_id: operationID,
          step_key: stepKey,
          attempt,
          day,
          cap_micro: cap,
          run_id: runID,
          quote: { ...quote, metaArm: ctx.experiment?.arm, stepRoot: ctx.stepRoot, decisionID: ctx.decision?.decisionID },
          state: "held",
          created_ms: at,
          updated_ms: at,
        })
        .run()
      return callID
    })
    if (reservation) return reservation
    const error = new RsiDomainError("replay_step_limit")
    ctx.stopReplay?.abort(error)
    throw error
  }
  export function sent(ctx: RsiAccountingContext, callID: string) {
    Database.immediateTransaction((db) => {
      assertRunning(db, ctx)
      if (
        !db.get(
          sql`UPDATE rsi_budget_reservation SET state='sent',updated_ms=${Date.now()} WHERE call_id=${callID} AND op_id=${ctx.operationID} AND state='held' RETURNING call_id`,
        )
      )
        throw new RsiDomainError("budget_ledger_inconsistent")
    })
  }
  export function reconcile(db: Database.TxOrDb, operationID: string, runID?: string) {
    db.run(
      sql`UPDATE rsi_budget_reservation SET state=CASE state WHEN 'held' THEN 'released' ELSE 'uncertain' END,updated_ms=${Date.now()} WHERE op_id=${operationID} AND (${runID ?? null} IS NULL OR run_id=${runID ?? null}) AND state IN ('held','sent')`,
    )
    return totals(db, { operationID, runID })
  }
  export function receipt(db: Database.TxOrDb, callID: string) {
    return db.get<{ call_id: string; usage_id: string; micro: number | null }>(sql`
      SELECT coalesce(l.call_id, res.call_id) call_id,
             coalesce(l.usage_id, res.id) usage_id,
             coalesce(l.micro, res.resolved_micro) micro
      FROM rsi_budget_reservation r
      LEFT JOIN rsi_usage_link l ON l.call_id=r.call_id
      LEFT JOIN rsi_budget_resolution res ON res.call_id=r.call_id AND res.kind='settle_uncertain'
      WHERE r.call_id=${callID} AND (l.call_id IS NOT NULL OR res.call_id IS NOT NULL)`)
  }
  export function bindUsageInTransaction(db: Database.TxOrDb, callID: string, usageID: string) {
    const prior = receipt(db, callID)
    if (prior) {
      if (prior.micro !== null) return prior
      const existingResolution = db.get<{ resolved_micro: number }>(
        sql`SELECT resolved_micro FROM rsi_budget_resolution WHERE call_id=${callID} AND kind='settle_uncertain'`,
      )
      if (existingResolution) return { ...prior, micro: existingResolution.resolved_micro }
      const late = db.get<{ billing_status: string; cost_usd: number; scope_key: string }>(
        sql`SELECT e.billing_status,e.cost_usd,o.scope_key
            FROM provider_usage_event e
            JOIN rsi_budget_reservation r ON r.call_id=${callID}
            JOIN rsi_operation o ON o.id=r.op_id
            WHERE e.id=${usageID} AND r.state='uncertain'
              AND e.provider_id=json_extract(r.quote,'$.providerID')
              AND e.model_id=json_extract(r.quote,'$.modelID')`,
      )
      if (!late || late.billing_status !== "priced") return prior
      const micro = toMicroUsd(late.cost_usd)
      const now = Date.now()
      db.insert(Resolution)
        .values({
          id: crypto.randomUUID(),
          call_id: callID,
          scope_key: late.scope_key,
          kind: "settle_uncertain",
          resolved_micro: micro,
          reason: `late_priced_usage:${usageID}`,
          actor: "system",
          created_ms: now,
        })
        .run()
      db.update(Reservation).set({ state: "settled", updated_ms: now }).where(eq(Reservation.call_id, callID)).run()
      return { call_id: callID, usage_id: usageID, micro }
    }
    const event = db.get<{ billing_status: string; cost_usd: number }>(
      sql`SELECT e.billing_status,e.cost_usd FROM provider_usage_event e JOIN rsi_budget_reservation r ON r.call_id=${callID} WHERE e.id=${usageID} AND r.state IN ('sent','uncertain') AND e.provider_id=json_extract(r.quote,'$.providerID') AND e.model_id=json_extract(r.quote,'$.modelID')`,
    )
    if (!event) throw new RsiDomainError("budget_ledger_inconsistent")
    const micro = event.billing_status === "priced" ? toMicroUsd(event.cost_usd) : null
    const link = { call_id: callID, usage_id: usageID, micro }
    db.insert(Link).values(link).run()
    db.update(Reservation)
      .set({ state: micro === null ? "uncertain" : "settled", updated_ms: Date.now() })
      .where(eq(Reservation.call_id, callID))
      .run()
    return link
  }
  export function resolveUncertain(
    db: Database.TxOrDb,
    input: { scopeKey: string; callID: string; resolvedMicro?: number; reason: string; actor: string },
  ) {
    const reason = input.reason.trim()
    const actor = input.actor.trim()
    if (!reason || !actor) throw new RsiDomainError("invalid_request")
    const reservation = db.get<{ op_id: string; state: string; cap_micro: number; scope_key: string }>(
      sql`SELECT r.op_id,r.state,r.cap_micro,o.scope_key
          FROM rsi_budget_reservation r JOIN rsi_operation o ON o.id=r.op_id
          WHERE r.call_id=${input.callID} AND o.scope_key=${input.scopeKey}`,
    )
    if (!reservation) throw new RsiDomainError("operation_not_found")
    if (reservation.state !== "uncertain") throw new RsiDomainError("invalid_request", {}, "Reservation is not uncertain")
    const micro = input.resolvedMicro ?? reservation.cap_micro
    if (!Number.isSafeInteger(micro) || micro < 0) throw new RsiDomainError("invalid_request")
    const now = Date.now()
    db.insert(Resolution)
      .values({
        id: crypto.randomUUID(),
        call_id: input.callID,
        scope_key: input.scopeKey,
        kind: "settle_uncertain",
        resolved_micro: micro,
        reason,
        actor,
        created_ms: now,
      })
      .run()
    db.update(Reservation)
      .set({ state: "settled", updated_ms: now })
      .where(eq(Reservation.call_id, input.callID))
      .run()
    return {
      callID: input.callID,
      operationID: reservation.op_id,
      resolvedMicro: micro,
      blockingRemaining: totals(db, { operationID: reservation.op_id }).blocking,
    }
  }
  export function acknowledgeOverrun(
    db: Database.TxOrDb,
    input: { scopeKey: string; callID: string; reason: string; actor: string },
  ) {
    const reason = input.reason.trim()
    const actor = input.actor.trim()
    if (!reason || !actor) throw new RsiDomainError("invalid_request")
    const row = db.get<{ op_id: string; cap_micro: number; effective_micro: number | null; ack_id: string | null }>(
      sql`SELECT r.op_id,r.cap_micro,coalesce(u.micro,s.resolved_micro) effective_micro,a.id ack_id
          FROM rsi_budget_reservation r
          JOIN rsi_operation o ON o.id=r.op_id
          LEFT JOIN rsi_usage_link u ON u.call_id=r.call_id
          LEFT JOIN rsi_budget_resolution s ON s.call_id=r.call_id AND s.kind='settle_uncertain'
          LEFT JOIN rsi_budget_resolution a ON a.call_id=r.call_id AND a.kind='acknowledge_overrun'
          WHERE r.call_id=${input.callID} AND o.scope_key=${input.scopeKey}`,
    )
    if (!row) throw new RsiDomainError("operation_not_found")
    if (row.effective_micro === null || row.effective_micro <= row.cap_micro)
      throw new RsiDomainError("invalid_request", {}, "Reservation did not exceed its quoted cap")
    if (!row.ack_id) {
      db.insert(Resolution)
        .values({
          id: crypto.randomUUID(),
          call_id: input.callID,
          scope_key: input.scopeKey,
          kind: "acknowledge_overrun",
          resolved_micro: null,
          reason,
          actor,
          created_ms: Date.now(),
        })
        .run()
    }
    return { callID: input.callID, operationID: row.op_id, effectiveMicro: row.effective_micro, capMicro: row.cap_micro }
  }
}
