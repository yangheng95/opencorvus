import path from "node:path"
import { acceptedTurnMembership, verificationOutcome } from "@/session/accepted-turn"
import { InputTurnCounts } from "@/session/event-log-scorecard"
import { HabitGuardReviewSchema, type Message } from "@/session/message"
import type { ToolOutcomePartData } from "@/session/session.sql"
import { completedToolOutcomeOutputs } from "@/session/tool-outcome-facts"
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

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

type Membership = ReturnType<typeof acceptedTurnMembership>

function outcomes(db: Database.TxOrDb, x: RuntimeOccurrence, from: number, through: number, turn?: Membership) {
  const rows = db.all<{
    seq: number
    part: string
    tool: string
    input: string
    directory: string
    id: string
    data: string
  }>(sql`
 SELECT e.seq,e.ref_id part,json_extract(q.data,'$.tool') tool,q.data -> '$.input' input,
 s.directory,o.id,o.data
 FROM session_event e JOIN tool_part_request q ON q.id=e.ref_id JOIN tool_part_outcome o ON o.request_part_id=q.id
 JOIN message m ON m.id=q.message_id AND m.session_id=e.session_id JOIN session s ON s.id=e.session_id
 WHERE e.session_id=${x.sessionID} AND e.kind='tool_result' AND e.seq BETWEEN ${from} AND ${through}
 AND ${turn ? turn.assistant(sql`m.data`) : sql`1`}
 ORDER BY e.seq`)
  const results = rows.map(({ id, data }) => ({ id, data: JSON.parse(data) as ToolOutcomePartData }))
  const unavailable = new Set<string>()
  const outputs = completedToolOutcomeOutputs(db, results, (id) => unavailable.add(id))
  return rows.map((r, index): Outcome => {
    // The JSON operator keeps even invalid argument strings quoted. Only
    // structured requests can supply filesystem paths or verification facts.
    const value: unknown = JSON.parse(r.input ?? "null")
    const input = record(value) ? value : {}
    const { outcome, metadata } = results[index]!.data
    const workdir = input.workdir
    const target =
      r.tool === "bash"
        ? JSON.stringify([
            typeof workdir === "string" ? path.relative(r.directory, path.resolve(r.directory, workdir)) : "",
            input.command,
          ])
        : (r.input ?? "")
    const patch = metadata?.files
    const affected: unknown[] =
      r.tool === "apply_patch"
        ? Array.isArray(patch)
          ? patch.map((file) => (record(file) ? file.filePath : undefined))
          : []
        : r.tool === "edit" || r.tool === "write"
          ? [input.filePath]
          : []
    const valid =
      record(value) &&
      (r.tool !== "bash" || workdir === undefined || typeof workdir === "string") &&
      (r.tool !== "apply_patch" || (Array.isArray(patch) && affected.every((file) => typeof file === "string")))
    const files = affected
      .filter((f): f is string => typeof f === "string")
      .map((file) => path.relative(r.directory, path.resolve(r.directory, file)).split(path.sep).join("/"))
    const result = outputs.get(r.id)
    const ok =
      valid && !unavailable.has(r.id) && outcome === "completed" && (metadata?.exit == null || metadata.exit === 0)
    const check = verificationOutcome(input.command, metadata?.verdict, metadata?.exit, !ok)
    return {
      seq: r.seq,
      part: r.part,
      tool: r.tool,
      target,
      files,
      ok,
      result: result ? createHash("sha256").update(result).digest("hex") : "",
      change: ok && ["write", "edit", "apply_patch"].includes(r.tool) ? "assistant" : undefined,
      verification: check === "passed" ? "accepted" : metadata?.verdict === "needs_correction" ? "rejected" : undefined,
    }
  })
}

function habitGuardInterceptions(db: Database.TxOrDb, x: RuntimeOccurrence, from: number, through: number,
  turn: Membership | undefined, terminal?: Message.Assistant["habitGuard"]) {
  const rows = db.all<{ messageID: string; review: string }>(sql`
    SELECT m.id messageID, json_extract(m.data,'$.extra.habit_guard') review
    FROM session_event e JOIN message m ON m.session_id=e.session_id AND m.id=e.ref_id
    WHERE e.session_id=${x.sessionID} AND e.kind='user_input' AND e.seq BETWEEN ${from} AND ${through}
      AND ${turn ? sql`m.id IN ${turn.members}` : sql`1`}
      AND json_extract(m.data,'$.role')='user' AND json_extract(m.data,'$.author')='hook'
      AND json_type(m.data,'$.copySources') IS NULL
      AND json_extract(m.data,'$.extra.habit_guard.verdict')='intercepted'
    ORDER BY e.seq`)
  const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()
  const exhausted = terminal?.verdict === "exhausted" ? terminal : undefined
  if (exhausted && x.terminalAssistantMessageID) {
    rows.push({ messageID: x.terminalAssistantMessageID, review: JSON.stringify(exhausted) })
  }
  const seen = new Set<string>()
  return rows.flatMap(({ messageID, review }) => {
    const parsed = HabitGuardReviewSchema.safeParse(JSON.parse(review))
    if (!parsed.success) return []
    const { violatedHabit: habit, category, summary } = parsed.data
    const normalizedHabit = normalize(habit)
    const target = `habit_guard:${category}:${normalizedHabit}`
    if (!normalizedHabit || seen.has(target)) return []
    seen.add(target)
    const unresolved = exhausted?.category === category && normalize(exhausted.violatedHabit) === normalizedHabit
    return [{ target, unresolved, details: { habit, category, messageID, summary } }]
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

const cacheProfile = sql`json_array(
  json_extract(p.payload,'$.provider'),json_extract(p.payload,'$.apiModel'),json_extract(p.payload,'$.family'),
  json_extract(p.payload,'$.agent'),s.kind,cast(json_extract(p.payload,'$.totalPrefixTokens')/1024 as integer),
  json_extract(p.payload,'$.catalog'),json_extract(p.payload,'$.epoch'))`

function cache(db: Database.TxOrDb, x: RuntimeOccurrence, from: number, through: number) {
  const current = db.get<{ position: number; at: number; key: string }>(sql`
    SELECT p.rowid position,p.time_created AS "at",${cacheProfile} AS key
    FROM session_event p JOIN session s ON s.id=p.session_id
    WHERE p.session_id=${x.sessionID} AND p.seq BETWEEN ${from} AND ${through}
      AND p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='rsi_prefix'
      AND json_type(p.payload,'$.cacheRatio') IN ('integer','real')
    ORDER BY p.seq DESC LIMIT 1`)
  if (!current) return

  // Warm-up is local to a Session and its exact comparison group. A request
  // with unknown usage can prime the cache, but has no measurable hit rate.
  const samples = db.all<CacheSample & { position: number }>(sql`
    WITH comparable AS (
      SELECT p.rowid position,p.time_created AS "at",json_extract(p.payload,'$.catalog') catalog,
        json_extract(p.payload,'$.totalPrefixTokens') prefix,json_extract(p.payload,'$.cacheRatio') ratio,
        row_number() OVER (PARTITION BY p.session_id ORDER BY p.seq) AS request_number
      FROM session_event p JOIN session s ON s.id=p.session_id
      WHERE p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='rsi_prefix'
        AND s.project_id=${x.projectID} AND json_extract(s.metadata,'$.rsiRunID') IS NULL
        AND p.time_created>=${Date.now() - FrictionCollector.cacheWindowMs}
        AND (p.time_created,p.rowid)<=(${current.at},${current.position})
        AND ${cacheProfile}=${current.key}
    )
    SELECT position,"at",catalog,prefix,ratio,${current.key} AS key
    FROM comparable WHERE request_number>1 AND typeof(ratio) IN ('integer','real')
    ORDER BY "at",position`)
  if (samples.at(-1)?.position === current.position) return FrictionCollector.cacheRegression(samples)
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
  if (!session || session.run != null || (x.kind === "session" && ["root", "mission"].includes(session.kind))) return
  const prior = db.get<{ id: string }>(sql`SELECT id FROM rsi_operation WHERE scope_key=${scope} AND idem=${id}`)
  if (prior) return prior.id
  const through = db.get<{ n: number }>(
    sql`SELECT coalesce(max(seq),0) n FROM session_event WHERE session_id=${x.sessionID}`,
  )!.n
  const receipt = x.terminalAssistantMessageID && db.get<{ data: string }>(sql`
    SELECT data FROM message WHERE session_id=${x.sessionID} AND id=${x.terminalAssistantMessageID}
      AND json_extract(data,'$.role')='assistant'`)
  const assistant: Message.Assistant | undefined = receipt ? JSON.parse(receipt.data) : undefined
  // Task and Mission windows are bounded by their own durable occurrence
  // receipts. Only an ordinary Session settles an individual accepted batch.
  const turn = x.kind === "session" && assistant ? acceptedTurnMembership(assistant) : undefined
  if (x.kind === "session" && !turn?.inputs.includes(x.userMessageID)) return
  const start = turn
    ? db.get<{ seq: number }>(sql`SELECT min(seq) seq FROM session_event
        WHERE session_id=${x.sessionID} AND kind='user_input' AND ref_id IN ${turn.members}`)?.seq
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
  // Preserve the runtime receipt even when a process alone woke the model.
  // Concurrent pending inputs are outside this Session's accepted batch.
  const inputTurns = new InputTurnCounts()
  if (observed) {
    const groups = db.all<{ author: string | null; sourceKind: string | null; n: number }>(sql`
      SELECT json_extract(payload,'$.author') author, json_extract(payload,'$.sourceKind') sourceKind, count(*) n
      FROM session_event WHERE session_id=${x.sessionID} AND kind='user_input' AND seq BETWEEN ${from} AND ${through}
        AND ${turn ? sql`ref_id IN ${turn.members}` : sql`1`}
      GROUP BY author, sourceKind`)
    for (const group of groups) inputTurns.record(group, group.n)
  }
  const runtime = db.get<{
    pin: string | null
    error: string | null
  }>(sql`SELECT p.payload pin,coalesce(json_extract(e.payload,'$.error_name'),
   CASE WHEN json_extract(e.payload,'$.finish')='error' THEN 'error' END) error
 FROM session_event e LEFT JOIN session_event p ON p.session_id=e.session_id AND p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='genome_pin'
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
  if (successful && runtime?.pin && !runtime.error) {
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
  const rows = outcomes(db, x, from, through, turn)
  const links = SkillAttribution.associate(db, x.sessionID, id, rows)
  const review = x.kind === "task" ? taskReviews(db, x.taskID, scope) : undefined
  const signals = [...FrictionCollector.signals(rows), ...(review?.signals ?? [])]
  const identity = { ...x, occurrenceID: id }
  for (const { target, unresolved, details } of habitGuardInterceptions(db, x, from, through, turn, assistant?.habitGuard)) {
    const kind = FrictionCollector.habitSignal(unresolved, successful)
    if (kind) FrictionCollector.append(db, identity, kind, target, details)
  }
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
        inputTurns: { ...inputTurns },
        artifactRevision: review?.artifactRevision,
        failed: rows.filter((r) => !r.ok).map((r) => r.part),
        verified: rows.filter((r) => r.verification === "accepted").map((r) => r.part),
        links,
      },
      due_ms: at,
      created_ms: at,
      updated_ms: at,
    })
    .run()
  return opID
}
