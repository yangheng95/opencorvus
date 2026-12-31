import { neutralBrowserTab } from "../src/store/right-dock"
import { createRightDockController } from "../src/services/right-dock-controller"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { describe, expect, test } from "bun:test"
import {
  loadPersistedRightDockProjectState,
  type PersistedRightDockProjectState,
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

const saved: PersistedRightDockProjectState = {
  open: true, expanded: true, activeTabIndex: 2, splitTabIndex: 3, splitRatio: 0.45, updatedAt: 100,
  tabs: [{ kind: "panel", panel: "search" }, { kind: "file", path: "deleted" },
    { kind: "file", path: "readable" }, { kind: "panel", panel: "goals" }],
}

function project(directory: string) {
  return { directory, serverUrl: "http://local", authority: captureApiAuthority() }
}

test("restoration maps actual file admissions to saved active and split indices", async () => {
  const registered: string[] = []
  const layout: unknown[] = []
  const dock = createRightDockController({
    canRestore: () => true,
    openTab: item => item.kind === "panel" ? item.panel : item.kind,
    openFile: async item => item.path === "readable",
    registerFile: item => {
      registered.push(item.path)
      return "file:" + item.path
    },
    restoreLayout: (state, active, split) => layout.push(active, split, state.splitRatio),
  }, async () => saved)
  await dock.select(project("A"))
  expect(registered).toEqual(["readable"])
  expect(layout).toEqual(["file:readable", "goals", 0.45])
})

test("project navigation reveals the main panel and keeps the saved split layout intact", async () => {
  const displays: unknown[] = []
  const dock = createRightDockController({
    canRestore: () => true,
    openTab: tab => tab.kind === "panel" ? tab.panel : tab.kind,
    openFile: async tab => tab.path === "readable",
    registerFile: tab => tab.path,
    restoreLayout(state, active, split) {
      displays.push([state.open, state.expanded, active, split, state.splitRatio])
    },
  }, async () => saved)
  await dock.select(project("north"))
  await dock.select(project("south"))
  await dock.select(project("north"))
  await dock.select(project(""))
  await dock.select(project("north"))
  expect(displays).toEqual([
    [true, true, "readable", "goals", 0.45],
    [true, false, "readable", "goals", 0.45],
    [true, false, "readable", "goals", 0.45],
    [true, false, "readable", "goals", 0.45],
  ])
  expect(saved.expanded).toBe(true)
})

test("switching flushes the scheduled project snapshot before the next read, retiring late opens", async () => {
  const log: unknown[] = []
  const file = Promise.withResolvers<boolean>()
  const started = Promise.withResolvers<void>()
  const dock = createRightDockController({
    canRestore: () => true,
    openTab: item => item.kind,
    openFile: () => { started.resolve(); return file.promise },
    registerFile: item => { log.push(item.path); return item.path },
    restoreLayout: () => log.push("restored"),
  }, async (_, dir) => {
    log.push("read " + dir)
    return dir === "B" ? saved : null
  }, async (_, dir, state) => { log.push([dir, state.updatedAt]) })
  await dock.select(project("A"))
  dock.schedule(project("A"), { ...saved, expanded: false, updatedAt: 1 })
  dock.schedule(project("A"), { ...saved, updatedAt: 2 })
  const b = dock.select(project("B"))
  await started.promise
  dock.schedule(project("B"), saved)
  await dock.select(project("C"))
  file.resolve(true)
  await b
  dock.schedule(project("C"), saved)
  renewApiAuthority()
  await dock.select(project("C"))
  dock.schedule(project("C"), { ...saved, updatedAt: 3 })
  dock.dispose()
  expect(log).toEqual(["read A", ["A", 2], "read B", "read C", "read C", ["C", 3]])
})

test("reconnecting an unchanged page preserves the other page's layout until a local layout edit", async () => {
  const records = new Map<string, PersistedRightDockProjectState>()
  const createPage = () => createRightDockController({
    canRestore: () => false,
    openTab: item => item.kind,
    openFile: async () => true,
    registerFile: item => item.path,
    restoreLayout() {},
  }, async (_, dir) => records.get(dir) ?? null, async (_, dir, state) => { records.set(dir, state) })
  const earlier = createPage()
  const later = createPage()
  const north = project("north")
  const south = project("south")
  const narrow = { ...saved, expanded: false, updatedAt: 1 }
  const wide = { ...saved, updatedAt: 2 }
  await earlier.select(north)
  earlier.schedule(north, narrow)
  await earlier.select()
  await later.select(north)
  later.schedule(north, wide)
  await later.select(south)
  later.schedule(south, narrow)
  await later.select()

  const reconnect = earlier.select(north)
  earlier.schedule(north, { ...narrow, updatedAt: 3 })
  await reconnect
  await earlier.select()
  expect(records.get("north")).toEqual(wide)
  expect(records.get("south")).toEqual(narrow)

  await earlier.select(north)
  const edited = { ...narrow, splitRatio: 0.62, updatedAt: 4 }
  earlier.schedule(north, edited)
  await earlier.select()
  expect(records.get("north")).toEqual(edited)
})

test("a passively restored layout also keeps the latest shared record on reconnect", async () => {
  const scope = project("restored")
  let record = saved
  let restored: PersistedRightDockProjectState | undefined
  const dock = createRightDockController({
    canRestore: () => !restored,
    openTab: item => item.kind,
    openFile: async () => true,
    registerFile: item => item.path,
    restoreLayout(state) {
      restored = state
      dock.schedule(scope, state)
    },
  }, async () => record, async (_, _dir, state) => { record = state })
  await dock.select(scope)
  expect(restored).toEqual(saved)
  await dock.select()
  const otherEdit = { ...saved, activeTabIndex: 0, updatedAt: 200 }
  record = otherEdit
  const reconnect = dock.select(scope)
  dock.schedule(scope, { ...saved, updatedAt: 300 })
  await reconnect
  await dock.select()
  expect(record).toEqual(otherEdit)
})

test("failed IndexedDB open is retried by the next project read", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB")
  let opens = 0
  const records = { [rightDockPersistenceProjectKey("server", "D:/project")]: saved }
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {
    open() {
      if (++opens === 1) throw new Error("storage temporarily unavailable")
      const request = {
        result: { transaction: () => ({ objectStore: () => ({ get() {
          const read = { result: records, onsuccess: () => {} }
          queueMicrotask(() => read.onsuccess())
          return read
        } }) }) },
        onsuccess: () => {},
      }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  } })
  try {
    await loadPersistedRightDockProjectState("server", "D:/project")
    expect(await loadPersistedRightDockProjectState("server", "D:/project")).toEqual(saved)
    expect(opens).toBe(2)
  } finally {
    if (original) Object.defineProperty(globalThis, "indexedDB", original)
    else Reflect.deleteProperty(globalThis, "indexedDB")
  }
})

test("neutral pinned references coexist with restored file and terminal layouts on return", async () => {
  const browser: RightDockTab = { id: "browser:kept", panel: "browser", pinned: true }
  const layouts: unknown[] = []
  let tabs: RightDockTab[] = []
  const dock = createRightDockController({
    canRestore: () => tabs.every(neutralBrowserTab),
    openTab: item => {
      tabs.push({ id: item.kind, panel: "terminal" })
      return item.kind
    },
    openFile: async () => true,
    registerFile: item => {
      tabs.push({ id: item.path, panel: "file" })
      return item.path
    },
    restoreLayout: (_, active, split) => layouts.push([tabs.map(tab => tab.id), active, split]),
  }, async (_, directory) => ({ ...saved, activeTabIndex: 0, splitTabIndex: 1,
    tabs: [{ kind: "file", path: directory }, { kind: "terminal" }] }))
  for (const dir of ["A", "B", "A"]) {
    tabs = [browser]
    await dock.select(project(dir))
  }
  expect(layouts).toEqual(["A", "B", "A"].map(dir => [["browser:kept", dir, "terminal"], dir, "terminal"]))
})
