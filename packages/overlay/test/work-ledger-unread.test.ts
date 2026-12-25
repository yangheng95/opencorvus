import { appStore, setAppStore } from "../src/store/app"
import { apiPrincipal, configure } from "../src/services/api-state"
import { afterEach, beforeEach, expect, test } from "bun:test"
import type { WorkLedgerChatRow, WorkLedgerMissionRow, WorkLedgerTaskRow } from "../src/services/work-ledger"
import {
  __resetWorkLedgerUnreadForTest,
  isWorkLedgerRowUnread,
  markWorkLedgerRowSeen,
  syncWorkLedgerUnreadBaseline,
} from "../src/services/work-ledger-unread"

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, String(value))
    },
  }
}

const originalStorage = (globalThis as { localStorage?: Storage }).localStorage

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  })
  __resetWorkLedgerUnreadForTest({ clearStorage: true })
})

afterEach(() => {
  __resetWorkLedgerUnreadForTest({ clearStorage: true })
  if (originalStorage === undefined) {
    delete (globalThis as { localStorage?: Storage }).localStorage
  } else {
    Object.defineProperty(globalThis, "localStorage", {
      value: originalStorage,
      configurable: true,
      writable: true,
    })
  }
})

function chatRow(overrides: Partial<WorkLedgerChatRow> = {}): WorkLedgerChatRow {
  return {
    kind: "chat",
    experience: "chat",
    id: "ses_1",
    sessionID: "ses_1",
    title: "Chat 1",
    directory: "/repo",
    created: 100,
    started: 100,
    updated: 100,
    pinned: false,
    status: "idle",
    ...overrides,
  }
}

function taskRow(overrides: Partial<WorkLedgerTaskRow> = {}): WorkLedgerTaskRow {
  return {
    kind: "task",
    id: "tsk_1",
    title: "Task 1",
    description: "Run task",
    directory: "/repo",
    created: 100,
    started: 100,
    updated: 100,
    pinned: false,
    cancellationStatus: "none",
    activityStatus: "inactive",
    priority: "normal",
    source: "right-sidebar-conversation",
    productPillar: "work",
    pendingInteractions: 0,
    ...overrides,
  }
}

function missionRow(overrides: Partial<WorkLedgerMissionRow> = {}): WorkLedgerMissionRow {
  return {
    kind: "mission",
    id: "mission-1",
    missionID: "mission-1",
    sessionID: "ses_mission_1",
    title: "Mission 1",
    directory: "/repo",
    created: 100,
    started: 100,
    updated: 100,
    pinned: false,
    interruptible: false,
    outcome: null,
    productPillar: "work",
    taskStats: { total: 0, running: 0, inactive: 0 },
    pendingInteractions: 0,
    tasks: [],
    ...overrides,
  }
}

test("initial server baseline suppresses historical rows and lights up every subsequent settled turn", () => {
  const server = "http://127.0.0.1:4096"
  const oldChat = chatRow({ id: "ses_old", sessionID: "ses_old", lastSettledAt: 1_000 })
  const oldTask = taskRow({ id: "tsk_old", lastSettledAt: 1_200 })
  const oldMission = missionRow({
    id: "mission-old",
    missionID: "mission-old",
    lastSettledAt: 1_500,
    tasks: [
      {
        ...taskRow({ id: "tsk_child", lastSettledAt: 1_500 }),
        missionID: "mission-old",
        missionSessionID: "ses_mission_1",
      },
    ],
  })

  // First load initializes server-clock baseline at 1_500.
  syncWorkLedgerUnreadBaseline([oldChat, oldTask, oldMission], server)
  expect(isWorkLedgerRowUnread(oldChat, server)).toBe(false)
  expect(isWorkLedgerRowUnread(oldTask, server)).toBe(false)
  expect(isWorkLedgerRowUnread(oldMission, server)).toBe(false)

  // Turn 1 settles on oldChat after baseline -> becomes unread.
  const chatTurn1 = { ...oldChat, lastSettledAt: 2_000 }
  expect(isWorkLedgerRowUnread(chatTurn1, server)).toBe(true)

  // While running, active status takes priority over unread dot.
  expect(isWorkLedgerRowUnread({ ...chatTurn1, status: "active" }, server)).toBe(false)

  // Viewing marks turn 1 seen; turn 2 settling later lights up again.
  markWorkLedgerRowSeen(chatTurn1, server)
  expect(isWorkLedgerRowUnread(chatTurn1, server)).toBe(false)

  const chatTurn2 = { ...oldChat, lastSettledAt: 3_000 }
  expect(isWorkLedgerRowUnread(chatTurn2, server)).toBe(true)

  // Reloading from localStorage preserves both baseline and seen watermarks.
  __resetWorkLedgerUnreadForTest({ clearStorage: false })
  expect(isWorkLedgerRowUnread(chatTurn1, server)).toBe(false)
  expect(isWorkLedgerRowUnread(chatTurn2, server)).toBe(true)
})

test("unread watermarks isolate servers and raise baseline when pruning bounded entries", () => {
  const serverA = "http://127.0.0.1:4096/"
  const serverB = "http://127.0.0.1:14897"

  syncWorkLedgerUnreadBaseline([], serverA)
  syncWorkLedgerUnreadBaseline([], serverB)

  const row1 = chatRow({ id: "ses_1", sessionID: "ses_1", lastSettledAt: 100 })
  const row2 = chatRow({ id: "ses_2", sessionID: "ses_2", lastSettledAt: 200 })
  const row3 = chatRow({ id: "ses_3", sessionID: "ses_3", lastSettledAt: 300 })

  expect(isWorkLedgerRowUnread(row1, serverA)).toBe(true)
  expect(isWorkLedgerRowUnread(row1, serverB)).toBe(true)

  markWorkLedgerRowSeen(row1, serverA, { maxEntries: 2 })
  expect(isWorkLedgerRowUnread(row1, serverA)).toBe(false)
  expect(isWorkLedgerRowUnread(row1, serverB)).toBe(true)

  // Marking row2 and row3 with maxEntries=2 evicts row1 (100) and raises baselineAt to 100,
  // so evicted row1 stays seen while a newer turn (400) becomes unread.
  markWorkLedgerRowSeen(row2, serverA, { maxEntries: 2 })
  markWorkLedgerRowSeen(row3, serverA, { maxEntries: 2 })
  expect(isWorkLedgerRowUnread(row1, serverA)).toBe(false)
  expect(isWorkLedgerRowUnread(row2, serverA)).toBe(false)
  expect(isWorkLedgerRowUnread(row3, serverA)).toBe(false)
  expect(isWorkLedgerRowUnread({ ...row1, lastSettledAt: 400 }, serverA)).toBe(true)
})

test("same endpoint separates accounts and reconciles concurrent acknowledgements before writes", () => {
  const endpoint = "http://127.0.0.1:4096"
  const original = apiPrincipal()
  const paths = appStore.enginePaths
  try {
    configure({ username: "ledger-first" })
    syncWorkLedgerUnreadBaseline([], endpoint)
    const one = chatRow({ id: "one", lastSettledAt: 10 })
    const two = chatRow({ id: "two", lastSettledAt: 20 })
    const key = localStorage.key(0)!
    const peer = JSON.parse(localStorage.getItem(key)!)
    markWorkLedgerRowSeen(one, endpoint)
    peer[Object.keys(peer)[0]].seenSettledAt["chat:two"] = 20
    localStorage.setItem(key, JSON.stringify(peer))
    markWorkLedgerRowSeen(chatRow({ id: "third", lastSettledAt: 30 }), endpoint)
    __resetWorkLedgerUnreadForTest()
    const persisted = JSON.parse(localStorage.getItem(key)!)
    expect(persisted[Object.keys(peer)[0]].seenSettledAt).toEqual({ "chat:one": 10, "chat:two": 20, "chat:third": 30 })
    setAppStore("enginePaths", { database: "/other/database", data: "/other", home: "/other" })
    syncWorkLedgerUnreadBaseline([], endpoint)
    expect(isWorkLedgerRowUnread(one, endpoint)).toBe(true)
    setAppStore("enginePaths", paths)
    configure({ username: "ledger-second" })
    syncWorkLedgerUnreadBaseline([], endpoint)
    expect([one, two].filter(row => isWorkLedgerRowUnread(row, endpoint))).toEqual([one, two])
  } finally {
    setAppStore("enginePaths", paths)
    configure({ username: original })
  }
})
