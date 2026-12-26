import { Config } from "@/config/config"
import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { Readable } from "node:stream"
import z from "zod"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { Instance } from "@/project/instance"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { AutomationService } from "@/scheduler/automation-service"
import { AutomationFireFrontierTable, AutomationRunReceiptTable } from "@/scheduler/automation.sql"
import { executeDueFire } from "@/scheduler/automation/poll"
import { Database, eq } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { listMissionTaskPage } from "@/engine/store"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Worktree } from "@/worktree"
import * as registry from "@/worktree/registry"
import { removeDirectoryWithinDeadline } from "@/worktree/removal"
import { runStartScript } from "@/worktree/startup"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Process } from "@/util/process"
import { fileMutations } from "@/tool/file-mutations"
import { wakePanelWork } from "@/tool/panel/handoff"
import { panelLeafActionSchemaForAgent } from "@/panel/capability"
import { SessionWake } from "@/session/wake"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { acquireAttachedContext, releaseOwnedBrowserResources } from "@/browser-use/execution"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserUseService } from "@/browser-use/service"
import { NativeCuaComputerBackend } from "@/computer-use/backend"
import { ComputerUseService } from "@/computer-use/service"
import { bindSurfaceTools } from "@/tool/execution-surface"
import { WebFetchTool } from "@/tool/webfetch"
import { RunScriptTool } from "@/tool/run-script"
import { urlSource } from "@/tool/source"
import { Tool } from "@/tool/tool"
import { searchPage } from "@/tool/search-page"
import { Truncate } from "@/tool/truncation"
import { collectFileFrames } from "@/execution-capsule/file-broker"
import { readTextFilePage } from "@/tool/text-file"
import { createContentRevisionHasher, contentRevision } from "@/file/content-revision"
import { AttachmentStore } from "@/storage/attachment-store"
import { ScheduleToolParameters } from "@/tool/schedule"

afterEach(resetMemoryDatabase)

async function workspace(fn: () => Promise<void>) {
  await using root = await memoryDirectory()
  await Instance.provide({ directory: root.path, fn })
}

test("P1-01 rollback identifies changed bytes, same-byte replacements and occupied deleted paths", async () => {
  await using root = await memoryDirectory()
  const [a, b, c] = ["created", "updated", "deleted"].map((name) => path.join(root.path, name))
  const journal = fileMutations(fs, {
    sessionID: "ses_test",
    messageID: "msg_test",
    abort: new AbortController().signal,
  })
  await fs.writeFile(b, "before")
  await fs.writeFile(c, "deleted")
  await journal.create(a, Buffer.from("created"))
  await journal.update(b, await journal.observe(b), Buffer.from("after"))
  await journal.remove(c, await journal.observe(c))
  await fs.writeFile(a, "new user bytes")
  await fs.rename(b, b + ".previous")
  await fs.writeFile(b, "after")
  await fs.writeFile(c, "new content")
  const failure = await journal.rollback(new Error("later mutation failed")).catch((error) => error)
  expect(failure.receipt.conflicts.map((f: { path: string }) => f.path)).toEqual([c, b, a])
  expect(await Promise.all([a, b, c].map((file) => fs.readFile(file, "utf8")))).toEqual([
    "new user bytes",
    "after",
    "new content",
  ])
  const prior = await journal.observe(c)
  await fs.writeFile(c, "intervening write")
  await expect(journal.remove(c, prior)).rejects.toMatchObject({ name: "FileWriteConflictError", data: { path: c } })
  expect(await fs.readFile(c, "utf8")).toBe("intervening write")
})

test(
  "P1-01 journal restores its own updates and removals in reverse order",
  () =>
    workspace(async () => {
      const first = path.join(Instance.directory, "first")
      const second = path.join(Instance.directory, "second")
      const journal = fileMutations(fs, {
        sessionID: Identifier.ascending("session"),
        messageID: Identifier.ascending("message"),
        abort: new AbortController().signal,
      })
      await fs.writeFile(first, "original")
      await fs.writeFile(second, "restore")
      await journal.update(first, await journal.observe(first), Buffer.from("changed"))
      await journal.remove(second, await journal.observe(second))
      const failure = new Error("late failure")
      await expect(journal.rollback(failure)).rejects.toBe(failure)
      expect(await Promise.all([first, second].map((file) => fs.readFile(file, "utf8")))).toEqual([
        "original",
        "restore",
      ])
    }),
  30000,
)

test(
  "P1-02 a fresh registration conflict permits a successor, a resumed conflict preserves its generation",
  () =>
    workspace(async () => {
      const directory = path.join(Worktree.worktreesRoot(Instance.worktree), "owned")
      await fs.mkdir(directory, { recursive: true })
      const plan = Worktree.ManagedRemovalPlan.parse({
        version: 3,
        projectID: Instance.project.id,
        projectGeneration: Instance.projectGeneration,
        primaryDirectory: Instance.worktree,
        ...(await ProjectDirectoryAdmission.observeDirectory(directory)),
        authority: { kind: "public", releaseSandboxOwnership: false },
        registration: { directory, branch: "planned", targetCommit: "1".repeat(40) },
        sandboxAuthority: null,
        matchedSandboxes: [],
      })
      using _list = spyOn(registry, "readRegistry").mockResolvedValue([{ path: directory, branch: "refs/heads/new" }])
      let operationID = ""
      using _after = ProjectDirectoryAdmission.TestHooks.installAfterDurableAcquire((token) => {
        operationID = token.operationID
      })
      expect(await Worktree.removeManagedProjectWorktreeDirectory({ directory, plan })).toMatchObject({
        proof: "owned",
      })
      const next = await ProjectDirectoryAdmission.acquire({ directory, kind: "reclamation", operationID })
      expect(next).toMatchObject({ outcome: "acquired", resumed: false })
      if (next.outcome !== "acquired") throw new Error("expected successor")
      await Worktree.removeManagedProjectWorktreeDirectory({ directory })
      expect(await ProjectDirectoryAdmission.activeExactOperation(directory, "reclamation")).toEqual({
        operationID,
        generation: next.token.generation,
      })
      ProjectDirectoryAdmission.settle(next.token, () => undefined)
    }),
  30000,
)

const recurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"
const rule = () =>
  AutomationService.create({ name: "wave30", target: { scope: "global" }, recurrence, prompt: "check" })

test("P1-03 expired fifth claim makes the Fire terminal and advances its exact frontier", async () => {
  const job = await rule()
  let now = job.nextRun!
  using _clock = spyOn(Date, "now").mockImplementation(() => now)
  let fireID = ""
  for (let index = 1; index <= 5; index++) {
    const claim = AutomationService.TestHooks.claim(job.id, "attempt" + index, now)!
    expect(claim.attempt_ordinal).toBe(index)
    fireID = claim.pending_fire_id!
    if (index === 1) {
      using _after = AutomationService.TestHooks.installAfterRunReservation(() => {
        throw new Error("lost after member reservation")
      })
      await expect(
        AutomationService.TestHooks.executeClaimedOccurrence({ job: claim, owner: "attempt1", now }),
      ).rejects.toThrow("lost after member reservation")
    }
    now = claim.lease_until + 1
  }
  AutomationService.TestHooks.claim(job.id, "reconcile", now)
  const settledFire = AutomationService.listFireHistory(job.id).find((f) => f.fireId === fireID)
  expect(settledFire).toMatchObject({
    state: "failed",
    attemptCount: 5,
  })
  expect(settledFire?.runs).toMatchObject([{ outcome: "failed" }])
  expect(AutomationService.listRuns(job.id)).toMatchObject([{ outcome: "failed" }])
  const frontier = Database.use((db) =>
    db.select().from(AutomationFireFrontierTable).where(eq(AutomationFireFrontierTable.definition_id, job.id)).get(),
  )
  expect(frontier?.available_at).toBe(job.nextRun! + 86400000)
}, 30000)

test("P1-04 due execution surfaces both execution and persistence errors", async () => {
  const job = await rule()
  const fire = AutomationService.listFireHistory(job.id)[0]!
  using _clock = spyOn(Date, "now").mockReturnValue(job.nextRun! + 1)
  const execution = new Error("reservation interrupted")
  const persistence = new Error("receipt write interrupted")
  using _before = AutomationService.TestHooks.installBeforeRunReservation(() => {
    throw execution
  })
  using _fail = AutomationService.TestHooks.installFailurePersistenceHook(() => {
    throw persistence
  })
  const rejected = await executeDueFire(job.id, fire.fireId).catch((e) => e)
  expect(rejected).toBeInstanceOf(AggregateError)
  expect(rejected.errors).toEqual([execution, persistence])
}, 30000)

test("P1-05 startup is supervised by the execution signal within its lease", async () => {
  await using temp = await memoryDirectory()
  const owner = new AbortController()
  const reason = new Error("owner withdrawn")
  using _process = spyOn(Process, "runHost").mockImplementation(async (_cmd, options) => {
    expect(options).toMatchObject({ timeoutMs: 120000, maxOutputBytes: 1048576 })
    owner.abort(reason)
    options!.abort!.throwIfAborted()
    throw new Error("expected execution cancellation")
  })
  await expect(
    ProjectGitLock.withLease({ projectID: "wave30", primaryWorktreeDir: temp.path }, () =>
      runStartScript(temp.path, "startup", "project", owner.signal),
    ),
  ).rejects.toBe(reason)
})

test("P1-06 initial and recovered Work await the same activation identity", async () => {
  const messages: string[] = []
  const failure = new Error("activation rejected")
  using _wake = spyOn(SessionWake, "wakeWithReceipt").mockImplementation(async (input) => {
    messages.push(input.messageID!)
    return {
      sessionID: input.sessionID!,
      messageID: input.messageID!,
      activation: Promise.reject(failure),
      completion: Promise.resolve({ ok: true as const }),
    }
  })
  for (let i = 0; i < 2; i++)
    await expect(
      wakePanelWork({
        callerSession: { id: "origin" } as Session.Info,
        creation: { target_id: "work", caller_user_message_id: "user", tool_part_id: "origin-part" } as never,
        files: [],
        author: "test",
        prompt: "do work",
      }),
    ).rejects.toBe(failure)
  expect(messages).toEqual([expect.any(String), messages[0]])
})

test("P1-07 a borrowed context retains its browser and releases the client's transport", async () => {
  const states = { context: "open", browser: "open", transport: "connected" }
  const context = {
    async close() {
      states.context = "closed"
    },
  }
  const browser = {
    contexts: () => [context],
    async newContext() {
      return context
    },
    async close() {
      states.browser = "closed"
    },
  }
  const acquired = await acquireAttachedContext(browser, { width: 800, height: 600 })
  await releaseOwnedBrowserResources({
    ...acquired,
    browser,
    async disposeTransport() {
      states.transport = "released"
    },
  })
  expect(states).toEqual({ context: "open", browser: "open", transport: "released" })
})

test("P1-08 metadata failure compensates startup, destroy retains a failed native end for retry", async () => {
  const backend = new NativeCuaComputerBackend()
  const ended: string[] = []
  let phase = 0
  Object.assign(backend, {
    driverPromise: Promise.resolve({
      driver: {
        async setAgentCursorEnabled({ enabled }: { enabled: boolean }) {
          return { isError: false, text: String(enabled) }
        },
        async startSession({ session }: { session: string }) {
          return { active: true, revived: false, state: { session } }
        },
        async metadata() {
          if (!phase++) throw new Error("metadata unavailable")
          return { driverVersion: "test" }
        },
        async endSession({ session }: { session: string }) {
          ended.push(session)
          if (ended.length === 2) throw new Error("driver busy")
        },
      },
    }),
  })
  await expect(
    backend.startSession({ sessionId: "partial", agentCursor: false }),
  ).rejects.toThrow("metadata unavailable")
  const service = new ComputerUseService(backend)
  const options = { config: Config.Info.parse({}) }
  const attached = await service.session("owner", { action: "attach", agent_cursor: false }, options)
  const session_id = JSON.parse(attached.output).sessionId
  await expect(service.session("owner", { action: "destroy", session_id }, options)).rejects.toThrow("driver busy")
  const result = await service.session("owner", { action: "destroy", session_id }, options)
  expect(JSON.parse(result.output)).toEqual({ session_id, destroyed: true })
  expect(ended).toEqual(["partial", session_id, session_id])
})

test("P1-09 exhausted physical cleanup returns the typed removal receipt", async () => {
  const busy = Object.assign(new Error("file in use"), { code: "EBUSY" })
  await expect(
    removeDirectoryWithinDeadline(
      async () => {
        throw busy
      },
      new AbortController().signal,
      1,
    ),
  ).rejects.toMatchObject({ data: { message: expect.stringContaining("file in use") } })
})

test("P2-01 webfetch describes text, image and extracted attachments within the tool prompt budget", async () => {
  const { description } = await WebFetchTool.init()
  expect(description.length).toBeLessThan(500)
  for (const fact of [
    "markdown",
    "5 MiB",
    "120s",
    "50 KiB",
    "4 KiB",
    "SVG",
    "image/vnd.fastbidsheet",
    "attachment:webfetch-embedded-N",
  ])
    expect(description).toContain(fact)
})

test(
  "P2-03 and P2-12 a real script worker retains text citations in invocation order",
  () =>
    workspace(async () => {
      const session = await Session.create({ kind: "assistant", title: "ordered sources" })
      const surface = Tool.executionSurface(["run_script", "lookup"], [])
      bindSurfaceTools(surface, [
        {
          name: "lookup",
          source: "extension",
          readonly: true,
          async invoke(input) {
            const n = (input as { n: number }).n
            if (n === 1) await Bun.sleep(20)
            return {
              title: "text",
              output: "result",
              metadata: {},
              sources: [urlSource({ url: "https://example.org/" + n })],
            }
          },
        },
      ])
      const result = await (
        await RunScriptTool.init()
      ).execute(
        { code: "return Promise.all([tools.lookup({n:1}),tools.lookup({n:2})])" },
        {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          messages: [],
          metadata: async () => {},
          abort: new AbortController().signal,
          executionSurface: surface,
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          }),
        },
      )
      expect(result.sources).toMatchObject([{ url: "https://example.org/1" }, { url: "https://example.org/2" }])
    }),
  30000,
)

test("P2-04 collection continuation and encoded preview limits are independent", async () => {
  const page = searchPage("matches", 0, 100, 100)
  const producer = Tool.define("search_page", {
    description: "search",
    parameters: z.object({}),
    async execute() {
      return { title: "matches", output: ("界".repeat(201) + "\n").repeat(100), metadata: { hasMore: page.hasMore } }
    },
  })
  const result = await (
    await producer.init()
  ).execute({}, {
    abort: new AbortController().signal,
    executionSurface: Tool.executionSurface([], []),
  } as Tool.Context)
  expect(result.metadata).toMatchObject({ truncated: true, hasMore: false })
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(Truncate.MAX_BYTES)
  expect(searchPage("files", 0, 10, 18)).toMatchObject({ hasMore: true, notice: expect.stringContaining("offset=10") })
})

test("P2-05 broker frames bound a long line while verifying the full file revision", async () => {
  const bytes = Buffer.from("first\r\n" + "界".repeat(90000) + "\nlast")
  const hash = createContentRevisionHasher("identity")
  async function* frames() {
    for (let start = 0; start < bytes.length; start += 4096) {
      const frame = bytes.subarray(start, start + 4096).toString("base64") + "\n"
      yield frame.slice(0, 18)
      yield frame.slice(18)
    }
    yield '{"ok":true}'
  }
  const page = await readTextFilePage("input.txt", {
    offset: 2,
    column: 80000,
    limit: 1,
    onBytes: (chunk) => hash.update(chunk),
    async stream(consume) {
      expect(await collectFileFrames(Readable.from(frames()), consume)).toBe('{"ok":true}')
    },
  })
  expect(page).toMatchObject({ raw: ["界".repeat(2000)], lineContinues: true, totalLines: 3, nextColumn: 82000 })
  expect(hash.digest()).toBe(contentRevision("identity", bytes))
})

test("P2-06 attachment storage receives the caller cancellation signal", async () => {
  const owner = new AbortController()
  const reason = new Error("cancel attachment")
  using _write = spyOn(AttachmentStore, "write").mockImplementation(async (_id, _bytes, _mime, _name, signal) => {
    expect(signal).toBe(owner.signal)
    owner.abort(reason)
    signal!.throwIfAborted()
    throw new Error("expected aborted write")
  })
  const producer = Tool.define("inline", {
    description: "attachment",
    parameters: z.object({}),
    async execute() {
      return {
        title: "data",
        metadata: {},
        output: "data:text/plain;base64," + Buffer.alloc(4096, 65).toString("base64"),
      }
    },
  })
  await expect(
    (await producer.init()).execute({}, { abort: owner.signal, extra: { projectID: "test" } } as Tool.Context),
  ).rejects.toBe(reason)
})

test(
  "P2-07 Mission listing advances by task identity with lightweight activity projections",
  () =>
    workspace(async () => {
      const scope = { projectID: Instance.project.id, missionID: "mission", sessionID: "owner" }
      const args = panelLeafActionSchemaForAgent("query_task", "mission").parse({ limit: 2 })
      expect(args).toEqual({ limit: 2 })
      Database.use((db) =>
        db
          .insert(EngineTaskTable)
          .values(
            ["c", "b", "a"].map((id) => ({
              id,
              project_id: scope.projectID,
              product_pillar: "work" as const,
              source: "mission",
              title: id,
              request: "request",
              time_created: 10,
              metadata: { actor: "mission", mission: { id: scope.missionID, session_id: scope.sessionID } },
            })),
          )
          .run(),
      )
      const page = listMissionTaskPage({ ...scope, limit: 2 })
      expect(page.tasks.map((row) => row.taskID)).toEqual(["c", "b"])
      expect(listMissionTaskPage({ ...scope, limit: 2, cursor: page.nextCursor }).tasks).toMatchObject([
        { taskID: "a", title: "a", status: expect.any(String) },
      ])
    }),
  30000,
)

test("P2-08 registry failure stays distinct from confirmed absence", async () => {
  await using temp = await memoryDirectory()
  using _read = spyOn(registry, "readRegistry")
    .mockRejectedValueOnce(new Worktree.RemoveFailedError({ message: "registry unavailable" }))
    .mockResolvedValueOnce([])
  await expect(Worktree.isValid(temp.path, temp.path)).rejects.toMatchObject({
    data: { message: "registry unavailable" },
  })
  expect(await Worktree.isValid(temp.path, temp.path)).toEqual({
    valid: false,
    reason: "directory not registered in 'git worktree list'",
  })
})

test("P2-09 tool and scheduler validate exact execution scope", async () => {
  for (const scope of ["session", "global"] as const) {
    const issue = AutomationService.executionModeIssue({ scope, executionMode: "worktree" })
    const parsed = ScheduleToolParameters.safeParse({
      action: "create",
      name: "job",
      prompt: "inspect",
      recurrence,
      scope,
      executionMode: "worktree",
    })
    if (parsed.success) throw new Error("expected scope issue")
    expect(parsed.error.issues).toContainEqual(expect.objectContaining(issue!))
    await expect(
      AutomationService.create({
        name: "job",
        prompt: "inspect",
        recurrence,
        target: scope === "global" ? { scope } : { scope, sessionId: "session" },
        executionMode: "worktree",
      }),
    ).rejects.toMatchObject({ issues: [issue] })
  }
})

test("P2-10 tied manual fires and their member receipts page in stable order", async () => {
  const job = await rule()
  const now = Date.now()
  using _clock = spyOn(Date, "now").mockReturnValue(now)
  using _fail = AutomationService.TestHooks.installAfterRunReservation(() => {
    throw new Error("injected after reservation")
  })
  for (let i = 0; i < 2; i++) {
    const owner = "manual" + i
    const claimed = AutomationService.TestHooks.claim(job.id, owner, now, true, "fire" + i)!
    await expect(
      AutomationService.TestHooks.executeWithRuntimeSettlement({ ...claimed, failure_count: 4 }, owner, now),
    ).rejects.toThrow("injected after reservation")
  }
  const first = AutomationService.listRuns(job.id, { limit: 1 })[0]!
  const second = AutomationService.listRuns(job.id, { limit: 1, cursor: first.id })[0]!
  expect([first.id, second.id]).toEqual(
    AutomationService.completeHistory(job.id, AutomationService.listRuns, (run) => run.id).map((row) => row.id),
  )
  const fires = AutomationService.listFireHistory(job.id, { limit: 1 })
  const history = AutomationService.listFireHistory(job.id, { cursor: fires[0]!.fireId, limit: 2 })
  expect(history.map((f) => [f.fireId, f.runs[0]!.outcome])).toEqual([
    ["fire1", "failed"],
    ["fire0", "failed"],
  ])
  expect(Database.use((db) => db.select().from(AutomationRunReceiptTable).all()).map((r) => r.outcome)).toEqual([
    "failed",
    "failed",
  ])
}, 30000)

test("P2-11 a late open is closed on the original worker and owner", async () => {
  const host = new BrowserRuntimeHost()
  const service = new BrowserUseService(host)
  type Request = { id: string; ownerKey: string; params?: { action: string } }
  const messages: Request[] = []
  const closed = Promise.withResolvers<Request>()
  const worker = {
    stdin: {
      write(line: string) {
        const message = JSON.parse(line)
        messages.push(message)
        if (message.params?.action === "close") {
          closed.resolve(message)
          queueMicrotask(() =>
            Reflect.get(host, "dispatchLine").call(
              host,
              JSON.stringify({ type: "response", id: message.id, ok: true, result: { closed: true } }),
            ),
          )
        }
      },
    },
  }
  Object.assign(host, { child: worker })
  const send = host.request.bind(host)
  using _request = spyOn(host, "request").mockImplementation((owner, method, params, signal, _timeout, late) =>
    send(owner, method, params, signal, 10, late),
  )
  await expect(
    service.session("conversation", { action: "open", mode: "isolated" }, { config: Config.Info.parse({ browser: { enabled: true } }) }),
  ).rejects.toThrow("timed out")
  const open = messages[0]!
  Reflect.get(host, "dispatchLine").call(
    host,
    JSON.stringify({ type: "response", id: open.id, ok: true, result: { session_id: "late" } }),
  )
  expect(await closed.promise).toMatchObject({
    ownerKey: open.ownerKey,
    method: "session",
    params: { action: "close", session_id: "late" },
  })
})
