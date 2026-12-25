import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { z } from "zod"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { extensionIcon, extensionZip } from "./extension-archive"
import { browserOriginDecision } from "./security"
import background from "./extension/background.js" with { type: "text" }
import html from "./extension/popup.html" with { type: "text" }
import css from "./extension/popup.css" with { type: "text" }
import popup from "./extension/popup.js" with { type: "text" }

export const EXTENSION_VERSION = "1.0.0"
export const EXTENSION_NAME = "opencorvus-browser-extension"
export const EXTENSION_SOCKET = "/global/browser-extension/ws"
export const DetectedBrowserId = z.enum(["chrome", "edge", "brave", "chromium", "arc"])
export type DetectedBrowserId = z.infer<typeof DetectedBrowserId>
export const DetectedBrowser = z
  .strictObject({
    id: DetectedBrowserId,
    name: z.string(),
    extensionsUrl: z.string(),
    inspectUrl: z.string(),
  })
  .meta({ ref: "BrowserExtensionDetectedBrowser" })
export type DetectedBrowser = z.infer<typeof DetectedBrowser>

const sizes = [16, 48, 128]
const icons = Object.fromEntries(sizes.map((size) => [size, `icons/icon${size}.png`]))
const manifest = {
  manifest_version: 3,
  minimum_chrome_version: "125",
  name: "OpenCorvus Real Browser",
  version: EXTENSION_VERSION,
  permissions: ["debugger", "tabs", "storage", "alarms", "downloads"],
  icons,
  action: { default_popup: "popup.html", default_icon: icons },
  background: { service_worker: "background.js" },
}

// This pure predicate is embedded verbatim into the service worker, which
// checks the current tab again before chrome.debugger.attach.
export function extensionTabAllowed(raw: string, serverUrl: string) {
  if (raw === "about:blank") return true
  if (!URL.canParse(raw)) return false
  const url = new URL(raw)
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
  const local =
    host === "localhost" ||
    host === "::1" ||
    /^127(?:\.\d+){3}$/.test(host) ||
    /^::ffff:(?:127(?:\.\d+){3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/.test(host)
  return !(local && url.port === new URL(serverUrl).port && /^\/ui(?:\/|$)/.test(url.pathname))
}

export function extensionAddresses(port: number) {
  const serverUrl = `http://127.0.0.1:${port}`
  return { serverUrl, relayUrl: `ws://127.0.0.1:${port}${EXTENSION_SOCKET}` }
}

export function revealExtensionFolderCommand(
  installDir: string,
  platform: NodeJS.Platform = process.platform,
): { executable: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (platform === "win32") {
    const normalized = path.win32.normalize(Filesystem.normalizeWindowsPath(installDir))
    return {
      executable: "explorer.exe",
      args: [`/select,"${normalized}"`],
      windowsVerbatimArguments: true,
    }
  }
  if (platform === "darwin") {
    return { executable: "open", args: ["-R", installDir], windowsVerbatimArguments: false }
  }
  return { executable: "xdg-open", args: [path.posix.dirname(installDir)], windowsVerbatimArguments: false }
}

type BrowserCandidate = DetectedBrowser & {
  launch: { executable: string; args: string[] }
  probe: string
}

function browserCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): BrowserCandidate[] {
  if (platform === "win32") {
    const roots = Array.from(
      new Set(
        [
          env.PROGRAMFILES,
          env["PROGRAMFILES(X86)"],
          env.LOCALAPPDATA,
          "C:\\Program Files",
          "C:\\Program Files (x86)",
          path.win32.join(homeDir, "AppData", "Local"),
        ]
          .map((item) => item?.trim())
          .filter((item): item is string => Boolean(item)),
      ),
    )
    const specs: Array<DetectedBrowser & { relPaths: string[] }> = [
      {
        id: "chrome",
        name: "Google Chrome",
        extensionsUrl: "chrome://extensions",
        inspectUrl: "chrome://inspect/#remote-debugging",
        relPaths: ["Google\\Chrome\\Application\\chrome.exe"],
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        extensionsUrl: "edge://extensions",
        inspectUrl: "edge://inspect/#remote-debugging",
        relPaths: ["Microsoft\\Edge\\Application\\msedge.exe"],
      },
      {
        id: "brave",
        name: "Brave",
        extensionsUrl: "brave://extensions",
        inspectUrl: "brave://inspect/#remote-debugging",
        relPaths: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
      },
      {
        id: "arc",
        name: "Arc",
        extensionsUrl: "arc://extensions",
        inspectUrl: "arc://inspect/#remote-debugging",
        relPaths: ["Microsoft\\WindowsApps\\Arc.exe"],
      },
      {
        id: "chromium",
        name: "Chromium",
        extensionsUrl: "chrome://extensions",
        inspectUrl: "chrome://inspect/#remote-debugging",
        relPaths: ["Chromium\\Application\\chrome.exe"],
      },
    ]
    return specs.flatMap((spec) =>
      roots.flatMap((root) =>
        spec.relPaths.map((rel) => {
          const probe = path.win32.join(root, rel)
          return {
            id: spec.id,
            name: spec.name,
            extensionsUrl: spec.extensionsUrl,
            inspectUrl: spec.inspectUrl,
            probe,
            launch: { executable: probe, args: [] },
          }
        }),
      ),
    )
  }

  if (platform === "darwin") {
    const roots = ["/Applications", path.posix.join(homeDir, "Applications")]
    const specs: Array<DetectedBrowser & { app: string }> = [
      {
        id: "chrome",
        name: "Google Chrome",
        extensionsUrl: "chrome://extensions",
        inspectUrl: "chrome://inspect/#remote-debugging",
        app: "Google Chrome.app",
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        extensionsUrl: "edge://extensions",
        inspectUrl: "edge://inspect/#remote-debugging",
        app: "Microsoft Edge.app",
      },
      {
        id: "brave",
        name: "Brave",
        extensionsUrl: "brave://extensions",
        inspectUrl: "brave://inspect/#remote-debugging",
        app: "Brave Browser.app",
      },
      {
        id: "arc",
        name: "Arc",
        extensionsUrl: "arc://extensions",
        inspectUrl: "arc://inspect/#remote-debugging",
        app: "Arc.app",
      },
      {
        id: "chromium",
        name: "Chromium",
        extensionsUrl: "chrome://extensions",
        inspectUrl: "chrome://inspect/#remote-debugging",
        app: "Chromium.app",
      },
    ]
    return specs.flatMap((spec) =>
      roots.map((root) => {
        const probe = path.posix.join(root, spec.app)
        return {
          id: spec.id,
          name: spec.name,
          extensionsUrl: spec.extensionsUrl,
          inspectUrl: spec.inspectUrl,
          probe,
          launch: { executable: "open", args: ["-a", probe] },
        }
      }),
    )
  }

  const dirs = Array.from(
    new Set(
      ["/usr/bin", "/usr/local/bin", "/snap/bin", ...(env.PATH?.split(path.posix.delimiter) ?? [])]
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
  const specs: Array<DetectedBrowser & { bins: string[] }> = [
    {
      id: "chrome",
      name: "Google Chrome",
      extensionsUrl: "chrome://extensions",
      inspectUrl: "chrome://inspect/#remote-debugging",
      bins: ["google-chrome", "google-chrome-stable"],
    },
    {
      id: "edge",
      name: "Microsoft Edge",
      extensionsUrl: "edge://extensions",
      inspectUrl: "edge://inspect/#remote-debugging",
      bins: ["microsoft-edge", "microsoft-edge-stable"],
    },
    {
      id: "brave",
      name: "Brave",
      extensionsUrl: "brave://extensions",
      inspectUrl: "brave://inspect/#remote-debugging",
      bins: ["brave-browser", "brave"],
    },
    {
      id: "chromium",
      name: "Chromium",
      extensionsUrl: "chrome://extensions",
      inspectUrl: "chrome://inspect/#remote-debugging",
      bins: ["chromium", "chromium-browser"],
    },
  ]
  return specs.flatMap((spec) =>
    spec.bins.flatMap((bin) =>
      dirs.map((dir) => {
        const probe = path.posix.join(dir, bin)
        return {
          id: spec.id,
          name: spec.name,
          extensionsUrl: spec.extensionsUrl,
          inspectUrl: spec.inspectUrl,
          probe,
          launch: { executable: probe, args: [] },
        }
      }),
    ),
  )
}

async function resolveDetectedBrowserCandidates(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  exists?: (candidatePath: string) => Promise<boolean>
}): Promise<BrowserCandidate[]> {
  const exists = options?.exists ?? ((candidatePath: string) => Filesystem.exists(candidatePath))
  const candidates = browserCandidates(options?.platform, options?.env, options?.homeDir)
  const found: BrowserCandidate[] = []
  const seen = new Set<DetectedBrowserId>()
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue
    if (await exists(candidate.probe)) {
      seen.add(candidate.id)
      found.push(candidate)
    }
  }
  return found
}

export async function detectInstalledBrowsers(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  exists?: (candidatePath: string) => Promise<boolean>
}): Promise<DetectedBrowser[]> {
  const found = await resolveDetectedBrowserCandidates(options)
  return found.map(({ id, name, extensionsUrl, inspectUrl }) => ({ id, name, extensionsUrl, inspectUrl }))
}

export async function openInstalledBrowser(
  browserId?: DetectedBrowserId,
  options?: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    homeDir?: string
    exists?: (candidatePath: string) => Promise<boolean>
    spawn?: (launch: { executable: string; args: string[] }) => Promise<void>
  },
): Promise<DetectedBrowser | undefined> {
  const found = await resolveDetectedBrowserCandidates(options)
  const target = browserId ? found.find((item) => item.id === browserId) : found[0]
  if (!target) return undefined
  if (options?.spawn) {
    await options.spawn(target.launch)
  } else {
    const child = await NodeProcess.spawn({
      command: target.launch,
      ownership: "detached",
      windowsHide: false,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    child.unref()
  }
  return { id: target.id, name: target.name, extensionsUrl: target.extensionsUrl, inspectUrl: target.inspectUrl }
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n"
}

// Bun's ambient types infer HTMLBundle for HTML even with a text import
// attribute. Check the actual loader output before publishing any bytes.
function source(asset: unknown): string {
  if (typeof asset !== "string") throw new Error("Browser extension asset was not embedded as text.")
  return asset
}

function files(port: number, token: string): Record<string, Buffer> {
  return {
    "manifest.json": Buffer.from(json(manifest)),
    "background.js": Buffer.from(
      `"use strict"\nconst canAttach = ${extensionTabAllowed.toString()}\nconst originDecision = ${browserOriginDecision.toString()}\n${source(background)}`,
    ),
    "popup.html": Buffer.from(source(html)),
    "popup.css": Buffer.from(source(css)),
    "popup.js": Buffer.from(source(popup)),
    "relay-config.json": Buffer.from(json({ ...extensionAddresses(port), token })),
    ...Object.fromEntries(sizes.map((size) => [icons[size], extensionIcon(size)])),
  }
}

function isWindowsDirectoryLockError(error: unknown): boolean {
  if (process.platform !== "win32" || !error || typeof error !== "object" || !("code" in error)) return false
  const code = String((error as NodeJS.ErrnoException).code)
  return code === "EPERM" || code === "EBUSY" || code === "EACCES"
}

export class ExtensionBundle {
  private static get baseRoot() {
    return Filesystem.normalizeWindowsPath(path.resolve(path.join(Global.Path.data, "browser-extension")))
  }
  private static get directory() {
    return Filesystem.normalizeWindowsPath(path.resolve(path.join(this.baseRoot, EXTENSION_NAME)))
  }
  get root() {
    return ExtensionBundle.baseRoot
  }
  get installDir() {
    return ExtensionBundle.directory
  }
  private get auth() {
    return path.join(this.root, "relay-auth.json")
  }

  constructor(readonly port: number, private readonly isCurrent: () => boolean = () => true) {}

  async portSyncStatus() {
    if (!this.isCurrent()) return "superseded"
    if (!(await ExtensionBundle.installed())) return "not_installed"
    try {
      const token = await this.readToken()
      if (!token) return "unpaired"
      const stored = JSON.parse(await fs.readFile(path.join(this.installDir, "relay-config.json"), "utf8"))
      const desired = extensionAddresses(this.port)
      return stored.serverUrl === desired.serverUrl && stored.relayUrl === desired.relayUrl && stored.token === token
        ? "synced" : "mismatch"
    } catch {
      return "failed"
    }
  }

  async exclusive<T>(operation: () => Promise<T>) {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    return withProcessLock(this.root, { realpath: true, retries: CROSS_PROCESS_LOCK_RETRY }, operation)
  }

  static async installed() {
    const dir = this.directory
    if (!(await Filesystem.isDir(dir))) return false
    const [hasManifest, hasConfig] = await Promise.all([
      Filesystem.exists(path.join(dir, "manifest.json")),
      Filesystem.exists(path.join(dir, "relay-config.json")),
    ])
    return hasManifest && hasConfig
  }

  async readToken(): Promise<string | undefined> {
    try {
      const { token } = JSON.parse(await fs.readFile(this.auth, "utf8"))
      if (typeof token === "string" && /^[a-f0-9]{64}$/.test(token)) return token
      throw new Error("Invalid browser extension pairing data. Rotate the pairing token.")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw new Error("Cannot read browser extension pairing data. Rotate the pairing token.")
    }
  }

  // Called under the runtime-root lock, including the config mode mutation.
  async pair(rotate = false, install = false) {
    if (!this.isCurrent()) throw new Error("Browser extension listener superseded")
    const existing = rotate ? undefined : await this.readToken()
    const token = existing ?? randomBytes(32).toString("hex")
    if (install || (!existing && (await ExtensionBundle.installed()))) {
      await this.replace(files(this.port, token), existing ? undefined : token)
    } else if (!existing) {
      await Filesystem.writeAtomic(this.auth, json({ token }), 0o600)
    }
    return { relayUrl: extensionAddresses(this.port).relayUrl, token }
  }

  // Keep an already-installed unpacked extension aligned with the active local
  // listener port across restarts so users never have to re-pair manually.
  async syncPortIfInstalled(): Promise<boolean> {
    return this.exclusive(async () => {
      if (!this.isCurrent() || !(await ExtensionBundle.installed())) return false
      const token = await this.readToken()
      if (!token || await this.portSyncStatus() === "synced" || !this.isCurrent()) return false
      const configPath = path.join(this.installDir, "relay-config.json")
      await Filesystem.writeAtomic(configPath, json({ ...extensionAddresses(this.port), token }), 0o600)
      return true
    })
  }

  async download() {
    const { token } = await this.pair()
    return extensionZip(files(this.port, token))
  }

  private async verifyInstalledFiles(entries: Record<string, Buffer>, dir: string) {
    if (!(await Filesystem.isDir(dir))) {
      throw new Error(`Browser extension directory does not exist after installation: ${dir}`)
    }
    for (const name of Object.keys(entries)) {
      const target = path.join(dir, name)
      const stat = await fs.stat(target).catch(() => undefined)
      if (!stat?.isFile() || stat.size === 0 || !(await fs.readFile(target)).equals(entries[name])) {
        throw new Error(`Browser extension file missing after installation: ${target}`)
      }
    }
  }

  private async previousBytes(file: string) {
    return fs.readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
  }

  private async replace(entries: Record<string, Buffer>, newToken?: string) {
    const root = this.root
    const installDir = this.installDir
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    const stage = await fs.mkdtemp(path.join(root, ".install-"))
    const backup = path.join(root, ".previous-" + randomUUID())
    const originals = new Map<string, Buffer | undefined>()
    let moved = false
    let published = false
    try {
      await fs.mkdir(path.join(stage, "icons"))
      for (const [name, bytes] of Object.entries(entries)) {
        await fs.writeFile(path.join(stage, name), bytes, { mode: 0o600 })
      }
      await this.verifyInstalledFiles(entries, stage)
      if (!this.isCurrent()) throw new Error("Browser extension listener superseded")
      let updatedInPlace = false
      if (await Filesystem.exists(installDir)) {
        try {
          await Filesystem.renameAfterTransientContention(installDir, backup)
          moved = true
        } catch (error) {
          // On Windows, Chrome or Explorer holding an open handle inside the
          // unpacked folder prevents directory rename. Update each file
          // atomically in place instead of failing or losing the folder.
          if (!isWindowsDirectoryLockError(error)) throw error
          updatedInPlace = true
          await fs.mkdir(path.join(installDir, "icons"), { recursive: true, mode: 0o700 })
          for (const [name, bytes] of Object.entries(entries)) {
            const target = path.join(installDir, name)
            originals.set(target, await this.previousBytes(target))
            await Filesystem.writeAtomic(target, bytes, 0o600)
          }
        }
      }
      if (!updatedInPlace) {
        await Filesystem.renameAfterTransientContention(stage, installDir)
        published = true
      }
      await this.verifyInstalledFiles(entries, installDir)
      if (!this.isCurrent()) throw new Error("Browser extension listener superseded")
      if (newToken) {
        originals.set(this.auth, await this.previousBytes(this.auth))
        await Filesystem.writeAtomic(this.auth, json({ token: newToken }), 0o600)
        if (await this.readToken() !== newToken) throw new Error("Browser extension pairing verification failed")
      }
      if (!this.isCurrent()) throw new Error("Browser extension listener superseded")
    } catch (error) {
      const failures: unknown[] = [error]
      for (const [target, previous] of [...originals].reverse()) {
        try {
          if (previous) await Filesystem.writeAtomic(target, previous, 0o600)
          else await fs.rm(target, { force: true })
        } catch (failure) {
          failures.push(failure)
        }
      }
      try {
        if (published) await Filesystem.renameAfterTransientContention(installDir, stage)
        if (moved) await Filesystem.renameAfterTransientContention(backup, installDir)
      } catch (failure) {
        failures.push(failure)
      }
      if (failures.length > 1) throw new AggregateError(failures, "Extension installation and rollback failed")
      throw error
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {})
    }
    if (moved) await fs.rm(backup, { recursive: true, force: true }).catch(() => {})
  }

  async uninstall() {
    await fs.rm(this.auth, { force: true })
    await fs.rm(this.installDir, { recursive: true, force: true })
  }

  async reveal() {
    if (!(await ExtensionBundle.installed())) return false
    const dir = Filesystem.normalizePath(this.installDir)
    const command = revealExtensionFolderCommand(dir)
    const child = await NodeProcess.spawn({
      command: { executable: command.executable, args: command.args },
      ownership: "detached",
      windowsHide: false,
      windowsVerbatimArguments: command.windowsVerbatimArguments,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    child.unref()
    return true
  }
}
