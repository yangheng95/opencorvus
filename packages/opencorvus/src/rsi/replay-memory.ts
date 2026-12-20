import { Database, sql } from "@/storage/db"
import { RsiDomainError } from "./types"

// The reference is derived from an authorized occurrence, never from a caller-supplied
// event ID. An existing conversation can contain answers from earlier turns.
export function initialMemoryRef(
  db: Database.TxOrDb,
  receipt: { session: string; input: string; start: number; end: number },
  projectID: string,
) {
  const ref = db.get<{ sessionID: string; seq: number; providerID: string; modelID: string }>(sql`
    SELECT s.id sessionID,e.seq,json_extract(e.payload,'$.provider_id') providerID,
           json_extract(e.payload,'$.model_id') modelID
    FROM session s JOIN project p ON p.id=s.project_id
    JOIN session_event e ON e.session_id=s.id AND e.kind='session_control'
    WHERE s.id=${receipt.session} AND s.project_id=${projectID} AND s.parent_id IS NULL AND p.replay_run_id IS NULL
      AND e.seq > (SELECT seq FROM session_event WHERE session_id=s.id AND kind='user_input'
        AND ref_id=${receipt.input} AND seq=(SELECT min(seq) FROM session_event WHERE session_id=s.id AND kind='user_input'))
      AND e.seq BETWEEN ${receipt.start} AND ${receipt.end}
      AND e.seq < (SELECT min(seq) FROM session_event WHERE session_id=s.id AND kind='session_control'
        AND json_extract(payload,'$.control_kind')='rsi_prefix')
      AND json_extract(e.payload,'$.control_kind')='active_prefix_snapshot'
    ORDER BY e.seq LIMIT 1`)
  if (!ref?.providerID || !ref.modelID) throw new RsiDomainError("workspace_unreproducible")
  return ref
}

// Only the standalone root of the active pair can see its own authorized slice.
// Keep the reference in the sealed plan, not the memory text or a live project handle.
export function replayMemorySource(runID: string, sessionID: string, projectID: string) {
  const source = Database.use((db) =>
    db.get<{ sessionID: string; projectID: string; payload: string | null }>(sql`
      SELECT s.id sessionID,s.project_id projectID,json_remove(e.payload,'$.tools') payload
      FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id)
      JOIN project p ON p.replay_run_id=r.id
      JOIN session root ON root.project_id=p.id AND root.id=r.session_id AND root.parent_id IS NULL
      LEFT JOIN session s ON s.id=json_extract(m.context_ref,'$.initialSessionMemory.sessionID')
        AND s.project_id=json_extract(m.context_ref,'$.workspace.projectID')
      LEFT JOIN session_event e ON e.session_id=s.id AND e.kind='session_control'
        AND e.seq=json_extract(m.context_ref,'$.initialSessionMemory.seq')
        AND json_extract(e.payload,'$.control_kind')='active_prefix_snapshot'
        AND json_extract(e.payload,'$.provider_id')=json_extract(m.context_ref,'$.initialSessionMemory.providerID')
        AND json_extract(e.payload,'$.model_id')=json_extract(m.context_ref,'$.initialSessionMemory.modelID')
        AND json_extract(e.payload,'$.inherited_from_session_id') IS NULL
      WHERE r.id=${runID} AND r.state='running' AND p.id=${projectID} AND root.id=${sessionID}
        AND json_type(m.context_ref,'$.initialSessionMemory')='object'`),
  )
  if (!source) return
  if (!source.payload) throw new RsiDomainError("workspace_unreproducible")
  return { sessionID: source.sessionID, projectID: source.projectID, prefix: JSON.parse(source.payload) as Record<string, unknown> }
}
