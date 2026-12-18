import { Database, sql } from "@/storage/db"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { rsiScopeKey, type RsiScope } from "./types"

// Only the authorized development turns are public. Verifiers, solutions,
// unrelated messages and the rest of the source Session stay in the Kernel.
export function developmentEvidence(input: {
  scope: RsiScope
  projectID?: string | null
  sessionID?: string
  occurrenceID?: string
}) {
  const key = rsiScopeKey(input.scope, input.projectID)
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
 SELECT DISTINCT r.id,e.project_id projectID,json_extract(r.spec_ref,'$.turns') turns,e.kind,e.fingerprint,e.session_id sessionID,e.occurrence_id occurrenceID,
 (SELECT json_group_array(json_object('tool',json_extract(q.data,'$.tool'),'outcome',json_extract(o.data,'$.outcome'),'exit',json_extract(o.data,'$.metadata.exit')))
  FROM json_each(e.evidence,'$.parts') part JOIN tool_part_request q ON q.id=part.value JOIN tool_part_outcome o ON o.request_part_id=q.id) parts
 FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id
 JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') j JOIN rsi_friction_event e ON e.occurrence_id=j.value
 WHERE r.scope_key=${key} AND f.bucket='hot' AND r.state='eligible' AND r.expires_ms>${Date.now()}
 AND (${input.sessionID ?? null} IS NULL OR e.session_id=${input.sessionID ?? null})
 AND (${input.occurrenceID ?? null} IS NULL OR e.occurrence_id=${input.occurrenceID ?? null})
 AND (${input.projectID ?? null} IS NULL OR e.project_id=${input.projectID ?? null}) ORDER BY r.id LIMIT 20`,
      )
      .map((row) => ({ ...row, turns: sanitizeMemoryText(row.turns) })),
  )
}
