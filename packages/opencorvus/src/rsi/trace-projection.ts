import { currentEvidence } from "./evidence-projection"
import { Database, sql } from "@/storage/db"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { assistantAcceptsInputSql } from "@/session/reply-boundary"
import { RsiDomainError, rsiScopeKey, type RsiScope } from "./types"

const settledWindow = sql`kind='evolve' AND json_extract(request,'$.automatic')=1
  AND json_extract(request,'$.curation.curationOperationID') IS NULL
  AND ((json_extract(request,'$.mode')='curate' AND state IN ('done','noop','cancelled'))
    OR (json_extract(request,'$.mode') IN ('evolve','crystallize','prune')
      AND state IN ('activated','promoted','noop','rejected','cancelled')))`

export function lastSettledCurationWatermarkMs(db: Database.TxOrDb, scopeKey: string) {
  return db.get<{ lastAt: number | null }>(sql`SELECT max(created_ms) lastAt FROM rsi_operation
    WHERE scope_key=${scopeKey} AND ${settledWindow} AND json_extract(result,'$.retiredProjectGeneration') IS NULL`)!.lastAt
}

export type ObservationWindow = { sinceMs: number; throughMs: number; operationID?: string }

function scopeObservations(scopeKey: string) {
  return sql`FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
    WHERE o.kind='observe' AND o.state='done' AND p.replay_run_id IS NULL
      AND json_extract(o.result,'$.retiredProjectGeneration') IS NULL
      ${scopeKey === "global" ? sql.empty() : sql`AND o.scope_key=${scopeKey} AND p.id=${scopeKey.slice("project:".length)}`}`
}

// Store even an empty upper boundary. Only a window with this receipt can
// distinguish late arrivals from observations consumed at the same millisecond.
export function admitWindow(db: Database.TxOrDb, op: { id: string; scope_key: string; created_ms: number }) {
  const window = { sinceMs: lastSettledCurationWatermarkMs(db, op.scope_key) ?? 0, throughMs: op.created_ms }
  db.run(sql`UPDATE rsi_operation SET result=json_set(coalesce(result,'{}'),'$.window',json(${JSON.stringify(window)}))
    WHERE id=${op.id}`)
  db.run(sql`INSERT INTO rsi_evidence_edge(op_id,src,rel,dst)
    SELECT ${op.id},${op.scope_key},'window_boundary',o.id ${scopeObservations(op.scope_key)}
      AND o.created_ms=${op.created_ms}`)
  return window
}

export function parentWindow(parentID: string, scopeKey: string, correlationID: string): ObservationWindow {
  const row = Database.use((db) =>
    db.get<{ sinceMs: number; throughMs: number }>(sql`
    SELECT json_extract(result,'$.window.sinceMs') sinceMs, json_extract(result,'$.window.throughMs') throughMs
    FROM rsi_operation WHERE id=${parentID} AND scope_key=${scopeKey} AND correlation_id=${correlationID}
      AND kind='evolve' AND json_extract(request,'$.mode')='curate' AND state='done'`),
  )
  if (!row || !Number.isSafeInteger(row.sinceMs) || !Number.isSafeInteger(row.throughMs))
    throw new RsiDomainError("invalid_request")
  return { ...row, operationID: parentID }
}

// A new requirement can introduce another file. Only repeated changes to the
// same verified deliverable are a revision signal, never a verdict on intent.
const revisedDelivery = sql`EXISTS (
  SELECT 1 FROM json_each(r.spec_ref,'$.sourceOccurrenceIDs') src
  JOIN successful turn ON turn.occurrence=src.value AND turn.session_id=last.session_id
  JOIN session_event e ON e.session_id=turn.session_id AND e.kind='assistant_turn'
    AND e.seq BETWEEN json_extract(turn.result,'$.from_seq') AND json_extract(turn.result,'$.through_seq')
  JOIN message m ON m.id=e.ref_id AND m.session_id=e.session_id AND json_type(m.data,'$.copySources') IS NULL
    AND ${assistantAcceptsInputSql({ data: sql`m.data`, userMessageID: sql`turn.user_message_id` })}
  JOIN part p ON p.message_id=m.id AND json_extract(p.data,'$.type')='patch'
  JOIN json_each(p.data,'$.files') file
  JOIN json_each(r.spec_ref,'$.transition.success.checks') checked
    ON json_extract(checked.value,'$.path')=file.value AND json_extract(checked.value,'$.pass')=1
  GROUP BY file.value
  HAVING count(DISTINCT turn.user_message_id)>1 AND count(DISTINCT m.id)>1
    AND max(turn.occurrence=last.occurrence)=1
)`

// A failed command and the next completed command may have different arguments
// or even use different programs. Only expose their exit statuses, never either
// command. Their order alone cannot prove a repair or a correct deliverable.
const commandSequences = sql`
  SELECT s.observation_id,s.occurrence,s.session_id,s.project,s.at_ms,
    json_extract(t.data,'$.metadata.exit') status, q.time_created started,
    lag(json_extract(t.data,'$.metadata.exit')) OVER steps previous,
    lag(t.time_created) OVER steps previous_end
  FROM successful s JOIN session owner ON owner.id=s.session_id AND owner.project_id=s.project
  JOIN session_event e ON e.session_id=s.session_id AND e.kind='tool_result'
    AND e.seq BETWEEN json_extract(s.result,'$.from_seq') AND json_extract(s.result,'$.through_seq')
  JOIN tool_part_request q ON q.id=e.ref_id AND json_extract(q.data,'$.tool')='bash'
  JOIN message m ON m.id=q.message_id AND m.session_id=s.session_id
  JOIN tool_part_outcome t ON t.request_part_id=q.id
  WHERE json_array_length(s.result,'$.failed')>0 AND json_array_length(s.result,'$.verified')>0
    AND json_extract(owner.metadata,'$.rsiRunID') IS NULL AND json_type(m.data,'$.copySources') IS NULL
    AND (s.kind!='session' OR json_extract(m.data,'$.parentID')=s.user_message_id)
    AND q.id IN (SELECT value FROM json_each(s.result,
      CASE WHEN json_extract(t.data,'$.metadata.exit')=0 THEN '$.verified' ELSE '$.failed' END))
    AND json_extract(t.data,'$.outcome')='completed' AND json_type(t.data,'$.metadata.exit')='integer'
    AND coalesce(json_extract(t.data,'$.metadata.background'),0)=0
    AND coalesce(json_extract(t.data,'$.metadata.yielded'),0)=0
    AND coalesce(json_extract(t.data,'$.metadata.refused'),0)=0
    AND NOT EXISTS (
      SELECT 1 FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id,
        json_each(r.spec_ref,'$.sourceOccurrenceIDs') source
      WHERE f.bucket!='hot' AND source.value=s.occurrence
    )
  WINDOW steps AS (PARTITION BY s.observation_id ORDER BY e.seq)`

// Prior windows without an admission receipt keep their original exclusive lower bound.
export function observationWindow(scopeKey: string, sinceMs: number, throughMs: number, operationID?: string) {
  return sql`prior_window AS (
    SELECT id, json_type(result,'$.window') frozen FROM rsi_operation
    WHERE scope_key=${scopeKey} AND created_ms=${sinceMs} AND ${settledWindow}
      ${operationID ? sql`AND rowid < (SELECT rowid FROM rsi_operation WHERE id=${operationID})` : sql.empty()}
    ORDER BY rowid DESC LIMIT 1
  ), observations AS (
    SELECT o.id observation_id, o.idem occurrence, p.id project, o.created_ms at_ms, o.result,
      json_extract(o.request,'$.kind') kind, json_extract(o.request,'$.sessionID') session_id,
      json_extract(o.request,'$.userMessageID') user_message_id,
      coalesce(json_extract(o.result,'$.terminal'),'unknown') terminal
    ${scopeObservations(scopeKey)}
      AND o.created_ms BETWEEN ${sinceMs} AND ${throughMs}
      AND (o.created_ms>${sinceMs} OR ((SELECT frozen FROM prior_window)='object' AND NOT EXISTS (
        SELECT 1 FROM rsi_evidence_edge WHERE op_id=(SELECT id FROM prior_window)
        AND src=${scopeKey} AND rel='window_boundary' AND dst=o.id)))
      ${
        operationID
          ? sql`AND (o.created_ms<${throughMs} OR EXISTS (
        SELECT 1 FROM rsi_evidence_edge WHERE op_id=${operationID}
        AND src=${scopeKey} AND rel='window_boundary' AND dst=o.id))`
          : sql.empty()
      }
  ), successful AS (
    SELECT * FROM observations WHERE terminal IN ('completed','resolved','accepted')
  ), signals AS (
    SELECT o.occurrence, o.project, o.at_ms, e.id, e.session_id, e.fingerprint, e.kind, e.severity
    FROM successful o JOIN rsi_friction_event e
      ON e.occurrence_id=o.occurrence AND e.project_id=o.project
    WHERE e.kind IN ('verified_error_recovery','verifier_rejection_recovery',
      'repeat_execution','post_edit_correction','skill_contract_failure','prefix_cache_regression')
  ), development AS (
    SELECT r.id revision,r.spec_ref,r.verifier_ref
    FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id
    WHERE r.scope_key=${scopeKey} AND ${currentEvidence} AND f.bucket='hot' AND r.state='eligible' AND r.expires_ms>${throughMs}
  ), qualified_friction AS (
    SELECT s.*, r.revision FROM development r
    JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') j JOIN signals s ON s.occurrence=j.value
  ), development_sources AS (
    SELECT revision,project,session_id,occurrence,kind,fingerprint,id signal_id,at_ms FROM qualified_friction
    UNION ALL
    -- A verified conversation can contain procedural feedback even when all
    -- tools succeeded. A delivery is evidence, not a new friction event.
    SELECT r.revision,last.project,last.session_id,last.occurrence,
      CASE WHEN json_array_length(r.spec_ref,'$.sourceOccurrenceIDs')=1 THEN 'verified_workspace_delivery'
        WHEN ${scopeKey === "global" ? sql`0` : revisedDelivery} THEN 'verified_workspace_revision'
        ELSE 'verified_multi_turn_delivery' END,NULL,NULL,last.at_ms
    FROM development r JOIN successful last ON last.occurrence=json_extract(r.spec_ref,'$.sourceOccurrenceIDs[#-1]')
    WHERE last.kind='session' AND (json_array_length(r.spec_ref,'$.sourceOccurrenceIDs')>1
      OR (${scopeKey}!='global' AND json_array_length(r.spec_ref,'$.transition.success.checks')>0))
      AND json_extract(r.verifier_ref,'$.kind')='workspace'
      AND json_extract(r.verifier_ref,'$.proof')='snapshot_transition'
      AND json_extract(r.spec_ref,'$.transition.failure.pass')=0
      AND json_extract(r.spec_ref,'$.transition.success.pass')=1
      AND NOT EXISTS (SELECT 1 FROM qualified_friction s WHERE s.revision=r.revision)
      AND NOT EXISTS (
        SELECT 1 FROM json_each(r.spec_ref,'$.sourceOccurrenceIDs') j
        LEFT JOIN successful turn ON turn.occurrence=j.value AND turn.project=last.project
          AND turn.session_id=last.session_id AND turn.kind='session'
        WHERE turn.occurrence IS NULL
      )
  ), commands AS (
    SELECT * FROM (${commandSequences}) WHERE ${scopeKey}!='global'
  ), command_pairs AS (
    SELECT DISTINCT observation_id,occurrence,session_id,project,at_ms,previous FROM commands
    WHERE previous!=0 AND status=0 AND previous_end<=started
  ), repeated_commands AS (
    SELECT * FROM command_pairs WHERE previous IN (
      SELECT previous FROM command_pairs GROUP BY previous HAVING count(DISTINCT session_id)>1
    )
  ), signal_occurrences AS (
    -- Raw observations and qualified evidence overlap. Consumers count
    -- distinct occurrences and measure persistence on qualified rows only.
    SELECT occurrence,session_id,at_ms,0 qualified FROM signals
    UNION ALL
    SELECT occurrence,session_id,at_ms,1 FROM development_sources
    WHERE signal_id IS NOT NULL OR kind='verified_workspace_revision'
    UNION ALL
    SELECT occurrence,session_id,at_ms,1 FROM repeated_commands
  )`
}

export interface PublicDevelopmentEvidence {
  loadedSkillTrials?: {
    pairs: number
    basePassed: number
    candidatePassed: number
    baseCalls: number
    candidateCalls: number
  }
  qualification?: {
    authorizedMemoryRuns: number
    completed: number
    passed: number
    withSkillLoad: number
  }
  id: string
  projectID: string
  turns: { text: string }[]
  kind: string
  fingerprint: string | null
  sessionID: string
  occurrenceID: string
  parts: { tool: string; outcome: string; exit: number | null }[]
}

// Only authorized development sources carry text. Repeated project telemetry
// has no user turns, command strings, output or authority to replay a workspace.
export function developmentEvidence(input: {
  scope: RsiScope
  projectID?: string | null
  sessionID?: string
  occurrenceID?: string
  window?: ObservationWindow
  focusFingerprints?: readonly string[]
}): PublicDevelopmentEvidence[] {
  const key = rsiScopeKey(input.scope, input.projectID)
  const window = input.window ?? { sinceMs: 0, throughMs: Date.now() }
  return Database.use((db) =>
    db
      .all<Omit<PublicDevelopmentEvidence, "turns" | "parts" | "qualification" | "loadedSkillTrials"> & {
        loadedSkillTrials: string | null
        qualification: string | null
        turns: string
        parts: string
      }>(
        sql`
 WITH ${observationWindow(key, window.sinceMs, window.throughMs, window.operationID)}, evidence AS (
 SELECT DISTINCT r.revision id,e.project projectID,
 (SELECT json_group_array(json_object('text',json_extract(t.value,'$.text')) ORDER BY t.key)
  FROM json_each(r.spec_ref,'$.turns') t
  JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') source ON source.key=t.key
  JOIN successful turn ON turn.occurrence=source.value AND turn.project=e.project
  WHERE (${input.occurrenceID ?? null} IS NULL OR source.value=${input.occurrenceID ?? null})) turns,
 e.kind,e.fingerprint,e.session_id sessionID,e.occurrence occurrenceID,
 (SELECT json_group_array(json_object('tool',json_extract(q.data,'$.tool'),'outcome',json_extract(o.data,'$.outcome'),'exit',json_extract(o.data,'$.metadata.exit')) ORDER BY part.key)
  FROM json_each(event.evidence,'$.parts') part JOIN tool_part_request q ON q.id=part.value JOIN tool_part_outcome o ON o.request_part_id=q.id) parts
 FROM development_sources e JOIN development r USING(revision)
 LEFT JOIN rsi_friction_event event ON event.id=e.signal_id
 UNION ALL
 SELECT observation_id,project,'[]','observed_command_exits',NULL,session_id,occurrence,
   json_array(json_object('tool','bash','outcome','completed','exit',previous),
              json_object('tool','bash','outcome','completed','exit',0))
 FROM repeated_commands
 )
 SELECT evidence.*, (SELECT json_object(
    'completed',count(*),'passed',sum(a.state='pass'),
    'authorizedMemoryRuns',sum(CASE WHEN json_type(m.context_ref,'$.initialSessionMemory')='object'
      AND EXISTS (SELECT 1 FROM session_event e WHERE e.session_id=a.session_id AND e.kind='session_control'
        AND json_extract(e.payload,'$.control_kind')='active_prefix_snapshot'
        AND json_extract(e.payload,'$.project_memory_range.length')>0) THEN 1 ELSE 0 END),
    'withSkillLoad',sum(EXISTS (SELECT 1 FROM message msg JOIN tool_part_request q ON q.message_id=msg.id
      JOIN tool_part_outcome o ON o.request_part_id=q.id WHERE msg.session_id=a.session_id
        AND json_extract(q.data,'$.tool') IN ('skill','mission_skill')
        AND json_extract(q.data,'$.input.name') IS NOT NULL AND json_extract(o.data,'$.outcome')='completed')))
   FROM rsi_plan_member m JOIN rsi_evaluation_plan p ON p.id=m.plan_id JOIN rsi_capsule_run a USING(plan_id,pair_id)
   WHERE m.revision_id=evidence.id AND p.purpose='qualification' AND p.state='passed'
     AND a.state IN ('pass','fail') AND a.ended_ms<=${window.throughMs}
     AND EXISTS (SELECT 1 FROM development d WHERE d.revision=m.revision_id)
   HAVING count(*)>0) qualification,
 (SELECT json_object(
    'pairs',count(*),'basePassed',sum(b.state='pass'),'candidatePassed',sum(c.state='pass'),
    'baseCalls',sum((SELECT count(*) FROM rsi_budget_reservation WHERE run_id=b.id AND state='settled')),
    'candidateCalls',sum((SELECT count(*) FROM rsi_budget_reservation WHERE run_id=c.id AND state='settled')))
   FROM rsi_plan_member m JOIN rsi_evaluation_plan p ON p.id=m.plan_id
   JOIN rsi_operation op ON op.id=p.op_id
   JOIN rsi_capsule_run b USING(plan_id,pair_id) JOIN rsi_capsule_run c USING(plan_id,pair_id,rep)
   WHERE m.revision_id=evidence.id AND p.purpose='publication'
     AND op.scope_key=${key} AND op.updated_ms<=${window.throughMs}
     AND op.state IN ('rejected','promoted','activated')
     AND json_extract(m.context_ref,'$.bucket')='hot'
     AND EXISTS (SELECT 1 FROM development d WHERE d.revision=m.revision_id)
     AND b.arm='base' AND c.arm='candidate' AND b.state IN ('pass','fail') AND c.state IN ('pass','fail')
     AND EXISTS (SELECT 1 FROM json_each(c.evidence_ref,'$.skills') s
       WHERE json_extract(s.value,'$.complete') AND json_type(s.value,'$.load')='text')
   HAVING count(*)>0) loadedSkillTrials
 FROM evidence
 WHERE (${input.sessionID ?? null} IS NULL OR sessionID=${input.sessionID ?? null})
 AND (${input.occurrenceID ?? null} IS NULL OR occurrenceID=${input.occurrenceID ?? null})
 AND (${input.projectID ?? null} IS NULL OR projectID=${input.projectID ?? null})
 ORDER BY fingerprint IN (SELECT value FROM json_each(${JSON.stringify(input.focusFingerprints ?? [])})) DESC,
   kind='observed_command_exits',id,occurrenceID,parts LIMIT 20`,
      )
      .map(({ turns, parts, qualification, loadedSkillTrials, ...row }) => ({
        ...row,
        ...(loadedSkillTrials && { loadedSkillTrials: JSON.parse(loadedSkillTrials) }),
        ...(qualification && { qualification: JSON.parse(qualification) }),
        turns: (JSON.parse(turns) as { text: string }[]).map(({ text }) => ({ text: sanitizeMemoryText(text) })),
        parts: JSON.parse(parts) as PublicDevelopmentEvidence["parts"],
      })),
  )
}
