import { currentEvidence } from "./evidence-projection"
import { VerifierRegistry } from "./verifiers/registry"
import { eligibleFamilies } from "./project-skill-benefit"
import { EvaluationPlan } from "./evaluation-plan"
import { sql, type Database } from "@/storage/db"
import { RsiDomainError, type RsiDomainSchema } from "./types"
import type { FrozenPlan } from "./evaluation-plan"
import type { CapsuleRevision } from "./eval-bank"
import type z from "zod"

export interface BehaviorCell {
  domain: z.infer<typeof RsiDomainSchema>
  efficiency: "high" | "balanced" | "quality_first"
  modelFamily: string
}
export interface Elite extends Omit<BehaviorCell, "efficiency"> {
  commit: string
  comparisonCohort: string
  status: string
  complete: boolean
  quality: number
  gain: number
  cost: number
  costRatio: number
  prefix: number
  prefixRatio: number
}

type Environment = Pick<
  FrozenPlan,
  "modelProviderID" | "modelID" | "apiModelID" | "runtimeProfileID" | "verifierRevision"
> &
  Pick<FrozenPlan["basis"], "factoryRevision">

export function ucbScore(fitness: number, visits: number, totalVisits: number) {
  return fitness + Math.sqrt((2 * Math.log(totalVisits + 2)) / (visits + 1))
}

function fitness(elite: Elite) {
  const clamp = (x: number, max = 1) => Math.min(max, Math.max(0, x))
  const inverse = (ratio: number) => clamp(1 / Math.max(0.5, ratio), 1.5) / 1.5
  const gainBonus = clamp(elite.gain, 0.5) * 0.4
  return clamp(
    0.5 * clamp(elite.quality) +
      0.2 * inverse(elite.costRatio) +
      0.15 * inverse(elite.prefixRatio) +
      0.15 * Math.min(1, gainBonus / 0.2),
  )
}

export namespace QualityDiversity {
  export function cell(x: Elite): BehaviorCell | undefined {
    if (!x.complete || !["activated", "promoted"].includes(x.status) || x.gain < 0) return
    const efficiency =
      x.costRatio <= 0.85 && x.prefixRatio <= 1
        ? "high"
        : x.costRatio <= 1.05 && x.prefixRatio <= 1.03
          ? "balanced"
          : x.gain >= 0.03 && x.costRatio <= 1.2
            ? "quality_first"
            : undefined
    if (efficiency) return { domain: x.domain, efficiency, modelFamily: x.modelFamily }
  }
  export function archive(items: Elite[]) {
    if (items.some((x) => !x.comparisonCohort || x.comparisonCohort !== items[0]!.comparisonCohort))
      throw new RsiDomainError("comparison_cohort_required")
    const cells = new Map<string, Elite[]>()
    for (const item of items) {
      const location = cell(item)
      if (!location) continue
      const key = JSON.stringify(location)
      const entries = cells.get(key) ?? []
      entries.push(item)
      cells.set(key, entries)
    }
    for (const [key, entries] of cells) {
      const winners = new Map<string, Elite>()
      for (const score of [(x: Elite) => -x.quality, (x: Elite) => x.cost, (x: Elite) => x.prefix]) {
        const best = entries.toSorted((a, b) => score(a) - score(b) || a.commit.localeCompare(b.commit))[0]!
        winners.set(best.commit, best)
      }
      cells.set(key, [...winners.values()])
    }
    return cells
  }

  function cohortArchives(db: Database.TxOrDb, key: string) {
    const groups = new Map<string, { environment: Environment; elites: Elite[] }>()
    const plans = db.all<{
      id: string
      frozen: string
      commit_sha: string
      state: string
    }>(sql`SELECT p.id,p.frozen,o.commit_sha,o.state
   FROM rsi_evaluation_plan p JOIN rsi_operation o ON o.id=p.op_id
   WHERE p.purpose='publication' AND p.state='passed' AND o.scope_key=${key} AND o.state IN ('promoted','activated')
   AND json_extract(o.result,'$.evaluation.critic')='approved'
   AND NOT EXISTS (SELECT 1 FROM rsi_plan_member m JOIN rsi_capsule_revision c ON c.id=m.revision_id WHERE m.plan_id=p.id AND (NOT (${currentEvidence}) OR c.state!='eligible' OR c.expires_ms<=${Date.now()}))
   AND NOT EXISTS (SELECT 1 FROM rsi_budget_reservation b WHERE b.op_id=o.id AND b.state NOT IN ('settled','released'))
   AND NOT EXISTS(SELECT 1 FROM rsi_activation old JOIN rsi_activation next ON next.prior_id=old.id
    JOIN rsi_operation restore ON restore.id=next.id WHERE old.scope_key=o.scope_key AND old.commit_sha=o.commit_sha AND restore.kind IN ('rollback','circuit_break'))
   AND NOT EXISTS (SELECT 1 FROM rsi_operation undo JOIN rsi_activation target
     ON target.id=json_extract(undo.request,'$.revertedActivationID') AND target.scope_key=undo.scope_key
     WHERE undo.kind='revert' AND undo.state IN ('activated','promoted') AND undo.scope_key=o.scope_key
       AND target.commit_sha=o.commit_sha)
   ORDER BY p.rowid DESC`)
    for (const row of plans) {
      const f: FrozenPlan = JSON.parse(row.frozen)
      const rows = EvaluationPlan.results(db, f.id)
      const families = eligibleFamilies(db, f, rows)
      if (!families) continue
      const members = db.all<{ pair_id: string; revision_id: string; repeats: number; context_ref: string }>(
        sql`SELECT * FROM rsi_plan_member WHERE plan_id=${row.id} ORDER BY pair_id`,
      )
      if (!members.length || members.length !== f.capsuleRevisionIDs.length) continue
      const environment = {
        verifierRevision: f.verifierRevision,
        modelProviderID: f.modelProviderID,
        modelID: f.modelID,
        apiModelID: f.apiModelID,
        runtimeProfileID: f.runtimeProfileID,
        factoryRevision: f.basis.factoryRevision,
      }
      const cohort = JSON.stringify([
        members.filter((m) => families.has(m.pair_id)).map((m) => [m.revision_id, m.repeats]),
        ...Object.values(environment),
        f.basis.configRevision,
        f.basis.globalBase.activationID,
        f.basis.deploymentBase.activationID,
      ])
      const runs = db.all<{
        arm: string
        state: string
        pair_id: string
        evidence_ref: string
        cost: number | null
      }>(sql`SELECT r.arm,r.state,r.pair_id,r.evidence_ref,
     (SELECT sum(coalesce(l.micro,res.resolved_micro)) FROM rsi_budget_reservation b
      LEFT JOIN rsi_usage_link l USING(call_id)
      LEFT JOIN rsi_budget_resolution res ON res.call_id=b.call_id AND res.kind='settle_uncertain'
      WHERE b.run_id=r.id AND b.state='settled') cost
     FROM rsi_capsule_run r WHERE plan_id=${row.id}`)
      const complete = runs.filter((r) => ["pass", "fail"].includes(r.state))
      if (
        complete.length !== members.reduce((n, m) => n + 2 * m.repeats, 0) ||
        complete.some((r) => r.cost === null || !JSON.parse(r.evidence_ref).prefixes?.length)
      )
        continue
      const domains = new Map<string, BehaviorCell["domain"]>()
      for (const m of members) {
        if (!families.has(m.pair_id)) continue
        const c: CapsuleRevision = JSON.parse(m.context_ref)
        domains.set(m.pair_id, c.domain ?? VerifierRegistry.defaultDomain(c.verifier.kind))
      }
      for (const domain of new Set(domains.values())) {
        function metrics(arm: string) {
          const all = runs.filter((r) => r.arm === arm && domains.get(r.pair_id) === domain)
          const finished = all.filter((r) => r.state === "pass" || r.state === "fail")
          const wins = finished.filter((r) => r.state === "pass").length
          const tokens = finished
            .flatMap(
              (r) =>
                JSON.parse(r.evidence_ref).prefixes.map(
                  (p: { totalPrefixTokens: number }) => p.totalPrefixTokens,
                ) as number[],
            )
            .sort((a, b) => a - b)
          return {
            quality: wins / finished.length,
            cost: wins ? all.reduce((sum, r) => sum + (r.cost ?? 0), 0) / wins : Infinity,
            prefix: tokens[Math.ceil(tokens.length * 0.95) - 1]!,
          }
        }
        const a = metrics("base"),
          b = metrics("candidate")
        const ratio = (x: number, y: number) => (x === y ? 1 : x / y)
        const group = groups.get(cohort) ?? { environment, elites: [] }
        group.elites.push({
          domain,
          modelFamily: f.basis.modelFamily,
          commit: row.commit_sha,
          comparisonCohort: cohort,
          status: row.state,
          complete: true,
          ...b,
          gain: b.quality - a.quality,
          costRatio: ratio(b.cost, a.cost),
          prefixRatio: ratio(b.prefix, a.prefix),
        })
        groups.set(cohort, group)
      }
    }
    return [...groups.values()].map(({ environment, elites }) => ({ environment, grid: archive(elites) }))
  }
  export function cohorts(db: Database.TxOrDb, key: string) {
    return cohortArchives(db, key).map(({ grid }) => grid)
  }
  export function commits(db: Database.TxOrDb, key: string) {
    return [...new Set(cohorts(db, key).flatMap((grid) => [...grid.values()].flat().map((e) => e.commit)))]
  }
  export function parent(
    db: Database.TxOrDb,
    key: string,
    family: string,
    cycle: number,
    deployed: string,
    env: Partial<Environment> = {},
  ) {
    const candidates = cohortArchives(db, key)
      .map(({ environment, grid }) => ({
        environment,
        elites: [...grid.values()].flat().filter((e) => e.modelFamily === family),
      }))
      .filter(({ elites }) => elites.length)
    if (!candidates.length) return deployed
    const fields = Object.keys(env) as (keyof Environment)[]
    const matching = candidates.filter(({ environment }) =>
      fields.every((field) => env[field] === undefined || environment[field] === env[field]),
    )
    const best = new Map<string, number>()
    for (const { elites } of matching.length ? matching : candidates)
      for (const elite of elites) best.set(elite.commit, Math.max(best.get(elite.commit) ?? 0, fitness(elite)))

    // One visit per evolve operation, even when an elite won multiple cells.
    const visits = new Map<string, number>()
    let total = 0
    for (const { parent, n } of db.all<{ parent: string; n: number }>(sql`
      SELECT json_extract(basis,'$.searchParent') parent, count(*) n FROM rsi_operation
      WHERE scope_key=${key} AND kind='evolve' AND json_extract(basis,'$.searchParent') IS NOT NULL
      GROUP BY json_extract(basis,'$.searchParent')`)) {
      if (!best.has(parent)) continue
      visits.set(parent, n)
      total += n
    }
    const ranked = [...best].map(([commit, score]) => ({
      commit,
      ucb: ucbScore(score, visits.get(commit) ?? 0, total),
    }))
    const highest = Math.max(...ranked.map((e) => e.ucb))
    const tied = ranked
      .filter((e) => highest - e.ucb <= 1e-9)
      .map((e) => e.commit)
      .sort()
    return tied[cycle % tied.length]!
  }
}
