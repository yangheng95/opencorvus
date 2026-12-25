import { loadAllLocales, t } from "../src/utils/i18n"
import { appStore, setAppStore, setConfigSnapshot } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { currentProjectConfigRequestOptions, saveBrowserMode } from "../src/services/config"
import { resolveDockTargetMode } from "../src/utils/browser-dock"
import * as nativeTransport from "../src/services/tauri-transport"
import {
  checkDesktopUpdate, desktopUpdateInfo, desktopUpdateProgressLabel, downloadDesktopUpdate,
  stopDesktopUpdateMonitor, formatDesktopUpdateBytes,
} from "../src/services/desktop-update"
import { afterEach, expect, test, spyOn } from "bun:test"
import { isHttpBrowserPreviewUrl } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority } from "../src/services/api-state"
import { listenNativeControlChanges } from "../src/services/native-control-events"
import { normalizeBrowserPreviewNativeUrl } from "../src/services/browser-preview-native"
import { loadSkillIssues } from "../src/services/extensions"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { HOST_CAPABILITIES, STREAM_RECONNECT_DELAY_MS, type HostTransport, type TransportRequest, type StreamHandlers, type StreamOpenRequest } from "../src/services/host-transport"
import { browserExtensionPortIssue, deriveBrowserExtensionState } from "../src/utils/browser-extension"

afterEach(() => __setHostTransportForTest(undefined))

test("preview shorthand and native admission share final address validation", () => {
  expect(normalizeBrowserPreviewNativeUrl("localhost:5100")).toBe("http://localhost:5100/")
  for (const host of ["tauri.localhost", "nested.ipc.localhost.", "IPC.localhost", "a.tauri.localhost."]) {
    expect(() => normalizeBrowserPreviewNativeUrl(host)).toThrow(TypeError)
  }
  expect(isHttpBrowserPreviewUrl("https://example.org")).toBe(true)
})

test("each relay port synchronization receipt has a distinct disconnected projection", () => {
  for (const portSync of ["pending", "synced", "mismatch", "superseded", "failed", "not_installed", "unpaired"] as const) {
    if (portSync !== "synced" && portSync !== "not_installed") {
      expect(browserExtensionPortIssue({ portSync })).toEqual({
        kind: portSync, canRegenerate: ["mismatch", "failed", "unpaired"].includes(portSync),
      })
    }
    expect(deriveBrowserExtensionState({ installed: portSync !== "not_installed", connected: false, paused: false, portSync })).toBe(portSync)
  }
})

test("project-scoped controls share only the same owner and reconnect on their original directory", async () => {
  const requests: { input: StreamOpenRequest; handlers: StreamHandlers }[] = []
  const closed: string[] = []
  __setHostTransportForTest({
    kind: "browser",
    openStream(input, handlers) {
      requests.push({ input, handlers })
      return { close: reason => closed.push(reason) }
    },
  } as HostTransport)
  const owner = { authority: captureApiAuthority(), directory: " /a/./ ", sessionID: "ses_shared" }
  const invalidations: string[] = []
  const a = listenNativeControlChanges(owner, { kind: "browser", refresh: () => invalidations.push("browser") })
  const b = listenNativeControlChanges({ ...owner, directory: "/a" }, { kind: "computer", refresh: () => invalidations.push("computer") })
  const other = listenNativeControlChanges({ ...owner, directory: "/b" }, { kind: "browser", refresh: () => invalidations.push("other") })
  try {
    requests[0].handlers.onEvent(JSON.stringify({ browser: true, computer: true }))
    expect(invalidations).toEqual(["browser", "computer"])
    requests[0].handlers.onClose?.("server-close")
    await new Promise(resolve => setTimeout(resolve, STREAM_RECONNECT_DELAY_MS + 100))
    expect(requests.map(item => item.input.query?.directory)).toEqual(["/a", "/b", "/a"])
  } finally {
    a()
    b()
    other()
  }
  expect(closed).toEqual(["consumer-dispose", "consumer-dispose"])
})

test("all nine skill warning kinds preserve source, scope and file identities", async () => {
  const issues = ["invalid_external_skill", "duplicate_external_skill", "external_skill_shadowed",
    "external_skill_scan_failed", "invalid_explicit_skill", "duplicate_explicit_skill", "explicit_skill_shadowed",
    "explicit_skill_scan_failed", "skill_source_failed"].map(kind => ({
    kind, path: "/Project/原名/SKILL.md", scanScope: "remote", sourceKind: "external", message: "technical detail",
  }))
  __setHostTransportForTest({ kind: "browser", async request() {
    return { ok: true, status: 200, headers: {}, body: issues }
  } } as HostTransport)
  expect(await loadSkillIssues({ directory: "/Project" })).toEqual(issues)
})

test("project mode commits one complete patch and a different selection retires reconciliation", async () => {
  const previous = { selectedSource: boardStore.selectedSource, selectEpoch: boardStore.selectEpoch }
  const connected = appStore.connected
  const config = appStore.config
  const requests: TransportRequest[] = []
  const global = Promise.withResolvers<void>()
  __setHostTransportForTest({
    kind: "browser", capabilities: HOST_CAPABILITIES.browser,
    async request(request: TransportRequest) {
      requests.push(request)
      if (request.path === "global/config") await global.promise
      return { ok: true, status: 200, headers: {}, body: { browser: { mode: "extension" } } }
    },
  } as HostTransport)
  try {
    setAppStore("connected", true)
    setBoardStore("selectedSource", { kind: "session", id: "ses_a", directory: "/a" })
    const owner = currentProjectConfigRequestOptions()
    const patch = { browser: { headless: true }, computer: { enabled: false } }
    await saveBrowserMode("extension", { scope: "project", owner, patch })
    expect(requests[0]).toMatchObject({
      path: "config", method: "PATCH", query: { directory: "/a" },
      body: { kind: "json", value: { browser: { headless: true, mode: "extension" }, computer: { enabled: false } } },
    })
    const change = saveBrowserMode("remote_debugging", {
      scope: "default", authority: captureApiAuthority(), current: () => true,
    })
    setBoardStore("selectEpoch", previous.selectEpoch + 1)
    setBoardStore("selectedSource", { kind: "session", id: "ses_b", directory: "/b" })
    global.resolve()
    await expect(change).rejects.toThrow("Browser mode selection changed")
    expect(requests.map(request => request.path)).toEqual(["config", "global/config"])

    __setHostTransportForTest({
      kind: "browser", capabilities: HOST_CAPABILITIES.browser,
      async request(request: TransportRequest) {
        requests.push(request)
        if (request.path === "global/config") return { ok: true, status: 200, headers: {}, body: { browser: { mode: "remote_debugging" } } }
        return { ok: false, status: 409, headers: {}, body: { name: "ProjectEnvironmentConflictError" } }
      },
    } as HostTransport)
    setConfigSnapshot({ browser: { mode: "extension" } })
    await expect(saveBrowserMode("remote_debugging", {
      scope: "default", authority: captureApiAuthority(), current: () => true,
    })).rejects.toMatchObject({ status: 409 })
    expect(requests.at(-1)).toMatchObject({ method: "PATCH", path: "config", query: { directory: "/b" } })
  } finally {
    global.resolve()
    setBoardStore(previous)
    setAppStore("connected", connected)
    setConfigSnapshot(config)
  }
})

test("active transports retain ownership through missing and competing monitor observations", () => {
  for (const activeMode of ["extension", "remote_debugging"] as const) {
    for (const ready of [true, false]) {
      expect(resolveDockTargetMode({
        bucket: "real", activeMode, extensionConnected: ready && activeMode !== "extension",
        nativeRemoteReady: ready && activeMode !== "remote_debugging",
      })).toBe(activeMode)
    }
  }
})

test("only an active download advances progress and only its prepared receipt authorizes installation", async () => {
  await loadAllLocales()
  const listeners: Array<(payload: unknown) => void> = []
  const registered = spyOn(nativeTransport, "listenTauriEvent").mockImplementation(async (_name, callback) => {
    listeners.push(payload => callback({ payload, event: "overlay:desktop-update-progress", id: 1 }))
    return () => {}
  })
  const info = { currentVersion: "1", available: true, version: "2" }
  const prepared = Promise.withResolvers<typeof info & { downloadedBytes: number }>()
  const started = Promise.withResolvers<void>()
  let count = 0
  __setHostTransportForTest({
    kind: "tauri", capabilities: HOST_CAPABILITIES.tauri,
    async native(command) {
      if (command.kind === "desktopUpdate.check") return info
      if (++count === 1) throw new Error("Interrupted download")
      started.resolve()
      return prepared.promise
    },
  } as HostTransport)
  try {
    await checkDesktopUpdate()
    await downloadDesktopUpdate()
    const pending = downloadDesktopUpdate()
    await started.promise
    const progress = (downloadedBytes: number, finished = false, version = "2") => ({ version, downloadedBytes, finished })
    const label = (bytes: number) => t("about.update_progress_unknown", { downloaded: formatDesktopUpdateBytes(bytes) })
    listeners[1](progress(10))
    listeners[0](progress(100, true))
    listeners[1](progress(80, true, "3"))
    listeners[1](progress(5))
    expect(desktopUpdateProgressLabel()).toBe(label(10))
    listeners[1](progress(20, true))
    listeners[1](progress(25))
    expect(desktopUpdateProgressLabel()).toBe(label(20))
    expect(desktopUpdateInfo()).toEqual(info)
    prepared.resolve({ ...info, downloadedBytes: 20 })
    await pending
    expect(desktopUpdateInfo()).toEqual({ ...info, downloadedBytes: 20 })
  } finally {
    stopDesktopUpdateMonitor()
    registered.mockRestore()
  }
})
