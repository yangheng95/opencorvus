import { afterEach, expect, test } from "bun:test"
import {
  activeFileTabID,
  closeFileEditor,
  fileEditorAdmissionPhase,
  fileEditorNavigationBlockedTabID,
  fileEditorRevealRevision,
  fileEditorSplitOpenRequest,
  fileTabDraftText,
  fileTargetForTab,
  openFileEditor,
  openFileReference,
  openFileTabs,
  registerFileEditorBeforeNavigate,
} from "../src/services/file-workbench"
import { requestWorkspaceSelection } from "../src/services/workspace"
import { boardStore } from "../src/store/board"

afterEach(async () => {
  await closeFileEditor()
})

test("split citations retain the same registered document across a same-project selection", async () => {
  const scope = { directory: "/wave45/project" }
  await openFileEditor("primary.md", scope)
  const primary = activeFileTabID()
  const reveal = fileEditorRevealRevision()
  await openFileEditor("notes.md", scope, undefined, { split: true })
  const split = fileEditorSplitOpenRequest()!
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => 7,
    getRevision: () => 7,
    isBusy: () => false,
    isDirty: () => true,
    getDraftText: () => "revision seven",
  }, split.tabID)
  try {
    const range = { startLine: 4, endLine: 6 }
    await openFileReference("/wave45/project/notes.md", scope, range, undefined, { split: true })
    expect(fileEditorSplitOpenRequest()).toEqual({ tabID: split.tabID, revision: split.revision + 1 })
    const epoch = boardStore.selectEpoch
    const result = await requestWorkspaceSelection({ kind: "task", id: "wave45-task", ...scope })
    expect(result).toEqual({ kind: "admitted", epoch: epoch + 1, retainedProjectFiles: true })
    expect(openFileTabs().map(tab => tab.id)).toEqual([primary, split.tabID])
    expect(activeFileTabID()).toBe(primary)
    expect(fileEditorRevealRevision()).toBe(reveal)
    expect(fileTargetForTab(split.tabID)).toEqual({ ...scope, path: "notes.md", range })
    expect(fileTabDraftText(split.tabID)).toBe("revision seven")
  } finally {
    release()
  }
})

test("a busy foreign tab owns the blocked selection until its revision is approved", async () => {
  await openFileEditor("shared.md", { directory: "/wave45/next" })
  const retained = activeFileTabID()
  await openFileEditor("shared.md", { directory: "/wave45/previous" })
  const departing = activeFileTabID()!
  let busy = true
  const decisions: { phase: string; directory: string | undefined }[] = []
  const release = registerFileEditorBeforeNavigate({
    confirmLeave: async () => {
      decisions.push({ phase: fileEditorAdmissionPhase(), directory: fileTargetForTab(departing)?.directory })
      return 12
    },
    getRevision: () => 12,
    isBusy: () => busy,
    isDirty: () => true,
  }, departing)
  try {
    const epoch = boardStore.selectEpoch
    const destination = { kind: "task" as const, id: "wave45-next", directory: "/wave45/next" }
    await expect(requestWorkspaceSelection(destination)).rejects.toMatchObject({ name: "AbortError" })
    expect(fileEditorNavigationBlockedTabID()).toBe(departing)
    expect(boardStore.selectEpoch).toBe(epoch)
    busy = false
    expect(await requestWorkspaceSelection(destination)).toEqual({
      kind: "admitted", epoch: epoch + 1, retainedProjectFiles: true,
    })
    expect(decisions).toEqual([{ phase: "preparing", directory: "/wave45/previous" }])
    expect(fileEditorAdmissionPhase()).toBe("idle")
    expect(openFileTabs().map(tab => tab.id)).toEqual([retained])
    expect(activeFileTabID()).toBe(retained)
  } finally {
    release()
  }
})
