import * as profiles from "./profile-candidates"
import { normalizedUserDataDir } from "./profile-candidates"
import fs from "node:fs/promises"
import * as loopback from "./loopback"
import os from "node:os"
import path from "node:path"
import { resolveOpenCorvusRuntimePaths } from "@opencorvus-ai/util/runtime-paths"

export type ErrorCode =
  | "browser_executable_not_found"
  | "browser_missing"
  | "browser_launch_failed"
  | "browser_connect_failed"

export type Diagnostic = {
  code: ErrorCode
  message: string
  checkedCandidates: string[]
  recoveryCommand: string
  override?: string
}

export class RuntimeError extends Error {
  readonly code: ErrorCode
  readonly diagnostic: Diagnostic

  constructor(diagnostic: Diagnostic, options?: ErrorOptions) {
    super(`${diagnostic.code}: ${diagnostic.message} Recovery: ${diagnostic.recoveryCommand}`, options)
    this.name = "BrowserRuntimeError"
    this.code = diagnostic.code
    this.diagnostic = diagnostic
  }
}

export const DEFAULT_BROWSER_CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
] as const

export const DEFAULT_BROWSER_COMMANDS = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "microsoft-edge-stable",
  "msedge",
  "chrome",
] as const

export const RECOVERY_COMMAND =
  "Install Chrome/Edge or set OPENCORVUS_BROWSER_EXECUTABLE to the browser executable path."
export const CDP_ENDPOINT_RECOVERY_COMMAND =
  "Start Chrome with a remote debugging endpoint and a non-default --user-data-dir, then set browser.cdp_endpoint in your OpenCorvus config (for example via `opencorvus config set browser.cdp_endpoint <url>`)."
export const CHROME_CHANNEL_RECOVERY_COMMAND =
  "Install Chrome/Edge so OpenCorvus can start its own remote-debugging Chrome in a dedicated profile, or set OPENCORVUS_BROWSER_MODE=isolated for a separate signed-out browser."
export const REMOTE_DEBUGGING_RECOVERY_COMMAND =
  "Open chrome://inspect/#remote-debugging (or edge://inspect/#remote-debugging) in Chrome/Edge 144+, turn on remote debugging, and click Allow when prompted."
export const CHROME_PROFILE_RECOVERY_COMMAND =
  "Point OPENCORVUS_BROWSER_CHROME_USER_DATA_DIR at a writable non-default profile directory and close any browser already using it, or set OPENCORVUS_BROWSER_MODE=isolated for a separate signed-out browser."
export const DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS = 300_000
export const DEFAULT_CHROME_CDP_STARTUP_TIMEOUT_MS = 30_000

/**
 * Chrome 136 and later refuse `--remote-debugging-port` whenever the profile
 * is the browser's own default data directory ("DevTools remote debugging
 * requires a non-default data directory"), so the managed CDP profile lives
 * beside the rest of the OpenCorvus runtime state instead.
 */
export const MANAGED_CHROME_PROFILE_DIRECTORY_NAME = "chrome-cdp-profile"

export type NativeRemoteDebuggingBrowserId = profiles.NativeRemoteDebuggingBrowserId
export type NativeRemoteDebuggingBrowser = {
  id: NativeRemoteDebuggingBrowserId
  name: string
  inspectUrl: string
  port: number
  endpointURL: string
  userDataDir: string
}

export type NativeRemoteDebuggingDiscovery = {
  available: boolean
  activeBrowser: NativeRemoteDebuggingBrowser | null
  browsers: NativeRemoteDebuggingBrowser[]
  profiles: Array<{
    id: NativeRemoteDebuggingBrowserId
    reason: "profile_absent" | "profile_unreadable" | "profile_invalid" | "stale_endpoint" | "reachable"
  }>
}

export type DevToolsActivePortInfo = {
  port: number
  browserPath: string
  endpointURL: string
}

export function cdpConnectionDiagnostic(
  target: "endpoint" | "chrome" | "extension" | "remote_debugging" = "endpoint",
  detail?: string,
): Diagnostic {
  const suffix = detail?.trim() ? ` (${detail.trim()})` : ""
  if (target === "extension")
    return {
      code: "browser_connect_failed",
      message: `Could not attach to OpenCorvus Real Browser.${suffix}`,
      checkedCandidates: [],
      recoveryCommand: "Check the extension connection and resume control in the browser toolbar.",
    }
  if (target === "remote_debugging")
    return {
      code: "browser_connect_failed",
      message: `Could not connect to a running Chrome/Edge browser via native remote debugging.${suffix}`,
      checkedCandidates: [],
      recoveryCommand: REMOTE_DEBUGGING_RECOVERY_COMMAND,
    }
  return {
    code: "browser_connect_failed",
    message:
      (target === "chrome"
        ? "BrowserRuntime could not connect to the running Google Chrome instance."
        : "BrowserRuntime could not connect to the configured CDP endpoint.") + suffix,
    checkedCandidates: [],
    recoveryCommand: target === "chrome" ? CHROME_CHANNEL_RECOVERY_COMMAND : CDP_ENDPOINT_RECOVERY_COMMAND,
  }
}

export function resolveChromeUserDataDir(input?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}): string {
  const platform = input?.platform ?? process.platform
  const env = input?.env ?? process.env
  const homeDir = input?.homeDir ?? os.homedir()
  const platformPath = platform === "win32" ? path.win32 : path.posix
  if (platform === "win32") {
    return platformPath.join(
      env.LOCALAPPDATA || platformPath.join(homeDir, "AppData", "Local"),
      "Google",
      "Chrome",
      "User Data",
    )
  }
  if (platform === "darwin") {
    return platformPath.join(homeDir, "Library", "Application Support", "Google", "Chrome")
  }
  if (platform === "linux") return profiles.linuxChromeUserDataDir(env, homeDir)
  throw new RuntimeError(cdpConnectionDiagnostic("chrome"))
}

export function defaultChromeProfileDiagnostic(userDataDir: string): Diagnostic {
  return {
    code: "browser_launch_failed",
    message:
      `Chrome refuses remote debugging on its own default profile directory (${userDataDir}). ` +
      "DevTools remote debugging requires a non-default data directory.",
    checkedCandidates: [userDataDir],
    recoveryCommand: CHROME_PROFILE_RECOVERY_COMMAND,
  }
}

export function managedChromeStartupDiagnostic(input: {
  executablePath: string
  userDataDir: string
  exitCode: number | null
  spawnError?: string
}): Diagnostic {
  const exited = input.spawnError
    ? ` The browser could not be started: ${input.spawnError}.`
    : input.exitCode === null
      ? ""
      : ` The browser exited with code ${input.exitCode}.`
  return {
    code: "browser_launch_failed",
    message:
      `BrowserRuntime started ${input.executablePath} with remote debugging in ${input.userDataDir} ` +
      `but no DevTools endpoint became reachable.${exited}`,
    checkedCandidates: [input.userDataDir],
    recoveryCommand: CHROME_PROFILE_RECOVERY_COMMAND,
  }
}

function comparableUserDataDir(userDataDir: string, platform: NodeJS.Platform): string {
  const normalized = normalizedUserDataDir(userDataDir, platform)
  return platform === "win32" ? normalized.toLowerCase() : normalized
}

/**
 * The one profile a remote-debugging Chrome can never use. Refusing it here
 * turns an unreachable DevTools endpoint — the failure mode that silently
 * disabled every browser tool — into a named, actionable error.
 */
export function assertNonDefaultChromeUserDataDir(
  userDataDir: string,
  input?: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homeDir?: string },
): string {
  const platform = input?.platform ?? process.platform
  let browserDefault: string | undefined
  try {
    browserDefault = comparableUserDataDir(resolveChromeUserDataDir({ ...input, platform }), platform)
  } catch {
    browserDefault = undefined
  }
  if (browserDefault && comparableUserDataDir(userDataDir, platform) === browserDefault) {
    throw new RuntimeError(defaultChromeProfileDiagnostic(userDataDir.trim()))
  }
  return normalizedUserDataDir(userDataDir, platform)
}

export function resolveManagedChromeUserDataDir(input?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}): string {
  const platform = input?.platform ?? process.platform
  const env = input?.env ?? process.env
  const homeDir = input?.homeDir ?? os.homedir()
  const platformPath = platform === "win32" ? path.win32 : path.posix
  const explicit = env.OPENCORVUS_BROWSER_CHROME_USER_DATA_DIR?.trim()
  if (explicit) return assertNonDefaultChromeUserDataDir(explicit, { platform, env, homeDir })
  const runtimePaths = resolveOpenCorvusRuntimePaths({ env, platform, home: homeDir })
  return assertNonDefaultChromeUserDataDir(
    platformPath.join(runtimePaths.data, MANAGED_CHROME_PROFILE_DIRECTORY_NAME),
    { platform, env, homeDir },
  )
}

export function parseDevToolsActivePort(contents: string, host = "127.0.0.1"): DevToolsActivePortInfo | undefined {
  const lines = contents.split(/\r?\n/)
  if (lines.at(-1) === "") lines.pop()
  if (lines.length < 1 || lines.length > 2) return undefined
  const rawPort = lines[0]!
  if (!/^[1-9]\d{0,4}$/.test(rawPort)) return undefined
  const port = Number(rawPort)
  const browserPath = lines[1] ?? "/devtools/browser"
  if (port <= 0 || port > 65_535 || !/^\/devtools\/browser(?:\/[A-Za-z0-9._-]+)?$/.test(browserPath)) {
    return undefined
  }
  const suffix = browserPath.slice("/devtools/browser".length)
  if (suffix === "/." || suffix === "/..") return undefined
  const endpointURL = `ws://${host}:${port}${browserPath}`
  let parsed: URL
  try {
    parsed = new URL(endpointURL)
  } catch {
    return undefined
  }
  if (parsed.search || parsed.hash || parsed.pathname !== browserPath) {
    return undefined
  }
  return {
    port,
    browserPath,
    endpointURL,
  }
}

export async function resolveChromeCdpEndpoint(input?: {
  userDataDir?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}): Promise<string> {
  const userDataDir = input?.userDataDir ?? resolveManagedChromeUserDataDir(input)
  return readEndpoint(userDataDir)
}
export async function readEndpoint(userDataDir: string, signal?: AbortSignal) {
  const activePort = await fs
    .readFile(path.join(userDataDir, "DevToolsActivePort"), { encoding: "utf8", signal })
    .catch(() => "")
  const parsed = parseDevToolsActivePort(activePort)
  if (!parsed) {
    throw new RuntimeError(cdpConnectionDiagnostic("chrome"))
  }
  return parsed.endpointURL
}

export function resolveDefaultBrowserUserDataDirs(input?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
}): Array<{ id: NativeRemoteDebuggingBrowserId; name: string; inspectUrl: string; userDataDir: string }> {
  return profiles.resolveDefaultBrowserUserDataDirs(input)
}
export const probeLoopbackHost = loopback.probeLoopbackHost
export const probeLoopbackTcpPort = loopback.probeLoopbackTcpPort

export async function discoverNativeRemoteDebugging(input?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  candidates?: ReadonlyArray<{
    id: NativeRemoteDebuggingBrowserId
    name: string
    inspectUrl: string
    userDataDir: string
  }>
  probePort?: (port: number) => Promise<boolean>
}): Promise<NativeRemoteDebuggingDiscovery> {
  const candidates = input?.candidates ?? resolveDefaultBrowserUserDataDirs(input)
  const checked = await Promise.all(
    candidates.map(async (candidate): Promise<NativeRemoteDebuggingDiscovery["profiles"][number] & { browser?: NativeRemoteDebuggingBrowser }> => {
      const { id } = candidate
      let raw: string
      try {
        raw = await fs.readFile(path.join(candidate.userDataDir, "DevToolsActivePort"), "utf8")
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return { id, reason: code === "ENOENT" || code === "ENOTDIR" ? "profile_absent" : "profile_unreadable" }
      }
      const base = parseDevToolsActivePort(raw)
      if (!base) return { id, reason: "profile_invalid" }
      let host: "127.0.0.1" | "[::1]" = "127.0.0.1"
      if (input?.probePort) {
        if (!(await input.probePort(base.port))) return { id, reason: "stale_endpoint" }
      } else {
        const reachable = await probeLoopbackHost(base.port)
        if (!reachable) return { id, reason: "stale_endpoint" }
        host = reachable
      }
      const parsed = parseDevToolsActivePort(raw, host)
      if (!parsed) return { id, reason: "profile_invalid" }
      return {
        id, reason: "reachable",
        browser: { ...candidate, port: parsed.port, endpointURL: parsed.endpointURL },
      }
    }),
  )
  const browsers = checked.flatMap(({ browser }) => browser ? [browser] : [])
  return {
    profiles: checked.map(({ id, reason }) => ({ id, reason })),
    available: browsers.length > 0,
    activeBrowser: browsers[0] ?? null,
    browsers,
  }
}
