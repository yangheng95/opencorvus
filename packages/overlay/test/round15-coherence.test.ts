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
import { buildTableArtifactExports } from "../src/services/artifact-table"
import { mailboxUnreadCount, setMailboxUnreadCount } from "../src/services/mailbox"
import { providerDiscoverySearchTerms } from "../src/components/settings/providers/model"
import { matchesSearchTerms } from "../src/services/text-search"
import type { ProviderDiscoveryItem } from "../src/services/provider-discovery"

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

  test("R15-02: compaction maps to the transcript scope note key", () => {
    expect(delegatedContextScopeNoteKey("compaction")).toBe("transcript.compaction_scope_note")
    expect(delegatedContextScopeNoteKey("message")).toBeUndefined()
    expect(delegatedContextScopeNoteKey("automation")).toBeUndefined()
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
              iconName: "file-spreadsheet",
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
        iconName: "file-spreadsheet",
        part: rawPart,
        pinned: true,
      },
    ])
  })

  test("R15-05: table exports distinguish the full table and filtered results by filename", () => {
    const exports = buildTableArtifactExports({
      payload: {
        schemaVersion: "1",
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

  test("R15-06: shared mailbox unread count tracks updates", () => {
    setMailboxUnreadCount(4)
    expect(mailboxUnreadCount()).toBe(4)
    setMailboxUnreadCount(0)
    expect(mailboxUnreadCount()).toBe(0)
  })

  test("R15-07: provider discovery search indexes model names and IDs", () => {
    const item: ProviderDiscoveryItem = {
      id: "deepseek:ready:process_env",
      providerID: "deepseek",
      providerName: "DeepSeek",
      sourceKind: "process_env",
      sourceName: "DEEPSEEK_API_KEY",
      envVarName: "DEEPSEEK_API_KEY",
      status: "ready",
      dismissed: false,
      fingerprint: "fp_deepseek_ready",
      action: {
        kind: "use_model",
        defaultModelID: "deepseek-pro",
        defaultModelName: "DeepSeek V4 Pro",
        modelCount: 2,
        sampleModels: ["deepseek-pro", "deepseek-flash"],
      },
    }

    const terms = providerDiscoverySearchTerms(item, {
      modelSearchTerms: ["deepseek-flash", "DeepSeek V4.1 Flash"],
    })
    expect(matchesSearchTerms("DeepSeek V4 Pro", terms)).toBe(true)
    expect(matchesSearchTerms("deepseek-flash", terms)).toBe(true)
    expect(matchesSearchTerms("DeepSeek V4.1 Flash", terms)).toBe(true)
  })
})
