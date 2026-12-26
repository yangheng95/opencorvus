import { nativeReceipt } from "./fixtures/host"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { applyZoomPreference } from "../src/services/zoom-preference"
import { HOST_CAPABILITIES, type HostTransport } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { type PersistedOverlaySettings } from "../src/services/persisted-overlay-settings"
import {
  applySettings,
  bootstrapOverlaySettings,
  confirmedPersistedSettingsSnapshot,
  DEFAULT_SETTINGS,
  loadSettings,
  settingsStore,
} from "../src/store/settings"

let initial: PersistedOverlaySettings
let persisted: PersistedOverlaySettings
let saves: PersistedOverlaySettings[]
let persist: (document: PersistedOverlaySettings) => Promise<void>

beforeEach(async () => {
  applySettings({ ...DEFAULT_SETTINGS, serverUrl: "http://zoom-client.invalid", zoom: 1, autoServer: false })
  initial = bootstrapOverlaySettings()
  persisted = structuredClone(initial)
  saves = []
  persist = async () => {}
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request() {
      return { status: 503, ok: false, headers: {}, body: undefined }
    },
    openStream() {
      throw new Error("Zoom preference test fixture has no stream transport")
    },
    native: nativeReceipt(async command => {
      if (command.kind === "settings.load") return structuredClone(persisted)
      if (command.kind === "settings.save") {
        const document = structuredClone(command.payload)
        saves.push(document)
        await persist(document)
        persisted = document
        return command.payload
      }
      throw new Error(`Unexpected host command ${command.kind}`)
    }),
  } satisfies HostTransport)
  await loadSettings()
})

afterEach(() => {
  __setHostTransportForTest(undefined)
  applySettings(DEFAULT_SETTINGS)
})

test("applyZoomPreference clamps and persists zoom through the settings writer", async () => {
  expect(await applyZoomPreference(1.15)).toBe(true)
  expect(settingsStore.zoom).toBe(1.15)
  expect(persisted.zoom).toBe(1.15)
  expect(confirmedPersistedSettingsSnapshot().zoom).toBe(1.15)

  expect(await applyZoomPreference(2.5)).toBe(true)
  expect(settingsStore.zoom).toBe(1.6)
  expect(persisted.zoom).toBe(1.6)
})

test("applyZoomPreference rolls back settingsStore.zoom when persistence fails", async () => {
  const failure = new Error("Zoom settings save failed")
  persist = async () => {
    throw failure
  }
  await expect(applyZoomPreference(1.2)).rejects.toBe(failure)
  expect(settingsStore.zoom).toBe(1)
  expect(confirmedPersistedSettingsSnapshot().zoom).toBe(1)
})

test("applyZoomPreference lets a newer zoom selection supersede an in-flight save", async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  persist = async () => {
    if (saves.length === 1) {
      entered.resolve()
      await release.promise
    }
  }
  const first = applyZoomPreference(1.25)
  await entered.promise
  const second = applyZoomPreference(1)
  release.resolve()
  expect(await Promise.all([first, second])).toEqual([false, true])
  expect(saves.map((document) => document.zoom)).toEqual([1.25, 1])
  expect(settingsStore.zoom).toBe(1)
  expect(persisted.zoom).toBe(1)
})
