import { test, expect, beforeEach, afterAll } from "bun:test"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiRecovery } from "../../src/rsi/recovery"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { Database, eq } from "../../src/storage/db"
import { RsiOperationTable as Ops } from "../../src/rsi/rsi.sql"
import { RsiBudgetLedger as Ledger } from "../../src/rsi/budget-ledger"
import { resetMemoryDatabase } from "../fixture/memory"
import { UsageLedger } from "../../src/usage"

beforeEach(async () => {
  await resetMemoryDatabase()
  Store.start()
})
afterAll(async () => {
  await Store.stop()
  await resetMemoryDatabase()
})
async function job(id: string) {
  const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  return Store.enqueue("evolve", { scope: "global", projectID: null, idempotencyKey: id, expected }).op
}
test("startup reclaims an unowned preparation and settles orphaned cancellation", async () => {
  const pending = await job("pending"),
    cancel = await job("cancel")
  Database.immediateTransaction((db) => {
    db.update(Ops).set({ state: "running", phase: "preparing" }).where(eq(Ops.id, pending.id)).run()
    db.update(Ops).set({ state: "cancelling" }).where(eq(Ops.id, cancel.id)).run()
  })
  Database.close()
  await RsiRecovery.scan(async (op) =>
    Store.launch(op, async (ctx) => {
      Database.immediateTransaction((db) => {
        Ledger.assertRunning(db, ctx)
        Store.finish(db, op, "done", "recovered")
      })
    }),
  )
  expect(Store.get(pending.id)).toMatchObject({ state: "done", reasonCode: "recovered" })
  expect(Store.get(cancel.id)).toMatchObject({ state: "cancelled", reasonCode: "cancelled" })
})
test("cancel after sent keeps the hold until a late receipt settles it", async () => {
  const op = await job("sent")
  let callID = ""
  await Store.launch(op, async (ctx) => {
    callID = Ledger.reserve(ctx, "sent", 1, {
      modelID: "model",
      providerID: "provider",
      apiModelID: "model",
      priceRevision: "test",
      maxMicroUsd: 80000,
      maxInputTokens: 10,
      maxOutputTokens: 20,
      maxCacheReadTokens: 10,
      maxCacheWriteTokens: 10,
    })
    Ledger.sent(ctx, callID)
    Database.immediateTransaction((db) => Store.cancel(db, op.id, "global"))
    ctx.signal.throwIfAborted()
  })
  expect(Store.get(op.id)).toMatchObject({ state: "reconciling", pendingMicro: 80000 })
  UsageLedger.record({
    callID,
    providerID: "provider",
    modelID: "model",
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 }, total: 2 },
    billing: { status: "priced" },
    costUSD: 0.04,
  })
  await RsiRecovery.scan(async () => {})
  expect(Store.get(op.id)).toMatchObject({ state: "cancelled", costMicro: 40000, pendingMicro: 0 })
})
