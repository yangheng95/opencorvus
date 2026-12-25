import { redactor } from "./trial-provider"
import z from "zod"
import { collectTaskHistory, TranscriptPage } from "../../task-history"
import {
  benchmarkSessionActivity,
  benchmarkObserverLivenessEvent,
  canonicalTranscriptOrder,
  retryReadOnlyProjection,
} from "./contract"
import { trial, bridgeEventsPath, scheduledWakeEvidence, arguments_ } from "./trial-context"
import { requestJSON } from "./trial-transport"
import { readJSONLines } from "./bridge-client"

export let latestObservation: Awaited<ReturnType<typeof observations>> | undefined
export let latestObservationAt: number | undefined

const orderedMessages = canonicalTranscriptOrder

async function collectObservations() {
  if (!trial.missionID || !trial.missionSessionID) throw new Error("Mission has not been created")
  if (typeof trial.missionSessionReceipt?.projectID !== "string" || !trial.missionSessionReceipt.projectID) {
    throw new Error("Mission Session project identity is unavailable for delayed-wake observation")
  }
  const { MissionStatusSnapshot } = await import("@/status/task-status-snapshot")
  const { MissionRecord } = await import("@/mission/projection")
  const { TaskBoard, Interaction } = await import("@/engine/model-task")
  const { currentTaskObservationAnchor } = await import("@/engine/task-observation")
  const [missionStatus, missionRecords, missionTranscript, benchmarkEvents] = await Promise.all([
    requestJSON(MissionStatusSnapshot, "/mission/" + trial.missionID + "/status"),
    requestJSON(MissionRecord.array(), "/mission?limit=100"),
    requestJSON(TranscriptPage, "/session/" + trial.missionSessionID + "/message"),
    readJSONLines(bridgeEventsPath, "live"),
  ])
  const missionRecord = missionRecords.find((record) => record.missionID === trial.missionID)
  if (!missionRecord) throw new Error(`Mission ${trial.missionID} is missing from the current project projection`)
  const observedTaskIDs = [
    ...new Set(
      (Array.isArray(missionStatus.tasks) ? missionStatus.tasks : [])
        .map((task) => task.taskID)
        .filter((value: unknown): value is string => typeof value === "string" && value.length > 0),
    ),
  ].sort()
  const tasks = await Promise.all(
    observedTaskIDs.map(async (observedTaskID) => {
      const [board, transcript, traceProjection, interactions] = await Promise.all([
        requestJSON(TaskBoard, "/task/" + observedTaskID + "/board"),
        collectTaskHistory(observedTaskID, (route) => requestJSON(TranscriptPage, route)),
        requestJSON(
          z.object({
            ok: z.literal(true),
            enabled: z.boolean(),
            traceDir: z.string(),
            events: z.array(
              z.looseObject({
                kind: z.string(),
                ts: z.number(),
                sessionID: z.string().optional(),
                taskID: z.string().optional(),
              }),
            ),
          }),
          "/task/" + observedTaskID + "/trace",
        ),
        requestJSON(Interaction.array(), "/task/" + observedTaskID + "/interactions"),
      ])
      if (!traceProjection.enabled) {
        throw new Error(`OpenCorvus AgentTrace is disabled for benchmark child Task ${observedTaskID}`)
      }
      return {
        task_id: observedTaskID,
        board: { ...board, observation: currentTaskObservationAnchor(observedTaskID) },
        transcript,
        trace_dir: traceProjection.traceDir,
        trace: traceProjection.events,
        interactions: interactions.map((interaction) => ({ ...interaction, task_id: observedTaskID })),
      }
    }),
  )
  trial.taskIDs = observedTaskIDs
  trial.taskID = observedTaskIDs[0]
  const taskTranscript = orderedMessages(tasks.flatMap((task) => task.transcript))
  const allTranscript = orderedMessages([...missionTranscript, ...taskTranscript])
  if (!trial.readSessionActivity) throw new Error("Session semantic activity reader is unavailable")
  const ownedSessionIDs = [
    ...new Set([
      trial.missionSessionID,
      ...allTranscript
        .map((message) => message.info?.sessionID)
        .filter((value): value is string => typeof value === "string" && value.length > 0),
    ]),
  ]
  const sessionActivity = benchmarkSessionActivity({
    sessionIDs: ownedSessionIDs,
    readActivity: trial.readSessionActivity,
  })
  const scheduledWakes =
    trial.pendingDelayedWakeSchedule?.({
      projectID: trial.missionSessionReceipt.projectID,
      sessionIDs: ownedSessionIDs,
      taskIDs: observedTaskIDs,
    }) ?? []
  const scheduledWakeKey = JSON.stringify(
    scheduledWakes.map((wake) => [wake.id, wake.projectID, wake.target, wake.nextRun, wake.state, wake.claim]),
  )
  if (scheduledWakeKey !== trial.scheduledWakeProjectionKey) {
    trial.scheduledWakeProjectionKey = scheduledWakeKey
    scheduledWakeEvidence.push({
      kind: "projection",
      observed_at: Date.now(),
      wakes: scheduledWakes,
    })
  }
  // AgentTrace is physically Task-bound: Mission Sessions have no Task trace directory.
  // Mission Provider calls remain complete in the preserved usage ledger and DB snapshot.
  const trace = tasks.flatMap((task) => task.trace).sort((left, right) => Number(left.ts ?? 0) - Number(right.ts ?? 0))
  const interactions = tasks.flatMap((task) => task.interactions)
  const board = {
    launch_mode: "mission",
    mission: missionRecord,
    mission_status: missionStatus,
    tasks: tasks.map((task) => ({ task_id: task.task_id, board: task.board })),
  }
  const current = {
    board,
    missionRecord,
    missionStatus,
    missionTranscript,
    taskTranscript,
    allTranscript,
    tasks,
    transcript: taskTranscript,
    trace,
    interactions,
    benchmarkEvents,
    scheduledWakes,
    sessionActivity,
  }
  latestObservation = current
  latestObservationAt = Date.now()
  return current
}

export async function observations(deadline = Date.now() + arguments_.inactivityMs) {
  const current = await retryReadOnlyProjection({
    read: collectObservations,
    deadline,
  })
  process.stdout.write(
    redactor.serialize(
      benchmarkObserverLivenessEvent({
        observedAt: latestObservationAt ?? Date.now(),
        missionID: trial.missionID,
      }),
    ) + "\n",
  )
  return current
}
