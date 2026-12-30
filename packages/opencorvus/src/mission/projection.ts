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
import {
  listTaskConversationAgentSessions,
  sessionInvocationTopologyForTask,
  taskExecutionProjectionForTask,
} from "@/orchestrator/task-event"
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
  latestTurnStopped: z.boolean().optional(),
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
  latestTurnStopped: z.boolean().optional(),
  productPillar: ProductPillarSchema,
  boardLane: MissionBoardLane,
  pendingInteractions: z.number().int().nonnegative(),
  pendingPrompt: MissionPendingPrompt.optional(),
  requestText: z.string().optional(),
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

type LatestTurnOutcome = "failed" | "stopped"

function latestTurnOutcomes(sessionIDs: string[]) {
  if (sessionIDs.length === 0) return new Map<string, LatestTurnOutcome>()
  const replies = Database.use((db) =>
    db.all<{ sessionID: string; errorJson: string | null; errorName: string | null }>(sql`
      SELECT s.id AS sessionID,
        json_extract(reply.data, '$.error') AS errorJson,
        json_extract(reply.data, '$.error.name') AS errorName
      FROM session AS s
      JOIN message AS latest ON latest.id = (
        SELECT id FROM message WHERE session_id = s.id AND json_extract(data, '$.role') = 'user'
        ORDER BY time_created DESC, id DESC LIMIT 1
      )
      LEFT JOIN message AS reply ON reply.id = (
        SELECT r.id
        FROM message AS r
        WHERE r.session_id = s.id
          AND ${assistantAcceptsInputSql({ data: sql`r.data`, userMessageID: sql`latest.id` })}
          AND coalesce(json_extract(r.data, '$.summary'), 0) <> 1
          AND coalesce(json_extract(r.data, '$.author'), '') <> 'compaction'
        ORDER BY r.time_created DESC, r.id DESC LIMIT 1
      )
      WHERE s.id IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)}))
    `),
  )
  const outcomes = new Map<string, LatestTurnOutcome>()
  for (const row of replies) {
    if (row.errorJson === null) continue
    outcomes.set(row.sessionID, row.errorName === "MessageAbortedError" ? "stopped" : "failed")
  }
  return outcomes
}

function latestTaskExecutionOutcome(taskID: string): LatestTurnOutcome | undefined {
  const sessions = listTaskConversationAgentSessions(taskID)
  const topology = sessionInvocationTopologyForTask(taskID, { sessions })
  const projection = taskExecutionProjectionForTask(taskID, { sessions })
  const topLevel = new Set(topology.topLevelSessionIDs)
  const controlling =
    topLevel.size > 0
      ? projection.occurrences.filter((occurrence) => topLevel.has(occurrence.sessionID))
      : projection.occurrences
  if (controlling.length === 0) return undefined
  const ordered = [...controlling].sort((left, right) => {
    const leftAt = left.latest?.emittedAt ?? left.preparedAt ?? 0
    const rightAt = right.latest?.emittedAt ?? right.preparedAt ?? 0
    if (leftAt !== rightAt) return leftAt - rightAt
    const leftSeq = left.latest?.sequence ?? -1
    const rightSeq = right.latest?.sequence ?? -1
    if (leftSeq !== rightSeq) return leftSeq - rightSeq
    const leftPrepared = left.preparedAt ?? 0
    const rightPrepared = right.preparedAt ?? 0
    if (leftPrepared !== rightPrepared) return leftPrepared - rightPrepared
    return left.inputMessageID.localeCompare(right.inputMessageID)
  })
  const latest = ordered.at(-1)!
  const status = latest.latest?.status
  if (status?.type === "terminal") {
    if (status.reason === "error") return "failed"
    if (status.reason === "aborted") return "stopped"
    return undefined
  }
  const latestStop = projection.stopBoundaries.at(-1)
  if (latestStop && latest.preparedAt !== undefined && latestStop.settledAt >= latest.preparedAt) {
    return "stopped"
  }
  return undefined
}

function projectMissionTasks(session: MissionSession) {
  const rows = listTaskRows(
    listMissionTasks({ projectID: session.projectID, missionID: session.missionID, sessionID: session.id }),
  )
  const missionOutcomes = latestTurnOutcomes([session.id])
  const tasks = rows.map(({ task, directory }) => {
    const outcome = latestTaskExecutionOutcome(task.id)
    return MissionTaskProjection.parse({
      id: task.id,
      title: task.title,
      description: task.request,
      cancellationStatus: task.stopping ? "cancelling" : "none",
      activityStatus: task.activity_status,
      latestTurnFailed: outcome === "failed",
      latestTurnStopped: outcome === "stopped",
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
  const missionOutcome = missionOutcomes.get(session.id)
  return {
    tasks,
    latestTurnFailed: missionOutcome === "failed",
    latestTurnStopped: missionOutcome === "stopped",
  }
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

function missionInitialRequestText(sessionID: string): string | undefined {
  const rows = Database.use((db) =>
    db.all<{ text: string | null }>(sql`
      SELECT json_extract(p.data, '$.text') AS text
      FROM part AS p
      WHERE p.message_id = (
          SELECT m.id
          FROM message AS m
          WHERE m.session_id = ${sessionID}
            AND json_extract(m.data, '$.role') = 'user'
          ORDER BY m.time_created ASC, m.id ASC
          LIMIT 1
        )
        AND json_extract(p.data, '$.type') = 'text'
        AND coalesce(json_extract(p.data, '$.synthetic'), 0) <> 1
      ORDER BY p.time_created ASC, p.id ASC
    `),
  )
  const combined = rows
    .map((row) => (typeof row.text === "string" ? row.text.trim() : ""))
    .filter((text) => text.length > 0)
    .join("\n")
    .trim()
  return combined.length > 0 ? combined : undefined
}

function missionSessionInterruptible(
  session: Pick<MissionSession, "id" | "projectID">,
  pendingSessionInteractions: number,
): boolean {
  return resolveSessionActivityStatus(session.id) === "active" || pendingSessionInteractions > 0
}

export function missionRecord(session: MissionSession): MissionRecordValue {
  const { tasks, latestTurnFailed, latestTurnStopped } = projectMissionTasks(session)
  const missionSessionPendingInteractions = pendingMissionSessionInteractionCount(session)
  const interruptible = missionSessionInterruptible(session, missionSessionPendingInteractions)
  const pendingByTask = pendingInteractionCounts(tasks.map((task) => task.id))
  const pendingInteractions =
    missionSessionPendingInteractions +
    tasks.reduce((total, task) => total + (pendingByTask.get(task.id) ?? 0), 0)
  const board = missionBoardProjection(session, {
    interruptible,
    hasFailedTurn: latestTurnFailed || tasks.some(task => task.activityStatus === "inactive" && task.latestTurnFailed),
    hasStoppedTurn: latestTurnStopped || tasks.some(task => task.activityStatus === "inactive" && task.latestTurnStopped),
    pendingInteractions,
    taskActivityStates: tasks.map((task) => ({
      activityStatus: task.activityStatus,
      cancellationStatus: task.cancellationStatus,
    })),
  })
  const pendingPrompt = missionPendingPrompt(session)
  const requestText = pendingPrompt?.text ?? missionInitialRequestText(session.id)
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
    latestTurnStopped,
    productPillar: session.productPillar,
    boardLane: board.lane,
    pendingInteractions: board.pendingInteractions,
    pendingPrompt,
    ...(requestText !== undefined ? { requestText } : {}),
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
    const missionSessionPendingInteractions = pendingMissionSessionInteractionCount(session)
    return missionStatusSnapshot({
      missionID: session.missionID,
      sessionID: session.id,
      title: session.title,
      directory: session.directory,
      productPillar: session.productPillar,
      missionActivity: missionSessionInterruptible(session, missionSessionPendingInteractions) ? "running" : "inactive",
      outcome: currentMissionOutcome(session),
      tasks,
    })
  })
}
