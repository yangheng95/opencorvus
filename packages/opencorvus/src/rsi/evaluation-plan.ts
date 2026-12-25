import { KernelLimits, replayDeadline } from "./kernel-limits"
import { intervention, type SkillExposure, type MicroToolExposure } from "./skill-exposure"
import { Database, sql } from "@/storage/db"
import { EvalBank, type CapsuleRevision } from "./eval-bank"
import { sleepAbortable } from "@/util/abort"
import { RsiBudgetLedger, type RsiAccountingContext } from "./budget-ledger"
import { RsiDomainError } from "./types"
import type { GenerationBasis } from "./generation-basis"
import { InvariantVerifier, type PrefixMeasurement } from "./invariant-verifier"
import { VerifierRegistry } from "./verifiers/registry"

const protocolRevision = "7"
export const verifierRevision = [protocolRevision, ...VerifierRegistry.list().map(({ revision }) => revision)].join(":")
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
  stepLimits: { regular: number; long: number }
  randomizationSeed: string
  deadlineMs: number
  costCapMicroUsd: number
  bundleOID?: string
  meta?: import("./meta-evaluation").MetaEvaluationPlan
  generation?: number
}
export interface Run {
  id: string
  started_ms?: number | null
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
  skills?: SkillExposure[]
  microTools?: MicroToolExposure[]
  coordination?: import("./replay-coordination").Coordination
  executionSessionID?: string
  finalWorkspaceTreeOID?: string
  diff?: string
  transcriptRef?: string
  toolOutcomeRefs?: string[]
  verificationRef?: unknown
  prefixes?: PrefixMeasurement[]
}
export namespace EvaluationPlan {
  export const inputUnavailable = "replay_input_unavailable"

  // Ownership follows the isolated attempt, including every delegated task.
  export function sessionIDs(runID: string) {
    return sql`SELECT id FROM session WHERE project_id IN (SELECT id FROM project WHERE replay_run_id=${runID})`
  }

  export function prefixMeasurements(db: Database.TxOrDb, runID: string) {
    return db
      .all<{ payload: string }>(sql`
        SELECT payload FROM session_event WHERE session_id IN (${sessionIDs(runID)})
          AND kind='session_control' AND json_extract(payload,'$.control_kind')='rsi_prefix'
        ORDER BY time_created,session_id,seq`)
      .map(({ payload }) => JSON.parse(payload) as PrefixMeasurement)
  }

  export function recordAttempt(db: Database.TxOrDb, runID: string, receipt: ReplayReceipt, costMicro: number) {
    const prefixes = prefixMeasurements(db, runID)
    const saved = db.get<{ planID: string }>(sql`
      UPDATE rsi_capsule_run SET state=${receipt.result},ended_ms=${Date.now()},
        evidence_ref=json_patch(${JSON.stringify({ ...receipt, prefixes, costMicro })},
          coalesce(evidence_ref,'{}'))
      WHERE id=${runID} AND state='running' RETURNING plan_id planID`)
    if (!saved) throw new RsiDomainError("evaluation_incomplete")
    db.run(sql`INSERT INTO rsi_evidence_edge(op_id,src,rel,dst) SELECT op_id,id,'run',${runID}
      FROM rsi_evaluation_plan WHERE id=${saved.planID}`)
  }

  export function repetitions(plan: Pick<FrozenPlan, "purpose" | "basis">, capsule: CapsuleRevision) {
    return plan.basis.effectiveTier >= 3 || plan.purpose === "meta" || capsule.state === "quarantined"
      ? KernelLimits.riskRepeats
      : KernelLimits.regularRepeats
  }
  export function seal(db: Database.TxOrDb, plan: FrozenPlan, capsules: CapsuleRevision[]) {
    if (
      JSON.stringify(capsules.map((x) => x.id)) !== JSON.stringify(plan.capsuleRevisionIDs) ||
      new Set(capsules.map((x) => x.familyID)).size !== capsules.length
    )
      throw new RsiDomainError("evaluation_incomplete")
    if (plan.purpose === "qualification" && plan.candidateTreeOID !== plan.baseTreeOID)
      throw new RsiDomainError("invalid_request")
    db.run(
      sql`INSERT INTO rsi_evaluation_plan VALUES(${plan.id},${plan.operationID},${plan.purpose},${JSON.stringify(plan)},${plan.deadlineMs},${plan.costCapMicroUsd},'sealed')`,
    )
    for (const capsule of capsules) {
      const frozen = EvalBank.read(db, capsule.id)
      const memory = frozen.initialSessionMemory
      if (
        memory &&
        (memory.providerID !== plan.modelProviderID ||
          memory.modelID !== plan.modelID ||
          frozen.scopeKey !== "project:" + frozen.workspace.projectID ||
          frozen.execution ||
          frozen.verifier.kind !== "workspace")
      ) throw new RsiDomainError("workspace_unreproducible")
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
      const repeats = repetitions(plan, frozen)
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
  // Both settlement and approval compare the same final attempts, family by family.
  export function* comparisons(rows: ReturnType<typeof results>) {
    for (const [pair, group] of Map.groupBy(rows, (r) => r.pair_id)) {
      const base = group.filter((r) => r.arm === "base")
      const candidate = group.filter((r) => r.arm === "candidate")
      const basePassed = base.filter((r) => r.state === "pass").length
      const candPassed = candidate.filter((r) => r.state === "pass").length
      yield {
        pair,
        group,
        base,
        candidate,
        baseStable: new Set(base.map((r) => r.state)).size === 1,
        candidateStable: new Set(candidate.map((r) => r.state)).size === 1,
        delta: candPassed - basePassed,
      }
    }
  }
  function needsInput(row: Run) {
    return row.state === "infra" && !!row.evidence_ref && JSON.parse(row.evidence_ref).reason === inputUnavailable
  }

  export function reports(rows: ReturnType<typeof results>, state: PlanOutcome) {
    // A sibling may have finished before an interruption. Keep the receipt
    // and charges, but compare only the same repetitions on both sides.
    const paired = new Set<Run>()
    for (const { group } of comparisons(rows)) {
      for (const pair of Map.groupBy(group, (r) => r.rep).values()) {
        if (pair.length !== 2 || pair[0]!.arm === pair[1]!.arm) continue
        if (pair.every((r) => r.state === "pass" || r.state === "fail")) {
          for (const row of pair) paired.add(row)
        }
      }
    }
    return [true, false].flatMap((development) =>
      (["base", "candidate"] as const).map((arm) => {
        const group = rows.filter((r) => r.arm === arm && (JSON.parse(r.context_ref).bucket === "hot") === development)
        const scored = group.filter((r) => paired.has(r))
        const passed = scored.filter((r) => r.state === "pass").length
        return {
          total: scored.length,
          passed,
          plannedTotal: group.length,
          infraErrorCount: group.filter((r) => r.started_ms != null && r.state === "infra" && !needsInput(r)).length,
          aborted: state === "cancelled",
          rate: scored.length ? passed / scored.length : null,
        }
      }),
    )
  }
  export function outcome(db: Database.TxOrDb, plan: FrozenPlan, forced?: PlanOutcome): PlanOutcome {
    const rows = results(db, plan.id)
    for (const state of ["cancelled", "timeout", "budget"] as const)
      if (forced === state || rows.some((r) => r.state === state)) return state
    // Queued slots inherit the stop state but have no attempt or receipt.
    const interrupted = rows.filter((r) => r.state === "infra" && r.started_ms != null)
    if (forced === "infra" || interrupted.length) {
      const missingInput = interrupted.every(needsInput)
      return interrupted.length && missingInput ? "insufficient" : "infra"
    }
    const expected = db.get<{ n: number }>(
      sql`SELECT coalesce(sum(repeats*2),0) n FROM rsi_plan_member WHERE plan_id=${plan.id}`,
    )!.n
    if (!expected || rows.length !== expected || rows.some((r) => !["pass", "fail"].includes(r.state)))
      return "insufficient"
    let regression = false,
      flaky = false
    const compared = [...comparisons(rows)]
    const revisionIDs = [...new Set(compared.map(({ group }) => (JSON.parse(group[0]!.context_ref) as CapsuleRevision).id))]
    const calibrationByRevision = new Map<string, { pass: number; fail: number }>()
    if (revisionIDs.length > 0) {
      const idList = sql.join(
        revisionIDs.map((id) => sql`${id}`),
        sql`,`,
      )
      const calibrationRows = db.all<{ revision_id: string; state: string }>(sql`
        WITH ranked AS (
          SELECT m.revision_id, r.state,
            row_number() OVER (PARTITION BY m.revision_id ORDER BY r.ended_ms DESC, r.rowid DESC) rn
          FROM rsi_plan_member m
          JOIN rsi_evaluation_plan p ON p.id=m.plan_id
          JOIN rsi_capsule_run r ON r.plan_id=m.plan_id AND r.pair_id=m.pair_id
          WHERE m.revision_id IN (${idList}) AND r.arm='base' AND r.state IN ('pass','fail')
            AND json_extract(p.frozen,'$.baseTreeOID')=${plan.baseTreeOID}
            AND json_extract(p.frozen,'$.modelProviderID')=${plan.modelProviderID}
            AND json_extract(p.frozen,'$.modelID')=${plan.modelID}
            AND json_extract(p.frozen,'$.apiModelID')=${plan.apiModelID}
            AND json_extract(p.frozen,'$.runtimeProfileID')=${plan.runtimeProfileID}
            AND json_extract(p.frozen,'$.verifierRevision')=${plan.verifierRevision}
        )
        SELECT revision_id, state FROM ranked WHERE rn <= 10`)
      for (const row of calibrationRows) {
        const counts = calibrationByRevision.get(row.revision_id) ?? { pass: 0, fail: 0 }
        if (row.state === "pass") counts.pass++
        else if (row.state === "fail") counts.fail++
        calibrationByRevision.set(row.revision_id, counts)
      }
    }
    for (const { group, base, candidate, baseStable, candidateStable, delta } of compared) {
      const capsule: CapsuleRevision = JSON.parse(group[0]!.context_ref)
      const calibration = calibrationByRevision.get(capsule.id) ?? { pass: 0, fail: 0 }
      if (!baseStable || Math.min(calibration.pass, calibration.fail) >= 2) {
        EvalBank.quarantine(db, capsule.id)
        flaky = true
      }
      if (!candidateStable) flaky = true
      if (plan.purpose === "qualification") {
        // Both arms run the same deployment. Stability and task success are
        // separate observations. Only an independently proven workspace
        // transition can establish a reproducible failing example.
        if (group.some((r) => r.state !== base[0]?.state)) {
          EvalBank.quarantine(db, capsule.id)
          flaky = true
        } else if (base[0]?.state === "fail") {
          const proof = capsule.transition
          if (
            !proof?.success.pass ||
            proof.failure.pass ||
            capsule.verifier.kind !== "workspace" ||
            capsule.verifier.proof !== "snapshot_transition" ||
            !group.every((r) => {
              const receipt: ReplayReceipt = JSON.parse(r.evidence_ref!)
              const check = receipt.verificationRef as Partial<typeof proof.failure> | undefined
              return (
                receipt.executionSessionID &&
                check?.pass === false &&
                check.checker === proof.failure.checker &&
                check.checks?.some((c) => !c.pass)
              )
            })
          )
            regression = true
        }
      } else if (delta < 0) regression = true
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
    if (!intervention(plan, rows).complete) return "insufficient"
    if (flaky) return "flaky"
    if (
      plan.purpose === "publication" &&
      (!rows.some((r) => JSON.parse(r.context_ref).bucket !== "hot") ||
        !rows.some((r) => JSON.parse(r.context_ref).bucket === "hot"))
    )
      return "insufficient"
    return regression ? "regressed" : "passed"
  }
  export function retry(db: Database.TxOrDb, id: string, row: Run) {
    if (row.attempt >= KernelLimits.maxAttempts) return false
    db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state)
      VALUES(${crypto.randomUUID()},${id},${row.pair_id},${row.arm},${row.rep},${row.attempt + 1},'queued')`)
    return true
  }
  export async function execute(
    id: string,
    ctx: RsiAccountingContext & { signal: AbortSignal },
    run: (plan: FrozenPlan, row: Run, capsule: CapsuleRevision, signal: AbortSignal) => Promise<ReplayReceipt>,
  ) {
    const { signal } = ctx
    const plan: FrozenPlan = Database.use((db) => {
      const record = db.get<{ frozen: string }>(
        sql`SELECT frozen FROM rsi_evaluation_plan WHERE id=${id} AND op_id=${ctx.operationID}`,
      )
      if (!record) throw new RsiDomainError("evaluation_incomplete")
      return JSON.parse(record.frozen)
    })
    function stopped(db: Database.TxOrDb) {
      const state = RsiBudgetLedger.executionState(db, ctx)
      if (state === "cancelling" || signal.aborted) return "cancelled"
      if (Date.now() >= plan.deadlineMs) return "timeout"
    }
    let stop: Exclude<RunResult, "pass" | "fail"> | undefined
    while (true) {
      const acquired = Database.immediateTransaction((db) => {
        stop = stopped(db)
        if (stop) return true
        const record = db.get<{ state: string }>(sql`SELECT state FROM rsi_evaluation_plan WHERE id=${id}`)
        if (!record || !["sealed", "running", "draining"].includes(record.state))
          throw new RsiDomainError("evaluation_incomplete")
        if (
          record.state === "sealed" &&
          db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_evaluation_plan p JOIN rsi_operation o ON o.id=p.op_id
             WHERE p.state IN ('running','draining') OR
               (p.state='sealed' AND o.state='running' AND p.rowid<(SELECT rowid FROM rsi_evaluation_plan WHERE id=${id}))`)!
            .n >= KernelLimits.parallelPlans
        )
          return false
        db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${id}`)
        db.run(
          sql`UPDATE rsi_operation SET phase='evaluating', updated_ms=${Date.now()} WHERE id=${plan.operationID} AND phase='preparing'`,
        )
        return true
      })
      if (acquired) break
      await sleepAbortable(1000, signal)
    }
    async function worker() {
      while (!stop) {
        const row = Database.immediateTransaction((db) => {
          stop = stopped(db)
          if (stop) return
          return db.get<Run & { started_ms: number }>(
            sql`UPDATE rsi_capsule_run SET state='running',started_ms=${Date.now()} WHERE rowid=(SELECT rowid FROM rsi_capsule_run WHERE plan_id=${id} AND state='queued' ORDER BY rowid LIMIT 1) RETURNING *`,
          )
        })
        if (!row) return
        const capsule: CapsuleRevision = Database.use((db) =>
          JSON.parse(
            db.get<{ context_ref: string }>(
              sql`SELECT context_ref FROM rsi_plan_member WHERE plan_id=${id} AND pair_id=${row.pair_id}`,
            )!.context_ref,
          ),
        )
        const deadline = replayDeadline(plan.deadlineMs, row.started_ms, !!capsule.long)
        const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
        let receipt: ReplayReceipt
        try {
          receipt =
            Date.now() >= deadline
              ? { result: "timeout", reason: "timeout" }
              : await run(plan, row, capsule, AbortSignal.any([timeout, signal]))
        } catch (e) {
          const reason = e instanceof RsiDomainError ? e.code : "execution_error"
          receipt = {
            result: ["genome_budget_exhausted", "operation_cost_cap_exceeded", "replay_step_limit"].includes(reason)
              ? "budget"
              : "infra",
            reason,
            retryable: reason === "provider_unavailable",
          }
        }
        Database.immediateTransaction((db) => {
          const terminal = stopped(db) ?? (timeout.aborted || Date.now() >= deadline ? "timeout" : undefined)
          if (terminal) receipt = { ...receipt, result: terminal, reason: terminal, retryable: false }
          const bill = RsiBudgetLedger.reconcile(db, plan.operationID, row.id)
          if (bill.blocking && ["pass", "fail"].includes(receipt.result))
            receipt = { ...receipt, result: "infra", reason: "unsettled_usage" }
          recordAttempt(db, row.id, receipt, bill.cost)
          if (
            receipt.reason === "workspace_unreproducible" ||
            (plan.purpose === "qualification" && receipt.reason === inputUnavailable)
          )
            EvalBank.quarantine(db, capsule.id)
          if (receipt.result === "infra" && receipt.retryable && !stop && !bill.blocking && retry(db, id, row)) return
          if (receipt.result !== "pass" && receipt.result !== "fail") stop = receipt.result
        })
      }
    }
    const workers = await Promise.allSettled(
      Array.from({ length: KernelLimits.parallelRuns }, () =>
        worker().catch((error) => {
          stop = "infra"
          throw error
        }),
      ),
    )
    for (const worker of workers) if (worker.status === "rejected") throw worker.reason
    return Database.immediateTransaction((db) => {
      const terminal = stopped(db) ?? stop
      const state = outcome(db, plan, terminal)
      if (terminal)
        db.run(
          sql`UPDATE rsi_capsule_run SET state=${state === "insufficient" ? terminal : state},ended_ms=${Date.now()} WHERE plan_id=${id} AND state='queued'`,
        )
      db.run(sql`UPDATE rsi_evaluation_plan SET state=${state} WHERE id=${id}`)
      return state
    })
  }
}
