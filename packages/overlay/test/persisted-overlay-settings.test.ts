import { expect, test } from "bun:test"
import { parsePersistedOverlaySettings, validateOverlaySettings } from "../src/services/persisted-overlay-settings"
import { mergeBrowserOverlaySettings } from "../src/services/overlay-settings-storage"
import { bootstrapOverlaySettings, DEFAULT_SETTINGS } from "../src/store/settings"

const serverUrl = "http://127.0.0.1:9080/owned/%E4%B8%AD/"
const directory = "C:/项目/工作区"
const preferences = bootstrapOverlaySettings({
  ...DEFAULT_SETTINGS,
  serverUrl,
  autoServer: false,
  username: " user ",
  password: " example ",
  projectEditor: "cursor",
  initGit: true,
  sidebarCollapsed: true,
  sidebarWidth: 287,
  rightDockWidth: 419,
  workLedgerOrganization: "one-list",
  workLedgerSort: "manual",
  zoom: 1.25,
  locale: "zh-CN",
  savedDirectory: directory,
  workspaceTaskID: "tsk_settings",
  workspaceDirectory: directory,
  desktopNotifications: false,
  lastSelectedModel: "provider/model",
  projectComposerIntents: [{ serverUrl, directory, productPillar: "work", conversationTarget: "mission" }],
})

test("v3 upgrades the complete v2 record using the active editor and retains project preferences", () => {
  const saved = Object.freeze({ ...preferences, preferredProjectEditor: "pycharm" })
  const current = parsePersistedOverlaySettings(saved)
  expect(current).toEqual(preferences)
  expect(current.projectEditor).toBe("cursor")
  expect(parsePersistedOverlaySettings(current)).toBe(current)
  expect(() => validateOverlaySettings(saved)).toThrow(TypeError)
})

for (const [retired, theme] of [
  ["vscode-dark", "dark"],
  ["graphite-violet", "dark"],
  ["ivory", "light"],
  ["sage", "light"],
  ["mist-blue", "light"],
] as const) {
  test(`upgrades ${retired} to ${theme} and preserves the complete browser document`, () => {
    const previous = Object.freeze({ ...preferences, theme: retired, preferredProjectEditor: "pycharm" })
    const canonical = parsePersistedOverlaySettings(previous)
    const expected = { ...preferences, theme }
    expect(canonical).toEqual(expected)
    expect(parsePersistedOverlaySettings(canonical)).toBe(canonical)
    expect(mergeBrowserOverlaySettings(canonical, { ...canonical, zoom: 1.1 }, ["zoom"]))
      .toEqual({ ...expected, zoom: 1.1 })
    expect(() => validateOverlaySettings(previous)).toThrow(TypeError)
  })
}

test("unknown themes and malformed preferences return the strict persistence error", () => {
  for (const invalid of [{ theme: "unknown" }, { theme: " sage " }, { theme: "ivory", zoom: 3 }]) {
    expect(() => parsePersistedOverlaySettings({ ...preferences, ...invalid }))
      .toThrow(new TypeError("persisted overlay settings payload is invalid"))
  }
})
