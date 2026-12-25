import type { BrowserExtensionStatus } from "@opencorvus-ai/sdk"

export type BrowserExtensionState = BrowserExtensionStatus["portSync"] | "paused" | "connected"
export type BrowserExtensionBrowserId = "chrome" | "edge" | "brave" | "chromium" | "arc"
export type BrowserExtensionShortcutPlatform = "mac" | "other"

export interface BrowserExtensionTarget {
  id: BrowserExtensionBrowserId
  name: string
  extensionsUrl: string
  inspectUrl: string
  detected: boolean
  toggleLocation: "top_right" | "sidebar"
}

const FALLBACK_BROWSER_TARGETS: readonly Omit<BrowserExtensionTarget, "detected">[] = [
  {
    id: "chrome",
    name: "Chrome",
    extensionsUrl: "chrome://extensions",
    inspectUrl: "chrome://inspect/#remote-debugging",
    toggleLocation: "top_right",
  },
  {
    id: "edge",
    name: "Edge",
    extensionsUrl: "edge://extensions",
    inspectUrl: "edge://inspect/#remote-debugging",
    toggleLocation: "sidebar",
  },
]

function shortBrowserLabel(id: BrowserExtensionBrowserId, name: string): string {
  if (id === "chrome") return "Chrome"
  if (id === "edge") return "Edge"
  return name.trim() || id
}

function isBrowserId(value: string): value is BrowserExtensionBrowserId {
  return value === "chrome" || value === "edge" || value === "brave" || value === "chromium" || value === "arc"
}

function defaultInspectUrl(id: BrowserExtensionBrowserId): string {
  if (id === "edge") return "edge://inspect/#remote-debugging"
  if (id === "brave") return "brave://inspect/#remote-debugging"
  if (id === "arc") return "arc://inspect/#remote-debugging"
  return "chrome://inspect/#remote-debugging"
}

export function browserExtensionTargets(
  detected?: ReadonlyArray<{ id: string; name: string; extensionsUrl: string; inspectUrl?: string }>,
): BrowserExtensionTarget[] {
  const result: BrowserExtensionTarget[] = []
  const seen = new Set<BrowserExtensionBrowserId>()
  for (const item of detected ?? []) {
    if (!isBrowserId(item.id) || seen.has(item.id)) continue
    seen.add(item.id)
    result.push({
      id: item.id,
      name: shortBrowserLabel(item.id, item.name),
      extensionsUrl: item.extensionsUrl,
      inspectUrl: item.inspectUrl?.trim() || defaultInspectUrl(item.id),
      detected: true,
      toggleLocation: item.id === "edge" ? "sidebar" : "top_right",
    })
  }
  for (const fallback of FALLBACK_BROWSER_TARGETS) {
    if (seen.has(fallback.id)) continue
    seen.add(fallback.id)
    result.push({ ...fallback, detected: false })
  }
  return result
}

export function isNativeRemoteDebuggingReady(
  status: Pick<BrowserExtensionStatus, "nativeRemoteDebugging"> | undefined,
): boolean {
  return Boolean(status?.nativeRemoteDebugging?.available)
}

export function isNativeRemoteDebuggingActive(
  status: Pick<BrowserExtensionStatus, "currentMode" | "nativeRemoteDebugging"> | undefined,
): boolean {
  return status?.currentMode === "remote_debugging" && isNativeRemoteDebuggingReady(status)
}

export function resolveBrowserExtensionTarget(
  targets: readonly BrowserExtensionTarget[],
  selectedId?: BrowserExtensionBrowserId,
): BrowserExtensionTarget {
  if (selectedId) {
    const matched = targets.find((item) => item.id === selectedId)
    if (matched) return matched
  }
  return targets[0] ?? { ...FALLBACK_BROWSER_TARGETS[0], detected: false }
}

export function detectBrowserExtensionShortcutPlatform(platformHint?: string): BrowserExtensionShortcutPlatform {
  const value =
    platformHint ??
    (typeof navigator !== "undefined" ? `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}` : "")
  return /mac|darwin|iphone|ipad/i.test(value) ? "mac" : "other"
}

export function deriveBrowserExtensionState(
  status: Pick<BrowserExtensionStatus, "connected" | "paused" | "portSync" | "installed">,
): BrowserExtensionState {
  // An extension loaded from the private ZIP can connect without an unpacked directory.
  if (status.connected) return status.paused ? "paused" : "connected"
  return status.portSync
}

export function browserExtensionPortIssue(status: Pick<BrowserExtensionStatus, "portSync"> | undefined) {
  const kind = status?.portSync
  if (!kind || kind === "synced" || kind === "not_installed") return
  return { kind, canRegenerate: kind === "mismatch" || kind === "failed" || kind === "unpaired" }
}

export function browserExtensionTabs(status: Pick<BrowserExtensionStatus, "tabs" | "relayUrl">) {
  const relayPort = new URL(status.relayUrl).port
  return status.tabs.flatMap((tab) => {
    if (!URL.canParse(tab.url)) return []
    const url = new URL(tab.url)
    const blank = tab.url === "about:blank"
    if (!blank && url.protocol !== "https:" && url.protocol !== "http:") return []
    const local = /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)
    if (local && url.port === relayPort && /^\/ui(?:\/|$)/.test(url.pathname)) return []

    const host = blank ? "about:blank" : url.host
    const title = tab.title.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim()
    return [{
      id: tab.id,
      host,
      title: !title || /^https?:\/\//i.test(title) ? host : title.replaceAll(tab.url, host),
      active: tab.active,
      focused: tab.focused === true,
      discarded: tab.discarded === true,
      attached: tab.attached === true,
    }]
  }).sort((a, b) =>
    Number(b.active) - Number(a.active) ||
    Number(b.active && b.focused) - Number(a.active && a.focused) ||
    Number(a.discarded) - Number(b.discarded) ||
    Number(b.attached) - Number(a.attached),
  )
}

export type BrowserExtensionTabItem = ReturnType<typeof browserExtensionTabs>[number]

export function browserExtensionPage(browser: "chrome" | "edge") {
  return browser + "://extensions"
}

export function browserExtensionPath(installDir: string) {
  return installDir.trim().replace(/^"(.+)"$/, "$1")
}

export const BROWSER_EXTENSION_PROMPT_DISMISSED_KEY = "opencorvus.browser_extension_prompt.dismissed.v1"

type PromptStorage = Pick<Storage, "getItem" | "setItem">

function defaultPromptStorage(): PromptStorage | undefined {
  if (typeof window === "undefined") return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function readBrowserExtensionPromptDismissed(
  storage: PromptStorage | undefined = defaultPromptStorage(),
): boolean {
  if (!storage) return false
  try {
    return storage.getItem(BROWSER_EXTENSION_PROMPT_DISMISSED_KEY) === "1"
  } catch {
    return false
  }
}

export function dismissBrowserExtensionPrompt(
  storage: PromptStorage | undefined = defaultPromptStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(BROWSER_EXTENSION_PROMPT_DISMISSED_KEY, "1")
  } catch {
    // Restricted storage contexts still hide the prompt for the current window.
  }
}

export interface BrowserExtensionPromptMonitorInput {
  connected: boolean
  dismissed: boolean
  popoverOpen: boolean
  retiredAfterConnect: boolean
}

export function shouldMonitorBrowserExtensionPrompt(input: BrowserExtensionPromptMonitorInput): boolean {
  if (!input.connected) return false
  if (input.popoverOpen) return true
  return !input.dismissed && !input.retiredAfterConnect
}

export interface BrowserExtensionPromptVisibilityInput extends BrowserExtensionPromptMonitorInput {
  state: BrowserExtensionState | undefined
}

export function shouldShowBrowserExtensionPrompt(input: BrowserExtensionPromptVisibilityInput): boolean {
  if (!input.connected || input.dismissed) return false
  if (input.popoverOpen) return true
  if (input.retiredAfterConnect) return false
  return !!input.state && input.state !== "connected" && input.state !== "paused"
}

export interface BrowserExtensionNoticePresentation {
  tone: "accent" | "warn" | "ok"
  badgeKey:
    | "browser_extension.prompt.badge_installing"
    | "browser_extension.prompt.badge_install"
    | "browser_extension.prompt.badge_waiting"
    | "browser_extension.prompt.badge_connected"
  titleKey:
    | "browser_extension.prompt.title"
    | "browser_extension.prompt.title_waiting"
    | "browser_extension.prompt.title_connected"
}

export function browserExtensionNoticePresentation(
  state: BrowserExtensionState | undefined,
  busy: boolean,
): BrowserExtensionNoticePresentation {
  if (state === "connected") {
    return {
      tone: "ok",
      badgeKey: "browser_extension.prompt.badge_connected",
      titleKey: "browser_extension.prompt.title_connected",
    }
  }
  if (state && state !== "not_installed") {
    return {
      tone: "warn",
      badgeKey: "browser_extension.prompt.badge_waiting",
      titleKey: "browser_extension.prompt.title_waiting",
    }
  }
  return {
    tone: "accent",
    badgeKey: busy ? "browser_extension.prompt.badge_installing" : "browser_extension.prompt.badge_install",
    titleKey: "browser_extension.prompt.title",
  }
}
