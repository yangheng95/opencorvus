import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData, t } from "../src/utils/i18n"
import { hasScrollableContentBelow } from "../src/utils/scroll-overflow"
import {
  ExpertSquadInvalidArchiveError,
  formatExpertSquadImportError,
} from "../src/utils/expert-squad-import-error"
import { formatMailboxDetailPreview, mailboxPresentation } from "../src/utils/mailbox-presentation"

setLocaleData("en-US", enUS as Record<string, string>)
setLocaleData("zh-CN", zhCN as Record<string, string>)

describe("Slices AQ-AR Overlay pure-logic contracts (AR-02..AR-05, AR-07)", () => {
  test("AR-02: filtered provider discovery description preserves machine total alongside matched count in both locales", async () => {
    await setLocale("en-US")
    expect(t("discovery.settings.section_description", { count: "8" })).toBe("8 detected on this machine")
    expect(t("discovery.settings.section_description_filtered", { matched: "1", total: "8" })).toBe(
      "1 of 8 detected on this machine match your search",
    )

    await setLocale("zh-CN")
    expect(t("discovery.settings.section_description_filtered", { matched: "1", total: "8" })).toBe(
      "本机共检测到 8 项，当前匹配 1 项",
    )
  })

  test("AR-03 & AR-04: scroll overflow gate requires real remaining distance below the visible viewport", () => {
    expect(hasScrollableContentBelow({ scrollHeight: 567, scrollTop: 0, clientHeight: 567 })).toBe(false)
    expect(hasScrollableContentBelow({ scrollHeight: 812, scrollTop: 0, clientHeight: 812 })).toBe(false)
    expect(hasScrollableContentBelow({ scrollHeight: 820, scrollTop: 0, clientHeight: 812 })).toBe(false)
    expect(hasScrollableContentBelow({ scrollHeight: 916, scrollTop: 0, clientHeight: 321 })).toBe(true)
    expect(hasScrollableContentBelow({ scrollHeight: 916, scrollTop: 595, clientHeight: 321 })).toBe(false)
    expect(hasScrollableContentBelow({ scrollHeight: 916, scrollTop: 550, clientHeight: 321 })).toBe(true)
  })

  test("AR-05: typed empty squad archive error formats localized ZIP guidance with raw diagnostic details", async () => {
    const err = new ExpertSquadInvalidArchiveError('Archive "empty-review.zip" is empty (0 bytes)')
    await setLocale("zh-CN")
    expect(formatExpertSquadImportError(err)).toEqual({
      message: zhCN["expert_squad.error.invalid_zip"],
      details: 'Archive "empty-review.zip" is empty (0 bytes)',
    })

    await setLocale("en-US")
    expect(formatExpertSquadImportError(err)).toEqual({
      message: enUS["expert_squad.error.invalid_zip"],
      details: 'Archive "empty-review.zip" is empty (0 bytes)',
    })
  })

  test("AR-07: mailbox detail preview strips raw Markdown syntax while preserving code text and list structure", () => {
    const raw = [
      "**Verification result for `notes/samples.csv`**",
      "",
      "- **Data row count:** 60",
      "- **Calculation basis:**",
      "  - Header row: none; line 1 is already a data row (`item-1,color-1,20`).",
    ].join("\n")

    const preview = formatMailboxDetailPreview(raw)
    expect(preview).toContain("Verification result for notes/samples.csv")
    expect(preview).toContain("Data row count: 60")
    expect(preview).toContain("item-1,color-1,20")

    const presented = mailboxPresentation({
      eventType: "task.settled",
      sourceAgentID: "task-control",
      taskTitle: "Verify samples.csv",
      body: raw,
    })
    expect(presented.kind).toBe("system")
    if (presented.kind === "system") {
      expect(presented.detail).toBe(preview)
      expect(presented.body).toBe(raw)
    }
  })
})
