import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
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

export class ExtensionBundle {
  private static get root() {
    return path.join(Global.Path.data, "browser-extension")
  }
  private static get directory() {
    return path.join(this.root, EXTENSION_NAME)
  }
  readonly root = ExtensionBundle.root
  readonly installDir = ExtensionBundle.directory
  private readonly auth = path.join(this.root, "relay-auth.json")

  constructor(readonly port: number) {}

  async exclusive<T>(operation: () => Promise<T>) {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    return withProcessLock(this.root, { realpath: true, retries: CROSS_PROCESS_LOCK_RETRY }, operation)
  }

  static installed() {
    return Filesystem.exists(path.join(this.directory, "manifest.json"))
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
    const existing = rotate ? undefined : await this.readToken()
    const token = existing ?? randomBytes(32).toString("hex")
    if (install || (!existing && (await ExtensionBundle.installed()))) {
      await this.replace(files(this.port, token), existing ? undefined : token)
    } else if (!existing) {
      await Filesystem.writeAtomic(this.auth, json({ token }), 0o600)
    }
    return { relayUrl: extensionAddresses(this.port).relayUrl, token }
  }

  async download() {
    const { token } = await this.pair()
    return extensionZip(files(this.port, token))
  }

  private async replace(entries: Record<string, Buffer>, newToken?: string) {
    const stage = await fs.mkdtemp(path.join(this.root, ".install-"))
    const backup = path.join(this.root, ".previous-" + randomUUID())
    let moved = false
    let published = false
    try {
      await fs.mkdir(path.join(stage, "icons"))
      for (const [name, bytes] of Object.entries(entries)) {
        await fs.writeFile(path.join(stage, name), bytes, { mode: 0o600 })
      }
      if (await Filesystem.exists(this.installDir)) {
        await fs.rename(this.installDir, backup)
        moved = true
      }
      await fs.rename(stage, this.installDir)
      published = true
      if (newToken) await Filesystem.writeAtomic(this.auth, json({ token: newToken }), 0o600)
    } catch (error) {
      if (published) await fs.rename(this.installDir, stage)
      if (moved) await fs.rename(backup, this.installDir)
      throw error
    } finally {
      await fs.rm(stage, { recursive: true, force: true })
    }
    if (moved) await fs.rm(backup, { recursive: true, force: true })
  }

  async uninstall() {
    await fs.rm(this.auth, { force: true })
    await fs.rm(this.installDir, { recursive: true, force: true })
  }

  async reveal() {
    if (!(await ExtensionBundle.installed())) return false
    const executable =
      process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open"
    const child = await NodeProcess.spawn({
      command: { executable, args: [this.installDir] },
      ownership: "detached",
      windowsHide: false,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    child.unref()
    return true
  }
}
