import { expect, test } from "bun:test"
import {
  browserExtensionPage, browserExtensionPath, browserExtensionTabs, deriveBrowserExtensionState,
} from "../src/utils/browser-extension"

test("projects installation, waiting, paused and ready states including a paired ZIP", () => {
  const status = { installed: false, connected: false, paused: false }
  expect(deriveBrowserExtensionState(status)).toBe("not_installed")
  expect(deriveBrowserExtensionState({ ...status, installed: true })).toBe("waiting_connection")
  const live = { ...status, installed: true, connected: true }
  expect(deriveBrowserExtensionState({ ...live, paused: true })).toBe("paused")
  expect(deriveBrowserExtensionState(live)).toBe("connected")
  expect(deriveBrowserExtensionState({ ...live, installed: false })).toBe("connected")
})

const relayUrl = "ws://127.0.0.1:4070/global/browser-extension/ws"
const base = { active: false, title: "", url: "https://example.org" }

test("lists controllable pages with the focused active page first, then active and attached tabs", () => {
  const tabs = [
    { ...base, id: 1 },
    { ...base, id: 2, url: "chrome://extensions" },
    { ...base, id: 3, url: "http://localhost:4070/ui/" },
    { ...base, id: 4, active: true },
    { ...base, id: 5, attached: true, url: "http://localhost:4071/ui/" },
    { ...base, id: 6, active: true, focused: true, attached: true },
    { ...base, id: 7, url: "edge://settings" },
    { ...base, id: 8, url: "about:blank" },
    { ...base, id: 9, url: "invalid" },
  ]
  const rows = browserExtensionTabs({ tabs, relayUrl })
  expect(rows.map(({ id, attached }) => [id, attached])).toEqual([[6, true], [4, false], [5, true], [1, false], [8, false]])
})

test("orders awake pages ahead of sleeping pages before comparing attachment within each group", () => {
  const tabs = [
    { ...base, id: 1, discarded: true },
    { ...base, id: 2, discarded: true, attached: true },
    { ...base, id: 3, focused: true },
    { ...base, id: 4, attached: true, discarded: false },
    { ...base, id: 5, active: true },
    { ...base, id: 6, active: true, focused: true },
  ]
  expect(browserExtensionTabs({ tabs, relayUrl }).map(({ id, discarded }) => [id, discarded])).toEqual([
    [6, false], [5, false], [4, false], [3, false], [2, true], [1, true],
  ])
})

test("projects display titles and origins for ordinary, blank and address-titled pages", () => {
  const url = "https://reader@example.org:8443/private?item=1#part"
  const tabs = [
    { ...base, id: 1, title: " \u202eResearch\n   notes  " },
    { ...base, id: 2, url, title: url },
    { ...base, id: 3, url: "about:blank" },
    { ...base, id: 4, title: "OpenCorvus: Evidence Lineage" },
  ]
  expect(browserExtensionTabs({ tabs, relayUrl }).map(({ title, host }) => [title, host])).toEqual([
    ["Research notes", "example.org"], ["example.org:8443", "example.org:8443"], ["about:blank", "about:blank"],
    ["OpenCorvus: Evidence Lineage", "example.org"],
  ])
})

test("formats paste-ready extension addresses and paths with spaces", () => {
  expect(browserExtensionPage("chrome")).toBe("chrome://extensions")
  expect(browserExtensionPage("edge")).toBe("edge://extensions")
  expect(browserExtensionPath('  "C:\\Local Data\\插件" \r\n')).toBe("C:\\Local Data\\插件")
  expect(browserExtensionPath("/home/alex/My Browser/extension")).toBe("/home/alex/My Browser/extension")
})
