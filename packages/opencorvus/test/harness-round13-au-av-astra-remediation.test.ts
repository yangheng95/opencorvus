import { afterEach, describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk/client"
import { ArtifactSpaceEntryTable } from "@/artifact-space/artifact-space.sql"
import { Config } from "@/config/config"
import { ensureMissionSession } from "@/mission/session"
import { Question } from "@/question"
import { EngineService } from "@/task-api"
import { Instance } from "@/project/instance"
import { testProviderConnection } from "@/provider/operations"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, NotFoundError, eq } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 13 Astra Slices AU & AV backend and SDK contract remediation", () => {
  test("AU-01: Question reply and reject with Object.prototype keys return HTTP 400 at route and NotFoundError at service", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    for (const key of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty", "toLocaleString"]) {
      const replyRes = await app.request(`http://localhost/question/${key}/reply?directory=${dir}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers: [["yes"]] }),
      })
      expect(replyRes.status).toBe(400)

      const rejectRes = await app.request(`http://localhost/question/${key}/reject?directory=${dir}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
      expect(rejectRes.status).toBe(400)
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const key of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty", "toLocaleString"]) {
          await expect(Question.reply({ requestID: key, answers: [["yes"]] })).rejects.toBeInstanceOf(NotFoundError)
          await expect(Question.reject(key)).rejects.toBeInstanceOf(NotFoundError)
        }
      },
    })
  })

  test("AU-02a: Provider test with protocol override and Object.prototype providerID returns structured 400", async () => {
    const emptyConfig = Config.Info.parse({})
    for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty"]) {
      const tested = await testProviderConnection(key, undefined, {
        global: true,
        protocol: "openai-chat",
        config: async () => emptyConfig,
      })
      expect(tested.status).toBe(400)
      expect(tested.body).toMatchObject({
        ok: false,
        status: "error",
        code: "no_models",
        providerID: key,
      })
    }
  })

  test("AU-02b: Skill mounts query and mutations validate expertSquadID against ExpertSquadIDSchema with HTTP 400", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    for (const invalidSquad of ["toString", "valueOf", "hasOwnProperty", "__proto__", "Bad_Upper_Case"]) {
      const getRes = await app.request(
        `http://localhost/skill/mounts?expertSquadID=${encodeURIComponent(invalidSquad)}&directory=${dir}`,
      )
      expect(getRes.status).toBe(400)
      expect(await getRes.json()).toMatchObject({ success: false })

      const patchRes = await app.request(`http://localhost/skill/mount?directory=${dir}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "project",
          expertSquadID: invalidSquad,
          agentID: "orchestrator",
          defaultSkillRef: "default:example",
          override: true,
        }),
      })
      expect(patchRes.status).toBe(400)
      expect(await patchRes.json()).toMatchObject({ success: false })

      const batchRes = await app.request(`http://localhost/skill/mount/batch?directory=${dir}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expertSquadID: invalidSquad,
          defaultSkillRef: "default:example",
          override: true,
        }),
      })
      expect(batchRes.status).toBe(400)
      expect(await batchRes.json()).toMatchObject({ success: false })
    }
  })

  test("AU-02c: MCP auth and connection routes reject Object.prototype server names with HTTP 404 NotFoundError", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)
    expect((await app.request(`http://localhost/project/current?directory=${dir}`)).status).toBe(200)

    for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty"]) {
      const authRes = await app.request(`http://localhost/mcp/auth?directory=${dir}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: key }),
      })
      expect(authRes.status).toBe(404)
      expect(await authRes.json()).toMatchObject({
        name: "NotFoundError",
        data: { message: `MCP server not found: ${key}` },
      })

      const connectRes = await app.request(`http://localhost/mcp/connect?directory=${dir}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: key }),
      })
      expect(connectRes.status).toBe(404)
      expect(await connectRes.json()).toMatchObject({
        name: "NotFoundError",
        data: { message: `MCP server not found: ${key}` },
      })
    }
  })

  test("AV-01: Project-scoped JS SDK client transmits ?directory= on Task read routes to enforce cross-project isolation", async () => {
    const capturedUrls: string[] = []
    const directory = "D:/example/project-beta"
    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory,
      fetch: (async (input: RequestInfo | URL) => {
        const req = input instanceof Request ? input : new Request(input)
        capturedUrls.push(req.url)
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }) as typeof fetch,
    })

    await client.task.status({ taskID: "tsk_00000000000000000001" })
    await client.task.board({ taskID: "tsk_00000000000000000001" })
    await client.task.interactions({ taskID: "tsk_00000000000000000001" })

    expect(capturedUrls).toHaveLength(3)
    for (const rawUrl of capturedUrls) {
      const parsed = new URL(rawUrl)
      expect(parsed.searchParams.get("directory")).toBe(directory)
    }
  })

  test("AV-02: Public /session/:id PATCH (archive/title) and POST /abort enforce 409 authority on Task root and Mission sessions", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    const { taskRootSessionID, missionSessionID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await EngineService.createTask(
          {
            title: "AV-02 Task Authority",
            request: "Inspect task root authority",
            productPillar: "code",
            promptProfile: "dynamic",
            requestID: "av02-task-1",
          },
          { actor: "user" },
        )
        const taskRow = Database.use((db) =>
          db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
        )
        const mission = await ensureMissionSession({
          missionID: "draft-av02-test",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["dynamic"],
        })
        return { taskRootSessionID: taskRow!.session_id!, missionSessionID: mission.id }
      },
    })

    const archiveRootRes = await app.request(`http://localhost/session/${taskRootSessionID}?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time: { archived: Date.now() } }),
    })
    expect(archiveRootRes.status).toBe(409)
    expect(await archiveRootRes.json()).toMatchObject({
      name: "RootSessionExecutionAuthorityError",
      data: { operation: "session.archive", sessionID: taskRootSessionID },
    })

    const renameRootRes = await app.request(`http://localhost/session/${taskRootSessionID}?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hijacked Root Title" }),
    })
    expect(renameRootRes.status).toBe(409)
    expect(await renameRootRes.json()).toMatchObject({
      name: "RootSessionExecutionAuthorityError",
      data: { operation: "session.update", sessionID: taskRootSessionID },
    })

    const abortRootRes = await app.request(`http://localhost/session/${taskRootSessionID}/abort?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(abortRootRes.status).toBe(409)
    expect(await abortRootRes.json()).toMatchObject({
      name: "RootSessionExecutionAuthorityError",
      data: { operation: "session.abort", sessionID: taskRootSessionID },
    })

    const renameMissionRes = await app.request(`http://localhost/session/${missionSessionID}?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hijacked Mission Title" }),
    })
    expect(renameMissionRes.status).toBe(409)
    expect(await renameMissionRes.json()).toMatchObject({
      name: "MissionSessionAuthorityError",
      data: {
        operation: "session.update",
        canonicalOperation: "mission.rename",
        sessionID: missionSessionID,
        missionID: "draft-av02-test",
      },
    })
  })

  test("AV-05b & AV-09: Artifact Space search returns 0 rows on NUL byte and preserves literal technical queries like password=demo_val", async () => {
    await using project = await memoryProject()
    const app = Server.App()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Config Guide" })
        const now = Date.now()
        Database.use((db) =>
          db
            .insert(ArtifactSpaceEntryTable)
            .values({
              id: "art_r13_literal_search",
              project_id: Instance.project.id,
              directory: project.path,
              owner_kind: "chat",
              owner_id: session.id,
              owner_title: session.title,
              session_id: session.id,
              task_id: null,
              message_id: null,
              source_kind: "interactive",
              category: "document",
              renderer_or_mime: "markdown",
              title: "Auth Example",
              subtitle: "Revenue summary password=demo_val",
              subtitle_metrics_json: null,
              byte_size: 64,
              cover_url: null,
              source_download_json: null,
              locator_json: JSON.stringify({
                kind: "interactive",
                sessionID: session.id,
                artifactID: "art_r13_literal_search",
                renderer: "markdown",
                messageID: "msg_r13_literal_search",
              }),
              search_text: "Revenue summary password=demo_val",
              is_fork_copy: 0,
              time_created: now,
              time_updated: now,
            })
            .run(),
        )
      },
    })

    const nulRes = await app.request(`http://localhost/space/artifacts?search=%00`)
    expect(nulRes.status).toBe(200)
    expect(((await nulRes.json()) as { items: unknown[] }).items).toHaveLength(0)

    const literalRes = await app.request(
      `http://localhost/space/artifacts?search=${encodeURIComponent("password=demo_val")}`,
    )
    expect(literalRes.status).toBe(200)
    const literalBody = (await literalRes.json()) as { items: Array<{ id: string }> }
    expect(literalBody.items.map((item) => item.id)).toEqual(["art_r13_literal_search"])
  })

  test("AV-06 & AV-07: Archived Tasks and Missions reject mutations with HTTP 409 before preflight, and waking deleted Mission returns 404 Mission not found", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    const taskCreate = await app.request(`http://localhost/task?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "AV-06 Archived Task",
        request: "Archive freeze contract",
        productPillar: "code",
        promptProfile: "dynamic",
        requestID: "av06-task",
      }),
    })
    expect(taskCreate.status).toBe(202)
    const { task_id: taskID } = (await taskCreate.json()) as { task_id: string }

    const archiveTask = await app.request(`http://localhost/task/${taskID}/archive?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true, surface: "api", reason: "archive for AV-06" }),
    })
    expect(archiveTask.status).toBe(200)

    const titleRes = await app.request(`http://localhost/task/${taskID}/title?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Should Reject" }),
    })
    expect(titleRes.status).toBe(409)
    expect(await titleRes.json()).toMatchObject({ name: "TaskExecutionIneligibleError", data: { taskID } })

    const budgetRes = await app.request(`http://localhost/task/${taskID}/budget?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ budget: { maxExecutorGroups: 4 } }),
    })
    expect(budgetRes.status).toBe(409)
    expect(await budgetRes.json()).toMatchObject({ name: "TaskExecutionIneligibleError", data: { taskID } })

    const rewindRes = await app.request(`http://localhost/task/${taskID}/rewind?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ anchor: { kind: "cursorTime", cursorTime: Date.now() } }),
    })
    expect(rewindRes.status).toBe(409)
    expect(await rewindRes.json()).toMatchObject({ name: "TaskExecutionIneligibleError", data: { taskID } })

    const cancelRes = await app.request(`http://localhost/task/${taskID}/cancel?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "cancel archived" }),
    })
    expect(cancelRes.status).toBe(409)
    expect(await cancelRes.json()).toMatchObject({ name: "TaskExecutionIneligibleError", data: { taskID } })

    const pinTaskRes = await app.request(`http://localhost/work-ledger/item/task/${taskID}/pin?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    })
    expect(pinTaskRes.status).toBe(409)
    expect(await pinTaskRes.json()).toMatchObject({ name: "TaskExecutionIneligibleError", data: { taskID } })

    // Create, archive, test mutations & dispatch on archived Mission, then delete & verify AV-07 wake 404.
    const draftRes = await app.request(`http://localhost/mission/draft?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestID: "av06-mission-draft",
        title: "AV-06 Archived Mission",
        request: "Run archived mission checks",
        productPillar: "code",
      }),
    })
    expect(draftRes.status).toBe(200)
    const draft = (await draftRes.json()) as { missionID: string; sessionID: string }

    const archiveMission = await app.request(`http://localhost/mission/${draft.missionID}/archive?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true, surface: "api", reason: "archive mission" }),
    })
    expect(archiveMission.status).toBe(200)

    const missionTitleRes = await app.request(`http://localhost/mission/${draft.missionID}/title?directory=${dir}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Rename While Archived" }),
    })
    expect(missionTitleRes.status).toBe(409)
    expect(await missionTitleRes.json()).toMatchObject({
      name: "ArchivedSessionMutationError",
      data: { sessionID: draft.sessionID },
    })

    const pinMissionRes = await app.request(
      `http://localhost/work-ledger/item/mission/${draft.sessionID}/pin?directory=${dir}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: true }),
      },
    )
    expect(pinMissionRes.status).toBe(409)
    expect(await pinMissionRes.json()).toMatchObject({
      name: "ArchivedSessionMutationError",
      data: { sessionID: draft.sessionID },
    })

    const dispatchArchivedRes = await app.request(
      `http://localhost/mission/${draft.missionID}/dispatch?directory=${dir}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestID: "dispatch-archived-1" }),
      },
    )
    expect(dispatchArchivedRes.status).toBe(409)
    expect(await dispatchArchivedRes.json()).toMatchObject({
      name: "MissionExecutionWakeClosedError",
      data: { missionID: draft.missionID, sessionID: draft.sessionID },
    })

    const deleteMissionRes = await app.request(`http://localhost/mission/${draft.missionID}?directory=${dir}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "delete for AV-07" }),
    })
    expect(deleteMissionRes.status).toBe(200)

    const wakeDeletedRes = await app.request(`http://localhost/mission/wake?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        missionID: draft.missionID,
        productPillar: "code",
        text: "Wake deleted mission",
      }),
    })
    expect(wakeDeletedRes.status).toBe(404)
    expect(await wakeDeletedRes.json()).toEqual({
      name: "NotFoundError",
      data: { message: `Mission not found: ${draft.missionID}` },
    })
  })

  test("AV-08: Shared requestID resolution honors x-opencorvus-request-id on Mission draft and rejects header/body conflicts with HTTP 400", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    const draftBody = JSON.stringify({
      title: "AV-08 Header Draft",
      request: "Idempotent header replay",
      productPillar: "code",
    })
    const firstDraft = await app.request(`http://localhost/mission/draft?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "av08-hdr-draft-1" },
      body: draftBody,
    })
    expect(firstDraft.status).toBe(200)
    const secondDraft = await app.request(`http://localhost/mission/draft?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "av08-hdr-draft-1" },
      body: draftBody,
    })
    expect(secondDraft.status).toBe(200)
    const firstJson = (await firstDraft.json()) as { missionID: string }
    const secondJson = (await secondDraft.json()) as { missionID: string }
    expect(secondJson.missionID).toBe(firstJson.missionID)

    const conflictTask = await app.request(`http://localhost/task?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "hdr-req-id-999" },
      body: JSON.stringify({
        title: "AV-08 Conflict Task",
        request: "Must reject conflicting request IDs",
        productPillar: "code",
        promptProfile: "dynamic",
        requestID: "body-req-id-888",
      }),
    })
    expect(conflictTask.status).toBe(400)
    expect(await conflictTask.json()).toMatchObject({
      success: false,
      data: { message: "Conflicting x-opencorvus-request-id header and requestID body values" },
    })

    const conflictDraft = await app.request(`http://localhost/mission/draft?directory=${dir}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": "hdr-draft-1" },
      body: JSON.stringify({
        requestID: "body-draft-2",
        title: "AV-08 Conflict Draft",
        request: "Must reject conflicting request IDs",
        productPillar: "code",
      }),
    })
    expect(conflictDraft.status).toBe(400)
    expect(await conflictDraft.json()).toMatchObject({
      success: false,
      data: { message: "Conflicting x-opencorvus-request-id header and requestID body values" },
    })
  })
})
