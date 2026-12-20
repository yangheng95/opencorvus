import { Database } from "@/storage/db"
import { AutomationDefinitionTombstoneTable, AutomationTable } from "../automation.sql"
import { type ScheduleToolCausation } from "./runtime-state"
import { Identifier } from "@/id/id"
import { clearAutomationFireFrontierInTransaction } from "../automation-fire-frontier"

export function appendAutomationTombstoneInTransaction(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
  now: number,
  identity?: { id: string; causation?: ScheduleToolCausation },
) {
  const causation = identity?.causation
  const id = identity?.id ?? Identifier.ascending("automation")
  db.insert(AutomationDefinitionTombstoneTable)
    .values({
      id,
      definition_id: row.definition_id,
      revision: row.revision + 1,
      tool_part_id: causation?.occurrence.toolPartID,
      tool_input_digest: causation?.inputDigest,
      time_created: now,
    })
    .run()
  clearAutomationFireFrontierInTransaction(db, row.definition_id)
  return id
}
