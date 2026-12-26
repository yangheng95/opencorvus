import { boardStore, taskByID } from "../store/board"
import { agreedTaskDirectory } from "../store/board.selection"

export function taskOwningDirectory(taskID: string, requested = ""): string {
  const id = String(taskID || "").trim()
  if (!id) throw new Error("taskOwningDirectory requires a taskID")
  const rowDirectory = taskByID(id)?.task?.directory
  const boardTask = boardStore.board?.task
  const boardDirectory =
    boardTask?.id === id && typeof boardTask.directory === "string" ? boardTask.directory.trim() : ""
  const selectedSource = boardStore.selectedSource
  const sourceDirectory =
    selectedSource?.kind === "task" && selectedSource.id === id && typeof selectedSource.directory === "string"
      ? selectedSource.directory.trim()
      : ""
  const row = typeof rowDirectory === "string" ? rowDirectory.trim() : ""
  return agreedTaskDirectory(id, requested, row, boardDirectory, sourceDirectory)
}
