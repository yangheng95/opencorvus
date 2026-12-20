import z from "zod"
import { Database, NotFoundError, eq } from "@/storage/db"
import { EngineGoalTable } from "@/engine/engine.sql"
import { ReplaceGoalContractInput, UpdateGoalTitleInput } from "@/engine/model"
import { applyGoalGraphMutationInTransaction, type ApplyGoalGraphMutationInput } from "@/engine/persist"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { requireTask, type GoalRow } from "@/engine/store"

function requireGoalInCurrentProject(goalID: string): GoalRow {
  const row = Database.use((db) => db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, goalID)).get())
  if (!row) throw new NotFoundError({ message: `Goal not found: ${goalID}` })
  requireTaskInCurrentProject(row.task_id)
  return row
}

function applyOperatorGoalMutation(input: { mutation: ApplyGoalGraphMutationInput }) {
  const now = Date.now()
  return Database.transaction((db) => applyGoalGraphMutationInTransaction(db, { ...input.mutation, now }))
}

export async function updateGoalTitle(goalID: string, input: z.input<typeof UpdateGoalTitleInput>) {
  const body = UpdateGoalTitleInput.parse(input)
  const goal = requireGoalInCurrentProject(goalID)
  const revision = applyOperatorGoalMutation({
    mutation: {
      taskID: goal.task_id,
      producer: {
        kind: "operator_command",
        operation: "modify",
        reason: "Operator changed the Goal title",
        target_goal_id: goalID,
      },
      mutation: {
        operation: "modify",
        goalID,
        values: { title: body.title },
      },
    },
  })
  return {
    goalID: revision.goalID,
    supersedeOf: revision.status === "applied" ? revision.supersedeOf : undefined,
    goalGraphProjectionArtifactLocator: revision.goalGraphProjectionArtifactLocator,
  }
}

export async function replaceGoalContract(goalID: string, input: z.input<typeof ReplaceGoalContractInput>) {
  const body = ReplaceGoalContractInput.parse(input)
  const goal = requireGoalInCurrentProject(goalID)
  const revision = applyOperatorGoalMutation({
    mutation: {
      taskID: goal.task_id,
      producer: {
        kind: "operator_command",
        operation: "modify",
        reason: "Operator replaced the Goal contract",
        target_goal_id: goalID,
      },
      mutation: {
        operation: "modify",
        goalID,
        values: {
          title: body.title,
          acceptance_specs: body.acceptance_specs,
        },
      },
    },
  })
  return {
    goalID: revision.goalID,
    supersedeOf: revision.status === "applied" ? revision.supersedeOf : undefined,
    goalGraphProjectionArtifactLocator: revision.goalGraphProjectionArtifactLocator,
  }
}

export async function deleteGoal(goalID: string, input?: { projectID?: string }) {
  const goal = requireGoalInCurrentProject(goalID)
  if (input?.projectID) {
    const task = requireTask(goal.task_id)
    if (task.project_id !== input.projectID) throw new NotFoundError({ message: `Goal not found: ${goalID}` })
  }
  const removal = applyOperatorGoalMutation({
    mutation: {
      taskID: goal.task_id,
      producer: {
        kind: "operator_command",
        operation: "remove",
        reason: "Operator removed the Goal",
        target_goal_id: goalID,
      },
      mutation: { operation: "remove", goalID },
    },
  })
  if (removal.status !== "applied") {
    throw new Error(`Goal ${goalID} removal did not produce a GoalGraph projection`)
  }
  return {
    goalID,
    goalGraphProjectionArtifactLocator: removal.goalGraphProjectionArtifactLocator,
  }
}
