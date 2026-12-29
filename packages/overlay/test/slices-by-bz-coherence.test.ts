import { describe, expect, test } from "bun:test"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"
import { rsiDockReturnFocusSelectors } from "../src/services/rsi-dock-control"
import { setLocale } from "../src/utils/i18n"

describe("Round 21 Slices BY & BZ pure-logic coherence contracts", () => {
  test("BY-01 horizontal parity: Overlay rewind preview discloses observed uncheckpointed file paths", async () => {
    await setLocale("en-US")
    const enMsg = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 1,
      checkpointCount: 1,
      affectedFiles: ["by-multi.md"],
      completeness: "partial",
      evictedCount: 0,
      uncheckpointedFiles: ["shell-by.txt", "nested/extra.log"],
    })
    expect(enMsg).toContain("Observed uncheckpointed paths")
    expect(enMsg).toContain("• shell-by.txt")
    expect(enMsg).toContain("• nested/extra.log")

    await setLocale("zh-CN")
    const zhMsg = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 0,
      affectedFiles: [],
      completeness: "partial",
      evictedCount: 2,
      uncheckpointedFiles: ["shell-by.txt"],
    })
    expect(zhMsg).toContain("观测到未检查点路径")
    expect(zhMsg).toContain("• shell-by.txt")
    await setLocale("en-US")
  })

  test("BZ-05: RSI dock focus return prioritizes the originating opener", () => {
    expect(rsiDockReturnFocusSelectors("sidebar")).toEqual([
      '[data-ui="work-ledger-rsi"]',
      '[data-ui="chat-header-rsi-dock-toggle"]',
    ])
    expect(rsiDockReturnFocusSelectors("header")).toEqual([
      '[data-ui="chat-header-rsi-dock-toggle"]',
      '[data-ui="work-ledger-rsi"]',
    ])
  })
})
