import { describe, expect, setDefaultTimeout, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

setDefaultTimeout(30_000)

import { Instance } from "../src/project/instance"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { Project } from "../src/project/project"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { recordTestProcessIdentity } from "./fixture/process-liveness"
import { Message, Session, SessionStatus } from "../src/session"
import { Database, eq } from "../src/storage/db"
import {
  MessageTable,
  PartTable,
  ProviderActivityRequestTable,
  SessionTable,
} from "../src/session/session.sql"
import { Identifier } from "../src/id/id"
import { Worktree } from "../src/worktree"
import { Event as EngineEvent } from "../src/engine/model"
import { EngineProtocol } from "../src/engine/protocol"
import { EngineService } from "../src/task-api"
import {
  EngineControlActivationLeaseGrantTable,
  EngineControlActivationLeaseTable,
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "../src/engine/engine.sql"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { ProtocolStore } from "../src/protocol/store"
import { orchestratorControlOccurrenceIdentity } from "../src/engine/control-message-identity"
import {
  acceptTaskRootIngressInTransaction,
  DEFAULT_TASK_ROOT_INGRESS_POLICY,
} from "../src/engine/task-root-fact-store"
import { SessionPromptOwner } from "../src/session/prompt/owner"
import { publishSettledSessionTerminalStatus, publishSessionStatus } from "../src/session/status-publication"
import { ensureMissionSession } from "../src/mission/session"
import { resolveMissionLaunchExpertSquadIDs } from "../src/mission/expert-squad-authority"
import { ArtifactSpaceEntryTable } from "../src/artifact-space/artifact-space.sql"
import { getArtifactSpaceEntry, listArtifactSpace } from "../src/artifact-space/query"
import { listWorkLedger } from "../src/work-ledger/projection"
import { BrowserUseService } from "../src/browser-use/service"
import type { BrowserRuntimeHost } from "../src/browser-use/runtime-host"
import { findByRegisteredDirectory } from "../src/project/project-registry"
import { prepareTaskCreateDirectory } from "../src/server/task-create-preflight"
import { sessionAbortPeer } from "../src/server/native-control-peer"
import { currentRuntimeProcessOccurrence } from "../src/runtime/process-occurrence"
import { hostGit } from "../src/util/git"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 29 Astra Backend Remediation (Wave 181: DM-01..DM-08, DN-02, DN-03, DP-01, DO-02-BE/DO-03-BE)", () => {
  test("DM-01: Cold stop closes an open interrupted text part under accepted-activity settlement and settles task.stop.settled", async () => {
    await using tmp = await tmpdir({ git: true })
    let taskID = ""
    let orchestratorSessionID = ""
    let inputMessageID = ""
    let assistantMessageID = ""
    let openTextPartID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const rootSession = await Session.create({ kind: "root", title: "DM-01 root" })
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSession.id,
          title: "DM-01 orchestrator",
        })
        orchestratorSessionID = orchestratorSession.id
        taskID = Identifier.ascending("task")
        const now = Date.now()
        const activationID = Identifier.ascending("activity")
        const predecessorID = Identifier.ascending("message")
        assistantMessageID = Identifier.ascending("message")
        openTextPartID = Identifier.ascending("part")
        const providerRequestID = Identifier.ascending("activity")
        recordTestProcessIdentity("dead-process-dm01", "dead")

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "DM-01 stop with open text part",
              request: "Verify open text part closure during pending stop settlement",
              priority: "normal",
              source: "api",
              product_pillar: "code",
              time_created: now,
            })
            .run()
          const ingress = acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "dm01-inline-request",
            inlinePayload: { text: "DM-01 open text part" },
            semanticTurnLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.semanticTurnLimit,
            activationLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.activationLimit,
            now,
          })
          const ingressID = ingress.id
          inputMessageID = orchestratorControlOccurrenceIdentity(ingressID, predecessorID).messageID
          db.insert(EngineControlActivationLeaseTable)
            .values({
              id: activationID,
              target: "task_root_ingress",
              target_id: ingressID,
              owner_occurrence_id: "dead-process-dm01",
              time_activated: now - 5_000,
              expires_at: now - 1_000,
            })
            .run()
          db.insert(EngineControlActivationLeaseGrantTable)
            .values({
              lease_id: activationID,
              ordinal: 1,
              expires_at: now - 1_000,
              time_created: now - 5_000,
            })
            .run()
          db.insert(MessageTable)
            .values({
              id: inputMessageID,
              session_id: orchestratorSessionID,
              time_created: now,
              time_updated: now,
              data: {
                role: "user",
                time: { created: now },
                agent: "orchestrator",
                model: { providerID: "mock", modelID: "mock-model" },
                extra: {
                  orchestrator_control_ingress: {
                    ingress_id: ingressID,
                    predecessor_id: predecessorID,
                  },
                },
              },
            })
            .run()
          db.insert(MessageTable)
            .values({
              id: assistantMessageID,
              session_id: orchestratorSessionID,
              time_created: now + 10,
              time_updated: now + 10,
              data: {
                role: "assistant",
                author: "orchestrator",
                parentID: inputMessageID,
                activationID,
                providerID: "mock",
                modelID: "mock-model",
                mode: "orchestrator",
                agent: "orchestrator",
                path: { cwd: tmp.path, root: tmp.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                time: { created: now + 10 },
              },
            })
            .run()
          db.insert(ProviderActivityRequestTable)
            .values({
              id: providerRequestID,
              session_id: orchestratorSessionID,
              assistant_message_id: assistantMessageID,
              time_created: now + 12,
              data: {
                providerID: "mock",
                modelID: "mock-model",
                startedAt: now + 12,
              },
            })
            .run()
          db.insert(PartTable)
            .values({
              id: openTextPartID,
              message_id: assistantMessageID,
              time_created: now + 15,
              time_updated: now + 15,
              data: {
                type: "text",
                text: "Partial streamed output before crash",
                time: { start: now + 15 },
              },
            })
            .run()
          EngineProtocol.emitInTransaction(
            EngineEvent.TaskStopRequested,
            {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 1,
              actor: "user",
              surface: "api",
              reason: "DM-01 cold stop",
              summary: "Stop requested: DM-01 cold stop",
            },
            {
              source: "task.cancel",
              correlationID: "dm01-cold-stop",
            },
          )
        })
        await Instance.dispose()
      },
    })

    await Instance.provide({
      directory: tmp.path,
      init: InstanceBootstrap,
      fn: async () => {
        const settled = await EngineService.reconcilePendingTaskCancellation(taskID)
        expect(settled).toBe(true)
      },
    })

    // Verify open text part closed with monotonic time.end, assistant completed,
    // orchestrator reached a terminal status, and task.stop.settled landed.
    const partRow = Database.use((db) =>
      db.select({ data: PartTable.data }).from(PartTable).where(eq(PartTable.id, openTextPartID)).get(),
    )
    expect(partRow?.data.type).toBe("text")
    expect((partRow?.data as { time?: { end?: number } }).time?.end).toBeGreaterThan(0)

    const assistantRow = Database.use((db) =>
      db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, assistantMessageID)).get(),
    )
    expect((assistantRow?.data as { time?: { completed?: number } }).time?.completed).toBeGreaterThan(0)

    const latestLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
      orchestratorSessionID,
      SessionStatus.Event.Status.type,
      inputMessageID,
    )
    expect(latestLifecycle?.payload?.status?.type).toBe("terminal")

    const settledEvents = Database.use((db) =>
      db
        .select({ type: ProtocolEventTable.type })
        .from(ProtocolEventTable)
        .where(eq(ProtocolEventTable.aggregate_id, taskID))
        .all(),
    ).map((r) => r.type)
    expect(settledEvents).toContain("task.stop.settled")
  })

  test("DM-02: Pending stop settlement transitions aborted orchestrator stuck at idle to terminal/aborted", async () => {
    await using tmp = await tmpdir({ git: true })
    let taskID = ""
    let orchestratorSessionID = ""
    let inputMessageID = ""
    let assistantMessageID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const rootSession = await Session.create({ kind: "root", title: "DM-02 root" })
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSession.id,
          title: "DM-02 orchestrator",
        })
        orchestratorSessionID = orchestratorSession.id
        taskID = Identifier.ascending("task")
        const now = Date.now()
        const predecessorID = Identifier.ascending("message")
        assistantMessageID = Identifier.ascending("message")

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              title: "DM-02 aborted orchestrator stuck at idle",
              request: "Verify aborted orchestrator settles from idle to terminal/aborted",
              priority: "normal",
              source: "api",
              product_pillar: "code",
              time_created: now,
            })
            .run()
          const ingress = acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "dm02-inline-request",
            inlinePayload: { text: "DM-02 aborted idle" },
            semanticTurnLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.semanticTurnLimit,
            activationLimit: DEFAULT_TASK_ROOT_INGRESS_POLICY.activationLimit,
            now,
          })
          inputMessageID = orchestratorControlOccurrenceIdentity(ingress.id, predecessorID).messageID
          db.insert(MessageTable)
            .values({
              id: inputMessageID,
              session_id: orchestratorSessionID,
              time_created: now,
              time_updated: now,
              data: {
                role: "user",
                time: { created: now },
                agent: "orchestrator",
                model: { providerID: "mock", modelID: "mock-model" },
                extra: {
                  orchestrator_control_ingress: {
                    ingress_id: ingress.id,
                    predecessor_id: predecessorID,
                  },
                },
              },
            })
            .run()
          // Prior process wrote MessageAbortedError + idle and crashed before terminal/aborted
          db.insert(MessageTable)
            .values({
              id: assistantMessageID,
              session_id: orchestratorSessionID,
              time_created: now + 10,
              time_updated: now + 20,
              data: {
                role: "assistant",
                author: "orchestrator",
                parentID: inputMessageID,
                providerID: "mock",
                modelID: "mock-model",
                mode: "orchestrator",
                agent: "orchestrator",
                path: { cwd: tmp.path, root: tmp.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                finish: "error",
                error: new Message.AbortedError({ message: "DM-02 stop requested" }).toObject(),
                time: { created: now + 10, completed: now + 20 },
              },
            })
            .run()
          EngineProtocol.emitInTransaction(
            EngineEvent.TaskStopRequested,
            {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 1,
              actor: "user",
              surface: "api",
              reason: "DM-02 cold stop",
              summary: "Stop requested: DM-02 cold stop",
            },
            {
              source: "task.cancel",
              correlationID: "dm02-cold-stop",
            },
          )
        })
        await publishSessionStatus(orchestratorSession, { type: "idle" }, { inputMessageID, taskID })
        await Instance.dispose()
      },
    })

    await Instance.provide({
      directory: tmp.path,
      init: InstanceBootstrap,
      fn: async () => {
        const settled = await EngineService.reconcilePendingTaskCancellation(taskID)
        expect(settled).toBe(true)
      },
    })

    const latestLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
      orchestratorSessionID,
      SessionStatus.Event.Status.type,
      inputMessageID,
    )
    expect(latestLifecycle?.payload?.status).toMatchObject({
      type: "terminal",
      reason: "aborted",
      final_message_id: assistantMessageID,
    })

    const settledEvents = Database.use((db) =>
      db
        .select({ type: ProtocolEventTable.type })
        .from(ProtocolEventTable)
        .where(eq(ProtocolEventTable.aggregate_id, taskID))
        .all(),
    ).map((r) => r.type)
    expect(settledEvents).toContain("task.stop.settled")
  })

  test("DM-03: Publishing worker terminal/aborted succeeds via owning Project when child worktree directory vanished on disk", async () => {
    await using tmp = await tmpdir({ git: true })
    let workerSession!: Session.Info
    let inputMessageID = ""
    let vanishedWorktree = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const wt = await Worktree.create({ name: "dm03-vanished-worker" })
        vanishedWorktree = wt.directory
        workerSession = await Session.create({
          kind: "orchestrator",
          title: "DM-03 worker",
        })
        // Point worker session directory to the child worktree
        Database.immediateTransaction((db) => {
          db.update(SessionTable)
            .set({ directory: vanishedWorktree })
            .where(eq(SessionTable.id, workerSession.id))
            .run()
          inputMessageID = Identifier.ascending("message")
          const now = Date.now()
          db.insert(MessageTable)
            .values({
              id: inputMessageID,
              session_id: workerSession.id,
              time_created: now,
              time_updated: now,
              data: {
                role: "user",
                time: { created: now },
                agent: "orchestrator",
                model: { providerID: "mock", modelID: "mock-model" },
              },
            })
            .run()
        })
      },
    })

    // Physically remove the child worktree directory while the owning Project worktree remains intact
    await Instance.disposeAll()
    await fs.rm(vanishedWorktree, { recursive: true, force: true })

    const sessionInVanishedDir = {
      id: workerSession.id,
      directory: vanishedWorktree,
      projectID: workerSession.projectID,
    }
    await publishSessionStatus(
      sessionInVanishedDir,
      { type: "terminal", reason: "aborted", error: "worker cancelled after worktree removal" },
      { inputMessageID },
    )
    const settled = await publishSettledSessionTerminalStatus({
      session: sessionInVanishedDir,
      inputMessageID,
      status: { type: "terminal", reason: "aborted", error: "worker cancelled after worktree removal" },
    })
    expect(settled).toMatchObject({ type: "terminal", reason: "aborted" })
    const persisted = ProtocolStore.latestSessionOccurrenceEvent(
      workerSession.id,
      SessionStatus.Event.Status.type,
      inputMessageID,
    )
    expect(persisted?.payload?.status).toMatchObject({ type: "terminal", reason: "aborted" })
  })

  test("DM-04: Primary Project can abort a linked-worktree Session without NATIVE_CONTROL_UNAVAILABLE", async () => {
    await using tmp = await tmpdir({ git: true })
    let worktreeDir = ""
    let sessionID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const wt = await Worktree.create({ name: "dm04-wt-abort" })
        worktreeDir = wt.directory
      },
    })

    await Instance.provide({
      directory: worktreeDir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DM-04 worktree session" })
        sessionID = session.id
        SessionPromptOwner.acquire({
          sessionID,
          projectID: Instance.project.id,
          directory: worktreeDir,
          generation: "gen-dm04",
          ownerOccurrenceID: currentRuntimeProcessOccurrence().occurrenceID,
        })
      },
    })

    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const peer = sessionAbortPeer(
            new Request(`http://localhost/session/${sessionID}/abort`, { method: "POST" }),
            sessionID,
            "session",
            false,
            undefined,
            worktreeDir,
            undefined,
            false,
          )
          // Local owner on same process in linked worktree must be admitted (undefined = handle locally),
          // never rejected with 400 NATIVE_CONTROL_UNAVAILABLE.
          expect(peer).toBeUndefined()
        },
      })
    } finally {
      SessionPromptOwner.release({
        sessionID,
        generation: "gen-dm04",
        ownerOccurrenceID: currentRuntimeProcessOccurrence().occurrenceID,
      })
    }
  })

  test("DM-05: prepareTaskCreateDirectory refuses vanished registered worktree without creating nested .git on disk", async () => {
    await using tmp = await tmpdir({ git: true })
    let vanishedWorktree = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const wt = await Worktree.create({ name: "dm05-vanished-sandbox" })
        vanishedWorktree = wt.directory
      },
    })

    await Instance.disposeAll()
    await fs.rm(vanishedWorktree, { recursive: true, force: true })

    await expect(
      prepareTaskCreateDirectory({ directory: vanishedWorktree, initGit: true }),
    ).rejects.toThrow(/Project directory does not exist/)

    const existsAfter = await fs.stat(vanishedWorktree).then(() => true).catch(() => false)
    expect(existsAfter).toBe(false)
  })

  test("DM-06: First-use POST /session/provision registers unregistered Git directory cleanly while invalid request stays non-registering", async () => {
    await using tmpInvalid = await tmpdir({ git: true })
    await using tmpValid = await tmpdir({ git: true })
    const app = Server.App()

    // Invalid request (missing requestID) must return 400 and keep directory unregistered
    const badRes = await app.request("/session/provision", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmpInvalid.path),
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    })
    expect(badRes.status).toBe(400)
    expect(findByRegisteredDirectory(tmpInvalid.path)).toBeUndefined()

    // Valid first-use POST /session/provision on unregistered Git directory succeeds with 200 and registers project
    const okRes = await app.request("/session/provision", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmpValid.path),
        "idempotency-key": "dm06-first-provision",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "DM-06 provisioned" }),
    })
    expect(okRes.status).toBe(200)
    const provisioned = (await okRes.json()) as { id: string; directory: string }
    expect(provisioned.id).toMatch(/^ses_/)
    expect(findByRegisteredDirectory(tmpValid.path)).toBeDefined()
  })

  test("DM-07: Warm Instance cache detects in-place directory replacement by another Git repo and returns 409 conflict", async () => {
    await using tmp = await tmpdir({ git: true })
    let sandboxDir = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const wt = await Worktree.create({ name: "dm07-replaceable-wt" })
        sandboxDir = wt.directory
      },
    })

    // Warm the Instance cache for sandboxDir
    const app = Server.App()
    const warmRes = await app.request("/project/current", {
      headers: PROJECT_HEADERS(sandboxDir),
    })
    expect(warmRes.status).toBe(200)

    // Replace sandboxDir on disk with a brand-new independent Git repository at the same path
    await fs.rm(sandboxDir, { recursive: true, force: true })
    await fs.mkdir(sandboxDir, { recursive: true })
    const init = await hostGit(["init"], { cwd: sandboxDir })
    expect(init.exitCode).toBe(0)

    // Without calling Instance.disposeAll(), the next warm request must detect the replaced repo and return 409
    const conflictRes = await app.request("/project/current", {
      headers: PROJECT_HEADERS(sandboxDir),
    })
    expect(conflictRes.status).toBe(409)
    const body = (await conflictRes.json()) as { name?: string }
    expect(body.name).toBe("ProjectRegisteredDirectoryConflictError")
  })

  test("DM-08: Mission deletion closing phase rejects PATCH /mission/:id/title and POST /mission/draft replay with 409", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    const requestID = "req-dm08-draft"

    const draftRes = await app.request("/mission/draft", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestID,
        title: "DM-08 original title",
        request: "DM-08 mission draft",
        productPillar: "code",
      }),
    })
    expect(draftRes.status).toBe(200)
    const created = (await draftRes.json()) as { missionID: string; sessionID: string }
    const missionID = created.missionID
    const missionSessionID = created.sessionID

    // Persist durable mission.execution.closing (source: "mission.delete")
    Database.immediateTransaction(() => {
      ProtocolStore.appendEventInTransaction({
        aggregate: "session",
        aggregate_id: missionSessionID,
        kind: "event",
        type: "mission.execution.closing",
        source: "mission.delete",
        session_id: missionSessionID,
        correlation_id: "00000000-0000-4000-8000-000000001234",
        payload: {
          missionID,
          requestID: "req-dm08-delete",
          provenance: { kind: "request", surface: "api", reason: "deleting mission" },
        },
      })
    })

    const renameRes = await app.request(`/mission/${missionID}/title`, {
      method: "PATCH",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Should fail during delete" }),
    })
    expect(renameRes.status).toBe(409)

    const replayRes = await app.request("/mission/draft", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestID,
        title: "DM-08 original title",
        request: "DM-08 mission draft",
        productPillar: "code",
      }),
    })
    expect(replayRes.status).toBe(409)
  })

  test("DN-02: Optional-JSON routes accept 0-byte application/json and reject nonempty text/plain consistently", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    let sessionID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const s = await Session.create({ kind: "assistant", title: "DN-02 session" })
        sessionID = s.id
      },
    })

    // 1. 0-byte body WITH Content-Type: application/json on validator("json", optionalSchema) must succeed (200)
    const zeroByteProvision = await app.request("/session/provision", {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "idempotency-key": "dn02-zero-byte-json",
        "content-type": "application/json",
      },
      body: "",
    })
    expect(zeroByteProvision.status).toBe(200)

    // 2. Nonempty text/plain body on validateOptionalJsonRequestBody routes (side-chat & mailbox/read-all) must return 400
    const badSideChat = await app.request(`/session/${sessionID}/side-chat`, {
      method: "POST",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "content-type": "text/plain",
      },
      body: JSON.stringify({ title: "Should be rejected" }),
    })
    expect(badSideChat.status).toBe(400)

    const badMailbox = await app.request("/mailbox/read-all", {
      method: "PATCH",
      headers: {
        ...PROJECT_HEADERS(tmp.path),
        "content-type": "text/plain",
      },
      body: JSON.stringify({}),
    })
    expect(badMailbox.status).toBe(400)
  })

  test("DN-03: Artifact Space gallery/search and detail agree on (#short4) disambiguator when sibling is archived", async () => {
    await using tmp = await tmpdir({ git: true })
    let activeID = ""
    let archivedID = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const activeSession = await Session.create({ kind: "assistant", title: "DN-03 shared owner" })
        const archivedSession = await Session.create({ kind: "assistant", title: "DN-03 shared owner" })
        const now = Date.now()
        activeID = "ia_dn03_active_A1B2"
        archivedID = "ia_dn03_archived_C3D4"
        Database.immediateTransaction((db) => {
          db.update(SessionTable)
            .set({ time_archived: now })
            .where(eq(SessionTable.id, archivedSession.id))
            .run()
          for (const [id, sid] of [
            [activeID, activeSession.id],
            [archivedID, archivedSession.id],
          ] as const) {
            const msgID = Identifier.ascending("message")
            const locator = {
              kind: "interactive" as const,
              sessionID: sid,
              artifactID: id,
              renderer: "document@1",
              messageID: msgID,
            }
            db.insert(ArtifactSpaceEntryTable)
              .values({
                id,
                project_id: Instance.project.id,
                directory: tmp.path,
                session_id: sid,
                task_id: null,
                message_id: null,
                owner_kind: "chat",
                owner_id: sid,
                owner_title: "DN-03 owner",
                source_kind: "interactive",
                category: "document",
                renderer_or_mime: "document@1",
                title: "Duplicate Survey Report",
                subtitle: "Summary",
                search_text: "Summary",
                locator_json: JSON.stringify(locator),
                is_fork_copy: 0,
                time_created: now,
                time_updated: now,
              })
              .run()
          }
        })

        const detail = getArtifactSpaceEntry(activeID, { projectID: Instance.project.id })
        const gallery = listArtifactSpace({ projectID: Instance.project.id })
        const searched = listArtifactSpace({ projectID: Instance.project.id, search: "A1B2" })
        const activeInGallery = gallery.items.find((item) => item.id === activeID)

        expect(detail.disambiguator).toBe("(#A1B2)")
        expect(activeInGallery?.disambiguator).toBe("(#A1B2)")
        expect(searched.items.map((item) => item.id)).toEqual([activeID])
      },
    })
  })

  test("DP-01: BrowserUseService allocates a fresh strictly monotonic _networkGeneration for tab check and operator write", async () => {
    await using tmp = await tmpdir({ git: true })
    const dispatched: Array<{ method: string; action?: unknown; generation: number }> = []
    const controller = new AbortController()
    const fakeHost = {
      operatorSession: () => ({ ownerKey: "owner-dp01", state: { ownership: "human", mode: "isolated" } }),
      bindSession: () => controller.signal,
      request: async (_key: string, method: string, params: Record<string, unknown>) => {
        const gen = Number(params._networkGeneration)
        const prev = dispatched.at(-1)?.generation ?? 0
        if (gen <= prev) {
          throw new Error("Stale browser network policy generation")
        }
        dispatched.push({ method, action: params.action, generation: gen })
        if (method === "session" && params.action === "tabs") {
          return { tabs: [{ tab_id: "tab-1", url: "http://127.0.0.1:18864/inspect", active: true }] }
        }
        return {
          session_id: "bs_dp01",
          tab_id: "tab-1",
          url: "http://127.0.0.1:18864/second",
          title: "Second",
          can_go_back: false,
          can_go_forward: false,
          tabs: [{ tab_id: "tab-1", url: "http://127.0.0.1:18864/second", active: true }],
          viewport: { width: 800, height: 600 },
        }
      },
      unregisterSessionOwnership: () => {},
    } as unknown as BrowserRuntimeHost

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const service = new BrowserUseService(fakeHost)
        const navRes = await service.operatorInput(
          "bs_dp01",
          {
            tabId: "tab-1",
            action: { kind: "navigate", url: "http://127.0.0.1:18864/second" },
          },
          "ses_dp01",
        )
        expect(navRes.url).toBe("http://127.0.0.1:18864/second")
        await service.operatorViewport("bs_dp01", { tabId: "tab-1", width: 800, height: 600 }, "ses_dp01")
      },
    })

    expect(dispatched.length).toBe(4)
    expect(dispatched.map((d) => d.generation)).toEqual([1, 2, 3, 4])
  })

  test("DO-02-BE & DO-03-BE: Work Ledger projects pre-filter disambiguator on duplicate Missions/Tasks and matches (#short4) queries", async () => {
    await using tmp = await tmpdir({ git: true })
    let taskID1 = ""
    let taskID2 = ""

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const s1 = await Session.create({ kind: "root", title: "DO-02 task 1" })
        const s2 = await Session.create({ kind: "root", title: "DO-02 task 2" })
        const now = Date.now()
        taskID1 = `${Identifier.ascending("task").slice(0, -4)}oIKQ`
        taskID2 = `${Identifier.ascending("task").slice(0, -4)}a98z`
        Database.immediateTransaction((db) => {
          for (const [id, sid] of [
            [taskID1, s1.id],
            [taskID2, s2.id],
          ] as const) {
            db.insert(EngineTaskTable)
              .values({
                id,
                project_id: Instance.project.id,
                directory: tmp.path,
                session_id: sid,
                title: "Compare stations and verify calibration",
                request: "Duplicate title task",
                priority: "normal",
                source: "api",
                product_pillar: "code",
                time_created: now,
              })
              .run()
          }
        })

        // Searching exact decorated suffix `(#oIKQ)` returns the exact single row AND retains its disambiguator
        const byDecorated = await listWorkLedger({ directory: tmp.path, search: "(#oIKQ)" })
        const taskRows = byDecorated.rows.filter((r) => r.kind === "task")
        expect(taskRows.length).toBe(1)
        expect(taskRows[0]!.id).toBe(taskID1)
        expect(taskRows[0]!.disambiguator).toBe("(#oIKQ)")

        // Searching bare token `oIKQ` also returns that exact single row WITH its pre-filter disambiguator intact
        const byBare = await listWorkLedger({ directory: tmp.path, search: "oIKQ" })
        const bareTasks = byBare.rows.filter((r) => r.kind === "task")
        expect(bareTasks.length).toBe(1)
        expect(bareTasks[0]!.id).toBe(taskID1)
        expect(bareTasks[0]!.disambiguator).toBe("(#oIKQ)")
      },
    })
  })
})
