import { Database, eq } from "@/storage/db"
import { EngineTaskTable } from "./engine.sql"
import { projectTaskRowInTransaction, type TaskRow } from "./store"
export type TaskUpdateValues = Partial<typeof EngineTaskTable.$inferInsert>

export type TaskUpdateTransactionResult =
  | { kind: "updated"; task: TaskRow }
  | { kind: "unchanged"; task: TaskRow }

export function writeTaskUpdateInTransaction(input: {
  db: Database.TxOrDb
  taskID: string
  values: TaskUpdateValues
}): TaskUpdateTransactionResult {
  const { db, taskID, values } = input
  const currentRow = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
  if (!currentRow) throw new Error(`task ${taskID} not found during updateTask`)
  const current = projectTaskRowInTransaction(db, currentRow)
  const persisted = { ...values } as Record<string, unknown>
  if (persisted.metadata && typeof persisted.metadata === "object") {
    const metadata = { ...(persisted.metadata as Record<string, unknown>) }
    delete metadata.cancelled
    delete metadata.interrupted
    persisted.metadata = metadata
  }
  if (Object.keys(persisted).length === 0) {
    return { kind: "unchanged", task: current }
  }
  db.update(EngineTaskTable)
    .set(persisted as Partial<typeof EngineTaskTable.$inferInsert>)
    .where(eq(EngineTaskTable.id, taskID))
    .run()
  const updatedRow = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()!
  return { kind: "updated", task: projectTaskRowInTransaction(db, updatedRow) }
}

export async function updateTask(row: TaskRow, values: TaskUpdateValues, _summary?: string): Promise<TaskRow> {
  const result = Database.immediateTransaction((db) =>
    writeTaskUpdateInTransaction({
      db,
      taskID: row.id,
      values,
    }),
  )
  return result.task
}
