import { Database, sql } from "@/storage/db"
import { RsiOperationTable } from "./rsi.sql"
import { deployment } from "./operator-policy"

// The observation and the source authorization may arrive in either order.
// Only the live development revision can schedule its exact observation.
export function enqueueLearning(db: Database.TxOrDb, id: string) {
  const obs = db.get<{ opID: string; scope: string; projectID: string; sessionID: string }>(sql`
 SELECT o.id opID,o.scope_key scope,e.project_id projectID,e.session_id sessionID
 FROM rsi_operation o JOIN rsi_friction_event e ON e.occurrence_id=o.idem
 JOIN rsi_genome_pointer p ON p.scope_key=o.scope_key
 WHERE o.kind='observe' AND o.idem=${id} AND json_extract(p.policy,'$.autoEvolveEnabled')=1
 AND e.kind IN ('verified_error_recovery','verifier_rejection_recovery')
 AND EXISTS(SELECT 1 FROM rsi_capsule_revision c JOIN rsi_family f ON f.id=c.family_id,json_each(c.spec_ref,'$.sourceOccurrenceIDs') j
 WHERE j.value=o.idem AND f.bucket='hot' AND c.state='eligible' AND c.scope_key=o.scope_key AND c.expires_ms>${Date.now()})`)
  if (!obs) return
  const { opID, scope } = obs
  const at = Date.now()
  const expected = deployment(db, scope)
  if (expected) {
    const idem = "crystallize:" + opID
    const scheduled = db
      .insert(RsiOperationTable)
      .values({
        id: crypto.randomUUID(),
        scope_key: scope,
        correlation_id: opID,
        idem,
        kind: "evolve",
        request: {
          scope: "project",
          projectID: obs.projectID,
          expected,
          idempotencyKey: idem,
          mode: "crystallize",
          automatic: true,
          sessionID: obs.sessionID,
          occurrenceID: id,
          maxTier: 2,
        },
        state: "queued",
        phase: "queued",
        due_ms: at,
        created_ms: at,
        updated_ms: at,
      })
      .onConflictDoNothing()
      .returning()
      .get()
    if (scheduled)
      Database.effect(async () => {
        const { GatewayRsiDaemon } = await import("./gateway-daemon")
        GatewayRsiDaemon.wake(scheduled)
      })
  }
}
