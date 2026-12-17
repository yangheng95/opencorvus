import { Database } from "@/storage/db"
import { PanelQueryTaskOutput } from "@/panel/task-query"
import { completedToolOutputsBeforeActionInTransaction } from "./artifact-provenance-facts"
import { panelLeafActionSchemaForAgent } from "@/panel/capability"
import {
  type TaskArtifactObservation,
  type TaskObservationAnchor,
  taskArtifactObservation,
} from "@/engine/task-observation-schema"

const MissionPanelQueryTaskInput = panelLeafActionSchemaForAgent("query_task", "mission")

export function reviewedTaskArtifactObservationBeforePanelAction(input: {
  sessionID: string
  assistantMessageID: string
  toolPartID: string
  taskID: string
}): TaskArtifactObservation {
  const queries = Database.use(db => completedToolOutputsBeforeActionInTransaction(db, {
    ...input,
    toolNames: ["panel_query_task"],
    acceptInput: value => MissionPanelQueryTaskInput.safeParse(value).success,
  }))
  let reviewed: TaskArtifactObservation | undefined
  for (const decoded of queries) {
    const output = PanelQueryTaskOutput.parse(decoded)
    const task = output.tasks.find((candidate) => candidate.taskID === input.taskID)
    if (task && "task_observation" in task && task.task_observation) {
      reviewed = taskArtifactObservation({ task_observation: task.task_observation })
    }
  }
  if (!reviewed) {
    throw new Error(
      `The panel action requires a completed panel.query_task observation row for Task ${input.taskID} earlier in the same Turn.`,
    )
  }
  return reviewed
}

export function reviewedSettledTaskObservationBeforePanelAction(input: {
  sessionID: string
  assistantMessageID: string
  toolPartID: string
  taskID: string
}): TaskObservationAnchor {
  const observation = reviewedTaskArtifactObservationBeforePanelAction(input)
  if (!observation.task_observation.settled) {
    throw new Error(
      `The panel mutation requires a completed panel.query_task settled idle row for Task ${input.taskID} earlier in the same Turn.`,
    )
  }
  return observation.task_observation
}
