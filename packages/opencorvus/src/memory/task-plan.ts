import { BusEvent } from "@/bus/bus-event"
import { Database, eq } from "@/storage/db"
import z from "zod"
import { TaskPlanTable } from "./task-plan.sql"

/**
 * Read-only historical projection for `task_plan` rows persisted by earlier
 * sessions before planning unified on `todo`. Retained for database schema
 * continuity, `/experimental/task-plan` read compatibility, SDK event schema
 * continuity, and historical compaction projections.
 */
export namespace TaskPlan {
  export const Status = z.enum(["pending", "in_progress", "completed", "blocked", "cancelled"])
  export type Status = z.infer<typeof Status>

  export const Event = {
    Updated: BusEvent.define(
      "task_plan.updated",
      z.object({
        task: z.object({
          id: z.string(),
          sessionID: z.string(),
          goal: z.string(),
          status: z.string(),
        }),
      }),
    ),
  }

  export const Task = z
    .object({
      id: z.string(),
      sessionID: z.string(),
      parentID: z.string().nullable(),
      goal: z.string(),
      status: Status,
      priority: z.number(),
      notes: z.string().nullable(),
      progressPct: z.number(),
      timeCreated: z.number(),
      timeUpdated: z.number(),
    })
    .meta({ ref: "TaskPlanTask" })
  export type Task = z.infer<typeof Task>

  function fromRow(row: typeof TaskPlanTable.$inferSelect): Task {
    return {
      id: row.id,
      sessionID: row.session_id,
      parentID: row.parent_id,
      goal: row.goal,
      status: row.status,
      priority: row.priority,
      notes: row.notes,
      progressPct: row.progress_pct,
      timeCreated: row.time_created,
      timeUpdated: row.time_updated,
    }
  }

  export function list(sessionID: string): Task[] {
    const rows = Database.use((db) =>
      db.select().from(TaskPlanTable).where(eq(TaskPlanTable.session_id, sessionID)).all(),
    )
    return rows.map(fromRow)
  }

  /**
   * Build a tree of historical tasks and render as markdown.
   * Returns null if no historical tasks exist for this session.
   */
  export function toMarkdown(sessionID: string): string | null {
    const tasks = list(sessionID)
    if (tasks.length === 0) return null

    // Build parent→children map, promoting orphaned subtasks whose parent no longer exists to roots.
    const existingIDs = new Set(tasks.map((task) => task.id))
    const childrenMap = new Map<string | null, Task[]>()
    for (const task of tasks) {
      const key = task.parentID !== null && existingIDs.has(task.parentID) ? task.parentID : null
      if (!childrenMap.has(key)) childrenMap.set(key, [])
      childrenMap.get(key)!.push(task)
    }

    // Sort children by priority (descending) then creation time
    for (const [, children] of childrenMap) {
      children.sort((a, b) => b.priority - a.priority || a.timeCreated - b.timeCreated)
    }

    const lines: string[] = ["<task-plan>"]
    const visited = new Set<string>()
    renderTree(null, 0, childrenMap, lines, visited)
    for (const task of [...tasks].sort((a, b) => b.priority - a.priority || a.timeCreated - b.timeCreated)) {
      if (visited.has(task.id)) continue
      renderTaskNode(task, 0, childrenMap, lines, visited)
    }
    lines.push("</task-plan>")

    return lines.join("\n")
  }

  function renderTaskNode(
    task: Task,
    depth: number,
    childrenMap: Map<string | null, Task[]>,
    lines: string[],
    visited: Set<string>,
  ): void {
    if (visited.has(task.id)) return
    visited.add(task.id)
    const indent = "  ".repeat(depth)
    const icon = statusIcon(task.status)
    const pct = task.progressPct > 0 ? ` (${task.progressPct}%)` : ""
    const note = task.notes ? ` — ${task.notes}` : ""
    lines.push(`${indent}${icon} ${task.goal} [${task.id}]${pct}${note}`)
    renderTree(task.id, depth + 1, childrenMap, lines, visited)
  }

  function renderTree(
    parentID: string | null,
    depth: number,
    childrenMap: Map<string | null, Task[]>,
    lines: string[],
    visited: Set<string>,
  ): void {
    const children = childrenMap.get(parentID)
    if (!children) return
    for (const task of children) {
      renderTaskNode(task, depth, childrenMap, lines, visited)
    }
  }

  function statusIcon(status: Status): string {
    switch (status) {
      case "completed":
        return "[x]"
      case "in_progress":
        return "[~]"
      case "blocked":
        return "[!]"
      case "cancelled":
        return "[-]"
      default:
        return "[ ]"
    }
  }
}
