import { Database, sql } from "@/storage/db"
import { readProjectMemorySlice } from "@/session/project-memory-range"
import type { CapsuleRevision } from "./eval-bank"
import { EvaluationPlan, type FrozenPlan, type ReplayReceipt } from "./evaluation-plan"
import { assistedCoverage, projectBenefit, publicationFamilies, type FamilyResult } from "./generalization"
import { releaseRequirements } from "./operator-policy"
import { intervention } from "./skill-exposure"

type Usage = {
  successes: number
  attempts: number
  calls: number
  uncachedInput: number
  cacheRead: number
  cacheWrite: number
  output: number
  micro: number
  elapsedMs: number
}

type Measurements = Record<"base" | "candidate", Usage>

export function measuresProjectSkill(plan: FrozenPlan) {
  return plan.purpose === "publication" && plan.basis.scope.scope === "project" &&
    (plan.basis.deploymentChangedAssets ?? plan.basis.effectiveChangedAssets).some(
      asset => asset.kind === "skill" && asset.action !== "deleted",
    )
}

function emptyUsage(): Usage {
  return { successes: 0, attempts: 0, calls: 0, uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, micro: 0, elapsedMs: 0 }
}

function total(items: Measurements[]): Measurements {
  const result = { base: emptyUsage(), candidate: emptyUsage() }
  for (const item of items) {
    for (const arm of ["base", "candidate"] as const) {
      for (const key of Object.keys(result[arm]) as (keyof Usage)[]) result[arm][key] += item[arm][key]
    }
  }
  return result
}

// Keep the provider's monetary unit when it is meaningful. Zero-price plans
// have independent resource dimensions, never an invented token exchange rate.
function dimensions(priced: boolean) {
  return priced ? { micro: (u: Usage) => u.micro } : {
    calls: (u: Usage) => u.calls,
    uncachedInput: (u: Usage) => u.uncachedInput,
    input: (u: Usage) => u.uncachedInput + u.cacheRead + u.cacheWrite,
    output: (u: Usage) => u.output,
  }
}

type Member = Measurements & Pick<FamilyResult, "familyID" | "bucket" | "repeats">

export function skillBenefitVerdict(matched: Member[], all: Member[], seed: string, release: "assisted" | "automatic") {
  const ids = new Set(matched.map(m => m.familyID))
  const overall = total(all)
  const priced = overall.base.micro > 0 || overall.candidate.micro > 0
  const resources = Object.values(dimensions(priced))
  const decisions = resources.map(cost => projectBenefit(matched.map(m => ({
    familyID: m.familyID, bucket: m.bucket, repeats: m.repeats,
    base: m.base.successes, candidate: m.candidate.successes,
    baseCost: cost(m.base), candidateCost: cost(m.candidate),
  })), ids, seed, release))
  const quality = decisions.every(result => result === "quality")
  const efficiency = decisions.some((result, index) => {
    if (result !== "efficiency") return false
    const cost = resources[index]!
    return [overall, total(all.filter(m => m.bucket !== "hot"))].every(({ base, candidate }) =>
      base.successes > 0 && candidate.successes > 0 && cost(base) > 0 &&
      cost(candidate) * base.successes <= cost(base) * candidate.successes * (1 - releaseRequirements.minimumSavings),
    )
  })
  if (!quality && !efficiency) return "insufficient"

  // Loading, catalog and retry costs on unrelated tasks count too. Never
  // claim a saving at the expense of a different resource or the holdout.
  const groups = [matched, all].flatMap(group => [group, group.filter(m => m.bucket !== "hot")])
  for (const group of groups) {
    const { base, candidate } = total(group)
    if (!candidate.successes) return "insufficient"
    for (const cost of resources) {
      if (base.successes && cost(candidate) * base.successes >
        cost(base) * candidate.successes * (quality ? 1 + releaseRequirements.maxCostGrowth : 1))
        return "insufficient"
    }
  }
  return quality ? "quality" : "efficiency"
}

export function eligibleFamilies(db: Database.TxOrDb, plan: FrozenPlan, rows: ReturnType<typeof EvaluationPlan.results>) {
  const exposed = publicationFamilies(plan, rows)
  if (!exposed) return
  const benefit = projectSkillBenefit(db, plan, rows)
  if (benefit?.summary.assisted === "insufficient") return
  return benefit?.families ?? exposed
}

// Compare the exact authorized text in memory only. Do not copy source or
// holdout text into the decision, the critic's input or the audit log.
function memoryText(prefix: string | null, plan: FrozenPlan) {
  if (!prefix) return
  const p = JSON.parse(prefix)
  if (p.provider_id !== plan.modelProviderID || p.model_id !== plan.modelID || p.inherited_from_session_id) return
  return readProjectMemorySlice(p)
}

export function projectSkillBenefit(db: Database.TxOrDb, plan: FrozenPlan, rows: ReturnType<typeof EvaluationPlan.results>) {
  if (!measuresProjectSkill(plan)) return
  const exposed = intervention(plan, rows).families
  const attempts = db.all<Usage & { pair: string; arm: "base" | "candidate"; missing: number }>(sql`
    WITH measured AS (
      SELECT r.id, r.pair_id, r.arm, r.state, r.ended_ms-r.started_ms elapsed,
        count(e.id) calls, sum(e.input_tokens) uncached, sum(e.cache_read_tokens) reads,
        sum(e.cache_write_tokens) writes, sum(e.output_tokens) output, sum(coalesce(l.micro,res.resolved_micro)) micro,
        count(*) FILTER (WHERE b.state != 'released' AND (b.state != 'settled' OR coalesce(l.micro,res.resolved_micro) IS NULL OR e.id IS NULL)) missing
      FROM rsi_capsule_run r LEFT JOIN rsi_budget_reservation b ON b.run_id=r.id
      LEFT JOIN rsi_usage_link l USING(call_id)
      LEFT JOIN rsi_budget_resolution res ON res.call_id=b.call_id AND res.kind='settle_uncertain'
      LEFT JOIN provider_usage_event e ON e.id=coalesce(res.priced_usage_id,l.usage_id)
      WHERE r.plan_id=${plan.id} GROUP BY r.id
    )
    SELECT pair_id pair, arm, count(*) attempts, sum(state='pass') successes, sum(elapsed) elapsedMs,
      sum(calls) calls, sum(uncached) uncachedInput, sum(reads) cacheRead, sum(writes) cacheWrite,
      sum(output) output, sum(micro) micro, sum(missing + (calls=0 AND state IN ('pass','fail'))) missing
    FROM measured GROUP BY pair_id,arm`)
  const usage = new Map<string, Measurements>()
  let incomplete = false
  for (const { pair, arm, missing, ...metrics } of attempts) {
    const entry = usage.get(pair) ?? { base: emptyUsage(), candidate: emptyUsage() }
    entry[arm] = metrics
    usage.set(pair, entry)
    if (missing || Object.values(metrics).some(n => !Number.isSafeInteger(n) || n < 0)) incomplete = true
  }

  const all: Member[] = []
  const matched: Member[] = []
  for (const { pair, group, base, candidate } of EvaluationPlan.comparisons(rows)) {
    const capsule: CapsuleRevision = JSON.parse(group[0]!.context_ref)
    const metrics = usage.get(pair)
    if (!metrics || !base.length || base.length !== candidate.length ||
        group.some(row => row.state !== "pass" && row.state !== "fail")) {
      incomplete = true
      continue
    }
    const member = { ...metrics, familyID: pair, bucket: capsule.bucket, repeats: base.length }
    all.push(member)
    const ref = capsule.initialSessionMemory
    if (!ref || !exposed.has(pair) || capsule.workspace.projectID !== plan.basis.scope.projectID) continue
    const source = db.get<{ payload: string }>(sql`
      SELECT json_remove(e.payload,'$.tools') payload FROM session_event e JOIN session s ON s.id=e.session_id
      WHERE s.id=${ref.sessionID} AND s.project_id=${capsule.workspace.projectID} AND e.seq=${ref.seq}
        AND e.kind='session_control' AND json_extract(e.payload,'$.control_kind')='active_prefix_snapshot'`)
    const memory = memoryText(source?.payload ?? null, plan)
    if (!memory || !group.every(row => {
      const receipt: ReplayReceipt = JSON.parse(row.evidence_ref ?? "{}")
      if (!receipt.executionSessionID) return false
      const actual = db.get<{ payload: string }>(sql`
        SELECT json_remove(e.payload,'$.tools') payload FROM rsi_capsule_run r
        JOIN session s ON s.id=r.session_id JOIN project p ON p.id=s.project_id AND p.replay_run_id=r.id
        JOIN session_event e ON e.session_id=s.id AND e.kind='session_control'
        WHERE r.id=${row.id} AND s.id=${receipt.executionSessionID} AND s.parent_id IS NULL
          AND json_extract(e.payload,'$.control_kind')='active_prefix_snapshot' ORDER BY e.seq LIMIT 1`)
      return memoryText(actual?.payload ?? null, plan) === memory
    })) continue
    matched.push(member)
  }

  const covered = matched.length >= (plan.basis.limits?.minEvidence ?? Infinity) &&
    assistedCoverage(matched) === "sufficient"
  const score = (mode: "assisted" | "automatic") => covered && !incomplete
    ? skillBenefitVerdict(matched, all, plan.candidateTreeOID, mode)
    : "insufficient" as const
  const assisted = score("assisted")
  const automatic = assisted === "insufficient" ? assisted : score("automatic")
  return {
    families: new Set(matched.map(m => m.familyID)),
    summary: {
      assisted, automatic, incomplete, covered,
      development: matched.filter(m => m.bucket === "hot").length,
      holdout: matched.filter(m => m.bucket !== "hot").length,
      matched: total(matched), overall: total(all),
    },
  }
}
