import { afterEach, describe, expect, test } from "bun:test"
import {
  activateFileTab,
  activeFileTabID,
  closeFileEditor,
  closeFileTab,
  fileTabIsDirty,
  hasUnsavedFileChanges,
  openFileEditor,
  openFileTabs,
  registerFileEditorBeforeNavigate,
  selectedFileTarget,
} from "../src/services/file-workbench"

const unregisters: Array<() => void> = []

afterEach(async () => {
  while (unregisters.length > 0) unregisters.pop()?.()
  await closeFileEditor()
})

describe("file-workbench multi-tab", () => {
  test("opens multiple files simultaneously, deduplicates canonical paths, and switches without blocking on dirty tabs", async () => {
    expect(await openFileEditor("src/alpha.ts", { directory: "/repo" })).toBe(true)
    const alphaTabID = activeFileTabID()!
    expect(alphaTabID.startsWith("file:")).toBe(true)

    let alphaConfirmCalls = 0
    unregisters.push(
      registerFileEditorBeforeNavigate(
        {
          confirmLeave: async () => {
            alphaConfirmCalls += 1
            return 1
          },
          getRevision: () => 1,
          isBusy: () => false,
          isDirty: () => true,
        },
        alphaTabID,
      ),
    )

    // Opening a second file adds a new tab without forcing a leave confirmation on the dirty first tab.
    expect(await openFileEditor("src/beta.ts", { directory: "/repo" })).toBe(true)
    const betaTabID = activeFileTabID()!
    expect(betaTabID).not.toBe(alphaTabID)
    expect(openFileTabs().map((tab) => tab.target.path)).toEqual(["src/alpha.ts", "src/beta.ts"])
    expect(alphaConfirmCalls).toBe(0)
    expect(fileTabIsDirty(alphaTabID)).toBe(true)
    expect(fileTabIsDirty(betaTabID)).toBe(false)
    expect(hasUnsavedFileChanges()).toBe(true)

    // Re-opening alpha deduplicates and focuses the existing tab.
    expect(await openFileEditor("./src/alpha.ts", { directory: "/repo" })).toBe(true)
    expect(openFileTabs().length).toBe(2)
    expect(activeFileTabID()).toBe(alphaTabID)
    expect(selectedFileTarget()?.path).toBe("src/alpha.ts")

    // Closing the clean beta tab leaves alpha intact and dirty.
    expect(await closeFileTab(betaTabID)).toBe(true)
    expect(openFileTabs().map((tab) => tab.id)).toEqual([alphaTabID])
    expect(activateFileTab(alphaTabID)).toBe(true)

    // Closing the dirty alpha tab prompts its owner once and removes it when approved.
    expect(await closeFileTab(alphaTabID)).toBe(true)
    expect(alphaConfirmCalls).toBe(1)
    expect(openFileTabs().length).toBe(0)
    expect(selectedFileTarget()).toBe(null)
  })
})
