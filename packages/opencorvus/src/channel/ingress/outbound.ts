import { channelTextLimit, splitText } from "@opencorvus-ai/channel-config"
import { EngineChannelBindingTable, EngineTaskTable } from "@/engine/engine.sql"
import { taskDeletedInTransaction } from "@/engine/store"
import { ProjectTable } from "@/project/project.sql"
import { type Database, eq } from "@/storage/db"
import { ChannelDeliveryTable, type DeliveryPart } from "../channel.sql"

type Target = Pick<
  typeof ChannelDeliveryTable.$inferInsert,
  "project_id" | "project_generation" | "platform" | "channel" | "thread" | "reply_to" | "occurrence" | "result_id"
>

export function enqueueParts(db: Database.TxOrDb, target: Target, text: string, images: DeliveryPart[] = []) {
  const parts: DeliveryPart[] = splitText(text, channelTextLimit(target.platform)).map((text) => ({
    kind: "text",
    text,
  }))
  parts.push(...images)
  for (const [ordinal, part] of parts.entries()) {
    db.insert(ChannelDeliveryTable)
      .values({
        ...target,
        ordinal,
        part,
        status: "pending",
        time_updated: Date.now(),
      })
      .onConflictDoNothing()
      .run()
  }
}

// Only binding facts convey membership. A task reference in a control result conveys none.
export function enqueueTaskNotice(
  db: Database.TxOrDb,
  taskID: string,
  occurrence: string,
  resultID: string,
  text: string | (() => string),
) {
  if (taskDeletedInTransaction(db, taskID)) return
  const destinations = db
    .select({
      project_id: ProjectTable.id,
      project_generation: ProjectTable.generation,
      platform: EngineChannelBindingTable.platform,
      channel: EngineChannelBindingTable.channel,
      thread: EngineChannelBindingTable.thread,
    })
    .from(EngineChannelBindingTable)
    .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, EngineChannelBindingTable.task_id))
    .innerJoin(ProjectTable, eq(ProjectTable.id, EngineTaskTable.project_id))
    .where(eq(EngineChannelBindingTable.task_id, taskID))
    .all()
  for (const target of destinations) {
    enqueueParts(
      db,
      { ...target, reply_to: target.thread, occurrence, result_id: resultID },
      typeof text === "string" ? text : text(),
    )
  }
}
