import { TaskActivityStatus } from "@/engine/model"
import z from "zod"
import { listMissionTasks, listTaskRows, pendingInteractionCounts } from "@/engine/store"
import { isStandaloneInteractionSession } from "@/engine/task-session-lineage"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Question } from "@/question"
import { assistantAcceptsInputSql } from "@/session/reply-boundary"
import { projectSessionTreeSql } from "@/session/tree-sql"
import {
  MissionStatusSnapshot,
  missionStatusSnapshot,
  taskStatusDetailFromBoard,
} from "@/status/task-status-snapshot"
import { readTaskStatusFacts } from "@/workbench/board"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { MissionID, MissionPendingPrompt, ProductPillarSchema } from "./schema"
import { missionPendingPrompt, type MissionSession } from "./session"
import { Database, and, eq, inArray, isNull, sql } from "@/storage/db"
import { currentMissionOutcome, MissionBoardLane, missionBoardProjection } from "./board"
import { MissionOutcomeFact } from "./completion"

const MissionTaskProjection = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  cancellationStatus: z.enum(["none", "cancelling"]),
  activityStatus: TaskActivityStatus,
  latestTurnFailed: z.boolean().optional(),
  priority: z.enum(["critical", "high", "normal", "low"]),
  source: z.string(),
  productPillar: ProductPillarSchema,
  directory: z.string(),
  created: z.number(),
  updated: z.number(),
  pinned: z.boolean(),
  started: z.number(),
})

const MissionTaskStats = z.object({
  total: z.number(),
  running: z.number(),
  inactive: z.number(),
})

export const MissionRecord = z.object({
  missionID: MissionID,
  sessionID: z.string(),
  title: z.string(),
  directory: z.string(),
  created: z.number(),
  updated: z.number(),
  archived: z.number().optional(),
  interruptible: z.boolean(),
  latestTurnFailed: z.boolean().optional(),
  productPillar: ProductPillarSchema,
  boardLane: MissionBoardLane,
  pendingInteractions: z.number().int().nonnegative(),
  pendingPrompt: MissionPendingPrompt.optional(),
  outcome: MissionOutcomeFact.optional(),
  tasks: MissionTaskProjection.array(),
  taskStats: MissionTaskStats,
})

export type MissionTaskProjectionValue = z.infer<typeof MissionTaskProjection>
type MissionTaskStatsValue = z.infer<typeof MissionTaskStats>
type MissionRecordValue = z.infer<typeof MissionRecord>

function missionTaskStats(tasks: MissionTaskProjectionValue[]): MissionTaskStatsValue {
  return tasks.reduce(
    (stats, task) => {
      stats.total += 1
      stats[task.activityStatus] += 1
      return stats
    },
    { total: 0, running: 0, inactive: 0 },
  )
}

function failedLatestTurns(sessionIDs: string[]) {
  const replies = Database.use(db => db.all<{ sessionID: string; failed: number | null }>(sql`
    SELECT s.id AS sessionID, (
      SELECT json_extract(reply.data, '$.error') IS NOT NULL
      FROM message AS reply
      WHERE reply.session_id = s.id
        AND ${assistantAcceptsInputSql({ data: sql`reply.data`, userMessageID: sql`latest.id` })}
        AND coalesce(json_extract(reply.data, '$.summary'), 0) <> 1
        AND coalesce(json_extract(reply.data, '$.author'), '') <> 'compaction'
      ORDER BY reply.time_created DESC, reply.id DESC LIMIT 1
    ) AS failed
    FROM session AS s
    JOIN message AS latest ON latest.id = (
      SELECT id FROM message WHERE session_id = s.id AND json_extract(data, '$.role') = 'user'
      ORDER BY time_created DESC, id DESC LIMIT 1
    )
    WHERE s.id IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)}))
  `))
  return new Set(replies.filter(row => row.failed).map(row => row.sessionID))
}

function projectMissionTasks(session: MissionSession) {
  const rows = listTaskRows(
    listMissionTasks({ projectID: session.projectID, missionID: session.missionID, sessionID: session.id }),
  )
  const failed = failedLatestTurns([session.id, ...rows.flatMap(({ task }) => task.session_id ? [task.session_id] : [])])
  const tasks = rows.map(({ task, directory }) => {
    return MissionTaskProjection.parse({
      id: task.id,
      title: task.title,
      description: task.request,
      cancellationStatus: task.stopping ? "cancelling" : "none",
      activityStatus: task.activity_status,
      latestTurnFailed: task.session_id !== null && failed.has(task.session_id),
      priority: task.priority,
      source: task.source,
      productPillar: task.product_pillar,
      directory,
      created: task.time_created,
      updated: task.time_updated,
      pinned: task.time_pinned !== null,
      started: task.time_started,
    })
  })
  return { tasks, latestTurnFailed: failed.has(session.id) }
}

function pendingMissionSessionInteractionCount(session: Pick<MissionSession, "id" | "projectID">): number {
  return Database.use((db) => {
    const treeRows = db.all<{ id: string }>(sql`
      ${projectSessionTreeSql(sql`SELECT ${session.id} AS id, ${session.projectID} AS project_id`)}
      SELECT id FROM session_tree
    `)
    const standaloneSessionIDs = treeRows
      .map((row) => row.id)
      .filter((sessionID) => isStandaloneInteractionSession(sessionID, session.projectID))
    if (standaloneSessionIDs.length === 0) return 0
    const pendingPermissions =
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(PermissionLedgerTable)
        .where(
          and(
            eq(PermissionLedgerTable.event_type, "requested"),
            eq(PermissionLedgerTable.project_id, session.projectID),
            inArray(PermissionLedgerTable.session_id, standaloneSessionIDs),
            isNull(PermissionLedgerTable.task_id),
            sql`NOT EXISTS (
              SELECT 1
              FROM permission_ledger AS decision
              WHERE decision.decision_slot = ${PermissionLedgerTable.request_id}
            )`,
          ),
        )
        .get()?.count ?? 0
    const pendingQuestions = Question.publicationHistory({
      projectID: session.projectID,
      sessionIDs: standaloneSessionIDs,
    }).filter((facts) => !facts.terminal).length
    return pendingPermissions + pendingQuestions
  })
}

export function missionRecord(session: MissionSession): MissionRecordValue {
  const { tasks, latestTurnFailed } = projectMissionTasks(session)
  const interruptible = resolveSessionActivityStatus(session.id) === "active"
  const pendingByTask = pendingInteractionCounts(tasks.map((task) => task.id))
  const pendingInteractions =
    pendingMissionSessionInteractionCount(session) +
    tasks.reduce((total, task) => total + (pendingByTask.get(task.id) ?? 0), 0)
  const board = missionBoardProjection(session, {
    interruptible,
    hasFailedTurn: latestTurnFailed || tasks.some(task => task.activityStatus === "inactive" && task.latestTurnFailed),
    pendingInteractions,
    taskActivityStates: tasks.map((task) => ({
      activityStatus: task.activityStatus,
      cancellationStatus: task.cancellationStatus,
    })),
  })
  return MissionRecord.parse({
    missionID: session.missionID,
    sessionID: session.id,
    title: session.title,
    directory: session.directory,
    created: session.time.created,
    updated: session.time.updated,
    archived: session.time.archived,
    interruptible,
    latestTurnFailed,
    productPillar: session.productPillar,
    boardLane: board.lane,
    pendingInteractions: board.pendingInteractions,
    pendingPrompt: missionPendingPrompt(session),
    outcome: board.outcome,
    tasks,
    taskStats: missionTaskStats(tasks),
  })
}

export function missionStatusRecord(session: MissionSession): z.infer<typeof MissionStatusSnapshot> {
  return Database.readSnapshot(() => {
    const tasks = listTaskRows(
      listMissionTasks({ projectID: session.projectID, missionID: session.missionID, sessionID: session.id }),
    ).map(({ task, directory }) => taskStatusDetailFromBoard(readTaskStatusFacts(task, directory)))
    return missionStatusSnapshot({
      missionID: session.missionID,
      sessionID: session.id,
      title: session.title,
      directory: session.directory,
      productPillar: session.productPillar,
      missionActivity: resolveSessionActivityStatus(session.id) === "active" ? "running" : "inactive",
      outcome: currentMissionOutcome(session),
      tasks,
    })
  })
}
