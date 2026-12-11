import { Database, and, asc, eq, or, sql } from "@/storage/db"
import { MessageTable, ToolPartRequestTable as PartTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { PanelQueryTaskOutput } from "@/panel/task-query"
import { assistantActionFactScope } from "./artifact-read-facts"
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
  const scope = assistantActionFactScope(input.sessionID, input.assistantMessageID, input.toolPartID)
  const rows = Database.use((db) =>
    db
      .select({ id: PartTable.id, request: PartTable.data, outcome: ToolPartOutcomeTable.data })
      .from(PartTable)
      .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, PartTable.id))
      .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
      .where(
        and(
          eq(MessageTable.session_id, input.sessionID),
          sql`json_extract(${MessageTable.data}, '$.parentID') = ${scope.turnParentMessageID}`,
          or(
            sql`${PartTable.time_created} < ${scope.before.timeCreated}`,
            and(eq(PartTable.time_created, scope.before.timeCreated), sql`${PartTable.id} < ${scope.before.partID}`),
          ),
          sql`json_extract(${PartTable.data}, '$.type') = 'tool-request'`,
          sql`json_extract(${PartTable.data}, '$.tool') = 'panel_query_task'`,
          sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
        ),
      )
      .orderBy(asc(PartTable.time_created), asc(PartTable.id))
      .all(),
  )
  let reviewed: TaskArtifactObservation | undefined
  for (const row of rows) {
    const state = {
      input: (row.request as { input?: unknown }).input,
      output: (row.outcome as { output?: unknown }).output,
    }
    const panelInput = MissionPanelQueryTaskInput.safeParse(state?.input)
    if (!panelInput.success) continue
    if (typeof state?.output !== "string") {
      throw new Error(`Completed panel.query_task tool part ${row.id} has no canonical string output.`)
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(state.output)
    } catch (cause) {
      throw new Error(`Completed panel.query_task tool part ${row.id} output is not JSON.`, { cause })
    }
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
