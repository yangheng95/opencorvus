import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { afterEach, describe, expect, test } from "bun:test"
import {
  closeRightDockSplit,
  isRightDockTabVisible,
  openRightDockSplitTab,
  openRightDockTab,
  closedTabScope,
  popClosedRightDockTab,
  reconcileRightDockForContextChange,
  recordClosedRightDockTab,
  removeRightDockTabs,
  reorderRightDockTab,
  resetRightDockStoreForTest,
  rightDockActiveTab,
  rightDockActiveTabID,
  rightDockAllClosableTabIDs,
  rightDockClosedHistory,
  rightDockExpanded,
  rightDockOpen,
  rightDockOtherClosableTabIDs,
  rightDockRightClosableTabIDs,
  rightDockSplitRatio,
  rightDockSplitRole,
  rightDockSplitTabID,
  rightDockTabs,
  selectAdjacentRightDockTab,
  selectRightDockTab,
  selectRightDockTabByIndex,
  setRightDockExpanded,
  setRightDockSplitRatio,
  setRightDockVisible,
  swapRightDockSplitPanes,
  toggleRightDockExpanded,
  toggleRightDockSplit,
  toggleRightDockTabPinned,
  updateRightDockTab,
} from "../src/store/right-dock"

afterEach(() => {
  resetRightDockStoreForTest()
})

describe("right-dock store", () => {
  test("manages opening, deduplicating, activating, adjacent cycling, and index selection", () => {
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "terminal:1", panel: "terminal", profileID: "pwsh" })
    openRightDockTab({ id: "search", panel: "search" })
    openRightDockTab({ id: "explorer", panel: "explorer" })

    expect(rightDockOpen()).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["explorer", "terminal:1", "search"])
    expect(rightDockActiveTabID()).toBe("explorer")

    expect(selectAdjacentRightDockTab(1)).toBe("terminal:1")
    expect(selectAdjacentRightDockTab(-1)).toBe("explorer")
    expect(selectAdjacentRightDockTab(-1)).toBe("search")
    expect(selectRightDockTabByIndex(1)).toBe("terminal:1")
    expect(rightDockActiveTab()?.panel).toBe("terminal")
  })

  test("keeps pinned tabs contiguous on the left and protects them from batch close actions", () => {
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "diff", panel: "diff" })
    openRightDockTab({ id: "terminal:1", panel: "terminal" })
    openRightDockTab({ id: "search", panel: "search" })

    expect(toggleRightDockTabPinned("terminal:1")).toBe(true)
    expect(rightDockTabs().map((t) => [t.id, Boolean(t.pinned)])).toEqual([
      ["terminal:1", true],
      ["explorer", false],
      ["diff", false],
      ["search", false],
    ])

    expect(toggleRightDockTabPinned("search")).toBe(true)
    expect(rightDockTabs().map((t) => [t.id, Boolean(t.pinned)])).toEqual([
      ["terminal:1", true],
      ["search", true],
      ["explorer", false],
      ["diff", false],
    ])

    expect(rightDockOtherClosableTabIDs("explorer")).toEqual(["diff"])
    expect(rightDockRightClosableTabIDs("terminal:1")).toEqual(["explorer", "diff"])
    expect(rightDockAllClosableTabIDs()).toEqual(["explorer", "diff"])

    expect(toggleRightDockTabPinned("terminal:1")).toBe(false)
    expect(rightDockTabs().map((t) => [t.id, Boolean(t.pinned)])).toEqual([
      ["search", true],
      ["terminal:1", false],
      ["explorer", false],
      ["diff", false],
    ])
  })

  test("reorders tabs within pinned and unpinned partitions and clamps cross-partition drops", () => {
    openRightDockTab({ id: "a", panel: "explorer" })
    openRightDockTab({ id: "b", panel: "search" })
    openRightDockTab({ id: "c", panel: "diff" })
    openRightDockTab({ id: "d", panel: "deliveries" })
    toggleRightDockTabPinned("a")
    toggleRightDockTabPinned("b")

    expect(reorderRightDockTab("b", "a", "before")).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["b", "a", "c", "d"])

    expect(reorderRightDockTab("d", "c", "before")).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["b", "a", "d", "c"])

    // Unpinned tab dropped onto pinned tab clamps to start of unpinned partition
    expect(reorderRightDockTab("c", "b", "before")).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["b", "a", "c", "d"])
  })

  test("records and pops bounded closed-tab history and selects neighbor on removal", () => {
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "search", panel: "search" })
    openRightDockTab({ id: "diff", panel: "diff" })

    const removed = removeRightDockTabs((tab) => tab.id === "diff")
    expect(removed.map((t) => t.id)).toEqual(["diff"])
    expect(rightDockActiveTabID()).toBe("search")

    recordClosedRightDockTab({
      ...closedTabScope("/repo"),
      id: "diff",
      panel: "diff",
      title: "Review",
      payload: { kind: "panel", panel: "diff" },
    }, "/repo")
    expect(rightDockClosedHistory()).toHaveLength(1)
    expect(popClosedRightDockTab("/repo")?.id).toBe("diff")
    expect(rightDockClosedHistory()).toHaveLength(0)
  })

  test("focus expanded mode opens the dock and resets cleanly when dock closes", () => {
    expect(rightDockOpen()).toBe(false)
    expect(rightDockExpanded()).toBe(false)

    toggleRightDockExpanded()
    expect(rightDockOpen()).toBe(true)
    expect(rightDockExpanded()).toBe(true)

    setRightDockVisible(false)
    expect(rightDockOpen()).toBe(false)
    expect(rightDockExpanded()).toBe(false)

    setRightDockExpanded(true)
    expect(rightDockOpen()).toBe(true)
    expect(rightDockExpanded()).toBe(true)
  })

  test("reconciles same-project vs project-changed switches without discarding workspace tools", () => {
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "terminal:1", panel: "terminal" })
    openRightDockTab({ id: "artifact:1", panel: "artifact" })
    openRightDockTab({ id: "subagent", panel: "subagent" })
    openRightDockTab({ id: "browser:docs", panel: "browser", initialUrl: "https://example.com" })
    openRightDockTab({ id: "browser", panel: "browser", taskPreview: true })
    toggleRightDockTabPinned("browser:docs")

    const sameProjectRemoved = reconcileRightDockForContextChange({ scope: "same-project" })
    expect(sameProjectRemoved.map((t) => t.id)).toEqual(["artifact:1", "subagent", "browser"])
    expect(rightDockOpen()).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["browser:docs", "explorer", "terminal:1"])

    const projectChangedRemoved = reconcileRightDockForContextChange({ scope: "project-changed" })
    expect(projectChangedRemoved.map((t) => t.id)).toEqual(["explorer", "terminal:1"])
    expect(rightDockTabs().map((t) => t.id)).toEqual(["browser:docs"])
    expect(rightDockOpen()).toBe(true)
  })

  test("updates tab metadata in-place and returns false on idempotent no-op patches", () => {
    openRightDockTab({ id: "terminal:1", panel: "terminal", profileID: "pwsh" })
    expect(updateRightDockTab("terminal:1", { ptyID: "pty-1", title: "Build Shell" })).toBe(true)
    expect(rightDockTabs()[0]).toMatchObject({ id: "terminal:1", ptyID: "pty-1", title: "Build Shell" })
    const snapshot = rightDockTabs()
    expect(updateRightDockTab("terminal:1", { ptyID: "pty-1", title: "Build Shell" })).toBe(false)
    expect(rightDockTabs()).toBe(snapshot)
  })

  test("manages split pane lifecycle, ratio clamping, swapping, selection invariant, and tab removal", () => {
    openRightDockTab({ id: "explorer", panel: "explorer" })
    openRightDockTab({ id: "terminal:1", panel: "terminal" })
    openRightDockTab({ id: "file:1", panel: "file" })

    expect(rightDockActiveTabID()).toBe("file:1")
    expect(toggleRightDockSplit()).toBe(true)
    expect(rightDockSplitTabID()).toBe("terminal:1")
    expect(isRightDockTabVisible("file:1")).toBe(true)
    expect(isRightDockTabVisible("terminal:1")).toBe(true)
    expect(isRightDockTabVisible("explorer")).toBe(false)
    expect(rightDockSplitRole("file:1")).toBe("primary")
    expect(rightDockSplitRole("terminal:1")).toBe("secondary")

    setRightDockSplitRatio(0.95)
    expect(rightDockSplitRatio()).toBe(0.75)
    setRightDockSplitRatio(0.1)
    expect(rightDockSplitRatio()).toBe(0.25)

    expect(swapRightDockSplitPanes()).toBe(true)
    expect(rightDockActiveTabID()).toBe("terminal:1")
    expect(rightDockSplitTabID()).toBe("file:1")

    // Selecting the split tab as primary swaps the former primary into secondary.
    expect(selectRightDockTab("file:1")).toBe(true)
    expect(rightDockActiveTabID()).toBe("file:1")
    expect(rightDockSplitTabID()).toBe("terminal:1")

    // Removing the split tab closes split mode cleanly.
    removeRightDockTabs((tab) => tab.id === "terminal:1")
    expect(rightDockSplitTabID()).toBeNull()

    expect(openRightDockSplitTab("explorer")).toBe(true)
    expect(rightDockSplitTabID()).toBe("explorer")
    closeRightDockSplit()
    expect(rightDockSplitTabID()).toBeNull()
  })
})

test("closed history retains exact project ownership across path aliases and connection changes", () => {
  const close = (directory: string, id: string) => recordClosedRightDockTab({
    ...closedTabScope(directory), id, panel: "file", payload: { kind: "file", target: { directory, path: id } },
  }, directory)
  close("C:\\Work", "one")
  expect(popClosedRightDockTab("c:/work/")?.id).toBe("one")
  close("/repo/a\\b", "old")
  close("/repo/a/b", "current")
  close("/repo/a\\b", "foreign")
  expect(popClosedRightDockTab("/repo/a/b")?.id).toBe("current")
  close("/repo", "original")
  renewApiAuthority()
  close("/repo", "renewed")
  expect(rightDockClosedHistory().map((item) => item.id)).toEqual(["renewed"])
})

test("project retirement and late artifact closes keep the new project's history intact", () => {
  const original = captureApiAuthority()
  recordClosedRightDockTab({
    ...closedTabScope("/a"), id: "old", panel: "diff", payload: { kind: "panel", panel: "diff" },
  }, "/a")
  reconcileRightDockForContextChange({ scope: "project-changed" })
  recordClosedRightDockTab({
    ...closedTabScope("/b"), id: "current", panel: "search", payload: { kind: "panel", panel: "search" },
  }, "/b")
  expect(rightDockClosedHistory().map(({ id }) => id)).toEqual(["current"])
  renewApiAuthority()
  recordClosedRightDockTab({
    ...closedTabScope("/b"), id: "new", panel: "diff", payload: { kind: "panel", panel: "diff" },
  }, "/b")
  recordClosedRightDockTab({
    ...closedTabScope("/b"), id: "late", panel: "artifact",
    payload: {
      kind: "artifact",
      entry: {
        kind: "interactive", key: "chart", tabID: "late", sessionID: "session", artifactID: "chart",
        authority: original, directory: "/b", title: "Chart", part: {}, iconName: "file-document",
      },
    },
  }, "/b")
  expect(popClosedRightDockTab("/b")?.id).toBe("new")
})
