import { describe, expect, test } from "bun:test"
import {
  parsePersistedRightDockProjectState,
  parsePersistedRightDockRecords,
  rightDockPersistenceProjectKey,
  serializeRightDockSnapshot,
} from "../src/services/right-dock-persistence"
import type { RightDockTab } from "../src/store/right-dock"

describe("right dock persistence serialization and parsing", () => {
  test("produces stable server+project keys across trailing slashes and path separators", () => {
    const keyA = rightDockPersistenceProjectKey("http://127.0.0.1:4096/", "D:\\Repo\\Demo\\")
    const keyB = rightDockPersistenceProjectKey("http://127.0.0.1:4096", "d:/repo/demo")
    expect(keyA).toBe(keyB)
    expect(keyA.length).toBeGreaterThan(0)
  })

  test("serializes restorable tabs, pinned state, terminal pty metadata, and active index while omitting ephemeral tabs", () => {
    const tabs: RightDockTab[] = [
      { id: "explorer", panel: "explorer", pinned: true },
      { id: "file:1", panel: "file", pinned: false },
      { id: "file:attachment", panel: "file" },
      { id: "terminal:1", panel: "terminal", profileID: "pwsh", ptyID: "pty-99", title: "Dev Server" },
      { id: "browser:1", panel: "browser", initialUrl: "http://127.0.0.1:3000" },
      { id: "side-chat", panel: "side-chat" },
    ]

    const snapshot = serializeRightDockSnapshot({
      open: true,
      expanded: true,
      activeTabID: "terminal:1",
      splitTabID: "file:1",
      splitRatio: 0.62,
      tabs,
      fileTargetForTab: (tabID) => {
        if (tabID === "file:1") return { path: "src/index.ts" }
        if (tabID === "file:attachment") return { path: "clip.png", attachment: { id: "att-1" } }
        return undefined
      },
      browserUrlForTab: (tabID) => (tabID === "browser:1" ? "http://127.0.0.1:3000/dashboard" : undefined),
      terminalInfoForTab: (tabID) =>
        tabID === "terminal:1" ? { profileID: "pwsh", ptyID: "pty-99", title: "Dev Server" } : undefined,
    })

    expect(snapshot.open).toBe(true)
    expect(snapshot.expanded).toBe(true)
    expect(snapshot.activeTabIndex).toBe(2)
    expect(snapshot.splitTabIndex).toBe(1)
    expect(snapshot.splitRatio).toBe(0.62)
    expect(snapshot.tabs).toEqual([
      { kind: "panel", panel: "explorer", pinned: true },
      { kind: "file", path: "src/index.ts" },
      { kind: "terminal", profileID: "pwsh", ptyID: "pty-99", title: "Dev Server" },
      { kind: "browser", url: "http://127.0.0.1:3000/dashboard" },
    ])

    const reparsed = parsePersistedRightDockProjectState(JSON.parse(JSON.stringify(snapshot)))
    expect(reparsed).toEqual(snapshot)
  })

  test("clamps out-of-range activeTabIndex and retains newest projects within record budget", () => {
    const parsed = parsePersistedRightDockProjectState({
      open: false,
      expanded: true,
      activeTabIndex: 99,
      tabs: [{ kind: "panel", panel: "search" }],
      updatedAt: 1000,
    })
    expect(parsed).toEqual({
      open: false,
      expanded: false,
      activeTabIndex: 0,
      tabs: [{ kind: "panel", panel: "search" }],
      updatedAt: 1000,
    })

    const many: Record<string, unknown> = {}
    for (let i = 0; i < 45; i += 1) {
      many[`p:${i}`] = { open: true, expanded: false, activeTabIndex: 0, tabs: [], updatedAt: i }
    }
    const bounded = parsePersistedRightDockRecords(many)
    expect(Object.keys(bounded)).toHaveLength(40)
    expect(bounded["p:44"]?.updatedAt).toBe(44)
    expect(bounded["p:5"]?.updatedAt).toBe(5)
  })
})
