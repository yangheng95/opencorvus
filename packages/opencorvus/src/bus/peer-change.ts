import { sessionBelongsToTask } from "@/engine/task-session-lineage"
import { randomUUID } from "node:crypto"
import { Database, sql } from "@/storage/db"
import type { BusEvent } from "./bus-event"

export const busRuntimeID = randomUUID()
type Project = { projectID: string; projectGeneration: string }

// Write in the same transaction as the source. The revision is independent of
// delivery, checkpointing and retention. Preserve an unseen different message
// as a need for full hydration, even across many updates of the newest one.
export function recordPeerChange(
  db: Database.TxOrDb,
  project: Project,
  change: NonNullable<BusEvent.Projection["peer"]>,
  writer: string,
) {
  db.run(sql`
    INSERT INTO session_peer_change(project_id,generation,session_id,writer,lane,message_id,previous_other)
    VALUES(${project.projectID}, ${project.projectGeneration}, ${change.sessionID}, ${writer},
      ${change.lane}, ${change.messageID ?? null}, 0)
    ON CONFLICT(project_id,generation,session_id,writer,lane) DO UPDATE SET
      revision=excluded.revision,
      previous_other=CASE WHEN message_id IS excluded.message_id THEN previous_other ELSE revision END,
      message_id=excluded.message_id
  `)
}

export function deleteSessionPeerChangesInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; sessionIDs: readonly string[] },
): void {
  if (input.sessionIDs.length === 0) return
  db.run(sql`
    DELETE FROM session_peer_change
    WHERE project_id = ${input.projectID}
      AND session_id IN (${sql.join(
        input.sessionIDs.map((sessionID) => sql`${sessionID}`),
        sql`, `,
      )})
  `)
}

export function peerMessageReader(scope: "assistant" | Project) {
  const epoch = Database.physicalConnectionEpoch()
  // AUTOINCREMENT advances on both inserts and coalescing upserts. Physical
  // Project retirement can remove even the last row without rewinding it.
  const tip = (db: Database.TxOrDb) =>
    db.get<{ position: number }>(sql`
      SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='session_peer_change'), 0) AS position
    `)!.position
  let position = Database.use(tip)
  return (onExternalCommit?: () => void): Array<{ sessionID: string; messageID?: string | null }> => {
    if (Database.physicalConnectionEpoch() !== epoch) throw new Error("Session stream database changed")
    onExternalCommit?.()
    return Database.readSnapshot(db => {
      const end = tip(db)
      if (end === position) return []
      if (end < position) throw new Error("Session stream change cursor invalidated")
      const changes = scope === "assistant"
        ? db.all<{ sessionID: string }>(sql`
            SELECT DISTINCT session_id AS sessionID FROM session_peer_change
            WHERE revision > ${position} AND writer <> ${busRuntimeID} AND lane='assistant'`)
        : db.all<{ sessionID: string; messageID: string | null }>(sql`
            SELECT DISTINCT session_id AS sessionID,
              CASE WHEN previous_other <= ${position} THEN message_id END AS messageID
            FROM session_peer_change
            WHERE revision > ${position} AND writer <> ${busRuntimeID}
              AND project_id=${scope.projectID} AND generation=${scope.projectGeneration}`)
      position = end
      return changes
    })
  }
}

// Retain revision evidence with the replay incarnation, including periods
// with no active stream. Never advance a different Task's peer cursor.
export function taskPeerCursor(taskID: string) {
  const scope = Database.use(db => db.get<Project>(sql`
    SELECT p.id AS projectID, p.generation AS projectGeneration FROM engine_task t
    JOIN project p ON p.id=t.project_id WHERE t.id=${taskID}`))
  if (!scope) return () => false
  const read = peerMessageReader(scope)
  return () => read().some(change => sessionBelongsToTask(change.sessionID, taskID))
}
