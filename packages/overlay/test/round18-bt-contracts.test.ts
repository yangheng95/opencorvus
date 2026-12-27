import { describe, expect, test } from "bun:test"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { extractTurnForkDraftAttachments } from "../src/services/session-fork"
import { hasKnownCustomProviderModels } from "../src/components/settings/providers/model"
import { channelRuntimeBadgeTooltip } from "../src/utils/channel-runtime-tooltip"
import zhCN from "../src/i18n/zh-CN.json"
import enUS from "../src/i18n/en-US.json"

function translateFrom(dict: Record<string, unknown>) {
  return (key: string, params?: Record<string, string | number>) => {
    const raw = dict[key]
    if (typeof raw !== "string") return key
    if (!params) return raw
    return raw.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params[k] ?? ""))
  }
}

describe("Round 18 (Slice BT) pure-logic overlay contracts", () => {
  test("BT-01: extractTurnForkDraftAttachments preserves authorized file and folder attachments with SHA and target directory", () => {
    const sha = "a".repeat(64)
    const parts = [
      { type: "text", text: "Show totals" },
      {
        type: "file",
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
        size: 512,
      },
      {
        type: "file",
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
      },
      {
        type: "file",
        url: `/attachment/prj_123/${"b".repeat(64)}.json`,
        mime: DIRECTORY_REFERENCE_MIME,
        filename: "docs",
      },
    ]

    const extracted = extractTurnForkDraftAttachments(parts, "D:/repo/worktree")
    expect(extracted).toEqual([
      {
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
        kind: "file",
        size: 512,
        sha,
        directory: "D:/repo/worktree",
      },
      {
        url: `/attachment/prj_123/${"b".repeat(64)}.json`,
        mime: DIRECTORY_REFERENCE_MIME,
        filename: "docs",
        kind: "folder",
        size: 0,
        sha: "b".repeat(64),
        directory: "D:/repo/worktree",
      },
    ])
  })

  test("BT-06: hasKnownCustomProviderModels retains validated provider models during partial unscoped catalog issues", () => {
    const validEntry = {
      id: "bt",
      name: "BT Local",
      models: { stream: { id: "stream", name: "BT Stream" } },
    } as Parameters<typeof hasKnownCustomProviderModels>[0]

    expect(
      hasKnownCustomProviderModels(validEntry, "bt", [
        { resource: "catalog" },
        { resource: "provider", providerID: "other-provider" },
      ]),
    ).toBe(true)

    expect(
      hasKnownCustomProviderModels(validEntry, "bt", [{ resource: "provider", providerID: "bt" }]),
    ).toBe(false)

    expect(hasKnownCustomProviderModels(undefined, "bt", [{ resource: "catalog" }])).toBe(false)
  })

  test("BT-08: channelRuntimeBadgeTooltip localizes all stock runtime reasons in zh-CN and en-US and keeps error diagnostics", () => {
    const tZh = translateFrom(zhCN as Record<string, unknown>)
    const tEn = translateFrom(enUS as Record<string, unknown>)

    const notConfiguredZh = channelRuntimeBadgeTooltip(
      {
        name: "Slack",
        runtime_status: "disabled",
        runtime_reason: "not_configured",
        runtime_detail: "No managed channel runtime configured.",
      },
      tZh as never,
    )
    expect(notConfiguredZh).toBe("尚未配置托管通道运行时。")

    const plannedZh = channelRuntimeBadgeTooltip(
      {
        name: "WhatsApp",
        runtime_status: "unavailable",
        runtime_reason: "planned",
        runtime_detail: "Planned connector.",
      },
      tZh as never,
    )
    expect(plannedZh).toBe("该通道连接器仍在规划中，当前版本暂不可用。")

    const runningZh = channelRuntimeBadgeTooltip(
      {
        name: "Slack",
        runtime_status: "running",
        runtime_reason: "running",
        runtime_detail: "Managed runtime active for slack.",
      },
      tZh as never,
    )
    expect(runningZh).toBe("Slack 的托管通道运行时运行中。")

    const errorEn = channelRuntimeBadgeTooltip(
      {
        name: "Slack",
        runtime_status: "error",
        runtime_reason: "error",
        runtime_detail: "invalid_auth",
      },
      tEn as never,
    )
    expect(errorEn).toBe("Managed channel runtime error: invalid_auth")
  })
})
