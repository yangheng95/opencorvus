import { afterEach, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { executionInvocation } from "../src/cli/run-error"
import { EngineGit, ensureGitProjectMetadata } from "../src/engine/git"
import { EngineGitCheckpointRequestTable, EngineTaskTable } from "../src/engine/engine.sql"
import { listMailbox, recordMailboxMessage } from "../src/engine/mailbox"
import { requireTask } from "../src/engine/store"
import { TASK_STOP_REQUESTED_EVENT_TYPE } from "../src/engine/cancellation-origin"
import { Identifier } from "../src/id/id"
import { publishInteractiveArtifact } from "../src/interactive-artifact/persist"
import { ensureMissionSession } from "../src/mission/session"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { Project } from "../src/project/project"
import { ProtocolStore } from "../src/protocol/store"
import { readExplicitRequestIDHeader } from "../src/server/error-handler"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { Database, eq } from "../src/storage/db"
import { hostGit } from "../src/util/git"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function git(directory: string, args: string[]) {
  const result = await hostGit(args, { cwd: directory })
  expect(result.exitCode).toBe(0)
  return result.stdout.toString().trim()
}

describe("Round 19 (Slices EA-ED, Ports 18371-18375) Positive Contract Remediation", () => {
  test("EA-01: CLI --print preserves explicit execution commands while still rewriting root prompts", () => {
    expect(executionInvocation(["review", "--staged", "--unstaged", "--print"])).toEqual({
      args: ["review", "--staged", "--unstaged", "--print"],
      json: false,
    })
    expect(executionInvocation(["review", "--staged", "--unstaged", "--print", "--format", "json"])).toEqual({
      args: ["review", "--staged", "--unstaged", "--print", "--format", "json"],
      json: true,
    })
    expect(executionInvocation(["fork", "ses_abc", "--print", "--through", "msg_xyz"])).toEqual({
      args: ["fork", "ses_abc", "--print", "--through", "msg_xyz"],
      json: false,
    })
    expect(executionInvocation(["resume", "ses_abc", "--print", "--last"])).toEqual({
      args: ["resume", "ses_abc", "--print", "--last"],
      json: false,
    })
    expect(executionInvocation(["run", "--print", "hello"])).toEqual({
      args: ["run", "hello"],
      json: false,
    })
    expect(executionInvocation(["exec", "--print", "hello"])).toEqual({
      args: ["exec", "hello"],
      json: false,
    })
    expect(executionInvocation(["-p", "hello", "--format=json"])).toEqual({
      args: ["run", "hello", "--format=json"],
      json: true,
    })

    const base = currentTestChildEnvironment()
    const pkgDir = path.resolve(import.meta.dir, "..")
    const runReview = (extra: string[]) =>
      Bun.spawnSync(
        [process.execPath, "run", "--conditions=source", "src/index.ts", "review", "--staged", "--unstaged", "--format", "json", ...extra],
        { cwd: pkgDir, env: base, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 },
      )
    const plain = runReview([])
    const printed = runReview(["--print"])
    expect(plain.exitCode).toBe(1)
    expect(printed.exitCode).toBe(1)
    const plainJson = JSON.parse(plain.stdout.toString()) as { type: string; error: { name: string; data: { message: string } } }
    const printedJson = JSON.parse(printed.stdout.toString()) as { type: string; error: { name: string; data: { message: string } } }
    expect({ type: printedJson.type, error: printedJson.error }).toEqual({
      type: plainJson.type,
      error: plainJson.error,
    })
    expect(String(printedJson.error?.data?.message ?? "")).toContain("Choose one Git comparison")
  }, 60_000)

  test("EA-02: rejected HTTP 400 writes keep fresh directories unregistered while validated first writes register durably", async () => {
    const app = Server.App()
    const sandboxRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-ea02-"))
    try {
      const freshDir = async (name: string) => {
        const dir = path.join(sandboxRoot, name)
        await fs.mkdir(dir, { recursive: true })
        return dir
      }
      const baselineIDs = new Set((await Project.list()).map((item) => item.id))

      const rejectedCases: Array<{ dir: string; method: string; route: string; body: string }> = [
        { dir: await freshDir("cfg-semantic"), method: "PATCH", route: "/config", body: JSON.stringify({ channel: { IRC: { enabled: false } } }) },
        { dir: await freshDir("cfg-malformed"), method: "PATCH", route: "/config", body: "{" },
        { dir: await freshDir("term-empty"), method: "POST", route: "/terminal/open", body: "{}" },
        { dir: await freshDir("chat-malformed"), method: "POST", route: "/coding/chat/session", body: "{" },
        { dir: await freshDir("work-unknown"), method: "POST", route: "/coding/work/session", body: JSON.stringify({ unknownKey: 1 }) },
        { dir: await freshDir("session-malformed"), method: "POST", route: "/session", body: "{" },
        { dir: await freshDir("pty-empty"), method: "POST", route: "/pty", body: "{}" },
      ]

      for (const item of rejectedCases) {
        const res = await app.request(item.route, {
          method: item.method,
          headers: { "content-type": "application/json", "x-opencorvus-directory": item.dir },
          body: item.body,
        })
        expect(res.status, `${item.method} ${item.route}`).toBe(400)
      }

      const afterRejectedIDs = new Set((await Project.list()).map((item) => item.id))
      expect(afterRejectedIDs).toEqual(baselineIDs)

      // Positive: validated first-use open/create requests register their directories durably.
      const openDir = await freshDir("valid-open")
      const openRes = await app.request("/project/current", {
        method: "GET",
        headers: { "x-opencorvus-directory": openDir },
      })
      expect(openRes.status).toBe(200)
      const openedProject = (await openRes.json()) as { id: string; worktree: string }

      const chatDir = await freshDir("valid-chat")
      const chatRes = await app.request("/coding/chat/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencorvus-directory": chatDir },
        body: JSON.stringify({ title: "  Valid First Chat  ", requestID: "ea02-chat-1" }),
      })
      expect(chatRes.status).toBe(201)
      const createdChat = (await chatRes.json()) as { session: { id: string; title: string; projectID: string } }
      expect(createdChat.session.title).toBe("Valid First Chat")

      const configDir = await freshDir("valid-config")
      const cfgRes = await app.request("/config", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencorvus-directory": configDir },
        body: JSON.stringify({}),
      })
      const cfgBody = await cfgRes.text()
      expect(cfgRes.status, cfgBody).toBe(200)

      const registeredIDs = new Set((await Project.list()).map((item) => item.id))
      expect(registeredIDs.has(openedProject.id)).toBe(true)
      expect(registeredIDs.has(createdChat.session.projectID)).toBe(true)
      expect(registeredIDs.size).toBe(baselineIDs.size + 3)
    } finally {
      await Instance.disposeAll()
      await fs.rm(sandboxRoot, { recursive: true, force: true })
    }
  }, 120_000)

  test("EA-03: CLI pr and debug snapshot track in non-Git directories exit cleanly with zero registered project rows", async () => {
    const base = currentTestChildEnvironment()
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-ea03-home-"))
    const dirPr = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-ea03-pr-"))
    const dirSnap = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-ea03-snap-"))
    const entry = path.resolve(import.meta.dir, "../src/index.ts")
    try {
      const env = { ...base, OPENCORVUS_HOME: home }
      delete env.OPENCORVUS_TEST_HOME

      const prProc = Bun.spawnSync([process.execPath, "run", "--conditions=source", entry, "pr", "1"], {
        cwd: dirPr,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      })
      expect(prProc.exitCode).toBe(1)
      expect(prProc.stderr.toString()).toContain("Git")

      const snapProc = Bun.spawnSync(
        [process.execPath, "run", "--conditions=source", entry, "debug", "snapshot", "track"],
        {
          cwd: dirSnap,
          env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          timeout: 30_000,
        },
      )
      expect(snapProc.exitCode).toBe(0)
      expect(JSON.parse(snapProc.stdout.toString())).toEqual({ status: "skipped", reason: "not_git_repo" })

      const dbPath = path.join(home, "data", "opencorvus.db")
      const dbExists = await fs.stat(dbPath).then(() => true).catch(() => false)
      if (dbExists) {
        const db = new SQLite(dbPath, { readonly: true })
        try {
          const rows = db.query("SELECT id, worktree FROM project").all()
          expect(rows).toEqual([])
        } finally {
          db.close()
        }
      }
    } finally {
      await fs.rm(home, { recursive: true, force: true })
      await fs.rm(dirPr, { recursive: true, force: true })
      await fs.rm(dirSnap, { recursive: true, force: true })
    }
  }, 45_000)

  test("EA-04, EA-05, EA-06, EA-07, EA-08, EB-06, EC-01, EC-02, EC-03, EC-04: strict query/body, wire-visible nonblank & well-formed Unicode, unified operator error, and idempotent rename", async () => {
    await using project = await memoryProject("r19-contracts")
    const app = Server.App()
    const headers = { "content-type": "application/json", "x-opencorvus-directory": project.path }

    // EA-05: Published OpenAPI schemas advertise pattern "\\S" alongside minLength: 1.
    const spec = (await Server.openapi()) as {
      paths: Record<string, Record<string, {
        parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>
        requestBody?: { content?: { "application/json"?: { schema?: { properties?: Record<string, Record<string, unknown>> } } } }
      }>>
    }
    const chatCreateProps = spec.paths["/coding/chat/session"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties
    expect(chatCreateProps?.title).toMatchObject({ type: "string", minLength: 1, maxLength: 200, pattern: "\\S" })
    expect(chatCreateProps?.requestID).toMatchObject({ type: "string", minLength: 1, maxLength: 200, pattern: "\\S" })
    expect(chatCreateProps?.variant).toMatchObject({ type: "string", minLength: 1, pattern: "\\S" })
    const computerStatusProps = spec.paths["/computer/status"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties
    expect(computerStatusProps?.sessionID).toMatchObject({ type: "string", minLength: 1, pattern: "\\S" })
    const channelParam = spec.paths["/channel/message/{platform}/{requestID}"]?.get?.parameters?.find((p) => p.name === "requestID")
    expect(channelParam?.schema).toMatchObject({ type: "string", minLength: 1, pattern: "\\S" })

    // EA-04 & EB-06: strict empty query enforcement on coding/session/transport endpoints.
    expect((await app.request("/coding/chat/session?unknownKey=1", { method: "POST", headers, body: JSON.stringify({ title: "x" }) })).status).toBe(400)
    expect((await app.request("/global/transport/stream?unknownKey=1", {
      method: "POST",
      headers: {
        "x-opencorvus-stream-method": "GET",
        "x-opencorvus-stream-target": "/channel/runtime",
      },
    })).status).toBe(400)

    // Create a valid chat session (with padded title & astral Unicode pair).
    const createdRes = await app.request("/coding/chat/session", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "  🚀 Stable Title  ", requestID: "r19-chat-valid" }),
    })
    expect(createdRes.status).toBe(201)
    const created = ((await createdRes.json()) as { session: Session.Info }).session
    expect(created.title).toBe("🚀 Stable Title")

    // EA-04 & EA-06: unknown query keys & unknown archive/selection fields return 400 unrecognized_keys.
    for (const [method, url, body] of [
      ["GET", `/coding/chat/session/${created.id}?unknownKey=1`, undefined],
      ["PATCH", `/coding/chat/session/${created.id}?unknownKey=1`, JSON.stringify({ title: "Next" })],
      ["PATCH", `/coding/chat/session/${created.id}/archive?unknownKey=1`, JSON.stringify({ archived: true })],
      ["POST", `/coding/chat/session/${created.id}/abort?unknownKey=1`, JSON.stringify({ stopKind: "background", expectedUpdatedAt: created.time.updated })],
      ["PATCH", `/coding/chat/session/${created.id}/selection?unknownKey=1`, JSON.stringify({ taskID: null })],
      ["GET", `/session/${created.id}?unknownKey=1`, undefined],
      ["PATCH", `/coding/chat/session/${created.id}/archive`, JSON.stringify({ archived: true, unknownKey: 1 })],
      ["PATCH", `/coding/chat/session/${created.id}/selection`, JSON.stringify({ taskID: null, unknownKey: 1 })],
    ] as const) {
      const res = await app.request(url, { method, headers, ...(body ? { body } : {}) })
      expect(res.status, `${method} ${url}`).toBe(400)
      const json = (await res.json()) as { error?: Array<{ code?: string }> }
      expect(json.error?.[0]?.code, `${method} ${url}`).toBe("unrecognized_keys")
    }

    // Valid archive & restore round-trip.
    const archRes = await app.request(`/coding/chat/session/${created.id}/archive`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ archived: true }),
    })
    expect(archRes.status).toBe(200)
    const unarchRes = await app.request(`/coding/chat/session/${created.id}/archive`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ archived: false }),
    })
    expect(unarchRes.status).toBe(200)

    // EC-04: unchanged Session rename preserves time.updated, while a real rename advances it.
    const rename1 = await app.request(`/session/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "Idempotent Title" }),
    })
    expect(rename1.status).toBe(200)
    const afterFirstRename = (await rename1.json()) as Session.Info
    await Bun.sleep(20)
    const renameSame = await app.request(`/session/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "Idempotent Title" }),
    })
    expect(renameSame.status).toBe(200)
    const afterSameRename = (await renameSame.json()) as Session.Info
    expect(afterSameRename.time.updated).toBe(afterFirstRename.time.updated)
    await Bun.sleep(20)
    const renameChanged = await app.request(`/session/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "Changed Title" }),
    })
    expect(renameChanged.status).toBe(200)
    const afterChangedRename = (await renameChanged.json()) as Session.Info
    expect(afterChangedRename.time.updated).toBeGreaterThan(afterFirstRename.time.updated)

    // EC-01, EC-02, EC-03: lone UTF-16 surrogates are rejected with 400 before SQLite persistence.
    const loneSurrogate = "bad\ud800X"
    const loneTitleRes = await app.request(`/session/${created.id}`, {
      method: "PATCH",
      headers,
      body: `{"title":"bad\\ud800X"}`,
    })
    expect(loneTitleRes.status).toBe(400)
    const loneProjectRes = await app.request("/project/current", {
      method: "PATCH",
      headers,
      body: `{"name":"bad\\ud800Proj"}`,
    })
    expect(loneProjectRes.status).toBe(400)
    const loneInboxBodyRes = await app.request(`/session/${created.id}/inbox`, {
      method: "POST",
      headers,
      body: `{"requestID":"key\\ud800X","wakeup":false,"parts":[{"type":"text","text":"hello"}]}`,
    })
    expect(loneInboxBodyRes.status).toBe(400)
    expect(() => readExplicitRequestIDHeader(loneSurrogate, 200, "idempotency-key")).toThrow(/well-formed Unicode/)

    // Valid astral surrogate pair in inbox requestID deduplicates cleanly on exact retry.
    const validAstralKey = "key-\u{10058}"
    const inbox1 = await app.request(`/session/${created.id}/inbox`, {
      method: "POST",
      headers,
      body: JSON.stringify({ requestID: validAstralKey, wakeup: false, parts: [{ type: "text", text: "hi" }] }),
    })
    expect(inbox1.status).toBe(200)
    const inbox1Body = (await inbox1.json()) as { deduplicated: boolean; item: { id: string; requestID?: string } }
    expect(inbox1Body.deduplicated).toBe(false)
    expect(inbox1Body.item.requestID).toBe(validAstralKey)

    const inbox2 = await app.request(`/session/${created.id}/inbox`, {
      method: "POST",
      headers,
      body: JSON.stringify({ requestID: validAstralKey, wakeup: false, parts: [{ type: "text", text: "hi" }] }),
    })
    expect(inbox2.status).toBe(200)
    const inbox2Body = (await inbox2.json()) as { deduplicated: boolean; item: { id: string } }
    expect(inbox2Body.deduplicated).toBe(true)
    expect(inbox2Body.item.id).toBe(inbox1Body.item.id)

    // EA-07: Channel inspection rejects blank requestID with 400 and reserves 404 for valid missing IDs.
    const blankChannelRes = await app.request("/channel/message/irc/%20%20", { headers })
    expect(blankChannelRes.status).toBe(400)
    const missingChannelRes = await app.request("/channel/message/irc/nonexistent-valid-id", { headers })
    expect(missingChannelRes.status).toBe(404)

    // EA-08: Browser and Computer operator errors share the exact same envelope shape and code placement.
    const browserErrRes = await app.request(`/browser/missing/tabs?sessionID=${created.id}`, { headers })
    expect(browserErrRes.status).toBe(400)
    const browserErr = (await browserErrRes.json()) as {
      success: boolean
      data: { code: string; message: string; details?: Record<string, unknown> }
      error: Array<{ code: string; message: string }>
    }
    expect(browserErr.success).toBe(false)
    expect(browserErr.data.code).toBe("BROWSER_SESSION_NOT_FOUND")
    expect(browserErr.error[0]?.code).toBe("BROWSER_SESSION_NOT_FOUND")
    expect(browserErr.error[0]?.message).toBe(browserErr.data.message)

    const computerErrRes = await app.request("/computer/status", {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionID: created.id }),
    })
    expect(computerErrRes.status).toBe(400)
    const computerErr = (await computerErrRes.json()) as typeof browserErr
    expect(computerErr.success).toBe(false)
    expect(computerErr.data.code).toBe("COMPUTER_SESSION_NOT_FOUND")
    expect(computerErr.error[0]?.code).toBe("COMPUTER_SESSION_NOT_FOUND")
    expect(computerErr.error[0]?.message).toBe(computerErr.data.message)
    expect(Object.keys(browserErr).sort()).toEqual(Object.keys(computerErr).sort())
  }, 30_000)

  test("EB-01: EngineGit.prepare cancels cleanly without admitting a baseline checkpoint after abort or stop request", async () => {
    await using project = await memoryProject("r19-eb01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ensureGitProjectMetadata(project.path)
        await fs.writeFile(path.join(project.path, "a.txt"), "one\n")
        await git(project.path, ["add", "a.txt"])
        await git(project.path, ["commit", "-m", "init"])

        // Case 1: aborted AbortSignal cancels immediately before admitting a checkpoint.
        const abortedTaskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Aborted baseline" })
        const controller = new AbortController()
        controller.abort(new Error("user cancelled"))
        const abortedResult = await EngineGit.prepare(requireTask(abortedTaskID), undefined, { signal: controller.signal })
        expect(abortedResult.cancelled).toBe(true)
        const abortedReqs = Database.use((db) =>
          db.select().from(EngineGitCheckpointRequestTable).where(eq(EngineGitCheckpointRequestTable.task_id, abortedTaskID)).all(),
        )
        expect(abortedReqs).toEqual([])

        // Case 2: pending task.stop.requested cancels inside atomic admission transaction.
        const stoppedTaskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Stopped baseline" })
        await ProtocolStore.appendEvent({
          kind: "event",
          type: TASK_STOP_REQUESTED_EVENT_TYPE,
          aggregate: "task",
          aggregate_id: stoppedTaskID,
          task_id: stoppedTaskID,
          source: "user",
          payload: {
            actor: "user",
            surface: "api",
            reason: "cancelled",
            summary: "Task stop requested",
            stopped_through_epoch: 1,
            stopped_through_sequence: 1,
          },
        })
        const stoppedResult = await EngineGit.prepare(requireTask(stoppedTaskID))
        expect(stoppedResult.cancelled).toBe(true)
        const stoppedReqs = Database.use((db) =>
          db.select().from(EngineGitCheckpointRequestTable).where(eq(EngineGitCheckpointRequestTable.task_id, stoppedTaskID)).all(),
        )
        expect(stoppedReqs).toEqual([])

        // Positive control: active uncancelled Task admits and commits baseline checkpoint normally.
        const liveTaskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Live baseline" })
        const liveResult = await EngineGit.prepare(requireTask(liveTaskID), undefined, {
          signal: new AbortController().signal,
        })
        expect(liveResult.cancelled).toBeUndefined()
        expect(liveResult.error).toBeUndefined()
        expect(EngineGit.hasBaseline(liveTaskID)).toBe(true)
      },
    })
  }, 45_000)

  test("EB-02, EB-03, EB-04, EB-05: linked-worktree execution directory authority across ArtifactSpace, Mailbox, WorkLedger, and Mission disambiguator search", async () => {
    await using primary = await memoryProject("r19-eb02-primary")
    const linkedParent = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-wt-"))
    const linkedWorktree = path.join(linkedParent, "linked-wt")
    const app = Server.App()
    try {
      await fs.writeFile(path.join(primary.path, "README.md"), "primary\n")
      await git(primary.path, ["add", "README.md"])
      await git(primary.path, ["commit", "-m", "initial"])
      await git(primary.path, ["worktree", "add", "-b", "r19-linked", linkedWorktree])

      // Open both primary and linked worktree so sandbox membership is registered on the shared Project.
      const primaryOpen = await app.request("/project/current", {
        headers: { "x-opencorvus-directory": primary.path },
      })
      expect(primaryOpen.status).toBe(200)
      const linkedOpen = await app.request("/project/current", {
        headers: { "x-opencorvus-directory": linkedWorktree },
      })
      expect(linkedOpen.status).toBe(200)
      const primaryProj = (await primaryOpen.json()) as { id: string; worktree: string }
      const linkedProj = (await linkedOpen.json()) as { id: string; worktree: string }
      expect(linkedProj.id).toBe(primaryProj.id)

      // Create linked-worktree right-sidebar chat session + interactive artifact, linked-worktree Task + Mailbox event,
      // and two colliding Missions in the linked worktree.
      const chatRes = await app.request("/coding/chat/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencorvus-directory": linkedWorktree },
        body: JSON.stringify({ title: "Linked Chat" }),
      })
      expect(chatRes.status).toBe(201)
      const linkedChat = ((await chatRes.json()) as { session: Session.Info }).session

      const { linkedTaskID, missionA, missionB } = await Instance.provide({
        directory: linkedWorktree,
        fn: async () => {
          const userMsg = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: linkedChat.id,
            role: "user",
            author: "user",
            agent: "chat",
            time: { created: Date.now() },
            model: { providerID: "test", modelID: "test" },
          })
          const assistantMsg = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: linkedChat.id,
            role: "assistant",
            author: "chat",
            time: { created: Date.now(), completed: Date.now() },
            parentID: userMsg.id,
            modelID: "test",
            providerID: "test",
            agent: "chat",
            path: { cwd: linkedWorktree, root: linkedWorktree },
            cost: 0,
            tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          })
          await publishInteractiveArtifact({
            sessionID: linkedChat.id,
            messageID: assistantMsg.id,
            payload: {
              renderer: "diff@1",
              schemaVersion: "1",
              title: "Linked Diff Artifact",
              language: "typescript",
              original: "const x = 1\n",
              modified: "const x = 2\n",
            },
          })

          const taskRoot = await Session.create({ kind: "root", title: "Linked Task Root" })
          const taskID = Identifier.ascending("task")
          Database.use((db) =>
            db.insert(EngineTaskTable).values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: taskRoot.id,
              source: "test",
              product_pillar: "work",
              title: "Linked Worktree Task",
              request: "Linked task request",
              time_created: Date.now(),
            }).run(),
          )
          recordMailboxMessage({
            taskID,
            sessionID: taskRoot.id,
            agentID: "solution-architect",
            expertSquadID: "advanced",
            category: "notification",
            attention: true,
            evidenceLocators: [],
            subject: "Linked Worktree Notice",
            body: "Executed in linked worktree",
            summary: "Linked notice",
            correlationID: `r19-mailbox-${taskID}`,
          })

          const mA = await ensureMissionSession({
            missionID: "mission-r19-aaaa1111",
            defaultCwd: linkedWorktree,
            productPillar: "work",
            heldExpertSquadIDs: ["advanced"],
            initialTitle: "Shared Mission Title",
          })
          const mB = await ensureMissionSession({
            missionID: "mission-r19-bbbb2222",
            defaultCwd: linkedWorktree,
            productPillar: "work",
            heldExpertSquadIDs: ["advanced"],
            initialTitle: "Shared Mission Title",
          })
          return { linkedTaskID: taskID, missionA: mA, missionB: mB }
        },
      })

      // EB-02: ArtifactSpace projects the linked-worktree owner Session directory (while retaining projectID).
      const spaceRes = await app.request(`/space/artifacts?projectID=${encodeURIComponent(primaryProj.id)}`, {
        headers: { "x-opencorvus-directory": primary.path },
      })
      expect(spaceRes.status).toBe(200)
      const spacePage = (await spaceRes.json()) as { items: Array<{ title: string; directory: string; projectID: string }> }
      const linkedArtifact = spacePage.items.find((item) => item.title === "Linked Diff Artifact")
      expect(linkedArtifact).toBeDefined()
      expect(linkedArtifact!.projectID).toBe(primaryProj.id)
      expect(Project.samePath(linkedArtifact!.directory, linkedWorktree)).toBe(true)

      // EB-03: Mailbox projects linked-worktree Task execution directory.
      const mailboxRes = await runOutsideInstanceContext(() =>
        app.request("/mailbox?search=Linked%20Worktree%20Notice", {
          headers: { "x-opencorvus-directory": primary.path },
        }),
      )
      expect(mailboxRes.status).toBe(200)
      const mailboxPage = (await mailboxRes.json()) as ReturnType<typeof listMailbox>
      expect(mailboxPage.items.length).toBe(1)
      expect(mailboxPage.items[0]!.taskID).toBe(linkedTaskID)
      expect(Project.samePath(mailboxPage.items[0]!.taskDirectory, linkedWorktree)).toBe(true)

      // EB-04: WorkLedger explicit ?directory=<primary> matches ONLY primary execution directory,
      // while ?directory=<linkedWorktree> matches linked-worktree mission, chat, and task uniformly.
      const primaryLedgerRes = await app.request(`/work-ledger?directory=${encodeURIComponent(primary.path)}`)
      expect(primaryLedgerRes.status).toBe(200)
      const primaryLedger = (await primaryLedgerRes.json()) as { rows: Array<{ kind: string; id: string; directory: string }> }
      expect(primaryLedger.rows.map((item) => `${item.kind}:${item.id}`)).toEqual([`project:${primaryProj.id}`])

      const linkedLedgerRes = await app.request(`/work-ledger?directory=${encodeURIComponent(linkedWorktree)}`)
      expect(linkedLedgerRes.status).toBe(200)
      const linkedLedger = (await linkedLedgerRes.json()) as {
        rows: Array<{ kind: string; id: string; directory: string; disambiguator?: string }>
      }
      const linkedRowKeys = linkedLedger.rows.map((item) => `${item.kind}:${item.id}`)
      expect(linkedRowKeys).toContain(`chat:${linkedChat.id}`)
      expect(linkedRowKeys).toContain(`task:${linkedTaskID}`)
      expect(linkedRowKeys).toContain(`mission:${missionA.missionID}`)
      expect(linkedRowKeys).toContain(`mission:${missionB.missionID}`)

      // EB-05: GET /mission disambiguator search matches GET /work-ledger disambiguator search.
      const missionARow = linkedLedger.rows.find((item) => item.kind === "mission" && item.id === missionA.missionID)
      expect(missionARow?.disambiguator).toBe("(#1111)")

      const missionSearchSuffix = await app.request(
        `/mission?search=${encodeURIComponent("(#1111)")}`,
        { headers: { "x-opencorvus-directory": linkedWorktree } },
      )
      expect(missionSearchSuffix.status).toBe(200)
      const suffixRows = (await missionSearchSuffix.json()) as Array<{ missionID: string }>
      expect(suffixRows.map((row) => row.missionID)).toEqual([missionA.missionID])

      const missionSearchFull = await app.request(
        `/mission?search=${encodeURIComponent("Shared Mission Title (#2222)")}`,
        { headers: { "x-opencorvus-directory": linkedWorktree } },
      )
      expect(missionSearchFull.status).toBe(200)
      const fullRows = (await missionSearchFull.json()) as Array<{ missionID: string }>
      expect(fullRows.map((row) => row.missionID)).toEqual([missionB.missionID])
    } finally {
      await Instance.disposeAll()
      await hostGit(["worktree", "remove", "--force", linkedWorktree], { cwd: primary.path }).catch(() => undefined)
      await fs.rm(linkedParent, { recursive: true, force: true })
    }
  }, 45_000)

  test("ED-02: pausing a global Scheduled Automation succeeds even after its saved model leaves the connected catalog", async () => {
    const app = Server.App()
    const addProviderRes = await app.request("/global/config", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: {
          "r19-retired-provider": {
            name: "R19 Retired Provider",
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: "http://127.0.0.1:18399/v1", apiKey: "test-key" },
            models: { "retired-model": { name: "Retired Model" } },
          },
        },
      }),
    })
    expect(addProviderRes.status, await addProviderRes.clone().text()).toBe(200)

    try {
      const createRes = await app.request("/global/automations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Global Automation Pause Contract",
          target: { scope: "global" },
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
          model: { providerID: "r19-retired-provider", modelID: "retired-model" },
          prompt: "Daily summary",
        }),
      })
      expect(createRes.status, await createRes.clone().text()).toBe(201)
      const created = (await createRes.json()) as { id: string; revisionId: string; name: string }
      expect(created.id).toBeTruthy()
      expect(created.revisionId).toBeTruthy()

      // Remove the saved model from the connected global provider catalog.
      const removeProviderRes = await app.request("/global/config", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: { "r19-retired-provider": null } }),
      })
      expect(removeProviderRes.status, await removeProviderRes.clone().text()).toBe(200)

      // Pure-pause transition succeeds even though the saved model is no longer in the catalog.
      const pauseRes = await app.request(`/global/automations/${encodeURIComponent(created.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevisionId: created.revisionId, status: "paused" }),
      })
      const pauseBody = await pauseRes.text()
      expect(pauseRes.status, pauseBody).toBe(200)
      const paused = JSON.parse(pauseBody) as { id: string; status: string; model: { providerID: string; modelID: string } | null }
      expect(paused.id).toBe(created.id)
      expect(paused.status).toBe("paused")
      expect(paused.model).toEqual({ providerID: "r19-retired-provider", modelID: "retired-model" })
    } finally {
      await app
        .request("/global/config", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: { "r19-retired-provider": null } }),
        })
        .catch(() => undefined)
    }
  }, 30_000)
})
