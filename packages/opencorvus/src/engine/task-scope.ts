import { and, eq, isNull, sql, type SQL } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { EngineTaskTable } from "./engine.sql"

export function taskDeletionCondition(taskID: string | SQL) {
  return and(
    eq(ProtocolEventTable.aggregate_type, "task"),
    eq(ProtocolEventTable.aggregate_id, taskID),
    eq(ProtocolEventTable.type, "task.deleted"),
  )
}

export const taskNotDeleted = sql`NOT EXISTS (SELECT 1 FROM ${ProtocolEventTable} WHERE ${taskDeletionCondition(sql`${EngineTaskTable.id}`)})`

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

// Shared by writer admission and the recovery frontier. A settled Task
// can reopen, while an archived Task must first be explicitly restored.
export const taskExecutionEligible = and(isNull(EngineTaskTable.time_archived), taskNotDeleted)!

export const currentTaskVisible = and(
  taskExecutionEligible,
  sql`NOT EXISTS (
    SELECT 1
    FROM ${ProtocolEventTable} AS deleted_mission_event
    WHERE ${EngineTaskTable.source} = 'mission'
      AND deleted_mission_event.aggregate_type = 'session'
      AND deleted_mission_event.aggregate_id = json_extract(${EngineTaskTable.metadata}, '$.mission.session_id')
      AND deleted_mission_event.type = 'session.deleted'
  )`,
)!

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
  return and(...missionTaskConditions(input), taskExecutionEligible)
}
