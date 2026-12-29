import * as proxy from "./proxy"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { pathExists } from "@opencorvus-ai/util/node-runtime"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { isCompiledBinaryRuntime } from "../../runtime/compiled-binary"
import { openNativeRemoteDebuggingBridge } from "./native-cdp-bridge"
import { packagedBrowserNodeRuntimePaths, packagedPlaywrightPaths } from "./node-sidecar"
import * as discoveryApi from "./chrome-discovery"

export namespace BrowserRuntime {
  export type BrowserProxyConfig = proxy.BrowserProxyConfig

  type PlaywrightModule = {
    chromium: {
      launch(input: {
        executablePath: string
        headless: boolean
        args: string[]
        timeout: number
        handleSIGHUP: false
        handleSIGINT: false
        handleSIGTERM: false
      }): Promise<import("playwright-core").Browser>
      connectOverCDP(
        endpointURL: string,
        input: { timeout: number; headers?: Record<string, string>; noDefaults?: boolean },
      ): Promise<import("playwright-core").Browser>
    }
  }

  export type ErrorCode = discoveryApi.ErrorCode
  export type Diagnostic = discoveryApi.Diagnostic
  export type RuntimeError = discoveryApi.RuntimeError
  export const RuntimeError = discoveryApi.RuntimeError
  export const DEFAULT_BROWSER_CANDIDATES = discoveryApi.DEFAULT_BROWSER_CANDIDATES
  export const DEFAULT_BROWSER_COMMANDS = discoveryApi.DEFAULT_BROWSER_COMMANDS
  export const RECOVERY_COMMAND = discoveryApi.RECOVERY_COMMAND
  export const CDP_ENDPOINT_RECOVERY_COMMAND = discoveryApi.CDP_ENDPOINT_RECOVERY_COMMAND
  export const CHROME_CHANNEL_RECOVERY_COMMAND = discoveryApi.CHROME_CHANNEL_RECOVERY_COMMAND
  export const REMOTE_DEBUGGING_RECOVERY_COMMAND = discoveryApi.REMOTE_DEBUGGING_RECOVERY_COMMAND
  export const CHROME_PROFILE_RECOVERY_COMMAND = discoveryApi.CHROME_PROFILE_RECOVERY_COMMAND
  export const DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS = discoveryApi.DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS
  export const DEFAULT_CHROME_CDP_STARTUP_TIMEOUT_MS = discoveryApi.DEFAULT_CHROME_CDP_STARTUP_TIMEOUT_MS
  export const MANAGED_CHROME_PROFILE_DIRECTORY_NAME = discoveryApi.MANAGED_CHROME_PROFILE_DIRECTORY_NAME
  export type NativeRemoteDebuggingBrowserId = discoveryApi.NativeRemoteDebuggingBrowserId
  export type NativeRemoteDebuggingBrowser = discoveryApi.NativeRemoteDebuggingBrowser
  export type NativeRemoteDebuggingDiscovery = discoveryApi.NativeRemoteDebuggingDiscovery
  export type DevToolsActivePortInfo = discoveryApi.DevToolsActivePortInfo
  export const cdpConnectionDiagnostic = discoveryApi.cdpConnectionDiagnostic
  export const resolveChromeUserDataDir = discoveryApi.resolveChromeUserDataDir
  export const defaultChromeProfileDiagnostic = discoveryApi.defaultChromeProfileDiagnostic
  export const managedChromeStartupDiagnostic = discoveryApi.managedChromeStartupDiagnostic
  export const assertNonDefaultChromeUserDataDir = discoveryApi.assertNonDefaultChromeUserDataDir
  export const resolveManagedChromeUserDataDir = discoveryApi.resolveManagedChromeUserDataDir
  export const parseDevToolsActivePort = discoveryApi.parseDevToolsActivePort
  export const resolveChromeCdpEndpoint = discoveryApi.resolveChromeCdpEndpoint
  export const resolveDefaultBrowserUserDataDirs = discoveryApi.resolveDefaultBrowserUserDataDirs
  export const probeLoopbackHost = discoveryApi.probeLoopbackHost
  export const probeLoopbackTcpPort = discoveryApi.probeLoopbackTcpPort
  export const discoverNativeRemoteDebugging = discoveryApi.discoverNativeRemoteDebugging

  export function resolveBrowserLaunchTimeoutMs(explicit?: number): number {
    if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return explicit
    const env = Number(process.env.OPENCORVUS_BROWSER_LAUNCH_TIMEOUT_MS ?? "")
    if (Number.isFinite(env) && env > 0) return env
    return DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS
  }

  export async function findBrowserExecutable(override?: string): Promise<string> {
    const explicit = override ?? process.env.OPENCORVUS_BROWSER_EXECUTABLE
    if (explicit) {
      await fs.access(explicit).catch(() => {
        throw new RuntimeError({
          code: "browser_executable_not_found",
          message: `browserExecutable not found: ${explicit}`,
          checkedCandidates: [explicit],
          override: explicit,
          recoveryCommand: RECOVERY_COMMAND,
        })
      })
      return explicit
    }
    const checkedCandidates = resolveBrowserExecutableCandidates()
    for (const bin of checkedCandidates) {
      try {
        await fs.access(bin)
        return bin
      } catch {}
    }
    throw new RuntimeError({
      code: "browser_missing",
      message: "No Chrome/Edge executable found.",
      checkedCandidates,
      recoveryCommand: RECOVERY_COMMAND,
    })
  }

  /** The sidecar supervisor owns signals and terminal cleanup for all Playwright launches. */
  export function launchOptions(input: {
    executablePath: string
    headless: boolean
    args?: string[]
    proxyServer?: string
    timeoutMs?: number
  }) {
    return {
      executablePath: input.executablePath,
      headless: input.headless,
      chromiumSandbox: true as const,
      args: defaultLaunchArgs({ proxyServer: input.proxyServer, extraArgs: input.args }),
      timeout: resolveBrowserLaunchTimeoutMs(input.timeoutMs),
      handleSIGHUP: false as const,
      handleSIGINT: false as const,
      handleSIGTERM: false as const,
    }
  }

  export function classifyBrowserLaunchFailure(input: {
    executablePath: string
    rawDetail: string
    isolatedProfileSupplied?: boolean
  }): { message: string; recoveryCommand: string } {
    const sanitizedDetail = input.rawDetail
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("<launching>") && !line.includes("--user-data-dir="))
      .slice(0, 4)
      .join(" | ")
    const lower = input.rawDetail.toLowerCase()
    const isNonDefaultDataDir = lower.includes("requires a non-default data directory")
    const isMissingExecutable = lower.includes("enoent") || lower.includes("executable doesn't exist")
    const isPermissionDenied = lower.includes("eacces") || lower.includes("eperm")
    const message = isNonDefaultDataDir
      ? input.isolatedProfileSupplied
        ? `BrowserRuntime launch failed for ${input.executablePath}: Chrome/Edge rejected DevTools remote debugging even though a dedicated profile directory (--user-data-dir) was supplied.`
        : `BrowserRuntime launch failed for ${input.executablePath}: Chrome/Edge rejected its default profile directory for remote debugging.`
      : `BrowserRuntime launch failed for ${input.executablePath}: ${sanitizedDetail || "Browser process exited before DevTools became ready."}`
    const recoveryCommand = isNonDefaultDataDir
      ? input.isolatedProfileSupplied
        ? `Set OPENCORVUS_BROWSER_EXECUTABLE to a compatible Chromium/Edge or Playwright chrome-headless-shell executable (current: ${input.executablePath}) and retry.`
        : "Use an isolated non-default browser profile directory for DevTools remote debugging (do not point --user-data-dir at the browser's default user data directory)."
      : isMissingExecutable
        ? RECOVERY_COMMAND
        : isPermissionDenied
          ? "Check executable permissions or enterprise browser policy restricting remote debugging, then retry."
          : "Close any conflicting browser process using the target profile or retry launching an isolated browser session."
    return { message, recoveryCommand }
  }

  export async function launchPlaywrightBrowserInNodeProcess(input: {
    headless: boolean
    executablePath?: string
    args?: string[]
    proxyServer?: string
    timeoutMs?: number
  }): Promise<import("playwright-core").Browser> {
    if (typeof Bun !== "undefined") {
      throw new RuntimeError({
        code: "browser_launch_failed",
        message: "Playwright browser launch must run in the Browser Node sidecar, not in a Bun process.",
        checkedCandidates: [],
        recoveryCommand: "Start browser work through the Browser Node sidecar runtime.",
      })
    }
    const executablePath = await findBrowserExecutable(input.executablePath)
    try {
      const { chromium } = await loadPlaywright()
      return await chromium.launch(launchOptions({ ...input, executablePath }))
    } catch (error) {
      const rawDetail = error instanceof Error ? error.message : String(error)
      const hasCustomUserDataDir = Boolean(input.args?.some((arg) => arg.startsWith("--user-data-dir=")))
      const { message, recoveryCommand } = classifyBrowserLaunchFailure({
        executablePath,
        rawDetail,
        isolatedProfileSupplied: !hasCustomUserDataDir,
      })
      throw new RuntimeError(
        {
          code: "browser_launch_failed",
          message,
          checkedCandidates: [executablePath],
          recoveryCommand,
        },
        { cause: error },
      )
    }
  }

  export type BrowserConnection = {
    browser: import("playwright-core").Browser
    disposeTransport: () => Promise<void>
  }

  export async function connectPlaywrightBrowserOverCdpInNodeProcess(input: {
    endpointURL: string
    timeoutMs?: number
    target?: "endpoint" | "chrome" | "extension" | "remote_debugging"
    headers?: Record<string, string>
  }): Promise<BrowserConnection> {
    if (typeof Bun !== "undefined") {
      throw new RuntimeError({
        code: "browser_connect_failed",
        message: "Playwright CDP connection must run in the Browser Node sidecar, not in a Bun process.",
        checkedCandidates: [],
        recoveryCommand: "Start browser work through the Browser Node sidecar runtime.",
      })
    }
    try {
      const deadline = Date.now() + resolveBrowserLaunchTimeoutMs(input.timeoutMs)
      const { chromium } = await loadPlaywright()
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error("Chrome connection timed out")
      const browser = await chromium.connectOverCDP(input.endpointURL, {
        headers: input.headers,
        noDefaults: input.target === "extension" || input.target === "remote_debugging",
        timeout: remaining,
      })
      // For a connectOverCDP handle Playwright binds close to this client's
      // transport. No process or default context is owned by this connection.
      let disposal: Promise<void> | undefined
      return { browser, disposeTransport: () => (disposal ??= browser.close()) }
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error)
      throw new RuntimeError(cdpConnectionDiagnostic(input.target, detail), { cause: error })
    }
  }

  export function resolveChromeCdpStartupTimeoutMs(explicit?: number, env: NodeJS.ProcessEnv = process.env): number {
    if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) return explicit
    const configured = Number(env.OPENCORVUS_BROWSER_CDP_STARTUP_TIMEOUT_MS ?? "")
    if (Number.isFinite(configured) && configured > 0) return configured
    return DEFAULT_CHROME_CDP_STARTUP_TIMEOUT_MS
  }

  export function managedChromeLaunchArgs(userDataDir: string): string[] {
    return [
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
    ]
  }

  export async function tryResolveChromeCdpEndpoint(userDataDir: string): Promise<string | undefined> {
    return resolveChromeCdpEndpoint({ userDataDir }).catch(() => undefined)
  }

  /**
   * Connects to the visible Chrome that serves OpenCorvus browser work, starting
   * one in the managed profile when no DevTools endpoint is reachable yet. The
   * browser deliberately outlives this process: an attached profile keeps its
   * signed-in state and only its pages are closed on shutdown, so the next
   * connection reuses the same instance through its DevToolsActivePort file.
   */
  export async function connectPlaywrightBrowserToChromeChannelInNodeProcess(input?: {
    timeoutMs?: number
    startupTimeoutMs?: number
    userDataDir?: string
    executablePath?: string
    env?: NodeJS.ProcessEnv
  }): Promise<BrowserConnection> {
    if (typeof Bun !== "undefined") {
      throw new RuntimeError({
        code: "browser_connect_failed",
        message: "Playwright CDP connection must run in the Browser Node sidecar, not in a Bun process.",
        checkedCandidates: [],
        recoveryCommand: "Start browser work through the Browser Node sidecar runtime.",
      })
    }
    const env = input?.env ?? process.env
    const userDataDir = assertNonDefaultChromeUserDataDir(
      input?.userDataDir ?? resolveManagedChromeUserDataDir({ env }),
      { env },
    )
    const deadline = Date.now() + resolveChromeCdpStartupTimeoutMs(input?.startupTimeoutMs, env)
    const remaining = () => Math.max(0, Math.ceil(deadline - Date.now()))
    const probe = () => discoveryApi.readEndpoint(userDataDir, AbortSignal.timeout(remaining())).catch(() => undefined)
    const connect = async (endpointURL: string) => {
      // A zero timeout would select the independent browser launch default.
      const budget = remaining()
      if (!budget) return
      return connectPlaywrightBrowserOverCdpInNodeProcess({
        endpointURL,
        timeoutMs: Math.min(budget, resolveBrowserLaunchTimeoutMs(input?.timeoutMs)),
        target: "chrome",
      }).catch(() => undefined)
    }
    const runningEndpoint = await probe()
    if (runningEndpoint) {
      const reused = await connect(runningEndpoint)
      if (reused) return reused
    }
    if (!remaining()) throw new RuntimeError(cdpConnectionDiagnostic("chrome", "Chrome startup timed out"))
    const executablePath = await findBrowserExecutable(input?.executablePath)
    await fs.mkdir(userDataDir, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") await fs.chmod(userDataDir, 0o700)
    if (!remaining())
      throw new RuntimeError(managedChromeStartupDiagnostic({ executablePath, userDataDir, exitCode: null }))
    const child = await NodeProcess.spawn({
      command: { executable: executablePath, args: managedChromeLaunchArgs(userDataDir) },
      ownership: "detached",
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: false,
    })
    child.unref()
    let exitCode: number | null = null
    let spawnError: string | undefined
    void child.terminal.then(
      (receipt) => {
        exitCode = receipt.exitCode ?? (receipt.signal ? 1 : 0)
      },
      (error) => {
        spawnError = error instanceof Error ? error.message : String(error)
        exitCode = exitCode ?? -1
      },
    )
    while (remaining() > 0) {
      const endpointURL = await probe()
      if (endpointURL && endpointURL !== runningEndpoint) {
        const connected = await connect(endpointURL)
        if (connected) return connected
      }
      // A browser that hands its command line to an instance already owning the
      // profile exits at once; waiting out the full deadline would hide that.
      if (exitCode !== null) break
      await delay(Math.min(100, remaining()))
    }
    throw new RuntimeError(managedChromeStartupDiagnostic({ executablePath, userDataDir, exitCode, spawnError }))
  }

  /**
   * Connects directly to the user's running Chrome/Edge 144+ default browser via
   * its native `chrome://inspect/#remote-debugging` WebSocket endpoint without
   * installing an extension. Chrome presents a native confirmation dialog on
   * first attachment; closing the returned transport detaches cleanly without
   * closing the user's browser or pre-existing tabs.
   */
  export async function connectPlaywrightBrowserToNativeRemoteDebuggingInNodeProcess(input?: {
    browserId?: NativeRemoteDebuggingBrowserId
    timeoutMs?: number
    signal?: AbortSignal
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    homeDir?: string
  }): Promise<BrowserConnection & { browserInfo: NativeRemoteDebuggingBrowser }> {
    if (typeof Bun !== "undefined") {
      throw new RuntimeError({
        code: "browser_connect_failed",
        message: "Playwright CDP connection must run in the Browser Node sidecar, not in a Bun process.",
        checkedCandidates: [],
        recoveryCommand: "Start browser work through the Browser Node sidecar runtime.",
      })
    }
    const discovery = await discoverNativeRemoteDebugging({
      platform: input?.platform,
      env: input?.env,
      homeDir: input?.homeDir,
    })
    const target = input?.browserId
      ? discovery.browsers.find((item) => item.id === input.browserId)
      : (discovery.activeBrowser ?? undefined)
    if (!target) {
      throw new RuntimeError(cdpConnectionDiagnostic("remote_debugging", "No active DevToolsActivePort detected"))
    }
    const timeoutMs = input?.timeoutMs ?? 45_000
    let bridge: Awaited<ReturnType<typeof openNativeRemoteDebuggingBridge>>
    try {
      bridge = await openNativeRemoteDebuggingBridge({
        endpointURL: target.endpointURL,
        timeoutMs,
        signal: input?.signal,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new RuntimeError(cdpConnectionDiagnostic("remote_debugging", detail), { cause: error })
    }
    try {
      const connection = await connectPlaywrightBrowserOverCdpInNodeProcess({
        endpointURL: bridge.endpointURL,
        timeoutMs: Math.min(timeoutMs, 15_000),
        target: "remote_debugging",
      })
      let disposal: Promise<void> | undefined
      return {
        browser: connection.browser,
        disposeTransport: () => (disposal ??= connection.disposeTransport().finally(() => bridge.close())),
        browserInfo: target,
      }
    } catch (error) {
      await bridge.close().catch(() => {})
      throw error
    }
  }

  export function defaultLaunchArgs(input?: {
    env?: NodeJS.ProcessEnv
    extraArgs?: readonly string[]
    proxyServer?: string
  }) {
    return uniqueCandidates([
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-remote-fonts",
      ...resolveBrowserProxyLaunchArgs({
        env: input?.env,
        proxyServer: input?.proxyServer,
      }),
      ...(input?.extraArgs ?? []),
    ])
  }

  export const resolveBrowserProxyLaunchArgs = proxy.resolveBrowserProxyLaunchArgs
  export const resolveBrowserProxyConfig = proxy.resolveBrowserProxyConfig
  export const resolveBrowserProxyServer = proxy.resolveBrowserProxyServer
  export const resolveBrowserProxyBypassList = proxy.resolveBrowserProxyBypassList
  export const resolveBrowserContextProxyBypassList = proxy.resolveBrowserContextProxyBypassList

  export function resolveBrowserExecutableCandidates(input?: {
    envPath?: string
    homeDir?: string
    pathExt?: string
    platform?: NodeJS.Platform
    defaultCandidates?: readonly string[]
    browserCommands?: readonly string[]
  }): string[] {
    const fixedCandidates = input?.defaultCandidates ?? DEFAULT_BROWSER_CANDIDATES
    const userBinCandidates = resolveBrowserCommandsFromUserBin({
      browserCommands: input?.browserCommands,
      homeDir: input?.homeDir,
      platform: input?.platform,
    })
    const pathCandidates = resolveBrowserCommandsFromPath({
      browserCommands: input?.browserCommands,
      envPath: input?.envPath,
      pathExt: input?.pathExt,
      platform: input?.platform,
    })
    return uniqueCandidates([...fixedCandidates, ...userBinCandidates, ...pathCandidates])
  }

  export async function resolvePlaywrightEntry(): Promise<string> {
    const worker = process.env.OPENCORVUS_BROWSER_NODE_PACKAGED === "1"
    if (worker || isCompiledBinaryRuntime()) {
      const { playwrightImportPath } = worker
        ? packagedPlaywrightPaths(process.execPath)
        : packagedBrowserNodeRuntimePaths()
      if (await pathExists(playwrightImportPath)) return playwrightImportPath
      throw new Error(`Packaged Playwright runtime is missing. Expected ${playwrightImportPath}`)
    }

    const packageRoot = process.env.OPENCORVUS_BROWSER_NODE_SOURCE_PACKAGE_DIR?.trim() ||
      path.resolve(import.meta.dirname, "../../..")
    const source = path.join(packageRoot, "node_modules", "playwright", "index.mjs")
    if (await pathExists(source)) return source
    throw new Error(`Source Playwright runtime is missing. Expected ${source}`)
  }

  async function loadPlaywright(): Promise<PlaywrightModule> {
    const entry = await resolvePlaywrightEntry()
    return import(pathToFileURL(entry).href) as Promise<PlaywrightModule>
  }

  function resolveBrowserCommandsFromPath(input?: {
    envPath?: string
    pathExt?: string
    platform?: NodeJS.Platform
    browserCommands?: readonly string[]
  }): string[] {
    const envPath = input?.envPath ?? process.env.PATH ?? ""
    if (!envPath.trim()) return []

    const platform = input?.platform ?? process.platform
    const browserCommands = input?.browserCommands ?? DEFAULT_BROWSER_COMMANDS
    const pathEntries = splitPathList(envPath, platform)
    const extensions = platform === "win32" ? windowsPathExtensions(input?.pathExt) : [""]

    const candidates: string[] = []
    for (const directory of pathEntries) {
      for (const command of browserCommands) {
        if (platform === "win32" && path.extname(command)) {
          candidates.push(path.join(directory, command))
          continue
        }
        for (const extension of extensions) {
          candidates.push(path.join(directory, `${command}${extension}`))
        }
      }
    }
    return candidates
  }

  function resolveBrowserCommandsFromUserBin(input?: {
    homeDir?: string
    platform?: NodeJS.Platform
    browserCommands?: readonly string[]
  }): string[] {
    const platform = input?.platform ?? process.platform
    if (platform !== "linux") return []

    const homeDir = input?.homeDir ?? process.env.HOME
    if (!homeDir?.trim()) return []

    const userBin = path.join(homeDir, ".local", "bin")
    const browserCommands = input?.browserCommands ?? DEFAULT_BROWSER_COMMANDS
    return browserCommands.map((command) => path.join(userBin, command))
  }

  function windowsPathExtensions(pathExt = process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM"): string[] {
    const extensions = pathExt
      .split(";")
      .map((item) => item.trim())
      .filter(Boolean)
    return extensions.length ? extensions : [".EXE", ".CMD", ".BAT", ".COM"]
  }

  function pathListDelimiter(platform: NodeJS.Platform): string {
    return platform === "win32" ? ";" : ":"
  }

  function splitPathList(envPath: string, platform: NodeJS.Platform): string[] {
    const trimmed = envPath.trim()
    if (!trimmed) return []
    if (platform !== "win32" && /(^|;)[A-Za-z]:[\\/]/.test(trimmed)) {
      return trimmed.split(";").filter(Boolean)
    }
    return trimmed.split(pathListDelimiter(platform)).filter(Boolean)
  }

  function uniqueCandidates(candidates: readonly string[]): string[] {
    return [...new Set(candidates)]
  }
}
