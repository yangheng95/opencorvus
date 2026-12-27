import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { Recurrence } from "@/scheduler/recurrence"
import { CreateAutomationBody } from "@/scheduler/automation/commands"
import { File } from "@/file"
import { Memory } from "@/memory"
import { MemoryTool } from "@/tool/memory"
import { Question } from "@/question"
import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { discoverProviderModels } from "@/provider/operations"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionInboxEventTable } from "@/session/session.sql"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database, eq } from "@/storage/db"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { memoryProject } from "./fixture/memory"
import { createRightSidebarConversationSession } from "@/chat/session"

describe("Round 10 Astra Slices AI & AJ positive contract suite", () => {
  test("AJ-01: bounded RRULE iterator terminates empty date sets rapidly while preserving valid dates", () => {
    const cursor = Date.parse("2026-06-01T00:00:00Z")
    const startMs = Date.now()
    const emptyFeb30 = Recurrence.nextRun(
      "DTSTART:20310203T090000Z\nRRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30;UNTIL=20320302T000000Z",
      cursor,
    )
    const elapsedMs = Date.now() - startMs
    expect(emptyFeb30).toBeNull()
    expect(elapsedMs).toBeLessThan(250)

    const validFeb28 = Recurrence.nextRun(
      "DTSTART:20310203T090000Z\nRRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=28;UNTIL=20320302T000000Z",
      cursor,
    )
    expect(validFeb28).toBe(Date.parse("2031-02-28T09:00:00Z"))

    const leapDay = Recurrence.nextRun(
      "DTSTART:20310203T090000Z\nRRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;UNTIL=20320302T000000Z",
      cursor,
    )
    expect(leapDay).toBe(Date.parse("2032-02-29T09:00:00Z"))
  })

  test("AJ-04 & AJ-05: provider URL validator rejects query/fragment suffixes and model.provider.api schemes", async () => {
    await expect(
      validateConfigModelReferences({
        ...Config.Info.parse({}),
        provider: {
          "r10-q": {
            api: "http://127.0.0.1:18412/v1?mode=plain",
          },
        },
      }),
    ).rejects.toThrow("without credentials, query string, or fragment")

    await expect(
      validateConfigModelReferences({
        ...Config.Info.parse({}),
        provider: {
          "r10-h": {
            options: { baseURL: "http://127.0.0.1:18412/v1#frag" },
          },
        },
      }),
    ).rejects.toThrow("without credentials, query string, or fragment")

    await expect(
      validateConfigModelReferences({
        ...Config.Info.parse({}),
        provider: {
          "r10-model-api": {
            api: "http://127.0.0.1:18412/v1",
            models: {
              m1: {
                provider: { api: "file:///" },
              },
            },
          },
        },
      }),
    ).rejects.toThrow("models.m1.provider.api")

    const discovered = await discoverProviderModels(
      { api: "http://127.0.0.1:18412/v1?mode=plain", protocol: "openai-chat" },
      { config: async () => Config.Info.parse({}), global: true },
    )
    expect(discovered.status).toBe(400)
    expect(discovered.body.ok).toBe(false)
    expect(discovered.body.error).toContain("without credentials, query string, or fragment")
  })

  test("AJ-06, AJ-09 & AJ-10: strict contracts for automations, directory creation, and memory tool", async () => {
    const dirWithContent = File.CreateRequest.safeParse({
      type: "directory",
      path: "sub",
      content: "dropped",
    })
    expect(dirWithContent.error?.issues).toMatchObject([{ code: "unrecognized_keys", keys: ["content"], path: [] }])
    const directory = { type: "directory", path: "sub" } as const
    const file = { type: "file", path: "a.txt", content: "ok" } as const
    expect(File.CreateRequest.parse(directory)).toEqual(directory)
    expect(File.CreateRequest.parse(file)).toEqual(file)

    const automation = {
      name: "Two projects",
      recurrence: "DTSTART:20310203T090000Z\nRRULE:FREQ=DAILY;COUNT=1",
      prompt: "run",
      target: { scope: "project", projectIds: ["prj_a", "prj_b"] },
    }
    expect(CreateAutomationBody.parse(automation).target).toEqual({
      scope: "project",
      projectIds: ["prj_a", "prj_b"],
    })
    const dupProjects = CreateAutomationBody.safeParse({
      ...automation,
      target: { ...automation.target, projectIds: ["prj_a", "prj_a"] },
    })
    expect(dupProjects.error?.issues).toEqual([
      { code: "custom", path: ["target", "projectIds"], message: "Project IDs must be unique" },
    ])

    const toolDef = await MemoryTool.init()
    const badTags = toolDef.parameters.safeParse({
      action: "write",
      title: "Title",
      content: "Body",
      kind: "fact",
      tags: ["unsupported"],
    })
    expect(badTags.success).toBe(false)
  })

  test("AI-04: Question.ask rejects duplicate option values before publication", async () => {
    await using project = await memoryProject("r10-question-dup")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ title: "R10 Question Duplicate", kind: "assistant" })
        await expect(
          Question.ask({
            sessionID: session.id,
            questions: [
              {
                question: "Choose version",
                header: "Version",
                custom: false,
                options: [
                  { value: "same", label: "Old", description: "retired", disabled: true },
                  { value: "same", label: "New", description: "current" },
                ],
              },
            ],
          }),
        ).rejects.toThrow('contains duplicate option value "same"')
      },
    })
  }, 30_000)

  test("AJ-02 & AJ-10: large technical memory search succeeds with O(1) SQL depth and rejects extra keys", async () => {
    await using project = await memoryProject("r10-memory-search")
    const dir = project.path
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const projectID = Instance.project.id
        Memory.writeFile({
          projectId: projectID,
          title: "Technical terms",
          content: "val-0 val-1 val-2 release-1.2",
          kind: "fact",
          source: "agent",
        })
        const bigQuery = Array.from({ length: 1050 }, (_, i) => `val-${i}`).join(" ")
        const hits = Memory.search({ query: bigQuery, projectId: projectID, resultUnit: "file" })
        expect(Array.isArray(hits)).toBe(true)

        const app = Server.App()
        const res = await app.request(
          `http://localhost/panel/knowledge/memory/search?directory=${encodeURIComponent(dir)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ query: bigQuery, resultUnit: "file" }),
          },
        )
        expect(res.status).toBe(200)

        const strictRes = await app.request(
          `http://localhost/panel/knowledge/memory/search?directory=${encodeURIComponent(dir)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ query: "val-0", resultUnit: "file", tags: ["x"] }),
          },
        )
        expect(strictRes.status).toBe(400)
      },
    })
  }, 30_000)

  test("AI-01, AI-02, AI-05, AI-06..09, AJ-07 & AJ-08: HTTP & runtime contracts", async () => {
    await using project = await memoryProject("r10-http-contracts")
    const dir = project.path
    await fs.writeFile(path.join(dir, "sample.txt"), "hello", "utf8")
    await Instance.provide({
      directory: dir,
      fn: async () => {
          const app = Server.App()
          const dirHeader = { "x-opencorvus-directory": dir }

          // AI-01: Pre-admission failure settles its wake after 1 claim instead of spinning
          const s1 = await Session.create({ title: "R10 Inbox Single Attempt", kind: "assistant" })
          SessionInboxRunner.enqueueAndWake({
            sessionID: s1.id,
            directory: dir,
            requestID: "r10-single",
            sourceKind: "user",
            author: "user",
            agent: "build",
            parts: [{ type: "text", text: "trigger missing model" }],
            lane: "next_turn",
            wakeup: true,
            model: { providerID: "missing-r10", modelID: "missing-r10" },
          })
          await SessionInboxRunner.waitForDrainForTest(s1.id)
          await Bun.sleep(200)
          const events = Database.use((db) =>
            db
              .select()
              .from(SessionInboxEventTable)
              .where(eq(SessionInboxEventTable.session_id, s1.id))
              .all(),
          )
          const claimedEvents = events.filter((e) => e.kind === "claimed")
          const returnedEvents = events.filter((e) => e.kind === "returned")
          expect(claimedEvents.length).toBe(1)
          expect(returnedEvents.length).toBe(1)
          expect(SessionPromptOwner.pendingHandoff(s1.id)).toBe(0)
          expect(SessionInbox.view(s1.id).parked).toBe(true)

          // AI-02: Archive timestamp validation & guarded delete for 0
          const chat = await createRightSidebarConversationSession("chat", { title: "R10 Archive Zero" })
          for (const bad of [-22, 3.5, 9007199254740992]) {
            const badRes = await app.request(`http://localhost/session/${chat.id}`, {
              method: "PATCH",
              headers: { ...dirHeader, "content-type": "application/json" },
              body: JSON.stringify({ time: { archived: bad } }),
            })
            expect(badRes.status).toBe(400)
          }
          const archiveZero = await app.request(`http://localhost/session/${chat.id}`, {
            method: "PATCH",
            headers: { ...dirHeader, "content-type": "application/json" },
            body: JSON.stringify({ time: { archived: 0 } }),
          })
          expect(archiveZero.status).toBe(200)
          const deleteZero = await app.request(
            `http://localhost/coding/chat/session/${chat.id}?expectedArchivedAt=0`,
            { method: "DELETE", headers: dirHeader },
          )
          expect(deleteZero.status).toBe(200)

          // AI-05: Mission draft advertises enqueue: false
          const draftRes = await app.request("http://localhost/mission/draft", {
            method: "POST",
            headers: { ...dirHeader, "content-type": "application/json" },
            body: JSON.stringify({
              title: "R10 Draft",
              request: "Check capabilities",
              productPillar: "code",
              requestID: "r10-draft",
            }),
          })
          expect(draftRes.status).toBe(200)
          const draft = (await draftRes.json()) as { sessionID: string }
          const draftInbox = await app.request(`http://localhost/session/${draft.sessionID}/inbox`, {
            headers: dirHeader,
          })
          expect(draftInbox.status).toBe(200)
          const draftView = (await draftInbox.json()) as { capabilities: { enqueue: boolean } }
          expect(draftView.capabilities.enqueue).toBe(false)

          // AI-06, AI-07, AI-08: Attachment 400 BAD_REQUEST_SCHEMA + If-None-Match: * -> 304
          const badDirRef = await app.request("http://localhost/attachment/directory-reference", {
            method: "POST",
            headers: { ...dirHeader, "content-type": "application/json" },
            body: JSON.stringify({ path: "sample.txt" }),
          })
          expect(badDirRef.status).toBe(400)
          const badDirBody = (await badDirRef.json()) as { success: boolean; data: { message: string } }
          expect(badDirBody.success).toBe(false)
          expect(badDirBody.data.message).toContain("not a directory")

          const uploadRes = await app.request("http://localhost/attachment?filename=note.txt", {
            method: "POST",
            headers: { ...dirHeader, "content-type": "text/plain" },
            body: "R10 bytes",
          })
          expect(uploadRes.status).toBe(200)
          const uploaded = (await uploadRes.json()) as { url: string }
          const wildcardBytes = await app.request(`http://localhost${uploaded.url}`, {
            headers: { ...dirHeader, "if-none-match": "*" },
          })
          expect(wildcardBytes.status).toBe(304)
          const wildcardRef = await app.request(`http://localhost${uploaded.url}/reference`, {
            headers: { ...dirHeader, "if-none-match": "*" },
          })
          expect(wildcardRef.status).toBe(304)

          // OpenAPI declarations for AI-06, AI-07, AI-08, AI-09, AJ-07, AJ-08
          const docRes = await app.request("http://localhost/doc")
          expect(docRes.status).toBe(200)
          const doc = (await docRes.json()) as {
            paths: Record<
              string,
              Record<
                string,
                {
                  requestBody?: { content?: Record<string, unknown> }
                  responses?: Record<string, unknown>
                }
              >
            >
          }
          expect(doc.paths["/attachment"]?.post?.requestBody?.content?.["*/*"]).toBeDefined()
          expect(doc.paths["/attachment/{projectID}/{name}"]?.get?.responses?.["304"]).toBeDefined()
          expect(doc.paths["/attachment/{projectID}/{name}/reference"]?.get?.responses?.["304"]).toBeDefined()
          const reject400 = JSON.stringify(doc.paths["/question/{requestID}/reject"]?.post?.responses?.["400"] ?? {})
          expect(reject400).toContain("QuestionAnswerValidationError")
          const config400 = JSON.stringify(doc.paths["/config"]?.patch?.responses?.["400"] ?? {})
          expect(config400).toContain("ProviderModelNotFoundError")
          const discover400 = JSON.stringify(doc.paths["/provider/discover-models"]?.post?.responses?.["400"] ?? {})
          expect(discover400).toContain("DiscoverProviderModelsResult")
        },
      })
  }, 30_000)
})
