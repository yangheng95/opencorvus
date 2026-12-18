import { Database, sql } from "@/storage/db"
import { EvalBank, type CapsuleRevision } from "./eval-bank"
import { RsiBudgetLedger } from "./budget-ledger"
import { RsiDomainError } from "./types"
import type { GenerationBasis } from "./generation-basis"
import { InvariantVerifier, type PrefixMeasurement } from "./invariant-verifier"

export const KernelLimits = Object.freeze({
  regularRepeats: 3,
  riskRepeats: 5,
  maxAttempts: 2,
  steps: 20,
  longSteps: 40,
  timeout: 180000,
  longTimeout: 600000,
  parallelRuns: 2,
  parallelPlans: 2,
})
export type RunResult = "pass" | "fail" | "infra" | "budget" | "timeout" | "cancelled"
export type PlanOutcome = "passed" | "regressed" | "insufficient" | "flaky" | Exclude<RunResult, "pass" | "fail">
export type Arm = "base" | "candidate"
export interface FrozenPlan {
  id: string
  operationID: string
  basis: GenerationBasis
  purpose: "publication" | "qualification" | "ablation" | "meta" | "search"
  baseTreeOID: string
  candidateTreeOID: string
  capsuleRevisionIDs: string[]
  modelProviderID: string
  modelID: string
  apiModelID: string
  runtimeProfileID: string
  verifierRevision: string
  priceRevision: string
  randomizationSeed: string
  deadlineMs: number
  costCapMicroUsd: number
  bundleOID?: string
  meta?: import("./meta-evaluation").MetaEvaluationPlan
  generation?: number
}
export interface Run {
  id: string
  arm: Arm
  pair_id: string
  rep: number
  attempt: number
  state: RunResult | "queued" | "running"
  evidence_ref: string | null
}
export interface ReplayReceipt {
  result: RunResult
  reason?: string
  retryable?: boolean
  executionSessionID?: string
  finalWorkspaceTreeOID?: string
  diff?: string
  transcriptRef?: string
  toolOutcomeRefs?: string[]
  verificationRef?: unknown
  prefixes?: PrefixMeasurement[]
}
export namespace EvaluationPlan {
  export function seal(db: Database.TxOrDb, plan: FrozenPlan, capsules: CapsuleRevision[]) {
    if (
      JSON.stringify(capsules.map((x) => x.id)) !== JSON.stringify(plan.capsuleRevisionIDs) ||
      new Set(capsules.map((x) => x.familyID)).size !== capsules.length
    )
      throw new RsiDomainError("evaluation_incomplete")
    db.run(
      sql`INSERT INTO rsi_evaluation_plan VALUES(${plan.id},${plan.operationID},${plan.purpose},${JSON.stringify(plan)},${plan.deadlineMs},${plan.costCapMicroUsd},'sealed')`,
    )
    for (const capsule of capsules) {
      const frozen = EvalBank.read(db, capsule.id)
      if (
        frozen.scopeKey !== plan.basis.deploymentBase.scopeKey ||
        frozen.modelFamily !== plan.basis.modelFamily ||
        frozen.workspace.runtimeProfileID !== plan.runtimeProfileID ||
        frozen.expiresAt <= Date.now() ||
        (plan.purpose === "qualification" ? frozen.state === "retired" : frozen.state !== "eligible") ||
        (plan.purpose === "publication" && frozen.bucket === "meta_holdout")
      )
        throw new RsiDomainError("evaluation_incomplete")
      if (
        plan.purpose === "meta" &&
        (!plan.meta ||
          (plan.generation === 1
            ? frozen.bucket !== "hot" || !plan.meta.sealedTrainingFamilyIDs.includes(frozen.familyID)
            : plan.generation !== 2 ||
              frozen.bucket !== "meta_holdout" ||
              !plan.meta.sealedEvaluationFamilyIDs.includes(frozen.familyID)))
      )
        throw new RsiDomainError("holdout_family_exposed")
      const repeats =
        plan.basis.effectiveTier >= 3 || plan.purpose === "meta" || frozen.state === "quarantined"
          ? KernelLimits.riskRepeats
          : KernelLimits.regularRepeats
      for (const occurrenceID of frozen.sourceOccurrenceIDs) {
        db.run(
          sql`INSERT OR IGNORE INTO rsi_evidence_edge VALUES(${plan.operationID},${occurrenceID},'source',${frozen.id})`,
        )
        db.run(
          sql`INSERT OR IGNORE INTO rsi_evidence_edge SELECT ${plan.operationID},${occurrenceID},'friction',id FROM rsi_friction_event WHERE occurrence_id=${occurrenceID}`,
        )
      }
      const pair = frozen.familyID
      db.run(
        sql`INSERT INTO rsi_plan_member VALUES(${plan.id},${pair},${frozen.id},${JSON.stringify(frozen)},${repeats})`,
      )
      db.run(
        sql`INSERT INTO rsi_evidence_edge VALUES(${plan.operationID},${plan.id},'evaluates',${frozen.id}) ON CONFLICT DO NOTHING`,
      )
      for (let rep = 1; rep <= repeats; rep++) {
        const arms: Arm[] =
          (rep + plan.randomizationSeed.charCodeAt(0)) % 2 ? ["base", "candidate"] : ["candidate", "base"]
        for (const arm of arms)
          db.run(
            sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state) VALUES(${crypto.randomUUID()},${plan.id},${pair},${arm},${rep},1,'queued')`,
          )
      }
    }
  }
  export function results(db: Database.TxOrDb, id: string) {
    return db.all<
      Run & { context_ref: string }
    >(sql`SELECT r.*,m.context_ref FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id)
  WHERE r.plan_id=${id} AND NOT EXISTS(SELECT 1 FROM rsi_capsule_run retry WHERE retry.plan_id=r.plan_id AND retry.pair_id=r.pair_id AND retry.arm=r.arm AND retry.rep=r.rep AND retry.attempt>r.attempt) ORDER BY r.rowid`)
  }
  export function outcome(db: Database.TxOrDb, plan: FrozenPlan, forced?: PlanOutcome): PlanOutcome {
    const rows = results(db, plan.id)
    for (const state of ["cancelled", "timeout", "budget", "infra"] as const)
      if (forced === state || rows.some((r) => r.state === state)) return state
    const expected = db.get<{ n: number }>(
      sql`SELECT coalesce(sum(repeats*2),0) n FROM rsi_plan_member WHERE plan_id=${plan.id}`,
    )!.n
    if (!expected || rows.length !== expected || rows.some((r) => !["pass", "fail"].includes(r.state)))
      return "insufficient"
    let regression = false,
      flaky = false
    for (const pair of new Set(rows.map((r) => r.pair_id))) {
      const group = rows.filter((r) => r.pair_id === pair)
      const base = group.filter((r) => r.arm === "base"),
        candidate = group.filter((r) => r.arm === "candidate")
      const capsule: CapsuleRevision = JSON.parse(group[0]!.context_ref)
      const calibration = db.all<{ state: string }>(
        sql`SELECT r.state FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id) WHERE m.revision_id=${capsule.id} AND r.arm='base' AND r.state IN ('pass','fail') ORDER BY r.ended_ms DESC,r.rowid DESC LIMIT 10`,
      )
      if (
        new Set(base.map((r) => r.state)).size > 1 ||
        Math.min(
          calibration.filter((r) => r.state === "pass").length,
          calibration.filter((r) => r.state === "fail").length,
        ) >= 2
      ) {
        EvalBank.quarantine(db, capsule.id)
        flaky = true
      }
      if (new Set(candidate.map((r) => r.state)).size > 1) flaky = true
      if (plan.purpose === "qualification" && base.some((r) => r.state === "fail")) regression = true
      if (candidate.some((r) => r.state === "fail")) regression = true
      const prefixes = (arm: Run[]) => arm.flatMap((r) => (JSON.parse(r.evidence_ref!) as ReplayReceipt).prefixes ?? [])
      if (plan.purpose === "publication" || plan.purpose === "meta") {
        try {
          InvariantVerifier.prefix(prefixes(base), prefixes(candidate), plan.basis.effectiveTier)
        } catch (e) {
          if (e instanceof RsiDomainError && e.code === "prefix_budget_exceeded") regression = true
          else return "insufficient"
        }
      }
    }
    if (flaky) return "flaky"
    if (
      plan.purpose === "publication" &&
      (!rows.some((r) => JSON.parse(r.context_ref).bucket !== "hot") ||
        !rows.some((r) => JSON.parse(r.context_ref).bucket === "hot"))
    )
      return "insufficient"
    return regression ? "regressed" : "passed"
  }
  export async function execute(
    id: string,
    signal: AbortSignal,
    run: (plan: FrozenPlan, row: Run, capsule: CapsuleRevision, signal: AbortSignal) => Promise<ReplayReceipt>,
  ) {
    const plan: FrozenPlan = Database.immediateTransaction((db) => {
      const record = db.get<{ frozen: string; state: string }>(sql`SELECT * FROM rsi_evaluation_plan WHERE id=${id}`)
      if (!record || !["sealed", "running", "draining"].includes(record.state))
        throw new RsiDomainError("evaluation_incomplete")
      if (
        record.state === "sealed" &&
        db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_evaluation_plan WHERE state IN ('running','draining')`)!
          .n >= KernelLimits.parallelPlans
      )
        throw new RsiDomainError("lease_busy")
      db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${id}`)
      return JSON.parse(record.frozen)
    })
    let stop: PlanOutcome | undefined
    while (!stop) {
      if (signal.aborted) {
        stop = "cancelled"
        break
      }
      if (Date.now() >= plan.deadlineMs) {
        stop = "timeout"
        break
      }
      const row = Database.immediateTransaction((db) =>
        db.get<Run>(
          sql`UPDATE rsi_capsule_run SET state='running',started_ms=${Date.now()} WHERE rowid=(SELECT rowid FROM rsi_capsule_run WHERE plan_id=${id} AND state='queued' ORDER BY rowid LIMIT 1) RETURNING *`,
        ),
      )
      if (!row) break
      const capsule: CapsuleRevision = Database.use((db) =>
        JSON.parse(
          db.get<{ context_ref: string }>(
            sql`SELECT context_ref FROM rsi_plan_member WHERE plan_id=${id} AND pair_id=${row.pair_id}`,
          )!.context_ref,
        ),
      )
      const timeout = AbortSignal.timeout(
        Math.max(
          1,
          Math.min(plan.deadlineMs - Date.now(), capsule.long ? KernelLimits.longTimeout : KernelLimits.timeout),
        ),
      )
      const abort = AbortSignal.any([timeout, signal])
      let receipt: ReplayReceipt
      try {
        receipt = await run(plan, row, capsule, abort)
      } catch (e) {
        const reason = e instanceof RsiDomainError ? e.code : "execution_error"
        receipt = {
          result: ["genome_budget_exhausted", "operation_cost_cap_exceeded"].includes(reason) ? "budget" : "infra",
          reason,
          retryable: reason === "provider_unavailable",
        }
      }
      if (signal.aborted) receipt.result = "cancelled"
      else if (timeout.aborted || Date.now() >= plan.deadlineMs) receipt.result = "timeout"
      Database.immediateTransaction((db) => {
        const bill = RsiBudgetLedger.totals(db, { runID: row.id })
        if (bill.open && ["pass", "fail"].includes(receipt.result))
          receipt = { ...receipt, result: "infra", reason: "unsettled_usage" }
        db.run(
          sql`UPDATE rsi_capsule_run SET state=${receipt.result},ended_ms=${Date.now()},evidence_ref=${JSON.stringify({ ...receipt, costMicro: bill.cost })} WHERE id=${row.id}`,
        )
        db.run(sql`INSERT INTO rsi_evidence_edge VALUES(${plan.operationID},${id},'run',${row.id})`)
        if (receipt.result === "infra" && receipt.retryable && row.attempt < KernelLimits.maxAttempts) {
          db.run(
            sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state) VALUES(${crypto.randomUUID()},${id},${row.pair_id},${row.arm},${row.rep},2,'queued')`,
          )
        } else if (receipt.result !== "pass" && receipt.result !== "fail") stop = receipt.result
        if (receipt.reason === "workspace_unreproducible") EvalBank.quarantine(db, capsule.id)
      })
    }
    Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_evaluation_plan SET state='draining' WHERE id=${id}`))
    return Database.immediateTransaction((db) => {
      const state = outcome(db, plan, signal.aborted ? "cancelled" : stop)
      if (stop)
        db.run(
          sql`UPDATE rsi_capsule_run SET state=${state},ended_ms=${Date.now()} WHERE plan_id=${id} AND state='queued'`,
        )
      db.run(sql`UPDATE rsi_evaluation_plan SET state=${state} WHERE id=${id}`)
      return state
    })
  }
}
