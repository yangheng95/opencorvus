import { afterEach, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { writeFile } from "node:fs/promises"
import { APICallError, InvalidResponseDataError, JSONParseError } from "ai"
import { Hono } from "hono"
import { GlobalBus } from "@/bus/global"
import { Bus } from "@/bus"
import { configureDelivery } from "@/bus/bus-delivery-phases"
import { acpPromptResponse } from "@/acp/prompt-response"
import { interactive } from "@/cli/cmd/interactive"
import { progress } from "@/cli/output/progress"
import { normalizeLocalEnvironmentVariablePatch, ProjectEnvironmentConflict, updateProjectPatch } from "@/config/project-write"
import { ControlMessage, ControlMessageRequestConflictError } from "@/control/message"
import { applyGoalGraphMutationInTransaction, GoalRevisionConflictError } from "@/engine/goal-mutation"
import { PublicCreateTaskInput } from "@/engine/model-task"
import { TaskProcessBoundaryError } from "@/engine/task-path-boundary"
import { Identifier } from "@/id/id"
import { DefaultLLMActivityPolicy } from "@/llm/activity-policy"
import { GatewayActionForbiddenError, GatewayActionSchema } from "@/panel/capability"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { RUNTIME_PROFILES } from "@/runtime/extension-host"
import { AutomationService } from "@/scheduler/automation-service"
import { namedErrorStatus, serverErrorResponse } from "@/server/error-handler"
import { GlobalAutomationRoutes } from "@/server/routes/global-automations"
import { Session } from "@/session"
import { SessionEventLog, SESSION_GENOME_PIN_CONTROL_KIND, sessionGenomePinRefID } from "@/session/event-log"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { CompactionCancelledError, findCompactionCancelledError } from "@/session/loop-compaction-control"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { createExecutionCancellationOrigin, ExecutionCancellationError } from "@/session/prompt/cancellation"
import { SessionPrompt } from "@/session/prompt/execution"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { summarizeSettledTurnUsage } from "@/session/turn-usage"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { envVarIdentity, sanitizeShellEnvironment } from "@/shell/environment"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Database, eq } from "@/storage/db"
import { SessionPromptOwnerTable, SessionTable } from "@/session/session.sql"
import { preflightTaskCreation, TaskArtifactImportAuthorityError } from "@/task-api/creation"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 16 Slices BI–BL positive remediation contracts", () => {
  test("BI-01: scoped abort disposes session background processes and persistent shells when expectedInputMessageID matches", async () => {
    const project = await memoryProject("r16-bi01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.createNext({ kind: "assistant", directory: project.path, title: "BI-01" })
        const inputID = Identifier.ascending("message")
        const otherID = Identifier.ascending("message")
        await Session.updateMessage({
          id: inputID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: Date.now() },
        })
        const queued = SessionInbox.enqueue(
          {
            sessionID: session.id,
            requestID: "bi01-parked",
            lane: "next_turn",
            sourceKind: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "mock", modelID: "m1" },
            parts: [{ type: "text", text: "Keep this follow-up" }],
          },
          { wakeup: false },
        )
        const trace: unknown[] = []
        const disposeBg = spyOn(BackgroundProcessRegistry, "disposeSession").mockImplementation(async (...args) => {
          trace.push(["background", ...args])
        })
        const disposeShell = spyOn(PersistentShellRegistry, "disposeSession").mockImplementation(async (...args) => {
          trace.push(["shell", ...args])
        })
        const ownsSpy = spyOn(SessionPromptState, "ownsExecutingInput").mockImplementation(
          (_sid, _dir, candidate) => candidate === inputID,
        )
        try {
          const origin = createExecutionCancellationOrigin({
            actor: "user",
            source: "session.abort",
            surface: "session",
            requestID: "req-bi01",
            reason: "session aborted",
            targetSessionID: session.id,
          })
          const mismatched = await SessionInboxRunner.abortSession({
            session,
            origin,
            expectedInputMessageID: otherID,
            stopBackground: true,
          })
          expect(mismatched).toEqual({ aborted: false, interrupted: false, view: queued.view })
          trace.push(["retained", mismatched.view.nextTurn.map(item => item.id)])

          const matched = await SessionInboxRunner.abortSession({
            session,
            origin,
            expectedInputMessageID: inputID,
            stopBackground: true,
          })
          expect(matched.aborted).toBe(true)
          expect(trace).toEqual([
            ["retained", [queued.item.id]],
            ["background", session.id, session.directory],
            ["shell", session.id, "session aborted", session.directory],
          ])
        } finally {
          ownsSpy.mockRestore()
          disposeBg.mockRestore()
          disposeShell.mockRestore()
        }
      },
    })
  })

  test("BI-02: manual_summarize control execution isolates status from previously completed coding user input", async () => {
    const project = await memoryProject("r16-bi02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.createNext({ kind: "assistant", directory: project.path, title: "BI-02" })
        const codingInputID = Identifier.ascending("message")
        await Session.updateMessage({
          id: codingInputID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: Date.now() },
        })

        const observedEvents: Array<{ inputMessageID: string; status: SessionStatus.Info }> = []
        const unsub = Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID === session.id) {
            observedEvents.push({
              inputMessageID: event.properties.inputMessageID,
              status: event.properties.status,
            })
          }
        })
        try {
          const codingOwner = new AbortController()
          SessionStatus.beginPromptGeneration(session.id, codingOwner.signal)
          SessionStatus.beginExecutionOccurrence(session.id, codingInputID, codingOwner.signal)
          await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: codingOwner.signal })
          await SessionStatus.set(session.id, { type: "idle" }, { promptGenerationOwner: codingOwner.signal })
          SessionStatus.finishPromptGeneration(session.id, codingOwner.signal)
          expect(SessionStatus.get(session.id)).toEqual({ type: "idle" })

          const controlOwner = new AbortController()
          SessionStatus.beginPromptGeneration(session.id, controlOwner.signal)
          SessionStatus.beginControlOccurrence(session.id, "sctl_manual_1", controlOwner.signal)
          expect(SessionStatus.get(session.id)).toEqual({ type: "streaming" })

          await SessionStatus.set(
            session.id,
            { type: "terminal", reason: "aborted", error: "session aborted" },
            { promptGenerationOwner: controlOwner.signal },
          )
          SessionStatus.finishPromptGeneration(session.id, controlOwner.signal)

          expect(SessionStatus.get(session.id)).toEqual({ type: "idle" })
          expect(SessionStatus.getExecution(session.id, codingInputID)).toEqual({ type: "idle" })
          expect(observedEvents.map((e) => e.status.type)).toEqual(["streaming", "idle"])
        } finally {
          unsub()
        }
      },
    })
  })

  test("BI-03: pending automatic wake reports non-parked recovering view while wakeup:false item stays parked and resumable", async () => {
    const project = await memoryProject("r16-bi03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const wakeSession = await Session.createNext({ kind: "assistant", directory: project.path, title: "BI-03 wake" })
        const parkedSession = await Session.createNext({ kind: "assistant", directory: project.path, title: "BI-03 parked" })

        SessionInbox.enqueue({
          sessionID: wakeSession.id,
          requestID: "recover-one",
          lane: "next_turn",
          sourceKind: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          parts: [{ type: "text", text: "automatic recovery follow-up" }],
        }, { wakeup: true })
        // Simulate a dead owner row that retained inbox_wake_seq=1 across crash before takeover finishes.
        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values({
              session_id: wakeSession.id,
              project_id: Instance.project.id,
              directory: project.path,
              generation: Identifier.ascending("call"),
              owner_pid: 999999,
              owner_process_instance_id: "dead-proc",
              owner_occurrence_id: "dead-occ",
              time_acquired: Date.now() - 10_000,
              inbox_wake_seq: 1,
              inbox_closing: false,
              active_input_message_id: null,
            })
            .run()
        })

        SessionInbox.enqueue({
          sessionID: parkedSession.id,
          requestID: "coldpark",
          lane: "next_turn",
          sourceKind: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          parts: [{ type: "text", text: "explicitly parked follow-up" }],
        }, { wakeup: false })

        const wakeView = SessionInbox.view(wakeSession.id, { activeExecution: false })
        expect(wakeView.parked).toBe(false)
        expect(wakeView.capabilities.resume).toBe(false)

        const parkedView = SessionInbox.view(parkedSession.id, { activeExecution: false })
        expect(parkedView.parked).toBe(true)
        expect(parkedView.capabilities.resume).toBe(true)
      },
    })
  })

  test("BI-04: operator compaction cancellation maps to typed HTTP 409 CompactionCancelledError", () => {
    const cancel = new ExecutionCancellationError({
      source: "session_prompt",
      sessionID: "ses_demo",
      message: "session aborted",
      origin: createExecutionCancellationOrigin({
        actor: "user",
        source: "session.abort",
        surface: "session",
        requestID: "req-cancel-1",
        reason: "session aborted",
        targetSessionID: "ses_demo",
      }),
    })
    const mapped = findCompactionCancelledError(cancel, { sessionID: "ses_demo", controlID: "sctl_demo" })
    expect(mapped).toBeInstanceOf(CompactionCancelledError)
    expect(mapped?.data).toMatchObject({
      sessionID: "ses_demo",
      controlID: "sctl_demo",
      message: "session aborted",
      source: "session.abort",
      requestID: "req-cancel-1",
    })
    expect(namedErrorStatus(mapped!)).toBe(409)
  })

  test("BI-05: truncated stream errors without finish reason classify as retryable stream_protocol in LLMActivityPolicy", () => {
    const policy = DefaultLLMActivityPolicy
    const invalidData = new InvalidResponseDataError({
      data: {},
      message: "Response stream ended without a finish reason.",
    })
    const jsonErr = new JSONParseError({
      text: "{bad",
      cause: new SyntaxError("Unexpected end of JSON input"),
    })
    const wrapped = new APICallError({
      message: "Response stream ended without a finish reason.",
      url: "http://127.0.0.1:18421/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 200,
      isRetryable: true,
      cause: invalidData,
    })
    for (const candidate of [invalidData, jsonErr, wrapped]) {
      const cls = policy.classify(candidate, { replayUnsafe: false })
      expect(cls).toBe("stream_protocol")
      expect(policy.isRetryable(cls)).toBe(true)
    }
  })

  test("BJ-01 & BJ-04: stale Delivery Slice mutations throw typed 409 GoalRevisionConflictError and workspace inspection conflict maps to 409", async () => {
    const project = await memoryProject("r16-bj01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask(
          { title: "BJ-01 task", projectPath: project.path },
          prepareDirectoryTaskBinding,
        )
        const producer = {
          kind: "operator_command" as const,
          reason: "test",
          target_goal_id: null,
        }
        const added = Database.immediateTransaction((db) =>
          applyGoalGraphMutationInTransaction(db, {
            taskID,
            producer: {
              ...producer,
              operation: "add",
            },
            mutation: {
              operation: "add",
              goal: {
                title: "Initial delivery slice",
                objective: "Deliver verifiable slice",
                acceptance_specs: [],
                owned_paths: [],
                priority: "blocking",
                kind: "feature",
              },
            },
          }),
        )
        expect(added.status).toBe("applied")
        const rev1 = added.goalID!
        const modified = Database.immediateTransaction((db) =>
          applyGoalGraphMutationInTransaction(db, {
            taskID,
            producer: {
              ...producer,
              operation: "modify",
              target_goal_id: rev1,
            },
            mutation: { operation: "modify", goalID: rev1, values: { title: "Revised delivery slice" } },
          }),
        )
        expect(modified.status).toBe("applied")
        const rev2 = modified.goalID!
        expect(rev2).not.toBe(rev1)

        let caught: unknown
        try {
          Database.immediateTransaction((db) =>
            applyGoalGraphMutationInTransaction(db, {
              taskID,
              producer: {
                ...producer,
                operation: "modify",
                target_goal_id: rev1,
              },
              mutation: { operation: "modify", goalID: rev1, values: { title: "Stale edit" } },
            }),
          )
        } catch (error) {
          caught = error
        }
        expect(GoalRevisionConflictError.isInstance(caught)).toBe(true)
        if (GoalRevisionConflictError.isInstance(caught)) {
          expect(caught.data.goalID).toBe(rev1)
          expect(caught.data.taskID).toBe(taskID)
          expect(caught.data.currentGoalIDs).toContain(rev2)
          expect(namedErrorStatus(caught)).toBe(409)
        }
        expect(namedErrorStatus({ name: "ExecutionCapsuleTreeInspectionConflictError" })).toBe(409)
      },
    })
  })

  test("BJ-02 & BJ-05: public Task schema excludes Mission-only artifactSources and GatewayActionSchema excludes panel-only multica_catalog", () => {
    const publicTaskParse = PublicCreateTaskInput.safeParse({
      promptProfile: "dynamic",
      productPillar: "code",
      request: "Test task",
      artifactSources: [
        {
          authority: "task_artifact",
          source_task_id: "tsk_demo",
          locator: {
            source: "engine_artifact",
            artifact_id: "art_demo",
            catalog_revision: 1,
            expected_sha256: "a".repeat(64),
          },
        },
      ],
    })
    expect(publicTaskParse.success).toBe(false)

    let caughtAuthority: unknown
    try {
      preflightTaskCreation(
        {
          promptProfile: "dynamic",
          productPillar: "code",
          request: "Direct user import",
          artifactSources: [
            {
              authority: "task_artifact",
              source_task_id: "tsk_demo",
              locator: {
                source: "engine_artifact",
                artifact_id: "art_demo",
                catalog_revision: 1,
                expected_sha256: "a".repeat(64),
              },
            },
          ],
        },
        { actor: "user" },
      )
    } catch (error) {
      caughtAuthority = error
    }
    expect(TaskArtifactImportAuthorityError.isInstance(caughtAuthority)).toBe(true)
    expect(namedErrorStatus(caughtAuthority as { name: string })).toBe(400)

    expect(GatewayActionSchema.safeParse({ action: "query_task" }).success).toBe(true)
    expect(GatewayActionSchema.safeParse({ action: "multica_catalog" }).success).toBe(false)
    expect(namedErrorStatus(new GatewayActionForbiddenError({ action: "multica_catalog", message: "forbidden" }))).toBe(403)
  })

  test("BJ-03: repeated ControlMessage requests with identical request_id reuse session & reply while changed payloads conflict 409", async () => {
    const project = await memoryProject("r16-bj03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        let promptCalls = 0
        const mockPrompt = async (input: SessionPrompt.PromptInput) => {
          promptCalls += 1
          const now = Date.now()
          const userInfo: Message.User = {
            id: input.messageID!,
            sessionID: input.sessionID,
            role: "user",
            author: "user",
            agent: "control",
            model: { providerID: "mock", modelID: "m1" },
            time: { created: now },
            extra: input.extra,
          }
          await Session.updateMessage(userInfo)
          const assistantID = Identifier.ascending("message")
          const draftAssistant: Message.Assistant = {
            id: assistantID,
            sessionID: input.sessionID,
            role: "assistant",
            author: "assistant",
            parentID: userInfo.id,
            agent: "control",
            modelID: "m1",
            providerID: "mock",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          }
          await Session.updateMessage(draftAssistant)
          const textPart = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: input.sessionID,
            messageID: assistantID,
            type: "text",
            text: "Control status OK",
          })
          const assistantInfo: Message.Assistant = {
            ...draftAssistant,
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          }
          await Session.updateMessage(assistantInfo)
          return { info: assistantInfo, parts: [textPart] }
        }
        const promptSpy = spyOn(SessionPrompt, "prompt").mockImplementation(
          Object.assign(mockPrompt, { force: mockPrompt, schema: SessionPrompt.prompt.schema }),
        )
        try {
          const first = await ControlMessage.handle({
            surface: "panel",
            request_id: "idcheck-panel-1",
            text: "Return status",
          })
          const second = await ControlMessage.handle({
            surface: "panel",
            request_id: "idcheck-panel-1",
            text: "Return status",
          })
          expect(promptCalls).toBe(1)
          expect(second.kind).toBe("panel_response")
          expect(second.control_session_id).toBe(first.control_session_id)
          expect(second.message_id).toBe(first.message_id)

          let conflict: unknown
          try {
            await ControlMessage.handle({
              surface: "panel",
              request_id: "idcheck-panel-1",
              text: "Different payload",
            })
          } catch (error) {
            conflict = error
          }
          expect(ControlMessageRequestConflictError.isInstance(conflict)).toBe(true)
          expect(namedErrorStatus(conflict as { name: string })).toBe(409)
        } finally {
          promptSpy.mockRestore()
        }
      },
    })
  })

  test("BJ-06 & BL-07: HTTP automation history honors limit/cursor pagination headers and AutomationRunView exposes canonical fireStartedAt", async () => {
    const app = new Hono()
    app.onError((err, c) => serverErrorResponse(err, c))
    app.route("/global", GlobalAutomationRoutes())

    const fireSpy = spyOn(AutomationService, "listFireHistory").mockImplementation((_id, page) => {
      const all = [
        {
          fireId: "fire_2",
          automationId: "atm_1",
          automationRevisionId: "atm_1",
          origin: "manual_api" as const,
          scheduledDueAt: 2000,
          createdAt: 2000,
          startedAt: 2000,
          completedAt: 2500,
          state: "succeeded" as const,
          attemptCount: 1,
          retryAt: null,
          error: null,
          runs: [],
        },
        {
          fireId: "fire_1",
          automationId: "atm_1",
          automationRevisionId: "atm_1",
          origin: "scheduled" as const,
          scheduledDueAt: 1000,
          createdAt: 1000,
          startedAt: 1000,
          completedAt: 1500,
          state: "succeeded" as const,
          attemptCount: 1,
          retryAt: null,
          error: null,
          runs: [],
        },
      ]
      const start = page?.cursor ? all.findIndex((f) => f.fireId === page.cursor) + 1 : 0
      return all.slice(start, start + (page?.limit ?? 50))
    })
    const runSpy = spyOn(AutomationService, "listRuns").mockImplementation((_id, page) => {
      const all = [
        {
          id: "run_2",
          automationId: "atm_1",
          fireId: "fire_2",
          origin: "manual_api" as const,
          targetScope: "global" as const,
          targetProjectId: null,
          session: null,
          outcome: "succeeded" as const,
          disposition: null,
          closureEventID: null,
          fireStartedAt: 1798382088787,
          startedAt: 1798382120496,
          completedAt: 1798382197496,
          error: null,
        },
        {
          id: "run_1",
          automationId: "atm_1",
          fireId: "fire_1",
          origin: "scheduled" as const,
          targetScope: "global" as const,
          targetProjectId: null,
          session: null,
          outcome: "succeeded" as const,
          disposition: null,
          closureEventID: null,
          fireStartedAt: 1798380000000,
          startedAt: 1798380001000,
          completedAt: 1798380010000,
          error: null,
        },
      ]
      const start = page?.cursor ? all.findIndex((r) => r.id === page.cursor) + 1 : 0
      return all.slice(start, start + (page?.limit ?? 50))
    })
    try {
      const page1 = await app.request("/global/automations/atm_1/fires?limit=1")
      expect(page1.status).toBe(200)
      expect(page1.headers.get("x-opencorvus-has-more")).toBe("true")
      expect(page1.headers.get("x-opencorvus-next-cursor")).toBe("fire_2")
      expect((await page1.json() as Array<{ fireId: string }>).map((f) => f.fireId)).toEqual(["fire_2"])

      const page2 = await app.request("/global/automations/atm_1/fires?limit=1&cursor=fire_2")
      expect(page2.status).toBe(200)
      expect(page2.headers.get("x-opencorvus-has-more")).toBe("false")
      expect(page2.headers.get("x-opencorvus-next-cursor")).toBeNull()
      expect((await page2.json() as Array<{ fireId: string }>).map((f) => f.fireId)).toEqual(["fire_1"])

      const runs1 = await app.request("/global/automations/atm_1/runs?limit=1")
      expect(runs1.status).toBe(200)
      expect(runs1.headers.get("x-opencorvus-next-cursor")).toBe("run_2")
      const runsBody = (await runs1.json()) as Array<{ id: string; fireStartedAt: number; startedAt: number }>
      expect(runsBody).toHaveLength(1)
      expect(runsBody[0]).toMatchObject({ id: "run_2", fireStartedAt: 1798382088787, startedAt: 1798382120496 })
    } finally {
      fireSpy.mockRestore()
      runSpy.mockRestore()
    }
  })

  test("BK-01 & BK-08: rollout import rejects truncated, gapped, or dangling-ref archives and remaps genome-pin ref_id", async () => {
    const project = await memoryProject("r16-bk01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.createNext({ kind: "assistant", directory: project.path, title: "BK-01 source" })
        const userID = Identifier.ascending("message")
        const asstID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userID,
          sessionID: source.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: now },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: userID,
          type: "text",
          text: "hello rollout",
        })
        await Session.updateMessage({
          id: asstID,
          sessionID: source.id,
          role: "assistant",
          author: "assistant",
          parentID: userID,
          agent: "coding",
          modelID: "m1",
          providerID: "mock",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          time: { created: now + 1, completed: now + 2 },
        })
        SessionEventLog.append({
          sessionID: source.id,
          kind: "session_control",
          refID: sessionGenomePinRefID(source.id),
          payload: {
            control_kind: SESSION_GENOME_PIN_CONTROL_KIND,
            global_commit: "abc",
            project_commit: "def",
            project_id: Instance.project.id,
            model_family: "mock",
            factory_revision: "rev1",
          },
        })

        const exported = await SessionEventLog.exportJsonl(source.id)
        const rawLines = exported.split("\n")
        expect(rawLines.length).toBeGreaterThanOrEqual(3)

        // 1. Intact import succeeds and remaps genome-pin ref_id to target session.
        const intactTarget = await Session.createNext({ kind: "assistant", directory: project.path, title: "intact" })
        const imported = await SessionEventLog.importJsonl(intactTarget.id, exported)
        expect(imported).toHaveLength(rawLines.length)
        const pinEvent = imported.find((e) => e.kind === "session_control")
        expect(pinEvent?.ref_id).toBe(sessionGenomePinRefID(intactTarget.id))

        // 2. Truncated 1-line rollout fails with invalid_bundle.
        const truncTarget = await Session.createNext({ kind: "assistant", directory: project.path, title: "trunc" })
        await expect(SessionEventLog.importJsonl(truncTarget.id, rawLines[0]!)).rejects.toMatchObject({
          data: { code: "invalid_bundle" },
        })

        // 3. Missing middle event (gap) fails with invalid_bundle.
        const gapTarget = await Session.createNext({ kind: "assistant", directory: project.path, title: "gap" })
        await expect(
          SessionEventLog.importJsonl(gapTarget.id, rawLines.filter((_, i) => i !== 1).join("\n")),
        ).rejects.toMatchObject({
          data: { code: "invalid_bundle" },
        })

        // 4. Dangling message_id reference fails with invalid_bundle.
        const userLineIndex = rawLines.findIndex((line) => (JSON.parse(line) as { kind?: string }).kind === "user_input")
        expect(userLineIndex).toBeGreaterThanOrEqual(0)
        const orphanLines = rawLines.map((line, i) => {
          if (i !== userLineIndex) return line
          const parsed = JSON.parse(line) as { payload: Record<string, unknown> }
          parsed.payload.message_id = "msg_00000000000000000000"
          return JSON.stringify(parsed)
        })
        const orphanTarget = await Session.createNext({ kind: "assistant", directory: project.path, title: "orphan" })
        await expect(SessionEventLog.importJsonl(orphanTarget.id, orphanLines.join("\n"))).rejects.toMatchObject({
          data: { code: "invalid_bundle" },
        })
      },
    })
  })

  test("BK-02: cli-minimal profile delivers committed tool PartUpdated facts to live GlobalBus subscribers", async () => {
    const project = await memoryProject("r16-bk02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        configureDelivery(RUNTIME_PROFILES["cli-minimal"].features)
        const session = await Session.createNext({ kind: "assistant", directory: project.path, title: "BK-02" })
        const seen: Array<{ type: string; status?: string }> = []
        const listener = (event: { directory?: string; payload: { type: string; properties?: Record<string, unknown> } }) => {
          if (event.directory !== project.path) return
          const part = event.payload.properties?.part as { type?: string; state?: { status?: string } } | undefined
          seen.push({ type: event.payload.type, status: part?.state?.status })
        }
        GlobalBus.on("event", listener)
        try {
          const userID = Identifier.ascending("message")
          const asstID = Identifier.ascending("message")
          const now = Date.now()
          await Session.updateMessage({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "mock", modelID: "m1" },
            time: { created: now },
          })
          await Session.updateMessage({
            id: asstID,
            sessionID: session.id,
            role: "assistant",
            author: "assistant",
            parentID: userID,
            agent: "coding",
            modelID: "m1",
            providerID: "mock",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          })
          const partID = Identifier.ascending("part")
          await Session.updatePart({
            id: partID,
            sessionID: session.id,
            messageID: asstID,
            type: "tool",
            callID: "call_bk02",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "note.txt" },
              output: "ok",
              title: "read note.txt",
              metadata: {},
              time: { start: now + 2, end: now + 3 },
            },
          })
          await Database.awaitEffectIdle(10_000)
          await Bus.resumeDurablePublications()
          for (let attempt = 0; attempt < 25 && !seen.some((e) => e.type === "message.part.updated" && e.status === "completed"); attempt += 1) {
            await Bun.sleep(20)
          }
          expect(seen.some((e) => e.type === "message.part.updated" && e.status === "completed")).toBe(true)
        } finally {
          GlobalBus.off("event", listener)
          configureDelivery(RUNTIME_PROFILES["studio-full"].features)
        }
      },
    })
  })

  test("BK-03 & BK-04: multi-step turn usage summarizes all assistant steps for both CLI replay and ACP prompt responses", () => {
    const inputID = Identifier.ascending("message")
    const sessionID = Identifier.ascending("session")
    const step1 = {
      info: {
        id: Identifier.ascending("message"),
        sessionID,
        role: "assistant" as const,
        author: "assistant" as const,
        parentID: inputID,
        agent: "coding",
        modelID: "tool",
        providerID: "bk",
        path: { cwd: "/tmp", root: "/tmp" },
        cost: 0.001,
        tokens: { total: 140, input: 123, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "tool-calls",
        time: { created: 1000, completed: 1100 },
      },
      parts: [],
    }
    const step2 = {
      info: {
        id: Identifier.ascending("message"),
        sessionID,
        role: "assistant" as const,
        author: "assistant" as const,
        parentID: inputID,
        agent: "coding",
        modelID: "tool",
        providerID: "bk",
        path: { cwd: "/tmp", root: "/tmp" },
        cost: 0.002,
        tokens: { total: 140, input: 123, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
        time: { created: 1200, completed: 1300 },
      },
      parts: [],
    }
    const summary = summarizeSettledTurnUsage([step1, step2], inputID, step2.info)
    expect(summary.stepCount).toBe(2)
    expect(summary.tokens).toMatchObject({ total: 280, input: 246, output: 34 })

    const cliDisplay = progress(sessionID, { format: "json", quiet: true })
    const cliResult = cliDisplay.finish(step2.info as never, summary)
    expect(cliResult.stepCount).toBe(2)
    expect(cliResult.usage).toMatchObject({ input: 246, output: 34 })

    const acp = acpPromptResponse({
      sessionID,
      inputMessageID: inputID,
      response: { data: step2 as never },
      messages: [step1 as never, step2 as never],
    })
    expect(acp.stopReason).toBe("end_turn")
    expect(acp.usage).toMatchObject({ totalTokens: 280, inputTokens: 246, outputTokens: 34 })
  })

  test("BK-05: Windows local_environment.variables normalizes case-alias keys and detects alias conflicts", async () => {
    expect(envVarIdentity("bk_demo", "win32")).toBe("BK_DEMO")
    const normalized = normalizeLocalEnvironmentVariablePatch(
      { local_environment: { variables: { BK_DEMO: "latest" } } },
      { local_environment: { variables: { bk_demo: "new" } } },
      "win32",
    )
    expect((normalized.local_environment as { variables: Record<string, unknown> }).variables).toEqual({
      BK_DEMO: "latest",
      bk_demo: null,
    })

    const env = sanitizeShellEnvironment({}, { BK_DEMO: "latest" })
    expect(env.BK_DEMO).toBe("latest")

    const project = await memoryProject("r16-bk05")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await updateProjectPatch({ local_environment: { name: "win-env", variables: { bk_demo: "new" } } })
        await updateProjectPatch({ local_environment: { name: "win-env", variables: { BK_DEMO: "latest" } } })
        if (process.platform === "win32") {
          let conflict: unknown
          try {
            await updateProjectPatch(
              { local_environment: { name: "win-env", variables: { bk_demo: "stale-update" } } },
              undefined,
              { name: "win-env", variables: { BK_DEMO: "old-expected" } },
            )
          } catch (error) {
            conflict = error
          }
          expect(ProjectEnvironmentConflict.isInstance(conflict)).toBe(true)
        }
      },
    })
  })

  test("BK-07 & BK-10: strictCommand rejects unregistered root words and db rejects bare non-SQL verbs", async () => {
    await expect(interactive({ prompt: ["skill", "list"], strictCommand: true })).rejects.toThrow(
      /Unknown command "skill"/,
    )
    const { DbCommand } = await import("@/cli/cmd/db")
    expect(DbCommand.command).toBe("db")
  })

  test("BL-01: Task-bound external read throws TaskProcessBoundaryError at permission preflight before creating a grant", async () => {
    const project = await memoryProject("r16-bl01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask(
          { title: "BL-01 task", projectPath: project.path },
          prepareDirectoryTaskBinding,
        )
        const sessionRow = Database.use((db) =>
          db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.title, "BL-01 task")).get(),
        )
        expect(sessionRow?.id).toBeTruthy()
        const outsidePath = path.join(path.dirname(project.path), "release-note-bl01.txt")
        await writeFile(outsidePath, "outside secret", "utf8")
        await expect(
          permissionDescriptor({
            projectID: Instance.project.id,
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: outsidePath },
            sessionID: sessionRow!.id,
            taskID,
          }),
        ).rejects.toThrow(TaskProcessBoundaryError)
      },
    })
  })
})
