// ── Dialog Service ──
// Goal creation and editing.
import { loadBoard, activeTaskID, selectedTaskDirectory } from "../store/board"
import { apiJson } from "./api"
import { dialogStore, setDialogStore } from "../store/dialog"
import { panelMessage } from "./chat"
import { directoryScopedPath } from "./task-path"

let goalDialogGeneration = 0

interface GoalDialogOwner {
  generation: number
  taskID: string
  directory: string
  goalID: string
}

export function openGoalDialog(goalID = "", title = "", acceptance = ""): void {
  goalDialogGeneration += 1
  setDialogStore("goal", {
    open: true,
    goalID,
    title,
    acceptance: goalID ? "" : acceptance,
    saving: false,
  })
}

function resetGoalDialog(): void {
  setDialogStore("goal", {
    open: false,
    goalID: "",
    title: "",
    acceptance: "",
    saving: false,
  })
}

export function closeGoalDialog(): boolean {
  if (dialogStore.goal.saving) return false
  goalDialogGeneration += 1
  resetGoalDialog()
  return true
}

export async function saveGoalDialog(): Promise<void> {
  const taskID = String(activeTaskID() || "").trim()
  const directory = selectedTaskDirectory()
  if (dialogStore.goal.saving || !taskID || !directory) return
  const goalID = dialogStore.goal.goalID.trim()
  const title = dialogStore.goal.title.trim()
  const acceptanceText = dialogStore.goal.acceptance.trim()
  if (!title) return

  const owner: GoalDialogOwner = {
    generation: goalDialogGeneration,
    taskID,
    directory,
    goalID,
  }
  const ownsDialog = () =>
    goalDialogGeneration === owner.generation &&
    dialogStore.goal.open &&
    dialogStore.goal.goalID.trim() === owner.goalID &&
    activeTaskID() === owner.taskID &&
    selectedTaskDirectory() === owner.directory

  setDialogStore("goal", "saving", true)
  try {
    if (goalID) {
      await apiJson(directoryScopedPath(`goal/${encodeURIComponent(goalID)}`, owner.directory, "update goal"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      })
    } else {
      const payload = acceptanceText ? `/goal ${title}\nAcceptance: ${acceptanceText}` : `/goal ${title}`
      await panelMessage(payload, { target: { taskID: owner.taskID, directory: owner.directory } })
    }
    if (!ownsDialog()) return
    goalDialogGeneration += 1
    resetGoalDialog()
    await loadBoard()
  } catch (err) {
    if (!ownsDialog()) return
    setDialogStore("goal", "saving", false)
    throw err
  }
}
