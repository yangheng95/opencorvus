import { and, asc, Database, desc, eq, inArray, sql } from "@/storage/db"
import { EngineArtifactTable, EngineTaskTable } from "./engine.sql"
import { latestTaskIngressInTransaction } from "./task-stop-fence"
import { interactionRowsInTransaction, listMissionTaskRoots, projectInteractionRowInTransaction, projectTaskRowInTransaction, type TaskRow } from "./store"
import {
  MessageTable,
  PartTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartProgressTable,
  ToolPartRequestTable,
} from "@/session/session.sql"
import { DurableActivityCursorSchema, type DurableActivityCursor } from "@opencorvus-ai/plugin"
import z from "zod"
import { createHash } from "node:crypto"
import { projectToolPartsInTransaction } from "@/session/tool-part-facts"
import { ProtocolEventTable } from "@/protocol/protocol.sql"

type ActivityRow = DurableActivityCursor & { revision: string; superseded?: boolean }

function revisionDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex")
}

function latestActivity(rows: readonly ActivityRow[]): DurableActivityCursor {
  let latest: ActivityRow | undefined
  for (const row of rows) {
    if (row.superseded) continue
    if (!latest || row.time_updated > latest.time_updated ||
        (row.time_updated === latest.time_updated &&
          (row.source.localeCompare(latest.source) || row.id.localeCompare(latest.id)) < 0)) {
      latest = row
    }
  }
  if (!latest) throw new Error("Durable activity scope is empty")
  return DurableActivityCursorSchema.parse({
    source: latest.source,
    id: latest.id,
    time_updated: latest.time_updated,
  })
}

function activityDigest(rows: readonly ActivityRow[]) {
  const canonical = [...rows]
    .sort(
      (left, right) =>
        left.time_updated - right.time_updated ||
        left.source.localeCompare(right.source) ||
        left.id.localeCompare(right.id),
    )
    .map((row) => `${row.time_updated}:${row.source.length}:${row.source}:${row.id.length}:${row.id}:${row.revision}`)
    .join("\n")
  return createHash("sha256").update(canonical, "utf8").digest("hex")
}

function readSessionTree(db: Database.TxOrDb, input: { projectID: string; rootSessionID: string }) {
  const projectSessions = db
    .select()
    .from(SessionTable)
    .where(eq(SessionTable.project_id, input.projectID))
    .orderBy(asc(SessionTable.time_created), asc(SessionTable.id))
    .all()
  const root = projectSessions.find((session) => session.id === input.rootSessionID)
  if (!root) throw new Error(`Session ${input.rootSessionID} is not owned by Project ${input.projectID}`)
  const includedSessionIDs = new Set([input.rootSessionID])
  let discovered = true
  while (discovered) {
    discovered = false
    for (const session of projectSessions) {
      if (session.parent_id && includedSessionIDs.has(session.parent_id) && !includedSessionIDs.has(session.id)) {
        includedSessionIDs.add(session.id)
        discovered = true
      }
    }
  }
  const sessions = projectSessions.filter((session) => includedSessionIDs.has(session.id))
  const sessionIDs = sessions.map((session) => session.id)
  const messages = db
    .select()
    .from(MessageTable)
    .where(inArray(MessageTable.session_id, sessionIDs))
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .all()
  const messageIDs = messages.map((message) => message.id)
  const parts = messageIDs.length
    ? db
        .select()
        .from(PartTable)
        .where(inArray(PartTable.message_id, messageIDs))
        .orderBy(asc(PartTable.time_created), asc(PartTable.id))
        .all()
    : []
  const toolRequests = messageIDs.length
    ? db.select().from(ToolPartRequestTable).where(inArray(ToolPartRequestTable.message_id, messageIDs))
        .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id)).all()
    : []
  const toolOutcomes = toolRequests.length
    ? db.select().from(ToolPartOutcomeTable)
        .where(inArray(ToolPartOutcomeTable.request_part_id, toolRequests.map((part) => part.id)))
        .orderBy(asc(ToolPartOutcomeTable.time_created), asc(ToolPartOutcomeTable.id)).all()
    : []
  const toolProgress = toolRequests.length
    ? db
        .select()
        .from(ToolPartProgressTable)
        .where(inArray(ToolPartProgressTable.request_part_id, toolRequests.map((part) => part.id)))
        .orderBy(asc(ToolPartProgressTable.time_created), asc(ToolPartProgressTable.id))
        .all()
    : []
  return {
    sessions,
    messages,
    parts,
    toolRequests,
    toolProgress,
    toolOutcomes,
  }
}

function sessionActivity(sessionTree: ReturnType<typeof readSessionTree>): ActivityRow[] {
  // Progress arrives in (time_created, id) order. A committed outcome
  // supersedes all progress for its request, even after a clock rollback.
  const heads = new Map<string, string>()
  for (const row of sessionTree.toolProgress) heads.set(row.request_part_id, row.id)
  for (const row of sessionTree.toolOutcomes) heads.set(row.request_part_id, row.id)
  return [
    ...sessionTree.sessions.map((session) => ({
      source: "session" as const,
      id: session.id,
      time_updated: session.time_created,
      revision: revisionDigest({ time_created: session.time_created }),
    })),
    ...sessionTree.messages.map((message) => ({
      source: "message" as const,
      id: message.id,
      time_updated: message.time_updated,
      revision: revisionDigest(message.data),
    })),
    ...sessionTree.parts.map((part) => ({
      source: "part" as const,
      id: part.id,
      time_updated: part.time_updated,
      revision: revisionDigest(part.data),
    })),
    ...sessionTree.toolRequests.map((request) => ({
      source: "part" as const,
      id: request.id,
      time_updated: request.time_created,
      superseded: heads.has(request.id),
      revision: revisionDigest(request.data),
    })),
    ...sessionTree.toolProgress.map((progress) => ({
      source: "part" as const,
      id: progress.id,
      time_updated: progress.time_created,
      superseded: heads.get(progress.request_part_id) !== progress.id,
      revision: revisionDigest({ title: progress.title, metadata: progress.metadata }),
    })),
    ...sessionTree.toolOutcomes.map((outcome) => ({
      source: "part" as const,
      id: outcome.id,
      time_updated: outcome.time_created,
      revision: revisionDigest(outcome.data),
    })),
  ]
}

function taskExecutionBoundary(db: Database.TxOrDb, taskID: string) {
  return db
    .select({ id: ProtocolEventTable.id, emittedAt: ProtocolEventTable.emitted_at })
    .from(ProtocolEventTable)
    .where(and(
      eq(ProtocolEventTable.aggregate_type, "task"),
      eq(ProtocolEventTable.aggregate_id, taskID),
      inArray(ProtocolEventTable.type, ["task.settled", "task.stop.requested", "task.stop.settled"]),
    ))
    .orderBy(desc(ProtocolEventTable.seq))
    .get()
}

// Progress, titles and model tokens change within one execution. Only accepted
// work and its execution boundaries determine what a stop would interrupt.
export function taskStopRevision(db: Database.TxOrDb, taskID: string) {
  return revisionDigest([taskID, latestTaskIngressInTransaction(db, taskID)?.id, taskExecutionBoundary(db, taskID)?.id])
}

export function missionStopRevision(db: Database.TxOrDb, owner: {
  projectID: string
  missionID: string
  sessionID: string
}) {
  const input = db.get<{ id: string }>(sql`
    SELECT ref_id id FROM session_event WHERE session_id=${owner.sessionID} AND kind='user_input'
    ORDER BY seq DESC LIMIT 1`)
  const boundary = db.get<{ id: string }>(sql`
    SELECT id FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=${owner.sessionID}
      AND type IN ('agent.execution.lifecycle', 'mission.execution.opened', 'mission.execution.closing', 'mission.execution.closed')
    ORDER BY seq DESC LIMIT 1`)
  const children = listMissionTaskRoots(owner).map(task => taskStopRevision(db, task.id))
  return revisionDigest([owner.projectID, owner.missionID, owner.sessionID, input?.id, boundary?.id, children])
}

function readTaskActivity(db: Database.TxOrDb, task: Pick<TaskRow, "id" | "project_id" | "session_id" | "time_created">) {
  if (!task.session_id) throw new Error(`Task ${task.id} has no root Session identity`)
  const sessionTree = readSessionTree(db, { projectID: task.project_id, rootSessionID: task.session_id })
  const artifacts = db
    .select()
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.task_id, task.id))
    .orderBy(asc(EngineArtifactTable.catalog_revision), asc(EngineArtifactTable.id))
    .all()
  const interactions = interactionRowsInTransaction(db, { taskIDs: [task.id] })
    .map((row) => projectInteractionRowInTransaction(db, row))
    .sort((a, b) => a.time_created - b.time_created || a.id.localeCompare(b.id))
  const latestIngress = latestTaskIngressInTransaction(db, task.id)
  const latestExecutionBoundary = taskExecutionBoundary(db, task.id)
  const activity: ActivityRow[] = [
    {
      source: "task",
      id: task.id,
      time_updated: Math.max(task.time_created, latestIngress?.timeAccepted ?? 0, latestExecutionBoundary?.emittedAt ?? 0),
      revision: revisionDigest({
        time_created: task.time_created,
        latestIngress: latestIngress && { id: latestIngress.id, timeAccepted: latestIngress.timeAccepted },
        latestExecutionBoundary,
      }),
    },
    ...sessionActivity(sessionTree),
    ...artifacts.map((artifact) => ({
      source: "engine_artifact" as const,
      id: artifact.id,
      time_updated: artifact.time_updated,
      revision: revisionDigest({
        catalog_revision: artifact.catalog_revision,
        payload_sha256: artifact.payload_sha256,
      }),
    })),
    ...interactions.map((interaction) => ({
      source: "interaction_request" as const,
      id: interaction.id,
      time_updated: interaction.time_updated,
      revision: revisionDigest(interaction),
    })),
  ]
  return { ...sessionTree, artifacts, interactions, activity, latest: latestActivity(activity) }
}

/** Only an evidence read needs the visible transcript. Cursor reads use the
 * immutable request, progress and outcome facts directly. */
export function readTaskDurableActivityScope(db: Database.TxOrDb, task: TaskRow) {
  const scope = readTaskActivity(db, task)
  const owners = new Map(scope.messages.map((message) => [message.id, message.session_id]))
  const { parts: projected } = projectToolPartsInTransaction(db, scope.toolRequests, owners)
  const ends = new Map(scope.toolOutcomes.map((row) => [row.request_part_id, row.time_created]))
  const tools = scope.toolRequests.map((request) => {
    const part = projected.get(request.id)
    if (!part) throw new Error(`Tool request ${request.id} could not be projected`)
    const { id, messageID, sessionID: _sessionID, orderKey: _orderKey, ...data } = part
    return {
      id,
      message_id: messageID,
      time_created: request.time_created,
      time_updated: ends.get(id) ?? request.time_created,
      data,
    }
  })
  return { ...scope, visibleParts: [...scope.parts, ...tools] }
}

export const MissionDurableActivityCursorSchema = z
  .object({
    mission_id: z.string().min(1),
    session_id: z.string().min(1),
    source: DurableActivityCursorSchema.shape.source,
    id: z.string().min(1),
    time_updated: z.number().int().nonnegative(),
    activity_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    tasks: DurableActivityCursorSchema.extend({ task_id: z.string().min(1) }).array(),
  })
  .strict()

export type MissionDurableActivityCursor = z.infer<typeof MissionDurableActivityCursorSchema>

export function readMissionDurableActivity(input: {
  projectID: string
  missionID: string
  sessionID: string
}): MissionDurableActivityCursor {
  return Database.transaction((db) => {
    const missionTree = readSessionTree(db, { projectID: input.projectID, rootSessionID: input.sessionID })
    const tasks = listMissionTaskRoots(input)
    const taskScopes = tasks
      .map((task) => ({ task, scope: readTaskActivity(db, task) }))
      .sort((left, right) => left.task.id.localeCompare(right.task.id))
    // A Task root can also descend from the Mission Session. Count each
    // persisted occurrence once, retaining the independent per-Task cursor.
    const unique = new Map<string, ActivityRow>()
    for (const row of sessionActivity(missionTree)) unique.set(`${row.source}:${row.id}`, row)
    const missionClosure = db
      .select({
        seq: ProtocolEventTable.seq,
        type: ProtocolEventTable.type,
        emitted_at: ProtocolEventTable.emitted_at,
      })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "session"),
          eq(ProtocolEventTable.aggregate_id, input.sessionID),
          inArray(ProtocolEventTable.type, ["mission.execution.closing", "mission.execution.closed"]),
        ),
      )
      .orderBy(desc(ProtocolEventTable.seq))
      .limit(1)
      .get()
    const missionGoalEvent = db
      .select({
        id: ProtocolEventTable.id,
        seq: ProtocolEventTable.seq,
        type: ProtocolEventTable.type,
        emitted_at: ProtocolEventTable.emitted_at,
      })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "session"),
          eq(ProtocolEventTable.aggregate_id, input.sessionID),
          inArray(ProtocolEventTable.type, [
            "continuous_goal.created",
            "continuous_goal.updated",
            "continuous_goal.continuation_requested",
          ]),
        ),
      )
      .orderBy(desc(ProtocolEventTable.seq))
      .limit(1)
      .get()
    const missionGoalUsage = db.all<{ count: number; latest_emitted_at: number | null; total_tokens: number }>(sql`
      SELECT
        count(*) AS count,
        max(e.emitted_at) AS latest_emitted_at,
        coalesce(sum(u.total_tokens), 0) AS total_tokens
      FROM protocol_event e
      LEFT JOIN provider_usage_event u ON u.id = json_extract(e.payload, '$.usage_id')
      WHERE e.aggregate_type = 'stream'
        AND e.type = 'continuous_goal.usage'
        AND e.aggregate_id IN (
          SELECT id
          FROM protocol_event
          WHERE aggregate_type = 'session'
            AND aggregate_id = ${input.sessionID}
            AND type = 'continuous_goal.created'
        )
    `)[0]
    if (missionClosure || missionGoalEvent || (missionGoalUsage && missionGoalUsage.count > 0)) {
      const rootKey = `session:${input.sessionID}`
      const rootRow = unique.get(rootKey)
      if (rootRow) {
        unique.set(rootKey, {
          ...rootRow,
          time_updated: Math.max(
            rootRow.time_updated,
            missionClosure?.emitted_at ?? 0,
            missionGoalEvent?.emitted_at ?? 0,
            missionGoalUsage?.latest_emitted_at ?? 0,
          ),
          revision: revisionDigest({
            session: rootRow.revision,
            ...(missionClosure
              ? {
                  missionClosure: {
                    seq: missionClosure.seq,
                    type: missionClosure.type,
                    emitted_at: missionClosure.emitted_at,
                  },
                }
              : {}),
            ...(missionGoalEvent
              ? {
                  missionGoalEvent: {
                    id: missionGoalEvent.id,
                    seq: missionGoalEvent.seq,
                    type: missionGoalEvent.type,
                    emitted_at: missionGoalEvent.emitted_at,
                  },
                }
              : {}),
            ...(missionGoalUsage && missionGoalUsage.count > 0
              ? {
                  missionGoalUsage: {
                    count: missionGoalUsage.count,
                    latest_emitted_at: missionGoalUsage.latest_emitted_at,
                    total_tokens: missionGoalUsage.total_tokens,
                  },
                }
              : {}),
          }),
        })
      }
    }
    for (const { scope } of taskScopes) {
      for (const row of scope.activity) unique.set(`${row.source}:${row.id}`, row)
    }
    const activity = [...unique.values()]
    const latest = latestActivity(activity)
    return MissionDurableActivityCursorSchema.parse({
      mission_id: input.missionID,
      session_id: input.sessionID,
      ...latest,
      activity_sha256: activityDigest(activity),
      tasks: taskScopes.map(({ task, scope }) => ({ task_id: task.id, ...scope.latest })),
    })
  })
}
