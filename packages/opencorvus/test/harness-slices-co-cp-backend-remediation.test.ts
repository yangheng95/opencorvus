import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import path from "node:path"
import { Identifier } from "@/id/id"
import { ensureMissionSession, firstMissionWakeID } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { openapi } from "@/server/http-app"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { collectHabitGuardEvidence } from "@/session/habit-guard"
import { recordProviderActivityEvent } from "@/session/provider-activity-facts"
import { PartTable } from "@/session/session.sql"
import { formatMarkdownFencedBlock } from "@/cli/execution/export"
import { validateSessionMessageRole } from "@/session/message-role-invariant"
import { Database, eq } from "@/storage/db"
import { ProviderDiscovery } from "@/provider/discovery"
import { ModelsDev } from "@/provider/models"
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

describe("Slices CO, CO-2, and CP-05 backend remediation contracts", () => {
  test("CO-01: Session.importSnapshot rejects root sessions containing assistant replies at messages[index].info.role while hydrating valid assistant snapshots", async () => {
    await using project = await memoryProject("co01-import")
    const projectID = await Instance.provide({ directory: project.path, fn: () => Instance.project.id })
    const now = Date.now()
    const rootID = Identifier.ascending("session")
    const userID = Identifier.ascending("message")
    const asstID = Identifier.ascending("message")

    const violation = validateSessionMessageRole({
      sessionID: rootID,
      kind: "root",
      parentID: null,
      role: "assistant",
      author: "assistant",
    })
    expect(violation).toContain(`root session ${rootID} requires role=user`)

    const invalidRootSnapshot = {
      schemaVersion: 1,
      info: {
        id: rootID,
        slug: "co01-root",
        projectID,
        directory: project.path,
        kind: "root" as const,
        title: "Invalid Root",
        version: "0.3.14",
        time: { created: now, updated: now },
      },
      messages: [
        {
          info: Message.User.parse({
            id: userID,
            sessionID: rootID,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "orchestrator",
            model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: rootID, messageID: userID, type: "text", text: "Hello" }],
        },
        {
          info: Message.Assistant.parse({
            id: asstID,
            sessionID: rootID,
            role: "assistant",
            author: "assistant",
            parentID: userID,
            time: { created: now + 1, completed: now + 2 },
            modelID: "gemini-3.1-flash-lite-preview",
            providerID: "google",
            mode: "code",
            agent: "assistant",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: rootID, messageID: asstID, type: "text", text: "Reply" }],
        },
      ],
    }

    const parsedInvalid = Session.importSnapshot.schema.safeParse(invalidRootSnapshot)
    expect(parsedInvalid.success).toBe(false)
    if (!parsedInvalid.success) {
      expect(parsedInvalid.error.issues[0]?.path).toEqual(["messages", 1, "info", "role"])
    }

    const validID = Identifier.ascending("session")
    const validUserID = Identifier.ascending("message")
    const validAsstID = Identifier.ascending("message")
    const validSnapshot = {
      schemaVersion: 1,
      info: {
        id: validID,
        slug: "co01-assistant",
        projectID,
        directory: project.path,
        kind: "assistant" as const,
        title: "Valid Assistant",
        version: "0.3.14",
        time: { created: now, updated: now },
      },
      messages: [
        {
          info: Message.User.parse({
            id: validUserID,
            sessionID: validID,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "assistant",
            model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: validID, messageID: validUserID, type: "text", text: "Hello" }],
        },
        {
          info: Message.Assistant.parse({
            id: validAsstID,
            sessionID: validID,
            role: "assistant",
            author: "assistant",
            parentID: validUserID,
            time: { created: now + 1, completed: now + 2 },
            modelID: "gemini-3.1-flash-lite-preview",
            providerID: "google",
            mode: "code",
            agent: "assistant",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: validID, messageID: validAsstID, type: "text", text: "World" }],
        },
      ],
    }

    await Instance.provide({
      directory: project.path,
      fn: () => Session.importSnapshot(validSnapshot),
    })

    const convRes = await req(`/session/${validID}/conversation?directory=${encodeURIComponent(project.path)}`)
    expect(convRes.status).toBe(200)
    const histRes = await req(`/session/${validID}/conversation/history?directory=${encodeURIComponent(project.path)}&limit=2`)
    expect(histRes.status).toBe(200)
  })

  test("CO-02: POST /session with conflicting x-opencorvus-request-id returns typed 409 SessionCreateReplayConflictError and declares header, 409, and 410 in OpenAPI", async () => {
    await using project = await memoryProject("co02-replay")
    const dir = encodeURIComponent(project.path)

    const first = await req(`/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "co02-create-1" },
      body: JSON.stringify({ kind: "assistant", title: "Annual report" }),
    })
    expect(first.status).toBe(200)
    const created = await first.json()

    const replayMatch = await req(`/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "co02-create-1" },
      body: JSON.stringify({ kind: "assistant", title: "Annual report" }),
    })
    expect(replayMatch.status).toBe(200)
    expect((await replayMatch.json()).id).toBe(created.id)

    const replayConflictKind = await req(`/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "co02-create-1" },
      body: JSON.stringify({ kind: "root", title: "Annual report" }),
    })
    expect(replayConflictKind.status).toBe(409)
    const conflictBody = await replayConflictKind.json()
    expect(conflictBody.name).toBe("SessionCreateReplayConflictError")
    expect(conflictBody.data.sessionID).toBe(created.id)
    expect(conflictBody.data.requestID).toBe("co02-create-1")

    const spec = await openapi()
    const postSession = spec.paths["/session"]?.post as {
      parameters?: Array<{ name: string; in: string }>
      responses?: Record<string, unknown>
    }
    expect(postSession.parameters?.some((p) => p.name === "x-opencorvus-request-id" && p.in === "header")).toBe(true)
    expect(Boolean(postSession.responses?.["409"])).toBe(true)
    expect(Boolean(postSession.responses?.["410"])).toBe(true)
  })

  test("CO-03: /session/global, /coding/chat/sessions, and /coding/work/sessions search across title, ID, and directory", async () => {
    await using project = await memoryProject("co03-search-proj")
    const dir = encodeURIComponent(project.path)
    const dirToken = path.basename(project.path)

    const chatRes = await req(`/coding/chat/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "co03-chat-1" }),
    })
    expect(chatRes.status).toBe(201)
    const { session: chatSession } = await chatRes.json()

    const workRes = await req(`/coding/work/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID: "co03-work-1" }),
    })
    expect(workRes.status).toBe(201)
    const { session: workSession } = await workRes.json()

    const globalById = await (await req(`/session/global?search=${encodeURIComponent(chatSession.id)}`)).json()
    expect(globalById.map((s: { id: string }) => s.id)).toContain(chatSession.id)

    const globalByDir = await (await req(`/session/global?search=${encodeURIComponent(dirToken)}`)).json()
    expect(globalByDir.map((s: { id: string }) => s.id)).toEqual(
      expect.arrayContaining([chatSession.id, workSession.id]),
    )

    const chatByDir = await (
      await req(`/coding/chat/sessions?directory=${dir}&search=${encodeURIComponent(dirToken)}`)
    ).json()
    expect(chatByDir.sessions.map((s: { id: string }) => s.id)).toContain(chatSession.id)

    const workByDir = await (
      await req(`/coding/work/sessions?directory=${dir}&search=${encodeURIComponent(dirToken)}`)
    ).json()
    expect(workByDir.sessions.map((s: { id: string }) => s.id)).toContain(workSession.id)
  })

  test("CO-04: formatMarkdownFencedBlock expands delimiter length beyond embedded fences so following turns parse cleanly", () => {
    const embeddedMarkdown = "# Quickstart\n\n```sh\nexample --help\n```\n\n## Next steps\n\nRead the guide."
    const block = formatMarkdownFencedBlock(embeddedMarkdown, "markdown")
    expect(block.startsWith("````markdown\n")).toBe(true)
    expect(block.endsWith("\n````")).toBe(true)

    const fullDoc = `# Handbook\n\n### README.md (code@1)\n\n${block}\n\n## User\n\nWhich version is current?\n\n## Assistant\n\nVersion 2.0\n`
    const html = Bun.markdown.html(fullDoc)
    expect(html).toContain("<h2>User</h2>")
    expect(html).toContain("<p>Which version is current?</p>")
    expect(html).toContain("<h2>Assistant</h2>")
    expect(html).toContain("<p>Version 2.0</p>")
  })

  test("CO-05: /conversation/history and /message reject misplaced pagination keys with HTTP 400 while honoring valid requests", async () => {
    await using project = await memoryProject("co05-paging")
    const dir = encodeURIComponent(project.path)
    const sessRes = await req(`/session?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "assistant", title: "Paging Session" }),
    })
    const sess = await sessRes.json()

    const badHistory = await req(`/session/${sess.id}/conversation/history?directory=${dir}&tail_limit=2`)
    expect(badHistory.status).toBe(400)

    const badMsgTail = await req(`/session/${sess.id}/message?directory=${dir}&tail_limit=2`)
    expect(badMsgTail.status).toBe(400)

    const badMsgCursor = await req(`/session/${sess.id}/message?directory=${dir}&before=1798454608357&limit=2`)
    expect(badMsgCursor.status).toBe(400)

    const okMsg = await req(`/session/${sess.id}/message?directory=${dir}&limit=2`)
    expect(okMsg.status).toBe(200)

    const okHistory = await req(`/session/${sess.id}/conversation/history?directory=${dir}&limit=2`)
    expect(okHistory.status).toBe(200)
  })

  test("CO2-01: Habit guard recovers original operator request text across Mission process-recovery wake and subsequent hook continuation", async () => {
    await using project = await memoryProject("co201-mission-lineage")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const missionID = firstMissionWakeID(crypto.randomUUID())
        const session = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const operatorMsgID = Identifier.ascending("message")
        const interruptedAsstID = Identifier.ascending("message")
        const wakeMsgID = Identifier.ascending("message")
        const hookMsgID = Identifier.ascending("message")
        const recoveredAsstID = Identifier.ascending("message")

        await Session.updateMessage(
          Message.User.parse({
            id: operatorMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "mission",
            model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          }),
        )
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: operatorMsgID,
          type: "text",
          text: "Write a detailed essay covering 30 river deltas beginning with DELTAS.",
        })

        await Session.updateMessage(
          Message.Assistant.parse({
            id: interruptedAsstID,
            sessionID: session.id,
            role: "assistant",
            author: "mission",
            parentID: operatorMsgID,
            acceptedInputMessageIDs: [operatorMsgID],
            time: { created: now + 10, completed: now + 20 },
            modelID: "gemini-3.1-flash-lite-preview",
            providerID: "google",
            mode: "code",
            agent: "mission",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 110, input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "error",
          }),
        )

        const wakeUser = Message.User.parse({
          id: wakeMsgID,
          sessionID: session.id,
          role: "user",
          author: "OpenCorvus runtime recovery",
          time: { created: now + 30 },
          agent: "mission",
          model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          extra: {
            wake_reason: {
              source: "mission.process_recovery",
              version: 3,
              missionID,
              interruptedAssistantMessageIDs: [interruptedAsstID],
            },
          },
        })
        await Session.updateMessage(wakeUser)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: wakeMsgID,
          type: "text",
          text: "Previous Mission execution was interrupted; resume from persisted state.",
        })

        const hookUser = Message.User.parse({
          id: hookMsgID,
          sessionID: session.id,
          role: "user",
          author: "hook",
          time: { created: now + 40 },
          agent: "mission",
          model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          extra: {
            habit_guard: {
              verdict: "intercepted",
              attempt: 1,
              maxAttempts: 2,
              category: "incomplete_request",
              violatedHabit: "Complete the request",
              summary: "Needs expansion",
              evidence: "Short draft",
              actionableFix: "Finish all 30 deltas",
              habitSources: ["global_memory"],
              reviewedAt: now + 40,
            },
          },
        })
        await Session.updateMessage(hookUser)

        const recoveredAsst = Message.Assistant.parse({
          id: recoveredAsstID,
          sessionID: session.id,
          role: "assistant",
          author: "mission",
          parentID: hookMsgID,
          acceptedInputMessageIDs: [wakeMsgID, hookMsgID],
          time: { created: now + 50 },
          modelID: "gemini-3.1-flash-lite-preview",
          providerID: "google",
          mode: "code",
          agent: "mission",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 300, input: 200, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })
        await Session.updateMessage(recoveredAsst)

        const evidence = collectHabitGuardEvidence({
          message: recoveredAsst,
          source: hookUser,
          replyText: "DELTAS: Nile, Amazon, Ganges...",
        })
        expect(evidence.userRequest).toContain("Write a detailed essay covering 30 river deltas beginning with DELTAS.")
        expect(evidence.priorHabitBlocks).toBe(1)
      },
    })
  })

  test("CO2-02 & CO2-03: step-finish persists durably before assistant settlement and interrupted recovery classifies provider_stream vs post_provider_finalization accurately", async () => {
    await using project = await memoryProject("co202-co203-recovery")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const session = await Session.createNext({
          kind: "assistant",
          directory: project.path,
          title: "Recovery Classification",
        })

        // Case A: Mid-stream crash (provider activity started, never finished) -> phase="provider_stream"
        const uStreamID = Identifier.ascending("message")
        const aStreamID = Identifier.ascending("message")
        await Session.updateMessage(
          Message.User.parse({
            id: uStreamID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "assistant",
            model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          }),
        )
        await Session.updateMessage(
          Message.Assistant.parse({
            id: aStreamID,
            sessionID: session.id,
            role: "assistant",
            author: "assistant",
            parentID: uStreamID,
            time: { created: now + 1 },
            modelID: "gemini-3.1-flash-lite-preview",
            providerID: "google",
            mode: "code",
            agent: "assistant",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }),
        )
        const actStreamID = Identifier.ascending("activity")
        recordProviderActivityEvent(aStreamID, {
          type: "started",
          id: actStreamID,
          ts: now + 2,
          sessionID: session.id,
          provider: "google",
          model: "gemini-3.1-flash-lite-preview",
        })
        const settledStream = Session.completeInterruptedAssistant(
          { sessionID: session.id, messageID: aStreamID },
          { completedAt: now + 100, interruption: new Error("Process killed mid-stream") },
        )
        expect(settledStream.status).toBe("completed")
        expect(settledStream.info.error?.name).toBe("ProcessExecutionInterruptedError")
        expect((settledStream.info.error?.data as { phase?: string })?.phase).toBe("provider_stream")

        // Case B: Completed provider step awaiting tool execution (finish="tool-calls", step-finish persisted) -> phase="post_provider_finalization"
        const uToolID = Identifier.ascending("message")
        const aToolID = Identifier.ascending("message")
        await Session.updateMessage(
          Message.User.parse({
            id: uToolID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now + 200 },
            agent: "assistant",
            model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
          }),
        )
        await Session.updateMessage(
          Message.Assistant.parse({
            id: aToolID,
            sessionID: session.id,
            role: "assistant",
            author: "assistant",
            parentID: uToolID,
            time: { created: now + 201 },
            modelID: "gemini-3.1-flash-lite-preview",
            providerID: "google",
            mode: "code",
            agent: "assistant",
            path: { cwd: project.path, root: project.path },
            cost: 0.00132,
            tokens: { total: 14647, input: 14000, output: 647, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "tool-calls",
          }),
        )
        const stepFinishID = Identifier.ascending("part")
        await Session.updatePart({
          id: stepFinishID,
          sessionID: session.id,
          messageID: aToolID,
          type: "step-finish",
          reason: "tool-calls",
          cost: 0.00132,
          tokens: { total: 14647, input: 14000, output: 647, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        // Verify attaching a snapshot updates the exact same step-finish row (CO2-02)
        await Session.updatePart({
          id: stepFinishID,
          sessionID: session.id,
          messageID: aToolID,
          type: "step-finish",
          reason: "tool-calls",
          cost: 0.00132,
          tokens: { total: 14647, input: 14000, output: 647, reasoning: 0, cache: { read: 0, write: 0 } },
          snapshot: "snap_co202_verified",
        })
        const persistedSteps = Database.use((db) =>
          db
            .select({ id: PartTable.id, data: PartTable.data })
            .from(PartTable)
            .where(eq(PartTable.message_id, aToolID))
            .all()
            .filter((row) => row.data.type === "step-finish"),
        )
        expect(persistedSteps).toHaveLength(1)
        expect((persistedSteps[0]?.data as { snapshot?: string }).snapshot).toBe("snap_co202_verified")

        const actToolID = Identifier.ascending("activity")
        recordProviderActivityEvent(aToolID, {
          type: "started",
          id: actToolID,
          ts: now + 202,
          sessionID: session.id,
          provider: "google",
          model: "gemini-3.1-flash-lite-preview",
        })
        recordProviderActivityEvent(aToolID, {
          type: "terminal",
          id: actToolID,
          ts: now + 210,
          outcome: "done",
          attempts: 1,
        })
        const settledTool = Session.completeInterruptedAssistant(
          { sessionID: session.id, messageID: aToolID },
          { completedAt: now + 300, interruption: new Error("Process killed while waiting for question tool") },
        )
        expect(settledTool.status).toBe("completed")
        expect(settledTool.info.error?.name).toBe("ProcessExecutionInterruptedError")
        expect((settledTool.info.error?.data as { phase?: string })?.phase).toBe("post_provider_finalization")
      },
    })
  })

  test("CP-05: ProviderDiscovery reports total catalog modelCount matching Available providers even when non-chat models exist", async () => {
    await using project = await memoryProject("cp05-discovery-count")
    const { report, googleCatalogCount } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const database = await ModelsDev.get()
        const googleCatalogCount = Object.keys(database.google?.models ?? {}).length
        const report = await ProviderDiscovery.scan({
          probe: {
            home: project.path,
            platform: "linux",
            processEnv: { GEMINI_API_KEY: "AIzaSyTestCp05Key1234567890abcdef" },
            projectDirectory: project.path,
            which: () => undefined,
            readRegistryEnv: async () => ({}),
            fetch: async () => new Response("", { status: 404 }),
          },
        })
        return { report, googleCatalogCount }
      },
    })
    expect(googleCatalogCount).toBeGreaterThan(0)
    const googleItem = report.items.find((item) => item.providerID === "google")
    expect(googleItem).toBeDefined()
    expect(googleItem?.action.kind === "use_model" || googleItem?.action.kind === "activate").toBe(true)
    if (googleItem && (googleItem.action.kind === "use_model" || googleItem.action.kind === "activate")) {
      expect(googleItem.action.modelCount).toBe(googleCatalogCount)
    }
  })
})
