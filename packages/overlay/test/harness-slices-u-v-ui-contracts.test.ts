import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { shouldConsumeGoalComposerDraft } from "../src/utils/continuous-goal-submit"
import { computeDocumentSelectionBottomInset } from "../src/utils/document-selection"
import { workspaceSearchDismissRowLabel } from "../src/utils/workspace-search-filter"
import { missionModelNoteKey, resolveMissionModelSource } from "../src/services/composer-model"
import { resolvePendingMissionDraftReceipt } from "../src/services/mission-board"
import { searchHistoryAccessibleLabel, searchHistoryModeLabelKeys } from "../src/components/WorkspaceSearchPanel.history"
import { resolveChannelEditReturnTarget } from "../src/components/settings/channel-focus"

function makeTranslator(dict: Record<string, unknown>) {
  return (key: string, vars?: Record<string, string | number>): string => {
    const raw = dict[key]
    if (typeof raw !== "string") return key
    if (!vars) return raw
    return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ""))
  }
}

describe("Slices U-V Overlay UI pure-logic contracts (V-01 through V-07)", () => {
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

  test("V-02: computeDocumentSelectionBottomInset lifts selection actions above workbook tab bars and bottom chrome", () => {
    expect(
      computeDocumentSelectionBottomInset({
        containerBottom: 900,
        occludedTops: [869],
        minInset: 32,
      }),
    ).toBe(32)

    expect(
      computeDocumentSelectionBottomInset({
        containerBottom: 900,
        occludedTops: [804, 869],
        minInset: 32,
      }),
    ).toBe(96)

    expect(
      computeDocumentSelectionBottomInset({
        containerBottom: 900,
        occludedTops: [],
      }),
    ).toBe(0)
  })

  test("V-03: workspaceSearchDismissRowLabel distinguishes single-match and multi-match line exclusion in en-US and zh-CN", () => {
    const tEn = makeTranslator(enUS)
    const tZh = makeTranslator(zhCN)
    const oneMatch = { submatches: [{ startByte: 0, endByte: 3, text: "Key" }] }
    const twoMatches = {
      submatches: [
        { startByte: 0, endByte: 3, text: "key" },
        { startByte: 10, endByte: 13, text: "Key" },
      ],
    }

    expect(workspaceSearchDismissRowLabel(oneMatch, tEn, "en-US")).toBe("Dismiss match from results & replace")
    expect(workspaceSearchDismissRowLabel(twoMatches, tEn, "en-US")).toBe(
      "Exclude this line (2 matches) from results & replace",
    )
    expect(workspaceSearchDismissRowLabel(oneMatch, tZh, "zh-CN")).toBe("从结果与批量替换中剔除此匹配")
    expect(workspaceSearchDismissRowLabel(twoMatches, tZh, "zh-CN")).toBe("从结果与批量替换中剔除此行（2 处匹配）")
  })

  test("V-04: resolveMissionModelSource and missionModelNoteKey report true model provenance", () => {
    expect(
      resolveMissionModelSource({
        useComposer: true,
        hasActiveSessionInDirectory: true,
        composerModel: "openai/gpt-5.4",
        lastSelectedModel: "deepseek/deepseek-flash",
      }),
    ).toBe("current_composer")
    expect(missionModelNoteKey("current_composer")).toBe("mission_board.create.composer_model_note")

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
    expect(missionModelNoteKey("remembered_selection")).toBe("mission_board.create.remembered_model_note")

    expect(
      resolveMissionModelSource({
        useComposer: false,
        hasActiveSessionInDirectory: false,
        composerModel: "",
        lastSelectedModel: "",
      }),
    ).toBe("project_config")
    expect(missionModelNoteKey("project_config")).toBe("mission_board.create.project_model_note")
  })

  test("V-05: resolvePendingMissionDraftReceipt updates receipt title and metadata from refreshed board records", () => {
    const receipt = {
      sessionID: "ses_draft_1",
      directory: "/work/repo-one",
      productPillar: "work" as const,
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
          pinned: false,
          interruptible: false,
          outcome: null,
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
          pendingPrompt: null,
          boardLane: "running",
          created: 1,
          updated: 3,
          pinned: false,
          interruptible: true,
          outcome: null,
          taskStats: { total: 1, running: 1, inactive: 0 },
          pendingInteractions: 0,
          tasks: [],
        },
      ],
    })
    expect(dispatched).toBeNull()
  })

  test("V-06: searchHistoryAccessibleLabel gives each search mode combination a distinct localized accessible name", () => {
    const tEn = makeTranslator(enUS)
    const tZh = makeTranslator(zhCN)
    const literal = { pattern: "AtlasKey", caseSensitive: false, wholeWord: false, regex: false }
    const caseOnly = { pattern: "AtlasKey", caseSensitive: true, wholeWord: false, regex: false }
    const caseAndWord = { pattern: "AtlasKey", caseSensitive: true, wholeWord: true, regex: false }
    const allThree = { pattern: "Atlas(K|X)ey", caseSensitive: true, wholeWord: true, regex: true }

    expect(searchHistoryModeLabelKeys(allThree)).toEqual([
      "workspace_search.case_sensitive",
      "workspace_search.whole_word",
      "workspace_search.use_regex",
    ])
    expect(searchHistoryAccessibleLabel(literal, tEn)).toBe("AtlasKey")
    expect(searchHistoryAccessibleLabel(caseOnly, tEn)).toBe("AtlasKey (Match case)")
    expect(searchHistoryAccessibleLabel(caseAndWord, tEn)).toBe("AtlasKey (Match case, Match whole word)")
    expect(searchHistoryAccessibleLabel(allThree, tEn)).toBe(
      "Atlas(K|X)ey (Match case, Match whole word, Use regular expression)",
    )
    expect(searchHistoryAccessibleLabel(caseAndWord, tZh)).toBe("AtlasKey（区分大小写、全词匹配）")
    expect(searchHistoryAccessibleLabel(allThree, tZh)).toBe(
      "Atlas(K|X)ey（区分大小写、全词匹配、使用正则表达式）",
    )
  })

  test("V-07: resolveChannelEditReturnTarget re-resolves replacement edit button by channel ID after catalog refresh", () => {
    const detachedTrigger = { isConnected: false } as unknown as HTMLButtonElement
    const connectedTrigger = { isConnected: true } as unknown as HTMLButtonElement
    const slackButton = { isConnected: true, dataset: { channelId: "slack" } } as unknown as HTMLButtonElement
    const telegramButton = { isConnected: true, dataset: { channelId: "telegram" } } as unknown as HTMLButtonElement
    const heading = { isConnected: true } as unknown as HTMLElement
    const listRoot = {
      querySelectorAll: () => [slackButton, telegramButton],
    } as unknown as ParentNode

    expect(
      resolveChannelEditReturnTarget({
        trigger: connectedTrigger,
        channelID: "telegram",
        listRoot,
        fallback: heading,
      }),
    ).toBe(connectedTrigger)

    expect(
      resolveChannelEditReturnTarget({
        trigger: detachedTrigger,
        channelID: "telegram",
        listRoot,
        fallback: heading,
      }),
    ).toBe(telegramButton)

    expect(
      resolveChannelEditReturnTarget({
        trigger: detachedTrigger,
        channelID: "removed-channel",
        listRoot,
        fallback: heading,
      }),
    ).toBe(heading)
  })
})
