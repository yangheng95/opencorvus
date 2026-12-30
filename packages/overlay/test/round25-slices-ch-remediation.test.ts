import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"

function makeTranslator(dict: Record<string, unknown>) {
  return ((key: string, params?: Record<string, string | number>) => {
    const raw = dict[key]
    let text = typeof raw === "string" ? raw : key
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v))
      }
    }
    return text
  }) as Parameters<typeof formatSessionRewindPreviewMessage>[1]
}

describe("Round 25 — Overlay pure-logic remediation (CG-01 preview & CH-07 copy)", () => {
  test("CG-01 UI preview: all-skipped conflict preview shows fork guidance and skipped marker instead of restore promise", () => {
    const enMsg = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 2,
        patchCount: 0,
        checkpointCount: 1,
        affectedFiles: ["crlf.txt"],
        affectedFileOperations: [],
        skippedFiles: ["crlf.txt"],
        completeness: "partial",
        evictedCount: 0,
        uncheckpointedFiles: [],
      },
      makeTranslator(enUS),
    )
    expect(enMsg).toContain("no checkpointed file edits to revert automatically")
    expect(enMsg).toContain("• crlf.txt (Skipped)")
    expect(enMsg).toContain("Checkpoint coverage is partial")

    const zhMsg = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 2,
        patchCount: 0,
        checkpointCount: 1,
        affectedFiles: ["crlf.txt"],
        affectedFileOperations: [],
        skippedFiles: ["crlf.txt"],
        completeness: "partial",
        evictedCount: 0,
        uncheckpointedFiles: [],
      },
      makeTranslator(zhCN),
    )
    expect(zhMsg).toContain("没有可自动恢复的已检查点文件修改")
    expect(zhMsg).toContain("• crlf.txt (已跳过)")
  })

  test("CG-01 UI preview: mixed preview counts only restorable files and separates skipped files", () => {
    const enMsg = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 2,
        patchCount: 0,
        checkpointCount: 2,
        affectedFiles: ["clean.txt", "conflict.txt"],
        affectedFileOperations: [{ path: "clean.txt", operation: "restore" }],
        skippedFiles: ["conflict.txt"],
        completeness: "partial",
        evictedCount: 0,
        uncheckpointedFiles: [],
      },
      makeTranslator(enUS),
    )
    expect(enMsg).toContain("will restore 1 workspace file:")
    expect(enMsg).toContain("• clean.txt")
    expect(enMsg).toContain("• conflict.txt (Skipped)")
    expect(enMsg).toContain("Checkpoint coverage is partial")
  })

  test("CH-07 i18n parity: chat.artifacts.render_failed uses neutral wording in both en-US and zh-CN", () => {
    expect(enUS["chat.artifacts.render_failed"]).toBe("Unable to display this content")
    expect(zhCN["chat.artifacts.render_failed"]).toBe("无法显示此内容")
  })
})
