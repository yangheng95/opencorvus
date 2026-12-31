import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { MessageTable } from "@/session/session.sql"
import { Database, sql } from "@/storage/db"

type ActivityEdge = { at: number; running: boolean }

/** One clock for a Task, even when multiple workers stream at the same time. */
export function measureTaskActivity(runStartedAt: number, edges: readonly ActivityEdge[]) {
  let elapsedMs = 0
  let observedAt = runStartedAt
  let active = false
  for (const edge of edges) {
    if (active) elapsedMs += Math.max(0, edge.at - observedAt)
    observedAt = Math.max(observedAt, edge.at)
    active = edge.running
  }
  return { runStartedAt, elapsedMs, observedAt, active }
}

/** Read only timing facts, independent of the conversation's message and replay windows. */
export function taskConversationActivity(
  task: { id: string; sessionID?: string | null; time: { started: number } },
  until: number,
  rewindCursor: number | null,
) {
  return Database.use(db => {
    const root = db.get<{ created: number | null }>(sql`
      SELECT max(time_created) AS created FROM ${MessageTable}
      WHERE session_id = ${task.sessionID ?? null} AND json_extract(data, '$.role') = 'user'
        ${rewindCursor == null ? sql`` : sql`AND time_created <= ${rewindCursor}`}
    `)
    const rows = db.all<{ at: number; kind: string }>(sql`
      SELECT emitted_at AS at, type AS kind FROM ${ProtocolEventTable}
      WHERE aggregate_type = 'task' AND aggregate_id = ${task.id} AND seq <= ${until}
        ${rewindCursor == null ? sql`` : sql`AND emitted_at <= ${rewindCursor}`}
        AND (type IN ('task.created', 'task.message', 'task.settled', 'task.stop.settled')
          OR (type = 'agent.execution.lifecycle' AND json_extract(payload, '$.status.type') IN ('streaming', 'retry')))
      ORDER BY emitted_at, seq
    `)
    return measureTaskActivity(root?.created ?? task.time.started, rows.map(row => ({
      at: row.at,
      running: row.kind !== "task.settled" && row.kind !== "task.stop.settled",
    })))
  })
}
