import { expect, test } from "bun:test"
import { composerRunControlState, questionExpiryConfigPatch } from "../src/services/composer-run-controls"

test("project question expiry round-trips independently of the assistant session limit", () => {
  for (const enabled of [true, false]) {
    const patch = questionExpiryConfigPatch(enabled)
    expect(patch).toEqual({ experimental: { auto_question: enabled } })
    expect(composerRunControlState({ assistant: { max_executor_groups: 5 }, ...patch })).toEqual({
      parallelism: 5, questionExpiry: enabled,
    })
  }
})
