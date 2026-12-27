import { describe, expect, test } from "bun:test"
import { shouldConsumeGoalComposerDraft } from "../src/utils/continuous-goal-submit"
import { resolveMissionModelSource } from "../src/services/composer-model"
import { resolvePendingMissionDraftReceipt } from "../src/services/mission-board"

describe("Slices U-V Overlay draft and model contracts", () => {
  test("V-01: shouldConsumeGoalComposerDraft consumes only identical draft prose without pending context", () => {
    expect(
      shouldConsumeGoalComposerDraft({
        submittedObjective: "  Summarize Q4 metrics  ",
        capturedDraftText: "Summarize Q4 metrics",
        hasPendingContext: false,
      }),
    ).toBe(true)

    expect(
      shouldConsumeGoalComposerDraft({
        submittedObjective: "Reply only 21 without tools.",
        capturedDraftText: "保留草稿：给同事整理下一季的参会名单和差旅行程。",
        hasPendingContext: false,
      }),
    ).toBe(false)

    expect(
      shouldConsumeGoalComposerDraft({
        submittedObjective: "Summarize Q4 metrics",
        capturedDraftText: "Summarize Q4 metrics",
        hasPendingContext: true,
      }),
    ).toBe(false)

    expect(
      shouldConsumeGoalComposerDraft({
        submittedObjective: "New goal",
        capturedDraftText: "",
        hasPendingContext: false,
      }),
    ).toBe(false)
  })

  test("V-04: resolveMissionModelSource reports true model provenance", () => {
    expect(
      resolveMissionModelSource({
        useComposer: true,
        hasActiveSessionInDirectory: true,
        composerModel: "openai/gpt-5.4",
        lastSelectedModel: "deepseek/deepseek-flash",
      }),
    ).toBe("current_composer")

    // Empty draft composer initialized from lastSelectedModel reports remembered_selection
    expect(
      resolveMissionModelSource({
        useComposer: true,
        hasActiveSessionInDirectory: false,
        composerModel: "openai/gpt-5.4",
        lastSelectedModel: "openai/gpt-5.4",
      }),
    ).toBe("remembered_selection")

    expect(
      resolveMissionModelSource({
        useComposer: false,
        hasActiveSessionInDirectory: true,
        composerModel: "",
        lastSelectedModel: "openai/gpt-5.4",
      }),
    ).toBe("remembered_selection")

    expect(
      resolveMissionModelSource({
        useComposer: false,
        hasActiveSessionInDirectory: false,
        composerModel: "",
        lastSelectedModel: "",
      }),
    ).toBe("project_config")
  })

  test("V-05: resolvePendingMissionDraftReceipt updates receipt title and metadata from refreshed board records", () => {
    const receipt: Parameters<typeof resolvePendingMissionDraftReceipt>[0] = {
      sessionID: "ses_draft_1",
      directory: "/work/repo-one",
      productPillar: "work",
      title: "Coast V",
      savedAtRevision: 2,
    }
    const updated = resolvePendingMissionDraftReceipt(receipt, {
      accepted: true,
      acceptedListRevision: 3,
      records: [
        {
          missionID: "msn_1",
          sessionID: "ses_draft_1",
          directory: "/work/repo-one",
          title: "Cape V2",
          productPillar: "code",
          pendingPrompt: { text: "Run checks" },
          boardLane: "backlog",
          created: 1,
          updated: 2,
          interruptible: false,
          taskStats: { total: 0, running: 0, inactive: 0 },
          pendingInteractions: 0,
          tasks: [],
        },
      ],
    })
    expect(updated).toEqual({
      ...receipt,
      title: "Cape V2",
      productPillar: "code",
    })

    // Dispatched mission (no pendingPrompt) retires the saved draft receipt
    const dispatched = resolvePendingMissionDraftReceipt(receipt, {
      accepted: true,
      acceptedListRevision: 4,
      records: [
        {
          missionID: "msn_1",
          sessionID: "ses_draft_1",
          directory: "/work/repo-one",
          title: "Cape V2",
          productPillar: "code",
          boardLane: "running",
          created: 1,
          updated: 3,
          interruptible: true,
          taskStats: { total: 1, running: 1, inactive: 0 },
          pendingInteractions: 0,
          tasks: [],
        },
      ],
    })
    expect(dispatched).toBeNull()
  })
})
