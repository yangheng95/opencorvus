import { afterEach, describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createMcpStatus } from "../src/components/settings/skill-market/mcp-status"
import { createMcpAddDraft } from "../src/components/settings/skill-market/mcp-add-draft"
import { renewApiAuthority } from "../src/services/api-state"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { missionBoardStore, reloadMissionBoard, retireMissionBoardProjection } from "../src/services/mission-board"
import { cardTreeStore, setCardTreeStore, type CardNode } from "../src/store/card-tree"
import { markCardStatsDirty, flushCardStats } from "../src/store/card-tree-stats"
import { collectTodoSummary } from "../src/utils/card-tree"
import { bootstrapOverlaySettings, DEFAULT_SETTINGS, loadSettings, settingsStore } from "../src/store/settings"
import { parsePersistedOverlaySettings, validateOverlaySettings } from "../src/services/persisted-overlay-settings"
import { mergeBrowserOverlaySettings } from "../src/services/overlay-settings-storage"
import {
  projectComposerIntent, readCachedComposerIntent, rememberProjectComposerIntent, resetCachedComposerIntentsForTest,
} from "../src/services/project-composer-preferences"
import {
  captureComposerDraftRevision, composerDraftAttachments, composerDraftStore, launcherDraftTransfer,
  otherLauncherDrafts, takeLauncherDraft, workspaceComposerDraftKey,
} from "../src/services/composer-draft"
import { setAppStore } from "../src/store/app"
import { checkThemeContrast, tokenValues } from "../script/css-token-policy"
import { browserHost, fixtureRequest, nativeReceipt } from "./fixtures/host"
import { useDraftRecord } from "./fixtures/draft-record"
import { testPartOrderKey } from "./fixtures/timeline-order"

const ok = (body: unknown) => ({ ok: true, status: 200, headers: {}, body })

describe("connection-owned observations", () => {
  afterEach(() => {
    __setHostTransportForTest(undefined)
    retireMissionBoardProjection()
    setAppStore("mcp", "project", null)
  })

  test("project status and discovery settle together even when the next project uses the same name", async () => {
    let directory = "/a"
    const failed = new Error("Discovery unavailable")
    const late = Promise.withResolvers<void>()
    let count = 0
    __setHostTransportForTest(browserHost({ request: fixtureRequest(async request => {
      if (request.path === "mcp/project") return ok({ shared: { status: "connected" } })
      if (request.path !== "mcp/tools") throw new Error(request.path)
      const generation = ++count
      if (generation === 2) await late.promise
      if (generation === 3) throw failed
      return ok({ shared: [{ name: "tool-" + generation }] })
    }) }))
    const model = createRoot(() => createMcpStatus({
      currentDirectory: () => directory, sourceMatchesDirectory: value => value === directory,
      mcpPanelActive: () => true, refs: {},
    }))
    await model.refreshMcpStatus()
    model.toggleMcpToolsExpanded("shared")
    expect(model.mcpDiscovery()).toEqual({ status: "ready", tools: { shared: [{ name: "tool-1" }] } })
    const slow = model.refreshMcpStatus()
    directory = "/b"
    model.retireMcpStatus()
    await model.refreshMcpStatus()
    late.resolve()
    await slow
    expect([model.mcp(), model.mcpDiscovery(), [...model.expandedMcpToolServers()]]).toEqual([
      { shared: { status: "connected" } }, { status: "failed", error: failed }, [],
    ])
    await model.refreshMcpStatus()
    expect(model.mcpDiscovery()).toEqual({ status: "ready", tools: { shared: [{ name: "tool-4" }] } })
  })

  test("a later read in the same scope owns both the status and the tool inventory", async () => {
    const pending = Promise.withResolvers<void>()
    let statusCount = 0
    let inventoryCount = 0
    __setHostTransportForTest(browserHost({ request: fixtureRequest(async request => {
      if (request.path === "mcp/project") {
        return ok({ server: { status: ++statusCount === 1 ? "disabled" : "connected" } })
      }
      if (request.path !== "mcp/tools") throw new Error(request.path)
      const generation = ++inventoryCount
      if (generation === 1) await pending.promise
      return ok({ server: [{ name: "tool-" + generation }] })
    }) }))
    const model = createRoot(() => createMcpStatus({
      currentDirectory: () => "/project", sourceMatchesDirectory: value => value === "/project",
      mcpPanelActive: () => true, refs: {},
    }))
    const earlier = model.refreshMcpStatus()
    await model.refreshMcpStatus()
    pending.resolve()
    await earlier
    expect([model.mcp(), model.mcpDiscovery()]).toEqual([
      { server: { status: "connected" } }, { status: "ready", tools: { server: [{ name: "tool-2" }] } },
    ])
  })

  test("a retained add draft has one discard path and only the submitted token can retire it", () => {
    const [, setShowAddMcp] = createSignal(false)
    const openDraft = () => createRoot(() => createMcpAddDraft({
      selectedDirectory: () => "/add", mcpPanelActive: () => true, loading: () => false, refs: {}, setShowAddMcp,
    }))
    const first = openDraft()
    const empty = first.mcpForm()
    first.setMcpForm("credentialType", "bearer")
    first.setMcpForm("credentialSecret", "unsaved")
    const submitted = first.currentDraft()!
    const restored = openDraft()
    expect(restored.currentDraft()).toBe(submitted)
    restored.setMcpForm("name", "revised")
    first.discard(submitted)
    expect(restored.mcpForm()).toMatchObject({ name: "revised", credentialType: "bearer", credentialSecret: "unsaved" })
    restored.dismissMcpAddForm()
    expect([restored.mcpForm(), openDraft().mcpForm()]).toEqual([empty, empty])
    first.setMcpForm("name", "submitted")
    expect(first.discard(first.currentDraft()!)).toBe(true)
    expect(restored.mcpForm()).toEqual(empty)
  })

  test("an authority change releases a pending board read before its late response settles", async () => {
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const reads = [first, second]
    __setHostTransportForTest(browserHost({ request: fixtureRequest(async () => {
      await reads.shift()!.promise
      return ok([])
    }) }))
    const old = reloadMissionBoard()
    expect(missionBoardStore.loading).toBe(true)
    renewApiAuthority()
    expect(missionBoardStore.loading).toBe(false)
    const current = reloadMissionBoard()
    first.resolve()
    await old
    expect(missionBoardStore.loading).toBe(true)
    second.resolve()
    expect(await current).toBe(true)
    expect([missionBoardStore.loading, missionBoardStore.accepted, missionBoardStore.records]).toEqual([false, true, []])
  })
})

function checklist(time: number, content?: string) {
  const id = "part_" + time
  return {
    id, type: "tool" as const, tool: "update_plan", callID: "call_" + time,
    messageID: "msg_plan", sessionID: "ses_plan", orderKey: testPartOrderKey(id, time),
    state: {
      status: "completed" as const, input: {}, title: "Plan", output: "Saved", time: { start: time, end: time },
      metadata: { todos: content ? [{ content, status: "pending", priority: "medium" }] : [] },
    },
  }
}

test("a nested empty checklist wins in a parent-first batch until a newer part reopens it", () => {
  const parent: CardNode = {
    id: "r19-parent", kind: "agent", time: 1, title: "Stage", parts: [checklist(10, "Initial")],
    childIDs: ["r19-child"],
  }
  const child: CardNode = {
    id: "r19-child", kind: "tool", time: 2, title: "Plan", parentID: parent.id, parts: [], toolPart: checklist(20),
  }
  setCardTreeStore("cards", parent.id, parent)
  setCardTreeStore("cards", child.id, child)
  try {
    expect(collectTodoSummary(parent)).toBeNull()
    markCardStatsDirty(parent.id)
    markCardStatsDirty(child.id)
    flushCardStats()
    const stage = cardTreeStore.cards[parent.id]!
    expect(stage.subtreeTodoHit).toEqual({ time: 20, index: 0, todos: [] })
    expect(collectTodoSummary(stage)).toBeNull()
    setCardTreeStore("cards", parent.id, "parts", [checklist(30, "Reopened")])
    markCardStatsDirty(parent.id)
    flushCardStats()
    expect(collectTodoSummary(stage)).toMatchObject({ total: 1, current: "Reopened" })
  } finally {
    for (const id of [parent.id, child.id]) setCardTreeStore("cards", id, undefined)
  }
})

describe("launcher page ownership", () => {
  const seed = useDraftRecord()
  const source = workspaceComposerDraftKey("", "", "/project", "a")
  const target = workspaceComposerDraftKey("", "", "/project", "b")
  const attachments = [{ url: "/file/notes", filename: "notes.md", mime: "text/markdown", kind: "file" as const, size: 7 }]
  const local = { text: "", attachments, updated: 100 }

  test("the menu and transaction agree on a source-local attachment-only record", async () => {
    seed({ [source]: local })
    const [selected] = otherLauncherDrafts(target)
    expect(launcherDraftTransfer(selected!.entry)).toMatchObject({ attachmentCount: 1, retained: local })
    await takeLauncherDraft(selected!, target)
    expect(composerDraftStore.drafts).toEqual({ [source]: local })
  })

  test("the transfer splits the quotation and prose from local files in one transaction", async () => {
    const quotation = { text: "quoted", sessionID: "ses_1", messageID: "msg_1" }
    seed({ [source]: { ...local, quotation, text: "Question", submission: { messageID: "msg_2", text: "with file" } } })
    expect(await takeLauncherDraft(captureComposerDraftRevision(source)!, target)).toBe(true)
    expect(composerDraftStore.drafts).toEqual({
      [source]: local, [target]: { text: "Question", quotation, updated: 100 },
    })
    expect(composerDraftAttachments(source)).toEqual(attachments)
  })
})

for (const [legacy, locale] of [["en", "en-US"], ["zh", "zh-CN"]] as const) {
  test("version 4 upgrades " + legacy + " while current writes validate the complete settings record", () => {
    const current = { ...bootstrapOverlaySettings(DEFAULT_SETTINGS), locale, zoom: 1.25 }
    const saved = Object.freeze({ ...current, locale: legacy })
    expect(parsePersistedOverlaySettings(saved)).toEqual(current)
    expect(parsePersistedOverlaySettings({ ...saved, theme: "sage", preferredProjectEditor: "cursor" }))
      .toEqual({ ...current, theme: "light" })
    expect(() => validateOverlaySettings(saved)).toThrow(TypeError)
  })
}

test("a storage notification wins over a failed local project change", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage })
  resetCachedComposerIntentsForTest()
  const previous = { productPillar: "code", conversationTarget: "chat" } as const
  const incoming = { productPillar: "work", conversationTarget: "mission" } as const
  const saved = bootstrapOverlaySettings(DEFAULT_SETTINGS)
  __setHostTransportForTest(browserHost({ native: nativeReceipt(command => {
    if (command.kind === "settings.load") return saved
    if (command.kind === "settings.save") {
      if (command.projectComposerIntent?.directory === "/failed") throw new Error("storage busy")
      return mergeBrowserOverlaySettings(saved, command.payload, command.fields, command.projectComposerIntent)
    }
    throw new Error(command.kind)
  }) }))
  try {
    await loadSettings()
    const server = settingsStore.serverUrl
    await rememberProjectComposerIntent("/saved", previous)
    expect(readCachedComposerIntent(server)).toEqual(previous)
    const failed = rememberProjectComposerIntent("/failed", { productPillar: "work", conversationTarget: "chat" })
    const [key] = values.keys()
    const newValue = JSON.stringify(incoming)
    storage.setItem(key!, newValue)
    globalThis.dispatchEvent(Object.assign(new Event("storage"), { key, newValue, storageArea: storage }))
    await expect(failed).rejects.toThrow("storage busy")
    expect([projectComposerIntent(server, "/saved"), projectComposerIntent(server, "/failed"),
      readCachedComposerIntent(server + "/")]).toEqual([previous, incoming, incoming])
    values.clear()
    globalThis.dispatchEvent(Object.assign(new Event("storage"), { key: null, storageArea: storage }))
    expect(readCachedComposerIntent(server)).toBeNull()
  } finally {
    resetCachedComposerIntentsForTest()
    __setHostTransportForTest(undefined)
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})

test("dark and light terminal palettes pass AA on the inset, selection and both find highlights", () => {
  const shared = tokenValues(`
    --text-on-danger: #fff; --danger-fill: #000; --danger-fill-hover: #000;
    --dialog-inset: #fff; --surface-hover: #fff; --surface-elevated: #fff;
    --text-on-accent: #fff; --accent: #000;
  `)
  for (const theme of ["dark", "light"] as const) {
    const dark = theme === "dark"
    const ink = dark ? "#fff" : "#000"
    const base = dark ? "#1e1e22" : "#f1f1f3"
    const palette = new Map(shared)
    for (const token of ["--surface-inset", "--surface-hover", "--dialog-inset", "--surface-elevated"]) {
      palette.set(token, base)
    }
    for (const token of ["--text", "--text-muted", "--good", "--bad", "--info"]) palette.set(token, ink)
    palette.set("--terminal-selection", dark ? "rgb(255 255 255 / 22%)" : "rgb(24 24 27 / 16%)")
    palette.set("--warn-dim", dark ? "rgb(251 191 36 / 0.12)" : "rgb(165 73 8 / 0.1)")
    palette.set("--accent-dim", dark ? "rgb(244 244 245 / 0.1)" : "rgb(24 24 27 / 0.07)")
    const pairs = checkThemeContrast(theme, palette).filter(pair => pair.foreground.startsWith("ANSI "))
    expect(pairs).toHaveLength(64)
    expect(Math.min(...pairs.map(pair => pair.ratio))).toBeGreaterThanOrEqual(4.5)
    if (dark) {
      const selection = pairs.filter(pair => pair.background.startsWith("selectionBackground"))
      expect(selection.find(pair => pair.foreground === "ANSI black")?.ratio).toBeCloseTo(4.643019, 5)
      expect(selection.find(pair => pair.foreground === "ANSI brightBlack")?.ratio).toBeCloseTo(5.452631, 5)
    }
  }
})
