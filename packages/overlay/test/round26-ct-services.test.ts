import { afterEach, expect, test } from "bun:test"
import {
  clearTerminalTabActiveCommands, observeTerminalCommand, ownsTerminalCommands, shouldConfirmTerminalClose,
  terminalCommandSnapshot, terminalTabActiveCommands,
} from "../src/services/pty"
import { boardStore, setBoardStore } from "../src/store/board"
import { requestWorkspaceSelection } from "../src/services/workspace/selection"
import { captureApiAuthority } from "../src/services/api"
import { captureArchiveSelection, setConversationSessionArchived } from "../src/services/conversation-session"
import { HOST_CAPABILITIES, type HostTransport, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { DraftPersistenceError, startComposerDraftStorage } from "../src/services/composer-draft"
import { transferForkDraft } from "../src/services/composer-draft-records"
import { draftRecord } from "./fixtures/draft-record"

const tab = "ct:terminal"
const other = "ct:terminal:other"
const source = {
  kind: "session", sessionKind: "conversation", experience: "chat", id: "ses_ct", directory: "D:/ct",
} as const
const initialSelection = { selectedSource: boardStore.selectedSource, selectEpoch: boardStore.selectEpoch }

afterEach(() => {
  clearTerminalTabActiveCommands(tab)
  clearTerminalTabActiveCommands(other)
  __setHostTransportForTest(undefined)
  setBoardStore(initialSelection)
})

test("both running observations survive disconnection, lookup and empty replay", () => {
  observeTerminalCommand(tab, 0, "running", { command: " build ", status: "running" })
  observeTerminalCommand(tab, 1, "running", { command: "serve", status: "running" })
  const confirmed = terminalCommandSnapshot(tab)
  for (const status of ["disconnected", "starting", "running"] as const) {
    observeTerminalCommand(tab, 1, status)
    expect(terminalTabActiveCommands(tab)).toEqual(["build", "serve"])
    expect(ownsTerminalCommands(tab, confirmed)).toBe(true)
  }
  observeTerminalCommand(tab, 0, "exited")
  expect(terminalTabActiveCommands(tab)).toEqual(["serve"])
  expect(shouldConfirmTerminalClose(terminalTabActiveCommands(tab))).toBe(true)
  observeTerminalCommand(tab, 1, "missing")
  expect(terminalTabActiveCommands(tab)).toEqual([])
})

test("confirmation belongs to the command occurrence, independently for each tab and pane", () => {
  const running = { command: "build", status: "running" }
  observeTerminalCommand(tab, 0, "running", running)
  observeTerminalCommand(other, 0, "running", { ...running, command: "inspect" })
  const original = terminalCommandSnapshot(tab)
  observeTerminalCommand(tab, 0, "running", { ...running, status: "success" })
  observeTerminalCommand(tab, 0, "running", running)
  const restarted = terminalCommandSnapshot(tab)
  observeTerminalCommand(tab, 0, "running", { ...running, id: "new-block" })
  const block = terminalCommandSnapshot(tab)
  observeTerminalCommand(tab, 1, "running", { ...running, command: "lint" })
  const current = terminalCommandSnapshot(tab)
  expect([original, restarted, current].map(snapshot => ownsTerminalCommands(tab, snapshot)))
    .toEqual([false, false, true])
  expect([restarted, block].map(snapshot => ownsTerminalCommands(tab, snapshot, 0))).toEqual([false, true])
  expect(terminalTabActiveCommands(tab)).toEqual(["build", "lint"])
  clearTerminalTabActiveCommands(tab)
  expect(terminalTabActiveCommands(other)).toEqual(["inspect"])
})

test("failed fork publication leaves the committed source record intact for retry", async () => {
  const entry = { text: "/fork follow up", draftEpoch: "draft-ct", updated: 1 }
  const database = draftRecord({ source: entry })
  const dispose = startComposerDraftStorage(database.open)
  try {
    database.abort(new Error("transaction aborted"))
    await expect(transferForkDraft({ key: "source", entry }, "fork", "follow up")).rejects.toBeInstanceOf(DraftPersistenceError)
    expect(database.committed).toEqual({ source: entry })
    database.recover()
    await transferForkDraft({ key: "source", entry }, "fork", "follow up")
    expect(Object.keys(database.committed)).toEqual(["fork"])
    expect(database.committed.fork.text).toBe("follow up")
  } finally {
    dispose()
  }
})

function archiveReceipt() {
  const response = Promise.withResolvers<TransportResponse>()
  const transport: HostTransport = {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>() { return await response.promise as TransportResponse<T> },
    openStream() { throw new Error("Unexpected stream") },
    async native() { throw new Error("Unexpected native request") },
  }
  __setHostTransportForTest(transport)
  const receipt = setConversationSessionArchived({
    sessionID: source.id, directory: source.directory, experience: source.experience,
  }, true)
  return () => {
    response.resolve({
      status: 200, ok: true, headers: {},
      body: { session: {
        id: source.id, kind: "assistant", directory: source.directory, time: { updated: 10, archived: 10 },
        metadata: { conversation: { experience: source.experience, surface: "right-sidebar" } },
      } },
    })
    return receipt
  }
}

test("archive settlement preserves a later selection of the same conversation", async () => {
  setBoardStore({ selectedSource: source, selectEpoch: 31 })
  const settle = archiveReceipt()
  setBoardStore({ selectedSource: { ...source, id: "ses_other" }, selectEpoch: 32 })
  setBoardStore({ selectedSource: source, selectEpoch: 33 })
  expect((await settle()).settled).toBe(true)
  expect([boardStore.selectEpoch, boardStore.selectedSource]).toEqual([33, source])
})

test("an admitted navigation protects the old selection while preflight is still pending", async () => {
  setBoardStore({ selectedSource: source, selectEpoch: 37 })
  const settle = archiveReceipt()
  const preflight = Promise.withResolvers<void>()
  const superseded = new Error("preflight cancelled")
  const admission = requestWorkspaceSelection(undefined, () => preflight.promise)
  try {
    expect((await settle()).settled).toBe(true)
    expect([boardStore.selectEpoch, boardStore.selectedSource]).toEqual([37, source])
  } finally {
    preflight.reject(superseded)
    await expect(admission).rejects.toBe(superseded)
  }
})

test("a project-local archive leaves an identically named remote selection with its original owner", async () => {
  const selection = { ...source, directory: "D:/second" }
  setBoardStore({ selectedSource: selection, selectEpoch: 41 })
  expect((await archiveReceipt()()).settled).toBe(true)
  expect([boardStore.selectEpoch, boardStore.selectedSource]).toEqual([41, selection])
})

test("conversation and Mission receipts identify the next epoch for their captured project selection", () => {
  for (const kind of ["conversation", "mission"] as const) {
    setBoardStore({ selectedSource: { ...source, sessionKind: kind }, selectEpoch: 51 })
    const selection = captureArchiveSelection({
      kind, sessionID: source.id, directory: "d:\\CT", experience: source.experience, authority: captureApiAuthority(),
    })
    expect(selection.cleanupEpoch()).toBe(52)
  }
})
