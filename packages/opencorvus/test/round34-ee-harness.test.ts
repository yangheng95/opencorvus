import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { Bus } from "../src/bus"
import { Question } from "../src/question"
import { QuestionRoutes } from "../src/server/routes/question"
import { FileRoutes } from "../src/server/routes/file"
import { serverErrorResponse } from "../src/server/error-handler"
import { Instance } from "../src/project/instance"
import { Vcs } from "../src/project/vcs"
import { Session } from "../src/session"
import { SessionEventLog } from "../src/session/event-log"
import { BrowserUseService } from "../src/browser-use/service"
import { BrowserRuntimeHost } from "../src/browser-use/runtime-host"
import { BrowserObserveParamsSchema } from "../src/browser-use/protocol"
import { ProcessSupervisor } from "../src/shell/process-supervisor"
import { hostGit } from "../src/util/git"
import { withTimeout } from "../src/util/await-with-timeout"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("EE-01 both first-access orders commit an exact abandonment and replay both decisions after disposal", async () => {
  await using a = await memoryDirectory()
  await using b = await memoryDirectory()
  const app = new Hono().onError(serverErrorResponse).route("/question", QuestionRoutes())
  for (const first of [a, b]) {
    const owners = await Promise.all([a, b].map(({ path: directory }) => Instance.provide({
      directory,
      fn: async () => {
        if (directory === first.path) Bus.subscriptionStats()
        await Question.list()
        const session = await Session.create({ kind: "assistant", title: "Open question" })
        const asked = Promise.withResolvers<Question.Request>()
        const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => asked.resolve(properties))
        void Question.ask({
          sessionID: session.id,
          expireOnDeadline: false,
          questions: [{ header: "Owner", question: "Continue?", options: [] }],
        }).catch(asked.reject)
        const request = await withTimeout(asked.promise, 10_000, "question acceptance")
        stop()
        expect(await Question.list()).toEqual([request])
        return { directory, projectID: Instance.project.id, sessionID: session.id, requestID: request.id }
      },
    })))
    await Instance.disposeAll()
    for (const owner of owners) {
      await Instance.provide({
        directory: owner.directory,
        fn: async () => {
          const { requestID, sessionID } = owner
          const { terminal } = Question.publicationFacts(owner)
          expect(terminal).toMatchObject({
            type: "question.abandoned",
            occurrenceID: `bus-occurrence:question-terminal:${requestID}`,
            properties: { sessionID, requestID, origin: "infrastructure", timeResolved: expect.any(Number) },
          })
          for (const decision of ["reply", "reject"]) {
            const response = await app.request(`/question/${requestID}/${decision}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(decision === "reply" ? { answers: [["continue"]] } : {}),
            })
            expect([response.status, await response.json()]).toMatchObject([410, {
              name: "QuestionRequestAbandonedError",
              data: { requestID, origin: "infrastructure", timeResolved: terminal!.properties.timeResolved },
            }])
          }
        },
      })
    }
    await Instance.disposeAll()
  }
}, 120_000)

test("EE-03 compares replacements to HEAD and the branch tree while preserving the two index views", async () => {
  await using repo = await memoryDirectory()
  const cwd = repo.path
  async function git(args: string[], data?: string) {
    async function* input() { yield Buffer.from(data!) }
    const result = await hostGit(args, { cwd, input: data ? input() : undefined })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  }
  const file = "资料 [1].txt"
  const files = [file, "same.txt", "binary.dat"]
  await git(["init", "-b", "main"])
  const entry = (name: string, text: string) => `M 100644 inline ${name}\ndata ${Buffer.byteLength(text)}\n${text}\n`
  const commit = "commit refs/heads/main\ncommitter Test <test@example.invalid> 1700000000 +0000\ndata 4\nseed\n"
  await git(["fast-import", "--quiet"],
    commit + entry(file, "base\nextra\n") + entry("same.txt", "same\n") + entry("binary.dat", "\0abc") +
    "\n" + commit + entry(file, "b\n") + "\ndone\n")
  await git(["update-ref", "refs/remotes/origin/main", "HEAD^"])
  await git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"])
  await git(["read-tree", "HEAD"])
  await git(["update-index", "--force-remove", "--", ...files])
  await fs.writeFile(path.join(cwd, file), "replacement\nline two\n")
  await fs.writeFile(path.join(cwd, "same.txt"), "same\n")
  await fs.writeFile(path.join(cwd, "binary.dat"), "\0xyz")
  const index = path.join(cwd, ".git", "index")
  const before = await fs.readFile(index)
  await Instance.provide({
    directory: cwd,
    fn: async () => {
      for (const mode of ["git", "branch"] as const) {
        const diff = await Vcs.diff(mode, { context: 0 })
        const deletions = mode === "git" ? 1 : 2
        const hunk = mode === "git" ? "@@ -1 +1,2 @@\n-b" : "@@ -1,2 +1,2 @@\n-base\n-extra"
        expect(diff).toHaveLength(2)
        expect(diff.find(row => row.file === file)).toMatchObject({
          status: "modified", additions: 2, deletions, patch: expect.stringContaining(hunk + "\n+replacement\n+line two\n"),
        })
        expect(diff.find(row => row.file === "binary.dat")).toEqual({
          file: "binary.dat", status: "modified", additions: 0, deletions: 0,
        })
      }
      const status = await new Hono().onError(serverErrorResponse).route("/", FileRoutes()).request("/file/status")
      expect(status.status).toBe(200)
      expect(await status.json()).toContainEqual({ path: file, status: "modified", added: 2, removed: 1 })
      const staged = await Vcs.diff("staged", { context: 0 })
      const unstaged = await Vcs.diff("unstaged", { context: 0 })
      expect(staged.find(row => row.file === file)).toMatchObject({ status: "deleted", additions: 0, deletions: 1 })
      expect(unstaged.find(row => row.file === file)).toMatchObject({ status: "added", additions: 2, deletions: 0 })
      expect(await fs.readFile(index)).toEqual(before)
    },
  })
}, 180_000)

async function browserRuntime() {
  const service = new BrowserUseService()
  const owner = (await Session.create({ kind: "assistant", title: "Browser handoff" })).id
  const waits = new Map<string, ReturnType<typeof pause>>()
  function pause(route: string) {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const wait = { entered, resume }
    waits.set(route, wait)
    return wait
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      const wait = waits.get(route)
      if (wait) {
        wait.entered.resolve()
        await wait.resume.promise
      }
      return new Response(`<title>${route}</title>`, { headers: { "content-type": "text/html" } })
    },
  })
  const url = (route: string) => new URL(route, server.url).href
  const open = (route: string) => service.operatorOpen(owner, {
    mode: "isolated", headless: false, url: url(route), ownership: "agent",
  })
  return {
    owner, service, open, pause, url,
    async [Symbol.asyncDispose]() {
      for (const wait of waits.values()) wait.resume.resolve()
      try {
        await service.host.dispose()
      } finally {
        await server.stop(true)
      }
    },
  }
}

test("EE-02/04/05 human work settles before shared return, takeover preserves or supersedes the right period", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await using runtime = await browserRuntime()
      const { service, owner, open, pause, url } = runtime
      const { host } = service
      const profiles = async () => (await fs.readdir(process.env.TEMP!))
        .filter(name => name.startsWith("playwright_chromiumdev_profile-") || name.startsWith("playwright-artifacts-")).sort()
      const initial = await profiles()
      const { sessionId: id, tabId } = await open("/main")
      const worker = host["child"]!
      expect((await profiles()).length).toBeGreaterThan(initial.length)
      const human = await service.takeover(id, owner)
      const work = pause("/work")
      const evaluation = service.operatorEval(id, { expression: 'fetch("/work").then(() => "completed")' }, owner)
      await withTimeout(work.entered.promise, 8_000, "human operation admission")
      expect(await service.takeover(id, owner)).toMatchObject({ ownership: human.ownership, sessionId: id })
      work.resume.resolve()
      expect(await evaluation).toMatchObject({ ok: true, valuePreview: "completed", ownership: "human" })

      const held = pause("/held")
      const previous = host.bindSession(id, owner, false)
      const operation = service.operatorEval(id, {
        expression: 'fetch("/held").then(() => history.pushState(null, "", "#settled"))',
      }, owner).catch(error => error)
      await withTimeout(held.entered.promise, 8_000, "return operation admission")
      const first = service.returnControl(id, owner)
      const second = service.returnControl(id, owner)
      expect(previous.reason).toMatchObject({ code: "BROWSER_REQUEST_CANCELLED" })
      expect(() => host.bindSession(id, owner, false)).toThrow(expect.objectContaining({ code: "BROWSER_HUMAN_TAKEOVER" }))
      await host.request("handoff", "ping")
      held.resume.resolve()
      const returned = { ownership: "agent", url: url("/main#settled"), freshObservationRequired: true }
      expect(await Promise.all([first, second])).toMatchObject([returned, returned])
      expect(await operation).toMatchObject({ code: "BROWSER_REQUEST_CANCELLED" })
      const events = SessionEventLog.list(owner, { kinds: ["session_control"] })
        .map(row => row.payload).filter(payload => payload.browserSessionId === id)
      expect(events).toMatchObject([
        { control: "browser_ownership_changed", ownership: "human" },
        { control: "browser_ownership_changed", ownership: "agent" },
      ])
      const snapshot = await service.observe(owner, BrowserObserveParamsSchema.parse({ session_id: id, mode: "snapshot" }))
      expect(JSON.parse(snapshot.output.split("\n\n")[0])).toMatchObject({ url: returned.url, snapshot_id: expect.any(String) })

      const active = await service.operatorNewTab(id, { url: url("/next") }, owner)
      const background = pause("/background")
      const pending = service.operatorEval(id, {
        tabId, expression: 'fetch("/background").then(() => history.pushState(null, "", "#background"))',
      }, owner).catch(error => error)
      await withTimeout(background.entered.promise, 8_000, "background operation admission")
      const superseded = service.returnControl(id, owner).catch(error => error)
      await host.request("handoff", "ping")
      expect(await service.takeover(id, owner)).toMatchObject({ ownership: "human" })
      expect(await withTimeout(superseded, 3_000, "superseding takeover")).toMatchObject({ code: "BROWSER_HUMAN_TAKEOVER" })
      const retry = service.returnControl(id, owner)
      background.resume.resolve()
      expect(await retry).toMatchObject({ ownership: "agent", url: url("/next") })
      expect(await pending).toMatchObject({ code: "BROWSER_REQUEST_CANCELLED" })
      expect(await service.operatorTabs(id, owner)).toMatchObject({
        tabId: active.tabId, tabs: [{ tabId, url: url("/main#background") }, { tabId: active.tabId, active: true }],
      })

      const closed = Promise.withResolvers<void>()
      await host.subscribeScreencast(id, owner, () => {}, closed.resolve)
      const disposal = host.dispose()
      expect(host.dispose()).toBe(disposal)
      await disposal
      await withTimeout(closed.promise, 3_000, "stream closure")
      await worker.outputSettled
      await worker.settled
      expect(await worker.exited).toBe(0)
      expect(await profiles()).toEqual(initial)
    },
  })
}, 120_000)

test("EE-04 a supervised worker that ignores input closure is retired and reports incomplete cleanup", async () => {
  const host = new BrowserRuntimeHost()
  const worker = await ProcessSupervisor.spawnHostCommand({
    executable: process.execPath,
    args: ["-e", "process.stdin.resume(); setInterval(() => {}, 1000)"],
    stdin: "pipe",
    owner: "browser-runtime-host",
  })
  host["child"] = worker
  try {
    await expect(host.dispose()).rejects.toThrow("Browser worker did not exit cooperatively")
    await worker.settled
    expect(await worker.exited).toBeGreaterThan(0)
  } finally {
    await ProcessSupervisor.disposeAndWaitForExit(worker, "test worker")
  }
}, 30_000)

test("EE-06/07 concurrent creates keep their selected identities and previews preserve indexed and collection values", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await using runtime = await browserRuntime()
      const { service, owner, open, pause, url } = runtime
      const { sessionId: id, tabId } = await open("/start")
      const peer = await open("/peer")
      const slow = pause("/slow")
      const create = (route: string) => service.operatorNewTab(id, { url: url(route) }, owner)
      const first = create("/slow")
      await withTimeout(slow.entered.promise, 10_000, "first navigation")
      const { ownerKey } = service.host.operatorSession(id, owner)
      const abort = new AbortController()
      const queued = service.host.request(ownerKey, "session", {
        action: "select", session_id: id, tab_id: tabId,
      }, abort.signal).catch(error => error)
      await service.host.request(ownerKey, "ping")
      abort.abort()
      const cancelled = await withTimeout(queued, 5_000, "queued selection cancellation")
      const second = create("/fast")
      const independent = await service.operatorNewTab(peer.sessionId, { url: url("/independent") }, owner)
      expect(independent.tabs.find(tab => tab.active)).toMatchObject({ tabId: independent.tabId, url: url("/independent") })
      slow.resume.resolve()
      const pair = await Promise.all([first, second])
      expect(cancelled).toMatchObject({ code: "BROWSER_REQUEST_CANCELLED" })
      for (const [index, receipt] of pair.entries()) {
        expect(receipt.tabs.filter(tab => tab.active)).toEqual([
          { tabId: receipt.tabId, url: url(index ? "/fast" : "/slow"), title: index ? "/fast" : "/slow", active: true },
        ])
      }
      expect(new Set([tabId, ...pair.map(row => row.tabId)]).size).toBe(3)
      expect((await service.operatorTabs(id, owner)).tabs.map(tab => tab.tabId)).toEqual([tabId, ...pair.map(row => row.tabId)])
      for (const receipt of pair) await service.operatorCloseTab(id, receipt.tabId, owner)
      const same = await Promise.all([create("/same"), create("/same")])
      expect(new Set(same.map(row => row.tabId)).size).toBe(2)
      for (const row of same) expect(row.tabs.find(tab => tab.active)).toMatchObject({ tabId: row.tabId, url: url("/same") })
      expect(await service.operatorSelectTab(id, tabId, owner)).toMatchObject({ tabId })

      const evaluate = (expression: string) => service.operatorEval(id, { expression }, owner)
      const preview = await evaluate(`({
        sparse: [,,42], dense: [42], trailing: [42,,], named: Object.assign([1], { extra: 2 }),
        accessor: Object.defineProperty([], 0, { get() { throw Error("getter") } }),
        map: new Map([["EE",42]]), set: new Set([1,2])
      })`)
      expect(preview).toMatchObject({ ok: true, valuePreview: JSON.stringify({
        sparse: ["<empty>", "<empty>", 42], dense: [42], trailing: [42, "<empty>"], named: [1],
        accessor: ["[Accessor]"], map: { Map: [["EE", 42]] }, set: { Set: [1, 2] },
      }) })
      const large = await evaluate("new Array(4294967295)")
      expect(large).toMatchObject({ ok: true, valuePreview: JSON.stringify([...Array(100).fill("<empty>"), "…"]) })
      const bounded = await evaluate("new Set(Array.from({ length: 101 }, (_, i) => i))")
      expect(bounded).toMatchObject({ ok: true, valuePreview: JSON.stringify({ Set: [...Array(100).keys(), "…"] }) })
      expect(await evaluate('const m = new Map(); m.set("self", m); m')).toMatchObject({
        ok: true, valuePreview: '{"Map":[["self","[Circular]"]]}',
      })
      expect(await evaluate('throw new Error("no input")')).toMatchObject({ ok: false, error: "Error: no input" })
      expect(await service.operatorClose(id, owner)).toEqual({ sessionId: id, closed: true })
      expect(await service.operatorClose(peer.sessionId, owner)).toEqual({ sessionId: peer.sessionId, closed: true })
    },
  })
}, 120_000)
