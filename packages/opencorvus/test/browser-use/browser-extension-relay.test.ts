import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Script } from "node:vm"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { parsePngDimensions } from "@/browser-use/execution"
import { extensionTabAllowed } from "@/browser-use/extension-bundle"
import { ExtensionCdp } from "@/browser-use/extension-cdp"
import { BrowserObserveParamsSchema, BrowserActParamsSchema, DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import { BrowserUseService } from "@/browser-use/service"
import { permissionDescriptor } from "@/permission/invocation"
import { Server } from "@/server/server"
import { Global } from "@/global"
import { tmpdir } from "../fixture/fixture"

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
    { browser: { ...DEFAULT_BROWSER_USE_CONFIG, mode: "extension" } },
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
})

test("CDP routes the cast to its virtual channel and child events to their Chromium session", async () => {
  const local = "http://127.0.0.1:7878"
  const url = "https://example.org/article"
  const events: Record<string, unknown>[] = []
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const model = new ExtensionCdp(
    local,
    "Chrome/150",
    async (method, params) => {
      calls.push({ method, params })
      if (method === "tabs.list")
        return [
          { id: 12, active: false, title: "Settings", url: local + "/ui/settings" },
          { id: 13, active: true, title: "Article", url },
        ]
      if (params.method === "Target.getTargetInfo")
        return { targetInfo: { targetId: "page", browserContextId: "default", url } }
      return {}
    },
    (event) => events.push(event),
  )
  const send = (method: string, params = {}, sessionId?: string) => model.command({ id: 1, method, params, sessionId })
  await send("Target.setAutoAttach", { autoAttach: true })
  expect(calls.filter((call) => call.method === "debugger.attach").map((call) => call.params.tabId)).toEqual([13])
  const page = (events[0].params as { sessionId: string }).sessionId
  const attach = async () =>
    ((await send("Target.attachToTarget", { targetId: "page" })) as { sessionId: string }).sessionId
  const cast = await attach()
  const history = await attach()
  expect(new Set([cast, history, page]).size).toBe(3)
  await send("Page.startScreencast", {}, cast)
  await send("Target.detachFromTarget", { sessionId: history })
  const offset = events.length
  model.event(13, undefined, "Page.screencastFrame", { sessionId: 5 })
  model.event(13, undefined, "Target.attachedToTarget", { sessionId: "frame" })
  model.event(13, "frame", "Runtime.executionContextCreated", {})
  expect(events.slice(offset).map((event) => event.sessionId)).toEqual([cast, page, "frame"])
  await send("Runtime.enable", {}, "frame")
  expect(calls.at(-1)?.params).toMatchObject({ method: "Runtime.enable", childSessionId: "frame", tabId: 13 })
  await send("Target.detachFromTarget", { sessionId: cast })
  await send("Page.bringToFront", {}, page)
  expect(calls.slice(-3).map((call) => call.params.method ?? call.method)).toEqual([
    "Page.stopScreencast",
    "tabs.activate",
    "Page.bringToFront",
  ])
  model.close()
  expect(calls.filter((call) => call.method === "debugger.detach")).toEqual([
    { method: "debugger.detach", params: { tabId: 13 } },
  ])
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
    permissions: ["debugger", "tabs", "storage", "alarms"],
    background: { service_worker: "background.js" },
    action: { default_popup: "popup.html" },
  })
}

const open = { action: "open", mode: "extension" } as const
const options = { config: { browser: { ...DEFAULT_BROWSER_USE_CONFIG, allow_private_network: true } } }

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
    expect(install.status).toBe(200)
    const status = await install.json()
    expect(Object.keys(status).sort()).toEqual(
      [
        "installed",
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
      ].sort(),
    )
    expect(status).toMatchObject({ installed: true, connected: false, currentMode: "extension" })
    const pairing = await post("pairing-token")
    expect(pairing.headers.get("cache-control")).toBe("no-store")
    const { token, relayUrl } = await pairing.json()
    expect(typeof token === "string" && token.length === 64).toBe(true)
    expect(relayUrl).toBe(server.url.origin.replace("http:", "ws:") + "/global/browser-extension/ws")
    const current = await (await fetch(base + "status")).json()
    expect(current).toEqual({
      installed: true,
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

// Chromium belongs to a separate Node.js client, never to BrowserUseService.
// Only synthetic profile data is created on an ephemeral loopback origin.
const launch = String.raw`
const { chromium } = require("playwright")
const [dir, profile, url] = process.argv.slice(1)
;(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: undefined, headless: false,
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  })
  try {
    const page = context.pages()[0]
    await page.goto(url)
    const other = await context.newPage()
    await other.goto(url + "other")
    await page.bringToFront()
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 15000 })
    if (!worker.url().startsWith("chrome-extension://")) throw new Error("Expected extension service worker")
    console.log("ready")
    for await (const chunk of process.stdin) {
      if (chunk.toString().trim() === "check") {
        console.log(JSON.stringify({ pages: context.pages().length, original: context.pages().includes(page), url: page.url() }))
      }
    }
  } finally { await context.close() }
})().catch(error => { console.error(error.message); process.exitCode = 1 })
`

test("real Chromium loads MV3, shares the live profile, streams frames and preserves borrowed tabs", async () => {
  await using profile = await tmpdir()
  const service = new BrowserUseService()
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        `<!doctype html><title>Relay lab</title>
      <button onclick="this.textContent='Recorded'">Record sample</button>
      <script>localStorage.setItem("sample", "local-marker")</script>`,
        {
          headers: { "Content-Type": "text/html", "Set-Cookie": "sample=cookie-marker; SameSite=Strict" },
        },
      ),
  })
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const base = server.url.origin + "/global/browser-extension/"
  async function waitStatus(match: (value: any) => boolean) {
    const deadline = Date.now() + 20000
    do {
      const status = await (await fetch(base + "status")).json()
      if (match(status)) return status
      await Bun.sleep(100)
    } while (Date.now() < deadline)
    throw new Error("Timed out waiting for extension status")
  }
  try {
    const install = await fetch(base + "install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enableMode: false }),
    })
    expect(install.status).toBe(200)
    const { installDir } = await install.json()
    const child = Bun.spawn(["node", "-e", launch, installDir, profile.path, site.url.href], {
      cwd: path.resolve(import.meta.dir, "../.."),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    })
    try {
      const output = child.stdout.getReader()
      const line = async () => new TextDecoder().decode((await output.read()).value).trim()
      expect(await line()).toBe("ready")
      const status = await waitStatus(
        (value) => value.connected && value.tabs.some((tab) => tab.active && tab.url === site.url.href),
      )
      expect(status).toMatchObject({ connected: true, paused: false, tabCount: 2 })
      const owner = "live-profile"
      const session = JSON.parse((await service.session(owner, open, options)).output)
      expect(session).toMatchObject({ mode: "extension", url: site.url.href })
      expect(session.tabs.length).toBe(2)
      const session_id = session.session_id
      const snapshot = await service.observe(owner, BrowserObserveParamsSchema.parse({ session_id }), options)
      const ref = snapshot.output.match(/button "Record sample" \[ref=(e\d+)\]/)?.[1]
      expect(ref).toBeString()
      const action = await service.act(
        owner,
        BrowserActParamsSchema.parse({
          session_id,
          snapshot_id: (snapshot.metadata.browser as { snapshotId: string }).snapshotId,
          actions: [{ kind: "click", ref }],
          return_snapshot: "full",
        }),
        { ...options, downloadDir: profile.path },
      )
      expect(action.output).toContain("Recorded")
      const result = await service.eval(
        owner,
        { session_id, read_only: true, expression: '[document.cookie, localStorage.getItem("sample")]' },
        options,
      )
      expect(result.output).toContain("sample=cookie-marker")
      expect(result.output).toContain("local-marker")
      for (const storage_op of ["export", "import"] as const) {
        const error = await service
          .session(owner, { action: "storage", session_id, storage_op }, options)
          .catch((error) => error)
        expect(error).toMatchObject({ code: "BROWSER_STORAGE_EXPORT_FORBIDDEN" })
      }
      const frame = Promise.withResolvers<Buffer>()
      let received = 0
      const unsubscribe = await service.subscribeScreencast(session_id, (data) => {
        if (data.mimeType === "image/jpeg" && data.tabId === session.tab_id && ++received >= 2) {
          frame.resolve(Buffer.from(data.dataBase64, "base64"))
        }
      })
      await service.eval(
        owner,
        { session_id, read_only: false, expression: 'document.body.style.background = "skyblue"' },
        options,
      )
      const deadline = setTimeout(() => frame.reject(new Error("Missing live screencast frames")), 12000)
      try {
        const jpeg = await frame.promise
        expect(jpeg.length).toBeGreaterThan(100)
        expect(jpeg.readUInt16BE()).toBe(0xffd8)
      } finally {
        clearTimeout(deadline)
        await unsubscribe()
      }
      const second = await service.operatorOpen("second", { mode: "extension", url: site.url.href + "created" })
      expect(second.tabs.length).toBe(3)
      expect(second.tabs.find((tab) => tab.active)?.url).toBe(site.url.href + "created")
      const navigated = await service.operatorInput(
        second.sessionId,
        {
          action: { kind: "navigate", url: site.url.href + "next" },
        },
        "second",
      )
      expect(navigated).toMatchObject({ canGoBack: true, url: site.url.href + "next" })
      await service.operatorClose(second.sessionId, "second")
      await waitStatus((value) => value.attachedTabCount === 2 && value.tabCount === 2)
      const borrowed = session.tabs.find((tab) => !tab.active)
      const released = await service.session(owner, { action: "close", session_id, tab_id: borrowed.tab_id }, options)
      expect(JSON.parse(released.output)).toMatchObject({ closed_tab_id: borrowed.tab_id, remaining_tabs: 1 })
      expect(JSON.parse((await service.session(owner, { action: "close", session_id }, options)).output)).toMatchObject(
        { closed: true },
      )
      await waitStatus((value) => value.connected && value.attachedTabCount === 0)
      child.stdin.write("check\n")
      await child.stdin.flush()
      expect(JSON.parse(await line())).toEqual({ pages: 2, original: true, url: site.url.href })
    } finally {
      child.stdin.end()
      await child.exited
    }
  } finally {
    await service.host.dispose()
    await fetch(base + "uninstall", { method: "POST" })
    await Server.beginRuntimeTransfer(server).quiesced
    await site.stop(true)
  }
}, 120000)
