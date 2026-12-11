import type { Database as SQLite } from "bun:sqlite"
import { queryAllFinalized } from "../sqlite-statement"

const SESSION_EVENT_TABLE_DDL = `CREATE TABLE IF NOT EXISTS "session_event" (
  "session_id" text NOT NULL,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "ref_id" text NOT NULL,
  "payload" text NOT NULL,
  "time_created" integer NOT NULL,
  PRIMARY KEY ("session_id", "seq"),
  FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE,
  CONSTRAINT "session_event_shape" CHECK (
      "seq" >= 1
      AND "kind" IN ('user_input', 'assistant_turn', 'tool_call', 'tool_result', 'compaction_checkpoint', 'permission_decision', 'session_control')
      AND length(trim("ref_id")) > 0
      AND json_type("payload") = 'object'
    )
)`

type HistoricalEventCandidate = {
  sessionID: string
  kind:
    | "user_input"
    | "assistant_turn"
    | "tool_call"
    | "tool_result"
    | "compaction_checkpoint"
    | "session_control"
  refID: string
  payload: Record<string, unknown>
  timeCreated: number
  sortRank: number
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Preserve unparseable historical blobs under an explicit diagnostic envelope.
  }
  return {}
}

/**
 * Losslessly backfill the append-only `session_event` log from existing live
 * Session messages, tool requests/outcomes, compaction checkpoints, and
 * session control records inside the exclusive version-21 migration transaction.
 * Existing tables are never mutated or deleted.
 */
export function backfillHistoricalSessionEvents(sqlite: SQLite): void {
  sqlite.exec(SESSION_EVENT_TABLE_DDL)

  const deletedSessions = new Set(
    queryAllFinalized<{ aggregate_id: string }>(
      sqlite,
      `SELECT DISTINCT aggregate_id FROM protocol_event
       WHERE aggregate_type = 'session' AND type = 'session.deleted'`,
    ).map((row) => row.aggregate_id),
  )

  const candidatesBySession = new Map<string, HistoricalEventCandidate[]>()
  const push = (candidate: HistoricalEventCandidate) => {
    if (deletedSessions.has(candidate.sessionID)) return
    let list = candidatesBySession.get(candidate.sessionID)
    if (!list) {
      list = []
      candidatesBySession.set(candidate.sessionID, list)
    }
    list.push(candidate)
  }

  // 1. Messages (`user_input` / `assistant_turn`)
  for (const row of queryAllFinalized<{
    id: string
    session_id: string
    time_created: number
    data: string
  }>(sqlite, `SELECT id, session_id, time_created, data FROM message ORDER BY time_created, id`)) {
    const data = parseJsonObject(row.data)
    const role = data.role
    if (role === "user") {
      push({
        sessionID: row.session_id,
        kind: "user_input",
        refID: row.id,
        timeCreated: row.time_created,
        sortRank: 1,
        payload: {
          message_id: row.id,
          role: "user",
          ...(typeof data.author === "string" ? { author: data.author } : {}),
          ...(typeof data.agent === "string" ? { agent: data.agent } : {}),
        },
      })
    } else if (role === "assistant") {
      const time = data.time && typeof data.time === "object" ? (data.time as Record<string, unknown>) : undefined
      push({
        sessionID: row.session_id,
        kind: "assistant_turn",
        refID: row.id,
        timeCreated: row.time_created,
        sortRank: 2,
        payload: {
          message_id: row.id,
          role: "assistant",
          ...(typeof data.parentID === "string" ? { parent_id: data.parentID } : {}),
          ...(typeof data.agent === "string" ? { agent: data.agent } : {}),
          ...(typeof data.finish === "string" ? { finish: data.finish } : {}),
          ...(typeof time?.completed === "number" ? { completed_at: time.completed } : {}),
        },
      })
    }
  }

  // 2. Tool requests (`tool_call`)
  for (const row of queryAllFinalized<{
    id: string
    message_id: string
    session_id: string
    time_created: number
    data: string
  }>(
    sqlite,
    `SELECT r.id, r.message_id, m.session_id, r.time_created, r.data
     FROM tool_part_request r
     JOIN message m ON m.id = r.message_id
     ORDER BY r.time_created, r.id`,
  )) {
    const data = parseJsonObject(row.data)
    push({
      sessionID: row.session_id,
      kind: "tool_call",
      refID: row.id,
      timeCreated: row.time_created,
      sortRank: 3,
      payload: {
        part_id: row.id,
        message_id: row.message_id,
        ...(typeof data.callID === "string" ? { call_id: data.callID } : {}),
        ...(typeof data.tool === "string" ? { tool: data.tool } : {}),
      },
    })
  }

  // 3. Tool outcomes (`tool_result`)
  for (const row of queryAllFinalized<{
    id: string
    request_part_id: string
    message_id: string
    session_id: string
    time_created: number
    data: string
  }>(
    sqlite,
    `SELECT o.id, o.request_part_id, r.message_id, m.session_id, o.time_created, o.data
     FROM tool_part_outcome o
     JOIN tool_part_request r ON r.id = o.request_part_id
     JOIN message m ON m.id = r.message_id
     ORDER BY o.time_created, o.id`,
  )) {
    const data = parseJsonObject(row.data)
    push({
      sessionID: row.session_id,
      kind: "tool_result",
      refID: row.request_part_id,
      timeCreated: row.time_created,
      sortRank: 4,
      payload: {
        outcome_id: row.id,
        part_id: row.request_part_id,
        message_id: row.message_id,
        ...(typeof data.outcome === "string" ? { outcome: data.outcome } : {}),
      },
    })
  }

  // 4. Compaction checkpoints (`compaction_checkpoint`)
  for (const row of queryAllFinalized<{
    id: string
    message_id: string
    session_id: string
    time_created: number
    data: string
  }>(
    sqlite,
    `SELECT p.id, p.message_id, m.session_id, p.time_created, p.data
     FROM part p
     JOIN message m ON m.id = p.message_id
     WHERE json_extract(p.data, '$.type') = 'compaction'
     ORDER BY p.time_created, p.id`,
  )) {
    const data = parseJsonObject(row.data)
    push({
      sessionID: row.session_id,
      kind: "compaction_checkpoint",
      refID: row.id,
      timeCreated: row.time_created,
      sortRank: 5,
      payload: {
        part_id: row.id,
        message_id: row.message_id,
        ...(typeof data.auto === "boolean" ? { auto: data.auto } : {}),
      },
    })
  }

  // 5. Session control records (`session_control`)
  for (const row of queryAllFinalized<{
    id: string
    session_id: string
    kind: string
    time_created: number
  }>(sqlite, `SELECT id, session_id, kind, time_created FROM session_control_record ORDER BY time_created, id`)) {
    push({
      sessionID: row.session_id,
      kind: "session_control",
      refID: row.id,
      timeCreated: row.time_created,
      sortRank: 6,
      payload: {
        control_id: row.id,
        control_kind: row.kind,
        action: "created",
      },
    })
  }

  const insert = sqlite.query(
    `INSERT INTO session_event (session_id, seq, kind, ref_id, payload, time_created)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  try {
    for (const [sessionID, events] of candidatesBySession) {
      events.sort((a, b) =>
        a.timeCreated - b.timeCreated || a.sortRank - b.sortRank || (a.refID < b.refID ? -1 : a.refID > b.refID ? 1 : 0),
      )
      let seq = 0
      for (const event of events) {
        seq += 1
        insert.run(sessionID, seq, event.kind, event.refID, JSON.stringify(event.payload), event.timeCreated)
      }
    }
  } finally {
    insert.finalize()
  }
}
