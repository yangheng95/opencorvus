import { and, eq, isNull, sql, type SQL } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { SessionTable } from "@/session/session.sql"
import { EngineTaskTable } from "./engine.sql"

export function taskDeletionCondition(taskID: string | SQL) {
  return and(
    eq(ProtocolEventTable.aggregate_type, "task"),
    eq(ProtocolEventTable.aggregate_id, taskID),
    eq(ProtocolEventTable.type, "task.deleted"),
  )
}

export const taskNotDeleted = sql`NOT EXISTS (SELECT 1 FROM ${ProtocolEventTable} WHERE ${taskDeletionCondition(sql`${EngineTaskTable.id}`)})`

// Task-row local retention status (unarchived and not deleted).
export const taskRowActive = and(isNull(EngineTaskTable.time_archived), taskNotDeleted)!

// A stop remains a cleanup obligation after archive, scoped to its owning Project.
export const pendingTaskStop = and(
  eq(ProtocolEventTable.aggregate_type, "task"),
  eq(ProtocolEventTable.type, "task.stop.requested"),
  eq(ProtocolEventTable.aggregate_id, EngineTaskTable.id),
  eq(ProtocolEventTable.project_id, EngineTaskTable.project_id),
  taskNotDeleted,
  sql`NOT EXISTS (
    SELECT 1 FROM protocol_event settled_stop
    WHERE settled_stop.aggregate_type = 'task'
      AND settled_stop.aggregate_id = ${EngineTaskTable.id}
      AND settled_stop.type = 'task.stop.settled'
      AND settled_stop.causation_id = ${ProtocolEventTable.id}
  )`,
)

// A Mission-owned Task inherits its parent Mission Session's retention gate
// (must exist in the same Project, be unarchived, and have no session.deleted
// tombstone).
export const taskParentMissionRetained = sql`(
  ${EngineTaskTable.source} != 'mission'
  OR COALESCE(json_extract(${EngineTaskTable.metadata}, '$.actor'), '') != 'mission'
  OR json_extract(${EngineTaskTable.metadata}, '$.mission.session_id') IS NULL
  OR EXISTS (
    SELECT 1
    FROM ${SessionTable} AS parent_mission_session
    WHERE parent_mission_session.id = json_extract(${EngineTaskTable.metadata}, '$.mission.session_id')
      AND parent_mission_session.project_id = ${EngineTaskTable.project_id}
      AND parent_mission_session.kind = 'mission'
      AND json_extract(parent_mission_session.metadata, '$.mission.id') = json_extract(${EngineTaskTable.metadata}, '$.mission.id')
      AND parent_mission_session.time_archived IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM ${ProtocolEventTable} AS deleted_mission_event
        WHERE deleted_mission_event.aggregate_type = 'session'
          AND deleted_mission_event.aggregate_id = parent_mission_session.id
          AND deleted_mission_event.type = 'session.deleted'
      )
  )
)`

// A Mission-owned Task cannot admit fresh execution or physical activation
// once its parent Mission's latest closure boundary is closed (until an
// explicit reopen/wake emits mission.execution.opened). In-flight 'closing'
// remains eligible so stop settlement completes cleanly.
export const taskParentMissionOpen = sql`(
  ${EngineTaskTable.source} != 'mission'
  OR COALESCE(json_extract(${EngineTaskTable.metadata}, '$.actor'), '') != 'mission'
  OR json_extract(${EngineTaskTable.metadata}, '$.mission.session_id') IS NULL
  OR COALESCE((
    SELECT closure_event.type
    FROM ${ProtocolEventTable} AS closure_event
    WHERE closure_event.aggregate_type = 'session'
      AND closure_event.aggregate_id = json_extract(${EngineTaskTable.metadata}, '$.mission.session_id')
      AND closure_event.type IN ('mission.execution.opened', 'mission.execution.closing', 'mission.execution.closed')
    ORDER BY closure_event.seq DESC
    LIMIT 1
  ), '') != 'mission.execution.closed'
)`

// Shared by writer admission, physical activation, and the recovery frontier.
// A settled standalone Task can reopen, while an archived Task or a Task whose
// parent Mission is archived/deleted/closed must first be explicitly restored
// and reopened.
export const taskExecutionEligible = and(taskRowActive, taskParentMissionRetained, taskParentMissionOpen)!

export const currentTaskVisible = and(taskRowActive, taskParentMissionRetained)!

// Effective archive timestamp for a Task row: a Mission-owned Task inherits its
// owning Mission Session's archive timestamp when the Mission is archived.
export function effectiveTaskArchivedAtSql(taskAlias = "engine_task") {
  const t = sql.raw(taskAlias)
  return sql`COALESCE(
    ${t}.time_archived,
    CASE
      WHEN ${t}.source = 'mission'
        AND COALESCE(json_extract(${t}.metadata, '$.actor'), '') = 'mission'
        AND json_extract(${t}.metadata, '$.mission.session_id') IS NOT NULL
      THEN (
        SELECT parent_mission_session.time_archived
        FROM session AS parent_mission_session
        WHERE parent_mission_session.id = json_extract(${t}.metadata, '$.mission.session_id')
          AND parent_mission_session.project_id = ${t}.project_id
          AND parent_mission_session.kind = 'mission'
          AND json_extract(parent_mission_session.metadata, '$.mission.id') = json_extract(${t}.metadata, '$.mission.id')
        LIMIT 1
      )
      ELSE NULL
    END
  )`
}

export function missionTaskConditions(input: { projectID: string; missionID: string; sessionID: string }) {
  return [
    eq(EngineTaskTable.project_id, input.projectID),
    eq(EngineTaskTable.source, "mission"),
    sql`json_extract(${EngineTaskTable.metadata}, '$.actor') = 'mission'`,
    sql`json_extract(${EngineTaskTable.metadata}, '$.mission.id') = ${input.missionID}`,
    sql`json_extract(${EngineTaskTable.metadata}, '$.mission.session_id') = ${input.sessionID}`,
  ] as const
}

export function currentMissionTasks(input: Parameters<typeof missionTaskConditions>[0]) {
  return and(...missionTaskConditions(input), taskRowActive)
}
