import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createOpenCorvusClient, type SessionMessageResponse } from "@opencorvus-ai/sdk"
import {
  STREAM_SOCKET_METHOD_HEADER, STREAM_SOCKET_TARGET_HEADER, STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TICKET_PREFIX, WorkLedgerEvent,
} from "@opencorvus-ai/transport-protocol"
import { sendUsageUpdate } from "@/acp/agent-usage"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ensureMissionSession } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { enqueueSchedulerMessageInTransaction, requireSchedulerDelivery } from "@/protocol/delivery"
import { drainSchedulerMessagesForProject, SchedulerMessageTestHooks } from "@/protocol/scheduler-message"
import type { Provider } from "@/provider/provider"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { AutomationService } from "@/scheduler/automation-service"
import { Server } from "@/server/server"
import { createStreamSocketTransport } from "@/server/stream-socket"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Message } from "@/session/message"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { SessionWake } from "@/session/wake"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { Filesystem } from "@/util/filesystem"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

afterEach(resetMemoryDatabase)

const model = { providerID: "local", modelID: "logical" }
const catalogModel: Provider.Model = {
  providerID: model.providerID, id: model.modelID, name: "Local test",
  api: { id: "physical", npm: "@ai-sdk/openai", protocol: "openai-responses", url: "https://provider.invalid" },
  limit: { context: 10000, input: 7000, output: 1000 },
  cost: { available: true, input: 1, output: 2, cache: { read: 0.1, write: 1.25 } },
  status: "active", headers: {}, options: {}, release_date: "2026-08-11",
  capabilities: {
    temperature: true, reasoning: true, attachment: false, toolcall: true, interleaved: false,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
  },
}

function projectTest(name: string, run: (directory: string) => Promise<void>) {
  test(name, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: () => run(project.path) })
  }, 90_000)
}

function submit(directory: string, route: string, payload: object) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method: "POST", headers: { "x-opencorvus-directory": directory, "content-type": "application/json" },
    body: JSON.stringify(payload),
  }))
}

function inputMessage(sessionID: string) {
  return Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "work", model,
    time: { created: Date.now() },
  })
}

const footprint = { total: 110, input: 70, output: 8, reasoning: 2, cache: { read: 20, write: 10 } }

function answer(sessionID: string, parentID: string, directory: string): Message.Assistant {
  return {
    id: Identifier.ascending("message"), sessionID, parentID, acceptedInputMessageIDs: [parentID],
    role: "assistant", author: "work", agent: "work", ...model, path: { cwd: directory, root: directory },
    time: { created: Date.now(), completed: Date.now() }, cost: 0.2, tokens: footprint, finish: "stop",
  }
}

projectTest("BQ-02 the public abort receipt follows the targeted preparation and leaves its sibling executing", async directory => {
  const session = await Session.create({ kind: "assistant", title: "Scoped stop" })
  const active = await inputMessage(session.id)
  const owner = SessionPromptState.start(session.id, directory)!
  const stop = (expectedInputMessageID: string) => submit(directory, `/session/${session.id}/abort`, {
    expectedInputMessageID, clearInbox: true, stopBackground: true,
  })
  try {
    SessionPromptState.beginExecutionOccurrence(session.id, active.id, owner)
    await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner })
    owner.addEventListener("abort", () => void SessionPromptState.finish(session.id, owner, directory), { once: true })
    const queued = SessionInbox.enqueue({ sessionID: session.id, parts: [{ type: "text", text: "queued" }] }, { wakeup: false })
    const prepared = Identifier.ascending("message")
    const withdrawn = new AbortController()
    using pending = SessionInboxRunner.preparing(session, reason => withdrawn.abort(reason), prepared)
    const miss = await stop(Identifier.ascending("message"))
    const hit = await stop(prepared)
    expect([miss.status, await miss.json(), hit.status, await hit.json()]).toEqual([200, false, 200, true])
    expect(withdrawn.signal.reason).toMatchObject({ source: "dispatch_preparation" })
    expect(SessionStatus.getExecution(session.id, active.id)).toMatchObject({ type: "streaming" })
    expect(SessionInbox.view(session.id).nextTurn.map(item => item.id)).toEqual([queued.item.id])
    expect(await (await stop(active.id)).json()).toBe(true)
    expect(SessionStatus.getExecution(session.id, active.id)).toMatchObject({ type: "terminal", reason: "aborted" })
  } finally {
    await SessionPromptState.finish(session.id, owner, directory)
  }
})

projectTest("BR-16 empty compaction returns a typed client error and memory storage failures use the server error boundary", async directory => {
  const session = await Session.create({ kind: "assistant", title: "No messages" })
  const response = await submit(directory, `/session/${session.id}/summarize`, model)
  expect([response.status, await response.json()]).toMatchObject([400, {
    name: "EmptySessionCompactionError", data: { sessionID: session.id },
  }])
  using broken = spyOn(GlobalUserMemory, "addNote").mockImplementation(() => { throw new Error("storage failure") })
  const note = await submit(directory, "/global/user-memory/notes", { content: "Use metric units" })
  expect([note.status, await note.json()]).toMatchObject([500, { name: "UnknownError" }])
})

for (const kind of ["assistant", "mission"] as const) {
  projectTest(`BR-06 ${kind} replay reports each failed release until the original owner is disposed`, async directory => {
    const session = kind === "mission"
      ? await ensureMissionSession({ defaultCwd: directory, missionID: "replay", productPillar: "work", heldExpertSquadIDs: ["base"] })
      : await Session.create({ kind, title: "Delete and replay" })
    const child = await Session.createNext({ parentID: session.id, kind: "assistant", title: "Child owner", directory })
    const remove = () => EngineService.deleteSession(session.id, { projectID: session.projectID, deleteTasks: true })
    const dispose = HostSessionMcpRuntime.dispose
    let attempts = 0
    using release = spyOn(HostSessionMcpRuntime, "dispose").mockImplementation(async id => {
      if (id === child.id && ++attempts <= 2) throw new Error("owner busy")
      await dispose(id)
    })
    for (const attempt of [1, 2]) {
      const result = await remove()
      expect({ attempts, status: result.status, residue: result.residue }).toEqual({
        attempts: attempt, status: kind === "mission" ? "tombstoned" : "physically_deleted_with_residue",
        residue: [{ path: `session/${child.id}/mcp`, message: "Error: owner busy" }],
      })
    }
    expect(await remove()).toMatchObject({ status: kind === "mission" ? "tombstoned" : "physically_deleted", residue: [] })
    expect(attempts).toBe(3)
  })
}

projectTest("BR-09 a completed child whose observer is queued keeps its terminal result across cancellation", async directory => {
  const parent = await Session.create({ kind: "assistant", title: "Parent" })
  const session = await Session.createNext({ parentID: parent.id, kind: "assistant", title: "Child", directory })
  const input = await inputMessage(session.id)
  const info = answer(session.id, input.id, directory)
  await Session.updateMessage(info)
  const controller = new AbortController()
  SubagentRuntime.registerManagedRun({
    agent: "work", model, session, signal: controller.signal, inputMessageID: input.id, time: info.time,
    completion: Promise.resolve({
      session, finalMessage: { info, parts: [] }, finalMessageID: info.id, handoff: "ready",
      inputMessageID: input.id, streamErrors: [],
    }),
    cancel: async () => controller.abort(),
  })
  expect(await SubagentRuntime.cancelManagedRun({ parentSessionID: parent.id, sessionID: session.id })).toMatchObject({
    cancelled: false, snapshot: { status: "completed", finalMessageID: info.id, handoff: "ready" },
  })
})

projectTest("BR-10 replay reads a permanent failure from its exact persisted assistant", async directory => {
  const session = await Session.create({ kind: "assistant", title: "Recovery" })
  const input = await inputMessage(session.id)
  await Session.updateMessage({
    ...answer(session.id, input.id, directory), finish: "error",
    error: new Message.APIError({ message: "invalid credential", statusCode: 401, isRetryable: false }).toObject(),
  })
  expect(await SessionWake.resumePersistedWake({
    sessionID: session.id, messageID: input.id, directory, retryFailedReply: true,
  })).toMatchObject({ ok: false, retryable: false, error: expect.stringContaining("invalid credential") })
})

test("BR-10 a shared fire retries only the transient target after independent assistant failures", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const peer = await Instance.provide({ directory: second.path, fn: () => Instance.project.id })
  await Instance.provide({ directory: first.path, fn: async () => {
    const local = Instance.project.id
    const rule = await AutomationService.create({
      name: "independent failures", target: { scope: "project", projectIds: [local, peer] },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "Inspect the project",
    })
    const attempts: string[] = []
    using wake = AutomationService.TestHooks.installWakeExecutor(async input => {
      const projectID = Instance.project.id
      attempts.push(projectID)
      const retryable = projectID === peer
      const completion: SessionWake.WakeCompletion = attempts.length > 2
        ? { ok: true } : { ok: false, error: "request refused", retryable }
      return {
        sessionID: input.sessionID!, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }), completion: Promise.resolve(completion),
      }
    })
    const runs = await AutomationService.runNow(rule.id)
    expect(runs.find(r => r.targetProjectId === local)?.outcome).toBe("failed")
    expect(runs.find(r => r.targetProjectId === peer)?.outcome).toBe("retry_wait")
    const fire = AutomationService.listFireHistory(rule.id).find(f => f.origin === "manual_api")!
    expect(fire.state).toBe("retry_wait")
    const owner = "retry-transient"
    const job = AutomationService.TestHooks.claim(rule.id, owner, fire.retryAt!, false, fire.fireId)!
    await AutomationService.TestHooks.executeClaimedOccurrence({ job, owner, now: fire.retryAt! })
    expect(attempts.slice(2)).toEqual([peer])
    const settled = AutomationService.listRuns(rule.id)
    expect(settled.find(r => r.targetProjectId === peer)?.outcome).toBe("succeeded")
    expect(settled.find(r => r.targetProjectId === local)?.outcome).toBe("failed")
  } })
}, 90_000)

test("BR-13 billing certifies consistent totals including provider-separated cache writes", () => {
  function measure(noCacheTokens: number | undefined, totalTokens: number, inputTokens = 100, npm = "@ai-sdk/openai") {
    return Session.getUsage({
      model: { ...catalogModel, api: { ...catalogModel.api, npm } },
      usage: {
        inputTokens, totalTokens, outputTokens: 10, raw: undefined,
        inputTokenDetails: { noCacheTokens, cacheReadTokens: 20, cacheWriteTokens: 10 },
        outputTokenDetails: { textTokens: 8, reasoningTokens: 2 },
      },
    })
  }
  expect(measure(undefined, 110)).toMatchObject({ billing: { status: "priced" }, tokens: footprint })
  expect(measure(70, 110, 90, "@ai-sdk/anthropic")).toMatchObject({ billing: { status: "priced" }, tokens: footprint })
  expect(measure(170, 110)).toMatchObject({ billing: undefined, tokens: { total: 210, input: 170 } })
  expect(measure(170, 110, 200)).toMatchObject({ billing: undefined, tokens: { total: 210, input: 170 } })
  expect(measure(70, 111)).toMatchObject({ billing: undefined, tokens: footprint })
})

test("BR-14 ACP occupancy follows the latest request while cost and effective capacity have their own scopes", async () => {
  const sessionID = Identifier.ascending("session")
  const info = { ...answer(sessionID, Identifier.ascending("message"), "/test"), orderKey: "local-order",
    tokens: { ...footprint, total: 1010, input: 970 } }
  const history: SessionMessageResponse[] = [{
    info, parts: [900, 110].map((total, index) => ({
      type: "step-finish" as const, sessionID, messageID: info.id, id: Identifier.ascending("part"),
      orderKey: String(index),
      reason: "stop", cost: 0.1, tokens: { ...footprint, total, input: total - 40 },
    })),
  }]
  let cap = 5000
  await using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      if (path === `/session/${sessionID}/usage`) return Response.json({ costUSD: 0.35 })
      return Response.json(path.endsWith("/providers")
        ? { providers: [{ id: model.providerID, models: { [model.modelID]: catalogModel } }] }
        : { config: { compaction: { max_context_tokens: cap } } })
    },
  })
  const sdk = createOpenCorvusClient({ baseUrl: server.url.origin })
  const updates: unknown[] = []
  const connection = { sessionUpdate: async (event: unknown) => { updates.push(event) } }
  await sendUsageUpdate(connection, sdk, sessionID, "/test", history)
  cap = 9000
  await sendUsageUpdate(connection, sdk, sessionID, "/test", history)
  expect(updates).toMatchObject([5000, 7000].map(size => ({
    sessionId: sessionID, update: { sessionUpdate: "usage_update", used: 110, size, cost: { amount: 0.35, currency: "USD" } },
  })))
})

test("BR-18 peer database commits invalidate definitions and their exact execution on the public ledger", async () => {
  const abort = new AbortController()
  const response = await Server.App().request("/work-ledger/events", { signal: abort.signal })
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  async function next() {
    while (true) {
      const end = pending.indexOf("\n\n")
      if (end >= 0) {
        const frame = pending.slice(0, end)
        pending = pending.slice(end + 2)
        const data = frame.split("\n").find(line => line.startsWith("data:"))
        if (data) return WorkLedgerEvent.parse(JSON.parse(data.slice(5)))
      } else {
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Ledger closed before the peer receipt")
        pending += decoder.decode(chunk.value, { stream: true })
      }
    }
  }
  const deadline = setTimeout(() => abort.abort(), 15_000)
  try {
    expect(await next()).toMatchObject({ type: "work-ledger.connected" })
    const id = Identifier.ascending("automation")
    const peer = Bun.spawn([process.execPath, "-e", `
      import { Database } from "bun:sqlite"
      const db = new Database(process.argv[1])
      const id = process.argv[2]
      db.exec("PRAGMA busy_timeout=5000")
      db.transaction(() => {
        db.prepare("INSERT INTO automation(id,definition_id,revision,name,kind,scope,recurrence,prompt,time_created) VALUES(?,?,1,'peer','recurring','global','RRULE:FREQ=DAILY','review',1)").run(id, id)
        db.prepare("INSERT INTO automation_fire(id,automation_revision_id,scheduled_due_at,origin,time_created) VALUES('peer-fire',?,2,'scheduled',1)").run(id)
      })()
      db.close()
    `, Database.Path(), id], { stderr: "pipe" })
    expect([await peer.exited, await new Response(peer.stderr).text()]).toEqual([0, ""])
    expect(await next()).toMatchObject({ type: "work-ledger.changed", sourceType: "automation.definition.changed" })
    expect(await next()).toMatchObject({ type: "work-ledger.changed", sourceType: "automation.execution.changed", automationID: id })
  } finally {
    clearTimeout(deadline)
    abort.abort()
    await reader.cancel()
  }
}, 30_000)

const socketURL = "http://127.0.0.1:7800/global/transport/stream"
function upload(body: BodyInit) {
  return new Request(socketURL, { method: "POST", body, headers: {
    [STREAM_SOCKET_METHOD_HEADER]: "POST", [STREAM_SOCKET_TARGET_HEADER]: "/event",
  } })
}
function upgrade(ticket: string) {
  return new Request(socketURL, { headers: {
    "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
  } })
}

test("BR-19 byte admission covers concurrent reads, oversize bodies and failed upgrade release", async () => {
  const bridge = createStreamSocketTransport(() => new Response("ok"))
  const chunk = new Uint8Array(1024 * 1024)
  try {
    expect((await bridge.prepare(upload(new Uint8Array(chunk.length + 1)))).status).toBe(413)
    const pending = Array.from({ length: 8 }, () => bridge.prepare(upload(chunk)))
    expect((await bridge.prepare(upload("another byte"))).status).toBe(429)
    const responses = await Promise.all(pending)
    expect(responses.map(r => r.status)).toEqual(Array(8).fill(200))
    const { ticket } = await responses[0]!.json() as { ticket: string }
    expect(bridge.upgrade(upgrade(ticket), { upgrade: () => false })?.status).toBe(400)
    expect((await bridge.prepare(upload(chunk))).status).toBe(200)
  } finally {
    bridge.dispose()
  }
})

test("BR-19 a streaming error body produces a bounded message and settles its reader", async () => {
  const closed = Promise.withResolvers<void>()
  const bridge = createStreamSocketTransport(() => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(80_000).fill(65)) },
    cancel() { closed.resolve() },
  }), { status: 502 }))
  const frames: Array<{ type: string; message?: string }> = []
  try {
    const response = await bridge.prepare(upload("hello"))
    const { ticket } = await response.json() as { ticket: string }
    bridge.upgrade(upgrade(ticket), {
      upgrade(_request, { data }) {
        data.open({
          send(frame) {
            frames.push(JSON.parse(String(frame)))
            return frame.length
          },
          close() {},
        })
        return true
      },
    })
    await closed.promise
    expect(frames.map(f => f.type)).toEqual(["response", "error"])
    expect(frames[1]?.message?.length).toBe(64 * 1024)
  } finally {
    bridge.dispose()
  }
})

projectTest("BQ-21 a Task root replaced after claim dead-letters the original delivery on its first attempt", async directory => {
  const mission = await ensureMissionSession({
    missionID: "root-replacement", defaultCwd: directory, productPillar: "code", heldExpertSquadIDs: ["base"],
  })
  await openMissionThroughRealWake({
    sessionID: mission.id, missionID: mission.missionID, source: "mission.wake", requestID: "open-replacement",
  })
  const root = await Session.create({ kind: "root", title: "Original root" })
  const next = await Session.create({ kind: "root", title: "Replacement root" })
  const taskID = Identifier.ascending("task")
  const projectID = Instance.project.id
  Database.immediateTransaction(db => db.insert(EngineTaskTable).values({
    id: taskID, project_id: projectID, session_id: root.id, title: root.title, source: "mission", product_pillar: "code",
    request: "Review", time_created: Date.now(), metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
  }).run())
  const input = await inputMessage(mission.id)
  const assistant = await Session.updateMessage({
    ...answer(mission.id, input.id, directory), author: "mission", agent: "mission", finish: undefined, time: { created: Date.now() },
  })
  const part = await Session.updatePart({
    id: Identifier.ascending("part"), sessionID: mission.id, messageID: assistant.id, type: "tool",
    tool: "scheduler_message", callID: "review", state: { status: "running", input: { message: "Review" }, time: { start: Date.now() } },
  })
  using replacement = SchedulerMessageTestHooks.installBeforeTaskMaterialization(() => {
    Database.immediateTransaction(db => db.update(EngineTaskTable).set({ session_id: next.id }).where(eq(EngineTaskTable.id, taskID)).run())
  })
  const { inboxID } = Database.transaction(db => enqueueSchedulerMessageInTransaction(db, {
    invocationID: "review", kind: "notification", correlationID: "review", threadID: "review", subject: "Review",
    source: { kind: "mission_scheduler", project_id: projectID, mission_id: mission.missionID, session_id: mission.id },
    target: { kind: "task_scheduler", project_id: projectID, task_id: taskID, root_session_id: root.id },
    sourceMessageID: assistant.id, sourcePartID: part.id,
  }))
  await drainSchedulerMessagesForProject()
  expect(requireSchedulerDelivery(inboxID)).toMatchObject({
    status: "dead_letter", attempt: 1, deliveryResult: { kind: "dead_letter", message: expect.stringContaining("root changed or was deleted") },
  })
})

test("BQ-22 pre-publication failures preserve the exact durable generation and future publication", async () => {
  await using root = await memoryDirectory()
  const target = path.join(root.path, "generation")
  await Filesystem.writeDurableAtomic(target, "first")
  const before = await fs.readdir(root.path)
  for (const write of [Filesystem.writeDurableAtomic, Filesystem.writeDurableAtomicIfAbsent]) {
    const invalid: unknown = { invalid: "payload" }
    await expect(write(target, invalid as Uint8Array)).rejects.toBeInstanceOf(TypeError)
    expect(await fs.readdir(root.path)).toEqual(before)
    expect(await fs.readFile(target, "utf8")).toBe("first")
  }
  expect(await Filesystem.writeDurableAtomicIfAbsent(target, "racing")).toBe(false)
  await Filesystem.writeDurableAtomic(target, "next")
  expect(await fs.readFile(target, "utf8")).toBe("next")
})
