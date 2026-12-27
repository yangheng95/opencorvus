import { describe, expect, test } from "bun:test"
import { compactWorktreeBranchLabel } from "../src/services/session-fork"

describe("Round 10 Astra Overlay pure logic contracts (AJ-07)", () => {
  test("AJ-07: compactWorktreeBranchLabel preserves distinguishing tail for fork and namespaced branches", () => {
    expect(compactWorktreeBranchLabel("opencorvus/fork-tidy-knight")).toBe("tidy-knight")
    expect(compactWorktreeBranchLabel("feature/payments-v2")).toBe("payments-v2")
    expect(compactWorktreeBranchLabel("team/sub/release-10")).toBe("release-10")
    expect(compactWorktreeBranchLabel("main")).toBe("main")
  })
})
