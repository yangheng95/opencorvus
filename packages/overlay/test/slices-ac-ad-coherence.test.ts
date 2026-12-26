import { afterEach, describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"

afterEach(async () => {
  await setLocale("en-US")
})
import { parseComposerCommand } from "../src/utils/composer-command"
import {
  applyComposerSlashOption,
  buildComposerSlashOptions,
  classifyComposerCommandError,
  filterComposerSlashOptions,
  findComposerSlashQuery,
  formatComposerCommandError,
} from "../src/services/composer-command"
import { ApiError } from "../src/services/api"
import { formatLocalizedSessionTitle, isPendingDefaultConversationTitle } from "../src/utils/session-title"
import { workLedgerConversationTitle } from "../src/services/work-ledger"
import { assistantFailureDisplay } from "../src/utils/assistant-error-display"
import { toolFailurePresentation } from "../src/utils/tool.failure"

describe("Slices AC-AD Overlay pure-logic coherence contracts", () => {
  test("AD-01 & AD-02: slash command parsing, query detection, filtering, insertion, and bilingual error formatting", async () => {
    expect(parseComposerCommand("/deploy-check staging")).toEqual({
      kind: "slash",
      name: "deploy-check",
      arguments: "staging",
      text: "/deploy-check staging",
    })
    expect(parseComposerCommand("/nested/local a b")).toEqual({
      kind: "slash",
      name: "nested/local",
      arguments: "a b",
      text: "/nested/local a b",
    })
    expect(parseComposerCommand("/aclab:greet world")).toEqual({
      kind: "slash",
      name: "aclab:greet",
      arguments: "world",
      text: "/aclab:greet world",
    })
    expect(parseComposerCommand("/side quick question")).toEqual({
      kind: "side",
      text: "quick question",
    })
    expect(parseComposerCommand("// comment line")).toEqual({
      kind: "message",
      text: "// comment line",
    })

    const query = findComposerSlashQuery("/dep", 4)
    expect(query).toEqual({ start: 0, end: 4, query: "dep" })
    expect(findComposerSlashQuery("/deploy-check staging", 21)).toBeNull()
    expect(findComposerSlashQuery("hello /dep", 10)).toBeNull()
    expect(findComposerSlashQuery("//dep", 5)).toBeNull()

    const options = buildComposerSlashOptions({
      local: [
        { name: "side", description: "Ask in side chat" },
        { name: "fork", description: "Fork conversation" },
      ],
      server: [
        { name: "deploy-check", description: "Run deploy verification", hints: ["$ARGUMENTS"] },
        { name: "greet", description: "Greet user", hints: ["$1", "$2"] },
        { name: "aclab:prompt", description: "MCP prompt", hints: ["$1"], arguments: [{ name: "who", required: true }] },
      ],
    })
    const filtered = filterComposerSlashOptions("dep", options)
    expect(filtered.map((item) => item.name)).toEqual(["deploy-check"])
    expect(filtered[0]!.argumentHint).toBe("$ARGUMENTS")

    const inserted = applyComposerSlashOption("/dep", query!, filtered[0]!)
    expect(inserted).toEqual({ text: "/deploy-check ", caret: 14 })

    await setLocale("zh-CN")
    const notFound = classifyComposerCommandError(
      "nonexistent",
      new ApiError(404, "/session/ses_1/command", { name: "NotFoundError", data: { message: "Command not found: nonexistent" } }, {}, "POST"),
    )
    expect(notFound.code).toBe("not_found")
    expect(formatComposerCommandError(notFound)).toContain("/nonexistent")
    expect(formatComposerCommandError(notFound)).toContain("未找到命令")

    const emptyExpansion = classifyComposerCommandError(
      "echo-only",
      new ApiError(
        400,
        "/session/ses_1/command",
        { name: "CommandArgumentsError", data: { command: "echo-only", reason: "invalid", message: 'Command "echo-only" expanded to empty content.' } },
        {},
        "POST",
      ),
    )
    expect(emptyExpansion.code).toBe("invalid")
    expect(formatComposerCommandError(emptyExpansion)).toContain("展开后内容为空")

    await setLocale("en-US")
    expect(formatComposerCommandError(notFound)).toContain("Command /nonexistent was not found")
    expect(formatComposerCommandError(emptyExpansion)).toContain("expanded to empty content")
  })

  test("AD-03: pending default Work/Chat titles localize while user-renamed titles are preserved", async () => {
    await setLocale("zh-CN")
    const pendingWork = {
      id: "ses_work_1",
      title: "Work",
      experience: "work" as const,
      created: 1000,
      updated: 1000,
    }
    const pendingCode = {
      id: "ses_code_1",
      title: "Chat",
      experience: "chat" as const,
      created: 2000,
      updated: 2000,
    }
    const userNamedWork = {
      id: "ses_work_2",
      title: "Work",
      experience: "work" as const,
      created: 1000,
      updated: 2500,
      lastSettledAt: 2500,
    }
    expect(isPendingDefaultConversationTitle(pendingWork)).toBe(true)
    expect(isPendingDefaultConversationTitle(pendingCode)).toBe(true)
    expect(isPendingDefaultConversationTitle(userNamedWork)).toBe(false)
    expect(workLedgerConversationTitle(pendingWork)).toBe("通用")
    expect(workLedgerConversationTitle(pendingCode)).toBe("编程")
    expect(workLedgerConversationTitle(userNamedWork)).toBe("Work")

    await setLocale("en-US")
    expect(formatLocalizedSessionTitle("Work", { experience: "work", pendingDefaultTitle: true })).toBe("Work")
    expect(formatLocalizedSessionTitle("Chat", { experience: "chat", pendingDefaultTitle: true })).toBe("Code")
  })

  test("AD-04: assistantFailureDisplay localizes provider HTTP wrapper while preserving provider detail", async () => {
    const raw = "Provider ad-local returned HTTP 400: Audit provider rejected this request."
    const details = JSON.stringify({
      name: "APIError",
      data: { message: raw, statusCode: 400, isRetryable: false },
    })

    await setLocale("zh-CN")
    expect(assistantFailureDisplay(raw, details).reason).toBe(
      "模型提供商 ad-local 返回 HTTP 400：Audit provider rejected this request.",
    )

    await setLocale("en-US")
    expect(assistantFailureDisplay(raw, details).reason).toBe(raw)
  })

  test("AD-06: toolFailurePresentation localizes WorktreeNotGitError cleanly without exposing raw endpoint text", async () => {
    const failure = {
      kind: "tool-execution",
      name: "WorktreeNotGitError",
      message: "Directory is not a Git repository (C:\\scratch\\proj). Initialize Git for this project or select a Git repository before creating a task.",
      originSite: "panel_create_task",
      classification: "tool-execution",
    }

    await setLocale("zh-CN")
    const zh = toolFailurePresentation(failure)
    expect(zh.headline).toBe("需要 Git 仓库")
    expect(zh.message).toContain("初始化 Git")
    expect(zh.diagnostic).toContain("C:\\scratch\\proj")

    await setLocale("en-US")
    const en = toolFailurePresentation(failure)
    expect(en.headline).toBe("Git repository required")
    expect(en.message).toContain("Initialize Git")
  })
})
