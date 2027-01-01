import { isStandaloneInteractionSession, sessionLineageIdentity } from "@/engine/task-session-lineage"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Question } from "@/question"
import { Database, and, eq, isNull, sql } from "@/storage/db"
import { projectSessionTreeSql } from "./tree-sql"

type Root = { id: string; projectID: string }

/** Count durable requests independently of live Session activity. Read the
 * publications once per project on a page, including pending child agents. */
export function pendingSessionInteractionCounts(sessions: readonly Root[]) {
  return Database.readSnapshot((db) => {
    const counts = new Map<string, number>()
    for (const [projectID, roots] of Map.groupBy(sessions, session => session.projectID)) {
      const ids = roots.map(root => root.id)
      const tree = db.all<{ id: string }>(sql`
        ${projectSessionTreeSql(sql`SELECT value, ${projectID} FROM json_each(${JSON.stringify(ids)})`)}
        SELECT id FROM session_tree
      `)
      const sessionIDs = tree.map(row => row.id).filter(id => isStandaloneInteractionSession(id, projectID))
      if (!sessionIDs.length) continue
      const owners = new Set(ids)
      function add(sessionID: string, count: number) {
        const root = owners.has(sessionID)
          ? sessionID
          : sessionLineageIdentity(sessionID)?.sessionIDs.find(id => owners.has(id))
        if (root) counts.set(root, (counts.get(root) ?? 0) + count)
      }
      const permissions = db
        .select({ sessionID: PermissionLedgerTable.session_id, count: sql<number>`COUNT(*)` })
        .from(PermissionLedgerTable)
        .where(and(
          eq(PermissionLedgerTable.event_type, "requested"),
          eq(PermissionLedgerTable.project_id, projectID),
          sql`${PermissionLedgerTable.session_id} IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)}))`,
          isNull(PermissionLedgerTable.task_id),
          sql`NOT EXISTS (
            SELECT 1
            FROM permission_ledger AS decision
            WHERE decision.decision_slot = ${PermissionLedgerTable.request_id}
          )`,
        ))
        .groupBy(PermissionLedgerTable.session_id)
        .all()
      for (const row of permissions) {
        if (row.sessionID !== null) add(row.sessionID, row.count)
      }
      for (const { request, terminal } of Question.publicationHistory({ projectID, sessionIDs })) {
        if (!terminal) add(request.sessionID, 1)
      }
    }
    return counts
  })
}

export function pendingSessionInteractionCount(session: Root) {
  return pendingSessionInteractionCounts([session]).get(session.id) ?? 0
}
