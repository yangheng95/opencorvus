import { sql } from "drizzle-orm"
import { projectSessionTreeSql } from "@/session/tree-sql"
import type { Database } from "@/storage/db"

export function taskSessionRootSql(taskID: string) {
  return sql`
    SELECT root.id, root.project_id FROM engine_task task
    JOIN session root ON root.id = task.session_id AND root.project_id = task.project_id
    WHERE task.id = ${taskID}
  `
}

export function taskSessionTreeSql(taskID: string) {
  return projectSessionTreeSql(taskSessionRootSql(taskID))
}

export function listTaskSessionIDsInTransaction(db: Database.TxOrDb, taskID: string): string[] {
  return db
    .all<{ id: string }>(sql`${taskSessionTreeSql(taskID)} SELECT id FROM session_tree ORDER BY id`)
    .map((row) => row.id)
}
