import type { BrowserExtensionStatus, ConfigGetResponse } from "@opencorvus-ai/sdk"

export type BrowserMode = BrowserExtensionStatus["currentMode"]
export type ComputerCaptureScope = "auto" | "window" | "desktop"

export const DEFAULT_SENSITIVE_APPS = [
  "1Password",
  "Bitwarden",
  "KeePass",
  "KeePassXC",
  "LastPass",
  "Dashlane",
  "Keychain Access",
  "Credential Manager",
  "SecurityAgent",
  "CoreServicesUIAgent",
  "UserAccountControl",
  "consent",
  "CredentialUIBroker",
  "polkit-gnome-authentication-agent",
  "polkit-kde-authentication-agent",
  "gcr-prompter",
  "seahorse",
]

export interface BrowserComputerDraft {
  browserEnabled: boolean
  browserMode: BrowserMode
  cdpEndpoint: string
  allowPrivateNetwork: boolean
  browserHeadless: boolean
  computerEnabled: boolean
  captureScope: ComputerCaptureScope
  agentCursor: boolean
  appDenylist: string
}

export function parseAppDenylist(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function parseBrowserConfig(config: ConfigGetResponse | null | undefined) {
  const browser = config?.browser && typeof config.browser === "object" ? config.browser : {}
  const mode: BrowserMode =
    browser.mode === "extension" ||
    browser.mode === "remote_debugging" ||
    browser.mode === "attached_chrome" ||
    browser.mode === "cdp_endpoint"
      ? browser.mode
      : "isolated"
  return {
    enabled: browser.enabled !== false,
    mode,
    cdpEndpoint: typeof browser.cdp_endpoint === "string" ? browser.cdp_endpoint : "",
    allowPrivateNetwork: browser.allow_private_network === true,
    headless: browser.headless === true,
  }
}

export function parseComputerConfig(config: ConfigGetResponse | null | undefined) {
  const computer = config?.computer && typeof config.computer === "object" ? config.computer : {}
  const rawScope: unknown = computer.default_capture_scope
  const scope: ComputerCaptureScope = rawScope === "window" || rawScope === "desktop" ? rawScope : "auto"
  const denylist = Array.isArray(computer.app_denylist)
    ? computer.app_denylist.filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0)
    : DEFAULT_SENSITIVE_APPS
  return {
    enabled: computer.enabled !== false,
    defaultCaptureScope: scope,
    agentCursor: computer.agent_cursor !== false,
    appDenylist: denylist.join(", "),
  }
}

export function parseBrowserComputerDraft(config: ConfigGetResponse | null | undefined): BrowserComputerDraft {
  const browser = parseBrowserConfig(config)
  const computer = parseComputerConfig(config)
  return {
    browserEnabled: browser.enabled,
    browserMode: browser.mode,
    cdpEndpoint: browser.cdpEndpoint,
    allowPrivateNetwork: browser.allowPrivateNetwork,
    browserHeadless: browser.headless,
    computerEnabled: computer.enabled,
    captureScope: computer.defaultCaptureScope,
    agentCursor: computer.agentCursor,
    appDenylist: computer.appDenylist,
  }
}

export function isBrowserComputerDraftDirty(
  draft: Readonly<BrowserComputerDraft>,
  saved: Readonly<BrowserComputerDraft>,
): boolean {
  if (
    draft.browserEnabled !== saved.browserEnabled ||
    draft.browserMode !== saved.browserMode ||
    draft.cdpEndpoint.trim() !== saved.cdpEndpoint.trim() ||
    draft.allowPrivateNetwork !== saved.allowPrivateNetwork ||
    draft.browserHeadless !== saved.browserHeadless ||
    draft.computerEnabled !== saved.computerEnabled ||
    draft.captureScope !== saved.captureScope ||
    draft.agentCursor !== saved.agentCursor
  ) {
    return true
  }
  const draftApps = parseAppDenylist(draft.appDenylist)
  const savedApps = parseAppDenylist(saved.appDenylist)
  if (draftApps.length !== savedApps.length) return true
  return draftApps.some((item, index) => item !== savedApps[index])
}

const CDP_ENDPOINT_SCHEME = /^(?:https?|wss?):\/\//i

export function isValidCdpEndpointUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || !CDP_ENDPOINT_SCHEME.test(trimmed)) return false
  try {
    const url = new URL(trimmed)
    return (
      (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") &&
      Boolean(url.hostname)
    )
  } catch {
    return false
  }
}

export type CdpEndpointValidationError = "required" | "invalid"

export function validateBrowserComputerCdpEndpoint(
  mode: BrowserMode,
  raw: string,
): CdpEndpointValidationError | null {
  const trimmed = raw.trim()
  if (mode === "cdp_endpoint" && !trimmed) return "required"
  if (trimmed && !isValidCdpEndpointUrl(trimmed)) return "invalid"
  return null
}
