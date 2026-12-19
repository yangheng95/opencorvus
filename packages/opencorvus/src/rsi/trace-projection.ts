import { Database, sql } from "@/storage/db"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { rsiScopeKey, type RsiScope } from "./types"

// Use the same interval for eligibility, model evidence and the operator's counts.
export function observationWindow(scopeKey: string, sinceMs: number, throughMs: number) {
  return sql`observations AS (
    SELECT o.idem occurrence, p.id project, o.created_ms at_ms, o.result,
      json_extract(o.request,'$.kind') kind,
      coalesce(json_extract(o.result,'$.terminal'),'unknown') terminal
    FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
    WHERE o.kind='observe' AND o.state='done' AND p.replay_run_id IS NULL
      AND ${scopeKey === "global" ? sql`1` : sql`o.scope_key=${scopeKey}`}
      AND o.created_ms > ${sinceMs} AND o.created_ms <= ${throughMs}
  ), successful AS (
    SELECT * FROM observations WHERE terminal IN ('completed','resolved','accepted')
  ), signals AS (
    SELECT o.occurrence, o.project, o.at_ms, e.id, e.session_id, e.fingerprint, e.kind, e.severity
    FROM successful o JOIN rsi_friction_event e
      ON e.occurrence_id=o.occurrence AND e.project_id=o.project
    WHERE e.kind IN ('verified_error_recovery','verifier_rejection_recovery',
      'repeat_execution','post_edit_correction','skill_contract_failure','prefix_cache_regression')
  ), qualified_signals AS (
    SELECT s.*, r.id revision
    FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id
    JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') j JOIN signals s ON s.occurrence=j.value
    WHERE r.scope_key=${scopeKey} AND f.bucket='hot' AND r.state='eligible' AND r.expires_ms>${throughMs}
  )`
}

// Only the authorized development turns are public. Verifiers, solutions,
// unrelated messages and the rest of the source Session stay in the Kernel.
export function developmentEvidence(input: {
  scope: RsiScope
  projectID?: string | null
  sessionID?: string
  occurrenceID?: string
  window?: { sinceMs: number; throughMs: number }
}) {
  const key = rsiScopeKey(input.scope, input.projectID)
  const window = input.window
  return Database.use((db) =>
    db
      .all<{
        id: string
        projectID: string
        turns: string
        kind: string
        fingerprint: string
        sessionID: string
        occurrenceID: string
        parts: string
      }>(
        sql`
 ${window ? sql`WITH ${observationWindow(key, window.sinceMs, window.throughMs)}` : sql.empty()}
 SELECT DISTINCT r.id,e.project_id projectID,json_extract(r.spec_ref,'$.turns') turns,e.kind,e.fingerprint,e.session_id sessionID,e.occurrence_id occurrenceID,
 (SELECT json_group_array(json_object('tool',json_extract(q.data,'$.tool'),'outcome',json_extract(o.data,'$.outcome'),'exit',json_extract(o.data,'$.metadata.exit')))
  FROM json_each(e.evidence,'$.parts') part JOIN tool_part_request q ON q.id=part.value JOIN tool_part_outcome o ON o.request_part_id=q.id) parts
 FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id
 JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') j JOIN rsi_friction_event e ON e.occurrence_id=j.value
 ${window ? sql`JOIN qualified_signals s ON s.id=e.id AND s.revision=r.id` : sql.empty()}
 WHERE r.scope_key=${key} AND f.bucket='hot' AND r.state='eligible' AND r.expires_ms>${window?.throughMs ?? Date.now()}
 AND (${input.sessionID ?? null} IS NULL OR e.session_id=${input.sessionID ?? null})
 AND (${input.occurrenceID ?? null} IS NULL OR e.occurrence_id=${input.occurrenceID ?? null})
 AND (${input.projectID ?? null} IS NULL OR e.project_id=${input.projectID ?? null}) ORDER BY r.id LIMIT 20`,
      )
      .map((row) => ({ ...row, turns: sanitizeMemoryText(row.turns) })),
  )
}
