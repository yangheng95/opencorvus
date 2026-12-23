import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { matchesSearchTerms, normalizeSearchText } from "../src/services/text-search"
import { CONFIG_SECTIONS, configSectionSearchText } from "../src/store/dialog"

function matchSectionIDs(query: string, messages: Record<string, unknown>): string[] {
  const normalized = normalizeSearchText(query)
  const translate = (key: string) => {
    const value = messages[key]
    return typeof value === "string" ? value : key
  }
  return CONFIG_SECTIONS.filter((section) =>
    matchesSearchTerms(normalized, [configSectionSearchText(section, translate)]),
  ).map((section) => section.id)
}

describe("Settings section search index", () => {
  test("discovers model-bearing settings pages in English and Chinese", () => {
    const enMatches = matchSectionIDs("model", enUS)
    expect(enMatches).toContain("providers")
    expect(enMatches).toContain("network")
    expect(enMatches).toContain("usage")
    expect(enMatches).toContain("code")
    expect(enMatches).toContain("work")

    const zhMatches = matchSectionIDs("模型", zhCN)
    expect(zhMatches).toContain("providers")
    expect(zhMatches).toContain("network")
    expect(zhMatches).toContain("usage")
  })

  test("discovers channel, memory, expert squad, archive, usage, and about pages by domain terms", () => {
    expect(matchSectionIDs("slack", enUS)).toContain("channel")
    expect(matchSectionIDs("飞书", zhCN)).toContain("channel")
    expect(matchSectionIDs("preferences", enUS)).toContain("memory")
    expect(matchSectionIDs("词元", zhCN)).toContain("usage")
    expect(matchSectionIDs("squad", zhCN)).toContain("expert-squad-install")
    expect(matchSectionIDs("squad", zhCN)).toContain("expert-squad")
    expect(matchSectionIDs("restore", enUS)).toContain("archive")
    expect(matchSectionIDs("shortcuts", enUS)).toContain("about")
    expect(matchSectionIDs("approvals", enUS)).toContain("general")
  })
})
