import { Config } from "@/config/config"
import { BrowserExtensionRelay } from "@/browser-use/extension-relay"
import { Filesystem } from "@/util/filesystem"
import { expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Script } from "node:vm"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { parsePngDimensions } from "@/browser-use/execution"
import {
  ExtensionBundle,
  detectInstalledBrowsers,
  extensionTabAllowed,
  openInstalledBrowser,
  revealExtensionFolderCommand,
} from "@/browser-use/extension-bundle"
import { ExtensionCdpClient, ExtensionTab, PhysicalTabPool, controllable } from "@/browser-use/extension-cdp"
import { browserOriginDecision } from "@/browser-use/security"
import { DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import { BrowserUseService } from "@/browser-use/service"
import { permissionDescriptor } from "@/permission/invocation"
import { Server } from "@/server/server"
import { Global } from "@/global"

test("extension selection and effective permission scope distinguish protected and ordinary tabs", async () => {
  const local = "http://127.0.0.1:7878"
  const urls = [
    local + "/ui",
    "http://localhost:7878/ui/chat",
    local + "/work",
    "https://example.org/ui",
    "chrome://settings",
    "edge://settings",
    "devtools://devtools",
    "chrome-extension://abc/popup.html",
    "view-source:https://example.org",
    "chrome-search://local-ntp",
    "about:blank",
  ]
  expect(urls.filter((url) => extensionTabAllowed(url, local))).toEqual([
    local + "/work",
    "https://example.org/ui",
    "about:blank",
  ])
  const descriptor = await permissionDescriptor(
    {
      providerKind: "builtin",
      providerID: "browser_session",
      toolName: "browser_session",
      args: { action: "open" },
    },
    Config.Info.parse({ browser: { ...DEFAULT_BROWSER_USE_CONFIG, mode: "extension" } }),
  )
  expect(descriptor?.scope.grant_pattern).toMatchObject({ action: "open", mode: "extension" })
  expect(descriptor?.effectClass).toBe("external_effect")
  const close = await permissionDescriptor({
    providerKind: "builtin",
    providerID: "browser_session",
    toolName: "browser_session",
    args: { action: "close", session_id: "bs_original" },
  })
  expect(close?.scope.grant_pattern).toMatchObject({ action: "close", session_id: "bs_original" })
  const attach = await permissionDescriptor({
    providerKind: "builtin",
    providerID: "browser_session",
    toolName: "browser_session",
    args: { action: "attach_tab", session_id: "bs_original", browser_tab_id: 13 },
  })
  expect(attach).toMatchObject({
    effectClass: "external_effect",
    scope: { grant_pattern: null },
  })

  // Extension policy enforces allow_private_network === false on loopback/private hosts
  const privateDenied = { ...DEFAULT_BROWSER_USE_CONFIG, allow_private_network: false }
  expect(browserOriginDecision(new URL("http://127.0.0.1:4000/admin"), privateDenied)).toBe("private")
  expect(browserOriginDecision(new URL("http://localhost:3000/"), privateDenied)).toBe("private")
  expect(browserOriginDecision(new URL("http://169.254.169.254/latest/meta-data/"), privateDenied)).toBe("private")
  expect(browserOriginDecision(new URL("http://[::ffff:127.0.0.1]:8080/"), privateDenied)).toBe("private")
  expect(controllable("http://127.0.0.1:4000/admin", local, privateDenied)).toBe(false)
  expect(controllable("https://example.org/app", local, privateDenied)).toBe(true)
  expect(
    controllable("http://127.0.0.1:4000/admin", local, {
      ...privateDenied,
      allowed_origins: ["http://127.0.0.1:4000"],
    }),
  ).toBe(true)
  expect(
    controllable("http://127.0.0.1:4000/admin", local, {
      ...DEFAULT_BROWSER_USE_CONFIG,
      allow_private_network: true,
    }),
  ).toBe(true)
})

test("CDP routes the cast to its virtual channel and child events to their Chromium session", async () => {
  const local = "http://127.0.0.1:7878"
  const url = "https://example.org/article"
  const events: Record<string, unknown>[] = []
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const pool = new PhysicalTabPool(local, async (method, params) => {
    calls.push({ method, params })
    if (params.method === "Target.getTargetInfo")
      return { targetInfo: { targetId: "page", browserContextId: "default", url } }
    return {}
  })
  pool.update(
    ExtensionTab.array().parse([
      { id: 12, active: false, title: "Settings", url: local + "/ui/settings" },
      { id: 13, active: true, title: "Article", url },
      { id: 14, active: false, discarded: true, title: "Sleeping", url },
    ]),
  )
  const model = new ExtensionCdpClient(pool, "Chrome/159", DEFAULT_BROWSER_USE_CONFIG, (event) => events.push(event))
  const send = (method: string, params = {}, sessionId?: string) => model.command({ id: 1, method, params, sessionId })
  await send("Target.setAutoAttach", { autoAttach: true })
  expect(await send("Target.getTargets")).toEqual({ targetInfos: [] })
  expect(await send("OpenCorvus.attachTab", { tabId: 13 })).toEqual({ tabId: 13, targetId: "page" })
  await expect(send("Target.closeTarget", { targetId: "page" })).rejects.toThrow("Cannot close an existing browser tab")
  expect(calls.filter((call) => call.method === "debugger.attach").map((call) => call.params.tabId)).toEqual([13])
  const page = (events[0].params as { sessionId: string }).sessionId
  const attach = async () =>
    ((await send("Target.attachToTarget", { targetId: "page" })) as { sessionId: string }).sessionId
  const cast = await attach()
  const history = await attach()
  expect(new Set([cast, history, page]).size).toBe(3)
  await send("Page.startScreencast", {}, cast)
  await send("Target.detachFromTarget", { sessionId: history })
  await send("Target.setAutoAttach", { autoAttach: true }, page)
  const offset = events.length
  pool.event(13, undefined, "Page.screencastFrame", { sessionId: 5 })
  pool.event(13, undefined, "Target.attachedToTarget", { sessionId: "frame" })
  await send("Runtime.enable", {}, "frame")
  pool.event(13, "frame", "Runtime.executionContextCreated", { context: { id: 42 } })
  expect(events.slice(offset).map((event) => event.sessionId)).toEqual([cast, page, "frame"])
  expect(calls.at(-1)?.params).toMatchObject({ method: "Runtime.enable", childSessionId: "frame", tabId: 13 })
  await send("Target.detachFromTarget", { sessionId: cast })
  await send("Page.bringToFront", {}, page)
  expect(calls.slice(-3).map((call) => call.params.method ?? call.method)).toEqual([
    "Page.stopScreencast",
    "tabs.activate",
    "Page.bringToFront",
  ])
  await model.close()
  expect(calls.filter((call) => call.method === "debugger.detach")).toEqual([
    { method: "debugger.detach", params: { tabId: 13 } },
  ])
})

test("pool with fifty tab descriptions shares the requested debugger and cast across clients", async () => {
  const calls: string[] = []
  const url = "https://example.org/"
  const pool = new PhysicalTabPool("http://localhost:7800", async (method, params) => {
    calls.push(String(params.method ?? method))
    if (params.method === "Target.getTargetInfo")
      return { targetInfo: { targetId: "page" + params.tabId, browserContextId: "default", url } }
    if (method === "tabs.create") return { id: 51, active: true, title: "", url }
    return {}
  })
  pool.update(
    ExtensionTab.array().parse(
      Array.from({ length: 50 }, (_, i) => ({
        id: i + 1,
        windowId: 1,
        url,
        title: "Page",
        active: i === 0,
        discarded: i > 0,
      })),
    ),
  )
  const client = () => {
    const events: Record<string, unknown>[] = []
    const cdp = new ExtensionCdpClient(pool, "Chrome/159", DEFAULT_BROWSER_USE_CONFIG, (e) => events.push(e))
    const send = (method: string, params = {}, sessionId?: string) => cdp.command({ id: 1, method, params, sessionId })
    return { cdp, send, events }
  }
  const a = client()
  const b = client()
  const connect = async ({ send }: typeof a) => {
    await send("Target.setAutoAttach", { autoAttach: true })
    const target = await send("OpenCorvus.attachTab", { tabId: 1 })
    expect(target).toEqual({ targetId: "page1", tabId: 1 })
    const { sessionId } = (await send("Target.attachToTarget", { targetId: "page1" })) as { sessionId: string }
    await send("Page.startScreencast", {}, sessionId)
    return sessionId
  }
  const [left, right] = await Promise.all([connect(a), connect(b)])
  expect(calls).toEqual(["debugger.attach", "Target.getTargetInfo", "Page.startScreencast"])
  pool.event(1, undefined, "Page.screencastFrame", { sessionId: 7 })
  expect([a.events.at(-1)?.sessionId, b.events.at(-1)?.sessionId]).toEqual([left, right])
  await b.send("Target.detachFromTarget", { sessionId: right })
  pool.event(1, undefined, "Page.screencastFrame", { sessionId: 8 })
  expect(a.events.at(-1)).toMatchObject({ sessionId: left, params: { sessionId: 8 } })
  await a.send("Target.detachFromTarget", { sessionId: left })
  expect(calls.slice(3)).toEqual(["Page.screencastFrameAck", "Page.screencastFrameAck", "Page.stopScreencast"])
  expect(await a.send("Browser.grantPermissions")).toEqual({})
  expect(await a.send("Browser.resetPermissions")).toEqual({})
  await a.send("Browser.getWindowForTarget", { targetId: "page1" })
  await a.send("Browser.setWindowBounds", { windowId: 1, bounds: {} })
  await a.send("Emulation.clearDeviceMetricsOverride")
  expect(calls.slice(-3)).toEqual([
    "Browser.getWindowForTarget",
    "Browser.setWindowBounds",
    "Emulation.clearDeviceMetricsOverride",
  ])
  const created = await a.send("Target.createTarget", { url })
  expect(created).toEqual({ targetId: "page51" })
  await b.send("OpenCorvus.attachTab", { tabId: 51 })
  await expect(b.send("Target.closeTarget", created as object)).rejects.toThrow("Cannot close an existing browser tab")
  await a.send("Target.closeTarget", created as object)
  await a.cdp.close()
  expect(await b.send("Target.getTargets")).toMatchObject({
    targetInfos: [{ targetId: "page1" }, { targetId: "page51" }],
  })
  await b.cdp.close()
  expect(calls.slice(-2)).toEqual(["debugger.detach", "debugger.detach"])
})

async function checkBundle(dir: string, archive: Response) {
  expect(archive.headers.get("content-type")).toBe("application/zip")
  expect(archive.headers.get("content-disposition")).toBe('attachment; filename="opencorvus-browser-extension.zip"')
  expect(archive.headers.get("cache-control")).toBe("no-store")
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await archive.arrayBuffer())), {
    useWebWorkers: false,
  })
  try {
    const entries = await reader.getEntries()
    expect(entries.map((item) => item.filename).sort()).toEqual([
      "background.js",
      "icons/icon128.png",
      "icons/icon16.png",
      "icons/icon48.png",
      "manifest.json",
      "popup.css",
      "popup.html",
      "popup.js",
      "relay-config.json",
    ])
    for (const entry of entries) {
      const bytes = Buffer.from(await entry.getData!(new Uint8ArrayWriter(), { checkSignature: true }))
      expect(bytes.equals(await fs.readFile(path.join(dir, entry.filename)))).toBe(true)
      if (entry.filename.endsWith(".js")) new Script(bytes.toString(), { filename: entry.filename })
      if (entry.filename.endsWith(".png")) {
        const size = Number(entry.filename.match(/(\d+)\.png/)![1])
        expect(parsePngDimensions(bytes)).toEqual({ width: size, height: size })
      }
    }
  } finally {
    await reader.close()
  }
  expect(JSON.parse(await fs.readFile(path.join(dir, "manifest.json"), "utf8"))).toMatchObject({
    name: "OpenCorvus Real Browser",
    manifest_version: 3,
    permissions: ["debugger", "tabs", "storage", "alarms", "downloads"],
    background: { service_worker: "background.js" },
    action: { default_popup: "popup.html" },
  })
}

const open = { action: "open", mode: "extension" } as const
const options = { config: Config.Info.parse({ browser: { ...DEFAULT_BROWSER_USE_CONFIG, allow_private_network: true } }) }

test("localhost admission, pairing, rotation, paused control and pre-paired ZIP", async () => {
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const base = server.url.origin + "/global/browser-extension/"
  const service = new BrowserUseService()
  try {
    const post = (name: string, body?: object) =>
      fetch(base + name, {
        method: "POST",
        headers: body ? { "content-type": "application/json" } : {},
        body: body && JSON.stringify(body),
      })
    await expect(service.session("owner", open, options)).rejects.toMatchObject({ code: "BROWSER_ATTACH_FAILED" })
    expect((await post("reveal")).status).toBe(400)
    expect((await fetch(base + "cdp")).status).toBe(401)
    expect((await fetch(base + "ws", { headers: { origin: "https://example.org" } })).status).toBe(403)
    const install = await post("install")
    if (!install.ok) throw new Error("Install failed: " + (await install.json()).data?.message)
    expect(install.status).toBe(200)
    const status = await install.json()
    expect(Object.keys(status).sort()).toEqual(
      [
        "installed",
        "portSync",
        "installDir",
        "extensionVersion",
        "connected",
        "paused",
        "browserName",
        "userAgent",
        "connectedAt",
        "tabCount",
        "attachedTabCount",
        "tabs",
        "relayUrl",
        "storeUrl",
        "currentMode",
        "detectedBrowsers",
        "nativeRemoteDebugging",
      ].sort(),
    )
    expect(status).toMatchObject({ installed: true, portSync: "synced", connected: false, currentMode: "extension" })
    expect(Array.isArray(status.detectedBrowsers)).toBe(true)
    expect(typeof status.nativeRemoteDebugging.available).toBe("boolean")
    expect((await fs.stat(status.installDir)).isDirectory()).toBe(true)
    expect((await fs.stat(path.join(status.installDir, "manifest.json"))).isFile()).toBe(true)
    expect((await fs.stat(path.join(status.installDir, "relay-config.json"))).isFile()).toBe(true)
    expect((await post("open-browser", { browser: "invalid_browser" })).status).toBe(400)
    const pairing = await post("pairing-token")
    expect(pairing.headers.get("cache-control")).toBe("no-store")
    const { token, relayUrl } = await pairing.json()
    expect(typeof token === "string" && token.length === 64).toBe(true)
    expect(relayUrl).toBe(server.url.origin.replace("http:", "ws:") + "/global/browser-extension/ws")
    const current = await (await fetch(base + "status")).json()
    expect(current).toEqual({
      installed: true,
      portSync: "synced",
      connected: false,
      paused: false,
      tabs: [],
      tabCount: 0,
      attachedTabCount: 0,
      userAgent: null,
      browserName: null,
      connectedAt: null,
      relayUrl,
      installDir: status.installDir,
      extensionVersion: status.extensionVersion,
      storeUrl: status.storeUrl,
      currentMode: "extension",
      detectedBrowsers: status.detectedBrowsers,
      nativeRemoteDebugging: status.nativeRemoteDebugging,
    })
    const authFile = path.join(Global.Path.data, "browser-extension", "relay-auth.json")
    if (process.platform !== "win32") expect((await fs.stat(authFile)).mode & 0o777).toBe(0o600)
    const rotated = await (await post("pairing-token", { rotate: true })).json()
    await checkBundle(status.installDir, await fetch(base + "download"))
    const hello = {
      type: "hello",
      extensionVersion: "1.0.0",
      browserName: "Chromium",
      userAgent: "Chrome/150",
      paused: true,
      tabs: [],
    }
    const denied = (sendHello: boolean) =>
      new Promise<number>((resolve, reject) => {
        const socket = new WebSocket(relayUrl)
        const timer = setTimeout(() => {
          socket.close()
          reject(new Error("Pairing deadline exceeded"))
        }, 10000)
        socket.onopen = () => {
          if (sendHello) socket.send(JSON.stringify({ ...hello, token }))
        }
        socket.onclose = (event) => {
          clearTimeout(timer)
          resolve(event.code)
        }
      })
    expect(await Promise.all([denied(true), denied(false)])).toEqual([4001, 4001])
    const paused = new WebSocket(relayUrl)
    paused.onopen = () => paused.send(JSON.stringify({ ...hello, token: rotated.token }))
    await new Promise<void>((resolve, reject) => {
      paused.onmessage = () => resolve()
      paused.onclose = () => reject(new Error("Pairing failed"))
    })
    expect(await (await fetch(base + "status")).json()).toMatchObject({ connected: true, paused: true })
    await expect(service.session("owner", open, options)).rejects.toMatchObject({ code: "BROWSER_ATTACH_FAILED" })
    expect(await (await post("uninstall", { resetMode: true })).json()).toMatchObject({
      connected: false,
      installed: false,
      currentMode: "isolated",
    })
  } finally {
    await service.host.dispose()
    await Server.beginRuntimeTransfer(server).quiesced
  }
}, 60000)

test("PhysicalTabPool sends compensating debugger.detach when debugger.attach fails or times out", async () => {
  const local = "http://127.0.0.1:7878"
  const calls: Array<{ method: string; tabId: unknown }> = []
  const pool = new PhysicalTabPool(local, async (method, params) => {
    calls.push({ method, tabId: params.tabId })
    if (method === "debugger.attach") throw new Error("Extension request timed out: debugger.attach")
    return {}
  })
  pool.update(
    ExtensionTab.array().parse([
      { id: 21, active: true, title: "Work", url: "https://example.org/work" },
    ]),
  )
  const client = new ExtensionCdpClient(pool, "Chrome/159", DEFAULT_BROWSER_USE_CONFIG, () => {})
  await expect(pool.acquire(client, 21)).rejects.toThrow("Extension request timed out: debugger.attach")
  expect(calls).toEqual([
    { method: "debugger.attach", tabId: 21 },
    { method: "debugger.detach", tabId: 21 },
  ])
})

test("ExtensionBundle resolves active runtime root, syncs relay port on restart, and highlights folder on reveal", async () => {
  const customRoot = await Global.createTemporaryDirectory("ext-bundle-port-sync-")
  try {
    await Global.provideRoot(customRoot, async () => {
      const initial = new ExtensionBundle(7878)
      expect(initial.installDir).toBe(path.join(customRoot, "data", "browser-extension", "opencorvus-browser-extension"))
      expect(await ExtensionBundle.installed()).toBe(false)

      const paired = await initial.exclusive(() => initial.pair(false, true))
      expect(await ExtensionBundle.installed()).toBe(true)
      const before = JSON.parse(await fs.readFile(path.join(initial.installDir, "relay-config.json"), "utf8"))
      expect(before).toEqual({
        serverUrl: "http://127.0.0.1:7878",
        relayUrl: "ws://127.0.0.1:7878/global/browser-extension/ws",
        token: paired.token,
      })

      // A restarted server on a different port automatically updates relay-config.json while preserving the token.
      const restarted = new ExtensionBundle(7891)
      expect(await restarted.syncPortIfInstalled()).toBe(true)
      expect(await restarted.syncPortIfInstalled()).toBe(false)
      const after = JSON.parse(await fs.readFile(path.join(restarted.installDir, "relay-config.json"), "utf8"))
      expect(after).toEqual({
        serverUrl: "http://127.0.0.1:7891",
        relayUrl: "ws://127.0.0.1:7891/global/browser-extension/ws",
        token: paired.token,
      })

      // Removing relay-config.json invalidates installation readiness until regenerated.
      await fs.rm(path.join(restarted.installDir, "relay-config.json"))
      expect(await ExtensionBundle.installed()).toBe(false)
      await restarted.exclusive(() => restarted.pair(false, true))
      expect(await ExtensionBundle.installed()).toBe(true)
    })
  } finally {
    await fs.rm(customRoot, { recursive: true, force: true })
  }

  expect(revealExtensionFolderCommand("C:/Users/demo/AppData/Local/opencorvus/data/browser-extension/opencorvus-browser-extension", "win32")).toEqual({
    executable: "explorer.exe",
    args: ['/select,"C:\\Users\\demo\\AppData\\Local\\opencorvus\\data\\browser-extension\\opencorvus-browser-extension"'],
    windowsVerbatimArguments: true,
  })
  expect(revealExtensionFolderCommand("/Users/demo/Library/Application Support/opencorvus/data/browser-extension/opencorvus-browser-extension", "darwin")).toEqual({
    executable: "open",
    args: ["-R", "/Users/demo/Library/Application Support/opencorvus/data/browser-extension/opencorvus-browser-extension"],
    windowsVerbatimArguments: false,
  })
  expect(revealExtensionFolderCommand("/home/demo/.local/share/opencorvus/data/browser-extension/opencorvus-browser-extension", "linux")).toEqual({
    executable: "xdg-open",
    args: ["/home/demo/.local/share/opencorvus/data/browser-extension"],
    windowsVerbatimArguments: false,
  })
})

test("detectInstalledBrowsers and openInstalledBrowser discover and launch Chromium targets per OS", async () => {
  const winDetected = await detectInstalledBrowsers({
    platform: "win32",
    env: { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
    homeDir: "C:\\Users\\demo",
    exists: async (candidate) =>
      candidate === "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" ||
      candidate === "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  })
  expect(winDetected).toEqual([
    {
      id: "chrome",
      name: "Google Chrome",
      extensionsUrl: "chrome://extensions",
      inspectUrl: "chrome://inspect/#remote-debugging",
    },
    {
      id: "edge",
      name: "Microsoft Edge",
      extensionsUrl: "edge://extensions",
      inspectUrl: "edge://inspect/#remote-debugging",
    },
  ])

  const launched: Array<{ executable: string; args: string[] }> = []
  const openedMac = await openInstalledBrowser("brave", {
    platform: "darwin",
    env: {},
    homeDir: "/Users/demo",
    exists: async (candidate) => candidate === "/Applications/Brave Browser.app",
    spawn: async (command) => {
      launched.push(command)
    },
  })
  expect(openedMac).toEqual({
    id: "brave",
    name: "Brave",
    extensionsUrl: "brave://extensions",
    inspectUrl: "brave://inspect/#remote-debugging",
  })
  expect(launched).toEqual([{ executable: "open", args: ["-a", "/Applications/Brave Browser.app"] }])
})

test.each(["rename", "locked"])("extension %s rotation restores previous files and pairing on failed auth publication", async mode => {
  const root = await Global.createTemporaryDirectory("bundle-auth-")
  try {
    await Global.provideRoot(root, async () => {
      const bundle = new ExtensionBundle(7791)
      const paired = await bundle.exclusive(() => bundle.pair(false, true))
      const config = path.join(bundle.installDir, "relay-config.json")
      const previous = await fs.readFile(config, "utf8")
      const publish = Filesystem.writeAtomic
      let injected = false
      using fail = spyOn(Filesystem, "writeAtomic").mockImplementation(async (...args) => {
        await publish(...args)
        if (!injected && path.basename(args[0]) === "relay-auth.json") {
          injected = true
          throw new Error("pairing publication interrupted")
        }
      })
      const rename = Filesystem.renameAfterTransientContention
      using contention = spyOn(Filesystem, "renameAfterTransientContention").mockImplementation(async (...args) => {
        if (mode === "locked" && process.platform === "win32" && args[0] === bundle.installDir)
          throw Object.assign(new Error("held by browser"), { code: "EBUSY" })
        await rename(...args)
      })
      await expect(bundle.exclusive(() => bundle.pair(true, true))).rejects.toThrow("pairing publication interrupted")
      expect(await fs.readFile(config, "utf8") === previous).toBe(true)
      expect(await bundle.readToken() === paired.token).toBe(true)
      expect(await bundle.portSyncStatus()).toBe("synced")
    })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test("a late relay sync observes the latest committed listener at its runtime root", async () => {
  const root = await Global.createTemporaryDirectory("listener-order-")
  try {
    await Global.provideRoot(root, async () => {
      const bundle = new ExtensionBundle(7792)
      await bundle.exclusive(() => bundle.pair(false, true))
      const first = new BrowserExtensionRelay(7793)
      const latest = new BrowserExtensionRelay(7794)
      try {
        await latest.bundle.syncPortIfInstalled()
        await first.bundle.syncPortIfInstalled()
        expect(await first.portSyncStatus()).toBe("superseded")
        expect(await latest.portSyncStatus()).toBe("synced")
        const config = JSON.parse(await fs.readFile(path.join(bundle.installDir, "relay-config.json"), "utf8"))
        expect(config.serverUrl).toBe("http://127.0.0.1:7794")
      } finally { first.dispose(); latest.dispose() }
    })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
