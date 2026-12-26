import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import z from "zod"
import {
  WorkLedgerArchiveList,
  WorkLedgerArchiveRow,
  WorkLedgerChatRow,
  WorkLedgerChatStatus,
  WorkLedgerList,
  WorkLedgerMissionRow,
  WorkLedgerProjectRow,
  WorkLedgerRow,
  WorkLedgerTaskRow,
} from "@opencorvus-ai/transport-protocol"
import { EngineTaskTable } from "@/engine/engine.sql"
import { findTask, listTaskRows, missionTaskBinding, pendingInteractionCounts, taskUpdatedTimeSql } from "@/engine/store"
import { missionRecord, type MissionTaskProjectionValue } from "@/mission/projection"
import { missionSessionFromInfo } from "@/mission/session"
import { ProjectTable, registeredProject, belongsToRegisteredProject } from "@/project/project.sql"
import { Project } from "@/project/project"
import { Instance } from "@/project/instance"
import { NotFoundError } from "@/storage/db"
import { Session, SessionStatus } from "@/session"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, and, eq, inArray, isNull, sql } from "@/storage/db"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { sessionForkLineage } from "@/session/fork-lineage"
import { ProtocolEventTable } from "@/protocol/protocol.sql"

export {
  WorkLedgerArchiveList,
  WorkLedgerArchiveRow,
  WorkLedgerChatRow,
  WorkLedgerChatStatus,
  WorkLedgerCursor,
  WorkLedgerList,
  WorkLedgerMissionRow,
  WorkLedgerProjectRow,
  WorkLedgerRow,
  WorkLedgerTaskRow,
} from "@opencorvus-ai/transport-protocol"

type WorkLedgerListValue = z.infer<typeof WorkLedgerList>
type WorkLedgerArchiveRowValue = z.infer<typeof WorkLedgerArchiveRow>
type WorkLedgerArchiveListValue = z.infer<typeof WorkLedgerArchiveList>

const TASK_SETTLED_EVENT_TYPES = ["task.settled", "task.stop.settled"] as const

function maxSettledAt(values: readonly (number | undefined)[]): number | undefined {
  let latest: number | undefined
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      latest = latest === undefined ? value : Math.max(latest, value)
    }
  }
  return latest
}

function latestSessionSettledAtMap(db: Database.TxOrDb, sessionIDs: readonly string[]): ReadonlyMap<string, number> {
  const unique = [...new Set(sessionIDs.filter((id) => id.length > 0))]
  if (unique.length === 0) return new Map()
  const rows = db
    .select({
      sessionID: MessageTable.session_id,
      settledAt: sql<number | null>`MAX(CAST(json_extract(${MessageTable.data}, '$.time.completed') AS INTEGER))`,
    })
    .from(MessageTable)
    .where(
      and(
        inArray(MessageTable.session_id, unique),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.time.completed') IS NOT NULL`,
        sql`json_extract(${MessageTable.data}, '$.summary') IS NOT 1`,
      ),
    )
    .groupBy(MessageTable.session_id)
    .all()
  const settled = new Map<string, number>()
  for (const row of rows) {
    if (typeof row.settledAt === "number" && Number.isFinite(row.settledAt) && row.settledAt > 0) {
      settled.set(row.sessionID, row.settledAt)
    }
  }
  return settled
}

function latestTaskSettledAtMap(db: Database.TxOrDb, taskIDs: readonly string[]): ReadonlyMap<string, number> {
  const unique = [...new Set(taskIDs.filter((id) => id.length > 0))]
  if (unique.length === 0) return new Map()
  const rows = db
    .select({
      taskID: ProtocolEventTable.aggregate_id,
      settledAt: sql<number | null>`MAX(${ProtocolEventTable.emitted_at})`,
    })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        inArray(ProtocolEventTable.aggregate_id, unique),
        inArray(ProtocolEventTable.type, [...TASK_SETTLED_EVENT_TYPES]),
      ),
    )
    .groupBy(ProtocolEventTable.aggregate_id)
    .all()
  const settled = new Map<string, number>()
  for (const row of rows) {
    if (row.taskID && typeof row.settledAt === "number" && Number.isFinite(row.settledAt) && row.settledAt > 0) {
      settled.set(row.taskID, row.settledAt)
    }
  }
  return settled
}

type ChatForkProjectionContext = {
  projectWorktrees: ReadonlyMap<string, string>
  forkSources: ReadonlyMap<
    string,
    {
      title: string
      directory: string
      experience?: "chat" | "work"
      available: boolean
    }
  >
  forkCounts: ReadonlyMap<string, number>
}

function buildChatForkProjectionContext(
  db: Database.TxOrDb,
  chatSessions: readonly Session.Info[],
): ChatForkProjectionContext {
  if (chatSessions.length === 0) {
    return {
      projectWorktrees: new Map(),
      forkSources: new Map(),
      forkCounts: new Map(),
    }
  }
  const projectIDs = [...new Set(chatSessions.map((s) => s.projectID).filter(Boolean))]
  const projectWorktrees = new Map<string, string>()
  if (projectIDs.length > 0) {
    const projectRows = db
      .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .where(inArray(ProjectTable.id, projectIDs))
      .all()
    for (const row of projectRows) {
      projectWorktrees.set(row.id, row.worktree)
    }
  }

  const sourceIDs = [
    ...new Set(
      chatSessions
        .map((s) => sessionForkLineage(s.metadata)?.sourceSessionID)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const forkSources = new Map<
    string,
    {
      title: string
      directory: string
      experience?: "chat" | "work"
      available: boolean
    }
  >()
  if (sourceIDs.length > 0) {
    const sourceRows = db
      .select({
        id: SessionTable.id,
        title: SessionTable.title,
        directory: SessionTable.directory,
        kind: SessionTable.kind,
        metadata: SessionTable.metadata,
        timeArchived: SessionTable.time_archived,
      })
      .from(SessionTable)
      .where(and(inArray(SessionTable.id, sourceIDs), sessionNotDeletedSql(SessionTable.id)))
      .all()
    for (const row of sourceRows) {
      const experience = rightSidebarConversationExperience({
        kind: row.kind,
        metadata: row.metadata ?? undefined,
      })
      forkSources.set(row.id, {
        title: row.title,
        directory: row.directory,
        ...(experience ? { experience } : {}),
        available: row.timeArchived === null,
      })
    }
  }

  const chatIDs = [...new Set(chatSessions.map((s) => s.id))]
  const forkCounts = new Map<string, number>()
  if (chatIDs.length > 0 && projectIDs.length > 0) {
    const chatIDJson = JSON.stringify(chatIDs)
    const countRows = db
      .select({
        sourceID: sql<string | null>`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID')`,
        count: sql<number>`COUNT(*)`,
      })
      .from(SessionTable)
      .where(
        and(
          inArray(SessionTable.project_id, projectIDs),
          isNull(SessionTable.time_archived),
          sessionNotDeletedSql(SessionTable.id),
          sql`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID') IN (SELECT value FROM json_each(${chatIDJson}))`,
        ),
      )
      .groupBy(sql`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID')`)
      .all()
    for (const row of countRows) {
      if (row.sourceID && typeof row.count === "number" && row.count > 0) {
        forkCounts.set(row.sourceID, row.count)
      }
    }
  }

  return {
    projectWorktrees,
    forkSources,
    forkCounts,
  }
}

/** The selected reader has its own identity; active sidebar membership is not ownership. */
export async function readWorkLedgerSelection(input: { kind: "task" | "session"; id: string; directory: string }): Promise<WorkLedgerArchiveRowValue> {
  const unavailable = () => new NotFoundError({ message: "Selected Work Ledger item is unavailable in this Project and directory." })
  return Database.transaction((db) => {
    if (Project.isReplay(Instance.project.id)) throw unavailable()
    if (input.kind === "task") {
      const task = findTask(input.id)
      if (!task || task.project_id !== Instance.project.id) throw unavailable()
      const row = workLedgerTaskFromTaskID(task.id, pendingInteractionCounts([task.id]), latestTaskSettledAtMap(db, [task.id]))
      if (!Project.samePath(row.directory, input.directory)) throw unavailable()
      return row
    }
    const session = Session.readLiveInTransaction(db, { sessionID: input.id, projectID: Instance.project.id })
    if (!Project.samePath(session.directory, input.directory)) throw unavailable()
    if (session.kind === "mission") {
      const record = missionRecord(missionSessionFromInfo(session))
      return workLedgerMissionFromRecord(
        session,
        record,
        pendingInteractionCounts(record.tasks.map(task => task.id)),
        latestSessionSettledAtMap(db, [record.sessionID]),
        latestTaskSettledAtMap(db, record.tasks.map((task) => task.id)),
      )
    }
    if (rightSidebarConversationExperience(session)) {
      return workLedgerChatFromSession(
        session,
        latestSessionSettledAtMap(db, [session.id]),
        buildChatForkProjectionContext(db, [session]),
      )
    }
    throw unavailable()
  })
}

type WorkLedgerTopRowCandidate = {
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

type WorkLedgerListInput = {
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

export function canonicalForkSearchPattern(search: string | undefined): string | undefined {
  const term = search?.trim()
  if (!term) return undefined
  // Session titles persist the generated suffix in English. Match the displayed
  // suffix in this same query, before ordering and cursor pagination.
  const normalized = term
    .replace(/\s*[（(]\s*(?:分支|fork)\s*#(\d+)\s*[）)]/giu, " (fork #$1)")
    .replace(/(?:分支|\bfork)\s*#(\d+)/giu, "fork #$1")
    .replace(/\s*[（(]\s*(?:分支|fork)$/iu, " (fork #")
    .replace(/分支$/u, "fork #")
    .trim()
  return normalized === term ? undefined : unicodeCaseInsensitiveGlob(normalized)
}

function chatExecution(sessionID: string) {
  const status = resolveSessionActivityStatus(sessionID)
  if (status !== "active") return { status }
  const local = SessionStatus.executionOccurrence(sessionID)
  const inputMessageID = local?.status && SessionStatus.isExecuting(local.status)
    ? local.inputMessageID
    : SessionPromptOwner.activeExecution(sessionID)?.inputMessageID
  return { status, ...(inputMessageID ? { inputMessageID } : {}) }
}

function workLedgerProjectFromCandidate(candidate: WorkLedgerTopRowCandidate) {
  return WorkLedgerProjectRow.parse({
    kind: "project",
    id: candidate.id,
    title: candidate.title,
    directory: candidate.directory,
    created: candidate.created,
    updated: candidate.updated,
    pinned: candidate.pinned === 1,
  })
}

function workLedgerTaskFromMissionTask(
  task: MissionTaskProjectionValue,
  mission: { missionID: string; sessionID: string },
  pendingInteractions: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
) {
  const lastSettledAt = taskSettledAt.get(task.id)
  return WorkLedgerTaskRow.parse({
    kind: "task",
    id: task.id,
    title: task.title,
    description: task.description,
    directory: task.directory,
    created: task.created,
    started: task.started,
    updated: task.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: task.pinned,
    cancellationStatus: task.cancellationStatus,
    activityStatus: task.activityStatus,
    priority: task.priority,
    source: task.source,
    productPillar: task.productPillar,
    pendingInteractions: pendingInteractions.get(task.id) ?? 0,
    missionID: mission.missionID,
    missionSessionID: mission.sessionID,
  })
}

function workLedgerTaskFromTaskID(
  taskID: string,
  pendingInteractions: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
) {
  const task = findTask(taskID)
  if (!task) throw new Error(`Work Ledger task candidate missing task row: ${taskID}`)
  const item = listTaskRows([task])[0]
  if (!item) throw new Error(`Work Ledger task candidate missing task projection: ${taskID}`)
  const binding = missionTaskBinding(task)
  const lastSettledAt = taskSettledAt.get(task.id)
  return WorkLedgerTaskRow.parse({
    kind: "task",
    id: task.id,
    title: task.title,
    description: task.request,
    directory: item.directory,
    created: task.time_created,
    started: task.time_started,
    updated: task.time_updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: task.time_pinned !== null,
    cancellationStatus: task.stopping ? "cancelling" : "none",
    activityStatus: task.activity_status,
    priority: task.priority,
    source: task.source,
    productPillar: task.product_pillar,
    pendingInteractions: pendingInteractions.get(task.id) ?? 0,
    archived: task.time_archived ?? undefined,
    ...(binding
      ? {
          missionID: binding.missionID,
          missionSessionID: binding.missionSessionID,
        }
      : {}),
  })
}

function workLedgerMissionFromRecord(
  session: Session.Info,
  record: ReturnType<typeof missionRecord>,
  pendingInteractions: ReadonlyMap<string, number>,
  sessionSettledAt: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
) {
  const tasks = record.tasks.map((task) =>
    workLedgerTaskFromMissionTask(
      task,
      { missionID: record.missionID, sessionID: record.sessionID },
      pendingInteractions,
      taskSettledAt,
    ),
  )
  const lastSettledAt = maxSettledAt([
    sessionSettledAt.get(record.sessionID),
    ...tasks.map((task) => task.lastSettledAt),
  ])
  return WorkLedgerMissionRow.parse({
    kind: "mission",
    id: record.missionID,
    missionID: record.missionID,
    sessionID: record.sessionID,
    title: record.title,
    pendingPromptText: record.pendingPrompt?.text,
    directory: record.directory,
    created: record.created,
    started: record.created,
    updated: record.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: session.time.pinned !== undefined,
    archived: record.archived,
    interruptible: record.interruptible,
    outcome: record.outcome?.kind ?? null,
    productPillar: record.productPillar,
    taskStats: record.taskStats,
    pendingInteractions: record.pendingInteractions,
    tasks,
  })
}

function workLedgerChatFromSession(
  session: Session.Info,
  sessionSettledAt: ReadonlyMap<string, number>,
  forkContext: ChatForkProjectionContext,
) {
  const experience = rightSidebarConversationExperience(session)
  if (!experience) throw new Error(`Work Ledger conversation candidate ${session.id} is missing its experience`)
  const lastSettledAt = sessionSettledAt.get(session.id)
  const owningWorktree = forkContext.projectWorktrees.get(session.projectID)
  const projectDirectory =
    owningWorktree && !Project.samePath(owningWorktree, session.directory) ? owningWorktree : undefined
  const lineage = sessionForkLineage(session.metadata)
  const sourceMeta = lineage ? forkContext.forkSources.get(lineage.sourceSessionID) : undefined
  const forkCount = forkContext.forkCounts.get(session.id)
  return WorkLedgerChatRow.parse({
    kind: "chat",
    experience,
    id: session.id,
    sessionID: session.id,
    title: session.title,
    directory: session.directory,
    ...(projectDirectory ? { projectDirectory } : {}),
    created: session.time.created,
    started: session.time.created,
    updated: session.time.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: session.time.pinned !== undefined,
    archived: session.time.archived,
    ...chatExecution(session.id),
    ...(lineage
      ? {
          fork: {
            sourceSessionID: lineage.sourceSessionID,
            ...(sourceMeta?.title ? { sourceTitle: sourceMeta.title } : {}),
            ...(sourceMeta?.directory ? { sourceDirectory: sourceMeta.directory } : {}),
            ...(sourceMeta?.experience ? { sourceExperience: sourceMeta.experience } : {}),
            sourceAvailable: sourceMeta?.available ?? false,
            rootSessionID: lineage.rootSessionID,
            forkedAt: lineage.forkedAt,
            ...(lineage.forkPointMessageID ? { forkPointMessageID: lineage.forkPointMessageID } : {}),
            boundaryMode: lineage.boundaryMode,
            inheritedMessageCount: lineage.inheritedMessageCount,
            isolation: lineage.isolation,
            ...(lineage.worktreeBranch ? { worktreeBranch: lineage.worktreeBranch } : {}),
          },
        }
      : {}),
    ...(forkCount !== undefined && forkCount > 0 ? { forkCount } : {}),
  })
}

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
  const matched = [...candidates].filter((candidate) => Project.samePath(candidate, trimmed))
  return matched.length > 0 ? matched : [trimmed]
}

function topRowCandidates(input: Required<Pick<WorkLedgerListInput, "limit">> & WorkLedgerListInput) {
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
            OR (
              json_type(${SessionTable.metadata}, ${missionRequestPath}) = 'text'
              AND json_extract(${SessionTable.metadata}, ${missionRequestPath}) GLOB ${search ?? null}
            )
            OR ${sessionProjectNameMatches}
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
          AND json_extract(${SessionTable.metadata}, '$.conversation.surface') = 'right-sidebar'
          AND json_extract(${SessionTable.metadata}, '$.conversation.experience') IN ('chat', 'work')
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
            OR json_extract(${SessionTable.metadata}, '$.conversation.experience') GLOB ${search ?? null}
            OR ${SessionTable.title} GLOB ${search ?? null}
            OR (${forkSearch ?? null} IS NOT NULL AND ${SessionTable.title} GLOB ${forkSearch ?? null})
            OR ${SessionTable.id} GLOB ${search ?? null}
            OR ${SessionTable.directory} GLOB ${search ?? null}
            OR ${sessionProjectNameMatches}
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
            OR COALESCE(task_session.directory, ${ProjectTable.worktree}, '') GLOB ${search ?? null}
            OR ${ProjectTable.name} GLOB ${search ?? null}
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

function listWorkLedgerProjection(input: WorkLedgerListInput) {
  return Database.transaction((db) => {
    const limit = input.limit ?? 50
    const candidates = topRowCandidates({ ...input, limit })
    const page = candidates.slice(0, limit)
    const resolvedSessions = new Map<string, Session.Info>()
    const resolvedMissions = new Map<string, ReturnType<typeof missionRecord>>()
    const sessionIDs: string[] = []
    const taskIDs: string[] = []
    const chatSessions: Session.Info[] = []
    for (const candidate of page) {
      if (candidate.kind === "mission") {
        if (!candidate.sessionID) throw new Error(`Work Ledger Mission ${candidate.id} has no Session identity`)
        const session = Session.readLiveInTransaction(db, { sessionID: candidate.sessionID })
        const record = missionRecord(missionSessionFromInfo(session))
        resolvedSessions.set(candidate.sessionID, session)
        resolvedMissions.set(candidate.sessionID, record)
        sessionIDs.push(record.sessionID)
        for (const task of record.tasks) taskIDs.push(task.id)
      } else if (candidate.kind === "chat") {
        const session = Session.readLiveInTransaction(db, { sessionID: candidate.id })
        resolvedSessions.set(candidate.id, session)
        chatSessions.push(session)
        sessionIDs.push(session.id)
      } else if (candidate.kind === "task") {
        taskIDs.push(candidate.id)
      }
    }
    const sessionSettledAt = latestSessionSettledAtMap(db, sessionIDs)
    const interactionCounts = pendingInteractionCounts(taskIDs)
    const taskSettledAt = latestTaskSettledAtMap(db, taskIDs)
    const chatForkContext = buildChatForkProjectionContext(db, chatSessions)
    const rows = page.map((candidate) => {
      // Exhaustive on purpose. The `task` arm used to be an unconditional fallback
      // after three `if`s, so a fifth candidate kind added to the UNION query would
      // have compiled and then been read as a Task — surfacing as a missing Task
      // projection error about something else entirely. `kind` here is a plain
      // literal union rather than a zod union, so `never` is what makes the compiler
      // ask.
      switch (candidate.kind) {
        case "project":
          return workLedgerProjectFromCandidate(candidate)
        case "mission": {
          const sessionID = candidate.sessionID!
          return workLedgerMissionFromRecord(
            resolvedSessions.get(sessionID)!,
            resolvedMissions.get(sessionID)!,
            interactionCounts,
            sessionSettledAt,
            taskSettledAt,
          )
        }
        case "chat":
          return workLedgerChatFromSession(resolvedSessions.get(candidate.id)!, sessionSettledAt, chatForkContext)
        case "task":
          return workLedgerTaskFromTaskID(candidate.id, interactionCounts, taskSettledAt)
        default: {
          const unhandled: never = candidate.kind
          throw new Error(`Unhandled Work Ledger candidate kind: ${String(unhandled)}`)
        }
      }
    })
    const last = page.at(-1)
    return {
      rows,
      nextCursor: candidates.length > limit && last
        ? { updated: last.updated, pinned: last.pinned === 1, rowKey: last.rowKey }
        : null,
    }
  })
}

export async function listWorkLedger(input: WorkLedgerListInput = {}): Promise<WorkLedgerListValue> {
  return WorkLedgerList.parse(listWorkLedgerProjection({ ...input, archivedOnly: false }))
}

export async function listArchivedWorkLedger(
  input: Omit<WorkLedgerListInput, "archivedOnly"> = {},
): Promise<WorkLedgerArchiveListValue> {
  return WorkLedgerArchiveList.parse(listWorkLedgerProjection({ ...input, archivedOnly: true }))
}
