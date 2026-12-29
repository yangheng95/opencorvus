import { createEffect, on, untrack } from "solid-js"
import {
  activeFileTabID,
  fileEditorNavigationBlockedTabID,
  fileEditorReveal,
  selectFileTab,
} from "./file-workbench"
import { rightDockActiveTab } from "../store/right-dock"

/**
 * Synchronizes active file tab selection between `file-workbench` and `right-dock`
 * without letting the reverse dock-to-workbench effect clobber a workbench-initiated
 * focus switch (e.g., focusing an already-open tab via Quick Open, Explorer, or citations)
 * before the reveal effect updates `rightDockActiveTab`.
 */
export function bindRightDockFileTabSync(hooks: {
  onRevealFileTab: (tabID: string) => void
  onBlockedFileTab?: (tabID: string) => void
}): void {
  createEffect(
    on(
      fileEditorReveal,
      (reveal) => {
        if (reveal.revision === 0 || reveal.split) return
        const targetID = reveal.tabID ?? activeFileTabID()
        if (!targetID) return
        hooks.onRevealFileTab(targetID)
      },
      { defer: true },
    ),
  )

  createEffect(
    on(rightDockActiveTab, (active) => {
      if (active?.panel === "file" && untrack(activeFileTabID) !== active.id) {
        selectFileTab(active.id)
      }
    }),
  )

  if (hooks.onBlockedFileTab) {
    createEffect(
      on(fileEditorNavigationBlockedTabID, (blockedID) => {
        if (!blockedID) return
        hooks.onBlockedFileTab!(blockedID)
      }),
    )
  }
}
