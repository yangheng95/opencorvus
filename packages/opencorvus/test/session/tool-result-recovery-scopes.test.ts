import { afterAll, expect, test } from "bun:test"
import { createServer } from "node:http"
import { once } from "node:events"
import { PermissionAuthority } from "../../src/permission/authority"
import { HostAgentRegistry } from "../../src/agent/host-agent-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import type { LLM } from "../../src/session/llm"
import type { Message } from "../../src/session/message"
import { SessionProcessor } from "../../src/session/processor"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"
import { Config } from "../../src/config/config"
import { prepareTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { EngineTaskRootIngressTable } from "../../src/engine/engine.sql"
import { acquireTaskRootIngressLease } from "../../src/engine/task-root-fact-store"
import { releaseControlLease } from "../../src/engine/control-lease"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../../src/id/id"
import { createMcpAppToolLifecycle } from "../../src/interactive-artifact/mcp-app-lifecycle"
import { findInteractiveArtifact } from "../../src/interactive-artifact/persist"
import { currentOrchestratorControlMessage } from "../../src/orchestrator/agent"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { MessageStore } from "../../src/session/message-store"
import { SessionLoop } from "../../src/session/loop"
import { Database, eq } from "../../src/storage/db"
import { completedReadResult, resultRecoveryModel } from "../fixture/completed-read-result"
import { persistEstablishedTask } from "../fixture/engine-task"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { binding } from "../fixture/mcp-app"

afterAll(resetMemoryDatabase)

async function scope(fn: (directory: string) => Promise<void>) {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: () => fn(project.path) })
}

async function expectResult(value: Awaited<ReturnType<typeof completedReadResult>>) {
  const message = await MessageStore.get({ sessionID: value.session.id, messageID: value.assistant.id })
  expect(message.parts.find((part) => part.id === value.part.id)).toMatchObject({
    state: { status: "completed", output: value.result.output },
  })
  expect(message.parts.filter((part) => part.type === "source-file" || part.type === "source-url")).toMatchObject(value.result.sources!)
  expect(value.executeCount()).toBe(1)
  if (message.info.role !== "assistant") throw new Error("Expected recovered assistant")
  expect(message.info.time.completed).toBeNumber()
}

async function activatedAssistant(directory: string, prepareBinding = prepareTaskProcessBinding) {
  await Config.updateProjectPatch({ permission_mode: "ask", prompt_profile: { active: "base" } })
  const { schedulerCapability } = await PromptProfileResolver.resolveSchedulerTurnProjection({
    projectDirectory: directory, config: await Config.get(),
  })
  const taskID = Identifier.ascending("task"), now = Date.now()
  const root = Session.prepareRootNext({ kind: "root", directory, title: "Result recovery Task",
    metadata: { configOverlay: { prompt_profile: { active: schedulerCapability.expertSquadID } } } })
  persistEstablishedTask({ taskID, rootSession: root, now, title: "Result recovery Task",
    request: "Inspect a recorded successful read", productPillar: "code", metadata: { actor: "user" },
    projectID: Instance.project.id, packageRevision: schedulerCapability.packageRevision,
    executionCapsuleBinding: await prepareBinding({ mode: "native", taskID,
      projectID: Instance.project.id, rootDirectory: directory,
      packageRevisionSHA256: schedulerCapability.packageRevision.packageDigest, timeCreated: now }),
  })
  const session = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Accepted result activation" })
  const ingress = Database.use((db) => db.select().from(EngineTaskRootIngressTable)
    .where(eq(EngineTaskRootIngressTable.task_id, taskID)).orderBy(EngineTaskRootIngressTable.sequence).get())!
  const owner = `result-recovery:${taskID}`
  const activation = acquireTaskRootIngressLease({ ingressID: ingress.id, ownerOccurrenceID: owner,
    now: Date.now(), leaseMilliseconds: 120_000, assertControlOwnerInTransaction() {} })
  if (!activation.acquired) throw new Error("Task activation was not acquired")
  const control = currentOrchestratorControlMessage({ taskCreation: { taskID } }, taskID, ingress.id, ingress.id)!
  const model = resultRecoveryModel
  const user = await Session.updateMessage({ id: control.messageID, sessionID: session.id, role: "user",
    author: "orchestrator", agent: "orchestrator", time: { created: Date.now() },
    model: { providerID: model.providerID, modelID: model.id }, extra: control.extra })
  await Session.updatePart({ id: control.partID, sessionID: session.id, messageID: user.id,
    type: "text", text: control.text, kind: "control", source: "system" })
  const message = await Session.updateMessage({ id: Identifier.ascending("message"), sessionID: session.id,
    parentID: user.id, role: "assistant", author: "orchestrator", agent: "orchestrator", activationID: activation.activationID,
    time: { created: Date.now() }, modelID: model.id, providerID: model.providerID,
    path: { cwd: directory, root: directory }, cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } })
  if (user.role !== "user" || message.role !== "assistant") throw new Error("Task assistant required")
  return {
    user, message, session, taskID, model,
    release: () => releaseControlLease({ target: "task_root_ingress", targetID: ingress.id,
      leaseID: activation.activationID, ownerOccurrenceID: owner, now: Date.now() }),
  }
}

test("Task-root recovery settles the exact MCP App after the activation lease is released", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, message, model, release } = await activatedAssistant(project.path, prepareDirectoryTaskBinding)
    const sessionID = session.id
    const processor = SessionProcessor.create({
      assistantMessage: message, sessionID, model, abort: new AbortController().signal,
    })
    const app = createMcpAppToolLifecycle({
      sessionID, messageID: message.id, binding: binding("a".repeat(64)), authority: { kind: "configured" },
    })
    const input = { value: "accepted" }
    await processor.ensureToolPart("task-call", "render", input)
    const artifact = await app.input("task-call", input)
    expect(release()).toBe(true)
    await SessionLoop.terminalizeRecoveredIncompleteAssistant(sessionID, undefined,
      [{ messageID: message.id, completedAt: Date.now() }])
    const part = MessageStore.toolPartByCall({ sessionID, messageID: message.id, callID: "task-call" })
    if (part?.state.status !== "error") throw new Error("Expected the interrupted Task Tool receipt")
    expect(part.state.failure.kind).toBe("process-execution-interrupted")
    expect(findInteractiveArtifact({ sessionID, projectID: Instance.project.id, artifactID: artifact.id })).toMatchObject({
      mcpToolCallID: "task-call", messageID: message.id,
      payload: { tool: { lifecycle: { status: "error", input, message: part.state.failure.message } } },
    })
  } })
}, 60_000)

test("Task-root retry closes the retained attempt before reusing its stream identifiers", async () => {
  await scope(async (directory) => {
    const { user, message, session, model, release } = await activatedAssistant(directory)
    const agent = sessionRuntimeFromNativeAgent(await HostAgentRegistry.get("orchestrator", { config: await Config.get() }))
    const abort = new AbortController().signal
    const processor = SessionProcessor.create({ assistantMessage: message, sessionID: session.id, model, abort })
    let attempts = 0
    let retained: Message.Part[] = []
    using stream = mockPreparedStream(async () => {
      attempts++
      if (attempts === 2) retained = await MessageStore.parts(message.id)
      const events = (function* () {
        yield { type: "start" }
        yield { type: "text-start", id: "answer" }
        if (attempts === 1) {
          yield { type: "text-delta", id: "answer", text: "interrupted\t " }
          yield { type: "reasoning-start", id: "thought" }
          yield { type: "reasoning-delta", id: "thought", text: "partial\n" }
          throw new Error("Cannot connect to API: The socket connection was closed unexpectedly")
        }
        yield { type: "text-delta", id: "answer", text: "recovered" }
        yield { type: "text-end", id: "answer" }
        yield { type: "finish-step", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
        yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
      })()
      const stream = new ReadableStream({
        pull(controller) {
          const event = events.next()
          if (event.done) controller.close()
          else controller.enqueue(event.value)
        },
      }, { highWaterMark: 0 })
      return { stream } as LLM.StreamResult
    })
    await processor.process({ user, agentID: "orchestrator", agent, abort, sessionID: session.id,
      system: [], messages: [], tools: {}, model })
    expect(release()).toBe(true)
    expect(attempts).toBe(2)
    const interrupted = [
      { type: "text", text: "interrupted\t ", time: { end: expect.any(Number) } },
      { type: "reasoning", text: "partial\n", time: { end: expect.any(Number) } },
    ]
    expect(retained.filter(part => part.type === "text" || part.type === "reasoning")).toMatchObject(interrupted)
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const stored = await MessageStore.get({ sessionID: session.id, messageID: message.id })
    expect(stored.info).toMatchObject({ finish: "stop" })
    expect(stored.parts.filter(part => part.type === "text" || part.type === "reasoning")).toMatchObject([
      ...interrupted,
      { type: "text", text: "recovered", time: { end: expect.any(Number) } },
    ])
  })
}, 60_000)

test.each(["interrupted", "approved"] as const)("Task-root %s recovery settles the accepted web result after its activation is released", async mode => {
  await scope(async (directory) => {
    const { session, message, taskID, release } = await activatedAssistant(directory)
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      response.end("<html><title>Accepted task source</title><body>Actual accepted web result.</body></html>")
    }).listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Owned HTTP source address required")
    let value: Awaited<ReturnType<typeof completedReadResult>>
    let request: PermissionAuthority.Request | undefined
    try {
      value = await completedReadResult({
        mode: "ask", url: `http://127.0.0.1:${address.port}/source`, session, message, taskID,
        approve: async asked => {
          request = asked
          await PermissionAuthority.reply({ requestID: asked.id, decision: "allow_once", actorID: "owned-recovery-contract" })
        },
      })
    } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) }
    expect(release()).toBe(true)
    if (mode === "approved") {
      if (!request) throw new Error("Missing approved web read")
      expect(await SessionLoop.resumePermissionContinuation(request)).toBe("resumed")
      expect(await SessionLoop.resumePermissionContinuation(request)).toBe("resumed")
    } else {
      await SessionLoop.terminalizeRecoveredIncompleteAssistant(session.id, undefined,
        [{ messageID: message.id, completedAt: Date.now() }])
    }
    await expectResult(value)
  })
}, 60_000)
