import { afterEach, describe, expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { captureApiAuthority } from "../src/services/api"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { bindRightDockFileTabSync } from "../src/services/right-dock-file-sync"
import {
  openRightDockTab,
  removeRightDockTabs,
  rightDockActiveTabID,
  selectRightDockTab,
  setRightDockVisible,
} from "../src/store/right-dock"
import {
  activeFileTabID,
  closeFileEditor,
  closeFileTab,
  closeFileTabs,
  deleteFileItem,
  fileTabDisplayTitles,
  fileTabDraftText,
  fileTargetForTab,
  fileWorkbenchOpen,
  hasUnsavedFileChanges,
  isFileTabDirty,
  moveFileItem,
  openFileEditor,
  openFileTabs,
  openSourceFileEditor,
  openStoredDocument,
  reconcileFileTabsForProject,
  registerFileEditorBeforeNavigate,
  selectFileTab,
  selectedFileTarget,
} from "../src/services/file-workbench"

const unregisters: Array<() => void> = []

function registerTabOwner(
  tabID: string,
  options: {
    dirty?: () => boolean
    confirmLeave?: () => Promise<number | null>
    revision?: () => number
    draftText?: () => string | undefined
  } = {},
) {
  const dispose = registerFileEditorBeforeNavigate(
    {
      confirmLeave: options.confirmLeave ?? (async () => (options.revision?.() ?? 0)),
      getRevision: options.revision ?? (() => 0),
      isBusy: () => false,
      isDirty: options.dirty ?? (() => false),
      getDraftText: options.draftText,
    },
    tabID,
  )
  unregisters.push(dispose)
  return dispose
}

function mockTransport(reply: (request: TransportRequest) => { status?: number; body: unknown }) {
  __setHostTransportForTest({
    kind: "browser",
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      const result = reply(request)
      const status = result.status ?? 200
      return { status, ok: status < 400, headers: {}, body: result.body as T }
    },
  } as HostTransport)
}

afterEach(async () => {
  while (unregisters.length > 0) unregisters.pop()?.()
  await closeFileEditor()
  __setHostTransportForTest(undefined)
})

describe("file-workbench multi-file tabs", () => {
  test("opens simultaneous independent file tabs without prompting dirty siblings and deduplicates re-opens", async () => {
    let promptsOnA = 0
    await openFileEditor("src/alpha.ts", { directory: "/repo" })
    const tabA = activeFileTabID()!
    registerTabOwner(tabA, {
      dirty: () => true,
      confirmLeave: async () => {
        promptsOnA += 1
        return 0
      },
    })

    await openFileEditor("src/beta.ts", { directory: "/repo" })
    const tabB = activeFileTabID()!
    registerTabOwner(tabB, { dirty: () => false })

    expect(promptsOnA).toBe(0)
    expect(openFileTabs().map(tab => [tab.id, tab.target.path])).toEqual([[tabA, "src/alpha.ts"], [tabB, "src/beta.ts"]])
    expect(selectedFileTarget()).toEqual({ directory: "/repo", path: "src/beta.ts" })
    expect(isFileTabDirty(tabA)).toBe(true)
    expect(isFileTabDirty(tabB)).toBe(false)
    expect(hasUnsavedFileChanges()).toBe(true)

    // Re-opening alpha.ts with a line range focuses tabA in place instead of creating a duplicate tab.
    await openFileEditor("src/alpha.ts", { directory: "/repo" }, { startLine: 10, endLine: 10, startColumn: 3 })
    expect(openFileTabs()).toHaveLength(2)
    expect(activeFileTabID()).toBe(tabA)
    expect(fileTargetForTab(tabA)?.range).toEqual({ startLine: 10, endLine: 10, startColumn: 3 })

    // Switching tabs directly updates activeFileTabID and selectedFileTarget.
    expect(selectFileTab(tabB)).toBe(true)
    expect(selectedFileTarget()?.path).toBe("src/beta.ts")
  })

  test("disambiguates duplicate basenames across directories using shortest distinct parent suffixes", async () => {
    await openFileEditor("README.md", { directory: "/repo" })
    const readmeID = activeFileTabID()!
    await openFileEditor("packages/a/src/index.ts", { directory: "/repo" })
    const aIndexID = activeFileTabID()!
    await openFileEditor("packages/b/src/index.ts", { directory: "/repo" })
    const bIndexID = activeFileTabID()!
    await openFileEditor("index.ts", { directory: "/repo" })
    const rootIndexID = activeFileTabID()!

    const titles = fileTabDisplayTitles()
    expect(titles.get(readmeID)).toBe("README.md")
    expect(titles.get(rootIndexID)).toBe("index.ts")
    expect(titles.get(aIndexID)).toBe("…/a/src/index.ts")
    expect(titles.get(bIndexID)).toBe("…/b/src/index.ts")
  })

  test("closing a single tab prompts only that tab and selects its neighbor when approved", async () => {
    await openFileEditor("one.ts", { directory: "/repo" })
    const tab1 = activeFileTabID()!
    await openFileEditor("two.ts", { directory: "/repo" })
    const tab2 = activeFileTabID()!
    await openFileEditor("three.ts", { directory: "/repo" })
    const tab3 = activeFileTabID()!

    let prompted1 = 0
    let allowClose2 = false
    registerTabOwner(tab1, {
      dirty: () => true,
      confirmLeave: async () => {
        prompted1 += 1
        return 0
      },
    })
    registerTabOwner(tab2, {
      dirty: () => true,
      confirmLeave: async () => (allowClose2 ? 0 : null),
    })

    // Cancelling close on tab2 retains all three tabs and never prompts tab1.
    expect(await closeFileTab(tab2)).toBe(false)
    expect(prompted1).toBe(0)
    expect(openFileTabs().map((t) => t.id)).toEqual([tab1, tab2, tab3])

    // Selecting tab2 and approving close removes only tab2 and activates previous neighbor tab1.
    selectFileTab(tab2)
    allowClose2 = true
    expect(await closeFileTab(tab2)).toBe(true)
    expect(prompted1).toBe(0)
    expect(openFileTabs().map((t) => t.id)).toEqual([tab1, tab3])
    expect(activeFileTabID()).toBe(tab1)
    expect(fileWorkbenchOpen()).toBe(true)
  })

  test("moving or deleting a directory reconciles every affected open tab while retaining unrelated tabs", async () => {
    await openFileEditor("src/a.ts", { directory: "/repo" })
    const tabA = activeFileTabID()!
    await openFileEditor("src/nested/b.ts", { directory: "/repo" })
    const tabB = activeFileTabID()!
    await openFileEditor("docs/guide.md", { directory: "/repo" })
    const tabDoc = activeFileTabID()!

    const admittedMoves: string[] = []
    registerTabOwner(tabA, {
      dirty: () => true,
      confirmLeave: async () => {
        admittedMoves.push("a")
        return 0
      },
    })
    registerTabOwner(tabB, {
      dirty: () => true,
      confirmLeave: async () => {
        admittedMoves.push("b")
        return 0
      },
    })
    registerTabOwner(tabDoc, {
      dirty: () => true,
      confirmLeave: async () => {
        admittedMoves.push("doc")
        return 0
      },
    })

    mockTransport(() => ({
      body: {
        previousPath: "src",
        path: "lib",
        node: { name: "lib", path: "lib", absolute: "/repo/lib", type: "directory", ignored: false },
      },
    }))
    await moveFileItem({ path: "src", entryKind: "directory", entryIdentity: "observed" }, "lib", { directory: "/repo" })
    expect(admittedMoves).toEqual(["a", "b"])
    expect(openFileTabs().map((tab) => tab.target.path)).toEqual(["lib/a.ts", "lib/nested/b.ts", "docs/guide.md"])

    const admittedDeletes: string[] = []
    while (unregisters.length > 0) unregisters.pop()?.()
    registerTabOwner(tabA, {
      confirmLeave: async () => {
        admittedDeletes.push("a")
        return 0
      },
    })
    registerTabOwner(tabB, {
      confirmLeave: async () => {
        admittedDeletes.push("b")
        return 0
      },
    })
    registerTabOwner(tabDoc, {
      confirmLeave: async () => {
        admittedDeletes.push("doc")
        return 0
      },
    })

    mockTransport(() => ({ body: { path: "lib" } }))
    await deleteFileItem({ path: "lib", entryKind: "directory", entryIdentity: "observed" }, { directory: "/repo" })
    expect(admittedDeletes).toEqual(["a", "b"])
    expect(openFileTabs().map((tab) => tab.target.path)).toEqual(["docs/guide.md"])
    expect(activeFileTabID()).toBe(tabDoc)
  })

  test("reconcileFileTabsForProject retains same-project files and closes attachments, source files, and foreign tabs", async () => {
    await openFileEditor("app.ts", { directory: "/repo" })
    const projectTab = activeFileTabID()!
    await openSourceFileEditor("/external/spec.md", { directory: "/repo" })
    const sourceTab = activeFileTabID()!
    await openStoredDocument(
      { url: "attachment://1", filename: "report.pdf", mime: "application/pdf", size: 128, sha: "a".repeat(64) },
      captureApiAuthority(),
      { isCurrent: () => true, commit: () => {} },
    )
    const attachmentTab = activeFileTabID()!
    await openFileEditor("other.ts", { directory: "/other-repo" })
    const foreignTab = activeFileTabID()!

    const prompted: string[] = []
    registerTabOwner(projectTab, { dirty: () => true, confirmLeave: async () => (prompted.push("project"), 0) })
    registerTabOwner(sourceTab, { confirmLeave: async () => (prompted.push("source"), 0) })
    registerTabOwner(attachmentTab, { confirmLeave: async () => (prompted.push("attachment"), 0) })
    registerTabOwner(foreignTab, { dirty: () => true, confirmLeave: async () => (prompted.push("foreign"), 0) })

    let committed = 0
    expect(
      await reconcileFileTabsForProject("/repo", {
        isCurrent: () => true,
        commit: () => {
          committed += 1
        },
      }),
    ).toBe(true)

    expect(committed).toBe(1)
    expect(prompted).toEqual(["source", "attachment", "foreign"])
    expect(openFileTabs().map((tab) => tab.id)).toEqual([projectTab])
    expect(activeFileTabID()).toBe(projectTab)
  })

  test("bindRightDockFileTabSync switches right dock to an already-open file tab on re-open and syncs manual dock switches", async () => {
    const dispose = createRoot((disposeRoot) => {
      bindRightDockFileTabSync({
        onRevealFileTab: (tabID) => {
          openRightDockTab({ id: tabID, panel: "file" })
        },
      })
      return disposeRoot
    })
    try {
      await openFileEditor("docs/architecture-brief.md", { directory: "/repo" })
      const mdTab = activeFileTabID()!
      registerTabOwner(mdTab, { draftText: () => "# Alpha Architecture\n\n## Data Flow\n" })
      expect(rightDockActiveTabID()).toBe(mdTab)

      await openFileEditor("dist/release-bundle.zip", { directory: "/repo" })
      const zipTab = activeFileTabID()!
      registerTabOwner(zipTab, { draftText: () => undefined })
      expect(rightDockActiveTabID()).toBe(zipTab)
      expect(fileTabDraftText(zipTab)).toBeUndefined()

      // Re-opening already-open architecture-brief.md (as Quick Open / Explorer / citations do)
      // must focus mdTab in both file-workbench and right-dock without getting clobbered back to zipTab.
      await openFileEditor("docs/architecture-brief.md", { directory: "/repo" })
      expect(activeFileTabID()).toBe(mdTab)
      expect(rightDockActiveTabID()).toBe(mdTab)
      expect(fileTabDraftText(mdTab)).toContain("## Data Flow")

      // Switching tabs manually from the Right Dock tab strip syncs activeFileTabID forward.
      expect(selectRightDockTab(zipTab)).toBe(true)
      expect(activeFileTabID()).toBe(zipTab)
      expect(rightDockActiveTabID()).toBe(zipTab)

      // Re-opening with a target line range switches right dock back to mdTab and preserves the range.
      await openFileEditor("docs/architecture-brief.md", { directory: "/repo" }, { startLine: 3, endLine: 3 })
      expect(activeFileTabID()).toBe(mdTab)
      expect(rightDockActiveTabID()).toBe(mdTab)
      expect(fileTargetForTab(mdTab)?.range).toEqual({ startLine: 3, endLine: 3 })
    } finally {
      dispose()
      removeRightDockTabs((tab) => tab.panel === "file")
      setRightDockVisible(false)
    }
  })

  test("closeFileTabs closes multiple tabs atomically and activates only the surviving neighbor", async () => {
    await openFileEditor("a.ts", { directory: "/repo" })
    const tabA = activeFileTabID()!
    await openFileEditor("b.ts", { directory: "/repo" })
    const tabB = activeFileTabID()!
    await openFileEditor("c.ts", { directory: "/repo" })
    const tabC = activeFileTabID()!
    await openFileEditor("d.ts", { directory: "/repo" })
    const tabD = activeFileTabID()!

    const observedActive: Array<string | null> = []
    const dispose = createRoot((disposeRoot) => {
      createEffect(() => {
        observedActive.push(activeFileTabID())
      })
      return disposeRoot
    })
    try {
      observedActive.length = 0
      expect(await closeFileTabs([tabB, tabC, tabD])).toBe(true)
      expect(openFileTabs().map((tab) => tab.id)).toEqual([tabA])
      expect(activeFileTabID()).toBe(tabA)
      expect(observedActive).toEqual([tabA])
    } finally {
      dispose()
    }
  })
})
