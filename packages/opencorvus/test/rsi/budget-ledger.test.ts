import { test, expect, beforeEach, afterAll } from "bun:test"
import path from "node:path"
import fs from "node:fs"
import { Config } from "../../src/config/config"
import { Instance } from "../../src/project/instance"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import { rsiProject } from "./project"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { RsiBudgetLedger as Ledger } from "../../src/rsi/budget-ledger"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { Database, sql } from "../../src/storage/db"
import { UsageLedger } from "../../src/usage"
import { resetMemoryDatabase, memoryDirectory } from "../fixture/memory"

beforeEach(async () => {
  await resetMemoryDatabase()
  Store.start()
})
afterAll(async () => {
  await Store.stop()
  await resetMemoryDatabase()
})
const quote = {
  providerID: "p",
  modelID: "m",
  apiModelID: "api",
  priceRevision: "2026",
  maxInputTokens: 8,
  maxOutputTokens: 8,
  maxCacheReadTokens: 8,
  maxCacheWriteTokens: 8,
  maxMicroUsd: 80000,
}
const usage = {
  providerID: "p",
  modelID: "m",
  costUSD: 0.04,
  billing: { status: "priced" as const },
  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 }, total: 2 },
}
async function job() {
  const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  return Store.enqueue("evolve", { scope: "global", projectID: null, expected, idempotencyKey: crypto.randomUUID() }).op
}
test("no proposal retains a zero-priced retry gap, while paid gaps and changes require reconciliation", async () => {
  await using project = await rsiProject("settlement")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({
        model: "p/m",
        enabled_providers: ["p"],
        provider: {
          p: {
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1",
            models: { m: { name: "Meter", cost: { input: 0, output: 0 }, limit: { context: 4096, output: 512 } } },
          },
        },
      })
      const scope = { scope: "project", projectID: Instance.project.id } as const
      const { deployment: expected } = await GenomeRepository.ensureInitialized(scope)
      const attempt = async (kind: "evolve" | "policy", maxMicroUsd: number) => {
        const { op } = Store.enqueue(kind, {
          ...scope,
          expected,
          idempotencyKey: crypto.randomUUID(),
          ...(kind === "evolve" ? { mode: "crystallize" } : { dailyBudgetUsd: 1 }),
        })
        await Store.launch(op, async (ctx) => {
          Ledger.sent(ctx, Ledger.reserve(ctx, "step", 1, { ...quote, maxMicroUsd }))
          const retry = Ledger.reserve(ctx, "step", 2, { ...quote, maxMicroUsd })
          Ledger.sent(ctx, retry)
          UsageLedger.record({ ...usage, callID: retry, costUSD: 0 })
          await RsiPublicationAuthority.execute(ctx)
        })
        return Store.details(op.id)
      }
      const noop = await attempt("evolve", 0)
      expect(noop).toMatchObject({ state: "noop", reasonCode: "no_proposal", pendingMicro: 0 })
      expect(noop.charges.map((charge) => charge.state).sort()).toEqual(["settled", "uncertain"])
      expect(await attempt("evolve", quote.maxMicroUsd)).toMatchObject({
        state: "reconciling",
        pendingMicro: quote.maxMicroUsd,
      })
      expect(await attempt("policy", 0)).toMatchObject({ state: "failed", reasonCode: "budget_ledger_inconsistent" })
    },
  })
}, 30000)
test("admission date owns late usage and the receipt is immutable on duplicate", async () => {
  const op = await job()
  await Store.launch(op, async (ctx) => {
    for (const day of ["2026-12-18", "2026-12-19"]) {
      const callID = Ledger.reserve(ctx, day, 1, quote, Date.parse(day + "T23:59:59Z"))
      Ledger.sent(ctx, callID)
    }
    const id = Database.use(
      (db) =>
        db.get<{ call_id: string }>(sql`SELECT call_id FROM rsi_budget_reservation WHERE day='2026-12-18'`)!.call_id,
    )
    const first = UsageLedger.record({ ...usage, callID: id })
    expect(UsageLedger.record({ ...usage, callID: id, costUSD: 0.02 })).toBe(first)
    expect(Database.use((db) => Ledger.receipt(db, id))).toEqual({ usage_id: first, call_id: id, micro: 40000 })
    expect(
      ["2026-12-18", "2026-12-19"].map((day) => Database.use((db) => Ledger.totals(db, { day }).committed)),
    ).toEqual([40000, 80000])
    Database.immediateTransaction((db) => Store.cancel(db, op.id, "global"))
    ctx.signal.throwIfAborted()
  })
  expect(Store.get(op.id)).toMatchObject({ state: "reconciling", costMicro: 40000, pendingMicro: 80000 })
})
test("paid admission at zero is exhausted, proven free still binds and cancels", async () => {
  const op = await job()
  Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_genome_pointer SET daily_micro=0`))
  await Store.launch(op, async (ctx) => {
    expect(() => Ledger.reserve(ctx, "charge", 1, quote)).toThrow("genome_budget_exhausted")
    const id = Ledger.reserve(ctx, "free", 1, { ...quote, maxMicroUsd: 0 })
    Ledger.sent(ctx, id)
    UsageLedger.record({ ...usage, costUSD: 0, callID: id })
    Database.immediateTransaction((db) => Store.cancel(db, op.id, "global"))
    ctx.signal.throwIfAborted()
  })
  expect(Store.get(op.id)).toMatchObject({ state: "cancelled", costMicro: 0 })
  expect(
    Database.use((db) =>
      db.get<{ state: string; micro: number }>(sql`SELECT state,micro FROM rsi_budget_reservation JOIN rsi_usage_link USING(call_id)`),
    ),
  ).toEqual({ state: "settled", micro: 0 })
})
test("a paid receipt and its consumer commit once before cancellation", async () => {
  const op = await job()
  let hookID = ""
  await Store.launch(op, async (ctx) => {
    const callID = Ledger.reserve(ctx, "paid", 1, quote)
    Ledger.sent(ctx, callID)
    const id = UsageLedger.record({
      ...usage,
      callID,
      onRecorded: (usageID, db) => {
        hookID = db.get<{ id: string }>(sql`SELECT id FROM provider_usage_event WHERE id=${usageID}`)!.id
      },
    })
    expect(hookID).toBe(id)
    Database.immediateTransaction((db) => Store.cancel(db, op.id, ctx.scopeKey))
  })
  expect(Store.get(op.id)).toMatchObject({ state: "cancelled", costMicro: 40000, pendingMicro: 0 })
  expect(Database.use((db) => db.get<{ usage_id: string; micro: number }>(sql`SELECT usage_id,micro FROM rsi_usage_link`))).toEqual({
    usage_id: hookID,
    micro: 40000,
  })
})
test("an overrun retains the actual charge and freezes the next paid admission", async () => {
  const op = await job()
  await Store.launch(op, async (ctx) => {
    const id = Ledger.reserve(ctx, "expensive", 1, quote)
    Ledger.sent(ctx, id)
    UsageLedger.record({ ...usage, callID: id, costUSD: 0.080001 })
    Ledger.reserve(ctx, "expensive", 2, quote)
  })
  expect(Store.get(op.id)).toMatchObject({ state: "failed", reasonCode: "quote_overrun", costMicro: 80001 })
})
test("unknown price fails closed and tiered cache pricing bounds a call", () => {
  const model = {
    id: "model",
    providerID: "p",
    api: { id: "api" },
    limit: { context: 201000, output: 100 },
    cost: {
      available: false,
      input: 1,
      output: 2,
      cache: { read: 0, write: 3 },
      experimentalOver200K: { input: 2, output: 4, cache: { read: 1, write: 5 } },
    },
  }
  let error: unknown
  try {
    Ledger.quote(model as never)
  } catch (e) {
    error = e
  }
  expect(error).toMatchObject({ code: "pricing_unavailable", status: 503 })
  model.cost.available = true
  expect(Ledger.quote(model as never).maxMicroUsd).toBe(1005400)
})
test("two independent workers compete for the final 80000 microdollars", async () => {
  await using dir = await memoryDirectory()
  const ids = [(await job()).id, (await job()).id]
  Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_genome_pointer SET daily_micro=80000`))
  const start = path.join(dir.path, "start")
  const code = `import {Database} from "./src/storage/db"
 import {RsiOperationStore as Store} from "./src/rsi/operation-store"
 import {RsiBudgetLedger as Ledger} from "./src/rsi/budget-ledger"
 import fs from "node:fs"
 const id=process.env.RSI_TEST_ID,start=process.env.RSI_TEST_START
 if(Database.Path()!==process.env.RSI_TEST_DB)throw new Error("wrong database")
 const op=Database.use(db=>Store.row(db,id))
 await Store.launch(op,async ctx=>{
 fs.writeFileSync(start+id,"ready")
 const deadline=Date.now()+20000
 while(!fs.existsSync(start)){if(Date.now()>deadline)throw Error("timeout");await Bun.sleep(10)}
 try{Ledger.reserve(ctx,"step",1,${JSON.stringify(quote)});console.log("admitted")}catch(e){console.log(e.status+" "+e.code)}
 })
 Database.close()`
  const children = ids.map((id) =>
    Bun.spawn([process.execPath, "--config=" + path.resolve(import.meta.dir, "../empty-bunfig.toml"), "-e", code], {
      cwd: path.resolve(import.meta.dir, "../.."),
      env: { ...process.env, RSI_TEST_ID: id, RSI_TEST_START: start, RSI_TEST_DB: Database.Path() },
      stdout: "pipe",
      stderr: "pipe",
    }),
  )
  const deadline = Date.now() + 25000
  while (
    ids.some((id) => !fs.existsSync(start + id)) &&
    children.every((c) => c.exitCode === null) &&
    Date.now() < deadline
  )
    await Bun.sleep(25)
  fs.writeFileSync(start, "go")
  const outcomes = await Promise.all(
    children.map(async (child) => {
      const [out, err, exit] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      if (exit) throw Error(err)
      return out.trim().split("\n").at(-1)
    }),
  )
  expect(outcomes.sort()).toEqual(["429 genome_budget_exhausted", "admitted"])
  expect(Database.use((db) => Ledger.totals(db, {}).committed)).toBe(80000)
}, 60000)
