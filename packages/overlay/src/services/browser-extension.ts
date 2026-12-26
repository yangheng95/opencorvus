import type {
  BrowserExtensionStatus,
  GlobalBrowserExtensionInstallData,
  GlobalBrowserExtensionOpenBrowserData,
  GlobalBrowserExtensionOpenBrowserResponse,
  GlobalBrowserExtensionPairingTokenData,
  GlobalBrowserExtensionPairingTokenResponse,
  GlobalBrowserExtensionRevealResponse,
  GlobalBrowserExtensionUninstallData,
} from "@opencorvus-ai/sdk"
import { apiJson, apiUrl, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"

const base = "global/browser-extension/"

export function getBrowserExtensionStatus(
  authority = captureApiAuthority(),
  options?: { signal?: AbortSignal },
) {
  return apiJson<BrowserExtensionStatus>(base + "status", {
    method: "GET",
    authority,
    signal: options?.signal,
  })
}

function post<T>(action: string, authority: ApiAuthority, input?: object) {
  return apiJson<T>(base + action, {
    method: "POST",
    authority,
    headers: input && { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
}

export function installBrowserExtension(
  input: GlobalBrowserExtensionInstallData["body"] = {},
  authority = captureApiAuthority(),
) {
  return post<BrowserExtensionStatus>("install", authority, input)
}

export function uninstallBrowserExtension(
  input: GlobalBrowserExtensionUninstallData["body"] = {},
  authority = captureApiAuthority(),
) {
  return post<BrowserExtensionStatus>("uninstall", authority, input)
}

export function revealBrowserExtensionFolder(authority = captureApiAuthority()) {
  return post<GlobalBrowserExtensionRevealResponse>("reveal", authority)
}

export function openBrowserExtensionTarget(
  input: GlobalBrowserExtensionOpenBrowserData["body"] = {},
  authority = captureApiAuthority(),
) {
  return post<GlobalBrowserExtensionOpenBrowserResponse>("open-browser", authority, input)
}

export function requestBrowserExtensionPairingToken(
  input: GlobalBrowserExtensionPairingTokenData["body"] = {},
  authority = captureApiAuthority(),
) {
  return post<GlobalBrowserExtensionPairingTokenResponse>("pairing-token", authority, input)
}

export function browserExtensionDownloadUrl(authority = captureApiAuthority()) {
  assertApiAuthorityCurrent(authority)
  return apiUrl(base + "download")
}
