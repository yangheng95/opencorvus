import { afterAll, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import path from "node:path"
import { getBrowserUseService } from "@/browser-use/service"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Instance } from "@/project/instance"
import { retainNativeControlPeer } from "@/server/native-control-peer"
import { BrowserRoutes } from "@/server/routes/browser"
import { ComputerRoutes } from "@/server/routes/computer"
import { SessionRoutes } from "@/server/routes/session"
import { Session, SessionStatus } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

async function runClient(directory: string, sessionID: string, action: "interrupt" | "controls") {
  const client = Bun.spawn([
    process.execPath, "--config=" + path.join(import.meta.dir, "../empty-bunfig.toml"),
    path.join(import.meta.dir, "../fixture/native-control-client.ts"), directory, sessionID, action,
  ], {
    cwd: path.resolve(import.meta.dir, "../../../.."),
    env: { ...process.env, OPENCORVUS_HOME: Global.Path.root },
    stdout: "pipe", stderr: "pipe", stdin: "ignore",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(client.stdout).text(), new Response(client.stderr).text(), client.exited,
  ])
  if (code !== 0) throw new Error(stderr)
  return JSON.parse(stdout.trim().split("\n").at(-1)!)
}

test("a live peer interrupt cancels the targeted input and rejects a stale input within the same prompt generation", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await createRightSidebarConversationSession("work")
    const sessionID = session.id
    const model = { providerID: "test", modelID: "peer" }
    const input = await Session.updateMessage({
      id: Identifier.ascending("message"), role: "user", author: "user", sessionID,
      agent: "work", model, time: { created: Date.now() },
    })
    const signal = SessionPromptState.start(sessionID, project.path)
    if (!signal) throw new Error("Expected a new prompt")
    const app = new Hono().route("/session", SessionRoutes())
    const release = retainNativeControlPeer(async (request) =>
      Instance.provide({ directory: project.path, fn: async () => app.fetch(request) }))
    try {
      SessionStatus.beginExecutionOccurrence(sessionID, input.id, signal)
      await SessionStatus.set(sessionID, { type: "streaming" }, { inputMessageID: input.id, promptGenerationOwner: signal })
      await Session.beginAssistantReply({
        id: Identifier.ascending("message"), role: "assistant", author: "work", sessionID,
        parentID: input.id, acceptedInputMessageIDs: [input.id], agent: "work", ...model,
        path: { cwd: project.path, root: project.path }, cost: 0, time: { created: Date.now() },
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      })
      const generation = SessionPromptOwner.current(sessionID)!.generation
      const retired = await app.request("/session/" + sessionID + "/abort", {
        method: "POST",
        headers: { "x-opencorvus-native-generation": generation, "x-opencorvus-interrupt-input": Identifier.ascending("message") },
      })
      expect(await retired.json()).toMatchObject({ error: [{ code: "NATIVE_CONTROL_UNAVAILABLE" }] })
      expect(SessionStatus.executionOccurrence(sessionID)).toMatchObject({ inputMessageID: input.id, status: { type: "streaming" } })
      const settled = Promise.withResolvers<void>()
      signal.addEventListener("abort", () => {
        void SessionPromptState.finish(sessionID, signal, project.path, signal.reason).then(() => settled.resolve(), settled.reject)
      }, { once: true })
      const result = await runClient(project.path, sessionID, "interrupt")
      expect(result).toEqual({ activity: "active", input: input.id, status: 200, body: true })
      await settled.promise
      expect(signal.reason).toMatchObject({ origin: { actor: "user", source: "session.abort", targetSessionID: sessionID } })
    } finally {
      release()
      await SessionPromptState.finish(sessionID, signal, project.path)
    }
  } })
}, 60_000)

test("a prompt owner in another Project cannot authorize even a matching browser ID", async () => {
  await using first = await memoryProject("peer-source")
  await using second = await memoryProject("peer-target")
  const session = await Instance.provide({ directory: first.path, fn: () => Session.create({ kind: "assistant" }) })
  const claim = SessionPromptOwner.acquire({ sessionID: session.id, projectID: session.projectID, directory: session.directory })
  if (!claim.acquired) throw new Error("Expected a fresh prompt owner")
  try {
    await Instance.provide({ directory: second.path, async fn() {
      const routes = BrowserRoutes()
      const local = await Session.create({ kind: "assistant" })
      getBrowserUseService().host.registerSessionOwnership("bs_shared", local.id, "session:" + local.id)
      for (const [method, path] of [["GET", "tabs"], ["GET", "stream"], ["POST", "takeover"]] as const) {
        const response = await routes.request("/bs_shared/" + path + "?sessionID=" + session.id, { method })
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ error: [{ code: "NATIVE_CONTROL_UNAVAILABLE" }] })
      }
      expect(await (await routes.request("/sessions")).json()).toEqual({
        sessions: [{ sessionId: "bs_shared", ownerSessionID: local.id, ownership: "agent" }],
      })
    } })
  } finally {
    SessionPromptOwner.release(claim.authority)
  }
}, 60_000)

test("the exact peer handles scoped ownership, isolation and stream cancellation through a shared listener", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Peer controls" })
    const scope = { sessionID: session.id, projectID: session.projectID, directory: session.directory }
    const acquired = SessionPromptOwner.acquire(scope)
    if (!acquired.acquired) throw new Error("Expected a fresh session owner")
    const host = getBrowserUseService().host
    host.registerSessionOwnership("bs_alpha", session.id, "session:" + session.id, { title: "排序" })
    host.registerSessionOwnership("bs_other", "other", "session:other")
    const operator = spyOn(host, "request").mockImplementation(async (owner, method, params = {}) => {
      if (method === "session" && params.action === "tabs") {
        expect([owner, params.session_id]).toEqual(["session:" + session.id, "bs_alpha"])
        return { tabs: [{ tab_id: "tab_docs" }] }
      }
      const page = { session_id: "bs_alpha", tab_id: "tab_docs", title: "文档", url: "http://localhost:5173/文档" }
      expect({ owner, session: params.session_id, tab: params.tab_id }).toEqual({
        owner: "session:" + session.id, session: page.session_id, tab: page.tab_id,
      })
      if (method === "devtools_snapshot") return {
        ...page, console: [], page_errors: [], network: [], perf: {
          ttfbMs: 10, domContentLoadedMs: 20, loadMs: 30, resourceCount: 1, transferBytes: 16, jsHeapUsedBytes: null,
        },
      }
      if (method === "inspect_element") {
        expect(params.selector).toBe("#标题")
        return { ...page, found: false }
      }
      if (method === "set_viewport") {
        expect(params.viewport).toEqual({ reset: true })
        return { ...page, viewport: { width: 1300, height: 815 } }
      }
      if (method === "devtools_clear") {
        expect(host.getOwnership("bs_alpha")?.ownership).toBe("agent")
        return { session_id: page.session_id, tab_id: page.tab_id, cleared: params.scope }
      }
      if (method === "operator_eval") {
        expect(params.expression).toBe('"' + "界".repeat(15_998) + '"')
        return { session_id: page.session_id, tab_id: page.tab_id, ok: true, valuePreview: "界", durationMs: 1 }
      }
      expect({ owner, method, params }).toEqual({
        owner: "session:" + session.id, method: "operator_input",
        params: {
          _networkGeneration: expect.any(Number),
          _networkPolicy: {
            allow_private_network: false, allowed_origins: [], blocked_origins: [],
            trusted_loopback_origins: ["http://localhost:5173"],
          },
          session_id: page.session_id, tab_id: page.tab_id, action: { kind: "navigate", url: page.url },
        },
      })
      return {
        session_id: "bs_alpha", tab_id: "tab_docs", title: "文档", url: "http://localhost:5173/文档",
        can_go_back: true, can_go_forward: false,
      }
    })
    const cancelled = Promise.withResolvers<void>()
    const image = {
      sessionId: "bs_alpha", tabId: "tab_docs", title: "文档", url: "http://localhost:5173/文档",
      mimeType: "image/jpeg", dataBase64: "/9j/2Q==", width: 1300, height: 815, timestamp: 42,
    } as const
    const screencast = spyOn(host, "subscribeScreencast").mockImplementation(async (id, owner, frame) => {
      expect(owner).toBe(session.id)
      expect(id).toBe(image.sessionId)
      frame(image)
      return async () => cancelled.resolve()
    })
    const routes = new Hono().route("/browser", BrowserRoutes()).route("/computer", ComputerRoutes())
    const dispatch = async (request: Request) => Instance.provide({ directory: project.path, fn: async () => {
      if (new URL(request.url).pathname === "/browser/bs_alpha/tabs/attach") {
        return Response.json({ method: request.method, owner: new URL(request.url).searchParams.get("sessionID"), body: await request.json() })
      }
      return routes.fetch(request)
    } })
    const release = retainNativeControlPeer(dispatch)
    const second = retainNativeControlPeer(dispatch)
    release()
    try {
      const invalid = await routes.request("/browser/bs_alpha/takeover?sessionID=wrong", { method: "POST" })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ error: [{ code: "invalid_format", path: ["sessionID"] }] })
      const reply = await runClient(project.path, session.id, "controls")
      expect(reply).toMatchObject({
        list: { sessions: [{ sessionId: "bs_alpha", title: "排序", ownership: "agent" }] },
        devtools: { tabId: "tab_docs", pageErrors: [], perf: { loadMs: 30 } },
        inspect: { tabId: "tab_docs", found: false }, cleared: { tabId: "tab_docs", cleared: "console" },
        evaluation: { tabId: "tab_docs", ok: true, valuePreview: "界", ownership: "human" },
        nativeViewport: { tabId: "tab_docs", viewport: { width: 1300, height: 815 } },
        attached: { method: "POST", owner: session.id, body: { browserTabId: 17 } },
        takeover: { sessionId: "bs_alpha", ownerSessionID: session.id, ownership: "human" },
        input: { sessionId: "bs_alpha", tabId: "tab_docs", title: "文档", ownership: "human", canGoBack: true },
        mismatch: [400, { data: { code: "BROWSER_SESSION_NOT_FOUND", message: "Browser session not found in this conversation." } }],
        computer: [400, { error: [{ code: "COMPUTER_SESSION_NOT_FOUND" }] }],
        frames: [
          { event: "ready", data: { sessionId: "bs_alpha", ownerSessionID: session.id, ownership: "human" } },
          { event: "frame", data: image },
        ],
        initial: { browser: true, computer: true },
        remoteChange: { browser: true, computer: false },
        localChange: { browser: false, computer: true },
      })
      await cancelled.promise
      expect(host.listAllSessions().map(item => [item.sessionId, item.ownership])).toEqual([
        ["bs_alpha", "human"], ["bs_other", "agent"],
      ])
      const retired = SessionPromptOwner.observeCurrent(reply.retiredSessionID)
      expect(retired?.observation).toBe("dead_or_reused")
      const replacement = SessionPromptOwner.acquire({ ...scope, sessionID: reply.retiredSessionID })
      if (!replacement.acquired) throw new Error("Expected the replacement process to acquire the session")
      try {
        host.registerSessionOwnership("bs_reopened", reply.retiredSessionID, "session:" + reply.retiredSessionID)
        const current = await routes.request("/browser/sessions?sessionID=" + reply.retiredSessionID)
        expect(await current.json()).toEqual({
          sessions: [{ sessionId: "bs_reopened", ownership: "agent", ownerSessionID: reply.retiredSessionID }],
        })
      } finally {
        SessionPromptOwner.release(replacement.authority)
      }
      const stale = await routes.request("/browser/sessions?sessionID=" + session.id, {
        headers: { "x-opencorvus-native-generation": "retired" },
      })
      expect(await stale.json()).toMatchObject({ error: [{ code: "NATIVE_CONTROL_UNAVAILABLE" }] })
    } finally {
      screencast.mockRestore()
      operator.mockRestore()
      second()
      SessionPromptOwner.release(acquired.authority)
    }
  } })
}, 60_000)
