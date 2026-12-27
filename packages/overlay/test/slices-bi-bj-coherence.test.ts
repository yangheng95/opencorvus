import { describe, expect, test } from "bun:test"
import { resolveMissionDraftModelPatch, selectMissionDraftSavedModel } from "../src/services/composer-model"
import { resolveChatTitleUsage, type SessionUsageSummary } from "../src/services/usage"
import { workspaceLocationHref } from "../src/services/workspace-location"

describe("Slices BI-BJ overlay pure-logic coherence contracts", () => {
  test("BJ-01: resolveMissionDraftModelPatch and selectMissionDraftSavedModel preserve persisted draft model and variant", () => {
    expect(resolveMissionDraftModelPatch({ model: "  bj/luna  ", variant: " high " })).toEqual({
      model: "bj/luna",
      variant: "high",
    })
    expect(resolveMissionDraftModelPatch({ model: "bj/luna", variant: "   " })).toEqual({
      model: "bj/luna",
    })

    const savedWithExplicitVariant = selectMissionDraftSavedModel({
      config: { model: "bj/luna", variant: "medium" },
      origin: { model: "session", variant: "session" },
    })
    expect(savedWithExplicitVariant).toEqual({
      model: "bj/luna",
      variant: "medium",
      inheritedVariant: "",
    })

    const savedWithInheritedVariant = selectMissionDraftSavedModel({
      config: { model: "bj/luna", variant: "low" },
      origin: { model: "session", variant: "project" },
    })
    expect(savedWithInheritedVariant).toEqual({
      model: "bj/luna",
      variant: "",
      inheritedVariant: "low",
    })

    expect(
      selectMissionDraftSavedModel({
        config: {},
        origin: {},
      }),
    ).toBeUndefined()
  })

  test("BJ-03: resolveChatTitleUsage uses server usage when available and card totals otherwise", () => {
    const cardAggregate = {
      tokens: 15_000,
      inputTokens: 12_000,
      outputTokens: 3_000,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
      costUSD: 0.12,
    }
    const authoritativeSummary: SessionUsageSummary = {
      averageTokensPerCall: 18_400,
      billing: {
        percent: 100,
        pricedTokens: 73_600,
        unknownTokens: 0,
        unpricedTokens: 0,
      },
      calls: 4,
      costUSD: 0.48,
      tokens: {
        total: 73_600,
        input: 61_000,
        output: 12_600,
        reasoning: 400,
        cacheRead: 8_000,
        cacheWrite: 1_200,
      },
    }

    const withServer = resolveChatTitleUsage({
      authoritativeSummary,
      cardAggregate,
      hasOlderHistory: false,
    })
    expect(withServer.usage).toEqual({
      tokens: 73_600,
      inputTokens: 61_000,
      outputTokens: 12_600,
      cacheReadTokens: 8_000,
      cacheWriteTokens: 1_200,
      costUSD: 0.48,
    })

    const withoutServer = resolveChatTitleUsage({
      authoritativeSummary: undefined,
      cardAggregate,
      hasOlderHistory: false,
    })
    expect(withoutServer.usage).toEqual(cardAggregate)
  })

  test("BJ-06: workspaceLocationHref serializes mission board and mission locations", () => {
    const missionBoardHref = workspaceLocationHref({ kind: "mission-board" }, "http://127.0.0.1:18646/ui")
    expect(missionBoardHref).toBe("http://127.0.0.1:18646/ui?surface=mission-board")

    const missionHref = workspaceLocationHref(
      { kind: "mission", sessionID: "ses_m1", directory: "/tmp/proj" },
      missionBoardHref,
    )
    expect(missionHref).toBe("http://127.0.0.1:18646/ui?sessionID=ses_m1&sessionKind=mission&directory=%2Ftmp%2Fproj")
  })
})
