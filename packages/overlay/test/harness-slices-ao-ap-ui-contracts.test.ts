import { describe, expect, test } from "bun:test"
import {
  formatRsiChangedAssetsSummary,
  formatRsiOutcomeNotes,
  parseRsiChangedAssets,
} from "../src/components/settings/rsi-presentation"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { formatDocumentFindCount } from "../src/utils/document-find"
import { setLocale, setLocaleData } from "../src/utils/i18n"

const zhDict: Record<string, string> = {
  "rsi.module.meta": "策略与元配置",
  "rsi.module.prompt": "提示词",
  "rsi.assets.action_added": "新增",
  "rsi.assets.action_modified": "修改",
  "rsi.assets.action_deleted": "删除",
}

const enDict: Record<string, string> = {
  "rsi.module.meta": "Policy & Meta",
  "rsi.module.prompt": "Prompts",
  "rsi.assets.action_added": "added",
  "rsi.assets.action_modified": "modified",
  "rsi.assets.action_deleted": "deleted",
}

describe("Slices AO-AP Overlay pure-logic remediation contracts (AP-07, AP-08)", () => {
  test("AP-07: formatRsiOutcomeNotes localizes generated asset actions, deduplicates repeated title, and preserves explicit notes and file keys", () => {
    const assets = parseRsiChangedAssets([
      { kind: "meta", key: "meta/policy.json", action: "added", bytesDelta: 20 },
      { kind: "invalid", key: "skip.txt", action: "added" },
    ])
    expect(assets).toEqual([{ kind: "meta", key: "meta/policy.json", action: "added" }])
    expect(formatRsiChangedAssetsSummary(assets, (k) => zhDict[k] ?? k)).toBe("[策略与元配置] 新增 meta/policy.json")
    expect(formatRsiChangedAssetsSummary(assets, (k) => enDict[k] ?? k)).toBe("[Policy & Meta] added meta/policy.json")

    // System-generated outcome with hypothesis === title omits duplicated title and localizes module/action
    const zhGenerated = formatRsiOutcomeNotes(
      {
        title: "Refine meta/policy.json",
        hypothesis: "Refine meta/policy.json",
        versionNotes: "Refine meta/policy.json\n[meta] added meta/policy.json",
        notesSource: "generated",
        changedAssets: assets,
      },
      (k) => zhDict[k] ?? k,
    )
    expect(zhGenerated).toBe("[策略与元配置] 新增 meta/policy.json")

    // Legacy persisted outcome without notesSource matches deterministic generated form
    const zhLegacy = formatRsiOutcomeNotes(
      {
        title: "Refine meta/policy.json",
        versionNotes: "Refine meta/policy.json\n[meta] added meta/policy.json",
        changedAssets: assets,
      },
      (k) => zhDict[k] ?? k,
    )
    expect(zhLegacy).toBe("[策略与元配置] 新增 meta/policy.json")

    // Distinct hypothesis is preserved above localized asset summary
    const zhWithHypothesis = formatRsiOutcomeNotes(
      {
        title: "Refine meta/policy.json",
        hypothesis: "Tighten budget cooldown for project runs",
        versionNotes: "Tighten budget cooldown for project runs\n[meta] added meta/policy.json",
        notesSource: "generated",
        changedAssets: assets,
      },
      (k) => zhDict[k] ?? k,
    )
    expect(zhWithHypothesis).toBe("Tighten budget cooldown for project runs\n[策略与元配置] 新增 meta/policy.json")

    // Explicitly authored notes are preserved verbatim
    const explicit = formatRsiOutcomeNotes(
      {
        title: "Refine meta/policy.json",
        versionNotes: "Operator note: bumped formatting for review.",
        notesSource: "explicit",
        changedAssets: assets,
      },
      (k) => zhDict[k] ?? k,
    )
    expect(explicit).toBe("Operator note: bumped formatting for review.")
  })

  test("AP-08: formatDocumentFindCount selects singular vs plural in en-US and localized count in zh-CN", async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    await setLocale("en-US")
    expect(formatDocumentFindCount(1, 1)).toBe("1 of 1 match")
    expect(formatDocumentFindCount(2, 5)).toBe("2 of 5 matches")

    await setLocale("zh-CN")
    expect(formatDocumentFindCount(1, 1)).toBe("第 1 项，共 1 项")
    expect(formatDocumentFindCount(3, 4)).toBe("第 3 项，共 4 项")
  })
})
