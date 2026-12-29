import { unicodeCaseInsensitiveGlob, unicodeCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"
import { canonicalForkSearchPattern } from "@/session/fork-search"
import { EngineTaskTable } from "@/engine/engine.sql"
import { taskUpdatedTimeSql } from "@/engine/store"
import { ProjectTable, registeredProject, belongsToRegisteredProject } from "@/project/project.sql"
import { matchingStoredDirectories } from "@/session/directory-filter"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, sql } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"

export type WorkLedgerTopRowCandidate = {
  kind: "project" | "mission" | "task" | "chat"
  id: string
  sessionID: string | null
  directory: string
  title: string
  created: number
  updated: number
  pinned: number
  rowKey: string
}

export type WorkLedgerListInput = {
  directory?: string
  search?: string
  limit?: number
  cursorUpdated?: number
  cursorPinned?: boolean
  cursorRowKey?: string
  archivedOnly?: boolean
}

function searchPattern(search: string | undefined): string | undefined {
  const term = search?.trim()
  return term ? unicodeCaseInsensitiveGlob(term) : undefined
}

export { canonicalForkSearchPattern }

function canonicalDirectoryFilterValues(db: Database.TxOrDb, rawDirectory: string | undefined): string[] | undefined {
  const trimmed = rawDirectory?.trim()
  if (!trimmed) return undefined
  const candidates = new Set<string>()
  for (const row of db
    .select({ worktree: ProjectTable.worktree, sandboxes: ProjectTable.sandboxes })
    .from(ProjectTable)
    .where(registeredProject)
    .all()) {
    candidates.add(row.worktree)
    for (const sandbox of row.sandboxes ?? []) candidates.add(sandbox)
  }
  for (const row of db.selectDistinct({ directory: SessionTable.directory }).from(SessionTable).all()) {
    candidates.add(row.directory)
  }
  const matched = matchingStoredDirectories(candidates, trimmed)
  return matched.length > 0 ? matched : [trimmed]
}

export type WorkLedgerDisambiguatorMaps = {
  missions: ReadonlyMap<string, string>
  tasks: ReadonlyMap<string, string>
}

export function computeWorkLedgerDisambiguators(
  items: readonly { id: string; title: string }[],
): Map<string, string> {
  const byTitle = new Map<string, Array<{ id: string; title: string }>>()
  for (const item of items) {
    const key = item.title.trim()
    const group = byTitle.get(key) ?? []
    group.push(item)
    byTitle.set(key, group)
  }
  const resolved = new Map<string, string>()
  for (const group of byTitle.values()) {
    if (group.length <= 1) continue
    const short4Counts = new Map<string, number>()
    for (const item of group) {
      const short4 = item.id.slice(-4)
      short4Counts.set(short4, (short4Counts.get(short4) ?? 0) + 1)
    }
    for (const item of group) {
      const short4 = item.id.slice(-4)
      const shortID = (short4Counts.get(short4) ?? 0) > 1 ? item.id.slice(-8) : short4
      resolved.set(item.id, `(#${shortID})`)
    }
  }
  return resolved
}

export function workLedgerDisambiguatorMapsInTransaction(
  db: Database.TxOrDb,
  archivedOnly = false,
): WorkLedgerDisambiguatorMaps {
  const sessionArchiveCondition = sql`${belongsToRegisteredProject(SessionTable.project_id)} AND ${sessionNotDeletedSql(SessionTable.id)} AND
    ${archivedOnly ? sql`${SessionTable.time_archived} IS NOT NULL` : sql`${SessionTable.time_archived} IS NULL`}`
  const taskNotDeletedCondition = sql`NOT EXISTS (
    SELECT 1
    FROM ${ProtocolEventTable} AS deleted_task_event
    WHERE deleted_task_event.aggregate_type = 'task'
      AND deleted_task_event.aggregate_id = ${EngineTaskTable.id}
      AND deleted_task_event.type = 'task.deleted'
  )`
  const missionRows = db.all<{ id: string; title: string }>(sql`
    SELECT
      json_extract(${SessionTable.metadata}, '$.mission.id') AS id,
      ${SessionTable.title} AS title
    FROM ${SessionTable}
    WHERE ${SessionTable.kind} = 'mission'
      AND ${sessionArchiveCondition}
      AND json_extract(${SessionTable.metadata}, '$.mission.id') IS NOT NULL
  `)
  const taskRows = db.all<{ id: string; title: string }>(sql`
    SELECT
      ${EngineTaskTable.id} AS id,
      ${EngineTaskTable.title} AS title
    FROM ${EngineTaskTable}
    INNER JOIN ${ProjectTable} ON ${EngineTaskTable.project_id} = ${ProjectTable.id}
    WHERE ${registeredProject}
      AND ${taskNotDeletedCondition}
      AND ${archivedOnly ? sql`${EngineTaskTable.time_archived} IS NOT NULL` : sql`${EngineTaskTable.time_archived} IS NULL`}
  `)
  return {
    missions: computeWorkLedgerDisambiguators(missionRows),
    tasks: computeWorkLedgerDisambiguators(taskRows),
  }
}

function matchDisambiguatorItemIDs(
  items: readonly { id: string; title: string }[],
  disambiguators: ReadonlyMap<string, string>,
  rawSearch: string | undefined,
): string[] {
  const term = rawSearch?.trim()
  if (!term) return []
  const matched: string[] = []
  for (const item of items) {
    const disambiguator = disambiguators.get(item.id)
    if (!disambiguator) continue
    const display = item.title ? `${item.title} ${disambiguator}` : disambiguator
    if (unicodeCaseInsensitiveIncludes(disambiguator, term) || unicodeCaseInsensitiveIncludes(display, term)) {
      matched.push(item.id)
    }
  }
  return matched
}

export function topRowCandidates(
  input: Required<Pick<WorkLedgerListInput, "limit">> & WorkLedgerListInput,
  precomputed?: WorkLedgerDisambiguatorMaps,
) {
  const search = searchPattern(input.search)
  const forkSearch = canonicalForkSearchPattern(input.search)
  const limit = input.limit + 1
  const archivedOnly = input.archivedOnly === true
  const missionRequestPath = "$.mission.pendingPrompt.text"
  const sessionProjectNameMatches = sql`EXISTS (
    SELECT 1
    FROM ${ProjectTable}
    WHERE ${ProjectTable.id} = ${SessionTable.project_id}
      AND ${ProjectTable.name} GLOB ${search ?? null}
  )`
  const sessionMessageTextMatches = (sessionIdColumn: ReturnType<typeof sql> | typeof SessionTable.id | typeof EngineTaskTable.session_id) => sql`EXISTS (
    SELECT 1
    FROM ${MessageTable} AS search_msg
    INNER JOIN ${PartTable} AS search_part ON search_part.message_id = search_msg.id
    WHERE search_msg.session_id = ${sessionIdColumn}
      AND COALESCE(json_extract(search_msg.data, '$.summary'), 0) != 1
      AND json_extract(search_msg.data, '$.copySources') IS NULL
      AND json_extract(search_part.data, '$.type') = 'text'
      AND COALESCE(json_extract(search_part.data, '$.source'), 'user') != 'system'
      AND COALESCE(json_extract(search_part.data, '$.kind'), 'user_content') NOT IN ('context', 'control')
      AND json_extract(search_part.data, '$.text') GLOB ${search ?? null}
  )`
  const sessionArchiveCondition = sql`${belongsToRegisteredProject(SessionTable.project_id)} AND ${sessionNotDeletedSql(SessionTable.id)} AND
    ${archivedOnly ? sql`${SessionTable.time_archived} IS NOT NULL` : sql`${SessionTable.time_archived} IS NULL`}`
  const taskNotDeletedCondition = sql`NOT EXISTS (
    SELECT 1
    FROM ${ProtocolEventTable} AS deleted_task_event
    WHERE deleted_task_event.aggregate_type = 'task'
      AND deleted_task_event.aggregate_id = ${EngineTaskTable.id}
      AND deleted_task_event.type = 'task.deleted'
  )`
  const taskArchiveCondition = archivedOnly
    ? sql`${EngineTaskTable.time_archived} IS NOT NULL AND ${taskNotDeletedCondition}`
    : sql`${EngineTaskTable.time_archived} IS NULL
        AND ${taskNotDeletedCondition}
        AND NOT EXISTS (
          SELECT 1
          FROM ${SessionTable} AS mission_root
          WHERE ${EngineTaskTable.source} = 'mission'
            AND json_extract(${EngineTaskTable.metadata}, '$.actor') = 'mission'
            AND mission_root.id = json_extract(${EngineTaskTable.metadata}, '$.mission.session_id')
            AND mission_root.project_id = ${EngineTaskTable.project_id}
            AND mission_root.kind = 'mission'
            AND json_extract(mission_root.metadata, '$.mission.id') = json_extract(${EngineTaskTable.metadata}, '$.mission.id')
        )`
  return Database.use((db) => {
    const directories = canonicalDirectoryFilterValues(db, input.directory)
    const directoryJson = directories ? JSON.stringify(directories) : null
    const matchesDirectory = (column: ReturnType<typeof sql> | typeof ProjectTable.worktree | typeof SessionTable.directory) =>
      directoryJson === null
        ? sql`1 = 1`
        : sql`${column} IN (SELECT value FROM json_each(${directoryJson}))`
    let matchedMissionDisambiguatorJson: string | null = null
    let matchedTaskDisambiguatorJson: string | null = null
    if (search) {
      const maps = precomputed ?? workLedgerDisambiguatorMapsInTransaction(db, archivedOnly)
      if (maps.missions.size > 0) {
        const missionItems = db.all<{ id: string; title: string }>(sql`
          SELECT
            json_extract(${SessionTable.metadata}, '$.mission.id') AS id,
            ${SessionTable.title} AS title
          FROM ${SessionTable}
          WHERE ${SessionTable.kind} = 'mission'
            AND ${sessionArchiveCondition}
            AND json_extract(${SessionTable.metadata}, '$.mission.id') IS NOT NULL
        `)
        const ids = matchDisambiguatorItemIDs(missionItems, maps.missions, input.search)
        if (ids.length > 0) matchedMissionDisambiguatorJson = JSON.stringify(ids)
      }
      if (maps.tasks.size > 0) {
        const taskItems = db.all<{ id: string; title: string }>(sql`
          SELECT
            ${EngineTaskTable.id} AS id,
            ${EngineTaskTable.title} AS title
          FROM ${EngineTaskTable}
          INNER JOIN ${ProjectTable} ON ${EngineTaskTable.project_id} = ${ProjectTable.id}
          WHERE ${registeredProject}
            AND ${taskNotDeletedCondition}
            AND ${archivedOnly ? sql`${EngineTaskTable.time_archived} IS NOT NULL` : sql`${EngineTaskTable.time_archived} IS NULL`}
        `)
        const ids = matchDisambiguatorItemIDs(taskItems, maps.tasks, input.search)
        if (ids.length > 0) matchedTaskDisambiguatorJson = JSON.stringify(ids)
      }
    }
    const matchesMissionDisambiguator = matchedMissionDisambiguatorJson
      ? sql`OR json_extract(${SessionTable.metadata}, '$.mission.id') IN (SELECT value FROM json_each(${matchedMissionDisambiguatorJson}))`
      : sql``
    const matchesChildTaskDisambiguator = matchedTaskDisambiguatorJson
      ? sql`OR mission_task.id IN (SELECT value FROM json_each(${matchedTaskDisambiguatorJson}))`
      : sql``
    const matchesTaskDisambiguator = matchedTaskDisambiguatorJson
      ? sql`OR ${EngineTaskTable.id} IN (SELECT value FROM json_each(${matchedTaskDisambiguatorJson}))`
      : sql``
    return db.all<WorkLedgerTopRowCandidate>(sql`
      WITH top_rows AS (
        SELECT
          'project' AS kind,
          ${ProjectTable.id} AS id,
          NULL AS sessionID,
          ${ProjectTable.worktree} AS directory,
          COALESCE(${ProjectTable.name}, '') AS title,
          ${ProjectTable.time_created} AS created,
          ${ProjectTable.time_updated} AS updated
          ,CASE WHEN ${ProjectTable.time_pinned} IS NULL THEN 0 ELSE 1 END AS pinned
        FROM ${ProjectTable}
        WHERE ${registeredProject} AND ${archivedOnly ? 0 : 1} = 1
          AND ${matchesDirectory(ProjectTable.worktree)}
          AND (
            ${search ?? null} IS NULL
            OR ${ProjectTable.name} GLOB ${search ?? null}
            OR ${ProjectTable.id} GLOB ${search ?? null}
            OR ${ProjectTable.worktree} GLOB ${search ?? null}
          )
        UNION ALL
        SELECT
          'mission' AS kind,
          json_extract(${SessionTable.metadata}, '$.mission.id') AS id,
          ${SessionTable.id} AS sessionID,
          ${SessionTable.directory} AS directory,
          ${SessionTable.title} AS title,
          ${SessionTable.time_created} AS created,
          ${SessionTable.time_updated} AS updated
          ,CASE WHEN ${SessionTable.time_pinned} IS NULL THEN 0 ELSE 1 END AS pinned
        FROM ${SessionTable}
        WHERE ${SessionTable.kind} = 'mission'
          AND ${sessionArchiveCondition}
          AND json_extract(${SessionTable.metadata}, '$.mission.id') IS NOT NULL
          AND (
            ${matchesDirectory(SessionTable.directory)}
            OR EXISTS (
              SELECT 1
              FROM ${ProjectTable} AS owning_project
              WHERE owning_project.id = ${SessionTable.project_id}
                AND ${matchesDirectory(sql`owning_project.worktree`)}
            )
          )
          AND (
            ${search ?? null} IS NULL
            OR 'mission' GLOB ${search ?? null}
            OR ${SessionTable.title} GLOB ${search ?? null}
            OR ${SessionTable.directory} GLOB ${search ?? null}
            OR json_extract(${SessionTable.metadata}, '$.mission.id') GLOB ${search ?? null}
            ${matchesMissionDisambiguator}
            OR (
              json_type(${SessionTable.metadata}, ${missionRequestPath}) = 'text'
              AND json_extract(${SessionTable.metadata}, ${missionRequestPath}) GLOB ${search ?? null}
            )
            OR ${sessionProjectNameMatches}
            OR ${sessionMessageTextMatches(SessionTable.id)}
            OR EXISTS (
              SELECT 1
              FROM ${EngineTaskTable} AS mission_task
              WHERE mission_task.project_id = ${SessionTable.project_id}
                AND mission_task.time_archived IS NULL
                AND NOT EXISTS (
                  SELECT 1
                  FROM ${ProtocolEventTable} AS deleted_mission_task_event
                  WHERE deleted_mission_task_event.aggregate_type = 'task'
                    AND deleted_mission_task_event.aggregate_id = mission_task.id
                    AND deleted_mission_task_event.type = 'task.deleted'
                )
                AND mission_task.source = 'mission'
                AND json_extract(mission_task.metadata, '$.actor') = 'mission'
                AND json_extract(mission_task.metadata, '$.mission.id') = json_extract(${SessionTable.metadata}, '$.mission.id')
                AND json_extract(mission_task.metadata, '$.mission.session_id') = ${SessionTable.id}
                AND (
                  'task' GLOB ${search ?? null}
                  OR mission_task.title GLOB ${search ?? null}
                  OR mission_task.id GLOB ${search ?? null}
                  ${matchesChildTaskDisambiguator}
                )
            )
          )
        UNION ALL
        SELECT
          'chat' AS kind,
          ${SessionTable.id} AS id,
          ${SessionTable.id} AS sessionID,
          ${SessionTable.directory} AS directory,
          ${SessionTable.title} AS title,
          ${SessionTable.time_created} AS created,
          ${SessionTable.time_updated} AS updated
          ,CASE WHEN ${SessionTable.time_pinned} IS NULL THEN 0 ELSE 1 END AS pinned
        FROM ${SessionTable}
        WHERE ${SessionTable.kind} = 'assistant'
          AND ${sessionArchiveCondition}
          AND (
            (
              json_extract(${SessionTable.metadata}, '$.conversation.surface') = 'right-sidebar'
              AND json_extract(${SessionTable.metadata}, '$.conversation.experience') IN ('chat', 'work')
            )
            OR (
              json_extract(${SessionTable.metadata}, '$.sideChat.sourceSessionID') IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM ${SessionTable} AS side_source
                WHERE side_source.id = json_extract(${SessionTable.metadata}, '$.sideChat.sourceSessionID')
                  AND side_source.project_id = ${SessionTable.project_id}
                  AND NOT EXISTS (
                    SELECT 1
                    FROM ${ProtocolEventTable} AS deleted_side_source_event
                    WHERE deleted_side_source_event.aggregate_type = 'session'
                      AND deleted_side_source_event.aggregate_id = side_source.id
                      AND deleted_side_source_event.type = 'session.deleted'
                  )
              )
            )
          )
          AND (
            ${matchesDirectory(SessionTable.directory)}
            OR EXISTS (
              SELECT 1
              FROM ${ProjectTable} AS owning_project
              WHERE owning_project.id = ${SessionTable.project_id}
                AND ${matchesDirectory(sql`owning_project.worktree`)}
            )
          )
          AND (
            ${search ?? null} IS NULL
            OR 'chat' GLOB ${search ?? null}
            OR COALESCE(json_extract(${SessionTable.metadata}, '$.conversation.experience'), 'chat') GLOB ${search ?? null}
            OR ${SessionTable.title} GLOB ${search ?? null}
            OR (${forkSearch ?? null} IS NOT NULL AND ${SessionTable.title} GLOB ${forkSearch ?? null})
            OR ${SessionTable.id} GLOB ${search ?? null}
            OR ${SessionTable.directory} GLOB ${search ?? null}
            OR ${sessionProjectNameMatches}
            OR ${sessionMessageTextMatches(SessionTable.id)}
          )
        UNION ALL
        SELECT
          'task' AS kind,
          ${EngineTaskTable.id} AS id,
          ${EngineTaskTable.session_id} AS sessionID,
          COALESCE(task_session.directory, ${ProjectTable.worktree}, '') AS directory,
          ${EngineTaskTable.title} AS title,
          ${EngineTaskTable.time_created} AS created,
          ${taskUpdatedTimeSql} AS updated
          ,CASE WHEN ${EngineTaskTable.time_pinned} IS NULL THEN 0 ELSE 1 END AS pinned
        FROM ${EngineTaskTable}
        LEFT JOIN ${SessionTable} AS task_session ON ${EngineTaskTable.session_id} = task_session.id
        LEFT JOIN ${ProjectTable} ON ${EngineTaskTable.project_id} = ${ProjectTable.id}
        WHERE ${registeredProject} AND (${taskArchiveCondition})
          AND ${matchesDirectory(sql`COALESCE(task_session.directory, ${ProjectTable.worktree}, '')`)}
          AND (
            ${search ?? null} IS NULL
            OR 'task' GLOB ${search ?? null}
            OR ${EngineTaskTable.title} GLOB ${search ?? null}
            OR ${EngineTaskTable.id} GLOB ${search ?? null}
            ${matchesTaskDisambiguator}
            OR COALESCE(task_session.directory, ${ProjectTable.worktree}, '') GLOB ${search ?? null}
            OR ${ProjectTable.name} GLOB ${search ?? null}
            OR (${EngineTaskTable.session_id} IS NOT NULL AND ${sessionMessageTextMatches(EngineTaskTable.session_id)})
          )
      )
      SELECT
        kind,
        id,
        sessionID,
        directory,
        title,
        created,
        updated,
        pinned,
        kind || ':' || id AS rowKey
      FROM top_rows
      WHERE (
        ${input.cursorUpdated ?? null} IS NULL
        OR pinned < ${input.cursorPinned ? 1 : 0}
        OR (pinned = ${input.cursorPinned ? 1 : 0} AND updated < ${input.cursorUpdated ?? null})
        OR (pinned = ${input.cursorPinned ? 1 : 0} AND updated = ${input.cursorUpdated ?? null} AND (kind || ':' || id) < ${input.cursorRowKey ?? null})
      )
      ORDER BY pinned DESC, updated DESC, rowKey DESC
      LIMIT ${limit}
    `)
  })
}
