import { expect, test } from "bun:test"
import {
  BrowserDevToolsSnapshot, BrowserInspectElementInput, BrowserInspectResult, BrowserOperatorEvalInput,
  BrowserOperatorEvalResult, BrowserDevToolsCleared, DEFAULT_BROWSER_USE_CONFIG,
} from "@/browser-use/protocol"
import { getBrowserUseService } from "@/browser-use/service"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { tmpdir } from "../fixture/fixture"

test("operator input normalizes expressions and accepts exactly one inspection target", () => {
  expect(BrowserOperatorEvalInput.parse({ expression: "  1 + 2  " })).toEqual({ expression: "1 + 2" })
  expect(BrowserOperatorEvalInput.safeParse({ expression: "a".repeat(16001) }).error?.issues[0].code).toBe("too_big")
  expect(BrowserInspectElementInput.parse({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
  expect(BrowserInspectElementInput.parse({ selector: " #save " })).toEqual({ selector: "#save" })
  for (const target of [{}, { x: 2 }, { selector: "button", x: 0, y: 0 }]) {
    expect(BrowserInspectElementInput.safeParse(target).error?.issues[0].code).toBe("custom")
  }
})

test("live worker routes share telemetry with diagnostics, preserve agent reads and take over evaluation", async () => {
  await using project = await tmpdir({ config: { browser: DEFAULT_BROWSER_USE_CONFIG } })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/slow") await Bun.sleep(1500)
    if (path === "/bad") return new Response("bad", { status: 500 })
    if (path !== "/") return new Response("ok")
    return new Response(`<!doctype html><title>Local</title><link rel="icon" href="data:,">
      <button id="save" aria-label="Save" style="position:absolute;left:10px;top:10px;width:80px;height:40px">OK</button>
      <script>
        console.log('boot'); console.info('info'); console.debug('debug'); console.warn('warn'); console.error('oops');
        fetch('/good'); fetch('/bad');
        const controller = new AbortController(); fetch('/slow', {signal: controller.signal}).catch(() => {});
        setTimeout(() => controller.abort(), 120);
        throw new Error('page exception');
      </script>`, { headers: { "Content-Type": "text/html" } })
  } })
  try {
    await Instance.provide({ directory: project.path, async fn() {
      const service = getBrowserUseService()
      const routes = BrowserRoutes()
      const sessionID = "ses_devtools"
      const url = server.url.href
      const { sessionId, tabId } = await service.operatorOpen(sessionID, { url, ownership: "agent", headless: true })
      const agent = service.host.bindSession(sessionId, sessionID, true)
      const call = async (path: string, body?: object, status = 200) => {
        const route = `/${sessionId}/${path}?sessionID=${sessionID}` + (body ? "" : `&tabId=${tabId}`)
        const response = await routes.request(route, body ? {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tabId, ...body }),
        } : {})
        const result = await response.json()
        expect(response.status, JSON.stringify(result)).toBe(status)
        return result
      }
      const read = async () => BrowserDevToolsSnapshot.parse(await call("devtools"))
      const clear = async (scope?: string) => BrowserDevToolsCleared.parse(await call("devtools/clear", { scope }))
      const evaluate = async (expression: string) => BrowserOperatorEvalResult.parse(await call("eval", { expression }))
      try {
        let snapshot = await read()
        for (let attempt = 0; attempt < 50 && !snapshot.network.some((entry) => entry.failureReason); attempt++) {
          await Bun.sleep(50)
          snapshot = await read()
        }
        expect(snapshot).toMatchObject({ sessionId, tabId, url, title: "Local", perf: { resourceCount: expect.any(Number) } })
        expect(snapshot.console.map(({ level, text }) => [level, text])).toEqual(expect.arrayContaining([
          ["log", "boot"], ["info", "info"], ["debug", "debug"], ["warning", "warn"], ["error", "oops"],
        ]))
        expect(snapshot.pageErrors[0]).toMatchObject({ message: "page exception", stack: expect.any(String) })
        for (const [path, fields] of [
          ["good", { status: 200, ok: true, sizeBytes: 2 }], ["bad", { status: 500, ok: false }],
          ["slow", { failureReason: expect.any(String), ok: false }],
        ] as const) {
          expect(snapshot.network.filter((entry) => entry.url === url + path)).toEqual([expect.objectContaining({
            ...fields, method: "GET", resourceType: "fetch", durationMs: expect.any(Number),
          })])
        }
        const observed = await service.host.request("session:" + sessionID, "observe", { session_id: sessionId, mode: "diagnostics" }, agent)
        expect(observed.diagnostics).toMatchObject({
          consoleErrors: expect.arrayContaining([expect.objectContaining({ type: "warning", text: "warn" })]),
          pageErrors: [{ message: "page exception" }], failedRequests: [{ url: url + "slow" }], httpErrors: [{ status: 500 }],
        })
        for (const target of [{ selector: "button" }, { x: 15, y: 22 }]) {
          expect(BrowserInspectResult.parse(await call("inspect", target))).toMatchObject({
            found: true, element: { tag: "button", selector: "#save", accessibleName: "Save", textPreview: "OK",
              rect: { x: 10, y: 10, width: 80, height: 40 }, computedStyles: { position: "absolute" } },
          })
        }
        expect(await call("inspect", { y: 3 }, 400)).toMatchObject({ success: false })
        expect(await call("eval", { expression: " " }, 400)).toMatchObject({ success: false })
        expect(await clear("console")).toEqual({ sessionId, tabId, cleared: "console" })
        expect(await read()).toMatchObject({ console: [], pageErrors: [], network: snapshot.network })
        expect(service.getOwnership(sessionId)?.ownership).toBe("agent")
        expect(await evaluate("Promise.resolve({answer: 42})")).toMatchObject({ ok: true, valuePreview: '{"answer":42}', ownership: "human" })
        expect(agent.reason.code).toBe("BROWSER_HUMAN_TAKEOVER")
        expect(await evaluate("throw new TypeError('bad input')")).toMatchObject({ ok: false, error: "TypeError: bad input" })
        for (const [expression, valuePreview] of [["undefined", "undefined"], ["NaN", "NaN"],
          ["document.body", "<body>"], ["(() => { const obj = {}; obj.self = obj; return obj })()", '{"self":"[Circular]"}']]) {
          expect(await evaluate(expression)).toMatchObject({ ok: true, valuePreview })
        }
        await evaluate("for(let index=0;index<151;index++) console.log(index)")
        expect(await clear("network")).toMatchObject({ cleared: "network" })
        const capped = await read()
        expect(capped.network).toEqual([])
        expect(capped.console).toHaveLength(150)
        expect(capped.console[0].text).toBe("1")
        expect(await clear()).toMatchObject({ cleared: "all" })
        expect(await read()).toMatchObject({ console: [], pageErrors: [], network: [] })
      } finally {
        await service.operatorClose(sessionId, sessionID)
      }
    } })
  } finally {
    server.stop(true)
  }
}, 60_000)
