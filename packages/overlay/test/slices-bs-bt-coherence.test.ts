import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { captureApiAuthority } from "../src/services/api"
import {
  createTabAdmission,
  type FileEditorNavigationOwner,
  type OpenFileTab,
} from "../src/services/file-workbench/tab-admission"
import * as ui from "../src/store/conversation-ui"

describe("Round 18 Slice BT pure-logic coherence contracts", () => {
  test("BT-02: clearBlockedFileNavigation clears blocked state for the matching tab while preserving other tabs", async () => {
    const authority = captureApiAuthority()
    const tabA: OpenFileTab = { id: "tab-a", target: { directory: "/repo", path: "checkpoint.md" } }
    const tabB: OpenFileTab = { id: "tab-b", target: { directory: "/repo", path: "notes.md" } }
    const [openFileTabs, setOpenFileTabs] = createSignal<OpenFileTab[]>([tabA, tabB])
    const [activeFileTabID, setActiveFileTabID] = createSignal<string | null>(tabA.id)
    const busyOwner: FileEditorNavigationOwner = {
      confirmLeave: async () => 1,
      getRevision: () => 1,
      isBusy: () => true,
      isDirty: () => false,
    }
    const [owners] = createSignal<ReadonlyMap<string, FileEditorNavigationOwner>>(new Map([[tabA.id, busyOwner]]))
    const admission = createTabAdmission({
      openFileTabs,
      setOpenFileTabs,
      activeFileTabID,
      setActiveFileTabID,
      fileTabByID: (id) => openFileTabs().find((item) => item.id === id),
      fileTargetForTab: (id) => openFileTabs().find((item) => item.id === id)?.target ?? null,
      selectedFileTarget: () => openFileTabs().find((item) => item.id === activeFileTabID())?.target ?? null,
      fileEditorOwners: owners,
      bumpFileWorkbenchRevision: () => {},
    })

    const admitted = await admission.runTabAdmission({
      affectedTabIDs: [tabA.id],
      needsDecision: false,
      apply: () => {},
      authority,
      blockedTabID: tabA.id,
    })
    expect(admitted).toBe(false)
    expect(admission.fileEditorNavigationBlockedTabID()).toBe(tabA.id)
    expect(admission.fileEditorNavigationBlocked()).toBe(true)

    admission.clearBlockedFileNavigation(tabB.id)
    expect(admission.fileEditorNavigationBlockedTabID()).toBe(tabA.id)

    admission.clearBlockedFileNavigation(tabA.id)
    expect(admission.fileEditorNavigationBlockedTabID()).toBeNull()
    expect(admission.fileEditorNavigationBlocked()).toBe(false)
  })

  test("BT-05: terminal reading position persists active search query and match index per authority", () => {
    const authA = { revision: 1801 }
    const authB = { revision: 1802 }
    ui.setArtifactTerminalPosition(
      "terminal-bt05",
      { columns: 120, rows: 32, line: 142, following: false, searchQuery: "WARN", searchMatchIndex: 14 },
      authA,
    )
    ui.setArtifactTerminalPosition(
      "terminal-bt05",
      { columns: 80, rows: 24, line: 10, following: true, searchQuery: "ERROR", searchMatchIndex: 2 },
      authB,
    )

    expect(ui.artifactTerminalPosition("terminal-bt05", authA)).toEqual({
      columns: 120,
      rows: 32,
      line: 142,
      following: false,
      searchQuery: "WARN",
      searchMatchIndex: 14,
    })
    expect(ui.artifactTerminalPosition("terminal-bt05", authB)).toEqual({
      columns: 80,
      rows: 24,
      line: 10,
      following: true,
      searchQuery: "ERROR",
      searchMatchIndex: 2,
    })
  })
})
