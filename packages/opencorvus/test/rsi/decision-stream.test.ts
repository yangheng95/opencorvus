import { expect, test } from "bun:test"
import { collectDecisionStream } from "../../src/rsi/decision-stream"
import { RsiDomainError } from "../../src/rsi/types"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiBudgetLedger as Ledger } from "../../src/rsi/budget-ledger"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { Database } from "../../src/storage/db"
import { resetMemoryDatabase } from "../fixture/memory"

function stream(...steps: (string | Error)[]) {
  async function* chunks() {
    for (const step of steps) {
      yield { type: "start-step" }
      if (step instanceof Error) yield { type: "error", error: step }
      else {
        yield { type: "text-delta", text: step }
        yield { type: "finish-step", finishReason: step === "inspect" ? "tool-calls" : "stop" }
      }
    }
  }
  return collectDecisionStream({
    context: { sessionID: "decision", provider: "local", model: "test" },
    maxSteps: 3,
    external: new AbortController().signal,
    start: () => ({ stream: chunks() }),
  })
}

test("direct and progressive decisions parse only the last stopped step", async () => {
  const answer = '{"action":"noop"}'
  expect(await stream(answer)).toBe(answer)
  expect(JSON.parse(await stream("inspect", "inspect", answer))).toEqual({ action: "noop" })
  await expect(stream("inspect", "inspect", "inspect")).rejects.toMatchObject({ code: "replay_step_limit" })
  const failure = new RsiDomainError("timeout")
  await expect(stream(failure)).rejects.toBe(failure)
})

test("reservation identity spans retries including free physical calls and enforces the deadline", async () => {
  await resetMemoryDatabase()
  Store.start()
  try {
    const { deployment: expected } = await GenomeRepository.ensureInitialized({ scope: "global" })
    const { op } = Store.enqueue("evolve", { scope: "global", projectID: null, expected, idempotencyKey: "decision" })
    const quote = {
      providerID: "local",
      modelID: "test",
      apiModelID: "wire",
      priceRevision: "free",
      maxInputTokens: 100,
      maxOutputTokens: 50,
      maxCacheReadTokens: 0,
      maxCacheWriteTokens: 0,
      maxMicroUsd: 0,
    }
    const errors: string[] = []
    await Store.launch(op, async (owner) => {
      const now = Date.now()
      const ctx = { ...owner, decision: { decisionID: "proposal", maxModelCalls: 2, deadlineMs: now + 5000 } }
      for (const attempt of [1, 2]) Ledger.sent(ctx, Ledger.reserve(ctx, "step", attempt, quote, now))
      for (const at of [now, now + 5000]) {
        try {
          Ledger.reserve(ctx, "retry", 3, quote, at)
        } catch (error) {
          if (error instanceof RsiDomainError) errors.push(error.code)
          else throw error
        }
      }
      Database.immediateTransaction((db) => Store.interrupt(db, owner.op, new RsiDomainError("operation_interrupted")))
    })
    expect(errors).toEqual(["replay_step_limit", "timeout"])
    expect(Store.details(op.id).charges.map((item) => item.state)).toEqual(["uncertain", "uncertain"])
  } finally {
    await Store.stop()
    await resetMemoryDatabase()
  }
})
