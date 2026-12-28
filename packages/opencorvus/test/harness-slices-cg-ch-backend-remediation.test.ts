import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { PermissionAuthority } from "@/permission/authority"
import { appendEvent } from "@/permission/authority-ledger"
import { policyRevision, requestID as computePermissionRequestID } from "@/permission/authority-policy"
import { permissionDescriptor } from "@/permission/invocation"
import { permissionChoices } from "@/permission/ledger-facts"
import { EffectiveConfig } from "@/config/effective"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { listMailbox } from "@/engine/mailbox"
import { Event as EngineEvent } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { Server } from "@/server/server"
import { HttpSessionListQuery, HttpSessionPageQuery } from "@/server/query-schema"
import { projectRouteAllowsRegistration, projectRouteContextKind } from "@/server/project-route-context"
import { taskEventReplay } from "@/server/routes/task-event-stream"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable } from "@/session/session.sql"
import { SkillMount } from "@/skill/mounts"
import { Database, and, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import {
  appendSessionDeletedBoundaryInTransaction,
  appendTaskDeletedBoundaryInTransaction,
} from "@/task-api/retention-boundaries"
import { MissionCommand } from "@/cli/cmd/mission"
import yargs from "yargs"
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

function req(path: string, init?: RequestInit) {
  return runOutsideInstanceContext(() => Server.App().request(path, init))
}

describe("Slices CG / CG-2 backend and CLI remediation", () => {
  test("CG-01: passive reads, diagnostics, and failed requests reject deleted projects without re-registering them", async () => {
    await using projectA = await memoryProject("cg01-a")
    await using projectB = await memoryProject("cg01-b")
    const headersA = { "x-opencorvus-directory": projectA.path, "content-type": "application/json" }
    const headersB = { "x-opencorvus-directory": projectB.path, "content-type": "application/json" }

    // Policy contract
    expect({
      pinKind: projectRouteContextKind("/space/artifacts/ia_1/pin", "PATCH"),
      missionStatusKind: projectRouteContextKind("/mission/draft-1/status", "GET"),
      missionCursorKind: projectRouteContextKind("/mission/draft-1/activity-cursor", "GET"),
      missionArchiveKind: projectRouteContextKind("/mission/draft-1/project-archive", "GET"),
      exportKind: projectRouteContextKind("/export/session/ses_1", "GET"),
      openCurrentAllowsReg: projectRouteAllowsRegistration("/project/current", "GET"),
      lspAllowsReg: projectRouteAllowsRegistration("/lsp/diagnostics", "POST"),
      ptyListAllowsReg: projectRouteAllowsRegistration("/pty", "GET"),
      profilesAllowsReg: projectRouteAllowsRegistration("/terminal/profiles", "GET"),
      pluginAllowsReg: projectRouteAllowsRegistration("/plugin/cg-notes/status", "GET"),
      browserAllowsReg: projectRouteAllowsRegistration("/browser/sessions", "GET"),
      missionSkillSettingsAllowsReg: projectRouteAllowsRegistration("/mission-skill/settings", "GET"),
      skillIssuesAllowsReg: projectRouteAllowsRegistration("/skill/issues", "GET"),
      squadSearchAllowsReg: projectRouteAllowsRegistration("/expert-squad/search", "GET"),
      pinAllowsReg: projectRouteAllowsRegistration("/space/artifacts/ia_1/pin", "PATCH"),
    }).toEqual({
      pinKind: "persisted",
      missionStatusKind: "persisted",
      missionCursorKind: "persisted",
      missionArchiveKind: "persisted",
      exportKind: "persisted",
      openCurrentAllowsReg: true,
      lspAllowsReg: false,
      ptyListAllowsReg: false,
      profilesAllowsReg: false,
      pluginAllowsReg: false,
      browserAllowsReg: false,
      missionSkillSettingsAllowsReg: false,
      skillIssuesAllowsReg: false,
      squadSearchAllowsReg: false,
      pinAllowsReg: false,
    })

    // Explicitly open both projects, then remove B
    expect((await req("/project/current", { headers: headersA })).status).toBe(200)
    const openB = await req("/project/current", { headers: headersB })
    expect(openB.status).toBe(200)
    const initialB = (await openB.json()) as { id: string }

    const dropB = await req("/project/current", {
      method: "DELETE",
      headers: headersB,
      body: JSON.stringify({ surface: "api", reason: "CG-01 remove disposable project B" }),
    })
    expect(dropB.status).toBe(200)
    expect(Project.list().map((p) => p.worktree)).toEqual([projectA.path])

    // Every passive read, diagnostic, lookup, and persisted mutation against deleted B
    // returns its canonical status without inserting B back into the Project registry.
    const probes: Array<[string, number, RequestInit?]> = [
      ["/lsp/diagnostics", 400, { method: "POST", headers: headersB, body: JSON.stringify({ path: "sample.ts", column: 1 }) }],
      ["/pty", 200, { headers: headersB }],
      ["/terminal/profiles", 200, { headers: headersB }],
      ["/plugin/cg-notes/status", 404, { headers: headersB }],
      ["/browser/sessions?limit=1", 400, { headers: headersB }],
      ["/mission-skill/settings", 200, { headers: headersB }],
      ["/skill/issues", 200, { headers: headersB }],
      ["/mission/draft-7776f17239a73a55fde32066d646fe3d/status", 404, { headers: headersB }],
      ["/export/session/ses_hJqqN08dmThDToQuMGyd", 404, { headers: headersB }],
      ["/expert-squad/search?query=cg-notes&limit=1", 200, { headers: headersB }],
      ["/space/artifacts/cg-missing/pin", 404, { method: "PATCH", headers: headersB, body: JSON.stringify({ pinned: true }) }],
    ]
    for (const [url, expectedStatus, init] of probes) {
      const res = await req(url, init)
      expect({ url, status: res.status }).toEqual({ url, status: expectedStatus })
      expect({ url, projects: Project.list().map((p) => p.worktree) }).toEqual({ url, projects: [projectA.path] })
    }

    // Deliberate reopen via GET /project/current registers B cleanly and restores reads
    const reopenB = await req("/project/current", { headers: headersB })
    expect(reopenB.status).toBe(200)
    const reopenedB = (await reopenB.json()) as { id: string }
    expect(reopenedB.id).toBe(initialB.id)
    expect(Project.list().map((p) => p.worktree).sort()).toEqual([projectA.path, projectB.path].sort())
    expect((await req("/pty", { headers: headersB })).status).toBe(200)
    expect((await req("/terminal/profiles", { headers: headersB })).status).toBe(200)
    expect((await req("/skill/issues", { headers: headersB })).status).toBe(200)
  }, 60_000)

  test("CG-02 & CG-03 & CG-04: strict Mission list query, strict Skill mounts query, and accurate CLI search help", async () => {
    await using project = await memoryProject("cg02-04")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await req("/project/current", { headers })).status).toBe(200)

    // CG-02: schema and HTTP route reject unrecognized keys with 400
    expect(HttpSessionPageQuery.safeParse({ limit: "1" }).success).toBe(true)
    const pageTypo = HttpSessionPageQuery.safeParse({ limt: "1" })
    expect(pageTypo.success).toBe(false)
    if (!pageTypo.success) expect(pageTypo.error.issues[0]?.code).toBe("unrecognized_keys")
    expect(HttpSessionListQuery.safeParse({ archived: "true" }).success).toBe(true)

    const createDraft = await req("/mission/draft", {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestID: "cg02-draft-1",
        title: "CG02 Planning",
        request: "Review local notes.",
        productPillar: "work",
      }),
    })
    expect(createDraft.status).toBe(200)

    expect((await req("/mission?limit=1")).status).toBe(200)
    for (const typoPath of [
      "/mission?limt=1",
      "/mission?archive=true",
      "/mission?serach=planning",
      "/mission?limit=1&cursor=1798436779191",
    ]) {
      const res = await req(typoPath)
      expect({ typoPath, status: res.status }).toEqual({ typoPath, status: 400 })
      const body = (await res.json()) as { error?: Array<{ code?: string }> }
      expect(body.error?.some((issue) => issue.code === "unrecognized_keys")).toBe(true)
    }

    // CG-03: SkillMount.MatrixQuery & GET /skill/mounts strictly reject mistyped expertSquadId
    expect(SkillMount.MatrixQuery.safeParse({ expertSquadID: "dynamic" }).success).toBe(true)
    const mountTypoSchema = SkillMount.MatrixQuery.safeParse({ expertSquadId: "dynamic" })
    expect(mountTypoSchema.success).toBe(false)
    if (!mountTypoSchema.success) expect(mountTypoSchema.error.issues[0]?.code).toBe("unrecognized_keys")

    const goodMounts = await req("/skill/mounts?expertSquadID=dynamic", { headers })
    expect(goodMounts.status).toBe(200)
    const goodBody = (await goodMounts.json()) as { active_profile: string }
    expect(goodBody.active_profile).toBe("dynamic")

    const badMounts = await req("/skill/mounts?expertSquadId=dynamic", { headers })
    expect(badMounts.status).toBe(400)
    const badMountsBody = (await badMounts.json()) as { error?: Array<{ code?: string; keys?: string[] }> }
    expect(badMountsBody.error?.some((issue) => issue.code === "unrecognized_keys")).toBe(true)

    // CG-04: CLI mission list --search help matches backend title/ID/directory search semantics
    let helpOutput = ""
    await yargs()
      .command(MissionCommand)
      .exitProcess(false)
      .fail((msg) => {
        throw new Error(msg)
      })
      .parseAsync(["mission", "list", "--help"], {}, (_err, _argv, output) => {
        helpOutput = output
      })
    expect(helpOutput).toContain("--search")
    expect(helpOutput).toMatch(/Mission ID|使命标识/)
    expect(helpOutput).toMatch(/directory|目录/)
  }, 60_000)

  test("CG2-01: deleting a Mission tombstones separately-rooted bound Task root, orchestrator, and worker sessions", async () => {
    await using project = await memoryProject("cg2-01")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await req("/project/current", { headers })).status).toBe(200)

    const createFirstMission = await req("/mission/draft", {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestID: "cg201-mission-1",
        title: "CG2-01 Mission",
        request: "Run bound Task under this Mission.",
        productPillar: "code",
      }),
    })
    expect(createFirstMission.status).toBe(200)
    const createdMission = (await createFirstMission.json()) as { missionID: string; sessionID: string }

    const { projectID, missionSessionID, taskRootID, orchestratorID, workerID } =
      await Instance.provideProjectIdentity({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const missionID = createdMission.missionID
          const missionSessionID = createdMission.sessionID
          // Separately-rooted Task Session (parent_id = NULL) plus orchestrator and worker descendants
          const taskRoot = await Session.create({
            kind: "root",
            title: "CG2-01 Task Root",
            metadata: { mission: { id: missionID, session_id: missionSessionID } },
          })
          const orchestrator = await Session.create({
            parentID: taskRoot.id,
            kind: "orchestrator",
            title: "CG2-01 Orchestrator",
          })
          const worker = await Session.create({
            parentID: orchestrator.id,
            kind: "delegated-worker",
            title: "CG2-01 Worker",
          })
          const taskID = Identifier.descending("task")
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: projectID,
                directory: project.path,
                session_id: taskRoot.id,
                source: "mission",
                title: "CG2-01 Bound Task",
                request: "Execute bound Mission Task",
                kind: "standard",
                product_pillar: "code",
                activity_status: "inactive",
                stopping: false,
                metadata: { actor: "mission", mission: { id: missionID, session_id: missionSessionID } },
                time_created: now,
                time_updated: now,
              })
              .run()
          })
          return {
            projectID,
            missionSessionID,
            taskRootID: taskRoot.id,
            orchestratorID: orchestrator.id,
            workerID: worker.id,
          }
        },
      })

    const deleted = await EngineService.deleteSession(missionSessionID, {
      deleteTasks: true,
      projectID,
      cancellationOrigin: {
        actor: "user",
        source: "mission.delete",
        surface: "api",
        requestID: "req-cg201",
        reason: "CG2-01 delete mission",
        sessionID: missionSessionID,
        missionID: createdMission.missionID,
      },
    })
    expect(deleted.status).toBe("tombstoned")

    // All four Sessions and the bound Task have durable deletion boundaries
    const boundaries = Database.use((db) =>
      db
        .select({ aggregateID: ProtocolEventTable.aggregate_id, type: ProtocolEventTable.type })
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.aggregate_type, "session"),
            eq(ProtocolEventTable.type, "session.deleted"),
          ),
        )
        .all()
        .map((row) => row.aggregateID),
    )
    expect(boundaries).toEqual(
      expect.arrayContaining([missionSessionID, taskRootID, orchestratorID, workerID]),
    )

    // Current Session APIs return 404 for every member of the bound Task tree
    for (const id of [missionSessionID, taskRootID, orchestratorID, workerID]) {
      expect((await req(`/session/${id}`, { headers })).status).toBe(404)
      expect((await req(`/session/${id}/conversation/history`, { headers })).status).toBe(404)
    }

    // Replay reconciliation also converges any historical Mission whose bound Task root lacked a tombstone
    const createReplayMission = await req("/mission/draft", {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestID: "cg201-mission-replay",
        title: "CG2-01 Replay Mission",
        request: "Reconcile historical bound Task root.",
        productPillar: "code",
      }),
    })
    expect(createReplayMission.status).toBe(200)
    const createdReplay = (await createReplayMission.json()) as { missionID: string; sessionID: string }

    const { replayMissionID, replayTaskRootID } = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const missionID = createdReplay.missionID
        const missionSessionID = createdReplay.sessionID
        const taskRoot = await Session.create({
          kind: "root",
          title: "CG2-01 Replay Task Root",
          metadata: { mission: { id: missionID, session_id: missionSessionID } },
        })
        const replayTaskID = Identifier.descending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          const replayTaskRow = {
            id: replayTaskID,
            project_id: projectID,
            directory: project.path,
            session_id: taskRoot.id,
            source: "mission",
            title: "CG2-01 Replay Task",
            request: "Replay bound Mission Task",
            kind: "standard" as const,
            product_pillar: "code" as const,
            activity_status: "inactive" as const,
            stopping: false,
            metadata: { actor: "mission", mission: { id: missionID, session_id: missionSessionID } },
            time_created: now,
            time_updated: now,
          }
          db.insert(EngineTaskTable).values(replayTaskRow).run()
          const insertedTask = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, replayTaskID)).get()!
          appendTaskDeletedBoundaryInTransaction(db, insertedTask)
          appendSessionDeletedBoundaryInTransaction(db, missionSessionID)
        })
        return { replayMissionID: missionSessionID, replayTaskRootID: taskRoot.id }
      },
    })
    const replayed = await EngineService.deleteSession(replayMissionID, { deleteTasks: true, projectID })
    expect(replayed.status).toBe("tombstoned")
    expect((await req(`/session/${replayTaskRootID}`, { headers })).status).toBe(404)
  }, 60_000)

  test("CG2-02 & CG2-05: cancelling a cold-recovered permission settles its tool outcome and completes the assistant", async () => {
    await using project = await memoryProject("cg2-05")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await req("/project/current", { headers })).status).toBe(200)

    async function seedOrphanedPendingBash(label: string) {
      return Instance.provideProjectIdentity({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const session = await Session.create({ kind: "assistant", title: `CG2-05 ${label}` })
          const now = Date.now()
          const userMsgID = Identifier.ascending("message")
          const assistantMsgID = Identifier.ascending("message")
          const toolPartID = Identifier.ascending("part")
          const callID = `call_cg205_${label}`
          const requestID = Identifier.ascending("permission")

          const userInfo = Message.User.parse({
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            author: "operator",
            time: { created: now },
            agent: "build",
            model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
          })
          const assistantInfo = Message.Assistant.parse({
            id: assistantMsgID,
            sessionID: session.id,
            role: "assistant",
            author: "build",
            parentID: userMsgID,
            acceptedInputMessageIDs: [userMsgID],
            time: { created: now + 1 },
            modelID: "deepseek-v4-flash",
            providerID: "deepseek",
            mode: "build",
            agent: "build",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          })
          const toolPart = Message.ToolPart.parse({
            id: toolPartID,
            sessionID: session.id,
            messageID: assistantMsgID,
            type: "tool",
            callID,
            tool: "bash",
            state: {
              status: "running",
              input: { command: `echo ${label}` },
              time: { start: now + 2 },
            },
          })
          await Session.updateMessage(userInfo)
          await Session.updateMessage(assistantInfo)
          await Session.updatePart(toolPart)

          const invocation = {
            projectID,
            sessionID: session.id,
            messageID: assistantMsgID,
            toolCallID: callID,
            providerKind: "builtin" as const,
            providerID: "builtin",
            toolName: "bash",
            args: { command: `echo ${label}` },
          }
          const config = await EffectiveConfig.effective({ sessionID: session.id, expectedProjectID: projectID })
          const descriptor = await permissionDescriptor(invocation, config)
          if (!descriptor) throw new Error("Expected bash invocation to produce a permission descriptor")
          const request = PermissionAuthority.Request.parse({
            id: computePermissionRequestID(invocation, descriptor),
            projectID,
            sessionID: session.id,
            messageID: assistantMsgID,
            toolCallID: callID,
            mode: "ask",
            policyRevision: policyRevision(projectID, session.id, "ask"),
            providerKind: descriptor.providerKind,
            providerID: descriptor.providerID,
            providerDigest: descriptor.providerDigest,
            toolName: descriptor.toolName,
            effectClass: descriptor.effectClass,
            scopeVersion: descriptor.scopeVersion,
            scope: descriptor.scope,
            fingerprint: descriptor.fingerprint,
            summary: descriptor.summary,
            projectGrantEligible: descriptor.projectGrantEligible,
            choices: permissionChoices(descriptor.projectGrantEligible, false),
            timeCreated: now + 3,
          })
          appendEvent(request, "requested", {
            metadata: { choices: request.choices, projectGrantEligible: request.projectGrantEligible },
          })
          return { projectID, sessionID: session.id, assistantMsgID, toolPartID, requestID: request.id }
        },
      })
    }

    // Path 1: Immediate settlement when cancelPendingForSessions wins with 0 in-process waiters
    const immediate = await seedOrphanedPendingBash("immediate")
    const count = await PermissionAuthority.cancelPendingForSessions([immediate.sessionID], "session aborted", "user")
    expect(count).toBe(1)

    const settledImmediate = await MessageStore.get({
      sessionID: immediate.sessionID,
      messageID: immediate.assistantMsgID,
    })
    expect(settledImmediate.info.role).toBe("assistant")
    if (settledImmediate.info.role === "assistant") {
      expect(typeof settledImmediate.info.time.completed).toBe("number")
      expect(settledImmediate.info.finish).toBe("error")
      expect(settledImmediate.info.error?.name).toBe("MessageAbortedError")
    }
    const immediateTool = settledImmediate.parts.find(
      (part): part is Message.ToolPart => part.type === "tool" && part.id === immediate.toolPartID,
    )
    expect(immediateTool?.state.status).toBe("error")
    if (immediateTool?.state.status === "error") {
      expect(immediateTool.state.failure.message).toContain("session aborted")
    }

    // Restart recovery converges with 0 replays once settled
    const converged = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => PermissionAuthority.resumeApprovedContinuations(),
    })
    expect(converged.resumed).toBe(0)

    // Path 2: Crash recovery after cancelled ledger commit settles unfinished tool and assistant idempotently
    const crashCase = await seedOrphanedPendingBash("crash-recovery")
    const skippedCount = await PermissionAuthority.cancelPendingForSessions(
      [crashCase.sessionID],
      "Work stopped",
      "user",
      { skipOrphanSettlement: true },
    )
    expect(skippedCount).toBe(1)

    const recovered = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => PermissionAuthority.resumeApprovedContinuations(),
    })
    expect(recovered.resumed).toBe(1)

    const settledCrash = await MessageStore.get({
      sessionID: crashCase.sessionID,
      messageID: crashCase.assistantMsgID,
    })
    if (settledCrash.info.role === "assistant") {
      expect(typeof settledCrash.info.time.completed).toBe("number")
      expect(settledCrash.info.error?.name).toBe("MessageAbortedError")
    }
    const crashTool = settledCrash.parts.find(
      (part): part is Message.ToolPart => part.type === "tool" && part.id === crashCase.toolPartID,
    )
    expect(crashTool?.state.status).toBe("error")

    const secondPass = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => PermissionAuthority.resumeApprovedContinuations(),
    })
    expect(secondPass.resumed).toBe(0)
  }, 60_000)

  test("CG2-03: Mailbox attributes operator-steer coordination events to operator while preserving worker context", async () => {
    await using project = await memoryProject("cg2-03")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await req("/project/current", { headers })).status).toBe(200)

    const { workerSessionID, steerEventID, workerEventID } = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const root = await Session.create({ kind: "root", title: "CG2-03 Task Root" })
        const worker = await Session.create({ parentID: root.id, kind: "delegated-worker", title: "CG2-03 Worker" })
        const taskID = Identifier.descending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: projectID,
              directory: project.path,
              session_id: root.id,
              title: "CG2-03 Steer Task",
              request: "Exercise operator steer attribution",
              kind: "standard",
              product_pillar: "code",
              activity_status: "inactive",
              stopping: false,
              time_created: now,
              time_updated: now,
            })
            .run()
        })
        let steerEventID = ""
        let workerEventID = ""
        Database.immediateTransaction(() => {
          steerEventID = EngineProtocol.emitInTransaction(
            EngineEvent.AgentCoordinationRequested,
            {
              taskID,
              requestID: "art_cg203_operator_steer",
              sessionID: worker.id,
              agent: "dynamic-generalist",
              blocking: true,
              severity: "blocked",
              summary: `Operator steer for dynamic-generalist session ${worker.id}`,
            },
            {
              source: "operator",
              target: "orchestrator",
              correlationID: "art_cg203_operator_steer",
            },
          ).id
          workerEventID = EngineProtocol.emitInTransaction(
            EngineEvent.AgentCoordinationRequested,
            {
              taskID,
              requestID: "art_cg203_worker_req",
              sessionID: worker.id,
              agent: "dynamic-generalist",
              blocking: true,
              severity: "blocked",
              summary: "Worker requested follow-up coordination",
            },
            {
              source: "dynamic-generalist",
              target: "orchestrator",
              correlationID: "art_cg203_worker_req",
            },
          ).id
        })
        return { workerSessionID: worker.id, steerEventID, workerEventID }
      },
    })

    const all = listMailbox({ limit: 20 })
    const steerItem = all.items.find((item) => item.id === steerEventID)
    const workerItem = all.items.find((item) => item.id === workerEventID)
    expect(steerItem).toMatchObject({
      id: steerEventID,
      eventType: "agent.coordination.requested",
      sourceAgentID: "operator",
      sessionID: workerSessionID,
    })
    expect(steerItem?.body).toContain("dynamic-generalist")
    expect(workerItem).toMatchObject({
      id: workerEventID,
      eventType: "agent.coordination.requested",
      sourceAgentID: "dynamic-generalist",
      sessionID: workerSessionID,
    })

    // Search by operator source matches the operator steer item
    const searched = listMailbox({ search: "operator", limit: 20 })
    expect(searched.items.map((item) => item.id)).toContain(steerEventID)
  }, 60_000)

  test("CG2-04: Task SSE streams terminate cleanly after delivering task.deleted instead of emitting heartbeats", async () => {
    // Pure replay state-machine contract
    const written: string[] = []
    let terminalCallbacks = 0
    const replay = taskEventReplay(
      0,
      0,
      async (data) => {
        written.push(data)
      },
      undefined,
      () => {
        terminalCallbacks += 1
      },
    )
    const nowTs = Date.now()
    const baseEvent = {
      id: "pev_1",
      kind: "event" as const,
      aggregateType: "task" as const,
      aggregateID: "tsk_test",
      taskID: "tsk_test",
      source: "engine.retention",
      emittedAt: nowTs,
      time: { created: nowTs, emitted: nowTs },
      orderKey: "0000000000000001",
      payload: { taskID: "tsk_test" },
    }
    await replay.deliver({ ...baseEvent, id: "pev_1", type: "task.updated", sequence: 1, orderKey: "0000000000000001" })
    expect(replay.terminated).toBe(false)
    await replay.deliver({ ...baseEvent, id: "pev_2", type: "task.deleted", sequence: 2, orderKey: "0000000000000002" })
    expect(replay.terminated).toBe(true)
    expect(terminalCallbacks).toBe(1)
    await replay.deliver({ ...baseEvent, id: "pev_3", type: "task.updated", sequence: 3, orderKey: "0000000000000003" })
    expect(written).toHaveLength(2)

    // Live HTTP SSE stream ends automatically after task.deleted
    await using project = await memoryProject("cg2-04")
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await req("/project/current", { headers })).status).toBe(200)

    const taskID = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "CG2-04 Task Root" })
        const id = Identifier.descending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id,
              project_id: Instance.project.id,
              directory: project.path,
              session_id: root.id,
              title: "CG2-04 Stream Task",
              request: "Exercise deleted task SSE stream closure",
              kind: "standard",
              product_pillar: "code",
              activity_status: "inactive",
              stopping: false,
              time_created: now,
              time_updated: now,
            })
            .run()
        })
        return id
      },
    })

    const sseRes = await req(`/task/${taskID}/events`, { headers })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()

    // Read initial task.connected frame
    let buffer = ""
    while (!buffer.includes("task.connected")) {
      const chunk = await reader.read()
      expect(chunk.done).toBe(false)
      buffer += decoder.decode(chunk.value, { stream: true })
    }

    // Delete the Task while the SSE stream is open
    const delRes = await req(`/task/${taskID}`, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ surface: "api", reason: "CG2-04 delete live stream task" }),
    })
    expect(delRes.status).toBe(200)

    // Stream must deliver task.deleted and close on its own well before any heartbeat
    const tailFrames: string[] = []
    let streamClosed = false
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Task SSE stream did not close after task.deleted")), 4_000)),
      ])
      if (next.done) {
        streamClosed = true
        break
      }
      tailFrames.push(decoder.decode(next.value, { stream: true }))
    }
    const tailEvents = tailFrames
      .join("")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.slice(5).trim()) as { type?: string })
    expect(streamClosed).toBe(true)
    expect(tailEvents.at(-1)?.type).toBe("task.deleted")

    // Subsequent subscription returns 404
    expect((await req(`/task/${taskID}/events`, { headers })).status).toBe(404)
  }, 60_000)
})
