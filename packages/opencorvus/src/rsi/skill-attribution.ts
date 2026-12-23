import { intervention } from "./skill-exposure"
import { EvaluationPlan, type FrozenPlan } from "./evaluation-plan"
import { Database, sql } from "@/storage/db"
import type { Message } from "@/session/message"
import { RsiSkillUsageEventTable } from "./rsi.sql"
import type { ResolvedGenomeSkill } from "./effective-genome"
import type { Outcome } from "./friction-collector"

export namespace SkillAttribution {
  export function wilsonLowerBound(wins: number, trials: number, z = 1.96): number {
    if (trials <= 0 || wins <= 0) return 0
    const p = Math.min(1, wins / trials)
    const denom = 1 + (z * z) / trials
    const center = p + (z * z) / (2 * trials)
    const margin = z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))
    return Math.max(0, (center - margin) / denom)
  }
  export function record(db: Database.TxOrDb, tool: Message.ToolPart) {
    if (tool.state.status !== "completed" || !["skill", "mission_skill"].includes(tool.tool)) return
    const { genomeBundle, name, file } = tool.state.metadata
    if (typeof name !== "string" || file !== undefined || typeof genomeBundle !== "string") return
    const row = db.get<{ seq: number; parent: string; pin: string; project_id: string }>(sql`
   SELECT e.seq,json_extract(m.data,'$.parentID') parent,s.project_id,p.payload pin
   FROM session_event e JOIN message m ON m.id=${tool.messageID} AND m.session_id=e.session_id
   JOIN session s ON s.id=e.session_id JOIN session_event p ON p.session_id=e.session_id AND p.kind='session_control'
    AND json_extract(p.payload,'$.control_kind')='genome_pin'
   WHERE e.kind='tool_result' AND e.ref_id=${tool.id} AND e.session_id=${tool.sessionID}
   ORDER BY p.seq DESC LIMIT 1`)
    if (!row) return
    const pin = JSON.parse(row.pin)
    if (pin.replay_run_id) return
    const source = tool.state.metadata.genomeSource
    if (source !== "project" && source !== "global") return
    const activation = source === "global" ? pin.global_activation_id : pin.project_activation_id
    if (!activation || !row.parent) return
    db.insert(RsiSkillUsageEventTable)
      .values({
        session_id: tool.sessionID,
        part_id: tool.id,
        occurrence_id: JSON.stringify([tool.sessionID, row.parent]),
        scope_key: source === "global" ? "global" : "project:" + row.project_id,
        activation_id: activation,
        bundle_oid: genomeBundle,
        skill_name: name,
        outcome_seq: row.seq,
        evidence_ref: JSON.stringify({
          message: tool.messageID,
          part: tool.id,
          required: tool.state.metadata.genomeRequirements,
        }),
      })
      .onConflictDoNothing()
      .run()
  }
  export function associate(db: Database.TxOrDb, sessionID: string, occurrenceID: string, rows: Outcome[]) {
    const links: { bundle: string; load: string; use: string; verification: string; accepted: boolean }[] = []
    for (const row of rows) {
      if (row.tool !== "skill" && row.tool !== "mission_skill") continue
      const load = db.get<{ bundle_oid: string; evidence_ref: string }>(
        sql`SELECT bundle_oid,evidence_ref FROM rsi_skill_usage_event WHERE session_id=${sessionID} AND part_id=${row.part}`,
      )
      if (!load) continue
      db.run(
        sql`UPDATE rsi_skill_usage_event SET occurrence_id=${occurrenceID} WHERE session_id=${sessionID} AND part_id=${row.part}`,
      )
      const tools: string[] = JSON.parse(load.evidence_ref).required ?? []
      // For procedural guidance the load itself is the use. Only a later receipt can verify it.
      const uses = tools.length ? rows.filter((x) => x.seq > row.seq && tools.includes(x.tool)) : [row]
      const pending = new Set(tools)
      let completeAt = row.seq
      for (const use of uses) {
        if (use.ok && pending.delete(use.tool)) completeAt = use.seq
      }
      if (pending.size) continue
      for (const use of uses) {
        if (tools.length) use.bundle = load.bundle_oid
        if (!use.ok) continue
        const check = rows.find((x) => x.seq > row.seq && x.seq >= completeAt && x.seq >= use.seq && x.verification)
        if (check)
          links.push({
            bundle: load.bundle_oid,
            load: row.part,
            use: use.part,
            verification: check.part,
            accepted: check.verification === "accepted",
          })
      }
    }
    return links
  }
  export function paired(samples: readonly { pair: string; withSkill: boolean; withoutSkill: boolean }[]) {
    return {
      samples: samples.map((x) => x.pair),
      delta: samples.length
        ? samples.reduce((sum, x) => sum + Number(x.withSkill) - Number(x.withoutSkill), 0) / samples.length
        : null,
    }
  }
  export function metricsBatch(db: Database.TxOrDb, scope: string, skills: readonly ResolvedGenomeSkill[]) {
    const out = new Map<string, ReturnType<typeof metrics>>()
    if (!skills.length) return out
    const oids = [...new Set(skills.map((skill) => skill.bundleKey))]
    const oidList = sql.join(
      oids.map((oid) => sql`${oid}`),
      sql`,`,
    )
    const loadRows = db.all<{ bundle_oid: string; n: number; last: number | null }>(sql`
      SELECT u.bundle_oid, count(*) n, max(e.time_created) last
      FROM rsi_skill_usage_event u
      JOIN session_event e ON e.session_id=u.session_id AND e.seq=u.outcome_seq
      WHERE u.scope_key=${scope} AND u.bundle_oid IN (${oidList})
      GROUP BY u.bundle_oid`)
    const loadsByOid = new Map(loadRows.map((row) => [row.bundle_oid, row]))

    const linkRows = db.all<{ bundle: string; n: number; wins: number }>(sql`
      SELECT json_extract(j.value,'$.bundle') bundle,
        count(distinct o.id) n,
        count(distinct CASE WHEN json_extract(j.value,'$.accepted') THEN o.id END) wins
      FROM rsi_operation o, json_each(o.result,'$.links') j
      JOIN rsi_skill_usage_event u
        ON u.occurrence_id=o.idem AND u.part_id=json_extract(j.value,'$.load') AND u.scope_key=${scope}
      WHERE o.kind='observe' AND json_extract(j.value,'$.bundle') IN (${oidList})
      GROUP BY json_extract(j.value,'$.bundle')`)
    const linksByOid = new Map(linkRows.map((row) => [row.bundle, row]))

    const planRows = db.all<{ bundle_oid: string; frozen: string }>(sql`
      SELECT json_extract(p.frozen,'$.bundleOID') bundle_oid, p.frozen
      FROM rsi_evaluation_plan p
      JOIN rsi_operation op ON p.op_id=op.id
      WHERE op.scope_key=${scope} AND p.purpose='ablation'
        AND p.state IN ('passed','regressed')
        AND json_extract(p.frozen,'$.bundleOID') IN (${oidList})`)
    const plansByOid = new Map<string, string[]>()
    for (const row of planRows) {
      const list = plansByOid.get(row.bundle_oid)
      if (list) list.push(row.frozen)
      else plansByOid.set(row.bundle_oid, [row.frozen])
    }

    for (const oid of oids) {
      const loads = loadsByOid.get(oid) ?? { n: 0, last: null }
      const links = linksByOid.get(oid) ?? { n: 0, wins: 0 }
      const plans = plansByOid.get(oid) ?? []
      const causal = paired(
        plans.flatMap((frozen) => {
          const plan: FrozenPlan = JSON.parse(frozen)
          const rows = EvaluationPlan.results(db, plan.id)
          const measured = intervention(plan, rows)
          return rows
            .filter((r) => r.arm === "base" && measured.families.has(r.pair_id))
            .flatMap((a) => {
              const b = rows.find((r) => r.arm === "candidate" && r.rep === a.rep && r.pair_id === a.pair_id)
              return b ? [{ pair: a.id, withSkill: a.state === "pass", withoutSkill: b.state === "pass" }] : []
            })
        }),
      )
      out.set(oid, {
        bundleOID: oid,
        invocations: loads.n,
        lastUsedAt: loads.last,
        associations: links.n,
        helpedCount: links.wins,
        failedCount: links.n - links.wins,
        winRate: links.n ? links.wins / links.n : null,
        contribution: causal.delta,
        pairedSamples: causal.samples.length,
      })
    }
    return out
  }

  export function metrics(db: Database.TxOrDb, scope: string, skill: ResolvedGenomeSkill) {
    return metricsBatch(db, scope, [skill]).get(skill.bundleKey)!
  }
}

export const { wilsonLowerBound } = SkillAttribution
