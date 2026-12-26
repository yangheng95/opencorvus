import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { renderMarkdown } from "../src/utils/markdown"
import { archiveFallbackForkSearchQuery, formatLocalizedSessionTitle } from "../src/utils/session-title"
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
  beforeAll(async () => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    await setLocale("zh-CN")
  })

  afterEach(async () => {
    await setLocale("en-US")
  })

  test("N-05: renderMarkdown leaves API routes as literal code while linking genuine file paths", async () => {
    await setLocale("en-US")
    const routeHtml = renderMarkdown("Uses `/work-ledger/events` and `/global/config` endpoints.")
    expect(routeHtml).toContain("<code>/work-ledger/events</code>")
    expect(routeHtml).toContain("<code>/global/config</code>")

    const fileHtml = renderMarkdown("Edit `packages/overlay/src/utils/markdown.ts:454` or `/Users/demo/notes.md`.")
    expect(fileHtml).toContain('data-file-path="packages/overlay/src/utils/markdown.ts"')
    expect(fileHtml).toContain('data-file-path="/Users/demo/notes.md"')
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

  test("N-06: Archive display title and fallback search map localized fork suffix cleanly", async () => {
    await setLocale("zh-CN")
    expect(formatLocalizedSessionTitle("Alpha Calendar (fork #1)")).toBe("Alpha Calendar（分支 #1）")
    expect(archiveFallbackForkSearchQuery("分支")).toBe("fork")
    expect(archiveFallbackForkSearchQuery("分支 #1")).toBe("fork #1")

    await setLocale("en-US")
    expect(formatLocalizedSessionTitle("Alpha Calendar (fork #1)")).toBe("Alpha Calendar (fork #1)")
    expect(archiveFallbackForkSearchQuery("fork")).toBeUndefined()
  })

  test("N-10: formatMcpConnectionError localizes standard startup failures in zh-CN while preserving diagnostic ID", async () => {
    await setLocale("zh-CN")
    expect(formatMcpConnectionError("Local MCP startup failed (diagnostic ID: f7652fb5-1234)")).toBe(
      "本地 MCP 启动失败（诊断 ID：f7652fb5-1234）",
    )
    expect(formatMcpConnectionError("Custom upstream error")).toBe("Custom upstream error")

    await setLocale("en-US")
    expect(formatMcpConnectionError("Local MCP startup failed (diagnostic ID: f7652fb5-1234)")).toBe(
      "Local MCP startup failed (diagnostic ID: f7652fb5-1234)",
    )
  })
})
