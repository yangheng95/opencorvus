import { afterAll, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { Hono } from "hono"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { Database, eq } from "@/storage/db"
import { createHttpApp } from "@/server/http-app"
import { serverErrorResponse } from "@/server/error-handler"
import { FileRoutes } from "@/server/routes/file"
import { GlobalRoutes } from "@/server/routes/global"
import { MissionRoutes } from "@/server/routes/mission"
import { ExperimentalRoutes } from "@/server/routes/experimental"
import { Session } from "@/session"
import { LLM } from "@/session/llm"
import { MessageTable, PartTable, SessionInboxEventTable, SessionPromptOwnerTable } from "@/session/session.sql"
import { findStrandedAdmittedInputInTransaction } from "@/session/inbox-replay"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionWake } from "@/session/wake"
import { createMissionDraft, listGlobalMissionProcessRecoveryCandidates } from "@/mission/session"
import { recoverMissionProcessSession } from "@/mission/process-recovery"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { EventService } from "@/scheduler/event-service"
import { EventJobTable } from "@/scheduler/event.sql"
import { parseCandidateSuggestions } from "@/memory/welcome/results"
import { WelcomeSuggestions } from "@/memory/welcome-suggestions"
import { ProjectMemory } from "@/memory/project-memory"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiActivationTable } from "@/rsi/rsi.sql"
import { SystemProxy } from "@/runtime/system-proxy"
import { exportSession } from "@/cli/execution/export"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Log } from "@/util/log"
import { Identifier } from "@/id/id"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const testModel = "r10-mock/offline"

async function configureOfflineModel(directory: string) {
  await Instance.provide({
    directory,
    fn: () =>
      Config.updateProjectPatch({
        model: testModel,
        provider: {
          "r10-mock": {
            name: "Round 10 offline catalog",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            models: {
              offline: {
                name: "offline",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 32_000, output: 4_096 },
              },
            },
          },
        },
      }),
  })
  await provideInitializedProjectExecution({ directory, fn: async () => undefined })
}

describe("Round 10 Astra backend remediation (AG-01..AG-06, AH-01..AH-12)", () => {
  test("AG-01: task read routes enforce explicit ?directory= and x-opencorvus-directory project scoping", async () => {
    await using projA = await memoryProject("r10-ag01-a")
    await using projB = await memoryProject("r10-ag01-b")
    await provideInitializedProjectExecution({ directory: projA.path, fn: async () => undefined })
    await provideInitializedProjectExecution({ directory: projB.path, fn: async () => undefined })

    const projectA = await Instance.provide({ directory: projA.path, fn: () => Instance.project })
    const taskID = Identifier.ascending("task")
    const sessionA = await Instance.provide({
      directory: projA.path,
      fn: () => Session.create({ title: "AG-01 Task A", kind: "assistant" }),
    })
    const now = Date.now()
    Database.immediateTransaction((db) => {
      db.insert(EngineTaskTable)
        .values({
          id: taskID,
          project_id: projectA.id,
          session_id: sessionA.id,
          title: "AG-01 Task A",
          request: "Check scoping",
          status: "completed",
          activity_status: "inactive",
          product_pillar: "code",
          time_created: now,
          time_updated: now,
        })
        .run()
    })

    const app = createHttpApp(
      { root: undefined, missingReason: "test" },
      Log.create({ service: "test.r10.ag01" }),
      async () => undefined,
    )

    const unscoped = await app.fetch(new Request(`http://127.0.0.1/task/${taskID}/transcript`))
    expect(unscoped.status).toBe(200)

    const sameDir = await app.fetch(
      new Request(`http://127.0.0.1/task/${taskID}/transcript?directory=${encodeURIComponent(projA.path)}`),
    )
    expect(sameDir.status).toBe(200)

    const otherDirQuery = await app.fetch(
      new Request(`http://127.0.0.1/task/${taskID}/transcript?directory=${encodeURIComponent(projB.path)}`),
    )
    expect(otherDirQuery.status).toBe(404)

    const otherDirHeader = await app.fetch(
      new Request(`http://127.0.0.1/task/${taskID}/status`, {
        headers: { "x-opencorvus-directory": projB.path },
      }),
    )
    expect(otherDirHeader.status).toBe(404)

    const otherDirEvents = await app.fetch(
      new Request(`http://127.0.0.1/task/${taskID}/events?directory=${encodeURIComponent(projB.path)}`),
    )
    expect(otherDirEvents.status).toBe(404)
  })

  test("AG-03: findStrandedAdmittedInputInTransaction uses canonical (time_created, id) order over lexicographic IDs", async () => {
    await using proj = await memoryProject("r10-ag03")
    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const session = await Session.create({ title: "AG-03 ordering", kind: "assistant" })
        const olderDeterministicID = "msg_zzzzzzzzzzzzzzzzzzzzzzzzzz"
        const newerAscendingID = "msg_00000000000000000000000001"
        const t1 = 1_700_000_000_000
        const t2 = t1 + 5_000
        Database.immediateTransaction((db) => {
          db.insert(MessageTable)
            .values([
              {
                id: olderDeterministicID,
                session_id: session.id,
                time_created: t1,
                time_updated: t1,
                data: { role: "user", time: { created: t1 }, agent: "chat" } as never,
              },
              {
                id: newerAscendingID,
                session_id: session.id,
                time_created: t2,
                time_updated: t2,
                data: { role: "user", time: { created: t2 }, agent: "chat" } as never,
              },
            ])
            .run()
          db.insert(SessionInboxEventTable)
            .values({
              id: Identifier.ascending("session_inbox_event"),
              session_id: session.id,
              seq: 1,
              kind: "admitted",
              payload: { claimID: "claim-ag03", admittedMessageIDs: [newerAscendingID] },
              time_created: t2,
            })
            .run()
        })
        const found = Database.readSnapshot((db) => findStrandedAdmittedInputInTransaction(db, session.id))
        expect(found).toEqual({ messageID: newerAscendingID, claimID: "claim-ag03" })
      },
    })
  })

  test("AG-04: opened Mission killed before assistant creation is discovered and recovered using its exact user message", async () => {
    await using proj = await memoryProject("r10-ag04")
    await configureOfflineModel(proj.path)
    const app = new Hono().onError(serverErrorResponse).route("/mission", MissionRoutes())
    const resumedMessageIDs: string[] = []
    let wakeMessageID = ""

    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        {
          using _skipLoop = SessionWake.TestHooks.installWakeLoopExecutor(async (input) => {
            wakeMessageID = input.messageID
            // Simulate process death before creating any assistant Message.
          })
          const res = await app.fetch(
            new Request("http://127.0.0.1/mission/wake", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                requestID: "ag04-wake",
                text: "Recover this Mission before assistant exists.",
                productPillar: "work",
                expertSquadIDs: ["base"],
                model: testModel,
              }),
            }),
          )
          expect(res.status).toBe(200)
          const created = (await res.json()) as { missionID: string; sessionID: string }
          expect(wakeMessageID).toBeTruthy()

          const candidates = listGlobalMissionProcessRecoveryCandidates({
            scopeProjectID: Instance.project.id,
            limit: 32,
          })
          expect(candidates.some((c) => c.sessionID === created.sessionID)).toBe(true)

          // Now run Mission process recovery and confirm it resumes the exact persisted user message.
          _skipLoop[Symbol.dispose]()
          using _recoverLoop = SessionWake.TestHooks.installWakeLoopExecutor(async (input) => {
            resumedMessageIDs.push(input.messageID)
          })
          const outcome = await recoverMissionProcessSession(created.sessionID)
          expect(outcome).toMatchObject({
            status: "woken",
            sessionID: created.sessionID,
            wakeMessageID,
          })
          expect(resumedMessageIDs).toEqual([wakeMessageID])
        }
      },
    })
  })

  test("AG-05: concurrent and late /mission/:id/dispatch requests return typed 409 MissionDispatchDraftConflictError", async () => {
    await using proj = await memoryProject("r10-ag05")
    await configureOfflineModel(proj.path)
    const app = new Hono().onError(serverErrorResponse).route("/mission", MissionRoutes())
    using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)

    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const draftRes = await app.fetch(
          new Request("http://127.0.0.1/mission/draft", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              title: "AG-05 Concurrent Dispatch",
              request: "Execute once.",
              productPillar: "work",
              expertSquadIDs: ["base"],
            }),
          }),
        )
        expect(draftRes.status).toBe(200)
        const draft = (await draftRes.json()) as { missionID: string; sessionID: string }
        const responses = await Promise.all(
          Array.from({ length: 4 }, (_, i) =>
            app.fetch(
              new Request(`http://127.0.0.1/mission/${draft.missionID}/dispatch`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ requestID: `ag05-req-${i}`, model: testModel }),
              }),
            ),
          ),
        )
        const settled = await Promise.all(responses.map(async (r) => ({ status: r.status, body: await r.json() })))
        const wins = settled.filter((r) => r.status === 200)
        const conflicts = settled.filter((r) => r.status === 409)
        expect(wins.length).toBe(1)
        expect(conflicts.length).toBe(3)
        for (const conflict of conflicts) {
          expect(conflict.body).toMatchObject({
            name: "MissionDispatchDraftConflictError",
            data: { missionID: draft.missionID, reason: "missing" },
          })
        }

        const late = await app.fetch(
          new Request(`http://127.0.0.1/mission/${draft.missionID}/dispatch`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ requestID: "ag05-late", model: testModel }),
          }),
        )
        expect(late.status).toBe(409)
        expect(await late.json()).toMatchObject({
          name: "MissionDispatchDraftConflictError",
          data: { missionID: draft.missionID, reason: "missing" },
        })
      },
    })
  })

  test("AG-06: POST /mission/wake with an explicit missing or cross-project missionID returns 404 without creating a mission", async () => {
    await using projA = await memoryProject("r10-ag06-a")
    await using projB = await memoryProject("r10-ag06-b")
    await configureOfflineModel(projA.path)
    await configureOfflineModel(projB.path)
    const app = new Hono().onError(serverErrorResponse).route("/mission", MissionRoutes())
    using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)

    const createdA = await Instance.provide({
      directory: projA.path,
      fn: async () => {
        const res = await app.fetch(
          new Request("http://127.0.0.1/mission/wake", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requestID: "ag06-a-start",
              text: "Mission in A",
              productPillar: "work",
              expertSquadIDs: ["base"],
              model: testModel,
            }),
          }),
        )
        expect(res.status).toBe(200)
        return (await res.json()) as { missionID: string; sessionID: string }
      },
    })

    await Instance.provide({
      directory: projB.path,
      fn: async () => {
        const cross = await app.fetch(
          new Request("http://127.0.0.1/mission/wake", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              missionID: createdA.missionID,
              requestID: "ag06-b-hijack",
              text: "Must 404 in B",
              productPillar: "work",
              model: testModel,
            }),
          }),
        )
        expect(cross.status).toBe(404)

        const missingID = createdA.missionID.slice(0, -4) + "9999"
        const missing = await app.fetch(
          new Request("http://127.0.0.1/mission/wake", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              missionID: missingID,
              requestID: "ag06-b-missing",
              text: "Must 404",
              productPillar: "work",
              model: testModel,
            }),
          }),
        )
        expect(missing.status).toBe(404)
      },
    })
  })

  test("AH-01: event schedule rejects blank or malformed sessionId with 400 and isolates legacy empty session_id", async () => {
    await using proj = await memoryProject("r10-ah01")
    await provideInitializedProjectExecution({ directory: proj.path, fn: async () => undefined })
    const app = new Hono().onError(serverErrorResponse).route("/experimental", ExperimentalRoutes())

    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const blankRes = await app.fetch(
          new Request("http://127.0.0.1/experimental/event-schedule", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "blank-session",
              eventType: "custom.ah01",
              prompt: "Run on event",
              sessionId: "",
            }),
          }),
        )
        expect(blankRes.status).toBe(400)
        expect(await blankRes.json()).toMatchObject({ name: "EventJobValidationError" })

        const invalidRes = await app.fetch(
          new Request("http://127.0.0.1/experimental/event-schedule", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "malformed-session",
              eventType: "custom.ah01",
              prompt: "Run on event",
              sessionId: "not_a_valid_session_id",
            }),
          }),
        )
        expect(invalidRes.status).toBe(400)
        expect(await invalidRes.json()).toMatchObject({ name: "EventJobValidationError" })

        const valid = await EventService.create({
          name: "valid-sibling",
          eventType: "custom.ah01",
          prompt: "Sibling runs cleanly",
          projectId: Instance.project.id,
        })
        expect(valid.id).toBeTruthy()
        const stored = Database.readSnapshot((db) =>
          db.select().from(EventJobTable).where(eq(EventJobTable.definition_id, valid.id)).get(),
        )
        expect(stored?.session_id).toBeNull()
      },
    })
  })

  test("AH-03 & AH-10: validator rejects invalid UTF-8 JSON bytes and PUT /global/user-memory rejects lone surrogates", async () => {
    const app = new Hono().onError(serverErrorResponse).route("/global", GlobalRoutes())

    const invalidUtf8Body = new Uint8Array([
      ...Buffer.from('{"content":"', "utf8"),
      0x41,
      0xff,
      0x5a,
      ...Buffer.from('","expectedRevision":0}', "utf8"),
    ])
    const badUtf8 = await app.fetch(
      new Request("http://127.0.0.1/global/user-memory", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: invalidUtf8Body,
      }),
    )
    expect(badUtf8.status).toBe(400)

    const loneSurrogate = await app.fetch(
      new Request("http://127.0.0.1/global/user-memory", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: '{"content":"bad\\uD800surrogate","expectedRevision":0}',
      }),
    )
    expect(loneSurrogate.status).toBe(400)
  })

  test("AH-04, AH-07 & AH-08: replace-plan, find, and source-content/download reject lone surrogates, NULs, and pattern newlines with 400", async () => {
    await using proj = await memoryProject("r10-ah04-07-08")
    await fs.writeFile(path.join(proj.path, "sample.txt"), "hello world\n", "utf8")
    const app = new Hono().onError(serverErrorResponse).route("/", FileRoutes())

    await Instance.provide({
      directory: proj.path,
      fn: async () => {
        const findNul = await app.fetch(new Request("http://127.0.0.1/find?pattern=hel%00lo"))
        expect(findNul.status).toBe(400)

        const findNewline = await app.fetch(new Request("http://127.0.0.1/find?pattern=hel%0Alo"))
        expect(findNewline.status).toBe(400)

        const planSurrogate = await app.fetch(
          new Request("http://127.0.0.1/file/replace-plan", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: '{"scope":"matches","pattern":"hello","replacement":"bad\\uD800text","regex":false,"caseSensitive":true,"targets":[{"path":"sample.txt","matches":[{"lineNumber":1,"startByte":0,"endByte":5,"text":"hello"}],"excludedLines":[]}]}',
          }),
        )
        expect(planSurrogate.status).toBe(400)

        const planNul = await app.fetch(
          new Request("http://127.0.0.1/file/replace-plan", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              scope: "matches",
              pattern: "hello",
              replacement: "a\0b",
              regex: false,
              caseSensitive: true,
              targets: [
                {
                  path: "sample.txt",
                  matches: [{ lineNumber: 1, startByte: 0, endByte: 5, text: "hello" }],
                  excludedLines: [],
                },
              ],
            }),
          }),
        )
        expect(planNul.status).toBe(400)

        const sourceContentNul = await app.fetch(
          new Request(`http://127.0.0.1/file/source-content?path=${encodeURIComponent(path.join(proj.path, "a\0b.txt"))}`),
        )
        expect(sourceContentNul.status).toBe(400)

        const sourceDownloadNul = await app.fetch(
          new Request(
            `http://127.0.0.1/file/download?scope=source&path=${encodeURIComponent(path.join(proj.path, "a\0b.txt"))}`,
          ),
        )
        expect(sourceDownloadNul.status).toBe(400)
      },
    })
  })

  test("AH-05: CLI Markdown export renders system-context parts under System context rather than User", async () => {
    const sessionID = Identifier.ascending("session")
    const fakeTarget = {
      remote: false,
      sdk: {
        session: {
          get: async () => ({ data: { id: sessionID, title: "Export Check", projectID: "proj_1" } }),
          messages: async () => ({
            data: [
              {
                info: { id: "msg_1", role: "user", author: "user" },
                parts: [
                  {
                    type: "text",
                    source: "system",
                    kind: "context",
                    text: "<project_memory_update>Memory context</project_memory_update>",
                  },
                  {
                    type: "text",
                    source: "user",
                    kind: "user_content",
                    text: "Actual operator request",
                  },
                ],
              },
            ],
          }),
        },
      },
    } as never
    const exported = await exportSession(fakeTarget, sessionID, "md")
    expect(exported).toContain("## System context\n\n<project_memory_update>Memory context</project_memory_update>")
    expect(exported).toContain("## User\n\nActual operator request")
  })

  test("AH-06: SystemProxy.discover skips host OS probes under isolated test/audit profiles", () => {
    let execCalls = 0
    const exec = () => {
      execCalls += 1
      return "    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:8888\r\n"
    }
    expect(
      SystemProxy.discover({
        platform: "win32",
        env: { OPENCORVUS_TEST_PROCESS_ROOT: "C:\\Temp\\isolated" },
        exec,
      }),
    ).toBeUndefined()
    expect(execCalls).toBe(0)

    const normal = SystemProxy.discover({
      platform: "win32",
      env: {},
      exec,
    })
    expect(normal).toMatchObject({ source: "windows", http: "http://127.0.0.1:8888" })
    expect(execCalls).toBe(1)
  })

  test("AH-09: parseCandidateSuggestions guarantees strictly unique IDs across existing suffixed collisions", () => {
    const raw = JSON.stringify({
      suggestions: [
        { id: "abc", label: "First task", prompt: "Do task one", category: "personalized", icon: "file-code", launchMode: "code" },
        { id: "abc-3", label: "Second task", prompt: "Do task two", category: "personalized", icon: "web-search", launchMode: "work" },
        { id: "abc", label: "Third task", prompt: "Do task three", category: "personalized", icon: "mission", launchMode: "mission" },
      ],
    })
    const parsed = parseCandidateSuggestions(raw)
    expect(parsed.length).toBe(3)
    const ids = parsed.map((item) => item.id)
    expect(new Set(ids).size).toBe(3)
    expect(ids).toEqual(["abc", "abc-3", "abc-4"])
  })

  test("AH-11: POST /global/user-memory/organize returns 200 settled receipt on recoverable organize failure", async () => {
    const app = new Hono().onError(serverErrorResponse).route("/global", GlobalRoutes())
    const originalOrganize = GlobalUserMemory.organize
    ;(GlobalUserMemory as { organize: typeof GlobalUserMemory.organize }).organize = async () => {
      throw new Error("Simulated transient provider stream failure")
    }
    try {
      const res = await app.fetch(new Request("http://127.0.0.1/global/user-memory/organize", { method: "POST" }))
      expect(res.status).toBe(200)
      const body = (await res.json()) as { result: { status: string; revision: number }; document: { revision: number } }
      expect(body.result.revision).toBe(body.document.revision)
    } finally {
      ;(GlobalUserMemory as { organize: typeof GlobalUserMemory.organize }).organize = originalOrganize
    }
  })

  test("AG-02: startup recovery discovers and recovers standalone inbox admission even when active_input_message_id is NULL", async () => {
    await using proj = await memoryProject("r10-ag02")
    await provideInitializedProjectExecution({ directory: proj.path, fn: async () => undefined })
    const recoveredCalls: Array<{ sessionID: string; messageID?: string }> = []
    const recoverSpy = spyOn(SessionInboxRunner, "recoverStrandedAdmittedInput").mockImplementation((input) => {
      recoveredCalls.push({ sessionID: input.sessionID, messageID: input.messageID })
      return true
    })
    try {
      const { sessionID, messageID } = await Instance.provide({
        directory: proj.path,
        fn: async () => {
          const session = await Session.create({ title: "AG-02 startup stranded", kind: "assistant" })
          const messageID = Identifier.ascending("message")
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(MessageTable)
              .values({
                id: messageID,
                session_id: session.id,
                time_created: now,
                time_updated: now,
                data: { role: "user", time: { created: now }, agent: "chat" } as never,
              })
              .run()
            db.insert(SessionInboxEventTable)
              .values({
                id: Identifier.ascending("session_inbox_event"),
                session_id: session.id,
                seq: 1,
                kind: "admitted",
                payload: { claimID: "claim-ag02", admittedMessageIDs: [messageID] },
                time_created: now,
              })
              .run()
            db.insert(SessionPromptOwnerTable)
              .values({
                session_id: session.id,
                project_id: Instance.project.id,
                directory: proj.path,
                generation: "dead-gen-ag02",
                owner_pid: 999_999,
                owner_process_instance_id: "dead-proc-ag02",
                owner_occurrence_id: "dead-occ-ag02",
                time_acquired: now,
                active_input_message_id: null,
              })
              .run()
          })
          return { sessionID: session.id, messageID }
        },
      })

      await recoverStartedTaskExecutions({ scopeProjectWorktree: proj.path })
      expect(recoveredCalls).toContainEqual({ sessionID, messageID })
    } finally {
      recoverSpy.mockRestore()
    }
  })

  test("AH-02: welcome suggestion refresh omits unrelated session attribution and uses non-session usagePurpose", async () => {
    await using proj = await memoryProject("r10-ah02")
    await configureOfflineModel(proj.path)
    const capturedCalls: Array<{
      sessionID: string
      usagePurpose?: string
      omitSessionAttribution?: boolean
    }> = []
    const fakeModel: ProviderType.Model = {
      id: "offline",
      providerID: "r10-mock",
      name: "Offline Model",
      limit: { context: 64_000, input: 32_000, output: 4_096 },
      cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
      capabilities: {
        toolcall: true,
        attachment: false,
        reasoning: false,
        temperature: true,
        interleaved: false,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
      },
      api: { id: "offline", url: "http://127.0.0.1:1/v1", npm: "@ai-sdk/openai-compatible" },
      options: {},
      headers: {},
      status: "active",
      release_date: "2026-12-01",
    } as ProviderType.Model
    const getModelSpy = spyOn(Provider, "getModel").mockResolvedValue(fakeModel)
    const streamSpy = spyOn(LLM, "stream").mockImplementation((async (input: Parameters<typeof LLM.stream>[0]) => {
      capturedCalls.push({
        sessionID: input.sessionID,
        usagePurpose: input.usagePurpose,
        omitSessionAttribution: input.omitSessionAttribution,
      })
      const json = JSON.stringify({
        suggestions: [
          { id: "s1", label: "Check build", prompt: "Inspect build scripts", category: "personalized", icon: "file-code", launchMode: "code" },
          { id: "s2", label: "Review docs", prompt: "Review architecture notes", category: "personalized", icon: "web-search", launchMode: "work" },
          { id: "s3", label: "Plan audit", prompt: "Draft a verification checklist", category: "personalized", icon: "mission", launchMode: "mission" },
        ],
      })
      return {
        text: Promise.resolve(json),
        textStream: (async function* () {
          yield json
        })(),
        stream: (async function* () {
          yield { type: "start" as const }
          yield { type: "text-start" as const, id: "t1" }
          yield { type: "text-delta" as const, id: "t1", text: json }
          yield { type: "text-end" as const, id: "t1" }
          yield { type: "finish-step" as const, finishReason: "stop" }
          yield { type: "finish" as const }
        })(),
      } as never
    }) as typeof LLM.stream)

    try {
      await Instance.provide({
        directory: proj.path,
        fn: async () => {
          const idleSession = await Session.create({ title: "Unrelated Idle Session", kind: "assistant" })
          const msgID = Identifier.ascending("message")
          const partID = Identifier.ascending("part")
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(MessageTable)
              .values({
                id: msgID,
                session_id: idleSession.id,
                time_created: now,
                time_updated: now,
                data: {
                  role: "user",
                  author: "user",
                  agent: "assistant",
                  time: { created: now },
                  extra: ProjectMemory.userInputExtra({ surface: "test", literalText: "Keep my workspace tidy" }),
                } as never,
              })
              .run()
            db.insert(PartTable)
              .values({
                id: partID,
                message_id: msgID,
                session_id: idleSession.id,
                time_created: now,
                time_updated: now,
                data: {
                  type: "text",
                  text: "Keep my workspace tidy and prioritize clean TypeScript modules.",
                } as never,
              })
              .run()
          })
          await WelcomeSuggestions.refresh({ directory: proj.path, locale: "en-US" })
          expect(capturedCalls.length).toBe(1)
          expect(capturedCalls[0]).toEqual({
            sessionID: "welcome-suggestions",
            usagePurpose: "project_memory",
            omitSessionAttribution: true,
          })
        },
      })
    } finally {
      streamSpy.mockRestore()
      getModelSpy.mockRestore()
    }
  })

  test("AH-12: rolling back RSI genome to its already-current activation returns noop without bumping revision or duplicating rows", async () => {
    const ptrBefore = await GenomeRepository.ensureInitialized({ scope: "global", projectID: null })
    const activationsBefore = Database.readSnapshot((db) =>
      db.select({ id: RsiActivationTable.id }).from(RsiActivationTable).where(eq(RsiActivationTable.scope_key, ptrBefore.scopeKey)).all(),
    )
    const op = await GatewayRsiDaemon.submit(
      "rollback",
      {
        scope: "global",
        projectID: null,
        expected: ptrBefore.deployment,
        idempotencyKey: crypto.randomUUID(),
        targetActivationID: ptrBefore.deployment.activationID,
        reason: "No-op rollback to active generation",
      },
      true,
    )
    expect(op).toMatchObject({ state: "noop", reasonCode: "no_changes" })
    const ptrAfter = GenomeRepository.getPointerSync(ptrBefore.scopeKey)!
    expect(ptrAfter.deployment.revision).toBe(ptrBefore.deployment.revision)
    expect(ptrAfter.deployment.activationID).toBe(ptrBefore.deployment.activationID)
    const activationsAfter = Database.readSnapshot((db) =>
      db.select({ id: RsiActivationTable.id }).from(RsiActivationTable).where(eq(RsiActivationTable.scope_key, ptrBefore.scopeKey)).all(),
    )
    expect(activationsAfter.length).toBe(activationsBefore.length)
  })
})
