import { describe, expect, setDefaultTimeout, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

setDefaultTimeout(30_000)

import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { Session } from "../src/session"
import { Config } from "../src/config/config"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { requireTask } from "../src/engine/store"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { SessionRuntimeContractStore } from "../src/session/runtime-contract"
import {
  persistTaskRootMessageIngressInTransaction,
  reconcileTaskControlPlane,
  TestHooks as TaskControlTestHooks,
} from "../src/engine/task-root-ingress-delivery"
import { EngineArtifactTable, EngineTaskRootIngressTable } from "../src/engine/engine.sql"
import { Database, and, eq } from "../src/storage/db"
import { Identifier } from "../src/id/id"
import { resolveIdempotentRequestID } from "../src/server/error-handler"
import { resolveGoalOwner, createContinuousGoal, readContinuousGoal } from "../src/continuous-goal/store"
import { Bus } from "../src/bus"
import { GlobalBus } from "../src/bus/global"
import { Event as EngineEvent } from "../src/engine/model"
import { assertValidCliBooleanFlags, isJsonRun } from "../src/cli/run-error"
import { ChannelIngressAcceptedTable, ChannelIngressOutcomeTable } from "../src/channel/channel.sql"
import { ChannelIngress } from "../src/channel/ingress"
import { rewindTask } from "../src/engine/rewind"
import { Auth } from "../src/auth"
import { Worktree } from "../src/worktree"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

function mockHeaderContext(headers: Record<string, string | undefined>) {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    req: {
      header(name: string) {
        return lower.get(name.toLowerCase())
      },
    },
  }
}

async function createEstablishedTaskFixture(projectPath: string, title: string, request: string) {
  const config = Config.Info.parse({ prompt_profile: { active: "base" } })
  const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
    projectDirectory: projectPath,
    config,
  })
  const taskID = Identifier.ascending("task")
  const rootSession = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title,
    metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
  })
  const now = Date.now()
  persistTask({
    taskID,
    rootSession,
    now,
    title,
    request,
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision: scheduler.packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: scheduler.packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return { task: requireTask(taskID), rootSession }
}

describe("Round 26 Astra Backend Remediation (Wave 175: DA-01..DA-07, DB-01..DB-11)", () => {
  test("DA-01: SessionRuntimeContractStore occupancy and project-shared TaskControlDriver defer scans until physical release without burning leases", async () => {
    const syntheticSessionID = Identifier.descending("session")
    expect(SessionRuntimeContractStore.isOccupied(syntheticSessionID)).toBe(false)
    let releasedObserved = false
    {
      using _prep = await SessionRuntimeContractStore.claimOrchestratorPreparation(syntheticSessionID)
      expect(SessionRuntimeContractStore.isOccupied(syntheticSessionID)).toBe(true)
      void SessionRuntimeContractStore.whenReleased(syntheticSessionID).then(() => {
        releasedObserved = true
      })
      await Bun.sleep(10)
      expect(releasedObserved).toBe(false)
    }
    await Bun.sleep(10)
    expect(SessionRuntimeContractStore.isOccupied(syntheticSessionID)).toBe(false)
    expect(releasedObserved).toBe(true)

    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const worktree = await Worktree.create({ name: "r26-da01-wt" })
        try {
          const { task, rootSession } = await createEstablishedTaskFixture(
            project.path,
            "DA-01 Task",
            "Initial task request",
          )
          const taskID = task.id
          const messageID = Identifier.ascending("message")
          const msgNow = Date.now()
          await Session.updateMessage({
            id: messageID,
            sessionID: rootSession.id,
            role: "user",
            author: "user",
            agent: "orchestrator",
            time: { created: msgNow },
            model: { providerID: "mock", modelID: "stream" },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: rootSession.id,
            messageID,
            type: "text",
            text: "Queued operator message",
          })
          const ingressID = Database.immediateTransaction((db) =>
            persistTaskRootMessageIngressInTransaction(db, {
              task,
              messageID,
              kind: "operator",
              now: msgNow,
            }),
          )

          let activations = 0
          using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
            runner: async () => {
              activations += 1
              return {}
            },
          })

          // Hold physical Orchestrator preparation on rootSession while a concurrent scan runs.
          {
            using _held = await SessionRuntimeContractStore.claimOrchestratorPreparation(rootSession.id)
            const result = await TaskControlTestHooks.scanTaskControlPlane(taskID, { pass: 0 })
            expect(result.activated).toBe(0)
            expect(typeof result.wakeAt).toBe("number")
            expect(activations).toBe(0)

            // Cross-worktree scan shares the exact same project driver and also preserves zero burned leases.
            await Instance.provide({
              directory: worktree.directory,
              fn: async () => {
                await reconcileTaskControlPlane(taskID)
              },
            })
            expect(activations).toBe(0)

            const dispositions = Database.use((db) =>
              db
                .select()
                .from(EngineArtifactTable)
                .where(
                  and(
                    eq(EngineArtifactTable.task_id, taskID),
                    eq(EngineArtifactTable.kind, "task_root_ingress_disposition"),
                  ),
                )
                .all(),
            )
            expect(dispositions.length).toBe(0)
          }

          // After physical release, scanning activates the queued ingress cleanly.
          const afterRelease = await TaskControlTestHooks.scanTaskControlPlane(taskID, { pass: 0 })
          expect(afterRelease.activated).toBe(1)
          expect(activations).toBe(1)
          const ingressRow = Database.use((db) =>
            db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.id, ingressID)).get(),
          )
          expect(ingressRow?.id).toBe(ingressID)
        } finally {
          await Worktree.remove({ directory: worktree.directory, occurrenceID: worktree.occurrenceID }).catch(() => undefined)
        }
      },
    })
  })

  test("DA-02: task-wide conversation hydrate uses rewind-reserved epoch 1 so clearing rewind expires historical snapshots", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    let taskID = ""
    let rootSessionID = ""
    let firstMsgID = ""
    let firstMsgTime = 0
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { task, rootSession: root } = await createEstablishedTaskFixture(
          project.path,
          "DA-02 Rewind Task",
          "Rewind hydration test",
        )
        rootSessionID = root.id
        taskID = task.id
        const t1 = Date.now() - 5_000
        const t2 = Date.now() - 2_000
        firstMsgTime = t1
        firstMsgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: firstMsgID,
          sessionID: root.id,
          role: "user",
          author: "user",
          agent: "orchestrator",
          time: { created: t1 },
          model: { providerID: "mock", modelID: "stream" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: root.id,
          messageID: firstMsgID,
          type: "text",
          text: "First turn",
        })
        const secondMsgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: secondMsgID,
          sessionID: root.id,
          role: "user",
          author: "user",
          agent: "orchestrator",
          time: { created: t2 },
          model: { providerID: "mock", modelID: "stream" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: root.id,
          messageID: secondMsgID,
          type: "text",
          text: "Second turn",
        })
        await rewindTask({
          taskID,
          anchor: { kind: "message", sessionID: root.id, messageID: firstMsgID },
        })
      },
    })

    const headers = PROJECT_HEADERS(project.path)
    const hydrateDuringRewind = await app.request(`http://localhost/task/${taskID}/conversation`, { headers })
    expect(hydrateDuringRewind.status).toBe(200)
    const hydrateJson = (await hydrateDuringRewind.json()) as {
      liveEpoch: number
      lastLiveSequence: number
      transcript: unknown[]
    }
    expect(hydrateJson.liveEpoch).toBe(1)
    expect(hydrateJson.lastLiveSequence).toBe(0)
    expect(hydrateJson.transcript.length).toBe(1)

    const clearRes = await app.request(`http://localhost/task/${taskID}/rewind/clear`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "{}",
    })
    expect(clearRes.status).toBe(200)

    const resumeAfterClear = await app.request(
      `http://localhost/task/${taskID}/conversation/session/${rootSessionID}?after_live_epoch=${hydrateJson.liveEpoch}&after_live_sequence=${hydrateJson.lastLiveSequence}`,
      { headers },
    )
    expect(resumeAfterClear.status).toBe(200)
    const resumeJson = (await resumeAfterClear.json()) as {
      liveEpoch: number
      transcriptMode: string
      transcript: unknown[]
    }
    expect(resumeJson.transcriptMode).toBe("snapshot")
    expect(resumeJson.liveEpoch).toBeGreaterThan(1)
    expect(resumeJson.transcript.length).toBe(2)
  })

  test("DA-03 / DB-01: resolveIdempotentRequestID normalizes x-opencorvus-request-id, Idempotency-Key, X-Request-Id, and body requestID uniformly", () => {
    expect(resolveIdempotentRequestID(mockHeaderContext({ "Idempotency-Key": "idem-1" }))).toBe("idem-1")
    expect(resolveIdempotentRequestID(mockHeaderContext({ "X-Request-Id": "req-2" }))).toBe("req-2")
    expect(
      resolveIdempotentRequestID(
        mockHeaderContext({
          "x-opencorvus-request-id": "same-id",
          "Idempotency-Key": "same-id",
          "X-Request-Id": "same-id",
        }),
        "same-id",
      ),
    ).toBe("same-id")

    for (const bad of [
      () => resolveIdempotentRequestID(mockHeaderContext({ "Idempotency-Key": "   " })),
      () => resolveIdempotentRequestID(mockHeaderContext({ "X-Request-Id": "a,b" })),
      () =>
        resolveIdempotentRequestID(
          mockHeaderContext({ "Idempotency-Key": "id-a", "X-Request-Id": "id-b" }),
        ),
      () =>
        resolveIdempotentRequestID(
          mockHeaderContext({ "Idempotency-Key": "id-a" }),
          "id-b",
        ),
    ]) {
      expect(bad).toThrow()
    }
  })

  test("DA-04 & DB-10: positive-length whitespace-only JSON bodies return 400 on optional-body actions while exact zero-byte bodies succeed", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const headers = PROJECT_HEADERS(project.path)

    let sessionID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const s = await Session.create({ kind: "assistant", title: "DA-04 Session" })
        sessionID = s.id
      },
    })

    for (const payload of ["   ", "\t\n", "{", JSON.stringify({ unexpected: 1 })]) {
      const abortRes = await app.request(`http://localhost/session/${sessionID}/abort`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: payload,
      })
      expect(abortRes.status).toBe(400)

      const restartRes = await app.request(`http://localhost/channel/runtime/restart`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: payload,
      })
      expect(restartRes.status).toBe(400)
    }

    const emptyAbort = await app.request(`http://localhost/session/${sessionID}/abort`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "",
    })
    expect(emptyAbort.status).toBe(200)

    const emptyRestart = await app.request(`http://localhost/channel/runtime/restart`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "",
    })
    expect(emptyRestart.status).toBe(200)
  })

  test("DA-05: unknown query parameters are rejected with 400 on session abort, fork, summarize, and rewind", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const headers = { ...PROJECT_HEADERS(project.path), "Content-Type": "application/json" }
    let sessionID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const s = await Session.create({ kind: "assistant", title: "DA-05 Session" })
        sessionID = s.id
      },
    })

    const cases: Array<[string, Record<string, unknown>]> = [
      [`/session/${sessionID}/abort?extra=1`, {}],
      [`/session/${sessionID}/fork?extra=1`, {}],
      [`/session/${sessionID}/summarize?extra=1`, { providerID: "mock", modelID: "stream" }],
      [`/session/${sessionID}/rewind?extra=1`, { targetMessageID: "msg_target" }],
    ]
    for (const [route, body] of cases) {
      const res = await app.request(`http://localhost${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(400)
    }
  })

  test("DA-06: POST /session/:id/abort between turns pauses an active standalone chat continuous goal with owner_cancelled", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    let sessionID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const s = await Session.create({ kind: "assistant", title: "DA-06 Goal Chat" })
        sessionID = s.id
        const owner = resolveGoalOwner({ kind: "chat", id: s.id })
        const created = createContinuousGoal(
          owner,
          { requestID: "r26-da06-create", objective: "Keep iterating", turnBudget: 2 },
          "user",
        )
        expect(created.status).toBe("active")
      },
    })

    const abortRes = await app.request(`http://localhost/session/${sessionID}/abort`, {
      method: "POST",
      headers: { ...PROJECT_HEADERS(project.path), "Content-Type": "application/json" },
      body: "{}",
    })
    expect(abortRes.status).toBe(200)
    expect(await abortRes.json()).toBe(true)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const after = readContinuousGoal(resolveGoalOwner({ kind: "chat", id: sessionID }))
        expect(after?.status).toBe("paused")
        expect(after?.reason).toBe("owner_cancelled")
      },
    })
  })

  test("DA-07: Bus.waitForPendingPublication waits for durable task.stop.requested delivery to GlobalBus before subsequent events", async () => {
    await using project = await tmpdir({ git: true })
    const seen: string[] = []
    const onGlobal = (event: { payload: { type: string } }) => {
      if (event.payload.type === EngineEvent.TaskStopRequested.type || event.payload.type === "r26.sentinel") {
        seen.push(event.payload.type)
      }
    }
    GlobalBus.on("event", onGlobal)
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const taskID = Identifier.descending("task")
          let pub!: Bus.Publication
          Database.immediateTransaction(() => {
            pub = Bus.publishOwnedInTransaction(EngineEvent.TaskStopRequested, {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 1,
              actor: "user",
              surface: "api",
              reason: "DA-07 ordering check",
              summary: "Stop requested: DA-07 ordering check",
            })
          })
          await Bus.waitForPendingPublication(pub)
          GlobalBus.emit("event", {
            directory: project.path,
            payload: { type: "r26.sentinel", properties: {} },
          })
          expect(seen).toEqual([EngineEvent.TaskStopRequested.type, "r26.sentinel"])
        },
      })
    } finally {
      GlobalBus.off("event", onGlobal)
    }
  })

  test("DB-02: DELETE /project/current and DELETE /project/:projectID reject unknown query fields with 400 and preserve the project", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const headers = { ...PROJECT_HEADERS(project.path), "Content-Type": "application/json" }
    const currentRes = await app.request("http://localhost/project/current", { headers: PROJECT_HEADERS(project.path) })
    expect(currentRes.status).toBe(200)
    const current = (await currentRes.json()) as { id: string }

    const delCurrent = await app.request("http://localhost/project/current?r26=1", {
      method: "DELETE",
      headers,
      body: JSON.stringify({ surface: "api", reason: "reject extra query" }),
    })
    expect(delCurrent.status).toBe(400)

    const delByID = await app.request(`http://localhost/project/${encodeURIComponent(current.id)}?r26=1`, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ surface: "api", reason: "reject extra query" }),
    })
    expect(delByID.status).toBe(400)

    const stillPresent = await app.request("http://localhost/project/current", { headers: PROJECT_HEADERS(project.path) })
    expect(stillPresent.status).toBe(200)
    expect(((await stillPresent.json()) as { id: string }).id).toBe(current.id)
  })

  test("DB-03: Auth PUT enforces strict schema & empty query, and Auth DELETE enforces empty body & empty query", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const providerID = `r26-auth-${Date.now()}`
    const headers = { ...PROJECT_HEADERS(project.path), "Content-Type": "application/json" }

    try {
      const putUnknownField = await app.request(`http://localhost/auth/${providerID}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ type: "api", key: "synthetic-key-r26", extra: 1 }),
      })
      expect(putUnknownField.status).toBe(400)

      const putUnknownQuery = await app.request(`http://localhost/auth/${providerID}?r26=1`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ type: "api", key: "synthetic-key-r26" }),
      })
      expect(putUnknownQuery.status).toBe(400)

      const putValid = await app.request(`http://localhost/auth/${providerID}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ type: "api", key: "synthetic-key-r26" }),
      })
      expect(putValid.status).toBe(200)

      for (const [url, body] of [
        [`http://localhost/auth/${providerID}`, "{"],
        [`http://localhost/auth/${providerID}`, JSON.stringify({ r26: 1 })],
        [`http://localhost/auth/${providerID}`, "   "],
        [`http://localhost/auth/${providerID}?r26=1`, ""],
      ] as const) {
        const res = await app.request(url, { method: "DELETE", headers, body })
        expect(res.status).toBe(400)
        expect(await Auth.get(providerID)).toMatchObject({ type: "api", key: "synthetic-key-r26" })
      }

      const delValid = await app.request(`http://localhost/auth/${providerID}`, {
        method: "DELETE",
        headers: PROJECT_HEADERS(project.path),
      })
      expect(delValid.status).toBe(200)
      expect(await Auth.get(providerID)).toBeUndefined()
    } finally {
      await Auth.remove(providerID).catch(() => undefined)
    }
  })

  test("DB-04 & DB-11: strict-command boolean pre-parser rejects malformed/conflicting forms and session ls alias is removed from formatter", () => {
    expect(() => assertValidCliBooleanFlags(["--strict-command=wrong", "project"])).toThrow(
      'Invalid --strict-command value "wrong": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["--strict-command", "--no-strict-command", "project"])).toThrow(
      "Conflicting --strict-command values: specify true or false, not both",
    )
    expect(() => assertValidCliBooleanFlags(["--strict-command=true", "project"])).not.toThrow()
    expect(isJsonRun(["session", "list", "--format", "json"])).toBe(true)
    expect(isJsonRun(["session", "ls", "--format", "json"])).toBe(false)
  })

  test("DB-05: ChannelIngress.inspect and GET /channel/message/:platform/:requestID return 200 for retained input/effect/outcome fields", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const requestID = `r26-ch-${Date.now()}`
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const acceptedID = Identifier.ascending("call")
        Database.immediateTransaction((db) => {
          db.insert(ChannelIngressAcceptedTable)
            .values({
              id: acceptedID,
              project_id: Instance.project.id,
              platform: "slack",
              request_id: requestID,
              effect: { kind: "control" },
              input: { channel: "r26", thread: "local", text: "R26-DB05" },
              time_created: now,
            })
            .run()
          db.insert(ChannelIngressOutcomeTable)
            .values({
              request_id: acceptedID,
              result: { ok: true, messageID: "msg_r26" },
              time_created: now,
            })
            .run()
        })
        const direct = ChannelIngress.inspect({ platform: "slack", requestID, field: "input" })
        expect(direct.requestID).toBe(requestID)
        expect(direct.body.field).toBe("input")
        expect(Buffer.from(direct.body.data, "base64").toString("utf8")).toContain("R26-DB05")
      },
    })

    for (const suffix of ["", "?field=effect", "?field=outcome&limit=1", "?byteOffset=0&field=input"]) {
      const res = await app.request(`http://localhost/channel/message/slack/${requestID}${suffix}`, {
        headers: PROJECT_HEADERS(project.path),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { requestID: string; body: { data: string; totalBytes: number } }
      expect(body.requestID).toBe(requestID)
      expect(body.body.totalBytes).toBeGreaterThan(0)
    }
  })

  test("DB-06 & DB-07: OPENCORVUS_DISABLE_PROJECT_CONFIG=1 rejects all project-scoped config, MCP, capability, skill mount, and skill import writes with 400", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const prev = process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
    try {
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      const headers = { ...PROJECT_HEADERS(project.path), "Content-Type": "application/json" }

      const requests: Array<{ method: string; url: string; body: Record<string, unknown> }> = [
        { method: "PATCH", url: "http://localhost/config", body: { username: "r26-disabled" } },
        {
          method: "POST",
          url: "http://localhost/mcp",
          body: { name: "r26stdio", config: { type: "local", command: ["echo", "hi"], enabled: true } },
        },
        {
          method: "PATCH",
          url: "http://localhost/work/capability",
          body: { kind: "policy", domain: "mcp_servers", policy: "explicit" },
        },
        {
          method: "PATCH",
          url: "http://localhost/skill/mount",
          body: {
            scope: "project",
            expertSquadID: "dynamic",
            agentID: "orchestrator",
            defaultSkillRef: "default/skill/archify",
            override: true,
          },
        },
        {
          method: "POST",
          url: "http://localhost/skill/import-file",
          body: {
            filename: "SKILL.md",
            sourceName: "receipt-r26",
            content: "---\nname: receipt-r26\ndescription: Local receipt\n---\nReturn value.\n",
          },
        },
      ]

      for (const req of requests) {
        const res = await app.request(req.url, {
          method: req.method,
          headers,
          body: JSON.stringify(req.body),
        })
        expect(res.status).toBe(400)
        expect(JSON.stringify(await res.json())).toContain("OPENCORVUS_DISABLE_PROJECT_CONFIG")
      }

      const projectConfigExists = await fs
        .stat(path.join(project.path, ".opencorvus", "opencorvus.jsonc"))
        .then(() => true)
        .catch(() => false)
      expect(projectConfigExists).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
      else process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = prev
    }
  })

  test("DB-08 & DB-09: adjacent capability, config, squad, skill, provider, channel, and RSI stream routes reject unknown query keys with 400", async () => {
    await using project = await tmpdir({ git: true })
    const app = Server.App()
    const projHeaders = PROJECT_HEADERS(project.path)
    const jsonHeaders = { ...projHeaders, "Content-Type": "application/json" }

    const cases: Array<{ method: string; url: string; headers: Record<string, string>; body?: string }> = [
      { method: "GET", url: "http://localhost/chat/capability?r26=1", headers: projHeaders },
      { method: "PATCH", url: "http://localhost/chat/capability?r26=1", headers: jsonHeaders, body: JSON.stringify({ kind: "policy", domain: "mcp_servers", policy: "explicit" }) },
      { method: "GET", url: "http://localhost/work/capability?r26=1", headers: projHeaders },
      { method: "PATCH", url: "http://localhost/work/capability?r26=1", headers: jsonHeaders, body: JSON.stringify({ kind: "policy", domain: "mcp_servers", policy: "explicit" }) },
      { method: "PATCH", url: "http://localhost/config?r26=1", headers: jsonHeaders, body: JSON.stringify({ username: "x" }) },
      { method: "PATCH", url: "http://localhost/global/config?r26=1", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "x" }) },
      { method: "POST", url: "http://localhost/expert-squad/install-payload?r26=1", headers: jsonHeaders, body: JSON.stringify({ id: "frontend-innovate", installationScope: "project" }) },
      { method: "POST", url: "http://localhost/skill/import-file?r26=1", headers: jsonHeaders, body: JSON.stringify({ filename: "SKILL.md", content: "x" }) },
      { method: "PATCH", url: "http://localhost/skill/mount?r26=1", headers: jsonHeaders, body: JSON.stringify({ scope: "project", expertSquadID: "dynamic", agentID: "orchestrator", defaultSkillRef: "default/skill/archify", override: true }) },
      { method: "POST", url: "http://localhost/skill/mount/batch?r26=1", headers: jsonHeaders, body: JSON.stringify({ defaultSkillRef: "default/skill/archify", override: true }) },
      { method: "GET", url: "http://localhost/provider/auth?r26=1", headers: projHeaders },
      { method: "GET", url: "http://localhost/global/providers/auth?r26=1", headers: {} },
      { method: "POST", url: "http://localhost/provider/r26/test?r26=1", headers: jsonHeaders, body: JSON.stringify({ modelID: "echo" }) },
      { method: "POST", url: "http://localhost/global/providers/r26/test?r26=1", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelID: "echo" }) },
      { method: "POST", url: "http://localhost/channel/message?r26=1", headers: jsonHeaders, body: JSON.stringify({ platform: "slack", channel: "c", thread: "t", text: "hi" }) },
      { method: "POST", url: "http://localhost/channel/delivery?r26=1", headers: jsonHeaders, body: JSON.stringify({ platform: "slack", command: { kind: "pending", after: 0 } }) },
    ]

    for (const item of cases) {
      const res = await app.request(item.url, {
        method: item.method,
        headers: item.headers,
        ...(item.body !== undefined ? { body: item.body } : {}),
      })
      expect(res.status).toBe(400)
    }

    for (const streamURL of [
      "http://localhost/gateway/rsi/conversations/corr_missing_r26/stream?extra=1",
      "http://localhost/global/rsi/conversations/corr_missing_r26/stream?extra=1",
    ]) {
      const res = await app.request(streamURL, { headers: projHeaders })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error?: { code?: string } }
      expect(body.error?.code).toBe("invalid_request")
    }
  })
})
