import { afterEach, describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"
import {
  expertSquadAgentCopy,
  expertSquadDescription,
  expertSquadSelectorSummary,
} from "../src/utils/expert-squad-description"

afterEach(async () => {
  await setLocale("en-US")
})

describe("expertSquad market localization helpers (R4-07)", () => {
  test("preserves user-authored English text when source strings differ from bundled defaults", async () => {
    await setLocale("zh-CN")
    const entry = {
      namespace: "builtin",
      id: "academic-paper-review",
      description: "Custom user-authored review description",
    }
    expect(expertSquadDescription(entry)).toBe("Custom user-authored review description")
    expect(expertSquadSelectorSummary(entry, "Custom selector summary")).toBe("Custom selector summary")
    expect(
      expertSquadAgentCopy(entry, {
        id: "paper-review-charter-planner",
        label: "Custom Planner",
        description: "Custom responsibilities",
      }),
    ).toEqual({
      label: "Custom Planner",
      description: "Custom responsibilities",
    })
  })
})
