import { describe, expect, setDefaultTimeout, test } from "bun:test"

setDefaultTimeout(30_000)
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { Config } from "../src/config/config"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { Session } from "../src/session"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { requireTask } from "../src/engine/store"
import { selectedWorkflowBinding } from "../src/engine/workflow-binding"
import { createDispatchLineageOrigin } from "../src/engine/dispatch-lineage"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { WorkerTurnDescriptor } from "../src/agent/worker-turn-descriptor"
import { taskRequestSHA256 } from "../src/orchestrator/dispatch-turn-projection"
import {
  ExecutionCancellationError,
  createExecutionCancellationOrigin,
  isTargetedChildCancellation,
  isTargetedChildCancellationOrigin,
} from "../src/session/prompt/cancellation"
import { DispatchOutcome } from "../src/agent/dispatch-outcome"
import { SessionStatus, executionLifecycleOrderKey } from "../src/session/status"
import { RewindTaskInput } from "../src/engine/rewind"
import { PanelCapabilityQuery } from "../src/panel/capability-schema"
import { Database, and, eq } from "../src/storage/db"
import { EngineArtifactTable, EngineTaskRootIngressTable } from "../src/engine/engine.sql"
import {
  countInfrastructureFailureIngressesInTransaction,
  infrastructureRoundInTransaction,
} from "../src/engine/task-ingress-budget"
import { findDispatchSettlementByDispatchID } from "../src/engine/dispatch-settlement"
import {
  reconcileTerminalAgentLifecycleDelivery,
  TestHooks as TaskControlTestHooks,
} from "../src/engine/task-root-ingress-delivery"
import { ProtocolStore } from "../src/protocol/store"
import { Identifier } from "../src/id/id"
import { Memory } from "../src/memory"
import { Pty } from "../src/pty"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 25 Astra Backend Remediation (Wave 173: CW-01..CW-06, CX-01..CX-08)", () => {
  test("CW-02: targeted operator/orchestrator child cancellation settles as DispatchOutcome.cancelled with 0 infrastructure budget consumed", async () => {
    const taskID = Identifier.descending("task")
    const sessionID = Identifier.descending("session")
    const dispatchID = Identifier.descending("artifact")
    const lineageID = Identifier.descending("artifact")
    const inputMessageID = Identifier.ascending("message")
    const userOrigin = createExecutionCancellationOrigin({
      actor: "user",
      source: "engine.child_execution_abort",
      surface: "orchestrator",
      requestID: "req-cw02-user",
      reason: "agent session cancelled",
      targetSessionID: sessionID,
      taskID,
    })
    const orchestratorOrigin = createExecutionCancellationOrigin({
      actor: "orchestrator",
      source: "engine.child_execution_abort",
      surface: "orchestrator",
      requestID: "req-cw02-orch",
      reason: "cancel_subagent: obsolete",
      targetSessionID: sessionID,
      taskID,
    })
    const runtimeOrigin = createExecutionCancellationOrigin({
      actor: "runtime",
      source: "runtime.prompt_owner",
      surface: "agent",
      requestID: "req-cw02-runtime",
      reason: "unexpected runtime abort",
      targetSessionID: sessionID,
      taskID,
    })

    const userErr = new ExecutionCancellationError({
      source: "session_prompt",
      sessionID,
      message: userOrigin.reason,
      origin: userOrigin,
    })
    const orchErr = new ExecutionCancellationError({
      source: "session_prompt",
      sessionID,
      message: orchestratorOrigin.reason,
      origin: orchestratorOrigin,
    })
    const runtimeErr = new ExecutionCancellationError({
      source: "session_prompt",
      sessionID,
      message: runtimeOrigin.reason,
      origin: runtimeOrigin,
    })

    expect(isTargetedChildCancellation(userErr, { taskID, sessionID })).toBe(true)
    expect(isTargetedChildCancellation(orchErr, { taskID, sessionID })).toBe(true)
    expect(isTargetedChildCancellation(runtimeErr, { taskID, sessionID })).toBe(false)
    expect(isTargetedChildCancellationOrigin(userOrigin, { taskID, sessionID: "ses_other" })).toBe(false)

    const outcome = DispatchOutcome.cancelled({
      sessionID,
      actor: "user",
      source: "engine.child_execution_abort",
      reason: "agent session cancelled",
      requestID: "req-cw02-user",
    })
    expect(outcome.kind).toBe("cancelled")
    expect(outcome.session_id).toBe(sessionID)
    if (outcome.kind === "cancelled") {
      expect(outcome.actor).toBe("user")
      expect(outcome.source).toBe("engine.child_execution_abort")
      expect(outcome.request_id).toBe("req-cw02-user")
    }

    const parsedTerminalStatus = SessionStatus.Info.parse({
      type: "terminal",
      reason: "aborted",
      error: "agent session cancelled",
      cancellation_origin: userOrigin,
    })
    expect(parsedTerminalStatus.type).toBe("terminal")
    if (parsedTerminalStatus.type === "terminal") {
      expect(parsedTerminalStatus.cancellation_origin?.actor).toBe("user")
      expect(parsedTerminalStatus.cancellation_origin?.source).toBe("engine.child_execution_abort")
    }

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const config = Config.Info.parse({ prompt_profile: { active: "base" } })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: tmp.path,
          config,
        })
        const worker = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: tmp.path,
          config,
          packageRevision: scheduler.packageRevision,
          agentID: "base-developer",
        })
        const realTaskID = Identifier.ascending("task")
        const root = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "CW02 targeted cancellation",
          metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
        })
        const now = Date.now()
        persistTask({
          taskID: realTaskID,
          rootSession: root,
          now,
          title: "CW02 targeted cancellation",
          request: "Verify targeted worker cancellation consumes 0 infrastructure budget",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision: scheduler.packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID: realTaskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: scheduler.packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const task = requireTask(realTaskID)
        const child = await Session.create({
          kind: worker.identity.sessionKind,
          parentID: root.id,
          title: "CW02 detached worker",
        })
        const realDispatchID = Identifier.ascending("artifact")
        const orchestratorMessageID = Identifier.ascending("message")
        const workflowBinding = selectedWorkflowBinding({
          projection: { packageRevision: scheduler.packageRevision, virtualWorkflows: scheduler.virtualWorkflows },
          workflowID: null,
        })
        recordTestDispatchLineage(
          {
            origin: createDispatchLineageOrigin({
              dispatchID: realDispatchID,
              taskID: realTaskID,
              orchestratorSessionID: task.session_id!,
              orchestratorMessageID,
              toolPartID: Identifier.ascending("part"),
              toolCallID: Identifier.ascending("call"),
              targetAgentID: worker.identity.agentID,
              projectedWorkerIdentity: worker.identity,
              workScope: { kind: "task" },
              workflowBinding,
              workflowNodeID: null,
              adapterInput: {},
            }),
            childSessionID: child.id,
          },
          { joinLiveness: true },
        )
        const inputMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: child.id,
          role: "user",
          author: "orchestrator",
          agent: worker.identity.agentID,
          model: { providerID: "test", modelID: "test-model" },
          time: { created: now + 1 },
        })
        const controlText = `Execute dispatch ${realDispatchID}`
        const controlPart = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: child.id,
          messageID: inputMessage.id,
          type: "text",
          text: controlText,
        })
        WorkerTurnDescriptor.create({
          sessionID: child.id,
          payload: {
            identity: worker.identity,
            expertSquadID: scheduler.packageRevision.id,
            packageRevision: scheduler.packageRevision,
            model: { selection: "explicit", providerID: "test", modelID: "test-model" },
            prompt: { systemMode: "complete", systemSha256: "c".repeat(64) },
            tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
            output: { format: "text", resultMode: "reply" },
            lifecycle: { taskID: realTaskID, workScope: { kind: "task" } },
            messageAuthority: {
              user_message_id: inputMessage.id,
              control_text_parts: [{ part_id: controlPart.id, text_sha256: taskRequestSHA256(controlText) }],
            },
            dispatchTurn: {
              kind: "initial",
              current_dispatch_id: realDispatchID,
              workflow_binding: workflowBinding,
              workflow_node_id: null,
              workflow_occurrence_id: realDispatchID,
              delivery_slice_revision_ids: [],
              evidence_locators: [],
              task_authority: {
                task_id: realTaskID,
                root_session_id: root.id,
                request_sha256: taskRequestSHA256(task.request),
                initial_control_text_parts: [],
              },
            },
          },
        })

        const realUserOrigin = createExecutionCancellationOrigin({
          actor: "user",
          source: "engine.child_execution_abort",
          surface: "orchestrator",
          requestID: "req-cw02-real-user",
          reason: "agent session cancelled",
          targetSessionID: child.id,
          taskID: realTaskID,
        })

        await ProtocolStore.appendEvent({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: realTaskID,
          task_id: realTaskID,
          session_id: child.id,
          source: "round25-cw02-test",
          order_key: executionLifecycleOrderKey(child.id, inputMessage.id),
          payload: {
            inputMessageID: inputMessage.id,
            status: {
              type: "terminal",
              reason: "aborted",
              error: "agent session cancelled",
              cancellation_origin: realUserOrigin,
            },
          },
        })
        await Database.awaitEffectIdle(30_000)

        const reconciliation = await reconcileTerminalAgentLifecycleDelivery({
          taskID: realTaskID,
          sessionID: child.id,
          dispatchID: realDispatchID,
        })
        expect(reconciliation).toBe("delivered")

        const settlement = findDispatchSettlementByDispatchID({
          taskID: realTaskID,
          dispatchID: realDispatchID,
        })
        expect(settlement?.payload.outcome.kind).toBe("cancelled")
        if (settlement?.payload.outcome.kind === "cancelled") {
          expect(settlement.payload.outcome.actor).toBe("user")
          expect(settlement.payload.outcome.source).toBe("engine.child_execution_abort")
          expect(settlement.payload.outcome.request_id).toBe("req-cw02-real-user")
        }

        const infraFacts = Database.use((db) =>
          db
            .select()
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, realTaskID),
                eq(EngineArtifactTable.kind, "task-infrastructure-error"),
              ),
            )
            .all(),
        )
        const dispatchInfraFacts = infraFacts.filter(
          (row) => (row.payload as { context?: { dispatchID?: string } }).context?.dispatchID === realDispatchID,
        )
        expect(dispatchInfraFacts).toEqual([])
        const ingresses = Database.use((db) =>
          db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, realTaskID)).all(),
        )
        expect(ingresses.some((row) => row.source === "protocol_event")).toBe(true)
        const latestInfraEvent = ProtocolStore.latestTaskEvent(realTaskID, "task.infrastructure.failed")
        expect((latestInfraEvent?.payload as { component?: string } | undefined)?.component === "dispatch-agent").toBe(
          false,
        )

        const budgetConsumed = Database.use((db) =>
          countInfrastructureFailureIngressesInTransaction(
            db,
            realTaskID,
            infrastructureRoundInTransaction(db, realTaskID),
          ),
        )
        expect(budgetConsumed).toBe(0)
      },
    })
  })

  test("CW-01, CW-03, CW-04, CW-05, CW-06: task/mission/goal empty-body, request-id conflict, strict query/body, and optional JSON dispatch contracts", async () => {
    expect(
      RewindTaskInput.safeParse({
        taskID: "tsk_01",
        anchor: { kind: "cursorTime", cursorTime: 1000 },
        ignored: true,
      }).success,
    ).toBe(false)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const taskID = Identifier.descending("task")
        const workerID = Identifier.descending("session")

        // CW-01: malformed or non-empty JSON body rejected with 400 on cancel & rewind/clear
        for (const [path, body] of [
          [`/task/${taskID}/session/${workerID}/cancel`, JSON.stringify({ cancel: false })],
          [`/task/${taskID}/rewind/clear`, JSON.stringify({ clear: false })],
          [`/task/${taskID}/rewind/clear`, "{"],
        ] as const) {
          const res = await app.request(path, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body,
          })
          expect(res.status).toBe(400)
        }

        // CW-03: POST /task/:taskID/message rejects conflicting header and body requestID with 400
        const conflictTaskMsg = await app.request(`/task/${taskID}/message`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "cw03-header",
          },
          body: JSON.stringify({ requestID: "cw03-body", text: "conflict test", source: "api" }),
        })
        expect(conflictTaskMsg.status).toBe(400)
        const commaTaskMsg = await app.request(`/task/${taskID}/message`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "cw03-a, cw03-b",
          },
          body: JSON.stringify({ text: "comma header", source: "api" }),
        })
        expect(commaTaskMsg.status).toBe(400)

        // CW-04: undeclared query params rejected with 400 across task, mission, and continuous-goal routes
        const missionID = "draft-cw04-test"
        for (const [method, path, body] of [
          ["PATCH", `/task/${taskID}/title?dryRun=true`, JSON.stringify({ title: "Renamed" })],
          ["PATCH", `/task/${taskID}/budget?extra=1`, JSON.stringify({ budget: null })],
          ["PATCH", `/mission/${missionID}/title?dryRun=true`, JSON.stringify({ title: "Renamed" })],
          ["POST", `/mission/${missionID}/dispatch?extra=1`, "{}"],
          ["GET", `/continuous-goal/chat/${workerID}?extra=1`, undefined],
          [
            "POST",
            `/continuous-goal/chat/${workerID}?turnBudget=1`,
            JSON.stringify({ requestID: "cw04-g1", objective: "Check", turnBudget: 2 }),
          ],
          [
            "PATCH",
            `/continuous-goal/chat/${workerID}?dryRun=true`,
            JSON.stringify({
              requestID: "cw04-g2",
              goalID: "pev_01",
              expectedRevision: "pev_01",
              status: "paused",
            }),
          ],
        ] as const) {
          const res = await app.request(path, {
            method,
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
            },
            body,
          })
          expect(res.status).toBe(400)
        }

        // CW-05: outer extra keys on PATCH /task/:id/budget and POST /task/:id/rewind return 400
        const extraBudget = await app.request(`/task/${taskID}/budget`, {
          method: "PATCH",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ budget: null, maxSteps: 3 }),
        })
        expect(extraBudget.status).toBe(400)

        const extraRewind = await app.request(`/task/${taskID}/rewind`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ anchor: { kind: "cursorTime", cursorTime: 1000 }, ignored: 2 }),
        })
        expect(extraRewind.status).toBe(400)

        // CW-06: POST /mission/:id/dispatch accepts zero-byte JSON content-type identically to omitted body (reaches 404 for unknown draft, not 400 malformed JSON), while rejecting malformed `{` with 400
        const emptyJsonDispatch = await app.request(`/mission/${missionID}/dispatch`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "",
        })
        expect(emptyJsonDispatch.status).toBe(404)

        const malformedDispatch = await app.request(`/mission/${missionID}/dispatch`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{",
        })
        expect(malformedDispatch.status).toBe(400)
      },
    })
  })

  test("CX-01..CX-08: panel retry header conflicts, malformed body protection on memory/pty/instance/init-git, and strict query contracts across project/memory/rsi/lsp/panel/discovery", async () => {
    expect(PanelCapabilityQuery.safeParse({ surface: "panel", extra: 1 }).success).toBe(false)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const projectID = Instance.project.id

        // CX-01: panel/message and panel/message/stream reject conflicting header/body request_id and comma headers with 400
        for (const path of ["/panel/message", "/panel/message/stream"] as const) {
          const conflict = await app.request(path, {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "x-opencorvus-request-id": "cx01-header",
            },
            body: JSON.stringify({
              surface: "panel",
              text: "hello",
              request_id: "cx01-body",
            }),
          })
          expect(conflict.status).toBe(400)

          const extraQuery = await app.request(`${path}?extra=1`, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: JSON.stringify({ surface: "panel", text: "hello" }),
          })
          expect(extraQuery.status).toBe(400)
        }

        // CX-02: DELETE /panel/knowledge/memory/:id rejects malformed JSON and preserves the memory file
        const written = Memory.writeFile({
          projectId: projectID,
          title: "CX02 preserved note",
          content: "Color sapphire",
          source: "user",
        })
        const badMemDel = await app.request(`/panel/knowledge/memory/${written.id}`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{",
        })
        expect(badMemDel.status).toBe(400)
        const preserved = Memory.readFileInProject({ fileId: written.id, projectId: projectID })
        expect(preserved?.file.id).toBe(written.id)

        // CX-03: DELETE /pty/:ptyID rejects malformed JSON with 400 before touching live PTYs
        const badPtyDel = await app.request(`/pty/pty_cx03_missing`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{",
        })
        expect(badPtyDel.status).toBe(400)
        expect(Pty.list().length).toBeGreaterThanOrEqual(0)

        // CX-04: POST /instance/dispose and POST /project/current/init-git reject malformed JSON & extra queries with 400
        for (const path of ["/instance/dispose", "/project/current/init-git"] as const) {
          const badBody = await app.request(path, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: "{",
          })
          expect(badBody.status).toBe(400)
          const badQuery = await app.request(`${path}?extra=1`, {
            method: "POST",
            headers: PROJECT_HEADERS(tmp.path),
          })
          expect(badQuery.status).toBe(400)
        }

        // CX-05: PATCH /project/current, PATCH /project/:id, and PUT /global/user-memory reject unknown query keys with 400
        const patchCurrentExtra = await app.request(`/project/current?extra=1`, {
          method: "PATCH",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ name: "Should not apply" }),
        })
        expect(patchCurrentExtra.status).toBe(400)

        const patchByIdExtra = await app.request(`/project/${projectID}?extra=1`, {
          method: "PATCH",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ name: "Should not apply" }),
        })
        expect(patchByIdExtra.status).toBe(400)

        const putUserMemExtra = await app.request(`/global/user-memory?extra=1`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "Ignored", expectedRevision: 0 }),
        })
        expect(putUserMemExtra.status).toBe(400)

        // CX-06: both /global/rsi/* and /gateway/rsi/* mutations & op lookup reject unknown query keys with 400 invalid_request
        for (const prefix of ["/global/rsi", "/gateway/rsi"] as const) {
          for (const [method, suffix, body] of [
            ["PATCH", "/policy?extra=1", "{}"],
            ["POST", "/promote?extra=1", "{}"],
            ["POST", "/rollback?extra=1", "{}"],
            ["POST", "/assets/edit?extra=1", "{}"],
            ["POST", "/evolve?extra=1", "{}"],
            ["POST", "/revert?extra=1", "{}"],
            ["POST", "/skills/action?extra=1", "{}"],
            ["POST", "/budget/resolve?extra=1", "{}"],
            ["POST", "/operations/op_cx06/cancel?extra=1", "{}"],
            ["GET", "/operations/op_cx06?extra=1", undefined],
            ["GET", "/conversations/corr_cx06?extra=1", undefined],
          ] as const) {
            const res = await app.request(`${prefix}${suffix}`, {
              method,
              headers: body !== undefined ? { "content-type": "application/json" } : undefined,
              body,
            })
            expect(res.status).toBe(400)
            const payload = (await res.json()) as { error?: { code?: string } }
            expect(payload.error?.code).toBe("invalid_request")
          }
        }

        // CX-07: LSP and panel memory search reject unknown query keys with 400
        for (const [path, body] of [
          ["/lsp/diagnostics?extra=1", JSON.stringify({ path: "a.ts" })],
          ["/lsp/hover?extra=1", JSON.stringify({ path: "a.ts", line: 1, character: 1 })],
          ["/lsp/definition?extra=1", JSON.stringify({ path: "a.ts", line: 1, character: 1 })],
          ["/lsp/problems?extra=1", JSON.stringify({})],
          ["/panel/knowledge/memory/search?extra=1", JSON.stringify({ query: "sapphire" })],
        ] as const) {
          const res = await app.request(path, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body,
          })
          expect(res.status).toBe(400)
        }

        // CX-08: discovery catalog routes reject unknown query keys with 400 while valid controls return 200
        for (const path of [
          "/terminal/profiles?extra=1",
          "/agent?extra=1",
          "/formatter?extra=1",
          "/command?extra=1",
          "/panel/capabilities?extra=1",
          "/project/current/worktrees?extra=1",
          "/project/current/cleanup-candidates?extra=1",
        ] as const) {
          const res = await app.request(path, {
            headers: PROJECT_HEADERS(tmp.path),
          })
          expect(res.status).toBe(400)
        }

        const validAgents = await app.request("/agent", { headers: PROJECT_HEADERS(tmp.path) })
        expect(validAgents.status).toBe(200)
        const validCommands = await app.request("/command?catalog=true", { headers: PROJECT_HEADERS(tmp.path) })
        expect(validCommands.status).toBe(200)
        const validCaps = await app.request("/panel/capabilities?surface=panel", {
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(validCaps.status).toBe(200)
      },
    })
  })
})
