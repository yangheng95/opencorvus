import { replayDeadline } from "./kernel-limits"
import { AsyncLocalStorage } from "node:async_hooks"
import { Decimal } from "decimal.js"
import { assertControlLeaseInTransaction, type ControlLeaseFence } from "@/engine/control-lease"
import type { Provider } from "@/provider/provider"
import { Database, eq, sql } from "@/storage/db"
import { RsiBudgetReservationTable as Reservation, RsiUsageLinkTable as Link } from "./rsi.sql"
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
    const row = db.get<{
      cost: number
      pending: number
      uncertain: number
      invalid: number
      open: number
      blocking: number
    }>(sql`
 SELECT coalesce(sum(CASE WHEN r.state='opening' THEN r.cap_micro WHEN r.state='settled' THEN u.micro ELSE 0 END),0) cost,
 coalesce(sum(CASE WHEN r.state IN ('held','sent','uncertain') THEN r.cap_micro ELSE 0 END),0) pending,
 coalesce(sum(CASE WHEN r.state='uncertain' THEN r.cap_micro ELSE 0 END),0) uncertain,
 count(*) FILTER(WHERE r.state='settled' AND u.micro IS NULL) invalid,
 count(*) FILTER(WHERE r.state IN ('held','sent','uncertain')) open,
 count(*) FILTER(WHERE r.state IN ('held','sent') OR
    (r.state='uncertain' AND (r.cap_micro>0 OR json_extract(r.quote,'$.maxMicroUsd') IS NOT 0))) blocking
 FROM rsi_budget_reservation r JOIN rsi_operation o ON o.id=r.op_id LEFT JOIN rsi_usage_link u ON r.call_id=u.call_id
 WHERE (${filter.scopeKey ?? null} IS NULL OR o.scope_key=${filter.scopeKey ?? null})
 AND (${filter.day ?? null} IS NULL OR r.day=${filter.day ?? null})
 AND (${filter.operationID ?? null} IS NULL OR r.op_id=${filter.operationID ?? null})
 AND (${filter.planID ?? null} IS NULL OR r.run_id IN (SELECT id FROM rsi_capsule_run WHERE plan_id=${filter.planID ?? null}))
 AND (${filter.runID ?? null} IS NULL OR r.run_id=${filter.runID ?? null})`)!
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
      sql`SELECT 1 FROM rsi_usage_link u JOIN rsi_budget_reservation r USING(call_id) JOIN rsi_operation o ON o.id=r.op_id WHERE o.scope_key=${scopeKey} AND u.micro>r.cap_micro LIMIT 1`,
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
        }>(sql`SELECT coalesce(sum(CASE WHEN b.state='settled' THEN l.micro ELSE b.cap_micro END),0) micro FROM rsi_budget_reservation b LEFT JOIN rsi_usage_link l USING(call_id)
          WHERE b.op_id=${operationID} AND b.state!='released' AND json_extract(b.quote,'$.metaArm')=${ctx.experiment.arm}`)!.micro
        if (spent + cap > ctx.experiment.cap) throw new RsiDomainError("operation_cost_cap_exceeded")
      }
      if (ctx.maxCost !== undefined && totals(db, { operationID }).committed + cap > ctx.maxCost)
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
        ((policy.operationLimitMicro != null &&
          totals(db, { operationID }).committed + cap > policy.operationLimitMicro) ||
          (policy.planLimitMicro != null && totals(db, { operationID, runID }).committed + cap > policy.planLimitMicro))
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
    return db.select().from(Link).where(eq(Link.call_id, callID)).get()
  }
  export function bindUsageInTransaction(db: Database.TxOrDb, callID: string, usageID: string) {
    const prior = receipt(db, callID)
    if (prior) return prior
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
}
