import { describe, expect, test } from "bun:test"
import {
  resolveScrollSyncedMarkdownFragment,
  workspaceJsonTreeStateKey,
} from "../src/services/file-workbench"
import { delegatedContextScopeNoteKey } from "../src/utils/message-origin"
import {
  parsePersistedRightDockProjectState,
  serializeRightDockSnapshot,
} from "../src/services/right-dock-persistence"
import {
  buildTableArtifactExports,
  tableArtifactCopyLabel,
} from "../src/services/artifact-table"
import {
  mailboxToggleAccessibleLabel,
  mailboxUnreadCount,
  setMailboxUnreadCount,
} from "../src/services/mailbox"
import { providerDiscoverySearchTerms } from "../src/components/settings/providers/model"
import { matchesSearchTerms } from "../src/services/text-search"
import { getLocale, setLocale, setLocaleData, t } from "../src/utils/i18n"
import type { ProviderDiscoveryItem } from "../src/services/provider-discovery"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"

setLocaleData("en-US", enUS)
setLocaleData("zh-CN", zhCN)

describe("Round 15 coherence contracts", () => {
  test("R15-01: explicit markdown outline target stays active across short-tail scroll sync", () => {
    const headings = ["overview", "section-2", "section-3", "final-section"]
    expect(
      resolveScrollSyncedMarkdownFragment({
        explicitFragment: "final-section",
        computedFragment: "section-2",
        availableFragments: headings,
      }),
    ).toBe("final-section")

    expect(
      resolveScrollSyncedMarkdownFragment({
        explicitFragment: undefined,
        computedFragment: "section-2",
        availableFragments: headings,
      }),
    ).toBe("section-2")

    expect(
      resolveScrollSyncedMarkdownFragment({
        explicitFragment: "removed-heading",
        computedFragment: "section-3",
        availableFragments: headings,
      }),
    ).toBe("section-3")
  })

  test("R15-02: compaction disclosure exposes localized scope note key", async () => {
    const key = delegatedContextScopeNoteKey("compaction")
    expect(key).toBe("transcript.compaction_scope_note")
    expect(delegatedContextScopeNoteKey("message")).toBeUndefined()
    expect(delegatedContextScopeNoteKey("automation")).toBeUndefined()

    const previousLocale = getLocale()
    try {
      await setLocale("en-US")
      const englishNote = t(key!)
      expect(englishNote).toContain("before compaction")

      await setLocale("zh-CN")
      const chineseNote = t(key!)
      expect(chineseNote).toContain("压缩前")
    } finally {
      await setLocale(previousLocale)
    }
  })

  test("R15-03: JSON tree state key remains stable across edits within the same file load", () => {
    const beforeEdit = workspaceJsonTreeStateKey("project:/repo/data/config.json", 3)
    const afterSave = workspaceJsonTreeStateKey("project:/repo/data/config.json", 3)
    const afterReload = workspaceJsonTreeStateKey("project:/repo/data/config.json", 4)
    const differentFile = workspaceJsonTreeStateKey("project:/repo/data/other.json", 3)

    expect(beforeEdit).toBe(afterSave)
    expect(afterReload).not.toBe(beforeEdit)
    expect(differentFile).not.toBe(beforeEdit)
  })

  test("R15-04: right dock persistence preserves pinned side-chat and interactive artifact tabs per session", () => {
    const rawPart = {
      id: "prt_table_1",
      type: "interactive-artifact",
      artifact: { renderer: "table@1", title: "Release Metrics" },
    }
    // Simulate a SolidJS reactive store Proxy, which IndexedDB structuredClone would reject unless unwrapped.
    const proxiedPart = new Proxy(rawPart, {})
    const snapshot = serializeRightDockSnapshot({
      open: true,
      expanded: false,
      activeTabID: "artifact:art_tbl_1",
      activeSessionID: "ses_round15_main",
      tabs: [
        { id: "file:docs/spec.md", panel: "file", title: "spec.md", pinned: true },
        { id: "side-chat", panel: "side-chat", pinned: true },
        { id: "artifact:art_tbl_1", panel: "artifact", title: "Release Metrics", pinned: true },
      ],
      fileTargetForTab: (tabID) =>
        tabID === "file:docs/spec.md" ? { path: "docs/spec.md" } : undefined,
      browserUrlForTab: () => undefined,
      terminalInfoForTab: () => undefined,
      artifactEntryForTab: (tabID) =>
        tabID === "artifact:art_tbl_1"
          ? {
              kind: "interactive",
              sessionID: "ses_round15_main",
              artifactID: "art_tbl_1",
              title: "Release Metrics",
              iconName: "table",
              part: proxiedPart,
            }
          : undefined,
    })

    const clonedForIndexedDB = structuredClone(snapshot)
    const restored = parsePersistedRightDockProjectState(clonedForIndexedDB)
    expect(restored).not.toBeNull()
    expect(restored!.activeTabIndex).toBe(2)
    expect(restored!.tabs).toEqual([
      { kind: "file", path: "docs/spec.md", pinned: true },
      { kind: "side-chat", sessionID: "ses_round15_main", pinned: true },
      {
        kind: "artifact",
        sessionID: "ses_round15_main",
        artifactID: "art_tbl_1",
        title: "Release Metrics",
        iconName: "table",
        part: rawPart,
        pinned: true,
      },
    ])
  })

  test("R15-05: filtered table artifact advertises full-original copy scope and exports current results", () => {
    expect(tableArtifactCopyLabel(false, "Copy full original table")).toBeUndefined()
    expect(tableArtifactCopyLabel(true, "Copy full original table")).toBe("Copy full original table")

    const exports = buildTableArtifactExports({
      payload: {
        renderer: "table@1",
        title: "Service Matrix",
        columns: [
          { id: "service", label: "Service", dataType: "string" },
          { id: "latency", label: "Latency", dataType: "number" },
        ],
        rows: [
          { service: "billing", latency: 42 },
          { service: "search", latency: 18 },
        ],
      },
      currentRows: [{ service: "search", latency: 18 }],
      currentResultsLabel: "Current results",
    })

    expect(exports.map((file) => file.filename)).toEqual([
      "Service Matrix.csv",
      "Service Matrix.json",
      "Service Matrix - Current results.csv",
      "Service Matrix - Current results.json",
    ])
  })

  test("R15-06: collapsed mailbox toggle label and shared unread count reflect unread state", () => {
    expect(mailboxToggleAccessibleLabel("Mailbox", 0, "0 unread")).toBe("Mailbox")
    expect(mailboxToggleAccessibleLabel("Mailbox", 2, "2 unread")).toBe("Mailbox (2 unread)")
    expect(mailboxToggleAccessibleLabel("收件箱", 3, "3 条未读")).toBe("收件箱 (3 条未读)")

    setMailboxUnreadCount(4)
    expect(mailboxUnreadCount()).toBe(4)
    setMailboxUnreadCount(0)
    expect(mailboxUnreadCount()).toBe(0)
  })

  test("R15-07: provider discovery search indexes visible model names and localized status badges", async () => {
    const item: ProviderDiscoveryItem = {
      providerID: "deepseek",
      providerName: "DeepSeek",
      sourceKind: "env_var",
      sourceName: "DEEPSEEK_API_KEY",
      envVarName: "DEEPSEEK_API_KEY",
      status: "ready",
      fingerprint: "fp_deepseek_ready",
      action: {
        kind: "use_model",
        defaultModelID: "deepseek-pro",
        defaultModelName: "DeepSeek V4 Pro",
        modelCount: 3,
      },
    }

    const previousLocale = getLocale()
    try {
      await setLocale("en-US")
      const englishTerms = providerDiscoverySearchTerms(item, {
        modelSearchTerms: ["deepseek-pro", "DeepSeek V4 Pro", "deepseek-flash", "DeepSeek V4.1 Flash"],
      })
      expect(matchesSearchTerms("DeepSeek V4 Pro", englishTerms)).toBe(true)
      expect(matchesSearchTerms("Models ready", englishTerms)).toBe(true)
      expect(matchesSearchTerms("deepseek-flash", englishTerms)).toBe(true)

      await setLocale("zh-CN")
      const chineseTerms = providerDiscoverySearchTerms(item, {
        modelSearchTerms: ["deepseek-pro", "DeepSeek V4 Pro", "deepseek-flash", "DeepSeek V4.1 Flash"],
      })
      expect(matchesSearchTerms("模型可用", chineseTerms)).toBe(true)
      expect(matchesSearchTerms("DeepSeek V4 Pro", chineseTerms)).toBe(true)
    } finally {
      await setLocale(previousLocale)
    }
  })
})
