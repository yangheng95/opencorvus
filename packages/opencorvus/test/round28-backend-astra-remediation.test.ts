import { describe, expect, setDefaultTimeout, test } from "bun:test"
import path from "node:path"

setDefaultTimeout(30_000)

import { Instance } from "../src/project/instance"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { Message, Session, SessionStatus } from "../src/session"
import { Database, eq } from "../src/storage/db"
import { MessageTable, SessionTable } from "../src/session/session.sql"
import { Identifier } from "../src/id/id"
import { Worktree } from "../src/worktree"
import { Bus } from "../src/bus"
import { GlobalBus, matchesGlobalEventDirectory, type GlobalEvent } from "../src/bus/global"
import { createProjectEventSSEListener } from "../src/server/routes/app"
import { Event as EngineEvent } from "../src/engine/model"
import { EngineProtocol } from "../src/engine/protocol"
import { EngineService } from "../src/task-api"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { ProtocolStore } from "../src/protocol/store"
import { ControlMessage } from "../src/control/message"
import { PanelMessageStreamEvent } from "../src/control/message-schema"
import {
  assertValidCliBooleanFlags,
  executionInvocation,
} from "../src/cli/run-error"
import { interactive } from "../src/cli/cmd/interactive"
import { ensureMissionSession, firstMissionWakeID } from "../src/mission/session"
import { resolveMissionLaunchExpertSquadIDs } from "../src/mission/expert-squad-authority"
import { ArtifactSpaceEntryTable } from "../src/artifact-space/artifact-space.sql"
import { listArtifactSpace, setArtifactSpacePin } from "../src/artifact-space/query"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 28 Astra Backend & CLI Remediation (Wave 179: DI-01..DI-06, DJ-02..DJ-05, DJ-08, DK-02-BE)", () => {
  test("DI-01: Opening a project with an unsettled task.stop.requested reconciles outside exclusive init turn without deadlocking status reads", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    let taskID = ""
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DI-01 pending stop task" })
        taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: session.id,
              title: "DI-01 pending stop task",
              request: "Verify cold open with pending stop does not deadlock",
              priority: "normal",
              source: "api",
              product_pillar: "code",
              time_created: now,
            })
            .run()
          EngineProtocol.emitInTransaction(
            EngineEvent.TaskStopRequested,
            {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 0,
              actor: "user",
              surface: "api",
              reason: "DI-01 cold stop",
              summary: "Stop requested: DI-01 cold stop",
            },
            {
              source: "task.cancel",
              correlationID: "di01-cold-stop",
            },
          )
        })
        await Instance.dispose()
      },
    })

    // Re-open the project lazily via full InstanceBootstrap (runtime route path)
    // and verify GET /session/status responds promptly without init-turn deadlock!
    const startedAt = Date.now()
    const [bootOk, statusRes] = await Promise.all([
      Instance.provide({
        directory: tmp.path,
        init: InstanceBootstrap,
        fn: async () => true,
      }),
      app.request("/session/status", {
        method: "GET",
        headers: PROJECT_HEADERS(tmp.path),
      }),
    ])
    const elapsedMs = Date.now() - startedAt
    expect(bootOk).toBe(true)
    expect(statusRes.status).toBe(200)
    expect(elapsedMs).toBeLessThan(10_000)

    // Allow deferred post-init reconciliation to settle cleanly
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const deadline = Date.now() + 8_000
        let settled = false
        while (Date.now() < deadline) {
          const row = Database.use((db) =>
            db.select().from(ProtocolEventTable)
              .where(eq(ProtocolEventTable.aggregate_id, taskID))
              .all(),
          )
          if (row.some((event) => event.type === EngineEvent.TaskStopSettled.type)) {
            settled = true
            break
          }
          await Bun.sleep(100)
        }
        expect(settled).toBe(true)
      },
    })
  })

  test("DI-02: Replaying a first-launch POST /mission/wake after Mission deletion returns 410 instead of 500 UNIQUE constraint failed", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const requestID = "di02-first-wake"
        const missionID = firstMissionWakeID(requestID)
        const heldExpertSquadIDs = await resolveMissionLaunchExpertSquadIDs({
          projectDirectory: tmp.path,
          productPillar: "code",
        })
        const missionSession = await ensureMissionSession({
          missionID,
          defaultCwd: tmp.path,
          productPillar: "code",
          heldExpertSquadIDs,
        })
        const delRes = await app.request(`/mission/${missionID}`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ surface: "api", reason: "DI-02 delete test" }),
        })
        expect(delRes.status).toBe(200)

        // Replay first-launch wake (omitting missionID) with same requestID -> must return 410 (NEVER 500!)
        const replayRes = await app.request("/mission/wake", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({
            productPillar: "code",
            text: "simple mission",
            requestID,
          }),
        })
        expect(replayRes.status).toBe(410)
        const replayBody = (await replayRes.json()) as { name?: string; data?: { sessionID?: string } }
        expect(replayBody.name).toBe("ProjectConversationCreationUnavailableError")
        expect(replayBody.data?.sessionID).toBe(missionSession.id)

        // Explicit deleted missionID still returns 404 NotFoundError
        const explicitRes = await app.request("/mission/wake", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({
            missionID,
            productPillar: "code",
            text: "explicit deleted",
            requestID: "di02-explicit-check",
          }),
        })
        expect(explicitRes.status).toBe(404)
      },
    })
  })

  test("DI-03: POST /panel/message/stream emits a valid terminal error SSE event with message field when execution is interrupted", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DI-03 stream interruption" })
        const requestID = "di03-stream-interrupted"
        const input = { surface: "panel" as const, sessionID: session.id, text: "WAIT", request_id: requestID }
        const identity = {
          key: JSON.stringify([Instance.project.id, "panel", session.id, "", requestID]),
          requestID,
          surface: "panel",
          fingerprint: "will-match-via-admit",
        }
        // Admit a durable user message via ControlMessage.admit's exact identity path using a settled interrupted reply
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const now = Date.now()
        // Use a real ControlMessage.admit on a pre-aborted signal or direct message+protocol rows matching real fingerprint
        const { createHash } = await import("node:crypto")
        const { canonicalJSONValue } = await import("../src/util/canonical-digest")
        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify(
              canonicalJSONValue({
                surface: "panel",
                sessionID: session.id,
                taskID: null,
                model: null,
                text: "WAIT",
                attachments: [],
                channel: null,
                thread: null,
                user_id: null,
                source: null,
                allow_create: true,
              }),
            ),
          )
          .digest("hex")
        identity.fingerprint = fingerprint

        const userInfo = {
          id: userID,
          sessionID: session.id,
          role: "user" as const,
          author: "user" as const,
          time: { created: now },
          agent: "control",
          model: { providerID: "mock", modelID: "mock" },
          extra: { controlRequest: identity },
        }
        const assistantInfo = {
          id: assistantID,
          sessionID: session.id,
          role: "assistant" as const,
          parentID: userID,
          author: "assistant" as const,
          agent: "control",
          modelID: "mock",
          providerID: "mock",
          mode: "control",
          path: { cwd: tmp.path, root: tmp.path },
          time: { created: now + 1, completed: now + 2 },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "error" as const,
          error: new Message.AbortedError({ message: "Operator aborted DI-03 stream" }).toObject(),
        }
        Database.immediateTransaction((db) => {
          db.insert(MessageTable).values({ id: userID, session_id: session.id, time_created: now, time_updated: now, data: userInfo }).run()
          db.insert(MessageTable).values({ id: assistantID, session_id: session.id, time_created: now + 1, time_updated: now + 2, data: assistantInfo }).run()
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "control.request.accepted",
            aggregate: "session",
            aggregate_id: session.id,
            source: "control.message",
            correlation_id: identity.key,
            payload: { requestID, surface: "panel", key: identity.key, fingerprint, messageID: userID },
          })
        })

        const streamRes = await app.request("/panel/message/stream", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": requestID,
          },
          body: JSON.stringify(input),
        })
        expect(streamRes.status).toBe(200)
        const raw = await streamRes.text()
        const frames = raw
          .split("\n\n")
          .map((block) => block.trim())
          .filter((block) => block.startsWith("data:"))
          .map((block) => PanelMessageStreamEvent.parse(JSON.parse(block.slice(5).trim())))
        expect(frames.length).toBe(2)
        expect(frames[0]!.type).toBe("start")
        expect(frames[1]!.type).toBe("error")
        if (frames[1]!.type === "error") {
          expect(frames[1]!.message).toContain("aborted")
        }
      },
    })
  })

  test("DI-04: Physical deletion preserves immutable control.request.accepted fact for both implicit and explicit sessions (409 conflict / 410 deleted)", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const { createHash } = await import("node:crypto")
        const { canonicalJSONValue } = await import("../src/util/canonical-digest")
        const seedControlAcceptance = (sessionID: string, explicitSessionID: string | null, requestID: string, text: string) => {
          const key = JSON.stringify([Instance.project.id, "panel", explicitSessionID ?? "", "", requestID])
          const fingerprint = createHash("sha256")
            .update(
              JSON.stringify(
                canonicalJSONValue({
                  surface: "panel",
                  sessionID: explicitSessionID,
                  taskID: null,
                  model: null,
                  text,
                  attachments: [],
                  channel: null,
                  thread: null,
                  user_id: null,
                  source: null,
                  allow_create: true,
                }),
              ),
            )
            .digest("hex")
          const messageID = Identifier.ascending("message")
          Database.immediateTransaction(() => {
            ProtocolStore.appendEventInTransaction({
              kind: "event",
              type: "control.request.accepted",
              aggregate: "session",
              aggregate_id: sessionID,
              source: "control.message",
              correlation_id: key,
              payload: { requestID, surface: "panel", key, fingerprint, messageID },
            })
          })
        }

        // Case 1: Implicit auto-created owner physically deleted
        const implicitOwner = await Session.create({ kind: "assistant", title: "DI-04 implicit owner" })
        seedControlAcceptance(implicitOwner.id, null, "di04-implicit", "one")
        const delImplicit = await app.request(`/session/${implicitOwner.id}`, {
          method: "DELETE",
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(delImplicit.status).toBe(200)

        const implicitConflict = await app.request("/panel/message", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json", "Idempotency-Key": "di04-implicit" },
          body: JSON.stringify({ surface: "panel", text: "two" }),
        })
        expect(implicitConflict.status).toBe(409)
        expect(((await implicitConflict.json()) as { name?: string }).name).toBe("ControlMessageRequestConflictError")

        const implicitReplay = await app.request("/panel/message", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json", "Idempotency-Key": "di04-implicit" },
          body: JSON.stringify({ surface: "panel", text: "one" }),
        })
        expect(implicitReplay.status).toBe(410)
        expect(((await implicitReplay.json()) as { name?: string }).name).toBe("ControlMessageOwnerDeletedError")

        // Case 2: Explicit sessionID owner physically deleted (must NOT return 404!)
        const explicitOwner = await Session.create({ kind: "assistant", title: "DI-04 explicit owner" })
        seedControlAcceptance(explicitOwner.id, explicitOwner.id, "di04-explicit", "alpha")
        const delExplicit = await app.request(`/session/${explicitOwner.id}`, {
          method: "DELETE",
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(delExplicit.status).toBe(200)

        const explicitConflict = await app.request("/panel/message", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json", "Idempotency-Key": "di04-explicit" },
          body: JSON.stringify({ surface: "panel", sessionID: explicitOwner.id, text: "beta" }),
        })
        expect(explicitConflict.status).toBe(409)
        expect(((await explicitConflict.json()) as { name?: string }).name).toBe("ControlMessageRequestConflictError")

        const explicitReplay = await app.request("/panel/message", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json", "Idempotency-Key": "di04-explicit" },
          body: JSON.stringify({ surface: "panel", sessionID: explicitOwner.id, text: "alpha" }),
        })
        expect(explicitReplay.status).toBe(410)
        expect(((await explicitReplay.json()) as { name?: string }).name).toBe("ControlMessageOwnerDeletedError")
      },
    })
  })

  test("DI-05: POST /session/provision accepts header-only Idempotency-Key / X-Request-Id without redundant body.requestID", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    let provisionedDir = ""
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const res1 = await app.request("/session/provision", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "di05-header-only",
          },
          body: JSON.stringify({ title: "DI-05 provisioned" }),
        })
        expect(res1.status).toBe(200)
        const s1 = (await res1.json()) as { id: string; directory: string }
        provisionedDir = s1.directory

        const res2 = await app.request("/session/provision", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "X-Request-Id": "di05-header-only",
          },
          body: JSON.stringify({ title: "DI-05 provisioned" }),
        })
        expect(res2.status).toBe(200)
        const s2 = (await res2.json()) as { id: string }
        expect(s2.id).toBe(s1.id)

        // Missing both header and body requestID returns 400
        const missingRes = await app.request("/session/provision", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ title: "missing id" }),
        })
        expect(missingRes.status).toBe(400)

        // Mismatch between header and body returns 400
        const mismatchRes = await app.request("/session/provision", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "di05-header-a",
          },
          body: JSON.stringify({ requestID: "di05-body-b", title: "mismatch" }),
        })
        expect(mismatchRes.status).toBe(400)
      },
    })
    if (provisionedDir) {
      await Instance.provide({
        directory: provisionedDir,
        fn: async () => {
          await Instance.dispose()
        },
      }).catch(() => undefined)
    }
  })

  test("DI-06: task.stop.requested carries child worktree audienceDirectories so child /event sees stop request once without duplicating /global/event", async () => {
    await using tmp = await tmpdir({ git: true })
    await using foreignTmp = await tmpdir({ git: true })
    let workerDir = ""
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        EngineService.init()
        const wt = await Worktree.create({ name: "di06-worker-wt" })
        workerDir = wt.directory
        const rootSession = await Session.create({ kind: "assistant", title: "DI-06 root" })
        let childSessionID = ""
        let childUserMsgID = ""
        await Instance.provide({
          directory: workerDir,
          fn: async () => {
            const child = await Session.create({ kind: "delegated-worker", parentID: rootSession.id, title: "DI-06 worker" })
            childSessionID = child.id
            childUserMsgID = Identifier.ascending("message")
            await Session.updateMessage({
              id: childUserMsgID,
              sessionID: childSessionID,
              role: "user",
              agent: "build",
              author: "user",
              time: { created: Date.now() },
              model: { providerID: "openai", modelID: "gpt-4o" },
            } as Message.User)
          },
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "DI-06 multi-worktree stop",
              request: "Verify audienceDirectories routing",
              priority: "normal",
              source: "api",
              product_pillar: "code",
              time_created: now,
            })
            .run()
        })

        const globalSeen: string[] = []
        const workerSseWrites: Array<{ type?: string; properties?: { taskID?: string; sessionID?: string } }> = []
        const foreignSeen: string[] = []
        const workerSseListener = createProjectEventSSEListener({
          directory: workerDir,
          write: async (data) => {
            const parsed = JSON.parse(data) as { type?: string; properties?: { taskID?: string; sessionID?: string } }
            if (
              (parsed.type === EngineEvent.TaskStopRequested.type && parsed.properties?.taskID === taskID) ||
              (parsed.type === SessionStatus.Event.Status.type && parsed.properties?.sessionID === childSessionID)
            ) {
              workerSseWrites.push(parsed)
            }
          },
          closeAfterDelivery: () => {},
        })
        const onGlobal = (e: GlobalEvent) => {
          if (e.payload.type === EngineEvent.TaskStopRequested.type && (e.payload.properties as { taskID?: string }).taskID === taskID) {
            globalSeen.push(e.payload.type)
          }
        }
        const onWorker = (e: GlobalEvent) => {
          workerSseListener(e)
        }
        const onForeign = (e: GlobalEvent) => {
          if (e.payload.type === EngineEvent.TaskStopRequested.type) {
            foreignSeen.push(e.payload.type)
          }
        }
        GlobalBus.on("event", onGlobal)
        GlobalBus.on("event", onWorker, {
          matches: (event) => matchesGlobalEventDirectory(event, workerDir),
        })
        GlobalBus.on("event", onForeign, {
          matches: (event) => matchesGlobalEventDirectory(event, foreignTmp.path),
        })
        try {
          let stopPub: Bus.Publication | undefined
          Database.immediateTransaction(() => {
            stopPub = Bus.publishOwnedInTransaction(EngineEvent.TaskStopRequested, {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 0,
              actor: "user",
              surface: "api",
              reason: "DI-06 child worktree test",
              summary: "Stop requested: DI-06 child worktree test",
            })
          })
          if (stopPub) Bus.trackPendingPublicationDrain(`task-stop:${taskID}`, stopPub)
          await stopPub
          await Bus.waitForNamedPublicationDrain(`task-stop:${taskID}`)

          // Now child publishes terminal/aborted status from workerDir
          await Instance.provide({
            directory: workerDir,
            fn: async () => {
              SessionStatus.set(
                childSessionID,
                { type: "terminal", reason: "aborted" },
                { inputMessageID: childUserMsgID, taskID },
              )
              await Bun.sleep(250)
            },
          })
        } finally {
          GlobalBus.off("event", onGlobal)
          GlobalBus.off("event", onWorker)
          GlobalBus.off("event", onForeign)
        }

        expect(globalSeen).toEqual([EngineEvent.TaskStopRequested.type])
        const workerSeen = workerSseWrites.map((item) => item.type)
        expect(workerSeen[0]).toBe(EngineEvent.TaskStopRequested.type)
        expect(workerSeen).toContain(SessionStatus.Event.Status.type)
        expect(foreignSeen).toEqual([])
      },
    })
    if (workerDir) {
      await Instance.provide({
        directory: workerDir,
        fn: async () => {
          await Instance.dispose()
        },
      }).catch(() => undefined)
    }
  })

  test("DJ-02: Optional JSON writes reject nonempty text/plain payloads with 400 while preserving empty 0-byte optional requests", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Nonempty text/plain on optional JSON route POST /coding/chat/session must be rejected 400!
        const plainJsonRes = await app.request("/coding/chat/session", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "text/plain" },
          body: JSON.stringify({ requestID: "dj02-plain-text", title: "Should reject" }),
        })
        expect(plainJsonRes.status).toBe(400)

        const plainMalformedRes = await app.request("/coding/chat/session", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "text/plain" },
          body: "not-json",
        })
        expect(plainMalformedRes.status).toBe(400)

        const plainSpaceRes = await app.request("/coding/chat/session", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "text/plain" },
          body: " ",
        })
        expect(plainSpaceRes.status).toBe(400)

        // Truly empty 0-byte request on optional JSON route still succeeds (201)
        const emptyRes = await app.request("/coding/chat/session", {
          method: "POST",
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(emptyRes.status).toBe(201)
      },
    })
  })

  test("DJ-03: POST /coding/chat/session and POST /coding/work/session honor standard retry headers and reject mismatches", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        for (const route of ["/coding/chat/session", "/coding/work/session"] as const) {
          const key = `dj03-${route.includes("work") ? "work" : "chat"}`
          const r1 = await app.request(route, {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify({ title: `Title ${key}` }),
          })
          expect(r1.status).toBe(201)
          const b1 = (await r1.json()) as { session: { id: string } }

          const r2 = await app.request(route, {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "X-Request-Id": key,
            },
            body: JSON.stringify({ title: `Title ${key}` }),
          })
          expect(r2.status).toBe(201)
          const b2 = (await r2.json()) as { session: { id: string } }
          expect(b2.session.id).toBe(b1.session.id)

          const mismatch = await app.request(route, {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "X-Request-Id": `${key}-header`,
            },
            body: JSON.stringify({ requestID: `${key}-body`, title: `Title ${key}` }),
          })
          expect(mismatch.status).toBe(400)
        }
      },
    })
  })

  test("DJ-04 & DJ-05: CLI short boolean alias conflicts, duplicate print spans, and tri-state --no-print/--print=false enforcement", async () => {
    // DJ-04: single-letter boolean alias conflicts
    expect(() => assertValidCliBooleanFlags(["run", "-c", "--no-last", "hello"])).toThrow(/Conflicting --continue values/i)
    expect(() => assertValidCliBooleanFlags(["run", "-c", "--last=false", "hello"])).toThrow(/Conflicting --continue values/i)
    expect(() => assertValidCliBooleanFlags(["run", "--continue=false", "-c", "hello"])).toThrow(/Conflicting --continue values/i)
    expect(() => assertValidCliBooleanFlags(["run", "-q", "--no-quiet", "hello"])).toThrow(/Conflicting --quiet values/i)
    expect(() => assertValidCliBooleanFlags(["-p=invalid", "hello"])).toThrow(/Invalid -p value/i)
    expect(() => assertValidCliBooleanFlags(["-p", "--no-print", "hello"])).toThrow(/Conflicting --print values/i)

    // Duplicate enabled print flags strip ALL print spans cleanly
    const dupPrint = executionInvocation(["-p", "--print", "hello"])
    expect(dupPrint.args).toEqual(["run", "hello"])

    // DJ-05: explicit false print before registered subcommand strips root-only print flag cleanly
    expect(executionInvocation(["--no-print", "db", "path"]).args).toEqual(["db", "path"])
    expect(executionInvocation(["--print=false", "db", "path"]).args).toEqual(["db", "path"])

    // DJ-05: explicit false print before positional prompt retains --no-print and interactive() rejects headless run
    const disabledRun = executionInvocation(["--print=false", "--format", "json", "DJ-false-text"])
    expect(disabledRun.args[0]).toBe("--no-print")
    expect(disabledRun.json).toBe(true)

    await expect(
      interactive({ print: false, format: "json", prompt: ["DJ-false-text"] }),
    ).rejects.toThrow(/Headless prompt execution was explicitly disabled/i)
  })

  test("DJ-08: DELETE /global/automations/:id rejects whitespace expectedRevisionId with 400 instead of misleading 409", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const res = await app.request("/global/automations/atm_nonexistent?expectedRevisionId=%20%20", {
          method: "DELETE",
        })
        expect(res.status).toBe(400)
        const body = (await res.json()) as { name?: string; message?: string; errors?: Array<{ message?: string }> }
        expect(body.name).not.toBe("AutomationRevisionConflictError")
      },
    })
  })

  test("DK-02-BE: Artifact Space pre-filter disambiguators match short ID search and survive pinnedOnly narrowing", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Northern Hemisphere Portfolio" })
        const now = Date.now()
        const id1 = Identifier.ascending("artifact")
        const id2 = Identifier.ascending("artifact")
        const insertEntry = (id: string, msgSuffix: string) => {
          const msgID = Identifier.ascending("message")
          const locator = {
            kind: "interactive" as const,
            sessionID: session.id,
            artifactID: id,
            renderer: "document@1",
            messageID: msgID,
          }
          Database.immediateTransaction((db) => {
            db.insert(ArtifactSpaceEntryTable)
              .values({
                id,
                project_id: Instance.project.id,
                directory: tmp.path,
                owner_kind: "chat",
                owner_id: session.id,
                owner_title: session.title,
                session_id: session.id,
                task_id: null,
                message_id: null,
                source_kind: "interactive",
                category: "document",
                renderer_or_mime: "document@1",
                title: "Watershed sample report",
                subtitle: `Site report ${msgSuffix}`,
                search_text: `Site report ${msgSuffix}`,
                locator_json: JSON.stringify(locator),
                is_fork_copy: 0,
                time_created: now,
                time_updated: now,
              })
              .run()
          })
        }
        insertEntry(id1, "91")
        insertEntry(id2, "92")

        // 1. Both entries carry distinct (#short4) disambiguators
        const all = listArtifactSpace({ directory: tmp.path })
        expect(all.items.length).toBe(2)
        const item1 = all.items.find((i) => i.id === id1)
        const item2 = all.items.find((i) => i.id === id2)
        expect(item1?.disambiguator).toMatch(/^\(#[A-Za-z0-9_-]{4,8}\)$/)
        expect(item2?.disambiguator).toMatch(/^\(#[A-Za-z0-9_-]{4,8}\)$/)
        expect(item1?.disambiguator).not.toBe(item2?.disambiguator)

        // 2. Searching the 4-char token from item2's disambiguator matches ONLY item2 and preserves its disambiguator
        const shortToken = item2!.disambiguator!.replace(/[^A-Za-z0-9_-]/g, "")
        const searched = listArtifactSpace({ directory: tmp.path, search: shortToken })
        expect(searched.items.length).toBe(1)
        expect(searched.items[0]!.id).toBe(id2)
        expect(searched.items[0]!.disambiguator).toBe(item2!.disambiguator)

        // 3. Pinning item2 and filtering pinnedOnly: true still preserves item2's disambiguator!
        setArtifactSpacePin({ entryID: id2, projectID: Instance.project.id, directory: tmp.path, pinned: true })
        const pinned = listArtifactSpace({ directory: tmp.path, pinnedOnly: true })
        expect(pinned.items.length).toBe(1)
        expect(pinned.items[0]!.id).toBe(id2)
        expect(pinned.items[0]!.disambiguator).toBe(item2!.disambiguator)
      },
    })
  })
})
