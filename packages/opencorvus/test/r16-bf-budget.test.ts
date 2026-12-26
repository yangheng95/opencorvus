import { expect, test } from "bun:test"
import { resetMemoryDatabase } from "./fixture/memory"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiBudgetLedger } from "@/rsi/budget-ledger"
import { RsiOperationStore } from "@/rsi/operation-store"
import { Database, sql } from "@/storage/db"

test("a reduced operator ceiling applies to both arms of the running Plan", async () => {
  await resetMemoryDatabase()
  RsiOperationStore.start()
  try {
    const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
    const { op } = RsiOperationStore.enqueue("evolve", {
      scope: "global", projectID: null, expected, idempotencyKey: crypto.randomUUID(),
    })
    const planID = crypto.randomUUID()
    const observed: unknown[] = []
    await RsiOperationStore.launch(op, async ctx => {
      const now = Date.now()
      const frozen = {
        stepLimits: { regular: 5 }, modelProviderID: "p", modelID: "m", apiModelID: "m", priceRevision: "price",
      }
      Database.immediateTransaction(db => {
        db.run(sql`INSERT INTO rsi_family VALUES('pair','hot')`)
        db.run(sql`INSERT INTO rsi_capsule_revision VALUES('case','global','pair',1,'{}','{}','draft',${now + 60000})`)
        db.run(sql`INSERT INTO rsi_evaluation_plan VALUES(
          ${planID},${op.id},'publication',${JSON.stringify(frozen)},${now + 60000},1000,'running')`)
        db.run(sql`INSERT INTO rsi_plan_member VALUES(${planID},'pair','case','{}',1)`)
        for (const arm of ["base", "candidate"]) db.run(sql`
          INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,started_ms)
          VALUES(${arm},${planID},'pair',${arm},1,1,'running',${now})`)
      })
      const reserve = (runID: string, amount: number) => RsiBudgetLedger.reserve(
        { ...ctx, runID, stepRoot: runID }, runID, 1,
        { providerID: "p", modelID: "m", apiModelID: "m", priceRevision: "price", maxMicroUsd: amount,
          maxInputTokens: 1, maxOutputTokens: 1, maxCacheReadTokens: 1, maxCacheWriteTokens: 1 },
      )
      reserve("base", 90)
      Database.immediateTransaction(db => db.run(sql`
        UPDATE rsi_genome_pointer SET policy=json_set(policy,'$.planLimitMicro',100) WHERE scope_key='global'`))
      try {
        reserve("candidate", 11)
      } catch (error) {
        observed.push(error instanceof Error ? error.message : error)
      }
      reserve("candidate", 10)
      observed.push(Database.use(db => RsiBudgetLedger.totals(db, { planID }).committed))
      Database.immediateTransaction(db => RsiOperationStore.cancel(db, op.id, "global"))
    })
    expect(observed).toEqual(["operation_cost_cap_exceeded", 100])
  } finally {
    await RsiOperationStore.stop()
    await resetMemoryDatabase()
  }
})
