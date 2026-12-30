import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { formatGoalHudBudgetProgress as goalHudBudgetText } from "../src/utils/continuous-goal-presentation"
import { hasBlockingModalLayer } from "../src/utils/top-layer"

describe("Round 29 Slice CR pure-logic contracts", () => {
  test("CR-05: goalHudBudgetText uses singular/plural English forms and localized Chinese labels", async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)

    await setLocale("en-US")
    expect(goalHudBudgetText({ kind: "turns", used: 0, limit: 1 })).toBe("0/1 turn")
    expect(goalHudBudgetText({ kind: "turns", used: 1, limit: 1 })).toBe("1/1 turn")
    expect(goalHudBudgetText({ kind: "turns", used: 1, limit: 3 })).toBe("1/3 turns")
    expect(goalHudBudgetText({ kind: "tokens", used: 1, limit: 1 })).toBe("1/1 token")
    expect(goalHudBudgetText({ kind: "tokens", used: 500, limit: 2000 })).toBe("500/2K tokens")

    await setLocale("zh-CN")
    expect(goalHudBudgetText({ kind: "turns", used: 0, limit: 1 })).toBe("0/1 轮")
    expect(goalHudBudgetText({ kind: "turns", used: 1, limit: 1 })).toBe("1/1 轮")
    expect(goalHudBudgetText({ kind: "turns", used: 2, limit: 5 })).toBe("2/5 轮")
  })

  test("CR-04: hasBlockingModalLayer treats visible Univer popup/rect-popup and Radix menu poppers as blocking modal layers", () => {
    const popupEl = {
      contains: () => false,
      closest: () => null,
    } as unknown as Element

    const docWithUniverContextPopup = {
      body: { style: { pointerEvents: "" } },
      querySelector: (selector: string) =>
        selector.includes("section.univer-popup:is(.univer-popup-enter, .univer-popup-enter-active, .univer-popup-enter-done)") &&
        selector.includes('[data-u-comp="rect-popup"]:not(.univer-hidden)')
          ? popupEl
          : null,
      querySelectorAll: (selector: string) =>
        selector.includes("section.univer-popup:is(.univer-popup-enter, .univer-popup-enter-active, .univer-popup-enter-done)") &&
        selector.includes('[data-u-comp="rect-popup"]:not(.univer-hidden)')
          ? [popupEl]
          : [],
    } as unknown as Document

    const workspaceEl = {
      closest: () => null,
    } as unknown as Element

    expect(hasBlockingModalLayer(docWithUniverContextPopup, workspaceEl)).toBe(true)

    const docClear = {
      body: { style: { pointerEvents: "" } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document
    expect(hasBlockingModalLayer(docClear, workspaceEl)).toBe(false)
  })
})
