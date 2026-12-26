import { afterEach, describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"
import {
  expertSquadAgentCopy,
  expertSquadDescription,
  expertSquadSelectorSummary,
} from "../src/utils/expert-squad-description"
import { expertSquadDescriptions, expertSquadMarketDetails } from "../src/generated/expert-squad-descriptions"

afterEach(async () => {
  await setLocale("en-US")
})

describe("expertSquad market localization helpers (R4-07)", () => {
  test("projects reviewed zh-CN description, selector summary, and agent responsibilities for bundled squads", async () => {
    const key = "builtin/academic-paper-review"
    const sourceDesc = expertSquadDescriptions[key]!.source
    const detail = expertSquadMarketDetails[key]!
    const [agentID, agentEntry] = Object.entries(detail.agents)[0]!
    const entry = { namespace: "builtin", id: "academic-paper-review", description: sourceDesc }

    await setLocale("en-US")
    expect(expertSquadDescription(entry)).toBe(sourceDesc)
    expect(expertSquadSelectorSummary(entry, detail.selectorSummary.source)).toBe(detail.selectorSummary.source)
    expect(
      expertSquadAgentCopy(entry, {
        id: agentID,
        label: agentEntry.sourceLabel,
        description: agentEntry.sourceDescription,
      }),
    ).toEqual({
      label: agentEntry.sourceLabel,
      description: agentEntry.sourceDescription,
    })

    await setLocale("zh-CN")
    expect(expertSquadDescription(entry)).toBe(expertSquadDescriptions[key]!["zh-CN"])
    expect(expertSquadSelectorSummary(entry, detail.selectorSummary.source)).toBe(detail.selectorSummary["zh-CN"])
    expect(
      expertSquadAgentCopy(entry, {
        id: agentID,
        label: agentEntry.sourceLabel,
        description: agentEntry.sourceDescription,
      }),
    ).toEqual({
      label: agentEntry["zh-CN"],
      description: agentEntry["zh-CN-description"],
    })
  })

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
