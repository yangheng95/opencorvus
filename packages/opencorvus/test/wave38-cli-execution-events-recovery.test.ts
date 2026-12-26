import { afterEach, expect, setSystemTime, test } from "bun:test"
import path from "node:path"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { GlobalBus } from "@/bus/global"
import { rightSidebarConversationMetadata } from "@/chat/identity"
import { decodeMcpInitialization } from "@/cli/cmd/mcp"
import { runRequest } from "@/cli/cmd/run-client"
import { interrupt } from "@/cli/execution/actions"
import { sessionAgent } from "@/cli/execution/session"
import { turn } from "@/cli/execution/turn"
import { participantLabel } from "@/cli/interactive/i18n"
import { Config } from "@/config/config"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { History } from "@/cli/interactive/history"
import { EngineTaskTable } from "@/engine/engine.sql"
import {
  persistProcessShutdownRecoveryHandoffs,
  persistTaskRootIngressInTransaction,
  shutdownFrontierInTransaction,
} from "@/engine/task-root-ingress-delivery"
import { settleEstablishedTaskIdle } from "./fixture/engine-task"
import { latestTaskIngressInTransaction } from "@/engine/task-stop-fence"
import { requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { EventService } from "@/scheduler/event-service"
import { taskEventReplay } from "@/server/routes/orchestrator"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { completedReplyToUserMessage, continuationInputs } from "@/session/completed-reply"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database } from "@/storage/db"
import { memoryProject, memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { resetHookProjects, trustProjectHooks } from "./fixture/hooks"
import { controlledProviderDefinition, startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"

afterEach(resetMemoryDatabase)
const model = { providerID: "wave38", modelID: "session-prompt-owner-model" }

test("a stop hook and structured correction share one streamed budget and rebind their receipts on import", async () => {
  await using project = await memoryDirectory()
  const submit = (result: string) => ({ name: "StructuredOutput", arguments: { result } })
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [submit("draft"), undefined, submit("verified")],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    const script =
      "if (!JSON.parse(require('fs').readFileSync(0,'utf8')).stop_hook_active) console.log(JSON.stringify({reason:'Check again',hookSpecificOutput:{decision:'block'}}))"
    await Bun.write(
      path.join(project.path, ".opencorvus", "hooks.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ name: "verify", command: JSON.stringify(process.execPath) + " -e " + JSON.stringify(script) }],
        },
      }),
    )
    await trustProjectHooks(project.path)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Verification" })
        const steps: number[] = []
        const appendSystemPrompt = "Include the deployment checklist."
        const reply = await SessionLoop.withStepHook(
          sessionID,
          ({ step }) => {
            steps.push(step)
          },
          () =>
            SessionPrompt.prompt({
              sessionID,
              agent: "chat",
              model,
              author: "user",
              format: {
                type: "json_schema",
                retryCount: 2,
                schema: {
                  type: "object",
                  properties: { result: { type: "string" } },
                  required: ["result"],
                },
              },
              extra: { turnOptions: { maxSteps: 3, appendSystemPrompt } },
              parts: [{ type: "text", text: "Verify the plan." }],
            }),
        )
        await SessionPrompt.waitForFinish(sessionID, project.path)
        expect(steps).toEqual([1, 2, 3])
        expect(reply.info).toMatchObject({ structured: { result: "verified" } })
        const requests = provider.promptRequests()
        expect(requests).toHaveLength(3)
        for (const { body } of requests) {
          expect(body).toMatchObject({ stream: true, model: model.modelID })
          expect(
            JSON.stringify((body as { messages: { role: string }[] }).messages.filter((m) => m.role === "system")),
          ).toContain(appendSystemPrompt)
        }
        const capped = await Session.create({ kind: "assistant", title: "Final hook" })
        const blocked = await SessionPrompt.prompt({
          sessionID: capped.id,
          model,
          agent: "chat",
          author: "user",
          extra: { turnOptions: { maxSteps: 1 } },
          parts: [{ type: "text", text: "Check once." }],
        })
        expect(blocked.info).toMatchObject({
          finish: "error",
          error: { data: { message: expect.stringContaining("Check again") } },
        })
        expect(provider.promptRequests()).toHaveLength(4)
        const destination = await Session.create({ kind: "assistant", title: "Restored" })
        await SessionEventLog.importJsonl(destination.id, await SessionEventLog.exportJsonl(sessionID))
        const rows = await Session.messages({ sessionID: destination.id })
        const users = rows.flatMap((row) => (row.info.role === "user" ? [row.info] : []))
        expect(users.map((user) => user.author)).toEqual(["user", "hook", "orchestrator"])
        expect(users.map(participantLabel)).toEqual([
          participantLabel({ role: "user" }),
          expect.stringMatching(/Hook|钩子/),
          expect.stringMatching(/Orchestrator|编排器/),
        ])
        const ids = users.map((user) => user.id)
        expect(continuationInputs(users[1]!)).toEqual(ids.slice(0, 2))
        expect(continuationInputs(users[2]!)).toEqual(ids)
        expect((await completedReplyToUserMessage(destination.id, ids[0]!, false))?.info).toMatchObject({
          acceptedInputMessageIDs: ids,
          structured: { result: "verified" },
        })
      },
    })
  } finally {
    await provider.server.stop(true)
    await resetHookProjects()
  }
}, 90000)

test("the final allowed provider step settles missing structured output with its typed error", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: "plain" }] })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Limit" })
        const reply = await SessionPrompt.prompt({
          sessionID,
          agent: "chat",
          model,
          author: "user",
          format: { type: "json_schema", retryCount: 3, schema: { type: "object" } },
          extra: { turnOptions: { maxSteps: 1, appendSystemPrompt: "Return a checklist." } },
          parts: [{ type: "text", text: "Verify." }],
        })
        expect(reply.info).toMatchObject({ finish: "error", error: { name: "StructuredOutputPayloadError" } })
        expect(provider.promptRequests()).toHaveLength(1)
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60000)

const input = { sessionID: "ses_root", messageID: "msg_original", text: "Check", files: [] }

/** Real SDK transport, with deliberately controlled event and response timing. */
function transport(mode: "answer" | "question" | "changed" | "idle" | "permission") {
  let publish: (type: string, properties: object) => void
  const question = {
    id: "que_child",
    sessionID: "ses_child",
    questions: [],
    timeCreated: 5,
    tool: { messageID: "msg_worker", callID: "call_42" },
  }
  let asked = false
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/event") {
        return new Response(
          new ReadableStream({
            start(controller) {
              publish = (type, properties) =>
                controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ type, properties }) + "\n\n"))
              publish("server.connected", {})
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        )
      }
      if (url.pathname.endsWith("/conversation"))
        return Response.json({
          board: { status: mode === "idle" ? "idle" : "active" },
          pendingPermissions:
            asked && mode === "permission"
              ? [
                  {
                    sessionID: "ses_child",
                    id: "per_child",
                    toolName: "write",
                    messageID: "msg_worker",
                    toolCallID: "call_42",
                    summary: "Write",
                    timeCreated: 5,
                  },
                ]
              : [],
          pendingQuestions: asked && mode === "question" ? [question] : [],
          transcript: [],
        })
      if (url.pathname.endsWith("/abort")) return Response.json(mode === "question")
      const info = {
        role: "assistant",
        id: "msg_final",
        sessionID: input.sessionID,
        parentID: "msg_hook",
        acceptedInputMessageIDs: [input.messageID, "msg_hook"],
        time: { created: 1 },
      }
      publish("message.updated", { info })
      if (mode === "question" || mode === "permission") {
        asked = true
        if (mode === "question") publish("question.asked", question)
        else publish("permission.asked", { sessionID: "ses_child", id: "per_child" })
        await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }))
        return new Response(null, { status: 499 })
      }
      await Bun.sleep(50)
      return Response.json({
        info: { ...info, time: { ...info.time, completed: 2 }, finish: "stop" },
        parts: [{ sessionID: input.sessionID, messageID: info.id, id: "prt_a", type: "text", text: "done" }],
      })
    },
  })
  return {
    sdk: createOpenCorvusClient({ baseUrl: server.url.origin, directory: process.cwd() }),
    async [Symbol.asyncDispose]() {
      await server.stop(true)
    },
  }
}

test("declined exact interrupts distinguish a changed occurrence from an already settled turn", async () => {
  await using changed = transport("changed")
  await using idle = transport("idle")
  expect(await interrupt(changed.sdk, input.sessionID, input.messageID)).toEqual({ outcome: "occurrence_changed" })
  expect(await interrupt(idle.sdk, input.sessionID, input.messageID)).toEqual({ outcome: "already_settled" })
})

test("a declined interrupt is carried through the turn with its explicit outcome", async () => {
  await using host = transport("changed")
  const controller = new AbortController()
  const outcome = turn(
    host.sdk,
    input,
    {},
    () => {},
    controller.signal,
    undefined,
    () => controller.abort(),
  )
  await expect(outcome).rejects.toMatchObject({
    name: "InterruptionDeclined",
    data: { interruption: { outcome: "occurrence_changed" } },
  })
})

test("headless delegation reports the child question and exact tool identity", async () => {
  await using host = transport("question")
  const result = turn(host.sdk, input, {}, () => {}, AbortSignal.timeout(5000))
  await expect(result).rejects.toMatchObject({
    name: "InteractionRequired",
    data: {
      kind: "question",
      sessionID: "ses_child",
      requestID: "que_child",
      messageID: "msg_worker",
      toolCallID: "call_42",
    },
  })
})

test("headless delegated permission carries the worker request and tool identity", async () => {
  await using host = transport("permission")
  await expect(turn(host.sdk, input, {}, () => {}, AbortSignal.timeout(5000))).rejects.toMatchObject({
    name: "InteractionRequired",
    data: {
      kind: "permission",
      sessionID: "ses_child",
      requestID: "per_child",
      messageID: "msg_worker",
      toolCallID: "call_42",
    },
  })
})

test("a completed accepted-input reply drains a live stream with a missing terminal frame", async () => {
  await using host = transport("answer")
  const events: string[] = []
  const reply = await turn(host.sdk, input, {}, (event) => events.push(event.type), AbortSignal.timeout(5000))
  expect(reply.info.id).toBe("msg_final")
  expect(events).toEqual(["text_delta", "text"])
})

test("task event replay drains text before the omitted reasoning marker and the next visible delta", async () => {
  const rows: string[] = []
  const replay = taskEventReplay(0, 0, async (data) => {
    rows.push(JSON.parse(data).payload.delta)
  })
  function delta(text: string, liveSequence: number, partType = "text"): Parameters<typeof replay.buffer>[0] {
    return {
      id: "pev_" + text,
      taskID: "tsk_replay",
      kind: "event",
      aggregate: "task",
      aggregateID: "tsk_replay",
      sessionID: undefined,
      interactionID: undefined,
      streamID: undefined,
      target: undefined,
      correlationID: undefined,
      causationID: undefined,
      replyTo: undefined,
      deadlineMs: undefined,
      summary: "message.part.delta",
      liveEpoch: undefined,
      type: "message.part.delta",
      source: "session",
      sequence: liveSequence ? 0 : 1,
      liveSequence,
      time: { emitted: 1, created: 1, updated: 1 },
      orderKey: "event-" + text,
      payload: { partType, delta: text },
    }
  }
  replay.buffer(delta("first", 1), () => true)
  replay.buffer(delta("hidden", 2, "reasoning"), () => true)
  replay.buffer(delta("last", 3), () => true)
  await replay.deliver(delta("snapshot", 0))
  replay.drain()
  await replay.deliver(delta("live", 4))
  expect(rows).toEqual(["snapshot", "first", "last", "live"])
})

test("only successful Fire receipts consume the next cooldown interval", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const type = "wave38.cooldown"
      const job = await EventService.create({
        name: "Periodic",
        eventType: type,
        projectId,
        prompt: "Check",
        cooldownMs: 60000,
      })
      using wake = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({
        sessionID: fire.target_session_id,
        messageID: fire.id + "-message",
      }))
      const base = Date.now()
      const lastRuns: (number | null | undefined)[] = []
      try {
        for (const offset of [0, 40000, 80000, 120000, 160000]) {
          setSystemTime(new Date(base + offset))
          await EventService.TestHooks.acceptEnvelope({
            occurrenceID: projectId + ":" + offset,
            type,
            properties: { offset },
          })
          await EventService.TestHooks.waitForIdle()
          lastRuns.push(EventService.list(projectId).find((item) => item.id === job.id)?.lastRun)
        }
      } finally {
        setSystemTime()
      }
      const fires = EventService.TestHooks.fires(projectId)
      expect(fires.map((fire) => fire.disposition ?? fire.status)).toEqual([
        "succeeded",
        "cooldown",
        "succeeded",
        "cooldown",
        "succeeded",
      ])
      const runs = fires.map((fire) => fire.time_completed)
      expect(lastRuns).toEqual([runs[0], runs[0], runs[2], runs[2], runs[4]])
    },
  })
}, 60000)

test("session security admission rechecks the durable owner input at commit and permits standby", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Owner" })
      const { id: sessionID, projectID, directory } = session
      const claim = SessionPromptOwner.acquire({ sessionID, projectID, directory })
      if (!claim.acquired) throw new Error("Expected standby ownership")
      try {
        const patch = { security_preset: "read-only" as const }
        const prepared = await Session.prepareConfigOverlayMergeInProject({ projectID, sessionID, patch })
        SessionPromptOwner.setExecutionInput(claim.authority, Identifier.ascending("message"))
        expect(() => Database.immediateTransaction((db) => prepared.commitInTransaction(db))).toThrow(
          Session.SecurityTransitionConflict,
        )
        const response = await Server.App().request(
          "/session/" + sessionID + "/config?directory=" + encodeURIComponent(directory),
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          },
        )
        expect([response.status, await response.json()]).toMatchObject([
          409,
          { name: "SessionSecurityTransitionConflict", data: { sessionID } },
        ])
        SessionPromptOwner.setExecutionInput(claim.authority, null)
        const admitted = await Session.mergeConfigOverlayInProject({ sessionID, projectID, patch })
        expect(admitted.session.metadata?.configOverlay).toMatchObject(patch)
      } finally {
        SessionPromptOwner.release(claim.authority)
      }
    },
  })
}, 60000)

test("a settled captured Task stays inactive through shutdown handoff and the next real ingress owns sequence two", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const root = await Session.create({ kind: "root", title: "Shutdown race" })
      const taskID = Identifier.ascending("task")
      const task = { id: taskID, session_id: root.id }
      const frontierID = Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable)
          .values({
            ...task,
            project_id: Instance.project.id,
            source: "test",
            product_pillar: "work",
            title: root.title,
            request: "Settle",
            time_created: Date.now(),
          })
          .run()
        return persistTaskRootIngressInTransaction(db, task, { taskCreation: { taskID } }, { taskCreationID: taskID })
      })
      expect(Database.use((db) => shutdownFrontierInTransaction(db, taskID))).toBe(frontierID)
      expect(settleEstablishedTaskIdle(taskID)).toMatchObject([{ ingressID: frontierID }])
      const captured = { tasks: [{ taskID, frontierID, ownedSessionIDs: [root.id] }], reason: "shutdown" }
      persistProcessShutdownRecoveryHandoffs(captured)
      expect(requireTask(taskID).activity_status).toBe("inactive")
      const next = Database.immediateTransaction((db) =>
        persistTaskRootIngressInTransaction(db, task, { taskCreation: { taskID } }, {}),
      )
      persistProcessShutdownRecoveryHandoffs(captured)
      expect(Database.use((db) => latestTaskIngressInTransaction(db, taskID))).toMatchObject({ id: next, sequence: 2 })
    },
  })
}, 60000)

test("right-sidebar named commands retain the conversation agent, tools and user provenance", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: "reviewed" }] })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const experience of ["chat", "work"] as const) {
          const session = await Session.create({
            kind: "assistant",
            title: "Command",
            metadata: rightSidebarConversationMetadata(experience),
          })
          expect(sessionAgent(session, "coding")).toBe(experience)
          await SessionPrompt.command({
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            command: "review",
            arguments: "",
            agent: "coding",
            model: model.providerID + "/" + model.modelID,
          })
          const rows = await Session.messages({ sessionID: session.id })
          expect(rows.find((row) => row.info.role === "user")?.info).toMatchObject({
            author: "user",
            agent: experience,
            model,
            tools: { delegate_agent: true, question: true },
            extra: { surface: "right-sidebar", experience },
          })
        }
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 90000)

test("the global event stream observes publications before its connected frame is read", async () => {
  const abort = new AbortController()
  const response = await Server.App().request("/global/event", { signal: abort.signal })
  const reader = response.body!.getReader()
  try {
    const event = { directory: "global", payload: { type: "server.heartbeat", properties: {} } }
    await GlobalBus.emit("event", event)
    const decoder = new TextDecoder()
    let text = ""
    while (text.split("\n\n").length < 3) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    const frames = text
      .trim()
      .split("\n\n")
      .map((frame) => JSON.parse(frame.slice(5)))
    expect(frames.slice(0, 2)).toMatchObject([{ payload: { type: "server.connected" } }, event])
  } finally {
    abort.abort()
    await reader.cancel()
  }
}, 15000)

test("HTTP negotiation returns the declared 406 error for an unacceptable event encoding", async () => {
  const response = await Server.App().request("/global/event", {
    headers: { "accept-encoding": "gzip;q=0, identity;q=0" },
  })
  expect(response.status).toBe(406)
  expect(await response.json()).toMatchObject({
    name: "UnknownError",
    data: { message: "SSE requires an acceptable gzip or identity content encoding" },
  })
})

test("CLI validation errors preserve nested issues and request identity", async () => {
  const error = [{ code: "invalid_type", path: ["parts", 0, "text"], message: "Expected string" }]
  const response = new Response(null, { status: 400, headers: { "x-opencorvus-request-id": "check" } })
  await expect(
    runRequest(
      "session.prompt",
      Promise.resolve({
        response,
        error: { success: false, data: { message: "Request validation failed" }, error },
      }),
    ),
  ).rejects.toEqual({
    name: "BadRequestError",
    data: {
      operation: "session.prompt",
      requestID: "check",
      message: "Request validation failed",
      statusCode: 400,
      error,
    },
  })
})

test("MCP debug rejects HTML and accepts the first initialize receipt on a persistent event stream", async () => {
  await expect(
    decodeMcpInitialization(
      new Response("<html>maintenance</html>", {
        headers: { "content-type": "text/html" },
      }),
    ),
  ).rejects.toBeInstanceOf(TypeError)
  const result = { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "test", version: "1" } }
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            "data: " + JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress" }) + "\n\n",
          ),
        )
        controller.enqueue(
          new TextEncoder().encode(": hello\n\ndata: " + JSON.stringify({ jsonrpc: "2.0", id: 1, result }) + "\n\n"),
        )
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  )
  expect(await decodeMcpInitialization(response)).toEqual(result)
  await expect(
    decodeMcpInitialization(
      Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "invalid request" } }),
    ),
  ).rejects.toThrow("invalid request")
})

test("a lost worktree provisioning response replays the same project Session and worktree occurrence", async () => {
  await using project = await memoryProject("provision")
  const requestID = Identifier.ascending("message")
  const create = async () => {
    const response = await Server.App().request("/session/provision?directory=" + encodeURIComponent(project.path), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Isolated", requestID }),
    })
    expect(response.status).toBe(200)
    return Session.Info.parse(await response.json())
  }
  const first = await create()
  const replay = await create()
  expect(replay).toMatchObject({
    id: first.id,
    projectID: first.projectID,
    directory: first.directory,
    metadata: { provision: { requestID, occurrenceID: expect.any(String) } },
  })
  expect(replay.metadata?.provision).toEqual(first.metadata?.provision)
}, 60000)

test("a peer-owned streamed input holds policy until the exact reply commits", async () => {
  await using project = await memoryProject("peer-security")
  const provider = startControlledStreamingProvider()
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Peer policy" })
        const { info } = await SessionPrompt.prompt({
          sessionID,
          model,
          author: "user",
          agent: "coding",
          noReply: true,
          parts: [{ type: "text", text: "Check." }],
        })
        const peer = Bun.spawn(
          [
            process.execPath,
            "--config=" + path.join(import.meta.dir, "empty-bunfig.toml"),
            path.join(import.meta.dir, "fixture/peer-session-publication.ts"),
            process.env.OPENCORVUS_TEST_PROCESS_ROOT!,
            Database.Path(),
            project.path,
            sessionID,
            info.id,
            "stream-reply",
          ],
          {
            cwd: path.resolve(import.meta.dir, ".."),
            env: process.env,
            stdin: "pipe",
            stderr: "pipe",
            stdout: "ignore",
          },
        )
        const diagnostic = new Response(peer.stderr).text()
        try {
          const deadline = AbortSignal.timeout(45000)
          while (!provider.promptRequests().length) {
            if (peer.exitCode !== null) throw new Error(await diagnostic)
            deadline.throwIfAborted()
            await Bun.sleep(25)
          }
          expect(SessionPromptOwner.activeExecution(sessionID)).toMatchObject({
            inputMessageID: info.id,
            authority: { owner_pid: peer.pid },
          })
          const response = await Server.App().request(
            "/session/" + sessionID + "/config?directory=" + encodeURIComponent(project.path),
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ security_preset: "read-only" }),
            },
          )
          expect([response.status, await response.json()]).toMatchObject([
            409,
            { name: "SessionSecurityTransitionConflict" },
          ])
        } finally {
          for (const request of provider.requests) request.release()
          peer.stdin.end()
          expect(await peer.exited, await diagnostic).toBe(0)
        }
        const committed = await Session.mergeConfigOverlayInProject({
          projectID: Instance.project.id,
          sessionID,
          patch: { security_preset: "read-only" },
        })
        expect(committed.effective.security_preset).toBe("read-only")
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 90000)

test("global memory uses the global capacity and model even with project attribution", async () => {
  await using project = await memoryProject("memory-policy")
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    memoryReply: () =>
      JSON.stringify({
        baseRevision: 0,
        disposition: "organized",
        markdown: "Prefer reviewed changes. ".repeat(60),
      }),
  })
  const prior = await Config.getGlobal()
  try {
    await Config.updateGlobalPatch({
      model: `wave38-global/${model.modelID}`,
      provider: { "wave38-global": controlledProviderDefinition(model.modelID, provider.apiURL) },
      experimental: { memory: { global_token_limit: 100 } },
    })
    const settings = { permission_mode: "ask" as const, experimental: { memory: { global_token_limit: 4000 } } }
    await writeControlledProject(project.path, model, provider.apiURL, settings)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Memory policy" })
        GlobalUserMemory.addNote({ content: "Review changes", sourceSessionID: sessionID })
        expect(await GlobalUserMemory.organize({ sessionID })).toMatchObject({
          status: "capacity_reached",
          revision: 0,
        })
        expect(provider.requests[0]?.body).toMatchObject({ stream: true, model: model.modelID })
        expect(GlobalUserMemory.read(await GlobalUserMemory.policy())).toMatchObject({ tokenLimit: 100, revision: 0 })
      },
    })
  } finally {
    await provider.server.stop(true)
    await Config.updateGlobalPatch({
      model: prior.model ?? null,
      provider: { "wave38-global": prior.provider?.["wave38-global"] ?? null },
      experimental: { memory: { global_token_limit: prior.experimental?.memory?.global_token_limit ?? null } },
    })
  }
}, 60000)

test("independent history writers publish both entries atomically", async () => {
  const key = crypto.randomUUID()
  const [left, right] = await Promise.all([History.open(key), History.open(key)])
  await Promise.all([left.add("First request"), right.add("Second request")])
  expect((await History.open(key)).search("request").sort()).toEqual(["First request", "Second request"])
})
