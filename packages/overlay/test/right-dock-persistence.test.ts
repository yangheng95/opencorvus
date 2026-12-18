import { describe, expect, test } from "bun:test"
import {
  loadPersistedRightDockLayout,
  parsePersistedRightDockLayout,
  persistedTabKey,
  rightDockPersistenceStorageKey,
  savePersistedRightDockLayout,
  type PersistedRightDockLayout,
} from "../src/services/right-dock-persistence"

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

describe("right-dock-persistence", () => {
  test("round-trips project-scoped layout with pinned flags, expanded state, and active tab key", () => {
    const storage = memoryStorage()
    const layout: PersistedRightDockLayout = {
      version: 1,
      open: true,
      expanded: true,
      tabs: [
        { kind: "panel", panel: "explorer", pinned: true },
        { kind: "file", path: "src/main.ts", pinned: true },
        { kind: "terminal", profileID: "pwsh" },
        { kind: "browser", url: "https://example.com/docs" },
      ],
      activeKey: persistedTabKey({ kind: "file", path: "src/main.ts" }),
    }
    expect(savePersistedRightDockLayout("http://127.0.0.1:7878/", "/repo/project", layout, storage)).toBe(true)
    const loaded = loadPersistedRightDockLayout("http://127.0.0.1:7878", "/repo/project", storage)
    expect(loaded).toEqual(layout)
  })

  test("normalizes server URL and project directory into stable storage keys", () => {
    expect(rightDockPersistenceStorageKey("http://127.0.0.1:7878/", "C:\\Repo\\App\\")).toBe(
      rightDockPersistenceStorageKey("http://127.0.0.1:7878", "c:/repo/app"),
    )
    expect(rightDockPersistenceStorageKey("http://127.0.0.1:7878", "   ")).toBeNull()
  })

  test("sanitizes corrupted or transient tab entries during parsing", () => {
    const raw = JSON.stringify({
      version: 1,
      open: false,
      expanded: true,
      tabs: [
        { kind: "panel", panel: "search" },
        { kind: "panel", panel: "subagent" },
        { kind: "file", path: "src/app.ts" },
        { kind: "file", path: "src/app.ts" },
        { kind: "browser", url: "javascript:alert(1)" },
        { kind: "browser", url: "https://opencorvus.ai" },
      ],
      activeKey: "panel:subagent",
    })
    const parsed = parsePersistedRightDockLayout(raw)
    expect(parsed).toEqual({
      version: 1,
      open: false,
      expanded: false,
      tabs: [
        { kind: "panel", panel: "search" },
        { kind: "file", path: "src/app.ts" },
        { kind: "browser", url: "https://opencorvus.ai" },
      ],
    })
  })
})
