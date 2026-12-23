import { Database, sql } from "@/storage/db"
import { RsiAssetKindSchema, RsiCriticVerdictSchema, RsiGenerationOriginSchema, RsiTierSchema } from "./types"

const day = 86_400_000
const reasons = new Set([
  "curated_noop",
  "curated_no_qualified_evidence",
  "curated_evidence_truncated",
  "no_proposal",
  "no_changes",
  "approval_rejected",
  "critic_rejected",
  "critic_inconclusive",
  "insufficient_evidence",
  "skill_memory_unproven",
  "skill_intervention_unproven",
  "skill_benefit_unproven",
  "evaluation_incomplete",
  "module_scope_exceeded",
  "tier_exceeded",
  "invalid_genome",
  "policy_self_expansion",
  "cross_module_invariant_failed",
  "prefix_budget_exceeded",
  "skill_tool_unresolved",
  "builtin_tool_evolution_disabled",
  "hook_dependency_conflict",
  "duplicate_instruction_block",
  "rolled_back",
  "circuit_breaker_rollback",
  "recovered_from_corruption",
])

// Project only categorical fields. A rollback activates a replacement, so
// its own commit and the audit's change list describe the wrong generation.
export function reflectiveLessons(scopeKey: string, correlationID: string, now = Date.now()) {
  const rows = Database.use((db) =>
    db.all<{
      kind: "noop" | "rejected" | "rollback" | "circuit_break"
      reason: string
      modules: string
      tier: number | null
      origin: string | null
      verdict: string | null
      at: number
    }>(sql`
    SELECT CASE WHEN o.state='activated' THEN o.kind ELSE o.state END kind,
      json_extract(o.result,'$.reasonCode') reason,a.time_created at,
      CASE WHEN g.commit_sha IS NOT NULL THEN
        (SELECT json_group_array(json_extract(value,'$.kind')) FROM json_each(g.changed_assets))
        WHEN o.state='activated' THEN '[]' ELSE a.modules END modules,
      g.tier,g.origin,g.critic_verdict verdict
    FROM rsi_event e JOIN rsi_operation o ON o.id=e.op_id
    JOIN rsi_audit_log a ON a.id=e.audit_id AND a.scope_key=o.scope_key
    LEFT JOIN rsi_activation current ON current.id=o.id AND current.scope_key=o.scope_key
    LEFT JOIN rsi_activation withdrawn ON withdrawn.id=current.prior_id AND withdrawn.scope_key=o.scope_key
    LEFT JOIN rsi_genome_generation g ON g.scope_key=o.scope_key AND g.commit_sha=
      CASE WHEN o.state='activated' THEN withdrawn.commit_sha ELSE o.commit_sha END
    WHERE o.scope_key=${scopeKey} AND o.correlation_id!=${correlationID}
      AND a.time_created BETWEEN ${now - 30 * day} AND ${now}
      AND ((o.state IN ('noop','rejected') AND a.status=o.state AND o.kind IN ('evolve','edit','skill','revert'))
        OR (o.state='activated' AND o.kind IN ('rollback','circuit_break') AND e.kind IN ('rollback','breaker')))
    ORDER BY e.seq DESC LIMIT 128`),
  )
  function project(row: (typeof rows)[number]) {
    const kinds: unknown[] = JSON.parse(row.modules)
    const modules = RsiAssetKindSchema.options.filter((kind) => kinds.includes(kind))
    return {
      kind: row.kind,
      reasonCode: reasons.has(row.reason) ? row.reason : row.kind,
      modules,
      tier: RsiTierSchema.safeParse(row.tier).data ?? null,
      origin: RsiGenerationOriginSchema.safeParse(row.origin).data ?? null,
      criticVerdict: RsiCriticVerdictSchema.safeParse(row.verdict).data ?? null,
      count: 1,
      ageDays: Math.floor((now - row.at) / day),
    }
  }
  const groups = new Map<string, ReturnType<typeof project>>()
  for (const row of rows) {
    const lesson = project(row)
    const key = JSON.stringify([lesson.kind, lesson.reasonCode, lesson.modules, lesson.tier])
    const prior = groups.get(key)
    if (prior) prior.count++
    else if (groups.size < 8) groups.set(key, lesson)
  }
  return [...groups.values()]
}
