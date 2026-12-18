import { afterEach, describe, expect, test } from "bun:test"
import {
  openRightDockTab,
  popClosedRightDockTab,
  reconcileRightDockForContextChange,
  recordClosedRightDockTab,
  removeRightDockTabs,
  reorderRightDockTab,
  resetRightDockStoreForTest,
  restoreRightDockLayout,
  rightDockActiveTab,
  rightDockActiveTabID,
  rightDockAllClosableTabIDs,
  rightDockClosedHistory,
  rightDockExpanded,
  rightDockOpen,
  rightDockOtherClosableTabIDs,
  rightDockRightClosableTabIDs,
  rightDockTabs,
  selectAdjacentRightDockTab,
  selectRightDockTabByIndex,
  setRightDockExpanded,
  setRightDockVisible,
  toggleRightDockExpanded,
  toggleRightDockTabPinned,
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
      id: "diff",
      panel: "diff",
      title: "Review",
      payload: { kind: "panel", panel: "diff" },
    })
    expect(rightDockClosedHistory()).toHaveLength(1)
    expect(popClosedRightDockTab()?.id).toBe("diff")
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

  test("restores persisted layout with pinned partition order, active tab, and expanded state", () => {
    restoreRightDockLayout({
      open: true,
      expanded: true,
      tabs: [
        { id: "search", panel: "search" },
        { id: "terminal:1", panel: "terminal", profileID: "pwsh", pinned: true },
        { id: "file:1", panel: "file" },
      ],
      activeTabID: "file:1",
    })
    expect(rightDockOpen()).toBe(true)
    expect(rightDockExpanded()).toBe(true)
    expect(rightDockTabs().map((t) => t.id)).toEqual(["terminal:1", "search", "file:1"])
    expect(rightDockActiveTabID()).toBe("file:1")
  })
})
