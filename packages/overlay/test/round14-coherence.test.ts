import { describe, expect, test } from "bun:test"
import { presentCommandPaletteEntries } from "../src/components/command-palette-grouping"
import { isRsiEvaluationModelMissing } from "../src/components/settings/rsi-presentation"
import {
  listenSessionRewindForkOpen,
  requestSessionRewindForkOpen,
  type SessionRewindForkOpenRequest,
} from "../src/services/rewind"
import {
  replaceWorkspaceLocation,
  WorkspaceLocationError,
  workspaceLocationFromSearch,
} from "../src/services/workspace-location"

describe("Round 14 coherence contracts", () => {
  test("R14-03: session rewind fork navigation dispatches parent and forked session cleanly", async () => {
    const previousWindow = globalThis.window
    const target = new EventTarget()
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
      },
    })

    const received: SessionRewindForkOpenRequest[] = []
    let completed = false
    const unlisten = listenSessionRewindForkOpen(async (request) => {
      received.push(request)
      await Promise.resolve()
      completed = true
    })

    try {
      await requestSessionRewindForkOpen({
        parentSessionID: "ses_parent_14",
        forkedSession: {
          id: "ses_child_14",
          title: "BA-ALPHA-TURN (fork #2)",
          directory: "C:\\work\\repo-ba",
        },
      })
      expect(completed).toBe(true)
      expect(received).toEqual([
        {
          parentSessionID: "ses_parent_14",
          forkedSession: {
            id: "ses_child_14",
            title: "BA-ALPHA-TURN (fork #2)",
            directory: "C:\\work\\repo-ba",
          },
        },
      ])
    } finally {
      unlisten()
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: previousWindow,
      })
    }
  })

  test("R14-04: exact sidebar labels Missions and Chats rank first in command palette", () => {
    const entries = [
      {
        id: "settings:archive",
        label: "Archive",
        hint: "Settings",
        group: "Commands",
        keywords: "settings archive missions chats",
      },
      {
        id: "settings:general",
        label: "General",
        hint: "Settings",
        group: "Commands",
        keywords: "settings permissions general",
      },
      {
        id: "workspace:conversations",
        label: "Chats",
        hint: "Navigation",
        group: "Commands",
        keywords: "chats conversations home 对话 聊天 首页",
      },
      {
        id: "workspace:mission-board",
        label: "Missions",
        hint: "Track multi-step missions",
        group: "Commands",
        keywords: "missions mission board tasks 多步任务 任务看板 看板",
      },
    ]

    const missionsRanked = presentCommandPaletteEntries(entries, {
      groupOrder: ["Commands"],
      recentLimit: 9,
      query: "Missions",
    })
    expect(missionsRanked[0]?.id).toBe("workspace:mission-board")

    const chatsRanked = presentCommandPaletteEntries(entries, {
      groupOrder: ["Commands"],
      recentLimit: 9,
      query: "Chats",
    })
    expect(chatsRanked[0]?.id).toBe("workspace:conversations")

    const zhEntries = [
      {
        id: "settings:mission-skills",
        label: "多步任务技能",
        hint: "设置",
        group: "命令",
        keywords: "多步任务 技能",
      },
      {
        id: "workspace:mission-board",
        label: "多步任务",
        hint: "查看与管理全部多步任务",
        group: "命令",
        keywords: "missions 多步任务 任务看板",
      },
      {
        id: "workspace:conversations",
        label: "对话",
        hint: "导航",
        group: "命令",
        keywords: "chats 对话 聊天",
      },
    ]
    const zhMissionsRanked = presentCommandPaletteEntries(zhEntries, {
      groupOrder: ["命令"],
      recentLimit: 9,
      query: "多步任务",
    })
    expect(zhMissionsRanked[0]?.id).toBe("workspace:mission-board")

    const zhChatsRanked = presentCommandPaletteEntries(zhEntries, {
      groupOrder: ["命令"],
      recentLimit: 9,
      query: "对话",
    })
    expect(zhChatsRanked[0]?.id).toBe("workspace:conversations")
  })

  test("R14-07: Artifact Space URL location preserves and validates search query parameter q", () => {
    const parsed = workspaceLocationFromSearch(
      "?surface=space&directory=C%3A%5Cwork%5Crepo-ba&category=spreadsheet&entryID=art_14&q=Ledger+14",
    )
    expect(parsed).toEqual({
      kind: "space",
      directory: "C:\\work\\repo-ba",
      category: "spreadsheet",
      entryID: "art_14",
      search: "Ledger 14",
    })

    expect(() => workspaceLocationFromSearch("?surface=mission-board&q=Ledger")).toThrow(WorkspaceLocationError)
    expect(() => workspaceLocationFromSearch("?q=Ledger")).toThrow(WorkspaceLocationError)

    const previousWindow = globalThis.window
    let currentHref = "http://127.0.0.1:17889/ui/"
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: {
          get href() {
            return currentHref
          },
        },
        history: {
          state: null,
          replaceState(_state: unknown, _title: string, nextUrl: string) {
            currentHref = nextUrl
          },
        },
      },
    })

    try {
      replaceWorkspaceLocation({
        kind: "space",
        directory: "C:\\work\\repo-ba",
        category: "spreadsheet",
        search: "zz-no-card-14",
      })
      const roundTripped = workspaceLocationFromSearch(new URL(currentHref).search)
      expect(roundTripped).toEqual({
        kind: "space",
        directory: "C:\\work\\repo-ba",
        category: "spreadsheet",
        search: "zz-no-card-14",
      })
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: previousWindow,
      })
    }
  })

  test("R14-08: Evolution evaluation model readiness flags missing model only after config loads", () => {
    expect(isRsiEvaluationModelMissing({ configLoaded: false, configuredModel: undefined })).toBe(false)
    expect(isRsiEvaluationModelMissing({ configLoaded: true, configuredModel: undefined })).toBe(true)
    expect(isRsiEvaluationModelMissing({ configLoaded: true, configuredModel: "   " })).toBe(true)
    expect(isRsiEvaluationModelMissing({ configLoaded: true, configuredModel: "deepseek/deepseek-flash" })).toBe(false)
  })
})
