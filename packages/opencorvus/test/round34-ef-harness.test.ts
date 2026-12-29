import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { Hono } from "hono"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { sendUsageUpdate } from "@/acp/agent-usage"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { reconcileContinuousGoal } from "@/continuous-goal/controller"
import { createContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { EngineGit } from "@/engine/git"
import { baseline, executionEpoch } from "@/engine/git-repository-checkpoint"
import { listTaskInfrastructureErrorArtifacts, requireTask } from "@/engine/store"
import {
  acceptTaskRootIngressInTransaction,
  DEFAULT_TASK_ROOT_INGRESS_POLICY,
  listTaskRootIngresses,
} from "@/engine/task-root-fact-store"
import {
  requireTaskCreationIngressID,
  TestHooks as TaskIngressHooks,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { taskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { runTaskLoop } from "@/orchestrator/loop"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { namedErrorStatus, serverErrorResponse } from "@/server/error-handler"
import { ConfigRoutes } from "@/server/routes/config"
import { SessionRoutes } from "@/server/routes/session"
import {
  executePublicSessionExecution,
  executePublicSessionPrompt,
  publicSessionExecutionFingerprint,
} from "@/server/routes/session/execution-replay"
import { TaskEventStreamRoutes } from "@/server/routes/task-event-stream"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Message } from "@/session/message"
import { SessionStatus, sessionLifecycleOrderKey } from "@/session/status"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { UsageLedger } from "@/usage"
import { withTimeout } from "@/util/await-with-timeout"
import { hostGit } from "@/util/git"
import {
  controlledMemoryReply,
  controlledProviderRequestKind,
  startControlledStreamingProvider,
  writeControlledProject,
} from "./fixture/controlled-streaming-provider"
import { commitAcceptedDispatchDescriptor, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { ProviderPacket } from "./fixture/provider-packet"

afterEach(resetMemoryDatabase)

const model = { providerID: "ef-local", modelID: "ef-stream" }

function prompt(agent = "coding") {
  return { agent, model, messageID: Identifier.ascending("message"), parts: [{ type: "text", text: "Check the project." }] }
}

function routes() {
  const app = new Hono().route("/session", SessionRoutes()).route("/config", ConfigRoutes()).onError(serverErrorResponse)
  const post = async (sessionID: string, body: unknown, operation = "message") =>
    app.request(`/session/${sessionID}/${operation}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    })
  return { app, post }
}

type ResponseMode = "partial" | "reject" | "complete"

async function withProvider(modes: ResponseMode[], run: (api: ReturnType<typeof routes>) => Promise<void>) {
  await using project = await memoryProject()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const packet = ProviderPacket.parse(await request.json())
      if (packet.model !== model.modelID) throw new Error(`Unexpected request model ${packet.model}`)
      const helper = controlledProviderRequestKind(packet.messages) === "memory"
      const mode = helper ? "complete" : modes.shift()
      if (!mode) throw new Error("Unexpected provider request")
      if (mode === "reject") {
        return Response.json({ error: { message: "EF upstream rejection" } }, { status: 400 })
      }
      const id = crypto.randomUUID()
      const chunk = (delta: object, finish_reason: string | null) => "data: " + JSON.stringify({
        id, object: "chat.completion.chunk", created: 1, model: model.modelID,
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n"
      const content = helper ? controlledMemoryReply(packet.messages) : mode === "partial" ? "Started checking" : "Checked."
      const start = chunk({ role: "assistant", content }, null)
      const body = mode === "partial" ? new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(start))
        },
      }) : start + chunk({}, "stop") + "data: [DONE]\n\n"
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    },
  })
  try {
    await writeControlledProject(project.path, model, `http://127.0.0.1:${server.port}/v1`)
    await Instance.provide({ directory: project.path, fn: async () => {
      ensureTaskMessageProtocolBridge()
      await run(routes())
    } })
  } finally {
    await server.stop(true)
  }
}

function lifecycle(events: ProtocolEventView[], inputMessageID: string) {
  return events.filter(e => e.type === "agent.execution.lifecycle" && e.payload?.inputMessageID === inputMessageID)
    .map(e => e.payload?.status)
}

test("EF-02 EF-06 interrupted streaming commits the assistant and error before one aborted terminal, then accepts a new turn", async () => {
  await withProvider(["partial", "complete"], async ({ app, post }) => {
    const { id } = await Session.create({ kind: "assistant", title: "Stream interruption" })
    const events: ProtocolEventView[] = []
    const delta = Promise.withResolvers<void>()
    const off = Bus.subscribe(Message.Event.PartDelta, ({ properties }) => {
      if (properties.sessionID === id && properties.partType === "text") delta.resolve()
    })
    const stop = ProtocolStore.subscribeEvents(event => { events.push(event) }, {
      sessionID: id, types: ["agent.execution.lifecycle", "session.error"],
    })
    const idle = Promise.withResolvers<void>()
    const next = prompt("chat")
    const onIdle = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
      if (properties.inputMessageID === next.messageID && properties.status.type === "idle") idle.resolve()
    })
    try {
      const input = prompt()
      const sending = post(id, input)
      await withTimeout(Promise.race([delta.promise, sending.then(response => {
        throw new Error(`Prompt settled before text with status ${response.status}`)
      })]), 180_000, "first streamed text")
      const interrupt = await post(id, { expectedInputMessageID: input.messageID }, "abort")
      expect(await interrupt.json()).toBe(true)
      const response = await sending
      const reply = await response.json()
      expect(response.status).toBe(200)
      expect(reply.info).toMatchObject({
        parentID: input.messageID, agentID: "coding", finish: "error", error: { name: "MessageAbortedError" },
      })
      const base = `/session/${id}/message`
      expect(await (await app.request(base + "/" + reply.info.id)).json()).toEqual(reply)
      expect(await (await app.request(base + "?limit=1")).json()).toEqual([reply])
      await stop.drain()
      const interrupted = events.slice()
      const replay = interrupted.map(event => ProtocolStore.requireEvent(event.id))
      expect(replay.find(event => event.type === "session.error")?.payload).toMatchObject({
        agentID: "coding", resolvedRole: "coding", failureOccurrence: { assistant_message_id: reply.info.id },
        streamRequest: { requestID: input.messageID, agentID: "coding" },
      })
      expect(await (await post(id, input)).json()).toEqual(reply)
      expect(await (await post(id, next)).json()).toMatchObject({ info: { parentID: next.messageID, finish: "stop" } })
      await withTimeout(idle.promise, 30_000, "successor standby")
      await stop.drain()
      expect(lifecycle(events, next.messageID)).toEqual([{ type: "streaming" }, { type: "idle" }])
      const statuses = [{ type: "streaming" }, { type: "terminal", reason: "aborted" }]
      expect({ live: lifecycle(interrupted, input.messageID), durable: lifecycle(replay, input.messageID) })
        .toMatchObject({ live: statuses, durable: statuses })
      expect(replay.map(event => event.type)).toEqual(["agent.execution.lifecycle", "session.error", "agent.execution.lifecycle"])
    } finally {
      onIdle()
      off()
      stop()
    }
  })
}, 300_000)

test("EF-02 EF-03 direct, joined and queued prompt failures return the persisted upstream error and permit retry", async () => {
  await withProvider(["reject", "complete", "complete", "reject"], async ({ post }) => {
    for (const queued of [false, true]) {
      const { id } = await Session.create({ kind: "assistant", title: "Provider failure" })
      const input = prompt()
      if (queued) {
        SessionInbox.enqueue({
          sessionID: id, requestID: "earlier", lane: "next_turn", agent: input.agent, model,
          parts: [{ type: "text", text: "Earlier item" }],
        }, { wakeup: false })
      }
      const replies = await Promise.all([post(id, input), post(id, input)])
      for (const response of replies) {
        const body = await response.json()
        expect({ status: response.status, body }).toMatchObject({
          status: 502, body: { name: "APIError", data: { statusCode: 400, isRetryable: false, message: expect.stringContaining("EF upstream rejection") } },
        })
        const failed = (await Session.messages({ sessionID: id })).filter(m =>
          m.info.role === "assistant" && m.info.parentID === input.messageID)
        expect(failed).toMatchObject([{ info: { finish: "error", error: body } }])
      }
      if (queued) {
        await SessionInboxRunner.waitForDrainForTest(id)
        const history = await Session.messages({ sessionID: id })
        expect(history.flatMap(({ info }) => info.role === "assistant" ? [info.finish] : [])).toEqual(["stop", "error"])
      }
      expect(SessionStatus.get(id)).toEqual({ type: "idle" })
      const incident = ProtocolStore.latestSessionEvent(id, "session.error")!
      const settled = ProtocolStore.latestSessionOccurrenceEvent(id, "agent.execution.lifecycle", input.messageID)!
      expect(incident.payload).toMatchObject({ agentID: "coding", streamRequest: { requestID: input.messageID } })
      expect(settled.sequence).toBeGreaterThan(incident.sequence)
      expect(settled.payload).toMatchObject({ status: { type: "idle" } })
      if (!queued) {
        const retry = await post(id, input)
        expect(await retry.json()).toMatchObject({ info: { parentID: input.messageID, finish: "stop" } })
      }
    }
  })
}, 420_000)

const tokens = { total: 120, input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } }

test("EF-03 joined compaction errors keep their names and business outcomes keep their assistant", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Joined reply" })
    for (const kind of ["invalid", "missing", "length"] as const) {
      const messageID = Identifier.ascending("message")
      const assistantMessageID = Identifier.ascending("message")
      const data = { sessionID, assistantMessageID, message: "Incomplete result" }
      const failure = kind === "invalid"
        ? new Message.CompactionSummaryInvalidError({ ...data, reason: "incomplete" })
        : kind === "missing" ? new Message.CompactionContinuationMissingError(data)
        : new Message.OutputLengthError({ message: "Length budget reached" })
      const input = { sessionID, messageID, author: "user", agent: "chat", model, parts: [{ type: "text" as const, text: kind }] }
      const fingerprint = publicSessionExecutionFingerprint(input)
      const extra = { publicSessionPromptIdentity: { version: 1, fingerprint } }
      const operation = executePublicSessionExecution({
        sessionID, messageID, fingerprint,
        converge: async existing => existing,
        execute: async () => {
          await Session.updateMessage({
            sessionID, id: messageID, role: "user", author: "user", agent: "chat", model, time: { created: Date.now() }, extra,
          })
          const info = await Session.updateMessage({
            id: assistantMessageID, sessionID, parentID: messageID, role: "assistant", author: "chat", agent: "chat",
            ...model, path: { cwd: project.path, root: project.path }, tokens, cost: 0,
            time: { created: Date.now(), completed: Date.now() }, finish: "error", error: failure.toObject(),
          })
          return { info, parts: [] }
        },
      })
      const joined = executePublicSessionPrompt(sessionID, { ...input, extra }).catch(error => {
        return { status: namedErrorStatus(error), error: error.toObject() }
      })
      const persisted = await operation
      expect(await joined).toEqual(kind === "length" ? persisted : { status: 502, error: failure.toObject() })
    }
  } })
}, 120_000)

async function storeReply(sessionID: string, parentID: string, agent: string) {
  const id = Identifier.ascending("message")
  const created = Date.now()
  const info = await Session.updateMessage({
    id, sessionID, parentID, acceptedInputMessageIDs: [parentID], role: "assistant", agent, author: agent,
    path: { cwd: Instance.directory, root: Instance.worktree }, ...model, cost: 0.25, tokens, time: { created },
  })
  if (info.role !== "assistant") throw new Error("Expected persisted assistant")
  await Session.updatePart({ sessionID, messageID: id, id: Identifier.ascending("part"), type: "text", text: "Done." })
  await Session.updatePart({
    sessionID, messageID: id, id: Identifier.ascending("part"), type: "step-finish", reason: "stop", cost: 0.25, tokens,
  })
  return Session.updateMessage({ ...info, finish: "stop", time: { created, completed: Date.now() } })
}

test("EF-04 usage follows owned receipts across a fork while copied steps retain occupancy", async () => {
  await withProvider([], async ({ app }) => {
    const directory = Instance.directory
    const { id } = await Session.create({ kind: "assistant", title: "Source" })
    const input = await Session.updateMessage({
      sessionID: id, id: Identifier.ascending("message"), role: "user", agent: "coding", author: "user",
      model, time: { created: Date.now() },
    })
    await storeReply(id, input.id, input.agent)
    const record = (sessionID: string, agentID: string, costUSD: number) => UsageLedger.record({
      ...model, sessionID, agentID, purpose: "session", costUSD, tokens, billing: { status: "priced" },
    })
    record(id, "coding", 0.25)
    record(id, "title", 0.125)
    const fork = await Session.fork({ sessionID: id })
    let unavailable = false
    await using server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        if (unavailable && new URL(request.url).pathname.endsWith("/usage")) return new Response(null, { status: 503 })
        return Instance.provide({ directory, fn: async () => app.fetch(request) })
      },
    })
    const sdk = createOpenCorvusClient({ baseUrl: server.url.origin })
    const updates: unknown[] = []
    const connection = { sessionUpdate: async (event: unknown) => { updates.push(event) } }
    const update = (sessionID: string) => sendUsageUpdate(connection, sdk, sessionID, directory)
    await update(id)
    await update(fork.id)
    record(fork.id, "coding", 0.0625)
    await update(fork.id)
    unavailable = true
    await update(fork.id)
    const occupancy = { sessionUpdate: "usage_update", used: 120, size: expect.any(Number) }
    const priced = (sessionId: string, amount: number) => ({
      sessionId, update: { ...occupancy, cost: { amount, currency: "USD" } },
    })
    expect(updates).toEqual([
      priced(id, 0.375), priced(fork.id, 0), priced(fork.id, 0.0625), { sessionId: fork.id, update: occupancy },
    ])
  })
}, 120_000)

test("EF-05 task reconnect takes the later durable cursor and continues through the next live commit", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Reconnect" })
    const sessionID = requireTask(taskID).session_id!
    const update = {
      kind: "event", type: "task.updated", aggregate: "task", aggregate_id: taskID, session_id: sessionID,
      source: "test", payload: { summary: "Task updated" },
    } as const
    Database.immediateTransaction(() => {
      for (let i = ProtocolStore.latestTaskSequence(taskID); i < 23; i++) ProtocolStore.appendEventInTransaction(update)
    })
    const app = TaskEventStreamRoutes().onError(serverErrorResponse)
    const connect = (query: string, header?: string) => app.request(`/task/${taskID}/events${query}`, {
      headers: header === undefined ? {} : { "Last-Event-ID": header },
    })
    for (const header of ["-1", "0x12", "1e1", "1.5", "18,19", "", "24"]) {
      const res = await connect("?after=6", header)
      expect(res.status).toBe(400)
    }
    for (const [query, header] of [["?after=18"], ["", "18"], ["?after=18", "6"], ["?after=6", "18"]] as const) {
      const res = await connect(query, header)
      expect(res.status).toBe(200)
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
      try {
        let body = ""
        async function readThrough(marker: string) {
          while (!body.includes(marker)) {
            const chunk = await withTimeout(reader.read(), 10_000, "task event frame")
            if (chunk.done) throw new Error("Task stream ended before " + marker)
            body += chunk.value
          }
          return Array.from(body.matchAll(/^id: (\d+)$/gm), match => Number(match[1]))
        }
        expect(await readThrough('"task.connected"')).toEqual([19, 20, 21, 22, 23])
        if (query === "?after=6") {
          const next = await ProtocolStore.appendEvent(update)
          expect(await readThrough(`id: ${next.sequence}\n\n`)).toEqual([19, 20, 21, 22, 23, 24])
        }
      } finally {
        await reader.cancel()
      }
    }
  } })
}, 180_000)

test("EF-07 both message reads advertise VisibleMessageWithParts without rejecting projected metadata", async () => {
  const spec = await Server.openapi()
  const ref = { $ref: "#/components/schemas/VisibleMessageWithParts" }
  const response = (path: string) => spec.paths?.[path]?.get?.responses?.["200"]
  expect(response("/session/{sessionID}/message")).toMatchObject({
    content: { "application/json": { schema: { type: "array", items: ref } } },
  })
  expect(response("/session/{sessionID}/message/{messageID}")).toMatchObject({
    content: { "application/json": { schema: ref } },
  })
  const schemas = spec.components?.schemas as Record<string, { oneOf?: Array<{ additionalProperties?: unknown; properties?: { role?: { const?: string } } }> }> | undefined
  expect(schemas?.VisibleMessageWithParts).toMatchObject({
    properties: { info: { $ref: "#/components/schemas/VisibleMessage" } },
  })
  const branches = schemas?.VisibleMessage?.oneOf ?? []
  expect(branches.map((branch) => branch.properties?.role?.const)).toEqual(["user", "assistant"])
  expect(branches.every((branch) => branch.additionalProperties !== false)).toBe(true)
}, 120_000)

test("EF-06 a helper keeps physical provenance and a session notice keeps the container identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Helper" })
    const input = await Session.updateMessage({
      sessionID, id: Identifier.ascending("message"), role: "user", author: "user", agent: "chat", model,
      time: { created: Date.now() },
    })
    const helper = await storeReply(sessionID, input.id, "memory")
    const orderKey = sessionLifecycleOrderKey(sessionID)
    const error = new Message.APIError({ message: "Helper failed", isRetryable: false }).toObject()
    const append = (properties: Record<string, unknown>) => ProtocolStore.appendEvent({
      kind: "event", aggregate: "session", aggregate_id: sessionID, type: "session.error", source: "session.bridge",
      order_key: orderKey, payload: { error, ...properties },
    })
    const streamRequest = { requestID: "helper-request", agentID: "memory", ...model, apiModelID: model.modelID }
    const anchored = await append({
      failureOccurrence: { session_id: sessionID, assistant_message_id: helper.id, error_name: error.name },
      streamRequest,
    })
    const requestOnly = await append({ streamRequest: { ...streamRequest, requestID: input.id } })
    const notice = await append({})
    expect(ProtocolStore.requireEvent(anchored.id)).toMatchObject({
      orderKey, payload: { agentID: "chat", resolvedRole: "chat", streamRequest },
    })
    expect(ProtocolStore.requireEvent(requestOnly.id)).toMatchObject({
      orderKey, payload: { agentID: "chat", resolvedRole: "chat", streamRequest: { agentID: "memory" } },
    })
    expect(ProtocolStore.requireEvent(notice.id)).toMatchObject({
      orderKey, payload: { agentID: "assistant", channel: "assistant", resolvedRole: "assistant" },
    })
  } })
}, 120_000)

test("EF-06 EF-07 a delegated worker retains its input, parent and actor in live, paged and reopened reads", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const saved = await Instance.provide({ directory, fn: async () => {
    const config = Config.Info.parse({ prompt_profile: { active: "base" } })
    const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory: directory, config })
    const { packageRevision, virtualWorkflows } = scheduler
    const worker = await PromptProfileResolver.resolveWorkerCapability({
      projectDirectory: directory, config, packageRevision, agentID: "base-developer",
    })
    const taskID = Identifier.ascending("task")
    const root = Session.prepareRootNext({
      kind: "root", directory, title: "Projected history",
      metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
    })
    const now = Date.now()
    const projectID = Instance.project.id
    persistEstablishedTask({
      taskID, rootSession: root, projectID, now, title: "Projected history", productPillar: "code",
      request: "Inspect project", metadata: {}, packageRevision,
      executionCapsuleBinding: await prepareDirectoryTaskBinding({
        taskID, projectID, mode: "native", rootDirectory: directory, timeCreated: now,
        packageRevisionSHA256: packageRevision.packageDigest,
      }),
    })
    const { sessionKind: channel, agentID } = worker.identity
    const { id: sessionID } = await Session.create({ kind: channel, parentID: root.id, title: "Worker" })
    const dispatchID = Identifier.ascending("artifact")
    const workflowBinding = selectedWorkflowBinding({ projection: { packageRevision, virtualWorkflows }, workflowID: null })
    recordTestDispatchLineage({
      childSessionID: sessionID,
      origin: createDispatchLineageOrigin({
        taskID, dispatchID, orchestratorSessionID: root.id, orchestratorMessageID: Identifier.ascending("message"),
        toolCallID: Identifier.ascending("call"), toolPartID: Identifier.ascending("part"),
        targetAgentID: agentID, projectedWorkerIdentity: worker.identity, workScope: { kind: "task" },
        workflowBinding, workflowNodeID: null, adapterInput: {},
      }),
    })
    const descriptor = await commitAcceptedDispatchDescriptor({
      taskID, childSessionID: sessionID, dispatchID, worker, scheduler, workflowBinding,
    })
    const parentID = descriptor.payload.messageAuthority.user_message_id
    ensureTaskMessageProtocolBridge()
    const live: unknown[] = []
    const stop = ProtocolStore.subscribeEvents(event => { live.push(event.payload?.info) }, {
      sessionID, types: [Message.Event.Updated.type],
    })
    try {
      const reply = await storeReply(sessionID, parentID, agentID)
      await stop.drain()
      const info = {
        id: reply.id, sessionID, parentID, parentSessionID: root.id, agentID, sessionAgentID: agentID,
        channel, resolvedRole: agentID, originSource: "", orderKey: reply.orderKey, role: "assistant",
      }
      expect(live.at(-1)).toMatchObject(info)
      const incident = await ProtocolStore.appendEvent({
        kind: "event", type: "session.error", source: "session.bridge", aggregate: "task", aggregate_id: taskID,
        session_id: sessionID, order_key: sessionLifecycleOrderKey(sessionID),
        payload: { inputMessageID: parentID, error: Message.fromError(new Error("Worker failed"), model) },
      })
      return { info, eventID: incident.id }
    } finally {
      stop()
    }
  } })
  const verify = () => Instance.provide({ directory, fn: async () => {
    const { app } = routes()
    const { info, eventID } = saved
    const base = "/session/" + info.sessionID
    const listed = await (await app.request(base + "/message?limit=1")).json()
    const individual = await (await app.request(base + "/message/" + info.id)).json()
    const page = await (await app.request(base + "/conversation/history?scope=session&limit=1")).json()
    expect(individual).toMatchObject({ info })
    expect(listed).toEqual([individual])
    expect(page.transcript).toMatchObject([{ info }])
    expect(ProtocolStore.requireEvent(eventID).payload).toMatchObject({
      agentID: info.agentID, channel: info.channel, resolvedRole: info.agentID, parentSessionID: info.parentSessionID,
    })
  } })
  await verify()
  await Instance.disposeAll()
  Database.close()
  await verify()
}, 180_000)

test("EF-01 a goal continuation checkpoints after a first workspace mismatch and retains both anchors on reopen", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const edit = { filePath: "peer.txt", content: "Independent session edit" }
  const file = path.join(directory, edit.filePath)
  const continuationText = "Workspace at goal admission"
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ name: "write", arguments: edit }],
  })
  await using server = provider.server
  await writeControlledProject(directory, model, provider.apiURL, { permission_mode: "full_access" })
  const saved = await Instance.provide({ directory, fn: async () => {
    ensureTaskMessageProtocolBridge()
    // Hold the real loop until the independent writer and the same-input retry finish.
    const start = Promise.withResolvers<void>()
    using runner = TaskIngressHooks.replaceTaskIngressRunner({ runner: async input => {
      await start.promise
      return runTaskLoop(input)
    } })
    const taskID = await EngineService.createTask({
      requestID: Identifier.ascending("artifact"), title: "Checkpoint recovery", request: "Report progress.",
      productPillar: "code", promptProfile: "base", model: `${model.providerID}/${model.modelID}`,
    }, { actor: "user" })
    const firstID = requireTaskCreationIngressID(taskID)
    const disposition = (ingressID: string) => Database.use(db =>
      taskRootIngressDispositionInTransaction(db, { taskID, ingressID }))
    const prepare = () => EngineGit.prepare(requireTask(taskID), undefined, { ingressID: firstID })
    let first: Awaited<ReturnType<typeof prepare>>
    try {
      const peer = await Session.create({ kind: "assistant", title: "Independent edit" })
      const response = await routes().post(peer.id, prompt())
      expect(response.status).toBe(200)
      expect(await Bun.file(file).text()).toBe(edit.content)
      first = await prepare()
      expect(first.terminalFailure?.code).toBe("IMMUTABLE_CREATION_WORKSPACE_MISMATCH")
      expect((await prepare()).terminalFailure).toEqual(first.terminalFailure)
    } finally {
      start.resolve()
    }
    await waitForIngressDeliveryHooksForTest()
    expect(disposition(firstID)).toMatchObject({ disposition: "resolved", execution_epoch: 1 })
    const mismatch = first.terminalFailure!
    const errors = listTaskInfrastructureErrorArtifacts(taskID, 0, 10)
    expect(errors).toMatchObject([{ payload: {
      component: "engine-git", operation: "prepare-baseline",
      context: {
        code: mismatch.code, initial_tree_sha256: mismatch.initialTreeSHA256,
        execution_tree_sha256: mismatch.executionTreeSHA256,
      },
    } }])

    await Bun.write(file, continuationText)
    const owner = resolveGoalOwner({ kind: "task", id: taskID })
    createContinuousGoal(owner, { requestID: "continue", objective: "Finish the progress report.", turnBudget: 1 }, "user")
    expect(await reconcileContinuousGoal(owner)).toBe("accepted")
    await waitForIngressDeliveryHooksForTest()
    expect(executionEpoch(taskID)).toBe(1)
    const ingresses = listTaskRootIngresses(taskID, 1)
    expect(ingresses).toMatchObject([{ id: firstID, sequence: 1 }, { source: "message", sequence: 2 }])
    const followUp = disposition(ingresses[1]!.id)
    if (followUp?.disposition !== "resolved") throw new Error("Expected a settled goal decision")
    const finalMessageID = followUp.decision_occurrence.assistant_message_id
    const task = requireTask(taskID)
    expect(EngineGit.hasBaseline(taskID)).toBe(true)
    const initial = baseline(task)
    const result = EngineGit.resultCheckpoint(task, finalMessageID)
    expect(initial).toMatchObject({
      workspace_tree_sha256: expect.any(String), checkpoint_receipt: { outcome: "success", checkpoint_stage: "baseline" },
    })
    expect(result).toMatchObject({ checkpoint_receipt: { outcome: "success", checkpoint_stage: "result" } })
    return { taskID, finalMessageID, initial, result, errors }
  } })
  await Instance.disposeAll()
  await Database.awaitEffectIdle(30_000)
  Database.close()
  const task = requireTask(saved.taskID)
  expect(baseline(task)).toEqual(saved.initial)
  expect(EngineGit.resultCheckpoint(task, saved.finalMessageID)).toEqual(saved.result)
  expect(EngineGit.resultCheckpoint(task)).toEqual(saved.result)
  expect(listTaskInfrastructureErrorArtifacts(task.id, 0, 10)).toEqual(saved.errors)
  for (const checkpoint of [saved.initial, saved.result]) {
    const blob = await hostGit(["show", `${checkpoint?.checkpoint_ref}:${edit.filePath}`], { cwd: directory })
    expect(blob.text()).toBe(continuationText)
  }

  // A higher sequence alone is insufficient while this project's first input is still open.
  await using other = await memoryProject("EF-01 control")
  await Instance.provide({ directory: other.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: other.path, title: "Queued input" })
    const queued = Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
      taskID, executionEpoch: "current", source: "inline", sourceID: "queued", inlinePayload: { note: "Queued" },
      ...DEFAULT_TASK_ROOT_INGRESS_POLICY, now: Date.now(),
    }))
    expect(queued).toMatchObject({ execution_epoch: 1, sequence: 2 })
    await Bun.write(path.join(other.path, edit.filePath), edit.content)
    const prepared = await EngineGit.prepare(requireTask(taskID), undefined, { ingressID: queued.id })
    expect(prepared.terminalFailure?.code).toBe("IMMUTABLE_CREATION_WORKSPACE_MISMATCH")
  } })
}, 180_000)
