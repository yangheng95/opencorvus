import { inArray, sql, type SQL } from "drizzle-orm"

export const TREE_QUERY_PAGE_SIZE = 64

/** Follow primary keys upwards. UNION terminates cycles for the caller to report. */
export function sessionAncestorIDsSql(sessionID: string, limit?: number) {
  return sql`WITH RECURSIVE ancestors(id) AS (
    VALUES (${sessionID})
    UNION
    SELECT s.parent_id FROM ancestors a JOIN session s ON s.id = a.id WHERE s.parent_id IS NOT NULL
    ${limit === undefined ? sql`` : sql`LIMIT ${limit}`}
  ) SELECT id FROM ancestors`
}

export function sessionChildrenPageSql(
  projectID: string,
  parentIDs: string[],
  cursor?: { timeCreated: number; id: string },
) {
  return sql`
    SELECT id, time_created AS timeCreated FROM session
    WHERE likely(project_id = ${projectID}) AND ${inArray(sql`parent_id`, parentIDs)}
      ${cursor ? sql`AND (time_created, id) > (${cursor.timeCreated}, ${cursor.id})` : sql``}
    ORDER BY time_created, id
    LIMIT ${TREE_QUERY_PAGE_SIZE}
  `
}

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
