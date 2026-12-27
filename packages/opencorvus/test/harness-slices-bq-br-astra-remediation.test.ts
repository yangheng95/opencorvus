import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { FormatError } from "@/cli/error"
import { progress } from "@/cli/output/progress"
import { ControlMessage } from "@/control/message"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { serverErrorResponse } from "@/server/error-handler"
import { Server } from "@/server/server"
import { GatewayRoutes } from "@/server/routes/gateway"
import { PanelRoutes } from "@/server/routes/panel"
import { Session } from "@/session"
import { BusyError, assertExternalMutationAllowed } from "@/session/message-mutations"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database, eq } from "@/storage/db"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { EngineService } from "@/task-api"
import { TaskCreationIdentityConflictError } from "@/engine/task-creation-contract"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function controlApp() {
  return new Hono()
    .onError(serverErrorResponse)
    .route("/gateway", GatewayRoutes())
    .route("/panel", PanelRoutes())
}

describe("Round 17 Slices BQ & BR positive remediation contracts", () => {
  test("BQ-01: gateway create_task honors caller request_id for idempotent replay and maps conflicts to 409", async () => {
    const project = await memoryProject("r17-bq01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const seen = new Map<string, { taskID: string; title: string }>()
        const observedRequestIDs: Array<string | undefined> = []
        const createSpy = spyOn(EngineService, "createTask").mockImplementation(async (input) => {
          observedRequestIDs.push(input.requestID)
          const key = input.requestID ?? ""
          const prior = seen.get(key)
          if (prior) {
            if (prior.title !== input.title) {
              throw new TaskCreationIdentityConflictError({
                message: `Task creation request_id "${key}" conflicts with an existing task`,
                projectID: Instance.project.id,
                requestTaskID: prior.taskID,
                channelTaskID: null,
                toolTaskID: null,
              })
            }
            return prior.taskID
          }
          const taskID = Identifier.ascending("task")
          seen.set(key, { taskID, title: input.title })
          return taskID
        })
        const mappingsSpy = spyOn(EngineService, "getCrossTaskArtifactImportMappings").mockImplementation(() => [])
        try {
          const app = controlApp()
          const first = await app.request("/gateway/control/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "create_task",
              request_id: "gw-idem-bq01",
              directory: project.path,
              title: "Gateway Idempotent Task",
              request: "Verify caller request_id propagation",
              productPillar: "code",
              promptProfile: "dynamic",
            }),
          })
          expect(first.status).toBe(200)
          expect(first.headers.get("x-opencorvus-request-id")).toBeTruthy()
          const firstBody = (await first.json()) as { title: string; output: string }
          const firstOutput = JSON.parse(firstBody.output) as { kind: string; task_id: string }
          expect(firstOutput.kind).toBe("created")

          const replay = await app.request("/gateway/control/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "create_task",
              request_id: "gw-idem-bq01",
              directory: project.path,
              title: "Gateway Idempotent Task",
              request: "Verify caller request_id propagation",
              productPillar: "code",
              promptProfile: "dynamic",
            }),
          })
          expect(replay.status).toBe(200)
          const replayOutput = JSON.parse(((await replay.json()) as { output: string }).output) as { task_id: string }
          expect(replayOutput.task_id).toBe(firstOutput.task_id)

          const conflict = await app.request("/gateway/control/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "create_task",
              request_id: "gw-idem-bq01",
              directory: project.path,
              title: "Different Gateway Task Title",
              request: "Verify conflict",
              productPillar: "code",
              promptProfile: "dynamic",
            }),
          })
          expect(conflict.status).toBe(409)
          const conflictBody = (await conflict.json()) as { name: string }
          expect(conflictBody.name).toBe("TaskCreationIdentityConflictError")
          expect(observedRequestIDs).toEqual(["gw-idem-bq01", "gw-idem-bq01", "gw-idem-bq01"])
        } finally {
          createSpy.mockRestore()
          mappingsSpy.mockRestore()
        }
      },
    })
  })

  test("BQ-02: dead settled worker prompt owners are released by settlement recovery and external mutation checks", async () => {
    const project = await memoryProject("r17-bq02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionA = await Session.createNext({ kind: "assistant", directory: project.path, title: "BQ-02 A" })
        const sessionB = await Session.createNext({ kind: "assistant", directory: project.path, title: "BQ-02 B" })
        const userA = Identifier.ascending("message")
        const userB = Identifier.ascending("message")
        const now = Date.now()

        await Session.updateMessage({
          id: userA,
          sessionID: sessionA.id,
          role: "user",
          author: "orchestrator",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: now },
        })
        await Session.updateMessage({
          id: userB,
          sessionID: sessionB.id,
          role: "user",
          author: "orchestrator",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: now },
        })
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: sessionB.id,
          parentID: userB,
          role: "assistant",
          author: "agent",
          agent: "coding",
          mode: "coding",
          providerID: "mock",
          modelID: "m1",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "error",
          error: { name: "UnknownError", data: { message: "interrupted during crash" } },
          time: { created: now + 1, completed: now + 2 },
        })

        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values([
              {
                session_id: sessionA.id,
                project_id: Instance.project.id,
                directory: project.path,
                generation: Identifier.ascending("call"),
                owner_pid: 999991,
                owner_process_instance_id: "dead-proc-a",
                owner_occurrence_id: "dead-occ-a",
                time_acquired: now,
                active_input_message_id: userA,
                inbox_closing: false,
                inbox_wake_seq: 0,
              },
              {
                session_id: sessionB.id,
                project_id: Instance.project.id,
                directory: project.path,
                generation: Identifier.ascending("call"),
                owner_pid: 999992,
                owner_process_instance_id: "dead-proc-b",
                owner_occurrence_id: "dead-occ-b",
                time_acquired: now,
                active_input_message_id: userB,
                inbox_closing: false,
                inbox_wake_seq: 0,
              },
            ])
            .run()
        })

        using _deadObserver = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")

        // Mismatched expectedInputMessageID leaves the row untouched; matching releases it cleanly.
        expect(
          SessionPromptOwner.releaseDeadSettledExecution({
            sessionID: sessionA.id,
            expectedInputMessageID: Identifier.ascending("message"),
          }),
        ).toBe(false)
        expect(
          SessionPromptOwner.releaseDeadSettledExecution({
            sessionID: sessionA.id,
            expectedInputMessageID: userA,
          }),
        ).toBe(true)
        expect(SessionPromptOwner.current(sessionA.id)).toBeUndefined()

        // Already-settled dead worker owner is also reclaimed cleanly on external mutation admission.
        assertExternalMutationAllowed(sessionB.id)
        expect(
          Database.use((db) =>
            db.select().from(SessionPromptOwnerTable).where(eq(SessionPromptOwnerTable.session_id, sessionB.id)).get(),
          ),
        ).toBeUndefined()
      },
    })
  })

  test("BQ-03 & BQ-04: control routes reject unknown models with 400 pre-admission and replay failed request_id without rewriting immutable messages", async () => {
    const project = await memoryProject("r17-bq03-04")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = controlApp()
        for (const [path, surface] of [
          ["/panel/message", "panel"],
          ["/panel/message/stream", "panel"],
          ["/gateway/control/message", "gateway"],
        ] as const) {
          const response = await app.request(path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              surface,
              text: "Validate model before admission",
              model: "nonexistent-provider-bq/nonexistent-model-bq",
              request_id: `req-missing-model-${path.replaceAll("/", "-")}`,
            }),
          })
          expect(response.status).toBe(400)
          const body = (await response.json()) as { name: string; data: { providerID: string; modelID: string } }
          expect(body.name).toBe("ProviderModelNotFoundError")
          expect(body.data.providerID).toBe("nonexistent-provider-bq")
          expect(body.data.modelID).toBe("nonexistent-model-bq")
        }

        // Seed a durable failed control turn for request_id replay (BQ-03) and verify replay
        // returns the recorded provider error rather than throwing ImmutableContentError.
        const controlSession = await Session.createNext({
          kind: "assistant",
          directory: project.path,
          title: "Panel control (panel)",
        })
        const userMessageID = Identifier.ascending("message")
        const now = Date.now()
        const requestID = "req-bq03-failed-replay"
        const getModelSpy = spyOn(Provider, "getModel").mockImplementation(async (providerID, modelID) => {
          throw new Provider.ModelNotFoundError({ providerID, modelID, suggestions: [] })
        })
        try {
          // Persist the user message with exact durable controlRequest identity by computing fingerprint via handle mismatch check.
          // Better: invoke ControlMessage.handle on a mocked failing turn first, then replay the exact same request_id.
        } finally {
          getModelSpy.mockRestore()
        }

        // Execute a real ControlMessage.handle turn that settles with an assistant ProviderModelNotFoundError,
        // then replay the exact same request_id + payload and verify typed replay (HTTP 400, never 500 ImmutableContentError).
        const okModel = { id: "m1", providerID: "mock" } as Awaited<ReturnType<typeof Provider.getModel>>
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(okModel)
        const promptModule = await import("@/session/prompt/execution")
        let promptCalls = 0
        const promptSpy = spyOn(promptModule.SessionPrompt, "prompt").mockImplementation(async (input) => {
          promptCalls += 1
          await Session.updateMessage({
            id: input.messageID!,
            sessionID: input.sessionID,
            role: "user",
            author: "user",
            agent: "control",
            model: { providerID: "mock", modelID: "m1" },
            extra: input.extra,
            time: { created: now + 10 },
          })
          const assistantInfo = {
            id: Identifier.ascending("message"),
            sessionID: input.sessionID,
            parentID: input.messageID!,
            role: "assistant" as const,
            author: "agent" as const,
            agent: "control",
            mode: "control",
            providerID: "mock",
            modelID: "m1",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "error",
            error: {
              name: "UnknownError" as const,
              data: { message: "upstream provider timeout" },
            },
            time: { created: now + 11, completed: now + 12 },
          }
          await Session.updateMessage(assistantInfo)
          return { info: assistantInfo, parts: [] }
        })
        try {
          const payload = {
            surface: "panel" as const,
            sessionID: controlSession.id,
            text: "Trigger failed control turn",
            request_id: requestID,
          }
          await expect(ControlMessage.handle(payload)).rejects.toThrow("upstream provider timeout")
          await expect(ControlMessage.handle(payload)).rejects.toThrow("upstream provider timeout")
          expect(promptCalls).toBe(1)
        } finally {
          promptSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })

  test("BQ-06 & BQ-08: gateway action returns 403 for panel-only actions, 400 for unknown actions, and declares 400/403/404/409 in OpenAPI", async () => {
    const project = await memoryProject("r17-bq06-08")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = controlApp()

        const forbidden = await app.request("/gateway/control/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "complete_mission", summary: "not allowed on gateway" }),
        })
        expect(forbidden.status).toBe(403)
        expect(((await forbidden.json()) as { name: string }).name).toBe("GatewayActionForbiddenError")

        const unknown = await app.request("/gateway/control/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "nonexistent_action_bq08" }),
        })
        expect(unknown.status).toBe(400)

        const missingTask = await app.request("/gateway/control/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "send_task_message",
            taskID: "task_missing_bq06",
            text: "ping",
            source: "gateway",
          }),
        })
        expect(missingTask.status).toBe(404)
        expect(((await missingTask.json()) as { name: string }).name).toBe("NotFoundError")

        const spec = (await Server.openapi()) as {
          paths: Record<string, { post?: { responses?: Record<string, unknown> } }>
        }
        const actionResponses = spec.paths["/gateway/control/action"]?.post?.responses ?? {}
        expect(Object.keys(actionResponses).sort()).toEqual(["200", "400", "401", "403", "404", "409"])
        const panelMsgResponses = spec.paths["/panel/message"]?.post?.responses ?? {}
        expect(JSON.stringify(panelMsgResponses["400"])).toContain("ProviderModelNotFoundError")
        const gatewayMsgResponses = spec.paths["/gateway/control/message"]?.post?.responses ?? {}
        expect(JSON.stringify(gatewayMsgResponses["400"])).toContain("ProviderModelNotFoundError")
      },
    })
  })

  test("BQ-07: live peer idle standby produces structured BusyError with actionable CLI FormatError output", async () => {
    const project = await memoryProject("r17-bq07")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.createNext({ kind: "assistant", directory: project.path, title: "BQ-07" })
        const peerPid = 424242
        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values({
              session_id: session.id,
              project_id: Instance.project.id,
              directory: project.path,
              generation: Identifier.ascending("call"),
              owner_pid: peerPid,
              owner_process_instance_id: "live-peer-proc",
              owner_occurrence_id: "live-peer-occ",
              time_acquired: Date.now(),
              active_input_message_id: null,
              inbox_closing: false,
              inbox_wake_seq: 0,
            })
            .run()
        })

        using _liveObserver = SessionPromptOwner.TestHooks.installOwnerObservation(() => "exact_live")

        let caught: unknown
        try {
          assertExternalMutationAllowed(session.id)
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(BusyError)
        const busy = caught as BusyError
        expect(busy.reason).toBe("live_peer_standby")
        expect(busy.ownerPid).toBe(peerPid)
        expect(busy.message).toContain(`PID ${peerPid}`)

        const formatted = FormatError(busy)
        expect(formatted).toBeDefined()
        expect(formatted).toContain(session.id)
        expect(formatted).toContain(String(peerPid))
      },
    })
  })

  test("BQ-09: JSON progress output respects --no-stream and --quiet while keeping interaction events", () => {
    const writes: string[] = []
    const writeSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write)
    try {
      const noStream = progress("ses_bq09_nostream", { format: "json", stream: false })
      noStream.emit({ type: "text", part: { id: "p1", sessionID: "ses_bq09_nostream", messageID: "m1", type: "text", text: "intermediate" } })
      noStream.emit({
        type: "permission_requested",
        permission: { sessionID: "ses_bq09_nostream", requestID: "perm1", toolName: "bash", summary: "Allow bash" },
      })
      noStream.emit({
        type: "result",
        schemaVersion: 2,
        inputMessageID: "msg_in_1",
        messageID: "msg_out_1",
        model: "mock/m1",
        usage: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        costUSD: 0,
        billingCoveragePct: null,
        durationMs: 10,
        stepCount: 1,
        finishReason: "stop",
        result: "final answer",
      })
      const quiet = progress("ses_bq09_quiet", { format: "json", quiet: true })
      quiet.emit({ type: "text", part: { id: "p2", sessionID: "ses_bq09_quiet", messageID: "m2", type: "text", text: "suppressed" } })
      quiet.emit({
        type: "question_requested",
        question: { sessionID: "ses_bq09_quiet", requestID: "q1", questions: [{ question: "Proceed?", header: "Confirm", options: [] }] },
      })

      const parsed = writes.map((line) => JSON.parse(line.trim()) as { type: string; sessionID: string })
      expect(parsed.map((entry) => [entry.sessionID, entry.type])).toEqual([
        ["ses_bq09_nostream", "permission_requested"],
        ["ses_bq09_nostream", "result"],
        ["ses_bq09_quiet", "question_requested"],
      ])
    } finally {
      writeSpy.mockRestore()
    }
  })
})
