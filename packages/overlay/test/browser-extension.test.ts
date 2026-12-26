import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority } from "../src/services/api"
import { getBrowserExtensionStatus } from "../src/services/browser-extension"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  BROWSER_EXTENSION_PROMPT_DISMISSED_KEY,
  browserExtensionNoticePresentation,
  browserExtensionPage,
  browserExtensionPath,
  browserExtensionTabs,
  browserExtensionTargets,
  deriveBrowserExtensionState,
  detectBrowserExtensionShortcutPlatform,
  dismissBrowserExtensionPrompt,
  isNativeRemoteDebuggingActive,
  isNativeRemoteDebuggingReady,
  readBrowserExtensionPromptDismissed,
  resolveBrowserExtensionTarget,
  shouldMonitorBrowserExtensionPrompt,
  shouldShowBrowserExtensionPrompt,
} from "../src/utils/browser-extension"

test("projects installation, waiting, paused and ready states including a paired ZIP", () => {
  const status = { portSync: "not_installed" as const, installed: false, connected: false, paused: false }
  expect(deriveBrowserExtensionState(status)).toBe("not_installed")
  expect(deriveBrowserExtensionState({ ...status, installed: true, portSync: "synced" })).toBe("synced")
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

test("persists browser extension prompt dismissal and degrades safely when storage throws", () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
  }
  expect(readBrowserExtensionPromptDismissed(storage)).toBe(false)
  dismissBrowserExtensionPrompt(storage)
  expect(store.get(BROWSER_EXTENSION_PROMPT_DISMISSED_KEY)).toBe("1")
  expect(readBrowserExtensionPromptDismissed(storage)).toBe(true)

  const throwingStorage = {
    getItem: () => {
      throw new Error("blocked")
    },
    setItem: () => {
      throw new Error("blocked")
    },
  }
  expect(readBrowserExtensionPromptDismissed(throwingStorage)).toBe(false)
  expect(() => dismissBrowserExtensionPrompt(throwingStorage)).not.toThrow()
})

test("computes proactive prompt monitoring and visibility across installation lifecycle states", () => {
  const active = {
    connected: true,
    dismissed: false,
    popoverOpen: false,
    retiredAfterConnect: false,
  }
  expect(shouldMonitorBrowserExtensionPrompt(active)).toBe(true)
  expect(shouldShowBrowserExtensionPrompt({ ...active, state: undefined })).toBe(false)
  expect(shouldShowBrowserExtensionPrompt({ ...active, state: "not_installed" })).toBe(true)
  expect(shouldShowBrowserExtensionPrompt({ ...active, state: "synced" })).toBe(true)
  expect(shouldShowBrowserExtensionPrompt({ ...active, state: "connected" })).toBe(false)
  expect(shouldShowBrowserExtensionPrompt({ ...active, state: "paused" })).toBe(false)

  // Keeps the open popover visible when the extension connects mid-setup, then retires on close.
  const connectedWhileOpen = { ...active, popoverOpen: true, retiredAfterConnect: true, state: "connected" as const }
  expect(shouldMonitorBrowserExtensionPrompt(connectedWhileOpen)).toBe(true)
  expect(shouldShowBrowserExtensionPrompt(connectedWhileOpen)).toBe(true)

  const retiredClosed = { ...active, popoverOpen: false, retiredAfterConnect: true, state: "connected" as const }
  expect(shouldMonitorBrowserExtensionPrompt(retiredClosed)).toBe(false)
  expect(shouldShowBrowserExtensionPrompt(retiredClosed)).toBe(false)

  // Explicit dismissal stops background monitoring and hide the prompt.
  const dismissed = { ...active, dismissed: true, state: "not_installed" as const }
  expect(shouldMonitorBrowserExtensionPrompt(dismissed)).toBe(false)
  expect(shouldShowBrowserExtensionPrompt(dismissed)).toBe(false)

  const unavailable = { ...active, state: undefined }
  expect(shouldMonitorBrowserExtensionPrompt(unavailable)).toBe(true)
  expect(shouldShowBrowserExtensionPrompt(unavailable)).toBe(false)

  const offline = { ...active, connected: false, state: "not_installed" as const }
  expect(shouldMonitorBrowserExtensionPrompt(offline)).toBe(false)
  expect(shouldShowBrowserExtensionPrompt(offline)).toBe(false)
})

test("projects unified rail notice tone, badge and title keys across extension states", () => {
  expect(browserExtensionNoticePresentation("not_installed", false)).toEqual({
    tone: "accent",
    badgeKey: "browser_extension.prompt.badge_install",
    titleKey: "browser_extension.prompt.title",
  })
  expect(browserExtensionNoticePresentation("not_installed", true)).toEqual({
    tone: "accent",
    badgeKey: "browser_extension.prompt.badge_installing",
    titleKey: "browser_extension.prompt.title",
  })
  expect(browserExtensionNoticePresentation("synced", false)).toEqual({
    tone: "warn",
    badgeKey: "browser_extension.prompt.badge_waiting",
    titleKey: "browser_extension.prompt.title_waiting",
  })
  expect(browserExtensionNoticePresentation("paused", false)).toEqual({
    tone: "warn",
    badgeKey: "browser_extension.prompt.badge_waiting",
    titleKey: "browser_extension.prompt.title_waiting",
  })
  expect(browserExtensionNoticePresentation("connected", false)).toEqual({
    tone: "ok",
    badgeKey: "browser_extension.prompt.badge_connected",
    titleKey: "browser_extension.prompt.title_connected",
  })
})

test("projects adaptive browser setup targets, inspect URLs, and platform shortcuts with detected browsers first", () => {
  const targets = browserExtensionTargets([
    {
      id: "edge",
      name: "Microsoft Edge",
      extensionsUrl: "edge://extensions",
      inspectUrl: "edge://inspect/#remote-debugging",
    },
    {
      id: "brave",
      name: "Brave",
      extensionsUrl: "brave://extensions",
      inspectUrl: "brave://inspect/#remote-debugging",
    },
  ])
  expect(targets).toEqual([
    {
      id: "edge",
      name: "Edge",
      extensionsUrl: "edge://extensions",
      inspectUrl: "edge://inspect/#remote-debugging",
      detected: true,
      toggleLocation: "sidebar",
    },
    {
      id: "brave",
      name: "Brave",
      extensionsUrl: "brave://extensions",
      inspectUrl: "brave://inspect/#remote-debugging",
      detected: true,
      toggleLocation: "top_right",
    },
    {
      id: "chrome",
      name: "Chrome",
      extensionsUrl: "chrome://extensions",
      inspectUrl: "chrome://inspect/#remote-debugging",
      detected: false,
      toggleLocation: "top_right",
    },
  ])
  expect(resolveBrowserExtensionTarget(targets).id).toBe("edge")
  expect(resolveBrowserExtensionTarget(targets, "chrome").id).toBe("chrome")
  expect(resolveBrowserExtensionTarget(targets, "arc").id).toBe("edge")

  const fallbackTargets = browserExtensionTargets([])
  expect(fallbackTargets.map((item) => [item.id, item.detected, item.toggleLocation, item.inspectUrl])).toEqual([
    ["chrome", false, "top_right", "chrome://inspect/#remote-debugging"],
    ["edge", false, "sidebar", "edge://inspect/#remote-debugging"],
  ])

  expect(detectBrowserExtensionShortcutPlatform("MacIntel")).toBe("mac")
  expect(detectBrowserExtensionShortcutPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac")
  expect(detectBrowserExtensionShortcutPlatform("Win32")).toBe("other")
  expect(detectBrowserExtensionShortcutPlatform("Linux x86_64")).toBe("other")
})

test("projects native remote debugging readiness and active mode state", () => {
  const unavailable = {
    currentMode: "isolated" as const,
    nativeRemoteDebugging: { available: false, activeBrowser: null, browsers: [] },
  }
  const available = {
    currentMode: "isolated" as const,
    nativeRemoteDebugging: {
      available: true,
      activeBrowser: {
        id: "chrome" as const,
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        port: 9222,
      },
      browsers: [
        {
          id: "chrome" as const,
          name: "Google Chrome",
          inspectUrl: "chrome://inspect/#remote-debugging",
          port: 9222,
        },
      ],
    },
  }
  expect(isNativeRemoteDebuggingReady(unavailable)).toBe(false)
  expect(isNativeRemoteDebuggingActive(unavailable)).toBe(false)
  expect(isNativeRemoteDebuggingReady(available)).toBe(true)
  expect(isNativeRemoteDebuggingActive(available)).toBe(false)
  expect(isNativeRemoteDebuggingActive({ ...available, currentMode: "remote_debugging" })).toBe(true)
  expect(isNativeRemoteDebuggingActive({ ...unavailable, currentMode: "remote_debugging" })).toBe(false)
})

afterEach(() => {
  __setHostTransportForTest(undefined)
})

test("getBrowserExtensionStatus forwards caller AbortSignal and returns parsed status", async () => {
  const requests: TransportRequest[] = []
  const controller = new AbortController()
  const payload = {
    currentMode: "isolated",
    installed: false,
    connected: false,
    paused: false,
    portSync: "not_installed",
    tabCount: 0,
    attachedTabCount: 0,
    tabs: [],
    detectedBrowsers: [],
    nativeRemoteDebugging: { available: false, activeBrowser: null, browsers: [] },
  }
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request(req) {
      requests.push(req)
      return { status: 200, ok: true, headers: {}, body: payload }
    },
    openStream() {
      return { close() {} }
    },
    async native() {
      throw new Error("native not used")
    },
  } satisfies HostTransport)

  const status = await getBrowserExtensionStatus(captureApiAuthority(), { signal: controller.signal })
  expect(status).toEqual(payload as unknown as typeof status)
  expect(requests).toHaveLength(1)
  expect(requests[0]!.path).toBe("global/browser-extension/status")
  expect(requests[0]!.signal).toBe(controller.signal)
})
