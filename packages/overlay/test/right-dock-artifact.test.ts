import { afterEach, describe, expect, test } from "bun:test"
import {
  clearRightDockArtifacts,
  focusRightDockArtifactTab,
  openInteractiveArtifactInRightDock,
  openTaskArtifactInRightDock,
  pinnedInteractiveArtifactTabID,
  registerRightDockArtifactPresenter,
  removeRightDockArtifactTab,
  requestCloseRightDockArtifactTab,
  rightDockArtifactByTabID,
  rightDockArtifacts,
} from "../src/services/right-dock-artifact"

afterEach(() => {
  clearRightDockArtifacts()
})

describe("right-dock artifact store", () => {
  test("deduplicates task artifacts by canonical locator identity and activates existing tab", () => {
    const events: string[] = []
    const unregister = registerRightDockArtifactPresenter({
      openTab: (tabID) => events.push(`open:${tabID}`),
      closeTab: (tabID) => {
        events.push(`close:${tabID}`)
        removeRightDockArtifactTab(tabID)
      },
    })
    try {
      const locator = {
        source: "task_artifact_resource",
        ref: {
          snapshot: {
            project_id: "prj_1",
            task_id: "tsk_1",
            snapshot_id: "snap_1",
            schema_version: "1",
          },
          tree: "deliverables",
          path: "report/index.html",
          media_type: "text/html",
          bytes: 128,
          sha256: "a".repeat(64),
        },
      }
      const firstID = openTaskArtifactInRightDock({
        taskID: "tsk_1",
        locator,
        title: "index.html",
        directory: "/repo",
      })
      const secondID = openTaskArtifactInRightDock({
        taskID: "tsk_1",
        locator,
        title: "Updated Report",
        directory: "/repo",
      })
      expect(secondID).toBe(firstID)
      expect(rightDockArtifacts()).toHaveLength(1)
      expect(rightDockArtifactByTabID(firstID)?.title).toBe("Updated Report")
      expect(events).toEqual([`open:${firstID}`, `open:${firstID}`])

      requestCloseRightDockArtifactTab(firstID)
      expect(rightDockArtifacts()).toHaveLength(0)
      expect(events.at(-1)).toBe(`close:${firstID}`)
    } finally {
      unregister()
    }
  })

  test("pins interactive artifacts by session+artifact identity and tracks single-owner tab", () => {
    const opened: string[] = []
    const unregister = registerRightDockArtifactPresenter({
      openTab: (tabID) => opened.push(tabID),
      closeTab: (tabID) => removeRightDockArtifactTab(tabID),
    })
    try {
      const tabID = openInteractiveArtifactInRightDock({
        sessionID: "ses_1",
        artifactID: "art_1",
        directory: "/repo",
        title: "Sales Dashboard",
        part: { type: "interactive-artifact", sessionID: "ses_1", artifactID: "art_1" },
      })
      expect(pinnedInteractiveArtifactTabID("ses_1", "art_1", "/repo")).toBe(tabID)

      focusRightDockArtifactTab(tabID)
      expect(opened).toEqual([tabID, tabID])

      removeRightDockArtifactTab(tabID)
      expect(rightDockArtifacts()).toEqual([])
    } finally {
      unregister()
    }
  })
})

test("interactive snapshots with identical session and artifact IDs belong to their own projects", () => {
  for (const directory of ["/repo/a", "/repo/b"]) {
    openInteractiveArtifactInRightDock({
      directory, sessionID: "session", artifactID: "chart", title: "Chart", part: { directory },
    })
  }
  expect(rightDockArtifacts().map((entry) => entry.kind === "interactive" && entry.part))
    .toEqual([{ directory: "/repo/a" }, { directory: "/repo/b" }])
})
