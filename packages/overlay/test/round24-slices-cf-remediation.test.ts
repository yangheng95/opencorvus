import { beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocaleData } from "../src/utils/i18n"
import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import {
  clearTerminalTabActiveCommands,
  clearTerminalTabState,
  setTerminalPaneActiveCommand,
  setTerminalTabState,
  terminalCommandSnapshot,
} from "../src/services/pty"
import {
  confirmRunningTerminalClose,
  hasRunningTerminalConfirmTarget,
} from "../src/services/terminal-close-confirm"
import { dialogStore } from "../src/store/dialog"

describe("Round 24 Slice CF overlay pure-logic contracts", () => {
  beforeAll(() => {
    setLocaleData("en-US", enUS as Record<string, unknown>)
  })
  test("CF-01: git_review.file_changed uses operation-neutral EN/ZH copy applicable to Stage, Unstage, Resolve, Commit, and Discard", () => {
    expect(enUS["git_review.file_changed"]).toBe("The file or Git index changed. Review the updated diff and try again.")
    expect(zhCN["git_review.file_changed"]).toBe("文件或 Git 索引已更改。请重新查看差异后再重试。")
  })

  test("CF-07: composer @ mention title and empty state explicitly name Skill, Mission Skill, and Expert Squad scope in EN & ZH", () => {
    expect(enUS["chat.mention.title"]).toContain("{{missionSkill}}")
    expect(enUS["chat.mention.title"]).toContain("Skill")
    expect(enUS["chat.mention.title"]).toContain("Expert Squad")
    expect(enUS["chat.mention.empty"]).toContain("{{missionSkill}}")
    expect(enUS["chat.mention.empty"]).toContain("Quick Open")

    expect(zhCN["chat.mention.title"]).toContain("{{missionSkill}}")
    expect(zhCN["chat.mention.title"]).toContain("技能")
    expect(zhCN["chat.mention.title"]).toContain("专家团")
    expect(zhCN["chat.mention.empty"]).toContain("{{missionSkill}}")
    expect(zhCN["chat.mention.empty"]).toContain("快速打开")
  })

  test("CF-02: confirmRunningTerminalClose reactively dismisses and returns 'settled' once the active command finishes or exits", async () => {
    const tabID = "tab-cf02-settled"
    try {
      setTerminalTabState(tabID, {
        ptyID: "pty-cf02-1",
        status: "running",
        title: "PowerShell",
      })
      setTerminalPaneActiveCommand(tabID, 0, "Start-Sleep -Seconds 3", "blk-1")
      const snapshot = terminalCommandSnapshot(tabID, 0)
      expect(snapshot.map((item) => item.command)).toEqual(["Start-Sleep -Seconds 3"])
      expect(
        hasRunningTerminalConfirmTarget([
          { tabID, paneIndex: 0, title: "PowerShell", ptyID: "pty-cf02-1", commands: snapshot },
        ]),
      ).toBe(true)

      const pending = confirmRunningTerminalClose({
        targets: [{ tabID, paneIndex: 0, title: "PowerShell", ptyID: "pty-cf02-1", commands: snapshot }],
        isCurrent: () => true,
      })

      // Give the dialog transition a tick to open, then finish the command.
      await Bun.sleep(20)
      setTerminalPaneActiveCommand(tabID, 0, undefined)

      const outcome = await pending
      expect(outcome).toBe("settled")
      expect(dialogStore.app.open).toBe(false)
    } finally {
      clearTerminalTabActiveCommands(tabID)
      clearTerminalTabState(tabID)
    }
  })

  test("CF-02: confirmRunningTerminalClose reactively dismisses when the terminal tab transitions to exited", async () => {
    const tabID = "tab-cf02-exited"
    try {
      setTerminalTabState(tabID, {
        ptyID: "pty-cf02-2",
        status: "running",
        title: "PowerShell",
      })
      setTerminalPaneActiveCommand(tabID, 0, "exit", "blk-2")
      const snapshot = terminalCommandSnapshot(tabID)

      const pending = confirmRunningTerminalClose({
        targets: [{ tabID, title: "PowerShell", ptyID: "pty-cf02-2", commands: snapshot }],
        isCurrent: () => true,
      })

      await Bun.sleep(20)
      setTerminalTabState(tabID, {
        ptyID: "pty-cf02-2",
        status: "exited",
        title: "PowerShell",
        exitCode: 0,
      })

      const outcome = await pending
      expect(outcome).toBe("settled")
      expect(dialogStore.app.open).toBe(false)
    } finally {
      clearTerminalTabActiveCommands(tabID)
      clearTerminalTabState(tabID)
    }
  })

  test("CF-03: shared markdownPreviewText cleanly strips GFM tables, fenced code blocks, and LaTeX math delimiters", () => {
    const raw = [
      "| Region | Revenue |",
      "| --- | --- |",
      "| APAC | $12M |",
      "",
      "$$E = mc^2$$",
      "",
      "```ts",
      "const ok = true",
      "```",
    ].join("\n")

    const preview = markdownPreviewText(raw)
    expect(preview).toContain("Region · Revenue")
    expect(preview).toContain("APAC · $12M")
    expect(preview).toContain("E = mc^2")
    expect(preview).toContain("const ok = true")
    expect(preview).toMatch(/^Region · Revenue/)
  })
})
