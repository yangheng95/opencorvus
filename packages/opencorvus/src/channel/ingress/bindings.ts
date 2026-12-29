import { EngineChannelBindingTable, EngineTaskTable } from "@/engine/engine.sql"
import { taskDeletedInTransaction } from "@/engine/store"
import { TaskChannelBindingProjectConflictError, TaskGlobalProjectBindingError } from "@/engine/task-project-error"
import { Database, and, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const ChannelBindingTargetUnavailableError = NamedError.create(
  "ChannelBindingTargetUnavailableError",
  z
    .object({
      message: z.string(),
      platform: z.string(),
      channel: z.string(),
      thread: z.string(),
      taskID: z.string(),
    })
    .strict(),
)

/**
 * Reverse lookup: every channel/thread binding pointing at the given
 * task. Powers the Gateway page's "selected task bindings" surface
 * (template §10) and any future audit that needs the inbound-message
 * provenance for a task. The `engine_channel_task_idx` index on
 * `task_id` keeps this O(matching rows) — typical tasks have 0-1
 * bindings so the query cost is negligible.
 */
export function bindingsByTaskID(taskID: string) {
  if (!taskID)
    return [] as Array<{
      id: string
      task_id: string
      platform: string
      channel: string
      thread: string
      payload: Record<string, unknown> | null
      time_created: number | null
      time_updated: number | null
    }>
  return Database.use((db) =>
    db.select().from(EngineChannelBindingTable).where(eq(EngineChannelBindingTable.task_id, taskID)).all(),
  )
}

export function find(platform: string, channel: string, thread: string) {
  const row = Database.use((db) => {
    const found = db
      .select({
        binding: EngineChannelBindingTable,
        project_id: EngineTaskTable.project_id,
      })
      .from(EngineChannelBindingTable)
      .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, EngineChannelBindingTable.task_id))
      .where(
        and(
          eq(EngineChannelBindingTable.platform, platform),
          eq(EngineChannelBindingTable.channel, channel),
          eq(EngineChannelBindingTable.thread, thread),
        ),
      )
      .get()
    if (!found) return undefined
    return {
      ...found,
      deleted: taskDeletedInTransaction(db, found.binding.task_id),
    }
  })
  if (!row) return undefined
  if (row.project_id === "global") {
    throw new TaskGlobalProjectBindingError({
      message: `Channel binding ${platform}/${channel}/${thread} points to task ${row.binding.task_id} bound to project global. Task execution requires a concrete Git project.`,
      taskID: row.binding.task_id,
      projectID: row.project_id,
    })
  }
  if (row.project_id !== Instance.project.id) {
    throw new TaskChannelBindingProjectConflictError({
      message: `Channel binding ${platform}/${channel}/${thread} points to task ${row.binding.task_id} in project ${row.project_id}, but the active project is ${Instance.project.id}.`,
      platform,
      channel,
      thread,
      taskID: row.binding.task_id,
      projectID: row.project_id,
      activeProjectID: Instance.project.id,
    })
  }
  if (row.deleted) {
    throw new ChannelBindingTargetUnavailableError({
      message: `Channel binding ${platform}/${channel}/${thread} points to deleted task ${row.binding.task_id}.`,
      platform,
      channel,
      thread,
      taskID: row.binding.task_id,
    })
  }
  return row.binding
}
