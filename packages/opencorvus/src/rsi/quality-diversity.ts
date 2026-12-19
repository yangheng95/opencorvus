import { publicationFamilies } from "./generalization"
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

  export function cohorts(db: Database.TxOrDb, key: string) {
    const groups = new Map<string, Elite[]>()
    const plans = db.all<{
      id: string
      frozen: string
      commit_sha: string
      state: string
    }>(sql`SELECT p.id,p.frozen,o.commit_sha,o.state
   FROM rsi_evaluation_plan p JOIN rsi_operation o ON o.id=p.op_id
   WHERE p.purpose='publication' AND p.state='passed' AND o.scope_key=${key} AND o.state IN ('promoted','activated')
   AND json_extract(o.result,'$.evaluation.critic')='approved'
   AND NOT EXISTS (SELECT 1 FROM rsi_plan_member m JOIN rsi_capsule_revision c ON c.id=m.revision_id WHERE m.plan_id=p.id AND (c.state!='eligible' OR c.expires_ms<=${Date.now()}))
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
      const families = publicationFamilies(f, EvaluationPlan.results(db, f.id))
      if (!families) continue
      const members = db.all<{ pair_id: string; revision_id: string; repeats: number; context_ref: string }>(
        sql`SELECT * FROM rsi_plan_member WHERE plan_id=${row.id} ORDER BY pair_id`,
      )
      if (!members.length || members.length !== f.capsuleRevisionIDs.length) continue
      const cohort = JSON.stringify([
        members.filter((m) => families.has(m.pair_id)).map((m) => [m.revision_id, m.repeats]),
        f.verifierRevision,
        f.modelProviderID,
        f.modelID,
        f.apiModelID,
        f.runtimeProfileID,
        f.basis.factoryRevision,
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
     (SELECT sum(l.micro) FROM rsi_budget_reservation b JOIN rsi_usage_link l USING(call_id) WHERE b.run_id=r.id AND b.state='settled') cost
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
        domains.set(
          m.pair_id,
          c.domain ??
            (c.verifier.kind === "micro_tool"
              ? "tool_compilation"
              : c.verifier.kind === "workspace"
                ? "coding"
                : "analysis"),
        )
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
        const list = groups.get(cohort) ?? []
        list.push({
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
        groups.set(cohort, list)
      }
    }
    return [...groups.values()].map(archive)
  }
  export function commits(db: Database.TxOrDb, key: string) {
    return [...new Set(cohorts(db, key).flatMap((grid) => [...grid.values()].flat().map((e) => e.commit)))]
  }
  export function parent(db: Database.TxOrDb, key: string, family: string, cycle: number, deployed: string) {
    const cells = cohorts(db, key).flatMap((grid) =>
      [...grid.values()].filter((elites) => elites[0]?.modelFamily === family),
    )
    if (!cells.length) return deployed
    const elites = cells[cycle % cells.length]!
    return elites[Math.floor(cycle / cells.length) % elites.length]!.commit
  }
}
