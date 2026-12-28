import { withTimeout } from "@/util/await-with-timeout"
import { tabViewport } from "@/browser-use/worker-entry.cast"
import { expect, spyOn, test } from "bun:test"
import { BrowserTabs, BrowserWorkerCalls, realViewport } from "@/browser-use/execution"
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
import { handleObserve } from "@/browser-use/worker-entry.observe"
import { handleSession } from "@/browser-use/worker-entry.session"
import { startScreencast, stopScreencast } from "@/browser-use/worker-entry.cast"
import { probeWebMcpTools } from "@/browser-use/worker-entry.webtools"
import { type ManagedSession, type ManagedTab } from "@/browser-use/worker-entry.model"
import { BrowserRoutes } from "@/server/routes/browser"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { FifoPermitPool } from "@/util/queue"
import { EventEmitter } from "node:events"
import { tmpdir } from "../fixture/fixture"

function open(id: string, disposeTransport?: () => Promise<void>) {
  const session: ManagedSession = {
    sessionId: id,
    ownerKey: "session:worker",
    mode: "isolated",
    networkPolicy: {
      generation: 1, allow_private_network: false, allowed_origins: [], blocked_origins: [], trusted_loopback_origins: [],
    },
    ownsBrowser: false,
    ownsContext: false,
    context: {} as ManagedSession["context"],
    browser: { isConnected: () => true } as ManagedSession["browser"],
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

function debuggerContext(send: (method: string) => Promise<unknown>, detach = async () => {}) {
  const cdp = Object.assign(new EventEmitter(), { send, detach })
  return () => ({ newCDPSession: async () => cdp })
}

function add(session: ManagedSession, label: string) {
  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false,
    close: async () => {},
    title: async () => label,
    url: () => "https://example.org/" + label,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async (): Promise<unknown> => 42,
    context: debuggerContext(async () => ({ currentIndex: 0, entries: [1] })),
  })
  // Keep the event emitter and mutable test methods typed separately from the Playwright adapter.
  const tab = registerTab(session, page as unknown as ManagedTab["page"], undefined, true)
  return Object.assign(tab, { testPage: page })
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
  a.testPage.title = () => {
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
  tab.testPage.emit("crash")
  retireTab(session, tab, "last_tab_closed")
  expect([session.tabs.activeId, session.tabs.closedCode(tab)]).toEqual([survivor.tabId, "BROWSER_TAB_NOT_FOUND"])
  await expect(probeWebMcpTools({ evaluate: async () => ({ discoveryError: "unavailable" }) } as unknown as ManagedTab["page"])).rejects.toMatchObject({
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
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const missing = await app.request("/bs_missing/tabs?sessionID=" + sessionID)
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
          body: JSON.stringify({ sessionID, url: "https://example.org/" }),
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

test("child frame navigation invalidates snapshots, frame observe reports frame origin, and handleAct enforces issued snapshotRefs", async () => {
  const session = open("bs_frame_scope")
  const mainFrame = { url: () => "https://parent.example/app" }
  const childFrame = { url: () => "https://widget.example/checkout" }
  const page = Object.assign(new EventEmitter(), {
    url: () => mainFrame.url(),
    title: async () => "Parent App",
    mainFrame: () => mainFrame,
    isClosed: () => false,
    close: async () => {},
    viewportSize: () => ({ width: 1280, height: 800 }),
    ariaSnapshot: async () => '- main:\n  - button "Pay" [ref=e1]\n',
    frameLocator: () => ({
      locator: () => {
        const loc = {
          first: () => loc,
          count: async () => 1,
          elementHandle: async () => ({
            ownerFrame: async () => childFrame,
            dispose: async () => {},
          }),
          ariaSnapshot: async () => '- region:\n  - button "Confirm Widget" [ref=f1]\n',
        }
        return loc
      },
    }),
    locator: (sel: string) => ({
      click: async () => sel,
    }),
  })
  const tab = registerTab(session, page as never, { width: 1280, height: 800 }, true)
  const signal = new AbortController().signal

  const observed = await handleObserve(
    session.ownerKey,
    { session_id: session.sessionId, tab_id: tab.tabId, mode: "snapshot", frame: "iframe#pay", diff: false },
    signal,
  )
  expect(observed).toMatchObject({
    url: "https://widget.example/checkout",
    origin: "https://widget.example",
    snapshot_status: "captured",
  })
  expect([...(tab.snapshotRefs ?? [])]).toEqual(["f1"])

  // Foreign ref outside the issued snapshot ref set is rejected immediately
  await expect(
    handleAct(
      session.ownerKey,
      {
        session_id: session.sessionId,
        tab_id: tab.tabId,
        snapshot_id: String(observed.snapshot_id),
        actions: [{ kind: "click", ref: "e999" }],
        return_snapshot: "none",
        return_screenshot: false,
      },
      signal,
    ),
  ).rejects.toMatchObject({ code: "STALE_SNAPSHOT" })

  // Child iframe navigation invalidates latestSnapshotId and snapshotRefs
  page.emit("framenavigated", childFrame)
  expect(tab.latestSnapshotId).toBeUndefined()
  expect(tab.snapshotRefs).toBeUndefined()
  await closeSession(session, "complete")
})

test("targeted close of the last tab preserves a concurrent popup arriving during close", async () => {
  const session = open("bs_popup_race")
  let popupRegistered = false
  let popupTabId = ""
  const makePage = (url: string, onViewport?: () => Promise<void>) => {
    let closed = false
    return Object.assign(new EventEmitter(), {
      url: () => url,
      title: async () => url,
      mainFrame: () => ({}),
      isClosed: () => closed,
      close: async () => {
        closed = true
      },
      viewportSize: () => (onViewport ? null : { width: 800, height: 600 }),
      evaluate: async () => {
        if (onViewport) await onViewport()
        return { width: 800, height: 600 }
      },
      context: () => ({
        newCDPSession: async () => ({
          send: async () => ({ currentIndex: 0, entries: [{ url }] }),
          detach: async () => {},
        }),
      }),
    })
  }
  const popupPage = makePage("https://example.org/popup")
  const mainPage = makePage("https://example.org/main", async () => {
    if (!popupRegistered) {
      popupRegistered = true
      popupTabId = registerTab(session, popupPage as never, { width: 800, height: 600 }, true).tabId
    }
  })
  const mainTab = registerTab(session, mainPage as never, { width: 800, height: 600 }, true)
  const signal = new AbortController().signal

  const result = await handleSession(
    session.ownerKey,
    { action: "close", session_id: session.sessionId, tab_id: mainTab.tabId },
    signal,
  )
  expect(result).toMatchObject({
    session_id: session.sessionId,
    closed_tab_id: mainTab.tabId,
    remaining_tabs: 1,
    active_tab_id: popupTabId,
  })
  expect(session.tabs.size).toBe(1)
  expect(sessionsById.get(session.sessionId)).toBe(session)
  await closeSession(session, "complete")
})

test("screencast discards pre-navigation coalesced frames when main frame navigates during the throttle window", async () => {
  const session = open("bs_cast_nav")
  let currentUrl = "https://old.example/page"
  const cdp = Object.assign(new EventEmitter(), {
    send: async (method: string) => {
      if (method === "Page.captureScreenshot") return { data: "STILL_OLD" }
      return {}
    },
    detach: async () => {},
  })
  const mainFrame = {}
  const page = Object.assign(new EventEmitter(), {
    url: () => currentUrl,
    title: async () => (currentUrl.includes("old") ? "Old Page" : "New Page"),
    mainFrame: () => mainFrame,
    isClosed: () => false,
    close: async () => {},
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({ newCDPSession: async () => cdp }),
  })
  const tab = registerTab(session, page as never, { width: 800, height: 600 }, true)
  const delivered = Promise.withResolvers<void>()
  const written: Array<{ event?: string; payload?: Record<string, unknown> }> = []
  using _stdout = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    for (const line of text.split("\n").filter(Boolean)) {
      try {
        const message: (typeof written)[number] = JSON.parse(line)
        written.push(message)
        if (message.event === "screencast.frame" && message.payload?.dataBase64 === "FRAME_NEW_1") delivered.resolve()
      } catch {}
    }
    return true
  }) as typeof process.stdout.write)

  try {
    await startScreencast(session, tab, "occ_1")
    // The initial still starts the throttle window. Navigation must discard the buffered frames.
    cdp.emit("Page.screencastFrame", { sessionId: 1, data: "FRAME_OLD_1" })
    cdp.emit("Page.screencastFrame", { sessionId: 2, data: "FRAME_OLD_BUFFERED" })
    // Main frame navigates before the 75ms flush timer fires
    currentUrl = "https://new.example/page"
    page.emit("framenavigated", mainFrame)
    expect(session.screencast?.timer).toBeUndefined()
    // Emit a genuine post-navigation frame
    cdp.emit("Page.screencastFrame", { sessionId: 3, data: "FRAME_NEW_1" })
    await withTimeout(delivered.promise, 5_000, "Post-navigation screencast frame")

    const frames = written
      .filter((msg) => msg.event === "screencast.frame")
      .map((msg) => ({ data: msg.payload?.dataBase64, url: msg.payload?.url }))
    expect(frames).toEqual([
      { data: "STILL_OLD", url: "https://old.example/page" },
      { data: "FRAME_NEW_1", url: "https://new.example/page" },
    ])

  } finally {
    await stopScreencast(session)
    await closeSession(session, "complete")
  }
})

test("emulation owns reported dimensions and releases the channel and close listener on every reset", async () => {
  const session = open("geometry")
  const tab = add(session, "authoritative")
  const baseline = tab.testPage.listenerCount("close")
  let released = 0
  const size = { width: 1200, height: 720 }
  tab.testPage.context = debuggerContext(async () => ({}), async () => { released++ })
  tab.testPage.evaluate = async () => size
  try {
    for (let i = 1; i <= 2; i++) {
      expect(await realViewport(tab.page, size)).toEqual(size)
      expect(await tabViewport(tab)).toEqual(size)
      expect(tab.testPage.listenerCount("close")).toBe(baseline + 1)
      await realViewport(tab.page, { reset: true })
      expect(tab.testPage.listenerCount("close")).toBe(baseline)
      expect(released).toBe(i)
    }
  } finally { await closeSession(session, "complete") }
})

test("tab enumeration uses background target metadata and settles a stalled selected history at deadline", async () => {
  const session = open("readback")
  const selected = add(session, "selected")
  const background = add(session, "background")
  session.tabs.select(selected)
  background.testPage.title = () => new Promise<string>(() => {})
  background.testPage.context = debuggerContext(async () => ({ targetInfo: { title: "browser title" } }))
  const calls = new BrowserWorkerCalls()
  const tabs = (timeoutMs = 5_000) => calls.run({ type: "request", id: "list", ownerKey: session.ownerKey, method: "session",
    deadlineMs: Date.now() + timeoutMs }, signal => tabList(session, signal))
  try {
    expect((await tabs()).tabs.map(tab => tab.title)).toEqual(["selected", "browser title"])
    const original = selected.testPage.context
    selected.testPage.context = debuggerContext(async () => new Promise(() => {}))
    await expect(tabs(150)).rejects.toMatchObject({ code: "BROWSER_OPERATION_TIMEOUT" })
    selected.testPage.context = original
    expect(await tabs()).toMatchObject({ title: "selected", can_go_back: false })
  } finally { await closeSession(session, "complete") }
})
