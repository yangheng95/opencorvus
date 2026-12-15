import { sql, type SQL } from "drizzle-orm"

/** Roots yield (session id, project id). Each edge stays in the root's project.
 * Most children share the parent's project, so tell SQLite to prefer looking
 * up that parent over rescanning the entire project at every recursive step. */
export function projectSessionTreeSql(roots: SQL) {
  return sql`WITH RECURSIVE session_tree(id, project_id) AS (
    ${roots}
    UNION
    SELECT child.id, child.project_id
    FROM session_tree parent JOIN session child ON child.parent_id = parent.id
    WHERE likely(child.project_id = parent.project_id)
  )`
}
