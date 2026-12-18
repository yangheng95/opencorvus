import { expect, test } from "bun:test"
import { resetMemoryDatabase } from "../fixture/memory"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { RsiAuditLog } from "../../src/rsi/audit-log"
import { RsiEventFeed } from "../../src/rsi/event-feed"
import { Database, sql } from "../../src/storage/db"
import { applyRsiRetention } from "../../src/rsi/retention"
import { RsiOperationStore } from "../../src/rsi/operation-store"
test("retention preserves equal-time audit order, activation, decision and evidence identity", async () => {
  await resetMemoryDatabase()
  const op = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment.activationID
  const now = Date.now() - 181 * 86400000
  Database.immediateTransaction((db) => {
    for (const action of ["generation_promote", "generation_rollback"] as const)
      RsiAuditLog.recordInTransaction(
        db,
        {
          scope: "global",
          action,
          actor: "user",
          status: "ok",
          title: action,
          summary: "accepted",
          now,
          details: { debug: "temporary", decision: "approved" },
        },
        op,
        "audit",
      )
    db.run(sql`INSERT INTO rsi_evidence_edge VALUES(${op},'input','source','capsule')`)
  })
  applyRsiRetention()
  expect(RsiEventFeed.logs({ limit: 1 })).toMatchObject({
    logs: [{ action: "generation_rollback", seq: 2 }],
    nextBeforeSeq: 2,
  })
  expect(RsiEventFeed.logs({ limit: 1, beforeSeq: 2 }).logs[0]!.details).toEqual({ decision: "approved" })
  expect(RsiOperationStore.details(op)).toMatchObject({
    activations: [{ id: op }],
    edges: [{ src: "input", dst: "capsule" }],
    audits: [{ seq: 1 }, { seq: 2 }],
  })
  await resetMemoryDatabase()
})
