import { Instance } from "@/project/instance"
import { Database, NotFoundError } from "@/storage/db"
import { Context } from "@/util/context"
import { TaskGlobalProjectBindingError } from "./task-project-error"
import { requireTask, taskDeletedInTransaction, type TaskRow } from "./store"

const taskProjectScope = Context.create<string>("task-project-scope")

export function provideTaskProjectScope<R>(projectID: string, fn: () => R): R {
  return taskProjectScope.provide(projectID, fn)
}

export function requireTaskInCurrentProject(taskID: string, projectID?: string): TaskRow {
  const task = requireTask(taskID)
  assertTaskProjectBinding(task, projectID)
  return task
}

export function isTaskDeleted(taskID: string): boolean {
  return Database.use((db) => taskDeletedInTransaction(db, taskID))
}

export function assertTaskProjectBinding(task: Pick<TaskRow, "id" | "project_id">, projectID?: string): void {
  if (task.project_id === "global") {
    throw new TaskGlobalProjectBindingError({
      message: `Task ${task.id} is bound to project global. Task execution requires a concrete Git project; recreate the task after initializing the directory as a Git repository.`,
      taskID: task.id,
      projectID: task.project_id,
    })
  }
  const current = Instance.current()
  const scopedProjectID = projectID ?? taskProjectScope.tryUse()
  if ((current && task.project_id !== current.project.id) || (scopedProjectID && task.project_id !== scopedProjectID)) {
    throw new NotFoundError({ message: `Task not found: ${task.id}` })
  }
}
