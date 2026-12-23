import { expect, spyOn, test } from "bun:test"
import { BrowserTabs } from "@/browser-use/execution"
import { BrowserUseError, browserCancellation, DEFAULT_BROWSER_USE_CONFIG } from "@/browser-use/protocol"
import { PhysicalTabPool, ExtensionCdpClient, ExtensionTab } from "@/browser-use/extension-cdp"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { getBrowserUseService } from "@/browser-use/service"
import { sessionsById, ownerSessions } from "@/browser-use/worker-entry.registry"
import {
  closeSession,
  closeOwner,
  registerTab,
  runPageOperation,
  tabList,
  retireTab,
} from "@/browser-use/worker-entry.tabs"
import { handleEval, handleAct } from "@/browser-use/worker-entry.action"
import { probeWebMcpTools } from "@/browser-use/worker-entry.webtools"
import { type ManagedSession, type ManagedTab } from "@/browser-use/worker-entry.model"
import { BrowserRoutes } from "@/server/routes/browser"
import { Instance } from "@/project/instance"
import { FifoPermitPool } from "@/util/queue"
import { EventEmitter } from "node:events"
import { tmpdir } from "../fixture/fixture"

function open(id: string, disposeTransport?: () => Promise<void>) {
  const session: ManagedSession = {
    sessionId: id,
    ownerKey: "session:worker",
    mode: "isolated",
    ownsBrowser: false,
    ownsContext: false,
    context: {},
    browser: { isConnected: () => true },
    disposeTransport,
    attachment: new FifoPermitPool(1),
    tabs: new BrowserTabs<ManagedTab>(() => {}),
    createdAt: 1,
    lastActiveAt: 1,
  }
  sessionsById.set(id, session)
  const ids = ownerSessions.get(session.ownerKey) ?? new Set()
  ids.add(id)
  ownerSessions.set(session.ownerKey, ids)
  return session
}

function add(session: ManagedSession, label: string) {
  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false,
    close: async () => {},
    title: async () => label,
    url: () => "https://example.org/" + label,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => 42,
    context: () => ({
      newCDPSession: async () => ({
        send: async () => ({ currentIndex: 0, entries: [1] }),
        detach: async () => {},
      }),
    }),
  })
  return registerTab(session, page, undefined, true)
}

test("one session cleanup retry settles the failed owner after its peers finish", async () => {
  let attempts = 0
  const closed: string[] = []
  const first = open("first", async () => {
    if (++attempts === 1) throw new Error("transport busy")
    closed.push("first")
  })
  open("second", async () => {
    closed.push("second")
  })
  await expect(closeOwner(first.ownerKey)).rejects.toMatchObject({
    code: "BROWSER_WORKER_ERROR",
    details: { failed: [{ sessionId: "first", reason: "Error: transport busy" }] },
  })
  expect([...ownerSessions.get(first.ownerKey)!]).toEqual(["first"])
  await Promise.all([closeSession(first, "retry"), closeSession(first, "retry")])
  expect(closed).toEqual(["second", "first"])
})

test("membership revisions prevent stale asynchronous reads and delayed host metadata", async () => {
  const session = open("selection")
  const a = add(session, "A"),
    b = add(session, "B")
  const entered = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<string>()
  a.page.title = () => {
    entered.resolve()
    return finish.promise
  }
  session.tabs.select(a)
  const result = tabList(session, new AbortController().signal)
  await entered.promise
  const previous = session.tabs.revision
  session.tabs.select(b)
  finish.resolve("A")
  const receipt = await result
  expect(receipt).toMatchObject({ active_tab_id: b.tabId, title: "B", selection_revision: session.tabs.revision })
  const host = new BrowserRuntimeHost()
  host.registerSessionOwnership(session.sessionId, "worker", session.ownerKey)
  host.updateSessionMetadata(session.sessionId, { title: receipt.title }, receipt.selection_revision)
  host.updateSessionMetadata(session.sessionId, { title: "A" }, previous)
  expect(host.getOwnership(session.sessionId)?.title).toBe("B")
  await host.dispose()
  await closeSession(session, "complete")
})

test("timed out evaluation drains its permit after page retirement and preserves a survivor", async () => {
  const session = open("timeout")
  const survivor = add(session, "survivor")
  const tab = add(session, "pending")
  const owner = new AbortController()
  const started = Promise.withResolvers<void>()
  const operation = runPageOperation(session, tab, owner.signal, true, () => {
    started.resolve()
    return new Promise<void>(() => {})
  })
  await started.promise
  const queued = new AbortController()
  const waiting = runPageOperation(session, tab, queued.signal, false, async () => 1)
  queued.abort(browserCancellation("BROWSER_REQUEST_CANCELLED"))
  await expect(waiting).rejects.toMatchObject({ code: "BROWSER_REQUEST_CANCELLED" })
  owner.abort(browserCancellation("BROWSER_OPERATION_TIMEOUT"))
  await expect(operation).rejects.toMatchObject({ code: "BROWSER_OPERATION_TIMEOUT" })
  expect(tab.operations.snapshot).toEqual({ limit: 1, active: 0, pending: 0 })
  expect(
    await runPageOperation(session, survivor, new AbortController().signal, false, async () => session.tabs.activeId),
  ).toBe(survivor.tabId)
  await closeSession(session, "complete")
})

test("mutating evaluation retires old references and a crash selects the surviving tab", async () => {
  const session = open("evaluation")
  const survivor = add(session, "survivor")
  const tab = add(session, "current")
  const signal = new AbortController().signal
  tab.latestSnapshotId = "before"
  const request = { session_id: session.sessionId, expression: "42" }
  expect(await handleEval(session.ownerKey, request, signal)).toMatchObject({ value: 42 })
  await expect(
    handleAct(
      session.ownerKey,
      { session_id: session.sessionId, snapshot_id: "before", actions: [{ kind: "reload" }] },
      signal,
    ),
  ).rejects.toMatchObject({ code: "STALE_SNAPSHOT", details: { supplied_snapshot_id: "before" } })
  tab.page.emit("crash")
  retireTab(session, tab, "last_tab_closed")
  expect([session.tabs.activeId, session.tabs.closedCode(tab)]).toEqual([survivor.tabId, "BROWSER_TAB_NOT_FOUND"])
  await expect(probeWebMcpTools({ evaluate: async () => ({ discoveryError: "unavailable" }) })).rejects.toMatchObject({
    code: "BROWSER_WEBMCP_UNAVAILABLE",
    details: { reason: "unavailable" },
  })
  await closeSession(session, "complete")
})

test("extension owners serialize complete mutations independently on each physical tab", async () => {
  const url = "https://example.org/"
  const pool = new PhysicalTabPool("http://localhost:7878", async (_, params) => ({
    targetInfo: { targetId: "page-" + params.tabId, browserContextId: "default", url },
  }))
  pool.update([1, 2].map((id) => ExtensionTab.parse({ id, active: id === 1, title: "Report", url })))
  const clients = [1, 2].map(() => new ExtensionCdpClient(pool, "Chrome/159", DEFAULT_BROWSER_USE_CONFIG, () => {}))
  const send = (client: number, method: string, tabId: number, id: string) =>
    clients[client]!.command({ id: 1, method: "OpenCorvus." + method, params: { id, tabId } })
  for (const client of clients) for (const id of [1, 2]) await pool.acquire(client, id)
  const order: unknown[] = []
  order.push(await send(0, "beginMutation", 1, "first"))
  const second = send(1, "beginMutation", 1, "second").then((receipt) => order.push(receipt))
  order.push(await send(1, "beginMutation", 2, "parallel"))
  await send(0, "endMutation", 1, "first")
  await second
  expect(order).toEqual([{ id: "first" }, { id: "parallel" }, { id: "second" }])
  await clients[1]!.close()
  expect(await send(0, "beginMutation", 1, "after-close")).toEqual({ id: "after-close" })
  await clients[0]!.close()
})

test("the operator boundary returns structured failure facts and forwards request cancellation", async () => {
  await using project = await tmpdir({ config: { browser: DEFAULT_BROWSER_USE_CONFIG } })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const service = getBrowserUseService()
      const app = BrowserRoutes()
      const missing = await app.request("/bs_missing/tabs")
      expect(await missing.json()).toMatchObject({
        success: false,
        data: { code: "BROWSER_SESSION_NOT_FOUND", details: {} },
      })
      const ready = Promise.withResolvers<void>()
      const abort = new AbortController()
      const worker = spyOn(service.host, "request").mockImplementation(async (_owner, _method, _params, signal) => {
        ready.resolve()
        return new Promise((_resolve, reject) =>
          signal!.addEventListener("abort", () =>
            reject(new BrowserUseError("BROWSER_REQUEST_CANCELLED", "retired", { phase: "startup" })),
          ),
        )
      })
      try {
        const pending = app.request("/sessions/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: abort.signal,
          body: JSON.stringify({ sessionID: "ses_active", url: "https://example.org/" }),
        })
        await ready.promise
        abort.abort()
        const response = await pending
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({
          success: false,
          data: { code: "BROWSER_REQUEST_CANCELLED", message: "retired", details: { phase: "startup" } },
        })
      } finally {
        worker.mockRestore()
      }
    },
  })
}, 20000)

test("dialog arm is one-shot and navigation-bound, coordinate click preserves modifiers, and download rejects existing destination", async () => {
  await using dir = await tmpdir()
  const fs = await import("node:fs/promises")
  const path = await import("node:path")
  const session = open("wave4_worker")
  const mainFrame = {}
  const keyEvents: string[] = []
  const dialogDecisions: Array<{ type: string; decision: string; promptText?: string }> = []
  const existingPath = path.join(dir.path, "report.pdf")
  await fs.writeFile(existingPath, "original-content")

  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false,
    close: async () => {},
    title: async () => "Wave4",
    url: () => "https://example.org/app",
    mainFrame: () => mainFrame,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => 42,
    keyboard: {
      down: async (key: string) => {
        keyEvents.push(`down:${key}`)
      },
      up: async (key: string) => {
        keyEvents.push(`up:${key}`)
      },
    },
    mouse: {
      click: async (x: number, y: number, opts?: { button?: string }) => {
        keyEvents.push(`click:${x},${y}:${opts?.button ?? "left"}`)
        if (x === 50 && y === 60) {
          page.emit("dialog", {
            type: () => "prompt",
            message: () => "First",
            defaultValue: () => "",
            accept: async (text?: string) => {
              dialogDecisions.push({ type: "prompt", decision: "accept", promptText: text })
            },
            dismiss: async () => {
              dialogDecisions.push({ type: "prompt", decision: "dismiss" })
            },
          })
          page.emit("dialog", {
            type: () => "confirm",
            message: () => "Second",
            defaultValue: () => "",
            accept: async () => {
              dialogDecisions.push({ type: "confirm", decision: "accept" })
            },
            dismiss: async () => {
              dialogDecisions.push({ type: "confirm", decision: "dismiss" })
            },
          })
        }
      },
    },
    locator: () => ({
      click: async () => {},
    }),
    waitForEvent: async (event: string) => {
      if (event === "download") {
        return {
          suggestedFilename: () => "report.pdf",
          url: () => "https://example.org/report.pdf",
          saveAs: async (dest: string) => {
            await fs.writeFile(dest, "overwritten")
          },
        }
      }
      throw new Error(`Unexpected event ${event}`)
    },
    context: () => ({
      newCDPSession: async () => ({
        send: async () => ({ currentIndex: 0, entries: [1] }),
        detach: async () => {},
      }),
    }),
  })
  const tab = registerTab(session, page as never, undefined, true)
  const signal = new AbortController().signal

  // 1. One-shot dialog applies to the first dialog in batch and auto-resets to dismiss for the second.
  await handleAct(
    session.ownerKey,
    {
      session_id: session.sessionId,
      actions: [
        { kind: "dialog", decision: "accept", prompt_text: "yes" },
        { kind: "click", x: 50, y: 60, button: "left", modifiers: ["Shift", "Control"] },
      ],
      return_snapshot: "none",
      return_screenshot: false,
    },
    signal,
  )
  expect(keyEvents).toEqual(["down:Shift", "down:Control", "click:50,60:left", "up:Control", "up:Shift"])
  expect(dialogDecisions).toEqual([
    { type: "prompt", decision: "accept", promptText: "yes" },
    { type: "confirm", decision: "dismiss" },
  ])

  // 2. Unused dialog arm is cleared at batch exit (and on navigation).
  await handleAct(
    session.ownerKey,
    {
      session_id: session.sessionId,
      actions: [{ kind: "dialog", decision: "accept", prompt_text: "stale" }],
      return_snapshot: "none",
      return_screenshot: false,
    },
    signal,
  )
  page.emit("dialog", {
    type: () => "confirm",
    message: () => "After batch",
    defaultValue: () => "",
    accept: async () => {
      dialogDecisions.push({ type: "confirm", decision: "accept" })
    },
    dismiss: async () => {
      dialogDecisions.push({ type: "confirm", decision: "dismiss" })
    },
  })
  expect(dialogDecisions.at(-1)).toEqual({ type: "confirm", decision: "dismiss" })

  // 3. Download refuses overwriting an existing file and preserves original content.
  tab.latestSnapshotId = "snap_dl"
  const downloadReceipt = await handleAct(
    session.ownerKey,
    {
      session_id: session.sessionId,
      snapshot_id: "snap_dl",
      _downloadDir: dir.path,
      actions: [{ kind: "download", ref: "e1" }],
      return_snapshot: "none",
      return_screenshot: false,
    },
    signal,
  )
  expect(downloadReceipt).toMatchObject({
    ok: false,
    failed_action: {
      index: 0,
      kind: "download",
      code: "BROWSER_ACTION_FAILED",
      details: { code: "destination_exists", path: existingPath },
    },
  })
  expect(await fs.readFile(existingPath, "utf8")).toBe("original-content")
  await closeSession(session, "complete")
})
