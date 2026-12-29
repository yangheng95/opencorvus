import { describe, expect, test } from "bun:test"
import { getLocale, setLocale } from "../src/utils/i18n"
import {
  formatGoalContextForChat,
  formatRequirementContextForChat,
} from "../src/services/right-dock-chat-bridge"

describe("Task scope chat formatting", () => {
  test("formats a requirement with its board index and trimmed description", async () => {
    await setLocale("en-US")
    expect(
      formatRequirementContextForChat({ index: 2, description: "  Support ignoring whitespace in diffs  " }),
    ).toBe("Requirement [REQ 02]: Support ignoring whitespace in diffs")
  })

  test("keeps the slice title, objective and criteria on separate lines", async () => {
    await setLocale("en-US")
    expect(
      formatGoalContextForChat({
        label: "G1",
        title: "Ship Phase 5",
        objective: "Preserve the original layout",
        acceptanceSummary: "Keep the title visible\nWrap the body text",
      }),
    ).toBe(
      "Goal [G1] Ship Phase 5\nObjective: Preserve the original layout\nAcceptance: Keep the title visible\nWrap the body text",
    )
    expect(formatGoalContextForChat({ title: "  Ship Phase 5  " })).toBe("Goal Ship Phase 5")
  })

  test("localizes the chat headers and preserves revision labels and quoted content", async () => {
    const locale = getLocale()
    try {
      await setLocale("zh-CN")
      expect(formatRequirementContextForChat({ index: 1, id: "REQ-12", description: "支持换行" })).toBe(
        "需求 [REQ 12]: 支持换行",
      )
      expect(
        formatGoalContextForChat({
          label: "#G2·3",
          title: "Export",
          objective: "导出文档",
          acceptanceSummary: "保留换行",
        }),
      ).toBe("目标 [#G2·3] Export\n目的: 导出文档\n验收标准: 保留换行")
    } finally {
      await setLocale(locale)
    }
  })
})
