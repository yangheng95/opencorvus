import fs from "node:fs/promises"
import { emitArtifactSpaceChangedAfterCommit } from "@/artifact-space/events"
import { rehomeLiveSideChatArtifactsOnSourceDeletionInTransaction } from "@/artifact-space/session-projection"
import { Bus } from "@/bus"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { EngineProtocol } from "@/engine/protocol"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SideChatDeleted, SideChatIdentity } from "@/chat/side-chat-identity"
import { Database, and, eq, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { EngineTaskTable } from "@/engine/engine.sql"
import { buildObservationCleanupRowsForTask, settleBuildObservationCleanup } from "@/engine/build-observation-cleanup"
import { Event } from "@/engine/model"
import { createExecutionCancellationOrigin, type ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { createTaskCancellationIncomplete } from "@/engine/cancellation-error"
import {
  TaskCancellationOrigin,
  type TaskCancellationOrigin as TaskCancellationOriginValue,
} from "@/engine/cancellation-origin"
import { type TaskRow, projectTaskRowInTransaction } from "@/engine/store"
import { IntentBundle } from "@/intent/bundle"
import { taskRootDirectory } from "@/engine/task-directory"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { TaskArtifactDeletionCommittedError } from "./contracts"

export function deleteSettledSessionTreeRows(
  tx: Database.TxOrDb,
  input: { sessionID: string; projectID: string; expectedSessionIDs: string[] },
): void {
  Session.deleteExactTreeInProject(tx, input)
}

export function appendTaskDeletedBoundaryInTransaction(db: Database.TxOrDb, task: TaskRow): void {
  const existing = db
    .select({ id: ProtocolEventTable.id })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, task.id),
        eq(ProtocolEventTable.type, Event.TaskDeleted.type),
      ),
    )
    .get()
  if (existing) return
  EngineProtocol.emitInTransaction(
    Event.TaskDeleted,
    { taskID: task.id, summary: "Task deleted by explicit operator action" },
    { source: "task.delete" },
  )
  // Clear stale right-sidebar conversation Task selections atomically with Task retirement.
  db.run(sql`
    UPDATE session
    SET metadata = json_set(metadata, '$.conversation.selectedTaskID', NULL)
    WHERE project_id = ${task.project_id}
      AND json_extract(metadata, '$.conversation.selectedTaskID') = ${task.id}
  `)
  const project = db
    .select({ id: ProjectTable.id, directory: ProjectTable.worktree })
    .from(ProjectTable)
    .where(eq(ProjectTable.id, task.project_id))
    .get()
  if (!project) throw new Error(`Task ${task.id} Project ${task.project_id} is missing during deletion publication`)
  Bus.publishProjectOwnedInTransaction(
    Event.TaskDeleted,
    {
      taskID: task.id,
      summary: "Task deleted by explicit operator action",
    },
    { projectID: project.id, directory: Filesystem.resolve(project.directory) },
  )
  emitArtifactSpaceChangedAfterCommit({
    projectID: project.id,
    directory: Filesystem.resolve(project.directory),
    action: "removed",
  })
}

export function appendSessionDeletedBoundaryInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  occurrenceID?: string,
): void {
  const existing = db
    .select({ id: ProtocolEventTable.id })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "session"),
        eq(ProtocolEventTable.aggregate_id, sessionID),
        eq(ProtocolEventTable.type, "session.deleted"),
      ),
    )
    .get()
  if (existing) return
  const sessionRow = db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
  const sessionInfo = sessionRow ? Session.fromRow(sessionRow) : undefined
  const payload =
    sessionInfo || occurrenceID
      ? {
          ...(sessionInfo ? { info: sessionInfo } : {}),
          ...(occurrenceID ? { occurrenceID } : {}),
        }
      : null
  ProtocolStore.appendEventInTransaction({
    kind: "event",
    type: "session.deleted",
    aggregate: "session",
    aggregate_id: sessionID,
    source: "session.delete",
    payload,
  })
  // Logical deletion retains Parts, so the physical delete trigger will not run.
  db.run(sql`DELETE FROM conversation_user_fts WHERE rowid IN (
    SELECT p.rowid FROM message m JOIN part p ON p.message_id = m.id
    WHERE m.session_id = ${sessionID}
  )`)
}

const MAX_LOCAL_DELETED_SESSIONS = 1024
const localSessionDeletionOccurrences = new Map<string, string>()

export function markLocalSessionDeletionPublished(sessionID: string, occurrenceID: string): void {
  if (!sessionID || !occurrenceID) return
  localSessionDeletionOccurrences.set(sessionID, occurrenceID)
  if (localSessionDeletionOccurrences.size > MAX_LOCAL_DELETED_SESSIONS) {
    const oldest = localSessionDeletionOccurrences.keys().next().value
    if (oldest !== undefined) localSessionDeletionOccurrences.delete(oldest)
  }
}

export function isLocalSessionDeletionPublished(sessionID: string, occurrenceID?: string): boolean {
  const recorded = localSessionDeletionOccurrences.get(sessionID)
  if (!recorded) return false
  return occurrenceID === undefined || recorded === occurrenceID
}

export function readLatestSessionDeletionRowID(): number {
  return Database.use(
    (db) =>
      db.get<{ maxRowID: number }>(sql`
        SELECT COALESCE(MAX(rowid), 0) AS maxRowID
        FROM protocol_event
        WHERE aggregate_type = 'session' AND type = 'session.deleted'
      `)?.maxRowID ?? 0,
  )
}

export function readSessionDeletionBoundariesSince(afterRowID: number, limit = 64): Array<{
  rowid: number
  sessionID: string
  occurrenceID: string
  info?: Session.Info
}> {
  const rows = Database.use((db) =>
    db.all<{ rowid: number; aggregateID: string; payload: string | null }>(sql`
      SELECT rowid, aggregate_id AS aggregateID, payload
      FROM protocol_event
      WHERE rowid > ${afterRowID}
        AND aggregate_type = 'session'
        AND type = 'session.deleted'
      ORDER BY rowid ASC
      LIMIT ${limit}
    `),
  )
  return rows.map((row) => {
    let info: Session.Info | undefined
    let occurrenceID: string | undefined
    if (row.payload) {
      try {
        const parsed = JSON.parse(row.payload) as { info?: unknown; occurrenceID?: unknown }
        const checked = Session.Info.safeParse(parsed?.info)
        if (checked.success) info = checked.data
        if (typeof parsed?.occurrenceID === "string" && parsed.occurrenceID.length > 0) {
          occurrenceID = parsed.occurrenceID
        }
      } catch {
        // Fall back to retained Session row if present.
      }
    }
    if (!occurrenceID) {
      occurrenceID = Database.use(
        (db) =>
          db.get<{ occurrenceID: string }>(sql`
            SELECT occurrence_id AS occurrenceID
            FROM bus_publication_outbox
            WHERE event_type = 'session.deleted'
              AND json_extract(properties, '$.info.id') = ${row.aggregateID}
            ORDER BY time_created DESC
            LIMIT 1
          `)?.occurrenceID,
      )
    }
    if (!info) {
      const persisted = Database.use((db) =>
        db.select().from(SessionTable).where(eq(SessionTable.id, row.aggregateID)).get(),
      )
      if (persisted) info = Session.fromRow(persisted)
    }
    return {
      rowid: row.rowid,
      sessionID: row.aggregateID,
      occurrenceID: occurrenceID ?? `session-deletion:${row.rowid}`,
      info,
    }
  })
}

export function publishSessionDeletionInTransaction(db: Database.TxOrDb, session: Session.Info): Bus.Publication {
  const owner = { projectID: session.projectID, directory: session.directory }
  rehomeLiveSideChatArtifactsOnSourceDeletionInTransaction(db, session.id, session.projectID)
  const publication = Bus.publishProjectOwnedInTransaction(Session.Event.Deleted, { info: session }, owner)
  Database.effect(() => {
    markLocalSessionDeletionPublished(session.id, publication.occurrenceID)
  })
  emitArtifactSpaceChangedAfterCommit({
    projectID: session.projectID,
    directory: session.directory,
    action: "removed",
  })
  const parentID = session.parentID
  if (parentID) {
    const parent = db.select({ directory: SessionTable.directory }).from(SessionTable)
      .where(and(eq(SessionTable.id, parentID), eq(SessionTable.project_id, session.projectID), sessionNotDeletedSql(SessionTable.id)))
      .get()
    if (parent && SessionInbox.retireDeletedChildWakesInTransaction(db, parentID)) {
      Database.effect(() => Instance.tryProvideActive({
        directory: parent.directory,
        fn: () => SessionInbox.publishCurrentView(parentID),
      }))
    }
  }
  const sideChat = SideChatIdentity.safeParse(session.metadata?.sideChat)
  if (!sideChat.success) return publication
  Bus.publishProjectOwnedInTransaction(SideChatDeleted, {
    ...owner,
    sourceSessionID: sideChat.data.sourceSessionID,
    sessionID: session.id,
  }, owner)
  return publication
}

export function assertTasksRemainIdle(db: Database.TxOrDb, tasks: readonly TaskRow[], operation = "physical Task deletion"): void {
  for (const expected of tasks) {
    const persisted = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, expected.id)).get()
    const current = persisted ? projectTaskRowInTransaction(db, persisted) : undefined
    if (
      !current ||
      current.project_id !== expected.project_id ||
      current.session_id !== expected.session_id ||
      current.activity_status !== "inactive" ||
      current.stopping
    ) {
      throw createTaskCancellationIncomplete({
        taskID: expected.id,
        handle: `${operation} ${expected.id}`,
        cause: "Task identity changed or new work started after execution settlement",
      })
    }
  }
}

export type TaskCleanupTarget = {
  taskID: string
  taskArtifactDirectory: string
  intentProjectDirectory: string
  cleanupOwners: ReturnType<typeof buildObservationCleanupRowsForTask>
}

export function taskCleanupTarget(task: Pick<TaskRow, "id" | "project_id" | "session_id">): TaskCleanupTarget {
  const project = Project.get(task.project_id)
  if (!project) throw new Error(`Task ${task.id} has no owning Project for physical retention`)
  return {
    taskID: task.id,
    taskArtifactDirectory: taskRootDirectory(task),
    intentProjectDirectory: project.worktree,
    cleanupOwners: buildObservationCleanupRowsForTask(task.id),
  }
}

export async function settleTaskCleanupOwners(cleanupTargets: readonly TaskCleanupTarget[], signal?: AbortSignal): Promise<void> {
  // Cleanup owners remain immutable facts after a Task tombstone. Resolve all
  // pending/retained physical ref ownership before recording that boundary.
  for (const target of cleanupTargets) {
    for (const owner of target.cleanupOwners) {
      signal?.throwIfAborted()
      await settleBuildObservationCleanup({
        observationID: owner.observation_id,
        releaseRetained: true,
      })
    }
  }
}

export async function removeTombstonedTaskProjections(targets: readonly TaskCleanupTarget[]): Promise<void> {
  const projections = targets.flatMap(({ taskID, taskArtifactDirectory, intentProjectDirectory }) => {
    const decision = ProjectRuntimePaths.decisionLogPaths(taskArtifactDirectory, taskID).absolute
    return [
      {
        taskID,
        path: ProjectRuntimePaths.intentPaths(intentProjectDirectory, taskID).absolute,
        remove: () => IntentBundle.removeProjection({ taskID, projectDirectory: intentProjectDirectory }),
      },
      { taskID, path: decision, remove: () => fs.rm(decision, { force: true }) },
    ]
  })
  const results = await Promise.allSettled(projections.map(item => item.remove()))
  const failures = results.flatMap((result, i) =>
    result.status === "rejected" ? [{ ...projections[i]!, cause: result.reason }] : [],
  )
  if (!failures.length) return
  throw new TaskArtifactDeletionCommittedError(
    {
      message: `Task deletion committed, but ${failures.length} projection cleanup operation(s) failed.`,
      committed: true,
      taskIDs: [...new Set(failures.map(item => item.taskID))].sort(),
      residuePaths: failures.map(item => item.path).sort(),
    },
    { cause: new AggregateError(failures.map(item => item.cause), "Task projection cleanup failed") },
  )
}

export const RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS = 256
export const RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS = 250

export function physicalTaskCancellationOrigin(input: {
  origin?: TaskCancellationOriginValue
  defaultSource: "task.delete" | "task.archive" | "session.delete"
  defaultSurface: string
  defaultReason: string
  taskID?: string
  targetSessionID?: string
}): ExecutionCancellationOrigin {
  if (!input.origin) {
    return createExecutionCancellationOrigin({
      actor: "user",
      source: input.defaultSource,
      surface: input.defaultSurface,
      reason: input.defaultReason,
      ...(input.taskID ? { taskID: input.taskID } : {}),
      ...(input.targetSessionID ? { targetSessionID: input.targetSessionID } : {}),
    })
  }
  const origin = TaskCancellationOrigin.parse(input.origin)
  return createExecutionCancellationOrigin({
    actor: origin.actor,
    source: origin.source,
    surface: origin.surface,
    requestID: origin.requestID,
    reason: origin.reason,
    ...(input.taskID ? { taskID: input.taskID } : {}),
    ...(input.targetSessionID ? { targetSessionID: input.targetSessionID } : {}),
    ...(origin.missionID ? { missionID: origin.missionID } : {}),
    ...(origin.messageID ? { messageID: origin.messageID } : {}),
    ...(origin.toolCallID ? { toolCallID: origin.toolCallID } : {}),
    ...(origin.toolPartID ? { toolPartID: origin.toolPartID } : {}),
  })
}
