import type { ProviderListResponse } from "@opencorvus-ai/sdk"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { ApiError, captureApiAuthority, configure } from "../src/services/api"
import { loadConfigInfo, loadProviderInfo, requireProviderReload } from "../src/services/config-load"
import { variantsForModel } from "../src/services/reasoning-effort"
import { reloadProjectScope } from "../src/services/config"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import { appStore, setAppStore, setConfigSnapshot } from "../src/store/app"
import { setBoardStore } from "../src/store/board"
import { DEFAULT_SETTINGS, setSettingsStore } from "../src/store/settings"

function catalogWith(connected: string[]): ProviderListResponse {
  return { connected, all: [], default: {}, issues: [], accountUsage: {} }
}

function transport(read: (request: TransportRequest) => unknown | Promise<unknown>) {
  __setHostTransportForTest({
    kind: "browser",
    async request(request) {
      return { status: 200, ok: true, headers: {}, body: await read(request) }
    },
  } as HostTransport)
}
beforeEach(() => {
  setBoardStore({ board: null, selectedSource: null })
  setSettingsStore({ ...DEFAULT_SETTINGS, directory: "C:/Project-A" })
  configure({ directory: "C:/Project-A" })
  setAppStore({ config: { permission_mode: "ask" }, providerCatalog: null, channelCatalog: null })
})
afterEach(() => __setHostTransportForTest(undefined))

test("project load publishes its complete configuration and settled channel resources", async () => {
  const accepted = { server: { hostname: "127.0.0.1" }, locale: "zh-CN" } as const
  const channels = [{ id: "owned-channel", status: "missing" }]
  setConfigSnapshot({ server: { hostname: "127.0.0.1", publicUrl: "http://127.0.0.1:2" }, model: "owned/previous" })
  transport((request) => request.path === "config" ? accepted : channels)
  const observed: Record<string, unknown>[] = []
  expect(await loadConfigInfo(undefined, { onAcceptedConfig: (config) => { observed.push(config) } })).toEqual([])
  expect(observed).toEqual([accepted])
  expect({ config: appStore.config, catalog: appStore.channelCatalog, issues: appStore.configLoadIssues }).toEqual({
    config: accepted,
    catalog: { directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision, entries: channels },
    issues: [],
  })
})

test("a fast project configuration becomes usable while the catalog is still reading", async () => {
  const pending = Promise.withResolvers<unknown[]>()
  const accepted = { permission_mode: "full_access", server: { publicUrl: "https://first.example.invalid" } } as const
  const newer = { permission_mode: "ask", server: { publicUrl: "https://second.example.invalid" } } as const
  const channels = [{ id: "current-channel", status: "missing" }]
  transport((request) => request.path === "config" ? accepted : pending.promise)
  const observed: Record<string, unknown>[] = []
  const loading = loadConfigInfo(undefined, { onAcceptedConfig: (config) => { observed.push(config) } })

  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(appStore.config).toEqual(accepted)

  setConfigSnapshot(newer)
  pending.resolve(channels)
  expect(await loading).toEqual([])
  expect({ config: appStore.config, catalog: appStore.channelCatalog, receipts: observed }).toEqual({
    config: newer,
    catalog: { directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision, entries: channels },
    receipts: [accepted],
  })
})

test("a fast channel catalog becomes readable while configuration is still reading", async () => {
  const pending = Promise.withResolvers<Record<string, unknown>>()
  const accepted = { permission_mode: "full_access", locale: "zh-CN" } as const
  const channels = [{ id: "current-channel", status: "missing" }]
  transport((request) => request.path === "config" ? pending.promise : channels)
  const loading = loadConfigInfo()

  await new Promise<void>((resolve) => setImmediate(resolve))
  const catalog = { directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision, entries: channels }
  expect(appStore.channelCatalog).toEqual(catalog)

  pending.resolve(accepted)
  expect(await loading).toEqual([])
  expect({ config: appStore.config, catalog: appStore.channelCatalog }).toEqual({ config: accepted, catalog })
})

test("the selected project owns both read projections after an earlier project partially settled", async () => {
  const pending = Promise.withResolvers<unknown[]>()
  const first = { permission_mode: "full_access", server: { publicUrl: "https://first.example.invalid" } } as const
  const second = { permission_mode: "ask", server: { publicUrl: "https://second.example.invalid" } } as const
  const secondChannels = [{ id: "second-channel", status: "missing" }]
  transport((request) => {
    if (request.query?.directory === "C:/Project-A") return request.path === "config" ? first : pending.promise
    return request.path === "config" ? second : secondChannels
  })
  const firstLoad = loadConfigInfo()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(appStore.config).toEqual(first)

  setSettingsStore("directory", "C:/Project-B")
  configure({ directory: "C:/Project-B" })
  await loadConfigInfo()
  pending.resolve([{ id: "first-channel", status: "missing" }])
  await firstLoad
  expect({ config: appStore.config, catalog: appStore.channelCatalog }).toEqual({
    config: second,
    catalog: { directory: "C:/Project-B", authorityRevision: captureApiAuthority().revision, entries: secondChannels },
  })
})

test("a rejected configuration read retains its original diagnostic and accepts the channel result", async () => {
  const accepted = { permission_mode: "ask", locale: "en-US" } as const
  const channels = [{ id: "owned-channel", status: "missing" }]
  const error = new ApiError(409, "config?directory=C%3A%2FProject-A", {
    name: "NonCanonicalConfigFileError",
    data: {
      canonical: "C:/Project-A/.opencorvus/opencorvus.jsonc",
      conflicts: ["C:/Project-A/.opencorvus/opencorvus.json"],
      message: "Read the canonical configuration file.",
    },
  }, { "x-opencorvus-request-id": "config-read-409" }, "GET")
  setConfigSnapshot(accepted)
  transport((request) => {
    if (request.path === "config") throw error
    return channels
  })

  const issues = await loadConfigInfo()
  expect(issues).toEqual([{ resource: "config", message: "Read the canonical configuration file.", cause: error }])
  expect(appStore.configLoadIssues[0]?.cause).toBe(error)
  expect({ config: appStore.config, entries: appStore.channelCatalog?.entries }).toEqual({ config: accepted, entries: channels })
})

test("the channel catalog distinguishes a read failure from an accepted empty result", async () => {
  const acceptedConfig = { permission_mode: "ask", locale: "zh-CN" } as const
  const error = new ApiError(503, "channel?directory=C%3A%2FProject-A", "Catalog reader unavailable", {}, "GET")
  const scope = { directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision }
  transport((request) => {
    if (request.path === "channel") throw error
    return acceptedConfig
  })
  const issues = await loadConfigInfo()
  expect(issues).toEqual([{ resource: "channel", message: error.message, cause: error }])
  expect(appStore.channelCatalog).toEqual({ ...scope, entries: null, failure: issues[0] })
  expect(appStore.config).toEqual(acceptedConfig)

  transport((request) => request.path === "channel" ? [] : acceptedConfig)
  await loadConfigInfo()
  expect(appStore.channelCatalog).toEqual({ ...scope, entries: [] })
})

test("channel read failure keeps only the accepted catalog for its own project and connection", async () => {
  const acceptedEntries = [{ id: "owned-channel", status: "missing" }]
  const acceptedConfig = { permission_mode: "ask" } as const
  const error = new ApiError(503, "channel", "Catalog reader unavailable", {}, "GET")
  transport((request) => request.path === "channel" ? acceptedEntries : acceptedConfig)
  await loadConfigInfo()
  transport((request) => {
    if (request.path === "channel") throw error
    return acceptedConfig
  })
  const issues = await loadConfigInfo()
  expect(appStore.channelCatalog).toEqual({
    directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision, entries: acceptedEntries, failure: issues[0],
  })

  setSettingsStore("directory", "C:/Project-B")
  configure({ directory: "C:/Project-B" })
  const newIssues = await loadConfigInfo()
  expect(appStore.channelCatalog).toEqual({
    directory: "C:/Project-B", authorityRevision: captureApiAuthority().revision, entries: null, failure: newIssues[0],
  })
})

test("directory-free workspace refresh publishes global configuration and its empty project inventory", async () => {
  setAppStore("channelCatalog", {
    directory: "C:/Project-A", authorityRevision: captureApiAuthority().revision, entries: [{ id: "prior-project" }],
  })
  setSettingsStore("directory", "")
  configure({ directory: "" })
  const accepted = { permission_mode: "ask", locale: "zh-CN", model: "owned/reasoner", variant: "high" } as const
  const catalog = { all: [{ id: "owned", models: { reasoner: { variants: { high: {}, low: {} } } } }], connected: ["owned"] }
  transport(request => request.path === "global/config" ? accepted : request.path === "global/providers" ? { catalog } : {})
  expect(await reloadProjectScope()).toEqual([])
  expect({ config: appStore.config, channelCatalog: appStore.channelCatalog, configIssues: appStore.configLoadIssues, issues: appStore.projectLoadIssues }).toEqual({
    config: accepted, channelCatalog: null, configIssues: [], issues: [],
  })
  expect(variantsForModel(appStore.config!.model!)).toEqual(["low", "high"])
})

test("renewed global selection keeps the configuration accepted by its current provider read", async () => {
  setSettingsStore("directory", "")
  configure({ directory: "" })
  const old = Promise.withResolvers<Record<string, unknown>>()
  transport(() => old.promise)
  const loading = loadConfigInfo()
  setBoardStore("selectEpoch", (value) => value + 2)
  const accepted = { permission_mode: "ask", locale: "zh-CN" } as const
  const catalog = catalogWith(["current-global"])
  transport((request) => request.path === "global/config" ? accepted : request.path === "global/providers" ? { catalog } : {})
  await loadProviderInfo()
  old.resolve({ permission_mode: "full_access", locale: "en-US" })
  await loading
  expect({ config: appStore.config, catalog: appStore.providerCatalog }).toEqual({ config: accepted, catalog })
})

test("global provider load publishes the complete global configuration with catalog and authentication", async () => {
  setSettingsStore("directory", "")
  const accepted = { locale: "en-US" } as const
  const catalog = catalogWith(["owned-global"])
  const authentication = { "owned-global": [{ type: "api" as const, label: "API key" }] }
  setConfigSnapshot({ server: { publicUrl: "http://127.0.0.1:2" }, locale: "zh-CN" })
  transport((request) => request.path === "global/providers"
    ? { catalog }
    : request.path === "global/config" ? accepted : authentication)
  expect(await loadProviderInfo(undefined, { directory: "" })).toEqual([])
  expect({ config: appStore.config, catalog: appStore.providerCatalog, authentication: appStore.providerAuth, issues: appStore.providerLoadIssues }).toEqual({
    config: accepted, catalog, authentication, issues: [],
  })
})

test("global provider catalog settles while keeping the newer accepted global configuration", async () => {
  setSettingsStore("directory", "")
  configure({ directory: "" })
  const previous = { locale: "en-US" } as const
  const current = { locale: "zh-CN", provider: { "review-global": { name: "Review Global" } } } as const
  const catalog = {
    all: [{ id: "owned-global", name: "owned-global", source: "config" as const, models: {}, env: [], options: {} }],
    connected: [], default: {}, issues: [], accountUsage: {},
  }
  const pendingCatalog = Promise.withResolvers<unknown>()
  let configReads = 0
  transport((request) => {
    switch (request.path) {
      case "global/config": return ++configReads === 1 ? previous : current
      case "global/providers": return pendingCatalog.promise
      case "global/providers/auth": return {}
      default: throw new Error(`Unexpected global read ${request.path}`)
    }
  })
  const loading = loadProviderInfo()
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(appStore.config).toEqual(previous)
    expect(await loadConfigInfo()).toEqual([])
    expect(appStore.config).toEqual(current)
  } finally {
    pendingCatalog.resolve({ catalog })
    await loading
  }
  expect({ config: appStore.config, catalog: appStore.providerCatalog }).toEqual({ config: current, catalog })
})

test("global provider load returns the configuration diagnostic with its accepted catalog and authorization", async () => {
  setSettingsStore("directory", "")
  configure({ directory: "" })
  const failure = new ApiError(503, "global/config", "Global configuration could not be read", {}, "GET")
  const catalog = catalogWith(["owned-global"])
  const authentication = { "owned-global": [{ type: "api" as const, label: "API key" }] }
  transport((request) => {
    switch (request.path) {
      case "global/config": throw failure
      case "global/providers": return { catalog }
      case "global/providers/auth": return authentication
      default: throw new Error(`Unexpected global read ${request.path}`)
    }
  })
  expect(await loadProviderInfo()).toEqual([{ resource: "config", message: failure.message }])
  expect({ configIssues: appStore.configLoadIssues, catalog: appStore.providerCatalog, authentication: appStore.providerAuth })
    .toEqual({ configIssues: [{ resource: "config", message: failure.message, cause: failure }], catalog, authentication })
})

test("default provider refresh loads the active project's catalog and retains its saved authorization", async () => {
  const requests: TransportRequest[] = []
  transport((request) => {
    requests.push(request)
    return request.path === "provider" ? catalogWith(["project-provider"]) : {}
  })
  await loadProviderInfo()
  expect(requests.map((request) => ({ path: request.path, directory: request.query?.directory }))).toEqual([
    { path: "provider", directory: "C:/Project-A" },
    { path: "provider/auth", directory: "C:/Project-A" },
  ])
  expect(appStore.config).toEqual({ permission_mode: "ask" })
  expect(appStore.providerCatalog).toEqual(catalogWith(["project-provider"]))
})

test("a completed global read leaves the newly selected project's config as the current projection", async () => {
  setSettingsStore("directory", "")
  const pending = Promise.withResolvers<void>()
  transport(async (request) => {
    await pending.promise
    return request.path === "global/providers"
      ? { catalog: catalogWith(["global-provider"]) }
      : request.path === "global/config"
        ? { permission_mode: "full_access" }
        : {}
  })
  const loading = loadProviderInfo(undefined, { directory: "" })
  setSettingsStore("directory", "C:/Project-B")
  setAppStore({ config: { permission_mode: "ask" }, providerCatalog: catalogWith(["project-b"]) })
  pending.resolve()
  await loading
  expect(appStore.config).toEqual({ permission_mode: "ask" })
  expect(appStore.providerCatalog).toEqual(catalogWith(["project-b"]))
})

test("project config reload projects the selected server and project after an earlier server finishes", async () => {
  const pending = Promise.withResolvers<void>()
  transport(async (request) => {
    await pending.promise
    return request.path === "config" ? { permission_mode: "full_access" } : []
  })
  const loading = loadConfigInfo()
  setSettingsStore("serverUrl", "http://server-b:7878")
  configure({ serverUrl: "http://server-b:7878" })
  setAppStore("config", { permission_mode: "ask", locale: "zh-CN" })
  pending.resolve()
  await loading
  expect(appStore.config).toEqual({ permission_mode: "ask", locale: "zh-CN" })
})

test("unchanged provider reload preserves catalog identity and auth revision until payload changes", async () => {
  let connected = ["project-provider"]
  transport((request) => (request.path === "provider" ? catalogWith(connected) : { "project-provider": [{ type: "api" as const, label: "API key" }] }))
  await loadProviderInfo()
  const initialCatalog = appStore.providerCatalog
  const initialAuth = appStore.providerAuth
  const initialRevision = appStore.providerAuthRefreshRevision

  await loadProviderInfo()
  expect(appStore.providerCatalog).toBe(initialCatalog)
  expect(appStore.providerAuth).toBe(initialAuth)
  expect(appStore.providerAuthRefreshRevision).toBe(initialRevision)

  connected = ["project-provider", "second-provider"]
  await loadProviderInfo()
  expect(appStore.providerCatalog).toEqual(catalogWith(["project-provider", "second-provider"]))
  expect(appStore.providerAuthRefreshRevision).toBe(initialRevision + 1)
})

test("post-auth refresh publishes successful resources and reports partial or complete failure", async () => {
  const auth = { local: [{ type: "api" as const, label: "Local" }] }
  const offline = new ApiError(503, "provider", "Catalog offline", {}, "GET")
  transport(request => {
    if (request.path === "provider") throw offline
    return auth
  })
  const partial = await loadProviderInfo()
  expect(appStore.providerAuth).toEqual(auth)
  expect(() => requireProviderReload(partial)).toThrow(offline.message)
  transport(() => { throw offline })
  const failed = await loadProviderInfo()
  expect(failed.map(issue => issue.resource)).toEqual(["catalog", "auth"])
  expect(() => requireProviderReload(failed)).toThrow(offline.message)
  const catalog = catalogWith(["local"])
  transport(request => request.path === "provider" ? catalog : auth)
  const restored = await loadProviderInfo()
  requireProviderReload(restored)
  expect({ catalog: appStore.providerCatalog, issues: restored }).toEqual({ catalog, issues: [] })
})
