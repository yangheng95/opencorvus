import { afterEach, expect, test } from "bun:test"
import { decodeDesktopUpdateCommandError, type OverlaySettingsMutation } from "@opencorvus-ai/transport-protocol"
import { createTauriTransport } from "../src/services/tauri-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  applySettings,
  bootstrapOverlaySettings,
  confirmedPersistedSettingsSnapshot,
  DEFAULT_SETTINGS,
  saveSettings,
  settingsStore,
} from "../src/store/settings"
import { appStore, setAppStore } from "../src/store/app"
import { configure } from "../src/services/api-state"
import {
  checkDesktopUpdate,
  desktopUpdateCheck,
  desktopUpdateError,
  desktopUpdateInstalling,
  downloadDesktopUpdate,
  installDesktopUpdate,
  stopDesktopUpdateMonitor,
} from "../src/services/desktop-update"

const original = Object.getOwnPropertyDescriptor(globalThis, "window")
const serverUrl = "http://127.0.0.1:27887"
function nativeBridge(invoke: (command: string, args: { mutation?: OverlaySettingsMutation }) => Promise<unknown>, listen?: () => Promise<() => void>) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI__: { core: { invoke }, event: { listen } } },
  })
  __setHostTransportForTest(createTauriTransport())
  applySettings({ ...DEFAULT_SETTINGS, autoServer: true, serverUrl })
  configure({ serverUrl })
}

afterEach(() => {
  stopDesktopUpdateMonitor()
  __setHostTransportForTest(undefined)
  if (original) Object.defineProperty(globalThis, "window", original)
  else Reflect.deleteProperty(globalThis, "window")
  applySettings(DEFAULT_SETTINGS)
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl })
  setAppStore("serverPid", undefined)
})

test("settings sends the authored fields and projects the native committed document", async () => {
  const intent = {
    serverUrl,
    directory: "D:/project",
    productPillar: "code" as const,
    conversationTarget: "chat" as const,
  }
  const committed = bootstrapOverlaySettings({
    ...DEFAULT_SETTINGS,
    serverUrl,
    autoServer: true,
    locale: "zh-CN",
    theme: "light",
    projectComposerIntents: [intent],
  })
  const requests: unknown[] = []
  nativeBridge(async (command, args) => {
    if (command !== "overlay_settings_save" || !args.mutation) throw new Error(command)
    requests.push([command, args.mutation.fields, args.mutation.projectComposerIntent, args.mutation.payload.theme])
    return committed
  })
  await saveSettings({ overrides: { theme: "light" }, projectComposerIntent: intent })
  expect(requests).toEqual([["overlay_settings_save", ["theme", "projectComposerIntents"], intent, "light"]])
  expect(confirmedPersistedSettingsSnapshot()).toEqual(committed)
})

test("install rejection projects the exact recovered server and retains the installation diagnostic", async () => {
  const info = { url: "http://127.0.0.1:27888", pid: 781, port: 27888, occurrenceId: "local-27888-01" }
  const failure = {
    code: "DESKTOP_UPDATE_INSTALL_FAILED",
    message: "install failed",
    recovery: { kind: "ready" as const, value: info },
  }
  expect(decodeDesktopUpdateCommandError(failure)).toEqual(failure)
  nativeBridge(async (command, args) => {
    if (command === "overlay_desktop_update_check")
      return { available: true, currentVersion: "1.0.0", version: "1.1.0", downloadedBytes: 25 }
    if (command === "overlay_desktop_update_install") throw failure
    if (command === "overlay_settings_save" && args.mutation) return args.mutation.payload
    throw new Error(command)
  })
  await checkDesktopUpdate()
  await installDesktopUpdate("1.1.0")
  expect({ pid: appStore.serverPid, url: settingsStore.serverUrl, error: desktopUpdateError() }).toEqual({
    pid: 781,
    url: info.url,
    error: "DESKTOP_UPDATE_INSTALL_FAILED: install failed",
  })
})

test("monitor retires delayed and renewed progress subscriptions once each", async () => {
  const registered = Promise.withResolvers<() => void>()
  const retired: string[] = []
  let registrations = 0
  nativeBridge(
    async () => ({ available: true, currentVersion: "1.0.0", version: "1.1.0" }),
    async () => {
      if (++registrations === 1) return registered.promise
      return () => {
        retired.push("renewed")
      }
    },
  )
  await checkDesktopUpdate()
  const pending = downloadDesktopUpdate()
  stopDesktopUpdateMonitor()
  registered.resolve(() => {
    retired.push("late")
  })
  await pending
  await downloadDesktopUpdate()
  stopDesktopUpdateMonitor()
  await Promise.resolve()
  expect(retired).toEqual(["late", "renewed"])
})

test("desktopUpdateInstalling tracks active install lifecycle and preserves numeric checkedAt", async () => {
  const gate = Promise.withResolvers<void>()
  nativeBridge(async (command) => {
    if (command === "overlay_desktop_update_check")
      return { available: true, currentVersion: "1.0.0", version: "1.2.0", downloadedBytes: 1024 }
    if (command === "overlay_desktop_update_install") {
      await gate.promise
      return undefined
    }
    throw new Error(command)
  })
  await checkDesktopUpdate()
  expect(desktopUpdateInstalling()).toBe(false)
  const pending = installDesktopUpdate("1.2.0")
  expect(desktopUpdateInstalling()).toBe(true)
  gate.resolve()
  await pending
  expect(desktopUpdateInstalling()).toBe(false)
  expect(typeof desktopUpdateCheck().checkedAt).toBe("number")
})
