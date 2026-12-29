import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { EngineGoalTable } from "@/engine/engine.sql"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { recordEngineArtifact } from "@/engine/artifact"
import { requireTask } from "@/engine/store"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { RequirementSetArtifactPayloadSchema } from "@/requirements/types"
import { applyGoalGraphMutationInTransaction, GoalRequirementBindingError } from "@/engine/goal-mutation"
import { EngineService } from "@/task-api"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { TodoStore } from "@/session/todo-store"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { MessageTable, ToolPartRequestTable } from "@/session/session.sql"
import { RolloutImportError } from "@/session/rollout-resources"
import {
  captureContinuousGoalUsage,
  createContinuousGoal,
  readContinuousGoal,
  updateContinuousGoal,
} from "@/continuous-goal/store"
import { UsageLedger } from "@/usage"
import { ProjectIndexUnavailableError, resolveProjectIndexRuntime } from "@/runtime/project-index"
import { namedErrorStatus } from "@/server/error-handler"
import { validateJsonRequestBody, validateOptionalJsonRequestBody } from "@/server/validator"
import { parseAcpMcpServersRecord, validateRawAcpMcpServers, wrapStrictAcpStream } from "@/acp/mcp-servers"
import { findDuplicateJsonObjectKey, readStrictJsonRequest } from "@opencorvus-ai/util/strict-json"
import { Config } from "@/config/config"
import { TestHooks } from "@/config/core"
import { isInheritedLeaseOpen } from "@/project/instance-leases"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { Server } from "@/server/server"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { tmpdir } from "./fixture/fixture"
import z from "zod"

describe("Round 19 Slices BY-BZ backend remediation contracts", () => {
  test(
    "BY-01: direct Delivery Slice add and modify bind the Task requirement_set and populate Board traceability",
    async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask(
          { projectPath: tmp.path, title: "BY-01 traceability task" },
          prepareDirectoryTaskBinding,
        )
        const now = Date.now()
        const reqSessionID = Identifier.ascending("session")
        const reqMsgID = Identifier.ascending("message")
        const orchSessionID = Identifier.ascending("session")

        const coverage = {
          status: "complete" as const,
          request_sha256: taskRequestSHA256(requireTask(taskID).request),
          requirement_ids: ["REQ-1"],
          source_artifact_locators: [],
          unresolved: [],
        }
        const requirementSetID = recordEngineArtifact({
          taskID,
          kind: "requirement_set",
          label: "BY-01 requirements",
          payload: RequirementSetArtifactPayloadSchema.parse({
            schema_version: 2,
            requirements: [
              {
                id: "REQ-1",
                description: "Verify second line of sample file",
                type: "explicit",
                acceptance: "Second line matches expected text",
                non_goals: "No extra files",
                evidence_refs: [],
              },
            ],
            decisions: [],
            observed_artifact_locators: [],
            source_artifact_locators: [],
            producer: { session_id: reqSessionID, final_message_id: reqMsgID },
            coverage_receipt: { ...coverage, declaration: coverage, issues: [] },
          }),
        })
        const persistedReqLocator = exactEngineArtifactLocator({ taskID, artifactID: requirementSetID })

        const added = Database.immediateTransaction((db) =>
          applyGoalGraphMutationInTransaction(db, {
            taskID,
            now: now + 10,
            producer: {
              kind: "orchestrator_decision",
              session_id: orchSessionID,
              message_id: Identifier.ascending("message"),
              tool_call_id: "call_by01_add",
              operation: "add",
              reason: "Add slice linked to REQ-1",
              target_goal_id: null,
            },
            mutation: {
              operation: "add",
              goal: {
                title: "Initial slice",
                objective: "Satisfy REQ-1",
                acceptance_specs: [
                  {
                    id: "acc-1",
                    title: "Line check",
                    severity: "essential",
                    source: { kind: "requirement", id: "REQ-1" },
                    scorers: [{ type: "llm_judge", name: "line-check", criteria: "Verify line 2" }],
                  },
                ],
                owned_paths: ["sample.txt"],
              },
            },
          }),
        )
        expect(added.status).toBe("applied")
        const addedGoalRow = Database.use((db) =>
          db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, added.goalID!)).get(),
        )
        expect(addedGoalRow?.requirement_set_artifact_id).toBe(persistedReqLocator.artifact_id)
        expect(addedGoalRow?.requirement_set_artifact_revision).toBe(persistedReqLocator.catalog_revision)

        // Modifying only title must preserve the verified requirement-set binding
        const modified = Database.immediateTransaction((db) =>
          applyGoalGraphMutationInTransaction(db, {
            taskID,
            now: now + 20,
            producer: {
              kind: "orchestrator_decision",
              session_id: orchSessionID,
              message_id: Identifier.ascending("message"),
              tool_call_id: "call_by01_mod",
              operation: "modify",
              reason: "Rename slice",
              target_goal_id: added.goalID!,
            },
            mutation: {
              operation: "modify",
              goalID: added.goalID!,
              values: { title: "Revised slice title" },
            },
          }),
        )
        expect(modified.status).toBe("applied")
        const modifiedGoalRow = Database.use((db) =>
          db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, modified.goalID!)).get(),
        )
        expect(modifiedGoalRow?.requirement_set_artifact_id).toBe(persistedReqLocator.artifact_id)

        const board = await EngineService.getBoard(taskID)
        expect(board.requirements).toHaveLength(1)
        expect(board.requirements[0]!.id).toBe(`${persistedReqLocator.artifact_id}:REQ-1`)
        expect(board.requirements[0]!.claimingDeliverySliceRevisionIDs).toEqual([modified.goalID!])

        // Claiming an unknown requirement ID fails closed with GoalRequirementBindingError
        expect(() =>
          Database.immediateTransaction((db) =>
            applyGoalGraphMutationInTransaction(db, {
              taskID,
              now: now + 30,
              producer: {
                kind: "orchestrator_decision",
                session_id: orchSessionID,
                message_id: Identifier.ascending("message"),
                tool_call_id: "call_by01_bad",
                operation: "add",
                reason: "Invalid requirement reference",
                target_goal_id: null,
              },
              mutation: {
                operation: "add",
                goal: {
                  title: "Bad slice",
                  objective: "Should fail",
                  acceptance_specs: [
                    {
                      id: "acc-bad",
                      title: "Unknown req",
                      severity: "essential",
                      source: { kind: "requirement", id: "REQ-99" },
                      scorers: [{ type: "llm_judge", name: "fail-check", criteria: "Fail" }],
                    },
                  ],
                },
              },
            }),
          ),
        ).toThrow(GoalRequirementBindingError)
      },
    })
  }, 30_000)

  test(
    "BY-02 & BY-04: rollout import restores TodoStore projection and rejects unsettled tool requests before writes",
    async () => {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const source = await Session.create({ kind: "assistant", title: "BY-02 rollout source" })
        const userMsgID = Identifier.ascending("message")
        const assistantMsgID = Identifier.ascending("message")
        const now = Date.now()
        const todos = [{ content: "Verify BY-02 todo hydration", status: "in_progress" as const, priority: "high" as const }]

        await Session.updateMessage({
          id: userMsgID,
          sessionID: source.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "code",
          model: { providerID: "mock", modelID: "mock-model" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: userMsgID,
          type: "text",
          text: "Track todo",
        })
        const assistantBase = {
          id: assistantMsgID,
          sessionID: source.id,
          role: "assistant" as const,
          author: "code",
          parentID: userMsgID,
          time: { created: now + 1 },
          modelID: "mock-model",
          providerID: "mock",
          mode: "code",
          agent: "code",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        await Session.updateMessage(assistantBase)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: assistantMsgID,
          type: "tool",
          callID: "call_todo_by02",
          tool: "todo",
          state: {
            status: "completed",
            input: { todos },
            output: "ok",
            title: "Updated todos",
            metadata: { todos },
            time: { start: now + 2, end: now + 4 },
          },
        })
        await Session.updateMessage({
          ...assistantBase,
          time: { created: now + 1, completed: now + 5 },
          finish: "stop",
        })
        await TodoStore.update({ sessionID: source.id, todos })

        const exported = await SessionEventLog.exportJsonl(source.id)
        const target = await Session.create({ kind: "assistant", title: "BY-02 rollout target" })
        const importedEvents = await SessionEventLog.importJsonl(target.id, exported)
        expect(importedEvents.length).toBeGreaterThan(0)
        expect(TodoStore.get(target.id)).toEqual(todos)

        // BY-04: Rollout with an unsettled tool request (tool_call without tool_result) is rejected cleanly before writing rows
        const openSource = await Session.create({ kind: "assistant", title: "BY-04 open tool source" })
        const openUserID = Identifier.ascending("message")
        const openAssistantID = Identifier.ascending("message")
        const openToolPartID = Identifier.ascending("part")
        await Session.updateMessage({
          id: openUserID,
          sessionID: openSource.id,
          role: "user",
          author: "user",
          time: { created: now + 10 },
          agent: "code",
          model: { providerID: "mock", modelID: "mock-model" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: openSource.id,
          messageID: openUserID,
          type: "text",
          text: "Start tool",
        })
        await Session.updateMessage({
          id: openAssistantID,
          sessionID: openSource.id,
          role: "assistant",
          author: "code",
          parentID: openUserID,
          time: { created: now + 11 },
          modelID: "mock-model",
          providerID: "mock",
          mode: "code",
          agent: "code",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 10, input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        Database.immediateTransaction((db) => {
          db.insert(ToolPartRequestTable)
            .values({
              id: openToolPartID,
              message_id: openAssistantID,
              session_id: openSource.id,
              time_created: now + 12,
              time_updated: now + 12,
              data: {
                tool: "bash",
                callID: "call_open_by04",
                input: { command: "echo running" },
              },
            })
            .run()
        })
        const openExport = await SessionEventLog.exportJsonl(openSource.id)
        const openTarget = await Session.create({ kind: "assistant", title: "BY-04 rejected target" })
        await expect(SessionEventLog.importJsonl(openTarget.id, openExport)).rejects.toThrow(RolloutImportError)
        const targetMessages = Database.use((db) =>
          db.select().from(MessageTable).where(eq(MessageTable.session_id, openTarget.id)).all(),
        )
        expect(targetMessages).toHaveLength(0)
      },
    })
  }, 30_000)

  test(
    "BY-03: active Continuous Goal records exact turn usage and freezes totals once settled and completed",
    async () => {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "BY-03 goal accounting" })
        const goalOwner = {
          kind: "chat" as const,
          id: session.id,
          sessionID: session.id,
          projectID: Instance.project.id,
          directory: tmp.path,
        }
        const goal = createContinuousGoal(
          goalOwner,
          {
            requestID: "req_by03_create",
            objective: "Complete cleanly",
            turnBudget: 2,
          },
          "user",
        )
        const t0 = Date.now()
        const userMsgID = Identifier.ascending("message")
        const assistantMsgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: t0 },
          agent: "code",
          model: { providerID: "mock", modelID: "mock-model" },
          extra: { continuousGoalContinuation: { goalID: goal.id, turnIndex: 1 } },
        })

        // Active turn captures the goal and persists its exact token total through UsageLedger
        const activeCapture = captureContinuousGoalUsage(session.id, "code")
        expect(activeCapture).toBeDefined()
        UsageLedger.record({
          providerID: "mock",
          modelID: "mock-model",
          tokens: { total: 150, input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0,
          billing: undefined,
          projectID: Instance.project.id,
          sessionID: session.id,
          agentID: "code",
          onRecorded: activeCapture,
        })
        expect(readContinuousGoal(goalOwner)?.tokensUsed).toBe(150)

        await Session.updateMessage({
          id: assistantMsgID,
          sessionID: session.id,
          role: "assistant",
          author: "code",
          parentID: userMsgID,
          time: { created: t0 + 1, completed: t0 + 50 },
          modelID: "mock-model",
          providerID: "mock",
          mode: "code",
          agent: "code",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 150, input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })
        // Operator completes the goal AFTER the assistant turn already settled
        await Bun.sleep(10)
        const completed = updateContinuousGoal(
          goalOwner,
          {
            requestID: "req_by03_complete",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "complete",
            reason: "Verified complete",
          },
          "user",
        )
        expect(completed.status).toBe("complete")

        // Post-settlement background memory & follow-up calls leave the settled goal token total frozen at 150
        UsageLedger.record({
          providerID: "mock",
          modelID: "mock-model",
          tokens: { total: 1000, input: 999, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0,
          billing: undefined,
          projectID: Instance.project.id,
          sessionID: session.id,
          agentID: "memory",
          onRecorded: captureContinuousGoalUsage(session.id, "memory"),
        })
        UsageLedger.record({
          providerID: "mock",
          modelID: "mock-model",
          tokens: { total: 501, input: 500, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0,
          billing: undefined,
          projectID: Instance.project.id,
          sessionID: session.id,
          agentID: "code",
          onRecorded: captureContinuousGoalUsage(session.id, "code"),
        })

        const read = readContinuousGoal(goalOwner)
        expect(read?.status).toBe("complete")
        expect(read?.tokensUsed).toBe(150)
      },
    })
  }, 30_000)

  test("BY-07: resolveProjectIndexRuntime honors OPENCORVUS_PROJECT_INDEX and raises 503 ProjectIndexUnavailableError when missing", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-by07-"))
    try {
      const dummyBin = path.join(tmpDir, "opencorvus-project-index.exe")
      await fs.writeFile(dummyBin, "stub-bin", "utf8")
      const resolved = await resolveProjectIndexRuntime({
        env: { OPENCORVUS_PROJECT_INDEX: dummyBin },
      })
      expect(resolved).toBe(dummyBin)

      const missingPath = path.join(tmpDir, "missing-project-index.exe")
      let caught: unknown
      try {
        await resolveProjectIndexRuntime({ env: { OPENCORVUS_PROJECT_INDEX: missingPath } })
      } catch (err) {
        caught = err
      }
      expect(ProjectIndexUnavailableError.isInstance(caught)).toBe(true)
      expect(namedErrorStatus(caught as { name: string })).toBe(503)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test("BZ-01: global and project config reads complete immediately while a project runtime transition is settling", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let releaseSettlement!: () => void
        let enteredSettlement!: () => void
        const settlementStarted = new Promise<void>((resolve) => {
          enteredSettlement = resolve
        })
        const settlementGate = new Promise<void>((resolve) => {
          releaseSettlement = resolve
        })
        TestHooks.beforeProjectRuntimeSettlement = async () => {
          enteredSettlement()
          await settlementGate
        }
        try {
          const writePromise = Config.updateProjectPatch({ username: "r19-bz01-user" })
          await settlementStarted

          // While runtime settlement is held open, global & project config reads must complete promptly without deadlock
          const readGlobal = await Promise.race([
            Config.getGlobal().then(() => "ok"),
            Bun.sleep(1500).then(() => "stalled"),
          ])
          const readProject = await Promise.race([
            Config.get().then((cfg) => cfg.username ?? "missing"),
            Bun.sleep(1500).then(() => "stalled"),
          ])
          expect(readGlobal).toBe("ok")
          expect(readProject).toBe("r19-bz01-user")

          releaseSettlement()
          const finalConfig = await writePromise
          expect(finalConfig.username).toBe("r19-bz01-user")
        } finally {
          TestHooks.beforeProjectRuntimeSettlement = undefined
          releaseSettlement?.()
        }
      },
    })
  }, 30_000)

  test("BZ-04 & BZ-09: shared JSON decoders enforce application/json media type and reject duplicate keys", async () => {
    const schema = z.object({ requestID: z.string().optional() }).strict()

    const plainReq = new Request("http://127.0.0.1/test", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ requestID: "r19" }),
    })
    const plainReqForStrict = plainReq.clone()
    await expect(validateOptionalJsonRequestBody(plainReq, schema)).rejects.toMatchObject({ status: 400 })
    await expect(validateJsonRequestBody(plainReqForStrict, schema)).rejects.toMatchObject({ status: 400 })

    const emptyOptional = new Request("http://127.0.0.1/test", { method: "POST" })
    expect(await validateOptionalJsonRequestBody(emptyOptional, schema)).toEqual({})

    const validReq = new Request("http://127.0.0.1/test", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ requestID: "r19-ok" }),
    })
    expect(await validateOptionalJsonRequestBody(validReq, schema)).toEqual({ requestID: "r19-ok" })

    // Shared @opencorvus-ai/util/strict-json used by Feishu webhook (BZ-09)
    expect(findDuplicateJsonObjectKey('{"challenge":"one","challenge":"two"}')).toBe("challenge")
    const dupWebhook = await readStrictJsonRequest(
      new Request("http://127.0.0.1/hook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"token":"t","challenge":"one","challenge":"two"}',
      }),
    )
    expect(dupWebhook).toMatchObject({ ok: false, code: "duplicate_key", key: "challenge" })

    const textWebhook = await readStrictJsonRequest(
      new Request("http://127.0.0.1/hook", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: '{"token":"t","challenge":"ok"}',
      }),
    )
    expect(textWebhook).toMatchObject({ ok: false, code: "invalid_content_type" })

    const validWebhook = await readStrictJsonRequest(
      new Request("http://127.0.0.1/hook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"token":"t","challenge":"ok"}',
      }),
    )
    expect(validWebhook).toEqual({ ok: true, value: { token: "t", challenge: "ok" } })
  })

  test("BZ-07 & BZ-08: ACP strict mcpServers validation rejects duplicates and malformed declarations with -32602", async () => {
    // BZ-07: duplicate names fail with exact indices
    const dupFailure = validateRawAcpMcpServers([
      { name: "same", type: "http", url: "http://127.0.0.1:18237/mcp", headers: [] },
      { name: "same", type: "http", url: "http://127.0.0.1:18237/other", headers: [] },
    ])
    expect(dupFailure).toMatchObject({ name: "same", indices: [0, 1], path: "mcpServers[1].name" })
    expect(() =>
      parseAcpMcpServersRecord([
        { name: "same", type: "http", url: "http://127.0.0.1:18237/mcp", headers: [] },
        { name: "same", type: "http", url: "http://127.0.0.1:18237/other", headers: [] },
      ]),
    ).toThrow()

    // BZ-08: non-array or incomplete member fails closed with exact path
    expect(validateRawAcpMcpServers("invalid")).toMatchObject({ path: "mcpServers" })
    expect(validateRawAcpMcpServers([{ name: "missingcommand", args: [], env: [] }])).toMatchObject({
      path: "mcpServers[0].command",
      name: "missingcommand",
    })

    // Stream wrapper intercepts malformed session/new before AgentSideConnection and writes -32602 directly
    const written: unknown[] = []
    const inbound = [
      { jsonrpc: "2.0" as const, id: 4, method: "session/new", params: { cwd: "/tmp", mcpServers: "invalid" } },
      { jsonrpc: "2.0" as const, id: 5, method: "session/new", params: { cwd: "/tmp", mcpServers: [] } },
    ]
    const rawStream = {
      readable: new ReadableStream({
        start(controller) {
          for (const frame of inbound) controller.enqueue(frame)
          controller.close()
        },
      }),
      writable: new WritableStream({
        write(chunk) {
          written.push(chunk)
        },
      }),
    }
    const wrapped = wrapStrictAcpStream(rawStream as Parameters<typeof wrapStrictAcpStream>[0])
    const reader = wrapped.readable.getReader()
    const forwarded: unknown[] = []
    while (true) {
      const next = await reader.read()
      if (next.done) break
      forwarded.push(next.value)
    }
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 4,
      error: { code: -32602, message: "Invalid params", data: { path: "mcpServers" } },
    })
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]).toMatchObject({ id: 5, method: "session/new" })
  })

  test("BY-06: isInheritedLeaseOpen accurately reflects active vs outside Instance lease state", async () => {
    expect(isInheritedLeaseOpen()).toBe(false)
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        expect(isInheritedLeaseOpen()).toBe(true)
      },
    })
    expect(isInheritedLeaseOpen()).toBe(false)
  }, 30_000)

  test("BZ-03: strict HttpEmptyQuery rejects undeclared query parameters on gateway message and session side-chat routes", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    const dirHeader = { "x-opencorvus-directory": tmp.path }

    const gwRes = await app.request("http://127.0.0.1/gateway/channel/feishu/message?unexpected=1", {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ conversationID: "c1", text: "hi" }),
    })
    expect(gwRes.status).toBe(400)

    const sideChatRes = await app.request("http://127.0.0.1/session/ses_round19_check/side-chat?unexpected=1", {
      method: "GET",
      headers: dirHeader,
    })
    expect(sideChatRes.status).toBe(400)
  }, 30_000)

  test("CB-01 backend: HostSessionMcpRuntime.prepareCatalog recovers cleanly when a server is removed concurrently", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CB-01 stale catalog recovery" })
        const staleConfig: Config.Info = {
          ...(await Config.get()),
          mcp: {
            "cb01-removed": {
              type: "local",
              command: ["node", "-e", "process.exit(0)"],
            },
          },
        }
        // The live project config has no 'cb01-removed' server (simulating concurrent DELETE /mcp).
        // prepareCatalog must detect the stale pre-turn binding, re-read live config, and settle cleanly.
        await HostSessionMcpRuntime.prepareCatalog(staleConfig, session.id, ["cb01-removed"], tmp.path)
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id)).toEqual([])
      },
    })
  }, 30_000)
})
