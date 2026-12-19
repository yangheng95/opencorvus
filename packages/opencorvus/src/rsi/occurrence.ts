import path from "node:path"
import { reviewJudgment } from "@/workbench/review-judgment"
import { createHash } from "node:crypto"
import { Database, sql } from "@/storage/db"
import { FrictionCollector, type Outcome, type CacheSample } from "./friction-collector"
import { SkillAttribution } from "./skill-attribution"
import { RsiOperationTable } from "./rsi.sql"
import { deployment } from "./operator-policy"

export type RuntimeOccurrence = { projectID: string; sessionID: string } & (
  | { kind: "session"; userMessageID: string; terminalAssistantMessageID: string }
  | {
      kind: "task"
      taskID: string
      ingressID: string
      dispositionID: string
      rootSessionID?: string
      terminalAssistantMessageID?: string
      terminal?: "resolved" | "failed" | "cancelled"
    }
  | {
      kind: "mission"
      missionID: string
      closureOperationID: string
      terminalAssistantMessageID?: string
      terminal?: "accepted" | "blocked" | "cancelled"
    }
)

export function occurrenceID(x: RuntimeOccurrence) {
  const key =
    x.kind === "task"
      ? [x.taskID, x.ingressID, x.dispositionID]
      : x.kind === "mission"
        ? [x.missionID, x.sessionID, x.closureOperationID]
        : [x.sessionID, x.userMessageID, x.terminalAssistantMessageID]
  return JSON.stringify([x.kind, x.projectID, ...key])
}

function outcomes(db: Database.TxOrDb, x: RuntimeOccurrence, from: number, through: number) {
  const rows = db.all<{
    seq: number
    part: string
    tool: string
    input: string
    directory: string
    files: string | null
    result: string
    status: string
    exit: number | null
    verdict: string | null
  }>(sql`
 SELECT e.seq,e.ref_id part,json_extract(q.data,'$.tool') tool,json_extract(q.data,'$.input') input,
 s.directory,json_extract(o.data,'$.metadata.files') files,
 json_extract(o.data,'$.output') result,json_extract(o.data,'$.outcome') status,json_extract(o.data,'$.metadata.exit') exit,
 json_extract(o.data,'$.metadata.verdict') verdict
 FROM session_event e JOIN tool_part_request q ON q.id=e.ref_id JOIN tool_part_outcome o ON o.request_part_id=q.id
 JOIN message m ON m.id=q.message_id AND m.session_id=e.session_id JOIN session s ON s.id=e.session_id
 WHERE e.session_id=${x.sessionID} AND e.kind='tool_result' AND e.seq BETWEEN ${from} AND ${through}
 AND (${x.kind}!='session' OR json_extract(m.data,'$.parentID')=${x.kind === "session" ? x.userMessageID : null})
 ORDER BY e.seq`)
  return rows.map((r): Outcome => {
    const input = r.input ? JSON.parse(r.input) : {}
    const target =
      r.tool === "bash"
        ? JSON.stringify([path.relative(r.directory, path.resolve(r.directory, input.workdir ?? ".")), input.command])
        : (r.input ?? "")
    const affected: unknown[] =
      r.tool === "apply_patch"
        ? JSON.parse(r.files ?? "[]").map((file: { filePath: string }) => file.filePath)
        : r.tool === "edit" || r.tool === "write"
          ? [input.filePath]
          : []
    const files = affected
      .filter((f): f is string => typeof f === "string")
      .map((file) => path.relative(r.directory, path.resolve(r.directory, file)).split(path.sep).join("/"))
    const ok = r.status === "completed" && (r.exit === null || r.exit === 0)
    return {
      seq: r.seq,
      part: r.part,
      tool: r.tool,
      target,
      files,
      ok,
      result: r.result ? createHash("sha256").update(r.result).digest("hex") : "",
      change: ok && ["write", "edit", "apply_patch"].includes(r.tool) ? "assistant" : undefined,
      verification:
        r.exit === 0 || r.verdict === "pass" ? "accepted" : r.verdict === "needs_correction" ? "rejected" : undefined,
    }
  })
}

function taskReviews(db: Database.TxOrDb, taskID: string, scope: string) {
  const previous = db.get<{
    revision: number
  }>(sql`SELECT coalesce(max(json_extract(result,'$.artifactRevision')),0) revision FROM rsi_operation
 WHERE scope_key=${scope} AND kind='observe' AND json_extract(request,'$.taskID')=${taskID}`)!.revision
  const records = db.all<{ id: string; kind: string; payload: string; revision: number }>(sql`
 SELECT id,kind,payload,catalog_revision revision FROM engine_artifact WHERE task_id=${taskID}
 AND kind IN ('integrity_review','visual_review','fact_check_review','dispatch_lineage')
 UNION SELECT artifact_id,kind,payload,catalog_revision FROM engine_artifact_version WHERE task_id=${taskID}
 AND kind IN ('integrity_review','visual_review','fact_check_review','dispatch_lineage') ORDER BY revision`)
  const dispatches = new Map<string, string[]>()
  const rows: Outcome[] = []
  for (const record of records) {
    const value = JSON.parse(record.payload)
    if (record.kind === "dispatch_lineage") {
      if (value?.child_session_id) dispatches.set(value.child_session_id, value.delivery_slice_revision_ids)
      continue
    }
    const verdict = reviewJudgment(
      record.kind,
      record.kind === "integrity_review"
        ? value?.verdict
        : record.kind === "visual_review"
          ? value?.review?.accepted
          : value?.review?.overall_verdict,
    )
    if (verdict === "inconclusive") continue
    const goals = record.kind === "fact_check_review" ? dispatches.get(value.fact_check_session_id) : value.goal_ids
    if (!Array.isArray(goals)) continue
    for (const target of goals)
      rows.push({
        target,
        tool: record.kind,
        part: record.id + "@" + record.revision,
        seq: record.revision,
        result: "",
        ok: verdict === "accepted",
        verification: verdict,
      })
  }
  return {
    artifactRevision: records.at(-1)?.revision ?? previous,
    signals: FrictionCollector.signals(rows).filter((signal) =>
      rows.some((row) => row.seq > previous && row.part === signal.parts.at(-1)),
    ),
  }
}

function cache(db: Database.TxOrDb, x: RuntimeOccurrence, from: number, through: number) {
  const current = db.get<{
    seq: number
  }>(sql`SELECT seq FROM session_event WHERE session_id=${x.sessionID} AND seq BETWEEN ${from} AND ${through}
  AND kind='session_control' AND json_extract(payload,'$.control_kind')='rsi_prefix' ORDER BY seq DESC LIMIT 1`)
  if (!current) return
  const rows = db.all<
    CacheSample & { session: string; seq: number }
  >(sql`SELECT p.session_id session,p.seq,p.time_created AS "at",json_extract(p.payload,'$.catalog') catalog,
 json_extract(p.payload,'$.totalPrefixTokens') prefix,
 json_array(json_extract(p.payload,'$.provider'),json_extract(p.payload,'$.apiModel'),json_extract(p.payload,'$.family'),
 json_extract(p.payload,'$.agent'),s.kind,cast(json_extract(p.payload,'$.totalPrefixTokens')/1024 as integer),json_extract(p.payload,'$.catalog'),json_extract(p.payload,'$.epoch')) key,
 json_extract(p.payload,'$.cacheRatio') ratio
 FROM session_event p JOIN session s ON s.id=p.session_id
 WHERE p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='rsi_prefix'
 AND s.project_id=${x.projectID} AND json_extract(s.metadata,'$.rsiRunID') IS NULL
 AND p.time_created>=${Date.now() - 14 * 86400000} AND ratio IS NOT NULL
 AND EXISTS(SELECT 1 FROM session_event prior WHERE prior.session_id=p.session_id AND prior.kind='session_control' AND prior.seq<p.seq AND json_extract(prior.payload,'$.control_kind')='rsi_prefix' AND json_extract(prior.payload,'$.epoch')=json_extract(p.payload,'$.epoch'))
 ORDER BY p.time_created,p.rowid`)
  const i = rows.findIndex((r) => r.session === x.sessionID && r.seq === current.seq)
  if (i >= 0) return FrictionCollector.cacheRegression(rows.slice(0, i + 1))
}

export function appendHealth(
  db: Database.TxOrDb,
  scopeKey: string,
  activationID: string,
  occurrenceID: string,
  classification: string,
  evidence: string,
) {
  return db.get<{
    seq: number
    class: string
  }>(sql`INSERT INTO rsi_runtime_health_event(activation_id,occurrence_id,scope_key,class,evidence_ref,time_ms)
 VALUES(${activationID},${occurrenceID},${scopeKey},${classification},${evidence},${Date.now()}) ON CONFLICT DO NOTHING RETURNING seq,class`)
}
export function settleTaskOccurrence(
  db: Database.TxOrDb,
  input: Omit<Extract<RuntimeOccurrence, { kind: "task" }>, "kind" | "projectID" | "sessionID" | "rootSessionID">,
) {
  // The root carries lifecycle events. A decision's exact parent control
  // binds this ingress to the session which actually ran the tools.
  const task = db.get<{ projectID: string; rootSessionID: string; sessionID: string | null }>(sql`
    SELECT t.project_id projectID,t.session_id rootSessionID,
      (SELECT c.session_id FROM message c JOIN session s ON s.id=c.session_id
         WHERE s.project_id=t.project_id AND json_extract(c.data,'$.author')='orchestrator'
           AND json_extract(c.data,'$.extra.orchestrator_control_ingress.ingress_id')=i.id
           AND (${input.terminalAssistantMessageID ?? null} IS NULL OR EXISTS(
             SELECT 1 FROM message a WHERE a.session_id=c.session_id AND a.id=${input.terminalAssistantMessageID ?? null}
               AND json_extract(a.data,'$.parentID')=c.id))
         ORDER BY c.time_created DESC,c.id DESC LIMIT 1) sessionID
    FROM engine_task t JOIN engine_task_root_ingress i ON i.task_id=t.id AND i.project_id=t.project_id
    WHERE t.id=${input.taskID} AND i.id=${input.ingressID} AND t.session_id IS NOT NULL`)
  if (!task) return
  return settleOccurrence(db, { kind: "task", ...input, ...task, sessionID: task.sessionID ?? task.rootSessionID })
}

export function settleOccurrence(db: Database.TxOrDb, x: RuntimeOccurrence) {
  const id = occurrenceID(x),
    scope = "project:" + x.projectID
  const session = db.get<{ kind: string; run: string | null }>(
    sql`SELECT s.kind,coalesce(json_extract(s.metadata,'$.rsiRunID'),p.replay_run_id) run FROM session s JOIN project p ON p.id=s.project_id WHERE s.id=${x.sessionID} AND s.project_id=${x.projectID}`,
  )
  if (!session || session.run || (x.kind === "session" && ["root", "mission"].includes(session.kind))) return
  const prior = db.get<{ id: string }>(sql`SELECT id FROM rsi_operation WHERE scope_key=${scope} AND idem=${id}`)
  if (prior) return prior.id
  const through = db.get<{ n: number }>(
    sql`SELECT coalesce(max(seq),0) n FROM session_event WHERE session_id=${x.sessionID}`,
  )!.n
  const start =
    x.kind === "session"
      ? db.get<{ seq: number }>(
          sql`SELECT seq FROM session_event WHERE session_id=${x.sessionID} AND kind='user_input' AND ref_id=${x.userMessageID}`,
        )?.seq
      : 1
  if (!start) return
  const last = db.get<{
    n: number
  }>(sql`SELECT coalesce(max(json_extract(result,'$.through_seq')),0) n FROM rsi_operation
 WHERE kind='observe' AND scope_key=${scope} AND json_extract(request,'$.sessionID')=${x.sessionID}
 AND json_extract(request,'$.kind')=${x.kind} AND json_extract(request,'$.userMessageID') IS ${x.kind === "session" ? x.userMessageID : null}`)!.n
  if (
    x.kind === "mission" &&
    x.terminal === "cancelled" &&
    last &&
    !db.get(sql`
    SELECT 1 FROM session_event WHERE session_id=${x.sessionID} AND seq>${last} AND kind='user_input'`)
  )
    return
  const from = Math.max(last + 1, start)
  const observed = through >= from
  const runtime = db.get<{
    pin: string
    error: string | null
  }>(sql`SELECT p.payload pin,json_extract(e.payload,'$.error_name') error
 FROM session_event e JOIN session_event p ON p.session_id=e.session_id AND p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='genome_pin'
 WHERE e.session_id=${x.sessionID} AND e.kind='assistant_turn' AND e.seq BETWEEN ${from} AND ${through}
 AND json_extract(e.payload,'$.completed_at') IS NOT NULL AND json_extract(e.payload,'$.finish') IS NOT NULL
 AND (${x.kind}!='session' OR e.ref_id=${x.kind === "session" ? x.terminalAssistantMessageID : null}) ORDER BY e.seq DESC LIMIT 1`)
  const terminal =
    x.kind === "session"
      ? runtime?.error === "MessageAbortedError"
        ? "cancelled"
        : runtime?.error
          ? "failed"
          : "completed"
      : x.terminal
  const successful = terminal === "completed" || terminal === "resolved" || terminal === "accepted"
  if (successful && runtime && !runtime.error) {
    const pin = JSON.parse(runtime.pin)
    for (const [key, activation] of [
      ["global", pin.global_activation_id],
      [scope, pin.project_activation_id],
    ] as const) {
      if (activation && !pin.replay_run_id)
        appendHealth(
          db,
          key,
          activation,
          id,
          deployment(db, key)?.activationID === activation ? "verified" : "stale",
          id,
        )
    }
  }
  const rows = outcomes(db, x, from, through)
  const links = SkillAttribution.associate(db, x.sessionID, id, rows)
  const review = x.kind === "task" ? taskReviews(db, x.taskID, scope) : undefined
  const signals = [...FrictionCollector.signals(rows), ...(review?.signals ?? [])]
  const identity = { ...x, occurrenceID: id }
  for (const signal of signals)
    FrictionCollector.append(db, identity, signal.kind, signal.target, {
      parts: signal.parts,
      files: rows.filter((r) => signal.parts.includes(r.part)).flatMap((r) => r.files ?? []),
    })
  const regression = cache(db, x, from, through)
  if (regression) FrictionCollector.append(db, identity, "prefix_cache_regression", regression.catalog, regression)
  const opID = crypto.randomUUID(),
    at = Date.now()
  db.insert(RsiOperationTable)
    .values({
      id: opID,
      scope_key: scope,
      correlation_id: opID,
      idem: id,
      kind: "observe",
      request: { ...x },
      state: "done",
      phase: "observed",
      result: {
        from_seq: observed ? from : null,
        through_seq: observed ? through : null,
        terminal,
        evidenceAvailable: observed,
        artifactRevision: review?.artifactRevision,
        verified: rows.filter((r) => r.verification === "accepted").map((r) => r.part),
        links,
      },
      due_ms: at,
      created_ms: at,
      updated_ms: at,
    })
    .run()
  if (successful && signals.length) enqueueLearning(db, id)
  return opID
}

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
