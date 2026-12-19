import { expect, spyOn, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { Hono } from "hono"
import { type BrowserOperatorInputAction, BrowserOperatorInputActionSchema, DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import { getBrowserUseService } from "@/browser-use/service"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { tmpdir } from "../fixture/fixture"

test("operator actions preserve mouse buttons, chords, wheel deltas, text and navigation", () => {
  for (const input of [
    { kind: "click", x: 4, y: 7, button: "middle", modifiers: ["Alt", "Meta"] },
    { kind: "dblclick", x: 0, y: 3, button: "right" },
    { kind: "move", x: 1, y: 2 },
    { kind: "mousedown", x: 5, y: 6 }, { kind: "mouseup", x: 2, y: 3 },
    { kind: "wheel", x: 0, y: 0, deltaX: 2, deltaY: -98 },
    { kind: "type", text: "你好" }, { kind: "key", key: "a", modifiers: ["Control", "Shift"] },
    { kind: "navigate", url: "about:blank" }, { kind: "back" }, { kind: "forward" }, { kind: "reload" },
  ] satisfies BrowserOperatorInputAction[]) expect(BrowserOperatorInputActionSchema.parse(input)).toEqual(input)
  const invalid = BrowserOperatorInputActionSchema.safeParse({ kind: "reload", text: "extra" })
  expect(invalid.error?.issues[0]?.code).toBe("unrecognized_keys")
})

test("operator routes bind the conversation, take over writes, manage tabs and persist PNG captures", async () => {
  await using project = await tmpdir({ config: {
    browser: { ...DEFAULT_BROWSER_USE_CONFIG, blocked_origins: ["http://localhost:6151"] },
  } })
  await Instance.provide({ directory: project.path, async fn() {
    const service = getBrowserUseService()
    const app = BrowserRoutes()
    const sessionID = "ses_operator"
    const id = "bs_operator"
    const page = { session_id: id, tab_id: "tab_first", url: "http://127.0.0.1:6150/", title: "Docs" }
    const history = { can_go_back: true, can_go_forward: false }
    const viewport = { width: 800, height: 500 }
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    const worker = spyOn(service.host, "request").mockImplementation(async (owner, method, params = {}) => {
      expect(owner).toBe("session:" + sessionID)
      if (method === "operator_input") {
        expect(service.getOwnership(id)?.ownership).toBe("human")
        return { ...page, ...history, url: (params.action as { url: string }).url }
      }
      if (method === "capture_screenshot") {
        return { ...page, dataBase64: png, mimeType: "image/png", width: 800, height: 500 }
      }
      if (method === "set_viewport") return { ...page, viewport: params.viewport }
      if (method === "sync_selection") return { selection: page }
      if (params.action === "close" && !params.tab_id) return { session_id: id, closed: true }
      if (params.action === "open") expect(params).toMatchObject({ _headless: true, _resolvedMode: "isolated", url: page.url })
      const second = params.action === "new_tab" || params.action === "select"
      const selected = params.action === "new_tab" ? "tab_second" : page.tab_id
      const tabs = [{ ...page, active: selected === page.tab_id }]
      if (second) tabs.push({ ...page, tab_id: "tab_second", active: selected === "tab_second" })
      return { ...page, ...history, mode: "isolated", active_tab_id: selected, tabs, viewport }
    })
    const call = async (method: string, path: string, body?: object, status = 200) => {
      const response = await app.request(path === "sessions/open" ? "/" + path : "/" + id + "/" + path + "?sessionID=" + sessionID, {
        method, headers: body && { "content-type": "application/json" }, body: body && JSON.stringify(body),
      })
      const result = await response.json()
      expect(response.status, JSON.stringify(result)).toBe(status)
      return result
    }
    try {
      expect(await call("POST", "sessions/open", { sessionID, url: page.url })).toMatchObject({
        sessionId: id, tabId: page.tab_id, ownership: "human", viewport,
      })
      expect(await call("GET", "tabs")).toMatchObject({ tabs: [{ active: true, tabId: page.tab_id, title: "Docs" }] })
      expect(await call("POST", "tabs", { url: "http://localhost:6150/" })).toMatchObject({ tabId: "tab_second" })
      expect(await call("POST", "tabs/tab_first/select")).toMatchObject({ tabId: page.tab_id })
      expect(await call("DELETE", "tabs/tab_second")).toMatchObject({ tabs: [{ tabId: page.tab_id }] })
      await service.returnControl(id)
      const agent = service.host.bindSession(id, sessionID, true)
      const url = "http://[::1]:6150/navigate"
      expect(await call("POST", "input", { action: { kind: "navigate", url } })).toMatchObject({
        ownership: "human", canGoBack: true, url,
      })
      expect(agent.reason.code).toBe("BROWSER_HUMAN_TAKEOVER")
      expect(await call("POST", "viewport", { width: 390, height: 844 })).toMatchObject({ viewport: { width: 390, height: 844 } })
      expect(await call("POST", "screenshot", { fullPage: true })).toMatchObject({
        sessionId: id, mime: "image/png", dataBase64: png, width: 1, height: 1,
        attachmentUrl: expect.any(String), sha: expect.any(String), filename: expect.any(String),
      })
      for (const [blocked, code] of [
        ["file:///doc", "BROWSER_SSRF_BLOCKED"], ["javascript:void(0)", "BROWSER_SSRF_BLOCKED"],
        ["http://localhost:6151/", "BROWSER_ORIGIN_BLOCKED"], ["http://192.168.0.1/", "BROWSER_SSRF_BLOCKED"],
      ] as const) {
        await expect(service.operatorOpen(sessionID, { url: blocked })).rejects.toMatchObject({ code })
        await expect(service.operatorInput(id, { action: { kind: "navigate", url: blocked } }, sessionID)).rejects.toMatchObject({ code })
      }
      expect(await call("POST", "input", { action: { kind: "navigate", url: "file:///doc" } }, 400))
        .toMatchObject({ success: false, data: { message: expect.stringContaining("file:") } })
      await expect(service.operatorTabs(id, "ses_other")).rejects.toMatchObject({ code: "BROWSER_SESSION_NOT_FOUND" })
      expect(await call("POST", "close")).toEqual({ sessionId: id, closed: true })
    } finally {
      worker.mockRestore()
    }
  } })
}, 30_000)

test("the generated screencast client receives ready, the latest frame and a clean abort", async () => {
  await using project = await tmpdir()
  await Instance.provide({ directory: project.path, async fn() {
    const host = getBrowserUseService().host
    const sessionID = "ses_cast"
    const browserSessionID = "bs_cast"
    host.registerSessionOwnership(browserSessionID, sessionID, "session:" + sessionID)
    const image = {
      sessionId: browserSessionID, tabId: "tab_docs", title: "文档", url: "about:blank",
      mimeType: "image/png", width: 100, height: 80, dataBase64: "aW1hZ2U=", timestamp: 2,
    } as const
    const stopped = Promise.withResolvers<string>()
    const subscription = spyOn(host, "subscribeScreencast").mockImplementation(async (id, emit) => {
      emit({ ...image, timestamp: 1 })
      emit(image)
      return async () => stopped.resolve(id)
    })
    const routes = new Hono().route("/browser", BrowserRoutes())
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const response = await Instance.provide({ directory: project.path, fn: () => routes.fetch(request) })
        expect(response.headers.get("vary")).toContain("Accept-Encoding")
        expect(response.headers.get("content-type")).toContain("text/event-stream")
        return response
      },
    })
    const client = createOpenCorvusClient({ baseUrl: server.url.origin })
    const controller = new AbortController()
    const names: (string | undefined)[] = []
    try {
      const { stream } = await client.browser.stream({ browserSessionID, sessionID }, {
        signal: controller.signal, sseMaxRetryAttempts: 1,
        onSseEvent: ({ event }) => names.push(event),
      })
      expect((await stream.next()).value).toEqual({
        sessionId: browserSessionID, ownerSessionID: sessionID, ownership: "agent",
      })
      expect((await stream.next()).value).toEqual(image)
      expect(names).toEqual(["ready", "frame"])
      controller.abort()
      expect((await stream.next()).done).toBe(true)
      expect(await stopped.promise).toBe(browserSessionID)
    } finally {
      controller.abort()
      server.stop(true)
      subscription.mockRestore()
    }
  } })
}, 30_000)
