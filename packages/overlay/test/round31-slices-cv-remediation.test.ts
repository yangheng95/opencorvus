import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { webCardReasonMessageKey } from "../src/services/browser-preview"
import { shouldHandleConversationFindShortcut } from "../src/utils/conversation-find-scope"
import { formatPendingRetrySummary, localizeRetryReason } from "../src/utils/retry-status"
import { archivedWorkCopyKeys, resolveConversationWorkKind } from "../src/utils/work-item-copy"
import { setLocale, setLocaleData, t } from "../src/utils/i18n"

setLocaleData("en-US", enUS)
setLocaleData("zh-CN", zhCN)

describe("Round 31 Slice CV Overlay Remediation", () => {
  test("CV-01: webCardReasonMessageKey uses web-accurate self-origin guidance in webEmbedHostMode", async () => {
    expect(webCardReasonMessageKey("self-origin", true)).toBe("browser_preview.web.self_origin_web_body")
    expect(webCardReasonMessageKey("self-origin", false)).toBe("browser_preview.web.self_origin_body")
    expect(webCardReasonMessageKey("unreachable", true)).toBe("browser_preview.web.unreachable_body")
    expect(webCardReasonMessageKey("frame-options", true)).toBe("browser_preview.web.blocked_body")

    await setLocale("en-US")
    expect(t("browser_preview.web.self_origin_web_body")).toBe(
      "OpenCorvus does not preview its own server origin inside the in-app browser. Open it in a new browser tab instead.",
    )
    expect(t("browser_preview.address.use_external")).toBe("Open this address in a new tab instead.")

    await setLocale("zh-CN")
    expect(t("browser_preview.web.self_origin_web_body")).toBe(
      "为避免递归嵌入，OpenCorvus 不会在应用内浏览器中预览自身服务地址，请在新标签页中打开。",
    )
    expect(t("browser_preview.address.use_external")).toBe("请在新标签页中打开此地址。")
  })

  test("CV-02: shouldHandleConversationFindShortcut scopes Ctrl+F away from Right Dock, expanded artifact workspaces, Space, and Evolution", () => {
    const makeNode = (matchedSelectors: string[]) => ({
      closest(selector: string) {
        return matchedSelectors.some((item) => selector.includes(item)) ? this : null
      },
    })

    const conversationNode = makeNode([])
    const rightDockNode = makeNode([".right-dock"])
    const expandedArtifactNode = makeNode(["[data-artifact-workspace]:popover-open"])
    const spaceNode = makeNode(["#centerWorkbenchSpace"])
    const evolutionNode = makeNode(["#centerWorkbenchEvolution"])

    expect(shouldHandleConversationFindShortcut(conversationNode as unknown as EventTarget, conversationNode as unknown as Element)).toBe(true)
    expect(shouldHandleConversationFindShortcut(rightDockNode as unknown as EventTarget, conversationNode as unknown as Element)).toBe(false)
    expect(shouldHandleConversationFindShortcut(conversationNode as unknown as EventTarget, rightDockNode as unknown as Element)).toBe(false)
    expect(shouldHandleConversationFindShortcut(expandedArtifactNode as unknown as EventTarget, null)).toBe(false)
    expect(shouldHandleConversationFindShortcut(null, spaceNode as unknown as Element)).toBe(false)
    expect(shouldHandleConversationFindShortcut(null, evolutionNode as unknown as Element)).toBe(false)
  })

  test("CV-06: formatPendingRetrySummary localizes canonical host retry diagnostics in zh and en while retaining raw diagnostic title", async () => {
    const raw = "server_5xx: backoff 500ms; last heartbeat none"

    await setLocale("zh-CN")
    const zhReason = localizeRetryReason(raw)
    expect(zhReason).toEqual({
      display: "提供商服务器错误 (5xx)",
      diagnostic: raw,
    })
    const zhSummary = formatPendingRetrySummary({
      attempt: 1,
      next: 0,
      message: raw,
    })
    expect(zhSummary).toEqual({
      text: "等待重试 (#1) · 提供商服务器错误 (5xx)",
      title: raw,
    })

    await setLocale("en-US")
    const enSummary = formatPendingRetrySummary({
      attempt: 2,
      next: 0,
      message: "rate_limit: backoff 1200ms; last heartbeat 4s ago",
    })
    expect(enSummary).toEqual({
      text: "Waiting to retry (#2) · Rate limited by provider",
      title: "rate_limit: backoff 1200ms; last heartbeat 4s ago",
    })

    // Non-canonical custom provider text stays verbatim.
    expect(localizeRetryReason("Upstream quota exceeded for org-demo")).toEqual({
      display: "Upstream quota exceeded for org-demo",
      diagnostic: undefined,
    })
  })

  test("CV-07: archivedWorkCopyKeys distinguishes chat, task, and mission copy cleanly in en and zh", async () => {
    expect(resolveConversationWorkKind({ itemKind: "task" })).toBe("task")
    expect(resolveConversationWorkKind({ itemKind: undefined, selectedSource: { kind: "task" } })).toBe("task")
    expect(
      resolveConversationWorkKind({ itemKind: undefined, selectedSource: { kind: "session", sessionKind: "mission" } }),
    ).toBe("mission")
    expect(resolveConversationWorkKind({ itemKind: undefined, selectedSource: { kind: "session", sessionKind: "assistant" } })).toBe("chat")

    expect(archivedWorkCopyKeys("task")).toEqual({
      readonly: "work_ledger.archived_task_readonly",
      composer: "work_ledger.archived_task_readonly",
      restore: "work_ledger.restore_task",
      restoreError: "work_ledger.restore_task_error",
      restoreErrorHint: "work_ledger.restore_task_error_hint",
      selectionError: "work_ledger.selection_task_error",
    })
    expect(archivedWorkCopyKeys("mission").restore).toBe("work_ledger.restore_mission")
    expect(archivedWorkCopyKeys("chat").restore).toBe("work_ledger.restore")

    await setLocale("en-US")
    expect(t(archivedWorkCopyKeys("task").restore)).toBe("Restore Task")
    expect(t(archivedWorkCopyKeys("task").readonly)).toBe(
      "This Task is archived. You can still read its history. Restore it to send messages or change its goal.",
    )

    await setLocale("zh-CN")
    expect(t(archivedWorkCopyKeys("task").restore)).toBe("恢复任务")
    expect(t(archivedWorkCopyKeys("task").readonly)).toBe(
      "此任务已归档，历史记录仍可阅读。恢复后可发送消息或修改目标。",
    )
  })
})
