import { describe, expect, test } from "bun:test"
import en from "../src/i18n/en-US.json"
import zh from "../src/i18n/zh-CN.json"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"
import { formatMailboxToolbarSummary, mailboxPresentation } from "../src/utils/mailbox-presentation"
import { parseProviderHttpErrorMessage } from "../src/utils/assistant-error-display"
import { customProviderDisplayStatus, providerPolicyExclusion } from "../src/components/settings/providers/model"
import { allowProviderInConfig } from "../src/components/settings/providers/config-edits"

function makeTranslator(catalog: Record<string, unknown>) {
  return (key: string, vars?: Record<string, string | number>) => {
    const raw = String(catalog[key] ?? key)
    if (!vars) return raw
    return raw.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ""))
  }
}

describe("Round 26 Slice CJ pure-logic remediation contracts", () => {
  const tEn = makeTranslator(en as Record<string, unknown>)
  const tZh = makeTranslator(zh as Record<string, unknown>)

  test("CJ-02: rewind preview explains external file changes without blaming missing backups", () => {
    const mixed = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 3,
        patchCount: 0,
        checkpointCount: 2,
        affectedFiles: ["dock-d.md"],
        affectedFileOperations: [{ path: "dock-d.md", operation: "delete" }],
        skippedFiles: ["dock-c.md"],
        skippedFileDetails: [{ path: "dock-c.md", reason: "external_change" }],
        completeness: "partial",
        coverageIncomplete: false,
        evictedCount: 0,
      },
      tEn as never,
    )
    expect(mixed).toContain("• dock-d.md (Delete)")
    expect(mixed).toContain("• dock-c.md (Skipped — changed externally)")
    expect(mixed).toContain("Externally changed files will be left intact on disk while the remaining listed files are restored.")

    const forkOnlyZh = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 3,
        patchCount: 0,
        checkpointCount: 2,
        affectedFiles: [],
        skippedFiles: ["dock-c.md", "dock-d.md"],
        skippedFileDetails: [
          { path: "dock-c.md", reason: "external_change" },
          { path: "dock-d.md", reason: "external_change" },
        ],
        completeness: "partial",
        coverageIncomplete: false,
        evictedCount: 0,
      },
      tZh as never,
    )
    expect(forkOnlyZh).toContain("所有已检查点文件均已在外部被修改")
    expect(forkOnlyZh).toContain("• dock-c.md (已跳过 — 外部已修改)")
    expect(forkOnlyZh).toContain("创建分支仅会从此检查点开启新对话，不会修改工作区文件。")

    const realBackupGap = formatSessionRewindPreviewMessage(
      {
        messagesAfterTarget: 2,
        patchCount: 0,
        checkpointCount: 1,
        affectedFiles: [],
        skippedFiles: ["large.bin"],
        skippedFileDetails: [{ path: "large.bin", reason: "backup_incomplete" }],
        completeness: "partial",
        coverageIncomplete: true,
        evictedCount: 0,
      },
      tEn as never,
    )
    expect(realBackupGap).toContain("• large.bin (Skipped — backup incomplete)")
    expect(realBackupGap).toContain("Checkpoint coverage is partial")
    expect(realBackupGap).toContain("Forking creates a new conversation branch at this checkpoint without modifying workspace files.")
  })

  test("CJ-03: mailbox toolbar summary distinguishes active inbox unread, archived count, and selection count", () => {
    expect(
      formatMailboxToolbarSummary({
        view: "archived",
        selectedCount: 0,
        unreadCount: 7,
        archivedCount: 1,
        formatCount: String,
        translate: tEn,
      }),
    ).toBe("1 archived")

    expect(
      formatMailboxToolbarSummary({
        view: "active",
        selectedCount: 0,
        unreadCount: 7,
        archivedCount: 1,
        formatCount: String,
        translate: tZh,
      }),
    ).toBe("收件箱 · 7 条未读")

    expect(
      formatMailboxToolbarSummary({
        view: "archived",
        selectedCount: 2,
        unreadCount: 7,
        archivedCount: 5,
        formatCount: String,
        translate: tEn,
      }),
    ).toBe("2 selected")
  })

  test("CJ-04: provider policy exclusion detects allowlist and denylist and explicit allow updates config cleanly", () => {
    const allowlistExclusion = providerPolicyExclusion("cjlab", { enabled_providers: ["cj"] })
    expect(allowlistExclusion).toEqual({ kind: "allowlist", allowedProviders: ["cj"] })
    expect(providerPolicyExclusion("cj", { enabled_providers: ["cj"] })).toBeNull()
    expect(providerPolicyExclusion("cjlab", { disabled_providers: ["cjlab"] })).toEqual({ kind: "disabled_list" })

    const status = customProviderDisplayStatus(
      { tone: "warn", label: "API key status unavailable", detail: "API key status unavailable" },
      undefined,
      allowlistExclusion,
      tEn as never,
    )
    expect(status).toEqual({ tone: "neutral", label: "Disabled" })

    const cfg: { enabled_providers?: string[]; disabled_providers?: string[] } = {
      enabled_providers: ["cj"],
      disabled_providers: ["cjlab"],
    }
    allowProviderInConfig(cfg, "cjlab", ["cj"])
    expect(cfg.enabled_providers).toEqual(["cj", "cjlab"])
    expect(cfg.disabled_providers).toBeUndefined()
  })

  test("CJ-07: session.error mailbox items localize provider HTTP status wrapper while keeping verbatim details", () => {
    const parsed = parseProviderHttpErrorMessage("Provider cj returned HTTP 500: CJ upstream unavailable · 临时维护")
    expect(parsed).toEqual({
      provider: "cj",
      status: "500",
      detail: "CJ upstream unavailable · 临时维护",
    })

    const presentation = mailboxPresentation({
      eventType: "session.error",
      sourceAgentID: "session.bridge",
      taskTitle: "Recover cargo plan",
      body: "Provider cj returned HTTP 500: CJ upstream unavailable · 临时维护",
    })
    expect(presentation.kind).toBe("system")
    if (presentation.kind === "system") {
      expect(presentation.summary).toEqual({
        key: "card.provider_http_error",
        vars: { provider: "cj", status: "500" },
      })
      expect(tZh(presentation.summary!.key, presentation.summary!.vars)).toBe("模型提供商 cj 返回 HTTP 500。")
      expect(presentation.detail).toBe("Provider cj returned HTTP 500: CJ upstream unavailable · 临时维护")
    }
  })
})
