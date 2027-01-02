import { expect, test } from "bun:test"
import { missionBoardProjectDirectories } from "../src/app/ledger-missions"
import { createServerSlashCatalog } from "../src/components/ChatComposer.catalog"
import {
  readSearchHistory, recordSearchHistoryEntry, writeSearchHistory,
} from "../src/components/WorkspaceSearchPanel.history"
import * as api from "../src/services/api"
import * as requests from "../src/services/api-request"
import {
  buildComposerSlashOptions, filterComposerSlashOptions, type ServerSlashCommand,
} from "../src/services/composer-command"
import { composerSlashCatalogRevision } from "../src/services/composer-slash-refresh"
import { mcpCatalogRevision } from "../src/services/mcp"
import { dispatchGlobalEventFrame } from "../src/services/rsi-events"
import {
  distinctProjectDirectories, retireWorkLedgerProjection, setWorkLedgerRuntimeRows,
  workLedgerProject, workLedgerProjectDirectories,
} from "../src/services/work-ledger"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { createBrowserHistory, pushBrowserHistory } from "../src/utils/browser-history"
import {
  isSameOriginBrowserEmbedTarget, mergeBrowserQuickUrls, resolveEmbeddedNavigation,
} from "../src/utils/browser-viewport"

test("CH-U2 observed navigation advances history while the pending address keeps its draft", () => {
  const expectedUrl = "https://example.test/start"
  const readableHref = "https://example.test/next"
  const frame = { previousLoadCount: 1, expectedUrl, readableHref }
  const dirty = resolveEmbeddedNavigation(frame, true)
  const history = pushBrowserHistory(createBrowserHistory(expectedUrl), dirty.syncedUrl!)
  expect(history).toEqual({ entries: [expectedUrl, readableHref], index: 1 })
  expect(dirty.address).toBe("preserve")
  expect(resolveEmbeddedNavigation(frame, false)).toMatchObject({ address: "sync", syncedUrl: readableHref })
  expect(resolveEmbeddedNavigation({ ...frame, readableHref: null }, true)).toMatchObject({
    loadCount: 2, diverged: true, address: "preserve",
  })
})

test("CH-U3 the active path wins over equivalent ledger directories, with distinct POSIX paths", () => {
  const previous = settingsStore.directory
  const directories = ["c:/Repo", "C:/repo", "C:\\Repo"]
  try {
    setSettingsStore("directory", directories[2])
    setWorkLedgerRuntimeRows(directories.map((directory, index) => ({
      kind: "project", id: String(index), title: "Repo", directory, created: 1, updated: 2, pinned: false,
    })))
    expect(workLedgerProjectDirectories()).toEqual(["c:/Repo"])
    expect(workLedgerProject("C:\\REPO")?.id).toBe("0")
    expect(missionBoardProjectDirectories()).toEqual(["C:\\Repo"])
    expect(distinctProjectDirectories([...directories, "/Repo", "/repo"])).toEqual(["c:/Repo", "/Repo", "/repo"])
  } finally {
    retireWorkLedgerProjection()
    setSettingsStore("directory", previous)
  }
})

test("CH-U5 exact whitespace and flags survive insertion, storage hydration and duplicate removal", () => {
  const plain = {
    pattern: "foo", caseSensitive: false, wholeWord: false, regex: false,
    folderPath: "", include: "", exclude: "", openEditorsOnly: false,
  }
  const padded = { ...plain, pattern: " foo " }
  const regex = { ...padded, regex: true }
  const history = recordSearchHistoryEntry([plain, padded, regex], padded)
  expect(history).toEqual([padded, plain, regex])
  expect(recordSearchHistoryEntry(history, { ...plain, pattern: " \t " })).toEqual(history)
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const data = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value) },
  })
  try {
    writeSearchHistory("search", history)
    expect(readSearchHistory("search")).toEqual(history)
    data.set("search", JSON.stringify([" foo ", padded, "  ", regex, "foo"]))
    expect(readSearchHistory("search")).toEqual([padded, regex, plain])
    expect(JSON.parse(data.get("search")!)).toEqual({ version: 2, entries: [padded, regex, plain] })

    const sale = { ...plain, include: "*.csv", folderPath: "市集/在售" }
    const settled = { ...sale, folderPath: "市集/已结算" }
    const root = { ...sale, folderPath: "" }
    const prior = recordSearchHistoryEntry([settled, root, sale], sale)
    writeSearchHistory("search", prior)
    expect(readSearchHistory("search")).toEqual([sale, settled, root])
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})

test("CH-03 commands and completion belong to the exact directory, authority and load generation", async () => {
  let directory = "C:/A"
  const loads: ReturnType<typeof Promise.withResolvers<ServerSlashCommand[]>>[] = []
  const catalog = createServerSlashCatalog(() => ({ directory, experience: "chat" }), () => {
    const load = Promise.withResolvers<ServerSlashCommand[]>()
    loads.push(load)
    return load.promise
  })
  const first = catalog.sync(true, 0)
  loads[0]!.resolve([{ name: "a", hints: [] }])
  await first
  expect(catalog.commands().map(command => command.name)).toEqual(["a"])
  directory = "C:/B"
  const second = catalog.sync(true, 0)
  expect([catalog.loading(), catalog.commands()]).toEqual([true, []])
  const retry = catalog.sync(true, 1)
  loads[1]!.reject(new Error("superseded"))
  await second
  expect(catalog.loading()).toBe(true)
  loads[2]!.resolve([{ name: "b", hints: [] }])
  await retry
  expect(catalog.commands().map(command => command.name)).toEqual(["b"])
  const retired = catalog.sync(true, 2)
  directory = ""
  await catalog.sync(false, 2)
  loads[3]!.resolve([{ name: "retired", hints: [] }])
  await retired
  expect([catalog.loading(), catalog.commands()]).toEqual([false, []])
  directory = "C:/C"
  const stale = catalog.sync(true, 2)
  api.renewApiAuthority()
  const current = catalog.sync(true, 2)
  loads[5]!.resolve([{ name: "current", hints: [] }])
  await current
  loads[4]!.resolve([{ name: "stale", hints: [] }])
  await stale
  expect(catalog.commands().map(command => command.name)).toEqual(["current"])
})

test("CH-04 global catalog events apply once per matching project and resource kind", () => {
  const previous = settingsStore.directory
  const revision = mcpCatalogRevision()
  const slash = composerSlashCatalogRevision()
  const emit = (directory: string, type: string) => dispatchGlobalEventFrame(JSON.stringify({
    directory, payload: { type, properties: { server: "sample" } },
  }))
  try {
    setSettingsStore("directory", "C:\\Repo")
    emit("C:/Other", "mcp.tools.changed")
    emit("c:/repo", "mcp.tools.changed")
    emit("C:/Repo", "mcp.prompts.changed")
    emit("C:/Repo", "mcp.resources.changed")
    expect([mcpCatalogRevision(), composerSlashCatalogRevision()]).toEqual([revision + 3, slash + 2])
  } finally {
    setSettingsStore("directory", previous)
  }
})

test("CH-09 builtin description search uses indexed terms and preserves custom command metadata", () => {
  const options = buildComposerSlashOptions({
    local: [],
    server: [
      { name: "init", builtin: true, hints: [] },
      { name: "review", builtin: true, hints: [] },
      { name: "custom", description: "field-42", hints: [] },
    ],
    translate: () => "索引42",
  })
  expect(filterComposerSlashOptions("索引", options).map(item => item.key)).toEqual(["command:init", "command:review"])
  expect(filterComposerSlashOptions("field", options).map(item => item.key)).toEqual(["command:custom"])
})

test("CH-10 quick targets and the embed guard share loopback protocol and port identity", () => {
  const origin = "http://127.0.0.1:5173"
  const aliases = ["http://localhost:5173", "http://[::1]:5173/ui", "http://dev.localhost:5173"]
  expect(aliases.map(url => isSameOriginBrowserEmbedTarget(url, origin))).toEqual([true, true, true])
  const entries = mergeBrowserQuickUrls([...aliases, "https://localhost:5173", "http://[::1]:5174"], origin)
  expect(entries.map(entry => entry.url)).toEqual([
    "https://localhost:5173", "http://[::1]:5174", "http://localhost:3000", "http://localhost:8080",
  ])
})

test("CH-S8 public request helpers share error identity, request metadata and settlement policy", () => {
  expect(api.ApiError).toBe(requests.ApiError)
  expect(api.apiRequest).toBe(requests.apiRequest)
  expect(api.apiJson).toBe(requests.apiJson)
  expect(api.apiJsonWithTimeout).toBe(requests.apiJsonWithTimeout)
  expect(api.onApiError).toBe(requests.onApiError)
  const failure = new requests.ApiError(
    409, "session/1", new TextEncoder().encode('{"code":"changed"}'), { "X-OpenCorvus-Request-ID": " req-1 " }, "POST",
  )
  expect(failure).toBeInstanceOf(api.ApiError)
  expect(failure).toMatchObject({ status: 409, method: "POST", requestID: "req-1", body: { code: "changed" } })
  expect(api.serverSettledRequest({ method: "POST" })).toEqual({ method: "POST", timeoutMilliseconds: null })
})
