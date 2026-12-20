import { requireMissionSession } from "@/mission/session"
import { type TaskObservationAnchor } from "@/engine/task-observation-schema"
import { listMissionTasks } from "@/engine/store"
import { EngineService } from "@/task-api"
import { currentTaskObservationAnchor } from "@/engine/task-observation"

export function requireMissionCurrentSettledChildObservations(input: {
  mission: Awaited<ReturnType<typeof requireMissionSession>>
  taskIDs: readonly string[]
  operation: "complete_mission" | "block_mission"
}): Map<string, TaskObservationAnchor> {
  const missionTasks = listMissionTasks({
    projectID: input.mission.projectID,
    missionID: input.mission.missionID,
    sessionID: input.mission.id,
  })
  const expectedTaskIDs = missionTasks.map((task) => task.id).sort()
  const receivedTaskIDs = [...input.taskIDs].sort()
  if (
    new Set(receivedTaskIDs).size !== receivedTaskIDs.length ||
    expectedTaskIDs.length !== receivedTaskIDs.length ||
    expectedTaskIDs.some((taskID, index) => taskID !== receivedTaskIDs[index])
  ) {
    throw new Error(
      `panel.${input.operation} requires the complete current child Task set. ` +
        `Expected [${expectedTaskIDs.join(", ")}], received [${receivedTaskIDs.join(", ")}].`,
    )
  }
  const observations = new Map<string, TaskObservationAnchor>()
  for (const taskID of input.taskIDs) {
    EngineService.requireMissionArtifactSource(taskID, {
      missionID: input.mission.missionID,
      sessionID: input.mission.id,
    })
    const anchor = currentTaskObservationAnchor(taskID)
    if (!anchor.settled) {
      throw new Error(`panel.${input.operation} Task ${taskID} is still running; wait until it settles idle.`)
    }
    observations.set(taskID, anchor)
  }
  return observations
}
