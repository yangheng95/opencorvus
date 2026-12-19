import type { BrowserExtensionStatus } from "@opencorvus-ai/sdk"

export type BrowserExtensionState = "not_installed" | "waiting_connection" | "paused" | "connected"

export function deriveBrowserExtensionState(
  status: Pick<BrowserExtensionStatus, "connected" | "paused" | "installed">,
): BrowserExtensionState {
  // An extension loaded from the private ZIP can connect without an unpacked directory.
  if (status.connected) return status.paused ? "paused" : "connected"
  return status.installed ? "waiting_connection" : "not_installed"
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
