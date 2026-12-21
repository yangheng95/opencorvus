import { afterEach, beforeEach, expect, test } from "bun:test"
import { decodeNativeResult, type ManagedServerOutcome } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, configure } from "../src/services/api-state"
import {
  canRestartManagedLocalServer,
  checkConnection,
  restartLocalServer,
  syncLocalServerUrl,
} from "../src/services/connection"
import { saveConnectionSettings } from "../src/services/connection-settings"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { mergeBrowserOverlaySettings } from "../src/services/overlay-settings-storage"
import { appStore, setAppStore, setConnectionStatus } from "../src/store/app"
import { applySettings, bootstrapOverlaySettings, DEFAULT_SETTINGS, loadSettings, settingsStore } from "../src/store/settings"
import { installRealOverlayI18n } from "./fixtures/i18n"

installRealOverlayI18n()
const url = "http://127.0.0.1:7878"
const first = { url, port: 7878, pid: 101, occurrenceId: "launch-A" }
const second = { ...first, pid: 202, occurrenceId: "launch-B" }
const refusal: ManagedServerOutcome = {
  kind: "failed",
  value: { executionId: "restart-1", stage: "stop", detail: "HTTP 409", recovery: { kind: "notRequired" } },
}

async function connect() {
  const calls: string[] = []
  const state = {
    current: { kind: "ready", value: first } as ManagedServerOutcome | Error,
    saved: bootstrapOverlaySettings({ ...DEFAULT_SETTINGS, serverUrl: url, autoServer: true }),
    health: async () => ({ healthy: true, version: "A" }),
  }
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async native(command) {
      calls.push(command.kind)
      switch (command.kind) {
        case "settings.load":
          return structuredClone(state.saved)
        case "settings.save":
          state.saved = mergeBrowserOverlaySettings(state.saved, command.payload, command.fields)
          return structuredClone(state.saved)
        case "server.restart":
          return decodeNativeResult(command.kind, refusal)
        case "server.info":
          if (state.current instanceof Error) throw state.current
          return decodeNativeResult(command.kind, state.current)
        default:
          throw new Error(command.kind)
      }
    },
    async request(request: TransportRequest) {
      calls.push(request.path)
      return { ok: true, status: 200, headers: {}, body: await state.health() }
    },
  } as HostTransport)
  await loadSettings()
  configure({ serverUrl: url, username: DEFAULT_SETTINGS.username, password: "", directory: "" })
  expect(await syncLocalServerUrl()).toEqual(first)
  setConnectionStatus("online")
  calls.length = 0
  return { state, calls }
}

const originalFrame = globalThis.requestAnimationFrame
beforeEach(() => {
  globalThis.requestAnimationFrame = (callback) => {
    queueMicrotask(() => callback(performance.now()))
    return 0
  }
})
afterEach(() => {
  globalThis.requestAnimationFrame = originalFrame
  __setHostTransportForTest(undefined)
  setAppStore({ serverPid: undefined, coreVersion: "" })
  setConnectionStatus("offline")
  applySettings(DEFAULT_SETTINGS)
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl, username: DEFAULT_SETTINGS.username, password: "", directory: "" })
})

test("a refused restart leaves the admitted live launch bound to its original revision", async () => {
  const { calls } = await connect()
  const original = captureApiAuthority()
  await restartLocalServer()
  expect(await checkConnection({ background: true })).toBe(true)
  expect(calls).toEqual(["server.restart", "server.info", "global/health", "server.info"])
  expect(captureApiAuthority()).toEqual(original)
  expect(appStore).toMatchObject({ serverPid: first.pid, coreVersion: "A", connectionStatus: "online" })
})

for (const failure of [
  { kind: "failed", value: { executionId: first.occurrenceId, stage: "health", detail: "exited", recovery: { kind: "stopped" } } },
  new Error("native bridge unavailable"),
  { kind: "external" },
] satisfies (ManagedServerOutcome | Error)[]) {
  test(`managed observation publishes offline on ${failure instanceof Error ? failure.message : failure.kind}`, async () => {
    const { state, calls } = await connect()
    state.current = failure
    const reachable = await checkConnection({
      background: true,
      onUnavailable(authority, cause) {
        calls.push(appStore.connectionStatus)
        expect(authority).toEqual(captureApiAuthority())
        expect(cause).toBeInstanceOf(Error)
        if (failure instanceof Error) expect(cause).toBe(failure)
        else if (failure.kind === "failed") expect((cause as Error).cause).toEqual(failure.value)
        return undefined
      },
    })
    expect({ reachable, calls, pid: appStore.serverPid, status: appStore.connectionStatus }).toEqual({
      reachable: false, calls: ["server.info", "offline"], pid: undefined, status: "offline",
    })
  })
}

test("same-port rotation during a health request binds the new launch and probes it before publication", async () => {
  const { state, calls } = await connect()
  const previous = captureApiAuthority()
  state.health = async () => {
    state.current = { kind: "ready", value: second }
    state.health = async () => ({ healthy: true, version: "B" })
    return { healthy: true, version: "retired" }
  }
  expect(await checkConnection({ background: true, authority: previous })).toBe(true)
  expect(calls).toEqual(["server.info", "global/health", "server.info", "server.info", "global/health", "server.info"])
  expect(appStore).toMatchObject({ serverPid: second.pid, coreVersion: "B", connectionStatus: "online" })
  expect(captureApiAuthority().revision).toEqual(previous.revision + 1)
  state.current = { kind: "ready", value: { ...second, occurrenceId: "launch-C" } }
  expect(await checkConnection()).toBe(true)
  expect(captureApiAuthority().revision).toEqual(previous.revision + 2)
})

test("an independent exit retires an overlapping health response across project switches", async () => {
  const { state } = await connect()
  const entered = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{ healthy: boolean; version: string }>()
  state.health = () => {
    entered.resolve()
    return response.promise
  }
  configure({ directory: "C:/project-a" })
  const pending = checkConnection()
  await entered.promise
  configure({ directory: "C:/project-b" })
  state.current = new Error("owner exited")
  expect(await checkConnection()).toBe(false)
  response.resolve({ healthy: true, version: "obsolete" })
  expect(await pending).toBe(false)
  expect(appStore).toMatchObject({ connectionStatus: "offline", coreVersion: "" })
})

test("saving credentials preserves managed restart and changing endpoint commits external ownership", async () => {
  const { state } = await connect()
  await saveConnectionSettings({ serverUrl: url + "/", username: "operator", password: "" })
  expect(state.saved).toMatchObject({ serverUrl: url, autoServer: true, username: "operator" })
  expect([settingsStore.autoServer, appStore.serverPid, canRestartManagedLocalServer()]).toEqual([true, first.pid, true])
  const external = "https://remote.invalid/backend"
  await saveConnectionSettings({ serverUrl: external, username: "operator", password: "" })
  await loadSettings()
  expect(state.saved).toMatchObject({ serverUrl: external, autoServer: false })
  expect([settingsStore.autoServer, appStore.serverPid, canRestartManagedLocalServer()]).toEqual([false, undefined, false])
})

test("the native settings decoder accepts canonical locales and returns a validation error for noncanonical input", () => {
  const settings = bootstrapOverlaySettings(DEFAULT_SETTINGS)
  for (const locale of ["en-US", "zh-CN"] as const) {
    expect(decodeNativeResult("settings.load", { ...settings, locale })).toEqual({ ...settings, locale })
  }
  for (const locale of ["en", "zh", "en-GB", "zh-TW", "fr", "en-US ", ""]) {
    expect(() => decodeNativeResult("settings.load", { ...settings, locale })).toThrow(TypeError)
  }
})
