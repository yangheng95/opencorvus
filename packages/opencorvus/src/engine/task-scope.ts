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

// Shared by writer admission and the recovery frontier. A settled Task
// can reopen, while an archived Task must first be explicitly restored.
export const taskExecutionEligible = and(isNull(EngineTaskTable.time_archived), taskNotDeleted)!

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
