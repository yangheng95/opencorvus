import { describe, expect, test } from "bun:test"
import { getLocale, setLocale } from "../src/utils/i18n"
import { markdownProjectFileReference } from "../src/utils/markdown"
import { archiveFallbackForkSearchQuery } from "../src/utils/session-title"
import { formatMcpConnectionError } from "../src/components/settings/skill-market/presentation"
import { captureApiAuthority } from "../src/services/api-state"
import { createRightDockController } from "../src/services/right-dock-controller"
import {
  type PersistedRightDockProjectState,
  rightDockPersistenceProjectKey,
  serializeRightDockSnapshot,
} from "../src/services/right-dock-persistence"
import {
  openRightDockTab,
  reconcileRightDockForContextChange,
  resetRightDockStoreForTest,
  rightDockActiveTabID,
  rightDockOpen,
  rightDockTabs,
  selectRightDockTab,
  setRightDockVisible,
} from "../src/store/right-dock"

describe("Slices M–N Overlay pure logic contracts", () => {
  test("N-05: classify API routes and file references with source locations", () => {
    const references = ["/work-ledger/events", "/global/config", "packages/overlay/src/utils/markdown.ts:454", "/Users/demo/notes.md"]
      .map(markdownProjectFileReference)
    expect(references).toEqual([
      null,
      null,
      { path: "packages/overlay/src/utils/markdown.ts", line: 454 },
      { path: "/Users/demo/notes.md" },
    ])
  })

  test("N-02: cross-project right-dock transition does not overwrite outgoing project persistence and restores live PTY on return", async () => {
    resetRightDockStoreForTest()
    const storage = new Map<string, PersistedRightDockProjectState>()
    const serverUrl = "http://127.0.0.1:17886"
    const alphaDir = "C:/fixtures/proj-alpha"
    const betaDir = "C:/fixtures/proj-beta"
    const authority = captureApiAuthority()

    const dock = createRightDockController(
      {
        canRestore: () => rightDockTabs().length === 0,
        openTab(item) {
          if (item.kind === "panel") {
            openRightDockTab({ id: item.panel, panel: item.panel }, { reveal: false })
            return item.panel
          }
          if (item.kind === "terminal") {
            const id = "term-restored"
            openRightDockTab(
              { id, panel: "terminal", ptyID: item.ptyID, title: item.title, profileID: item.profileID },
              { reveal: false },
            )
            return id
          }
          return "browser:1"
        },
        openFile: async () => false,
        registerFile: () => null,
        restoreLayout(saved, active) {
          if (active) selectRightDockTab(active)
          setRightDockVisible(saved.open)
        },
      },
      async (url, dir) => storage.get(rightDockPersistenceProjectKey(url, dir)) ?? null,
      async (url, dir, state) => {
        storage.set(rightDockPersistenceProjectKey(url, dir), state)
      },
    )

    const snapshotCurrent = () =>
      serializeRightDockSnapshot({
        open: rightDockOpen(),
        expanded: false,
        activeTabID: rightDockActiveTabID(),
        tabs: rightDockTabs(),
        fileTargetForTab: () => undefined,
        browserUrlForTab: () => undefined,
        terminalInfoForTab: () => undefined,
      })

    // 1. User works in Alpha with Explorer + live PowerShell PTY
    await dock.select({ serverUrl, directory: alphaDir, authority })
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "term-alpha-1", panel: "terminal", ptyID: "pty_alpha_1", title: "PowerShell" })
    setRightDockVisible(true)
    dock.schedule({ serverUrl, directory: alphaDir, authority }, snapshotCurrent())

    // 2. Navigation clears Alpha tabs BEFORE activeDirectory switches to Beta, triggering a reactive schedule on Alpha
    reconcileRightDockForContextChange({
      scope: "project-changed",
      fromDirectory: alphaDir,
      toDirectory: betaDir,
    })
    expect(rightDockTabs()).toEqual([])
    expect(rightDockOpen()).toBe(false)
    // Simulate selection-state.tsx reactive effect firing with empty tabs while dockProject() is still Alpha!
    dock.schedule({ serverUrl, directory: alphaDir, authority }, snapshotCurrent())

    // 3. activeDirectory switches to Beta -> Alpha's real snapshot flushes intact, Beta stays clean
    await dock.select({ serverUrl, directory: betaDir, authority })
    expect(rightDockTabs()).toEqual([])
    expect(storage.get(rightDockPersistenceProjectKey(serverUrl, alphaDir))?.tabs).toEqual([
      { kind: "panel", panel: "explorer" },
      { kind: "terminal", ptyID: "pty_alpha_1", title: "PowerShell" },
    ])

    // 4. User switches back Beta -> Alpha: Alpha's dock + exact live ptyID restore cleanly!
    reconcileRightDockForContextChange({
      scope: "project-changed",
      fromDirectory: betaDir,
      toDirectory: alphaDir,
    })
    await dock.select({ serverUrl, directory: alphaDir, authority })
    expect(rightDockOpen()).toBe(true)
    expect(rightDockTabs()).toEqual([
      { id: "explorer", panel: "explorer" },
      { id: "term-restored", panel: "terminal", ptyID: "pty_alpha_1", title: "PowerShell" },
    ])
    expect(rightDockActiveTabID()).toBe("term-restored")

    dock.dispose()
    resetRightDockStoreForTest()
  })

  test("N-06: archive search maps localized input to the persisted fork token and number", async () => {
    const previous = getLocale()
    try {
      await setLocale("zh-CN")
      expect(archiveFallbackForkSearchQuery("分支")).toBe("fork")
      expect(archiveFallbackForkSearchQuery("分支 #1")).toBe("fork #1")
      await setLocale("en-US")
      expect(archiveFallbackForkSearchQuery("fork")).toBeUndefined()
    } finally {
      await setLocale(previous)
    }
  })

  test("N-10: connection errors retain upstream diagnostics and custom messages", async () => {
    const previous = getLocale()
    const diagnosticID = "f7652fb5-1234"
    const upstream = "upstream-42"
    try {
      for (const locale of ["zh-CN", "en-US"]) {
        await setLocale(locale)
        expect(formatMcpConnectionError(`Local MCP startup failed (diagnostic ID: ${diagnosticID})`)).toContain(diagnosticID)
        expect(formatMcpConnectionError(upstream)).toBe(upstream)
      }
    } finally {
      await setLocale(previous)
    }
  })
})
