import { describe, expect, test } from "bun:test"
import { ContextBudget } from "../src/session/context-budget"
import { SessionLoop } from "../src/session/loop"
import { Config } from "../src/config/config"
import type { Message } from "../src/session/message"
import type { Provider } from "../src/provider/provider"

const tokens = (input: number): Message.Assistant["tokens"] => ({
  input,
  output: 1_000,
  reasoning: 0,
  total: 0,
  cache: { read: 0, write: 0 },
})

/** 1M-context model, mirroring the production incident's provider limits. */
const model = {
  limit: { context: 1_048_576, input: 0, output: 128_000 },
} as unknown as Provider.Model

const config = Config.Info.parse({})
const budget = ContextBudget.forRequest({ config, model })

function stepFinishPart(input: number, id: string) {
  return {
    id,
    sessionID: "ses_test",
    messageID: "msg_test",
    type: "step-finish",
    reason: "tool-calls",
    cost: 0,
    tokens: tokens(input),
  }
}

/**
 * A turn's Message-level `tokens` accumulate across every provider step and
 * retry — the billing record. The compaction threshold is defined over the
 * context one request actually carries, which only the final `step-finish`
 * part holds. Judging the threshold on the accumulated total compacted
 * Sessions whose real context was nowhere near the line (a 6.9M-token
 * "usage" was recorded on this 1M model during a retry storm).
 */
describe("compaction overflow metric", () => {
  test("reads the final step's single-request usage, not the accumulated turn total", () => {
    const message = {
      info: { tokens: tokens(6_900_000) },
      parts: [
        stepFinishPart(500_000, "prt_step1"),
        { id: "prt_text", sessionID: "ses_test", messageID: "msg_test", type: "text", text: "reply" },
        stepFinishPart(150_000, "prt_step2"),
      ],
    } as unknown as Message.WithParts

    const lastRequest = SessionLoop.lastRequestTokenUsage(message)
    expect(lastRequest?.input).toBe(150_000)

    // The accumulated total would have fired the threshold; the real
    // last-request usage does not.
    expect(ContextBudget.isUsageOverflow(budget, tokens(6_900_000))).toBe(true)
    expect(lastRequest).toEqual(tokens(150_000))
    expect(ContextBudget.usageCount(lastRequest!)).toBe(151_000)
  })

  test("a genuinely full context still triggers on the final step's usage", () => {
    const message = {
      info: { tokens: tokens(2_000_000) },
      parts: [stepFinishPart(1_000_000, "prt_step1")],
    } as unknown as Message.WithParts
    const lastRequest = SessionLoop.lastRequestTokenUsage(message)
    expect(ContextBudget.isUsageOverflow(budget, lastRequest!)).toBe(true)
  })

  test("includes cached input in the final request context measurement", () => {
    const message = {
      info: { tokens: tokens(300_000) },
      parts: [
        {
          ...stepFinishPart(10_000, "prt_step"),
          tokens: {
            ...tokens(10_000),
            cache: { read: 220_000, write: 0 },
          },
        },
      ],
    } as unknown as Message.WithParts
    const usage = SessionLoop.lastRequestTokenUsage(message)!
    expect(ContextBudget.usageCount(usage)).toBe(231_000)
    const capped = ContextBudget.forRequest({ config: Config.Info.parse({ compaction: { max_context_tokens: 256_000 } }), model })
    expect(capped.limit).toBe(230_400)
    expect(ContextBudget.isUsageOverflow(capped, usage)).toBe(true)
  })
})
