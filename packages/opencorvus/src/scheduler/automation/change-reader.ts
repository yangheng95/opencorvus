import { Database, sql } from "@/storage/db"

// Definitions, attempts and receipts are append-only. A rowid fence on each
// table follows commit order even when peer clocks or generated IDs disagree.
function automationHeads(db: Database.TxOrDb) {
  return db.get<{
    definitions: number
    deletions: number
    fires: number
    attempts: number
    attemptReceipts: number
    runs: number
    receipts: number
    delays: number
  }>(sql`SELECT
    (SELECT coalesce(max(rowid),0) FROM automation) AS definitions,
    (SELECT coalesce(max(rowid),0) FROM automation_definition_tombstone) AS deletions,
    (SELECT coalesce(max(rowid),0) FROM automation_fire) AS fires,
    (SELECT coalesce(max(rowid),0) FROM automation_fire_attempt) AS attempts,
    (SELECT coalesce(max(rowid),0) FROM automation_fire_attempt_receipt) AS attemptReceipts,
    (SELECT coalesce(max(rowid),0) FROM automation_run) AS runs,
    (SELECT coalesce(max(rowid),0) FROM automation_run_receipt) AS receipts,
    (SELECT coalesce(max(rowid),0) FROM automation_delay_settlement) AS delays`)!
}

export function createAutomationChangeReader() {
  let cursor = Database.use(automationHeads)
  return () =>
    Database.readSnapshot((db) => {
      const next = automationHeads(db)
      const definition = next.definitions !== cursor.definitions || next.deletions !== cursor.deletions
      const page = 64
      const count =
        next.fires -
        cursor.fires +
        next.attempts -
        cursor.attempts +
        next.attemptReceipts -
        cursor.attemptReceipts +
        next.runs -
        cursor.runs +
        next.receipts -
        cursor.receipts +
        next.delays -
        cursor.delays
      // Coalesce a burst into one global invalidation. Never scan a backlog
      // or retain an unbounded per-automation map for a slow ledger subscriber.
      const executions = new Set<string | undefined>()
      if (count > page || count < 0) executions.add(undefined)
      else if (count > 0) {
        const changes = db.all<{ id: string }>(sql`
        SELECT a.definition_id id FROM automation_fire f JOIN automation a ON a.id=f.automation_revision_id
          WHERE f.rowid > ${cursor.fires}
        UNION ALL SELECT a.definition_id FROM automation_fire_attempt t JOIN automation_fire f ON f.id=t.fire_id
          JOIN automation a ON a.id=f.automation_revision_id WHERE t.rowid > ${cursor.attempts}
        UNION ALL SELECT a.definition_id FROM automation_fire_attempt_receipt p
          JOIN automation_fire_attempt t ON t.id=p.attempt_id JOIN automation_fire f ON f.id=t.fire_id
          JOIN automation a ON a.id=f.automation_revision_id WHERE p.rowid > ${cursor.attemptReceipts}
        UNION ALL SELECT a.definition_id FROM automation_run r JOIN automation a ON a.id=r.automation_revision_id
          WHERE r.rowid > ${cursor.runs}
        UNION ALL SELECT a.definition_id FROM automation_run_receipt p JOIN automation_run r ON r.id=p.run_id
          JOIN automation a ON a.id=r.automation_revision_id WHERE p.rowid > ${cursor.receipts}
        UNION ALL SELECT definition_id FROM automation_delay_settlement WHERE rowid > ${cursor.delays}
        LIMIT ${page}`)
        for (const change of changes) executions.add(change.id)
      }
      cursor = next
      return { definition, executions }
    })
}
