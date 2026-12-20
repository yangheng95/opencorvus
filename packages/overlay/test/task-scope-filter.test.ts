import { describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"
import {
  formatGoalContextForChat,
  formatRequirementContextForChat,
} from "../src/services/right-dock-chat-bridge"
import { countAcceptanceStates, filterByAcceptance } from "../src/utils/task-scope-filter"

await setLocale("en-US")

describe("task-scope-filter and chat formatting", () => {
  const items = [
    { id: "r1", acceptance: { accepted: true } },
    { id: "r2", acceptance: { accepted: false } },
    { id: "r3", acceptance: { accepted: false } },
  ]

  test("counts and filters acceptance states accurately", () => {
    expect(countAcceptanceStates(items)).toEqual({ all: 3, pending: 2, accepted: 1 })
    expect(filterByAcceptance(items, "all").map((item) => item.id)).toEqual(["r1", "r2", "r3"])
    expect(filterByAcceptance(items, "pending").map((item) => item.id)).toEqual(["r2", "r3"])
    expect(filterByAcceptance(items, "accepted").map((item) => item.id)).toEqual(["r1"])
  })

  test("formats requirement and goal context cleanly for chat composer", () => {
    expect(
      formatRequirementContextForChat({
        index: 2,
        description: "Support ignoring whitespace in diffs",
        accepted: false,
      }),
    ).toBe("Requirement [REQ 02] (pending): Support ignoring whitespace in diffs")

    const goal = formatGoalContextForChat({
      label: "G1",
      title: "Ship Phase 5",
      objective: "Close remaining right-dock SOTA gaps",
      acceptanceSummary: "All tests and headed screenshots pass",
      accepted: false,
    })
    expect(goal).toContain("Goal [G1] Ship Phase 5 (pending)")
    expect(goal).toContain("Objective: Close remaining right-dock SOTA gaps")
    expect(goal).toContain("Acceptance: All tests and headed screenshots pass")
  })
})
