import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database, sql } from "@/storage/db"

// A completed run ID is never reused. Never reclaim a workspace merely
// because it is old or because its owner is in a different gateway database.
export async function reclaimReplayWorkspaces(signal?: AbortSignal) {
  if (signal?.aborted) return
  const root = path.resolve(os.tmpdir())
  for (const item of await fs.readdir(root, { withFileTypes: true })) {
    if (signal?.aborted) return
    if (!item.isDirectory() || item.isSymbolicLink()) continue
    const runMatch = /^oc-replay-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-[a-zA-Z0-9]{6}$/.exec(item.name)
    const checkMatch = /^oc-replay-check-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-(?:before|after)-[a-zA-Z0-9]{6}$/.exec(
      item.name,
    )
    if (!runMatch && !checkMatch) continue
    const target = path.resolve(root, item.name)
    if (path.dirname(target) !== root) continue
    const completed = runMatch
      ? Database.use((db) =>
          db.get(
            sql`SELECT 1 FROM rsi_capsule_run WHERE id=${runMatch[1]!} AND ended_ms IS NOT NULL AND state IN ('pass','fail','infra','budget','timeout','cancelled')`,
          ),
        )
      : Database.use((db) =>
          db.get(
            sql`SELECT 1 FROM rsi_operation WHERE id=${checkMatch![1]!} AND state NOT IN ('queued','running','cancelling','reconciling')`,
          ),
        )
    if (completed) await fs.rm(target, { recursive: true, force: true, maxRetries: 3 })
  }
}

const day = 86_400_000
export const retentionDays = Object.freeze({ traces: 30, quarantined: 90, diagnostics: 180 })

// Only discard optional diagnostic payloads. References, verification decisions,
// charges, comparison measurements and every event identity survive compaction.
export function applyRsiRetention(now = Date.now(), signal?: AbortSignal) {
  if (signal?.aborted) return
  return Database.immediateTransaction((db) => {
    db.run(sql`DELETE FROM rsi_conversation_message WHERE seq IN (
      SELECT m.seq FROM rsi_conversation_message m WHERE m.time_updated<${now - retentionDays.diagnostics * day}
      AND NOT EXISTS (SELECT 1 FROM rsi_operation o WHERE o.correlation_id=m.correlation_id
        AND o.state IN ('queued','running','cancelling','reconciling','staged'))
      ORDER BY m.seq LIMIT 1000)`)
    if (signal?.aborted) return
    db.run(sql`UPDATE rsi_capsule_run SET evidence_ref=json_remove(evidence_ref,'$.diff','$.transcriptRef','$.trace')
    WHERE rowid IN (SELECT r.rowid FROM rsi_capsule_run r JOIN rsi_evaluation_plan p ON p.id=r.plan_id
    JOIN rsi_operation o ON o.id=p.op_id WHERE o.state NOT IN ('queued','running','cancelling','reconciling')
    AND r.ended_ms<${now - retentionDays.traces * day}
    AND (json_type(r.evidence_ref,'$.diff') IS NOT NULL OR json_type(r.evidence_ref,'$.trace') IS NOT NULL OR json_type(r.evidence_ref,'$.transcriptRef') IS NOT NULL)
    LIMIT 1000)`)
    if (signal?.aborted) return
    db.run(sql`UPDATE rsi_audit_log SET details=json_remove(details,'$.diagnostic','$.debug','$.trace','$.stack')
   WHERE id IN (SELECT a.id FROM rsi_audit_log a JOIN rsi_event e ON e.audit_id=a.id JOIN rsi_operation o ON e.op_id=o.id
   WHERE a.time_created<CASE WHEN o.state='rejected' THEN ${now - retentionDays.quarantined * day} ELSE ${now - retentionDays.diagnostics * day} END
   AND (json_type(a.details,'$.diagnostic') IS NOT NULL OR json_type(a.details,'$.debug') IS NOT NULL OR json_type(a.details,'$.trace') IS NOT NULL OR json_type(a.details,'$.stack') IS NOT NULL)
   LIMIT 1000)`)
  })
}
