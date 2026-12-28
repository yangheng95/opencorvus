import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { execFileSync } from "node:child_process"
import yargs from "yargs"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { openapi } from "@/server/http-app"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionEventTable, SessionTable, ToolPartRequestTable } from "@/session/session.sql"
import { AutomationRunReceiptTable } from "@/scheduler/automation.sql"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner, updateContinuousGoal } from "@/continuous-goal/store"
import { ContinuousGoalError } from "@/continuous-goal/schema"
import { sideChatSystem } from "@/chat/side-chat"
import { LedgerCommand } from "@/cli/cmd/ledger"
import { migrateAutomationArchiveAndSideChatInheritedV36 } from "@/storage/migrations/automation-archive-and-side-chat-inherited-v36"
import { Database, and, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

let previousTaskProcessMode: string | undefined

beforeAll(() => {
  previousTaskProcessMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
  process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
})

afterAll(async () => {
  if (previousTaskProcessMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
  else process.env.OPENCORVUS_TASK_PROCESS_MODE = previousTaskProcessMode
  await resetMemoryDatabase()
})

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function req(urlPath: string, init?: RequestInit) {
  return runOutsideInstanceContext(() => Server.App().request(urlPath, init))
}

async function seedConversation(sessionID: string, directory: string, options?: { trailingUnanswered?: boolean }) {
  const now = Date.now()
  const user1ID = Identifier.ascending("message")
  const asst1ID = Identifier.ascending("message")
  const user2ID = Identifier.ascending("message")
  await Session.updateMessage(
    Message.User.parse({
      id: user1ID,
      sessionID,
      role: "user",
      time: { created: now },
      agent: "chat",
      model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
      author: "user",
    }),
  )
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: user1ID,
    type: "text",
    text: "Initial question",
  })
  const assistantBase = {
    id: asst1ID,
    sessionID,
    role: "assistant" as const,
    author: "chat",
    parentID: user1ID,
    acceptedInputMessageIDs: [user1ID],
    modelID: "deepseek-v4-flash",
    providerID: "deepseek",
    mode: "chat",
    agent: "chat",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  await Session.updateMessage(Message.Assistant.parse({ ...assistantBase, time: { created: now + 10 } }))
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: asst1ID,
    type: "text",
    text: "Completed answer",
    time: { start: now + 10, end: now + 20 },
  })
  await Session.updateMessage(
    Message.Assistant.parse({
      ...assistantBase,
      time: { created: now + 10, completed: now + 20 },
      finish: "stop",
    }),
  )
  if (options?.trailingUnanswered) {
    await Session.updateMessage(
      Message.User.parse({
        id: user2ID,
        sessionID,
        role: "user",
        time: { created: now + 30 },
        agent: "chat",
        model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
        author: "user",
      }),
    )
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID,
      messageID: user2ID,
      type: "text",
      text: "Unfinished trailing prompt",
    })
  }
  return { user1ID, asst1ID, user2ID }
}

describe("Slices CK / CK-2 backend, migration, and CLI remediation", () => {
  test("CK-01: fork replay persists settled_only and rejects changed settledOnly with 409", async () => {
    await using project = await memoryProject()
    const created = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const ids = await seedConversation(session.id, project.path, { trailingUnanswered: true })
        return { session, ...ids }
      },
    })

    const forkUrl = `/session/${created.session.id}/fork?directory=${encodeURIComponent(project.path)}`
    const first = await req(forkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        throughMessageID: created.user2ID,
        requestID: "ck01-replay-key",
        settledOnly: false,
      }),
    })
    expect(first.status).toBe(200)
    const forked = (await first.json()) as { id: string }

    const controlEvent = Database.use((db) =>
      db
        .select({ payload: SessionEventTable.payload })
        .from(SessionEventTable)
        .where(
          and(
            eq(SessionEventTable.session_id, forked.id),
            eq(SessionEventTable.kind, "session_control"),
            eq(SessionEventTable.ref_id, `fork:${created.session.id}`),
          ),
        )
        .get(),
    )
    expect(controlEvent?.payload).toMatchObject({
      boundary_mode: "through_message",
      settled_only: false,
      fork_point_message_id: created.user2ID,
    })

    const sameReplay = await req(forkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        throughMessageID: created.user2ID,
        requestID: "ck01-replay-key",
        settledOnly: false,
      }),
    })
    expect(sameReplay.status).toBe(200)
    expect(((await sameReplay.json()) as { id: string }).id).toBe(forked.id)

    const changedReplay = await req(forkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        throughMessageID: created.user2ID,
        requestID: "ck01-replay-key",
        settledOnly: true,
      }),
    })
    expect(changedReplay.status).toBe(409)
    expect(((await changedReplay.json()) as { name?: string }).name).toBe("SessionForkReplayConflictError")

    // Settled-only fork persists settled_only: true and rejects settledOnly: false replay
    const settledFork = await req(forkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        throughMessageID: created.asst1ID,
        requestID: "ck01-settled-key",
        settledOnly: true,
      }),
    })
    expect(settledFork.status).toBe(200)
    const flippedReplay = await req(forkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        throughMessageID: created.asst1ID,
        requestID: "ck01-settled-key",
        settledOnly: false,
      }),
    })
    expect(flippedReplay.status).toBe(409)
    expect(((await flippedReplay.json()) as { name?: string }).name).toBe("SessionForkReplayConflictError")
  })

  test("CK-02 & CK-03: archived session automation records target_archived and empty PATCH is rejected with 400", async () => {
    await using project = await memoryProject()
    const chatRes = await req(`/coding/chat/session?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(chatRes.status).toBe(201)
    const chatPayload = (await chatRes.json()) as { id?: string; session?: { id: string } }
    const chatID = chatPayload.session?.id ?? chatPayload.id!
    expect(chatID).toMatch(/^ses_/)

    const createRes = await req("/global/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "CK02 Archived Target",
        target: { scope: "session", sessionId: chatID },
        prompt: "Check archived target disposition",
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        requestID: "ck02-create",
      }),
    })
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as { id: string; revisionId: string }

    // CK-03: precondition-only PATCH must return 400 and leave revision untouched
    const noopPatch = await req(`/global/automations/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevisionId: created.revisionId }),
    })
    expect(noopPatch.status).toBe(400)

    const realPatch = await req(`/global/automations/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevisionId: created.revisionId, name: "CK02 Renamed" }),
    })
    expect(realPatch.status).toBe(200)

    // CK-02: archive target session and trigger manual run -> target_archived
    const archiveRes = await req(`/session/${chatID}?directory=${encodeURIComponent(project.path)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time: { archived: Date.now() } }),
    })
    expect(archiveRes.status).toBe(200)

    const runRes = await req(`/global/automations/${created.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "ck02-run-archived" }),
    })
    expect(runRes.status).toBe(200)
    const runPayload = (await runRes.json()) as
      | { id: string; outcome: string; disposition: string | null }
      | { runs: Array<{ id: string; outcome: string; disposition: string | null }> }
      | Array<{ id: string; outcome: string; disposition: string | null }>
    const runBody = Array.isArray(runPayload)
      ? runPayload[0]!
      : "runs" in runPayload
        ? runPayload.runs[0]!
        : runPayload
    expect(runBody.outcome).toBe("disposition")
    expect(runBody.disposition).toBe("target_archived")

    const receipt = Database.use((db) =>
      db
        .select({ outcome: AutomationRunReceiptTable.outcome, disposition: AutomationRunReceiptTable.disposition })
        .from(AutomationRunReceiptTable)
        .where(eq(AutomationRunReceiptTable.run_id, runBody.id))
        .get(),
    )
    expect(receipt).toEqual({ outcome: "disposition", disposition: "target_archived" })

    // Deleting the target session permanently yields target_deleted on a subsequent run
    const deleteRes = await req(`/session/${chatID}?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
    })
    expect(deleteRes.status).toBe(200)
    const deletedRunRes = await req(`/global/automations/${created.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "ck02-run-deleted" }),
    })
    expect(deletedRunRes.status).toBe(200)
    const deletedPayload = (await deletedRunRes.json()) as
      | { outcome: string; disposition: string | null }
      | { runs: Array<{ outcome: string; disposition: string | null }> }
      | Array<{ outcome: string; disposition: string | null }>
    const deletedRun = Array.isArray(deletedPayload)
      ? deletedPayload[0]!
      : "runs" in deletedPayload
        ? deletedPayload.runs[0]!
        : deletedPayload
    expect(deletedRun.outcome).toBe("disposition")
    expect(deletedRun.disposition).toBe("target_deleted")
  })

  test("CK-04: project deletion dirty worktree error instructs forceDirtyWorktrees map and accepts exact digest", async () => {
    await using project = await memoryProject()
    execFileSync("git", ["init"], { cwd: project.path, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "ck04@example.com"], { cwd: project.path, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "CK04"], { cwd: project.path, stdio: "ignore" })
    await fs.writeFile(path.join(project.path, "README.md"), "seed\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: project.path, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: project.path, stdio: "ignore" })

    const openRes = await req(`/project/current?directory=${encodeURIComponent(project.path)}`)
    expect(openRes.status).toBe(200)

    const wtRes = await req(`/experimental/worktree?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ck04-dirty" }),
    })
    expect(wtRes.status).toBe(200)
    const wt = (await wtRes.json()) as { directory: string }
    await fs.writeFile(path.join(wt.directory, "uncommitted.txt"), "dirty payload\n", "utf8")

    const blocked = await req(`/project/current?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "CK04 test delete" }),
    })
    expect(blocked.status).toBe(409)
    const err = (await blocked.json()) as {
      name: string
      data: { directory: string; dirtyDigest: string; message: string }
    }
    expect(err.name).toBe("WorktreeDirtyError")
    expect(err.data.message).toContain(`forceDirtyWorktrees[${JSON.stringify(err.data.directory)}]=${JSON.stringify(err.data.dirtyDigest)}`)

    const confirmed = await req(`/project/current?directory=${encodeURIComponent(project.path)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: "api",
        reason: "CK04 test delete confirmed",
        forceDirtyWorktrees: { [err.data.directory]: err.data.dirtyDigest },
      }),
    })
    expect(confirmed.status).toBe(200)
    expect(((await confirmed.json()) as { ok: boolean }).ok).toBe(true)
  }, 30_000)

  test("CK-05, CK-06 & CK-07: ledger --dir help documents all-projects default, strict pin rejects extra keys, and OpenAPI matches live session validation", async () => {
    // CK-05: ledger list and archive --help describe the all-projects default
    const captureHelp = async (sub: "list" | "archive") => {
      let output = ""
      await new Promise<void>((resolve) => {
        const parser = yargs(["ledger", sub, "--help"])
          .exitProcess(false)
          .command(LedgerCommand)
          .help()
        parser.parse(["ledger", sub, "--help"], (_err, _argv, text) => {
          output = text
          resolve()
        })
      })
      return output
    }
    const listHelp = await captureHelp("list")
    const archiveHelp = await captureHelp("archive")
    expect(listHelp).toMatch(/all projects|全部项目/i)
    expect(archiveHelp).toMatch(/all projects|全部项目/i)

    // CK-06: strict WorkLedgerPinInput rejects contradictory extra keys
    await using project = await memoryProject()
    const chatRes = await req(`/coding/chat/session?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(chatRes.status).toBe(201)
    const chatPayload = (await chatRes.json()) as { id?: string; session?: { id: string } }
    const chatID = chatPayload.session?.id ?? chatPayload.id!

    const badPin = await req(`/work-ledger/item/chat/${chatID}/pin?directory=${encodeURIComponent(project.path)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: false, pin: true }),
    })
    expect(badPin.status).toBe(400)

    const goodPin = await req(`/work-ledger/item/chat/${chatID}/pin?directory=${encodeURIComponent(project.path)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    })
    expect(goodPin.status).toBe(200)
    expect(await goodPin.json()).toEqual({ pinned: true })

    // CK-07: OpenAPI schema publishes enforceable constraints matching live 400 rejections
    const spec = (await openapi()) as {
      paths: Record<string, Record<string, { requestBody?: { content?: { "application/json"?: { schema?: Record<string, unknown> } } } }>>
    }
    const patchSchema = spec.paths["/session/{sessionID}"]?.patch?.requestBody?.content?.["application/json"]?.schema as
      | { anyOf?: Array<{ required?: string[] }>; properties?: { time?: { required?: string[] } } }
      | undefined
    expect(patchSchema?.anyOf).toEqual([{ required: ["title"] }, { required: ["time"] }])
    expect(patchSchema?.properties?.time?.required).toEqual(["archived"])

    const forkSchema = spec.paths["/session/{sessionID}/fork"]?.post?.requestBody?.content?.["application/json"]?.schema as
      | { allOf?: unknown[] }
      | undefined
    expect(Array.isArray(forkSchema?.allOf)).toBe(true)
    expect(forkSchema?.allOf?.length).toBe(3)

    const liveInvalidRequests: Array<[string, string, unknown]> = [
      ["PATCH", `/session/${chatID}?directory=${encodeURIComponent(project.path)}`, {}],
      ["PATCH", `/session/${chatID}?directory=${encodeURIComponent(project.path)}`, { time: {} }],
      [
        "POST",
        `/session/${chatID}/fork?directory=${encodeURIComponent(project.path)}`,
        { messageID: Identifier.ascending("message"), throughMessageID: Identifier.ascending("message") },
      ],
      [
        "POST",
        `/session/${chatID}/fork?directory=${encodeURIComponent(project.path)}`,
        { purpose: "side-chat", isolation: "worktree" },
      ],
      [
        "POST",
        `/session/${chatID}/fork?directory=${encodeURIComponent(project.path)}`,
        { purpose: "side-chat", title: "Invalid custom side-chat title" },
      ],
    ]
    for (const [method, url, body] of liveInvalidRequests) {
      const res = await req(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(400)
    }
  })

  test("CK2-01: automatic goal-controller turns cannot mutate budgets or pause/resume, while operator PATCH retains budget control", async () => {
    await using project = await memoryProject()
    const setup = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const goal = createContinuousGoal(
          { kind: "chat", id: session.id },
          { requestID: "ck201-create", objective: "Audit 5 files", turnBudget: 3 },
          "user",
        )
        const now = Date.now()
        const autoUserID = Identifier.ascending("message")
        const autoAsstID = Identifier.ascending("message")
        const toolPartID = Identifier.ascending("part")
        await Session.updateMessage(
          Message.User.parse({
            id: autoUserID,
            sessionID: session.id,
            role: "user",
            time: { created: now },
            agent: "chat",
            model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
            author: "goal-controller",
          }),
        )
        await Session.updateMessage(
          Message.Assistant.parse({
            id: autoAsstID,
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: autoUserID,
            acceptedInputMessageIDs: [autoUserID],
            time: { created: now + 10 },
            modelID: "deepseek-v4-flash",
            providerID: "deepseek",
            mode: "chat",
            agent: "chat",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }),
        )
        await Session.updatePart(
          Message.ToolPart.parse({
            id: toolPartID,
            sessionID: session.id,
            messageID: autoAsstID,
            type: "tool",
            callID: "call_ck201",
            tool: "update_continuous_goal",
            state: { status: "running", input: {}, time: { start: now + 15 } },
          }),
        )
        return { session, goal, toolPartID }
      },
    })

    // 1. Model reporting blocked WITH tokenBudget: 4 during automatic turn must throw owner_forbidden
    await Instance.provide({
      directory: project.path,
      fn: () => {
        expect(() =>
          updateContinuousGoal(
            { kind: "chat", id: setup.session.id },
            {
              requestID: setup.toolPartID,
              goalID: setup.goal.id,
              expectedRevision: setup.goal.revision,
              status: "blocked",
              reason: "Turn budget exhausted",
              tokenBudget: 4,
            },
            setup.session.id,
            { originatingToolPartID: setup.toolPartID },
          ),
        ).toThrow(ContinuousGoalError)

        // 2. Model trying to pause during automatic turn must throw owner_forbidden
        expect(() =>
          updateContinuousGoal(
            { kind: "chat", id: setup.session.id },
            {
              requestID: `${setup.toolPartID}-pause`,
              goalID: setup.goal.id,
              expectedRevision: setup.goal.revision,
              status: "paused",
              reason: "Unauthorized pause",
            },
            setup.session.id,
            { originatingToolPartID: setup.toolPartID },
          ),
        ).toThrow(ContinuousGoalError)

        // 3. Model reporting clean blocked evidence without budgets succeeds and leaves tokenBudget undefined
        const blocked = updateContinuousGoal(
          { kind: "chat", id: setup.session.id },
          {
            requestID: `${setup.toolPartID}-clean`,
            goalID: setup.goal.id,
            expectedRevision: setup.goal.revision,
            status: "blocked",
            reason: "Turn budget exhausted; remaining files need operator extension",
          },
          setup.session.id,
          { originatingToolPartID: setup.toolPartID },
        )
        expect(blocked.status).toBe("blocked")
        expect(blocked.tokenBudget).toBeUndefined()

        // 4. Operator HTTP/user update can resume with turnBudget: 5 cleanly (active, not budget_limited)
        const resumed = updateContinuousGoal(
          { kind: "chat", id: setup.session.id },
          {
            requestID: "ck201-operator-resume",
            goalID: blocked.id,
            expectedRevision: blocked.revision,
            status: "active",
            reason: "Operator extended turns",
            turnBudget: 5,
          },
          "user",
        )
        expect(resumed.status).toBe("active")
        expect(resumed.turnBudget).toBe(5)
        expect(resumed.tokenBudget).toBeUndefined()

        // 5. Operator HTTP/user update can also adjust budgets while keeping status blocked
        const blockedBudget = updateContinuousGoal(
          { kind: "chat", id: setup.session.id },
          {
            requestID: "ck201-operator-blocked-budget",
            goalID: resumed.id,
            expectedRevision: resumed.revision,
            status: "blocked",
            reason: "Waiting on review",
            tokenBudget: 500_000,
          },
          "user",
        )
        expect(blockedBudget.status).toBe("blocked")
        expect(blockedBudget.tokenBudget).toBe(500_000)
        expect(readContinuousGoal(resolveGoalOwner({ kind: "chat", id: setup.session.id }))?.tokenBudget).toBe(500_000)
      },
    })
  })

  test("CK2-02: side-chat inherited messages reject deletion with 400 immutable_message, local deletes succeed, and v36 repairs dangling IDs", async () => {
    await using project = await memoryProject()
    const created = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant" })
        await seedConversation(source.id, project.path)
        return source
      },
    })

    const sideRes = await req(`/session/${created.id}/side-chat?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "ck202-side" }),
    })
    expect(sideRes.status).toBe(200)
    const side = (await sideRes.json()) as {
      id: string
      metadata: { sideChat: { inheritedMessageIDs: string[] } }
    }
    expect(side.metadata.sideChat.inheritedMessageIDs.length).toBe(2)
    const inheritedID = side.metadata.sideChat.inheritedMessageIDs[1]!

    // Deleting an inherited side-chat message must fail with 400 canonical immutable_message envelope
    const blockedDelete = await req(
      `/session/${side.id}/message/${inheritedID}?directory=${encodeURIComponent(project.path)}`,
      { method: "DELETE" },
    )
    expect(blockedDelete.status).toBe(400)
    const blockedBody = (await blockedDelete.json()) as {
      success?: boolean
      error?: Array<{ code?: string; path?: string[]; message?: string }>
    }
    expect(blockedBody.success).toBe(false)
    expect(blockedBody.error?.[0]?.code).toBe("immutable_message")
    expect(blockedBody.error?.[0]?.path).toEqual(["messageID"])

    // Adding and deleting a local side-chat message succeeds cleanly
    const localMsgID = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const id = Identifier.ascending("message")
        await Session.updateMessage(
          Message.User.parse({
            id,
            sessionID: side.id,
            role: "user",
            time: { created: Date.now() },
            agent: "chat",
            model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
            author: "user",
          }),
        )
        const blocks = await sideChatSystem(side.id)
        expect(blocks[0]).toContain("The first 2 messages are inherited reference history")
        return id
      },
    })
    const localDelete = await req(
      `/session/${side.id}/message/${localMsgID}?directory=${encodeURIComponent(project.path)}`,
      { method: "DELETE" },
    )
    expect(localDelete.status).toBe(200)

    // Verify OCV2 v36 migration repairs historical dangling inheritedMessageIDs in place
    using legacyDb = new SQLite(":memory:")
    legacyDb.exec(`
      CREATE TABLE session (id text PRIMARY KEY, metadata text);
      CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL);
    `)
    legacyDb
      .query(`INSERT INTO session (id, metadata) VALUES (?, ?)`)
      .run(
        "ses_legacy_side",
        JSON.stringify({
          sideChat: {
            sourceSessionID: "ses_source",
            inheritedMessageIDs: ["msg_keep_1", "msg_deleted_orphan", "msg_keep_2"],
          },
        }),
      )
    legacyDb.query(`INSERT INTO message (id, session_id) VALUES (?, ?)`).run("msg_keep_1", "ses_legacy_side")
    legacyDb.query(`INSERT INTO message (id, session_id) VALUES (?, ?)`).run("msg_keep_2", "ses_legacy_side")
    legacyDb.query(`INSERT INTO message (id, session_id) VALUES (?, ?)`).run("msg_local_3", "ses_legacy_side")

    migrateAutomationArchiveAndSideChatInheritedV36(legacyDb)

    const repaired = legacyDb
      .query<{ metadata: string }, [string]>(`SELECT metadata FROM session WHERE id = ?`)
      .get("ses_legacy_side")
    expect(JSON.parse(repaired!.metadata)).toEqual({
      sideChat: {
        sourceSessionID: "ses_source",
        inheritedMessageIDs: ["msg_keep_1", "msg_keep_2"],
      },
    })
  })
})
