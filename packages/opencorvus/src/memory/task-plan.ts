import { Database, NotFoundError, and, eq } from "@/storage/db"
import { TaskPlanTable } from "./task-plan.sql"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { createInstanceState } from "@/project/instance-state"
import z from "zod"

/**
 * Hierarchical task planner.
 *
 * Provides structured goal decomposition with parent-child relationships.
 * Tasks can be nested (subtasks), have status tracking, and progress indicators.
 */
export namespace TaskPlan {
  const log = Log.create({ service: "task-plan" })

  // Freeze per-session task-plan prompt baseline once per session/compaction
  // epoch so mid-turn `planner` updates enter the append-only conversation
  // timeline via tool results without mutating the leading KV cache prefix.
  const MAX_SESSION_PLAN_SNAPSHOTS = 256
  const sessionPlanState = createInstanceState(
    () => new Map<string, string | null>(),
    async (snapshots) => {
      snapshots.clear()
    },
    "session-task-plan-baseline",
  )

  export function clearSession(sessionID: string): void {
    for (const { state: snapshots } of sessionPlanState.inspectAll()) {
      snapshots.delete(sessionID)
    }
  }

  /**
   * Return the session-frozen Markdown task-plan baseline captured at session
   * start or immediately after the latest compaction checkpoint. Mid-turn
   * mutations stay in `planner` tool results so `system[0]` remains byte-identical.
   */
  export function sessionPromptSection(sessionID: string): string | null {
    let snapshots: Map<string, string | null> | undefined
    try {
      snapshots = sessionPlanState()
    } catch {
      return toMarkdown(sessionID)
    }
    if (snapshots.has(sessionID)) return snapshots.get(sessionID) ?? null
    const rendered = toMarkdown(sessionID)
    if (snapshots.size >= MAX_SESSION_PLAN_SNAPSHOTS) {
      const oldest = snapshots.keys().next().value
      if (oldest !== undefined) snapshots.delete(oldest)
    }
    snapshots.set(sessionID, rendered)
    return rendered
  }

  export type Status = "pending" | "in_progress" | "completed" | "blocked" | "cancelled"

  export interface Task {
    id: string
    sessionID: string
    parentID: string | null
    goal: string
    status: Status
    priority: number
    notes: string | null
    progressPct: number
    timeCreated: number
    timeUpdated: number
  }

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

  function fromRow(row: typeof TaskPlanTable.$inferSelect): Task {
    return {
      id: row.id,
      sessionID: row.session_id,
      parentID: row.parent_id,
      goal: row.goal,
      status: row.status as Status,
      priority: row.priority,
      notes: row.notes,
      progressPct: row.progress_pct,
      timeCreated: row.time_created,
      timeUpdated: row.time_updated,
    }
  }

  function validatePriority(priority: number): number {
    if (!Number.isSafeInteger(priority)) {
      throw new RangeError(`TaskPlan priority must be a safe integer, received ${priority}`)
    }
    return priority
  }

  function validateProgressPct(progressPct: number): number {
    if (!Number.isInteger(progressPct) || progressPct < 0 || progressPct > 100) {
      throw new RangeError(`TaskPlan progressPct must be an integer in [0, 100], received ${progressPct}`)
    }
    return progressPct
  }

  export function add(input: { sessionID: string; parentID?: string; goal: string; priority?: number }): Task {
    const priority = input.priority === undefined ? 0 : validatePriority(input.priority)
    const id = Identifier.ascending("task")
    const task = Database.transaction((db) => {
      if (input.parentID !== undefined && !get(input.sessionID, input.parentID)) {
        throw new NotFoundError({
          message: `Parent task ${input.parentID} not found for session ${input.sessionID}`,
        })
      }
      db.insert(TaskPlanTable)
        .values({
          id,
          session_id: input.sessionID,
          parent_id: input.parentID ?? null,
          goal: input.goal,
          priority,
        })
        .run()
      return get(input.sessionID, id)!
    })
    log.info("task added", { id, goal: input.goal })
    Bus.publishOwned(Event.Updated, {
      task: { id, sessionID: input.sessionID, goal: input.goal, status: "pending" },
    })
    return task
  }

  export function get(sessionID: string, taskID: string): Task | null {
    const row = Database.use((db) =>
      db
        .select()
        .from(TaskPlanTable)
        .where(and(eq(TaskPlanTable.id, taskID), eq(TaskPlanTable.session_id, sessionID)))
        .get(),
    )
    return row ? fromRow(row) : null
  }

  export function update(
    sessionID: string,
    taskID: string,
    changes: Partial<Pick<Task, "status" | "notes" | "progressPct" | "goal" | "priority">>,
  ): Task | null {
    const updated = Database.transaction((db) => {
      if (!get(sessionID, taskID)) return null
      const set: Record<string, unknown> = {}
      if (changes.status !== undefined) set.status = changes.status
      if (changes.notes !== undefined) set.notes = changes.notes
      if (changes.progressPct !== undefined) set.progress_pct = validateProgressPct(changes.progressPct)
      if (changes.goal !== undefined) set.goal = changes.goal
      if (changes.priority !== undefined) set.priority = validatePriority(changes.priority)

      if (Object.keys(set).length > 0) {
        db.update(TaskPlanTable)
          .set(set)
          .where(and(eq(TaskPlanTable.id, taskID), eq(TaskPlanTable.session_id, sessionID)))
          .run()
      }
      return get(sessionID, taskID)!
    })
    if (!updated) return null
    log.info("task updated", { id: taskID, changes })
    Bus.publishOwned(Event.Updated, {
      task: {
        id: taskID,
        sessionID: updated.sessionID,
        goal: updated.goal,
        status: updated.status,
      },
    })
    return updated
  }

  export function remove(sessionID: string, taskID: string): void {
    Database.transaction((db) => {
      if (!get(sessionID, taskID)) {
        throw new NotFoundError({ message: `Task ${taskID} not found for session ${sessionID}` })
      }
      db.delete(TaskPlanTable)
        .where(and(eq(TaskPlanTable.id, taskID), eq(TaskPlanTable.session_id, sessionID)))
        .run()
    })
    log.info("task removed", { id: taskID })
  }

  export function list(sessionID: string): Task[] {
    const rows = Database.use((db) =>
      db.select().from(TaskPlanTable).where(eq(TaskPlanTable.session_id, sessionID)).all(),
    )
    return rows.map(fromRow)
  }

  /**
   * Build a tree of tasks and render as markdown.
   * Returns null if no tasks exist for this session.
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
    lines.push("")
    lines.push("Use the planner tool to update task status, add subtasks, or modify the plan.")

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
    const progress = task.progressPct > 0 && task.progressPct < 100 ? ` (${task.progressPct}%)` : ""
    const notes = task.notes ? ` — ${task.notes}` : ""
    lines.push(`${indent}${icon} ${task.goal}${progress}${notes} [${task.id}]`)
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
      case "pending":
        return "[ ]"
      case "in_progress":
        return "[~]"
      case "completed":
        return "[x]"
      case "blocked":
        return "[!]"
      case "cancelled":
        return "[-]"
    }
  }
}
