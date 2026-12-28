import { refreshSpaceOwner } from "@/artifact-space/indexer"
import z from "zod"
import { Bus } from "@/bus"
import { Database } from "@/storage/db"
import { requireExecutableTask, setEngineTaskBudget, setEngineTaskPinned, setEngineTaskTitle } from "@/engine/task"
import { Budget, Event, UpdateTaskChecksInput } from "@/engine/model"
import { budgetRow } from "@/engine/helpers"
import { writeTaskChecks } from "@/engine/checks"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { taskChecks } from "./inputs"

export async function updateTaskChecks(taskID: string, raw: z.input<typeof UpdateTaskChecksInput>) {
  const { checks } = UpdateTaskChecksInput.parse(raw)
  requireTaskInCurrentProject(taskID)
  const resolved = await taskChecks(checks)
  return writeTaskChecks(requireTaskInCurrentProject(taskID), resolved)
}

export async function updateTaskBudget(taskID: string, budget: z.input<typeof Budget> | null) {
  requireTaskInCurrentProject(taskID)
  const parsed = budget === null ? null : (budgetRow(Budget.parse(budget)) ?? null)
  let publication: Bus.Publication | undefined
  Database.transaction((db) => {
    requireExecutableTask(db, taskID)
    setEngineTaskBudget(db, { taskID, budget: parsed })
    publication = Bus.publishOwnedInTransaction(Event.TaskUpdated, {
      taskID,
      summary: "Task budget updated",
    })
  })
  await publication
  return true
}

export async function updateTaskTitle(taskID: string, title: string) {
  requireTaskInCurrentProject(taskID)
  let publication: Bus.Publication | undefined
  Database.transaction((db) => {
    requireExecutableTask(db, taskID)
    setEngineTaskTitle(db, { taskID, title })
    refreshSpaceOwner(db, taskID, "task", title)
    publication = Bus.publishOwnedInTransaction(Event.TaskUpdated, {
      taskID,
      summary: "Task title updated",
    })
  })
  await publication
  return true
}

export async function setTaskPinned(taskID: string, pinned: boolean) {
  const task = requireTaskInCurrentProject(taskID)
  let publication: Bus.Publication | undefined
  let changed = false
  Database.transaction((db) => {
    requireExecutableTask(db, taskID)
    if ((task.time_pinned !== null) === pinned) return
    changed = true
    setEngineTaskPinned(db, {
      taskID,
      timePinned: pinned ? Date.now() : null,
    })
    publication = Bus.publishOwnedInTransaction(Event.TaskUpdated, {
      taskID,
      summary: pinned ? "Task pinned" : "Task unpinned",
    })
  })
  if (changed) await publication
  return true
}
