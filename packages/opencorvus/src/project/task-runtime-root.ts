import { ProjectRuntimePaths } from "./runtime-paths"
import { requireTaskOwnerBinding } from "@/engine/store"
import { taskRootDirectory } from "@/engine/task-directory"
import { NotFoundError } from "@/storage/db"

export function taskPrimaryProjectRoot(
  taskID: string,
  input: {
    activeProjectID?: string
  } = {},
): string {
  const task = requireTaskOwnerBinding(taskID)
  if (input.activeProjectID && task.project_id !== input.activeProjectID) {
    throw new NotFoundError({
      message: `Task not found in current project: ${taskID}`,
    })
  }
  return taskRootDirectory(task)
}

export function sessionToolOutputLocation(input: {
  projectID: string
  worktree: string
  sessionID: string
  taskID?: string | null
}) {
  const { taskID, sessionID } = input
  const root = taskID ? taskPrimaryProjectRoot(taskID, { activeProjectID: input.projectID }) : input.worktree
  const directory = taskID
    ? ProjectRuntimePaths.toolOutputDir(root, taskID, sessionID)
    : ProjectRuntimePaths.rootSessionToolOutputDir(root, sessionID)
  return { root, directory }
}
