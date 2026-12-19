import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { BrowserActParamsSchema, BrowserObserveParamsSchema, DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import { BrowserUseService, getBrowserUseService } from "@/browser-use/service"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { Server } from "@/server/server"
import { tmpdir } from "../fixture/fixture"
import { resetMemoryDatabase } from "../fixture/memory"
import { launch } from "./real-chromium"

afterAll(resetMemoryDatabase)

async function until<T>(read: () => Promise<T>, match: (value: T) => boolean) {
  const deadline = Date.now() + 12000
  do {
    const value = await read()
    if (match(value)) return value
    await Bun.sleep(75)
  } while (Date.now() < deadline)
  throw new Error("Timed out waiting for browser receipt")
}

function ref(output: string, label: string) {
  const line = output.split("\n").find((line) => line.includes('"' + label + '"'))
  const id = line?.match(/\[ref=([\w-]+)\]/)?.[1]
  if (!id) throw new Error("Missing accessibility reference for " + label + "\n" + output)
  return id
}

const html = (body: string) => new Response("<!doctype html>" + body, { headers: { "Content-Type": "text/html" } })

test("Chromium extension shares physical tabs across workers and runs the browser action matrix", async () => {
  await using profile = await tmpdir()
  const bytes = Buffer.from([0, 33, 65, 255, 13, 10, 0, 213])
  const frame = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => html("<button onclick=\"console.warn('frame clicked')\">Frame control</button>"),
  })
  const sensitive = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => html("<title>Private</title>") })
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      switch (new URL(request.url).pathname) {
        case "/file":
          return new Response(bytes, { headers: { "Content-Disposition": 'attachment; filename="matrix.bin"' } })
        case "/":
          return html(`<title>Compatibility</title>
            <input aria-label="Field" onkeydown="if(event.key==='Enter')console.warn(this.value)">
            <select aria-label="Pick"><option>A</option><option>B</option></select>
            <input type="checkbox" aria-label="Enable">
            <button draggable="true" ondragstart="event.dataTransfer.setData('text/plain','dropped')">Source</button>
            <button ondragover="event.preventDefault()" ondrop="event.preventDefault();console.warn(event.dataTransfer.getData('text/plain'))">Destination</button>
            <button onclick="alert('hello')">Alert</button>
            <button onclick="console.warn(String(confirm('continue')))">Confirm</button>
            <input aria-label="Upload" type="file" onchange="this.files[0].text().then(t=>console.warn(this.files[0].name+'='+t))">
            <a href="/file" download>Download</a>
            <a href="/popup" target="_blank">Popup</a>
            <iframe src="http://localhost:${frame.port}/"></iframe>
            <div style="height:3000px"></div>
            <script>addEventListener("scroll",()=>console.warn("scrolled"),{once:true})</script>`)
        default:
          return html("<title>Other</title><button>Child control</button>")
      }
    },
  })
  const config = {
    browser: {
      ...DEFAULT_BROWSER_USE_CONFIG,
      mode: "extension" as const,
      allow_private_network: true,
      blocked_origins: [sensitive.url.origin],
    },
  }
  await using project = await tmpdir({ config })
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const base = server.url.origin + "/global/browser-extension/"
  const status = async () => (await fetch(base + "status")).json()
  const attached = (n: number) => until(status, (s) => s.connected && s.attachedTabCount === n)
  const url = site.url.href
  const other = new BrowserUseService()
  try {
    const install = await fetch(base + "install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enableMode: false }),
    })
    const { installDir } = await install.json()
    const child = Bun.spawn(
      [
        "node",
        "-e",
        launch,
        installDir,
        profile.path,
        url,
        url + "two",
        url + "three",
        url + "sleeping",
        sensitive.url.href,
      ],
      {
        cwd: path.resolve(import.meta.dir, "../.."),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      },
    )
    try {
      const output = child.stdout.getReader()
      const line = async () => new TextDecoder().decode((await output.read()).value).trim()
      const measure = async () => {
        child.stdin.write("viewport\n")
        await child.stdin.flush()
        return JSON.parse(await line())
      }
      expect(await line()).toBe("ready")
      const initial = await until(
        status,
        (s) =>
          s.connected &&
          s.tabCount === 5 &&
          s.tabs.some((t: any) => t.url === url && t.active) &&
          s.tabs.some((t: any) => t.discarded),
      )
      const id = (href: string) => initial.tabs.find((t: any) => t.url === href).id as number
      await Instance.provide({
        directory: project.path,
        async fn() {
          const first = getBrowserUseService()
          const owner = "matrix"
          const options = { config }
          const environment = JSON.parse((await first.session(owner, { action: "status" }, options)).output)
          expect(environment).toMatchObject({
            sessions: [],
            configured_mode: "extension",
            extension: { installed: true, connected: true, paused: false, browser_name: "Chrome", tab_count: 4 },
          })
          expect(environment.available_browser_tabs.map((t: any) => t.browser_tab_id).sort()).toEqual(
            [id(url), id(url + "two"), id(url + "three"), id(url + "sleeping")].sort(),
          )
          expect(environment.available_browser_tabs.at(-1)).toMatchObject({ discarded: true, attached: false })
          const opened = JSON.parse((await first.session(owner, { action: "open" }, options)).output)
          const { session_id, tab_id } = opened
          expect(opened.tabs).toEqual([expect.objectContaining({ active: true, browser_tab_id: id(url), url })])
          expect((await attached(1)).attachedTabCount).toBe(1)
          const tabs = async () =>
            JSON.parse((await first.session(owner, { action: "tabs", session_id }, options)).output)
          const attach = (browser_tab_id: number) =>
            first.session(owner, { action: "attach_tab", session_id, browser_tab_id }, options)
          const secondTab = JSON.parse((await attach(id(url + "two"))).output)
          expect(secondTab).toMatchObject({ url: url + "two", active_tab_id: secondTab.tab_id })
          expect((await attached(2)).attachedTabCount).toBe(2)
          await expect(attach(id(sensitive.url.href))).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" })
          await expect(
            first.session(owner, { action: "open", browser_tab_id: id(sensitive.url.href) }, options),
          ).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" })
          await first.session(owner, { action: "close", session_id, tab_id: secondTab.tab_id }, options)
          await attached(1)
          const pidA = await first.host.request("session:matrix", "ping")
          const pidB = await other.host.request("session:parallel", "ping")
          expect(new Set([pidA.pid, pidB.pid]).size).toBe(2)
          const shared = await other.operatorOpen("parallel", { mode: "extension", browserTabId: id(url) })
          expect(shared.tabs).toEqual([expect.objectContaining({ url, active: true })])
          expect((await attached(1)).attachedTabCount).toBe(1)
          const frames: string[] = []
          const stop = await first.subscribeScreencast(session_id, (f) => frames.push(f.dataBase64))
          const peerFrame = Promise.withResolvers<string>()
          const stopOther = await other.subscribeScreencast(shared.sessionId, (f) => peerFrame.resolve(f.tabId))
          expect(await peerFrame.promise).toBe(shared.tabId)
          await stopOther()
          await other.operatorClose(shared.sessionId, "parallel")
          await other.host.dispose()
          expect((await attached(1)).tabs.filter((t: any) => t.attached).map((t: any) => t.id)).toEqual([id(url)])
          const observe = (extra: object = {}) =>
            first.observe(owner, BrowserObserveParamsSchema.parse({ session_id, ...extra }), options)
          const act = async (snapshot: string, actions: object[]) => {
            const snapshot_id = JSON.parse(snapshot.split("\n\n")[0]).snapshot_id
            const result = await first.act(
              owner,
              BrowserActParamsSchema.parse({
                session_id,
                snapshot_id,
                actions,
                return_snapshot: "none",
              }),
              options,
            )
            const receipt = JSON.parse(result.output)
            expect(receipt.ok, result.output).toBe(true)
            expect(receipt.completed_actions.map((step: any) => step.kind)).toEqual(actions.map((a: any) => a.kind))
            return receipt.completed_actions
          }
          const snapshot = await observe({ screenshot: true })
          expect(snapshot.attachments?.[0]).toMatchObject({ mime: "image/png", url: expect.any(String) })
          const control = (label: string) => ref(snapshot.output, label)
          const before = frames.length
          const upload = path.join(profile.path, "upload.txt")
          await fs.writeFile(upload, "upload-data")
          const result = await act(snapshot.output, [
            { kind: "fill", ref: control("Field"), value: "alpha" },
            { kind: "press", ref: control("Field"), key: "End" },
            { kind: "type", text: "-beta" },
            { kind: "press", ref: control("Field"), key: "Enter" },
            { kind: "select", ref: control("Pick"), values: ["B"] },
            { kind: "check", ref: control("Enable") },
            { kind: "drag", from_ref: control("Source"), to_ref: control("Destination") },
            { kind: "dialog", decision: "dismiss" },
            { kind: "click", ref: control("Alert") },
            { kind: "dialog", decision: "accept" },
            { kind: "click", ref: control("Confirm") },
            { kind: "upload", ref: control("Upload"), files: [upload] },
            { kind: "scroll", delta_y: 400 },
          ])
          expect(result[4].detail.selected).toEqual(["B"])
          expect(result[5].detail.checked).toBe(true)
          await until(
            async () => frames.length,
            (n) => n > before,
          )
          await stop()
          const destination = path.join(project.path, "files")
          const [download] = await act(snapshot.output, [
            { kind: "download", ref: control("Download"), destination_dir: destination },
          ])
          expect(download.detail).toMatchObject({
            suggestedFilename: "matrix.bin",
            path: path.join(destination, "matrix.bin"),
            url: url + "file",
          })
          expect(await fs.readFile(download.detail.path)).toEqual(bytes)
          expect(await fs.readFile(path.join(profile.path, "downloads", "matrix.bin"))).toEqual(bytes)
          const nested = await observe({ frame: "iframe" })
          await act(nested.output, [{ kind: "click", ref: ref(nested.output, "Frame control") }])
          const diagnostics = (await observe({ mode: "diagnostics" })).output
          for (const message of [
            "alpha-beta",
            "dropped",
            "true",
            "upload.txt=upload-data",
            "scrolled",
            "frame clicked",
          ])
            expect(diagnostics).toContain('"text": "' + message + '"')
          expect(diagnostics).toContain('"type": "alert"')
          expect(diagnostics).toContain('"type": "confirm"')
          expect(diagnostics).toContain('"suggestedFilename": "matrix.bin"')
          expect((await observe({ mode: "perf" })).output).toMatch(/"resource_count": \d+/)
          const parent = await observe()
          await act(parent.output, [{ kind: "click", ref: ref(parent.output, "Popup") }])
          const popup = await until(tabs, (t) => t.tabs.length === 2)
          expect(popup.tabs.find((t: any) => t.active)).toMatchObject({ url: url + "popup", opener_tab_id: tab_id })
          expect(ref((await observe()).output, "Child control")).toBeString()
          await first.session(owner, { action: "close", session_id, tab_id: popup.active_tab_id }, options)
          await attached(1)
          const routes = BrowserRoutes()
          const post = async (route: string, body: object) => {
            const response = await routes.request("/" + session_id + "/" + route + "?sessionID=" + owner, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            })
            const receipt = await response.json()
            expect(response.status, JSON.stringify(receipt)).toBe(200)
            return receipt
          }
          const native = await measure()
          expect((await first.operatorTabs(session_id, owner)).viewport).toEqual(native)
          expect((await post("viewport", { width: 620, height: 410 })).viewport).toEqual({ width: 620, height: 410 })
          expect(await measure()).toEqual({ width: 620, height: 410 })
          expect((await post("viewport", { reset: true })).viewport).toEqual(native)
          expect(await measure()).toEqual(native)
          expect((await first.operatorTabs(session_id, owner)).viewport).toEqual(native)
          const created = await post("tabs", {})
          expect(created.viewport.width).toEqual(native.width)
          await first.operatorCloseTab(session_id, created.tabId, owner)
          const switched = await post("tabs/attach", { browserTabId: id(url + "three") })
          expect(switched.tabs.find((t: any) => t.active)).toMatchObject({ url: url + "three" })
          await first.operatorClose(session_id, owner)
          const final = await attached(0)
          expect(final.tabs.map((t: any) => t.id).sort()).toEqual(
            [...initial.tabs.map((t: any) => t.id), popup.tabs.find((t: any) => t.active).browser_tab_id].sort(),
          )
          expect(final.tabs.find((t: any) => t.id === id(url + "sleeping"))).toMatchObject({ discarded: true })
          const restricted = { config: { browser: { ...config.browser, allowed_origins: [frame.url.origin] } } }
          const scoped = JSON.parse((await first.session(owner, { action: "status" }, restricted)).output)
          expect(scoped.extension).toMatchObject({ connected: true, tab_count: 0 })
          await expect(
            first.session(owner, { action: "open", browser_tab_id: id(url) }, restricted),
          ).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" })
          const blank = JSON.parse((await first.session(owner, { action: "open" }, restricted)).output)
          expect(blank.tabs).toEqual([expect.objectContaining({ active: true, url: "about:blank" })])
          expect((await attached(1)).tabCount).toBe(7)
          await first.session(owner, { action: "close", session_id: blank.session_id }, restricted)
          expect((await attached(0)).tabCount).toBe(6)
        },
      })
    } finally {
      child.stdin.end()
      await child.exited
    }
  } finally {
    await Instance.disposeAll()
    await other.host.dispose()
    await fetch(base + "uninstall", { method: "POST" })
    await Server.beginRuntimeTransfer(server).quiesced
    await Promise.all([site.stop(true), sensitive.stop(true), frame.stop(true)])
  }
}, 120000)
