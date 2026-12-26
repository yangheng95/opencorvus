import { describe, expect, test } from "bun:test"
import { canSubmitContinuousGoal, validateContinuousGoalBudget } from "../src/utils/continuous-goal-submit"
import {
  artifactTreeDisclosureExpanded,
  artifactTreeDisplayState,
  clearConversationUiState,
  setArtifactTreeDisclosureExpanded,
  setArtifactTreeDisplayState,
} from "../src/store/conversation-ui"
import {
  consumeWorkspaceSearchRequest,
  requestWorkspaceSearch,
  workspaceSearchRequest,
} from "../src/services/workspace-search"
import { captureApiAuthority } from "../src/services/api"

describe("Round 6 Overlay non-UI contracts", () => {
  test("T-02: continuous goal budget validation rejects bare minus and scientific notation instead of treating them as unlimited", () => {
    expect(validateContinuousGoalBudget({ raw: "-" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "1200e3" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "1.5" })).toBe("continuous_goal.validation.budget")
    expect(validateContinuousGoalBudget({ raw: "" })).toBeNull()
    expect(validateContinuousGoalBudget({ raw: "12" })).toBeNull()

    expect(
      canSubmitContinuousGoal({
        mode: "create",
        objective: "Check totals with a turn budget",
        tokens: "",
        turns: "-",
        reason: "",
        resume: false,
      }),
    ).toBe(false)
    expect(
      canSubmitContinuousGoal({
        mode: "create",
        objective: "Check totals with a turn budget",
        tokens: "",
        turns: "3",
        reason: "",
        resume: false,
      }),
    ).toBe(true)
  })

  test("S-07: artifact tree display and branch expansion state persist outside an active conversation", () => {
    clearConversationUiState()
    const authority = captureApiAuthority()
    const stateKey = "file-preview:data.json:r6-test"

    setArtifactTreeDisplayState(stateKey, { query: "East", treeNodeID: "items.0" }, authority)
    setArtifactTreeDisclosureExpanded(stateKey, "branch:items.0", true, authority)

    expect(artifactTreeDisplayState(stateKey, authority)).toEqual({
      query: "East",
      treeNodeID: "items.0",
      expandedDisclosures: { "branch:items.0": true },
    })
    expect(artifactTreeDisclosureExpanded(stateKey, "branch:items.0", false, authority)).toBe(true)
    expect(artifactTreeDisclosureExpanded(stateKey, "branch:items.1", false, authority)).toBe(false)
  })

  test("S-01 & S-03: requestWorkspaceSearch carries literal folderPath separately from glob filters and resets stale exclusions", () => {
    requestWorkspaceSearch({
      directory: "/tmp/repo-s1",
      folderPath: "lab[1]",
      includeGlob: "",
      excludeGlob: "",
      openEditorsOnly: false,
    })
    const req = workspaceSearchRequest()
    expect(req?.folderPath).toBe("lab[1]")
    expect(req?.includeGlob).toBe("")
    expect(req?.excludeGlob).toBe("")
    expect(req?.openEditorsOnly).toBe(false)
    if (req) consumeWorkspaceSearchRequest(req)
    expect(workspaceSearchRequest()).toBeUndefined()
  })
})
