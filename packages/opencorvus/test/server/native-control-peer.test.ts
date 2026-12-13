import { afterAll, expect, test } from "bun:test"
import { Hono } from "hono"
import path from "node:path"
import { getBrowserUseService } from "@/browser-use/service"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { retainNativeControlPeer } from "@/server/native-control-peer"
import { BrowserRoutes } from "@/server/routes/browser"
import { ComputerRoutes } from "@/server/routes/computer"
import { Session } from "@/session"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

test("the exact peer handles scoped ownership, isolation and stream cancellation through a shared listener", async () => {
  await using project = await memoryProject("native-control-owner")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Peer controls" })
    const scope = { sessionID: session.id, projectID: session.projectID, directory: session.directory }
    const acquired = SessionPromptOwner.acquire(scope)
    if (!acquired.acquired) throw new Error("Expected a fresh session owner")
    const host = getBrowserUseService().host
    host.registerSessionOwnership("bs_alpha", session.id, "session:" + session.id, { title: "排序" })
    host.registerSessionOwnership("bs_other", "other", "session:other")
    const cancelled = Promise.withResolvers<void>()
    const routes = new Hono().route("/browser", BrowserRoutes()).route("/computer", ComputerRoutes())
    const dispatch = (request: Request) => Instance.provide({ directory: project.path, fn: async () => {
      if (new URL(request.url).pathname === "/browser/bs_alpha/stream") {
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode("event: ready\ndata: first\n\n")) },
          cancel() { cancelled.resolve() },
        }), { headers: { "Content-Type": "text/event-stream" } })
      }
      return routes.fetch(request)
    } })
    const release = retainNativeControlPeer(dispatch)
    const second = retainNativeControlPeer(dispatch)
    release()
    try {
      const client = Bun.spawn([
        process.execPath, "--config=" + path.join(import.meta.dir, "../empty-bunfig.toml"),
        path.join(import.meta.dir, "../fixture/native-control-client.ts"), project.path, session.id,
      ], {
        cwd: path.resolve(import.meta.dir, "../../../.."),
        env: { ...process.env, OPENCORVUS_HOME: Global.Path.root },
        stdout: "pipe", stderr: "pipe", stdin: "ignore",
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(client.stdout).text(), new Response(client.stderr).text(), client.exited,
      ])
      if (code !== 0) throw new Error(stderr)
      const reply = JSON.parse(stdout.trim().split("\n").at(-1)!)
      expect(reply).toMatchObject({
        list: { sessions: [{ sessionId: "bs_alpha", title: "排序", ownership: "agent" }] },
        takeover: { sessionId: "bs_alpha", ownership: "human" },
        mismatch: [400, { data: { message: "Browser session not found in this conversation." } }],
        computer: [400, { error: [{ code: "COMPUTER_SESSION_NOT_FOUND" }] }],
        frame: "event: ready\ndata: first\n\n",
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
      second()
      SessionPromptOwner.release(acquired.authority)
    }
  } })
}, 60_000)
