import { expect, test } from "bun:test"
import { VcsCommitMessageStreamEvent } from "../src/stream-contracts"

test.each(["model_not_configured", "not_git", "nothing_to_commit", "generation_failed"] as const)(
  "commit subject stream preserves the %s error event",
  (code) => {
    const event = { type: "error" as const, code, message: "Commit subject unavailable" }
    expect(VcsCommitMessageStreamEvent.parse(event)).toEqual(event)
  },
)
