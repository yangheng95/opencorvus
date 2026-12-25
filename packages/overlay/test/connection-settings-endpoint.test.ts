import { decodeNativeResult } from "@opencorvus-ai/transport-protocol"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { apiUrl, captureApiAuthority, configure, getServerUrl } from "../src/services/api-state"
import {
  canSaveServerConnection,
  isServerConnectionDraftDirty,
  saveConnectionSettings,
} from "../src/services/connection-settings"
import { syncLocalServerUrl } from "../src/services/connection"
import { mergeBrowserOverlaySettings } from "../src/services/overlay-settings-storage"
import { activeProjectDirectory, setProjectDirectoryContext } from "../src/services/project-directory"
import { HOST_CAPABILITIES, type HostTransport } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  applySettings,
  bootstrapOverlaySettings,
  confirmedPersistedSettingsSnapshot,
  DEFAULT_SETTINGS,
  loadSettings,
  settingsStore,
  setSettingsStore,
} from "../src/store/settings"

const project = "C:/owned-fixture/project"
const originalFrame = globalThis.requestAnimationFrame

beforeEach(() => {
  globalThis.requestAnimationFrame = (callback) => {
    callback(performance.now())
    return 0
  }
})

async function start(serverUrl: string, host: HostTransport["kind"] = "browser", beforeWrite?: () => Promise<void>) {
  let persisted = bootstrapOverlaySettings({
    ...DEFAULT_SETTINGS,
    serverUrl,
    savedDirectory: project,
    workspaceDirectory: project,
    lastSelectedModel: "owned/model",
    projectComposerIntents: [
      { serverUrl, directory: project, productPillar: "code", conversationTarget: "chat" },
    ],
  })
  __setHostTransportForTest({
    kind: host,
    capabilities: HOST_CAPABILITIES[host],
    async native(command) {
      if (command.kind === "settings.load") return structuredClone(persisted)
      if (command.kind === "server.info") return decodeNativeResult("server.info", { kind: "ready", value: { port: 7879, url: "http://127.0.0.1:7879", pid: 1234, occurrenceId: "local-7879-01" } })
      if (command.kind !== "settings.save") throw new Error(`Unexpected settings action: ${command.kind}`)
      await beforeWrite?.()
      persisted = host === "tauri"
        ? structuredClone(command.payload)
        : mergeBrowserOverlaySettings(persisted, command.payload, command.fields)
      return structuredClone(persisted)
    },
  } as HostTransport)
  await loadSettings()
  setProjectDirectoryContext(project, true)
  configure({ serverUrl, username: DEFAULT_SETTINGS.username, password: "" })
  return () => persisted
}

afterEach(() => {
  if (originalFrame) globalThis.requestAnimationFrame = originalFrame
  else Reflect.deleteProperty(globalThis, "requestAnimationFrame")
  __setHostTransportForTest(undefined)
  applySettings(DEFAULT_SETTINGS)
  setSettingsStore("savedDirectory", "")
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl, username: DEFAULT_SETTINGS.username, password: "", directory: "" })
})

function save(serverUrl: string) {
  return saveConnectionSettings({ serverUrl, username: DEFAULT_SETTINGS.username, password: "" })
}

test("manual loopback save owns the prefixed health endpoint across sync and cold load", async () => {
  const selected = "http://127.0.0.1:9080/owned/"
  const persisted = await start("http://127.0.0.1:7878", "tauri")
  await save(selected)
  await syncLocalServerUrl()
  const expected = { serverUrl: selected, autoServer: false }
  expect(persisted()).toMatchObject(expected)
  expect(confirmedPersistedSettingsSnapshot()).toMatchObject(expected)
  expect(settingsStore).toMatchObject(expected)
  expect(apiUrl("/global/health")).toBe("http://127.0.0.1:9080/owned/global/health")
  await loadSettings()
  expect(settingsStore).toMatchObject(expected)
})

test("a queued managed port change remains authorized after a same-endpoint save", async () => {
  let release!: () => void
  let writing!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const entered = new Promise<void>((resolve) => { writing = resolve })
  const applied = "http://127.0.0.1:7878"
  const persisted = await start(applied, "tauri", async () => {
    writing()
    await pending
  })
  const expected = { ...persisted(), serverUrl: "http://127.0.0.1:7879", autoServer: true }
  const manual = save(applied + "/")
  await entered
  const sync = syncLocalServerUrl()
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()
  await Promise.all([manual, sync])
  expect(persisted()).toEqual(expected)
  expect(confirmedPersistedSettingsSnapshot()).toEqual(expected)
  expect({ url: getServerUrl(), managed: settingsStore.autoServer }).toEqual({ url: expected.serverUrl, managed: true })
})

test("explicit managed ownership publishes a new sidecar port and preserves workspace", async () => {
  const persisted = await start("http://127.0.0.1:7878", "tauri")
  const expected = { ...persisted(), serverUrl: "http://127.0.0.1:7879" }
  expect(await syncLocalServerUrl()).toEqual({ port: 7879, url: expected.serverUrl, pid: 1234, occurrenceId: "local-7879-01" })
  expect(persisted()).toEqual(expected)
  expect(settingsStore).toMatchObject({ serverUrl: expected.serverUrl, autoServer: true, savedDirectory: project })
})

const equivalentAddresses = [
  ["http://local.example:40212", "http://local.example:40212/", "http://local.example:40212/global/health"],
  ["https://local.example/proxy/", "https://LOCAL.example:443/proxy///", "https://local.example/proxy/global/health"],
] as const

for (const [applied, alias, health] of equivalentAddresses) {
  test(`the existing workspace and address identity survive a save for ${alias}`, async () => {
    const persisted = await start(applied)
    const original = structuredClone(persisted())
    const authority = captureApiAuthority()

    expect(await save(alias)).toMatchObject({ serverUrl: applied, authority })
    expect({ directory: activeProjectDirectory(), server: getServerUrl(), health: apiUrl("/global/health") })
      .toEqual({ directory: project, server: applied, health })
    expect(persisted()).toEqual(original)
    expect(confirmedPersistedSettingsSnapshot()).toEqual(original)
  })
}

for (const [applied, selected] of [
  ["http://local.example:40212", "http://local.example:40210"],
  ["https://local.example/proxy", "https://local.example/other"],
  ["http://", "http://local.example:40212"],
] as const) {
  test(`changing ${applied} to ${selected} publishes the new connection and its empty workspace`, async () => {
    const persisted = await start(applied)
    const original = structuredClone(persisted())
    const prior = captureApiAuthority()
    const result = await save(selected)

    expect(result).toMatchObject({ serverUrl: selected, authority: { revision: prior.revision + 1 } })
    expect({ directory: activeProjectDirectory(), server: getServerUrl() }).toEqual({ directory: "", server: selected })
    expect(persisted()).toEqual({
      ...original,
      serverUrl: selected,
      autoServer: false,
      directory: undefined,
      workspaceDirectory: undefined,
      lastSelectedModel: undefined,
    })
  })
}

test("an invalid proposed address returns the existing named validation error", async () => {
  await start("http://local.example:40212")
  await expect(save("http://local.example:40212/#fragment"))
    .rejects.toMatchObject({ name: "ServerBaseUrlError", reason: "fragment" })
})

test("server connection draft dirty check tracks real edits and disconnected reconnect readiness", () => {
  const saved = { serverUrl: "http://127.0.0.1:7878", username: "opencorvus", password: "" }
  expect(isServerConnectionDraftDirty({ ...saved }, saved)).toBe(false)
  expect(isServerConnectionDraftDirty({ ...saved, serverUrl: "  http://127.0.0.1:7878  ", username: " opencorvus " }, saved)).toBe(false)
  expect(isServerConnectionDraftDirty({ ...saved, serverUrl: "http://127.0.0.1:9090" }, saved)).toBe(true)
  expect(isServerConnectionDraftDirty({ ...saved, username: "admin" }, saved)).toBe(true)
  expect(isServerConnectionDraftDirty({ ...saved, password: "secret" }, saved)).toBe(true)

  expect(canSaveServerConnection(saved, saved, true, false)).toBe(false)
  expect(canSaveServerConnection({ ...saved, serverUrl: "http://127.0.0.1:9090" }, saved, true, false)).toBe(true)
  expect(canSaveServerConnection(saved, saved, false, false)).toBe(true)
  expect(canSaveServerConnection({ ...saved, serverUrl: "http://127.0.0.1:9090" }, saved, true, true)).toBe(false)
})

test("saveConnectionSettings trims surrounding whitespace on serverUrl and username", async () => {
  const persisted = await start("http://127.0.0.1:7878", "tauri")
  const receipt = await saveConnectionSettings({
    serverUrl: "  http://127.0.0.1:9080/owned/  ",
    username: "  alice  ",
    password: "secret",
  })
  expect(receipt.serverUrl).toBe("http://127.0.0.1:9080/owned/")
  expect(persisted()).toMatchObject({
    serverUrl: "http://127.0.0.1:9080/owned/",
    username: "alice",
    password: "secret",
  })
})
