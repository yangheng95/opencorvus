import { afterEach, beforeEach, expect, test } from "bun:test"
import { captureApiAuthority, configure } from "../src/services/api-state"
import { composerReferenceCatalogScope } from "../src/services/expert-squad-scope"
import type { HostTransport } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { activeProjectDirectory } from "../src/services/project-directory"
import { ensureDefaultDirectory } from "../src/services/workspace"
import { setConnectionStatus } from "../src/store/app"
import { setBoardStore } from "../src/store/board"
import {
  applySettings,
  bootstrapOverlaySettings,
  confirmedPersistedSettingsSnapshot,
  DEFAULT_SETTINGS,
  loadSettings,
  setSavedDirectory,
  settingsStore,
} from "../src/store/settings"

const directory = "C:/owned-startup/甲 旧选择"
const persisted = bootstrapOverlaySettings({
  ...DEFAULT_SETTINGS,
  serverUrl: "http://startup-scope.invalid",
  autoServer: false,
  savedDirectory: directory,
  workspaceDirectory: directory,
  workspaceTaskID: "tsk_saved",
  lastSelectedModel: "openai/gpt-6.1-sol",
  locale: "en-US",
  zoom: 1.1,
})

function stored(value: typeof persisted | null) {
  __setHostTransportForTest({
    kind: "browser",
    async native(command) {
      if (command.kind === "settings.load") return structuredClone(value)
      throw new Error(`Unexpected native command ${command.kind}`)
    },
  } as HostTransport)
}

beforeEach(() => {
  setBoardStore({ selectedSource: null, board: null, taskSwitching: false })
  setConnectionStatus("online")
  configure({ serverUrl: persisted.serverUrl, directory: "", username: "opencorvus", password: "" })
  stored(persisted)
})

afterEach(() => {
  __setHostTransportForTest(undefined)
  applySettings(DEFAULT_SETTINGS)
  setSavedDirectory("")
  setConnectionStatus("offline")
  configure({ serverUrl: DEFAULT_SETTINGS.serverUrl, directory: "", username: "opencorvus", password: "" })
})

test("cold settings publish the saved preference and global scope before workspace admission", async () => {
  await loadSettings()
  expect({
    directory: settingsStore.directory,
    savedDirectory: settingsStore.savedDirectory,
    activeDirectory: activeProjectDirectory(),
    catalog: composerReferenceCatalogScope(),
    serverUrl: settingsStore.serverUrl,
    locale: settingsStore.locale,
    zoom: settingsStore.zoom,
    savedTask: settingsStore.workspaceTaskID,
    savedWorkspace: settingsStore.workspaceDirectory,
    model: settingsStore.lastSelectedModel,
  }).toEqual({
    directory: "",
    savedDirectory: directory,
    activeDirectory: "",
    catalog: { kind: "global" },
    serverUrl: persisted.serverUrl,
    locale: "en-US",
    zoom: 1.1,
    savedTask: "tsk_saved",
    savedWorkspace: directory,
    model: "openai/gpt-6.1-sol",
  })
  expect(confirmedPersistedSettingsSnapshot()).toEqual(persisted)
  expect(bootstrapOverlaySettings(settingsStore)).toEqual(persisted)
})

test("ordinary default-directory resolution accepts the saved project and retains its preference", async () => {
  await loadSettings()
  expect(await ensureDefaultDirectory()).toBe(true)
  expect({
    directory: activeProjectDirectory(),
    saved: settingsStore.savedDirectory,
    catalog: composerReferenceCatalogScope(),
  }).toEqual({ directory, saved: directory, catalog: { kind: "project", directory, authority: captureApiAuthority() } })
  expect(confirmedPersistedSettingsSnapshot()).toEqual(persisted)
})

test("an empty settings record publishes the default directory-free startup state", async () => {
  stored(null)
  await loadSettings()
  expect({
    directory: settingsStore.directory,
    saved: settingsStore.savedDirectory,
    catalog: composerReferenceCatalogScope(),
  }).toEqual({ directory: "", saved: "", catalog: { kind: "global" } })
})
