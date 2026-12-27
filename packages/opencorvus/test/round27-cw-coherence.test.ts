import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import {
  STREAM_SOCKET_METHOD_HEADER, STREAM_SOCKET_PATH, STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TARGET_HEADER, STREAM_SOCKET_TICKET_PREFIX,
} from "@opencorvus-ai/transport-protocol"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionInbox } from "@/session/inbox"
import { recordOperatorInputStop } from "@/session/completed-reply"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptReplyError } from "@/session/prompt/state"
import { settleModelResolutionFailure } from "@/session/loop-active-turn"
import { Provider } from "@/provider/provider"
import { resolveSessionTurnModel } from "@/agent/worker-turn-adapter"
import { Worktree } from "@/worktree"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { Database } from "@/storage/db"
import { Skill } from "@/skill"
import { SkillManager } from "@/skill/manager"
import { loadSkillCatalog } from "@/skill/skill-catalog-loader"
import { Info } from "@/skill/skill-materialization"
import { lookupExecutionSession, PublicSessionExecutionTestHooks, SessionExecutionRoutes } from "@/server/routes/session/execution"
import * as replay from "@/server/routes/session/execution-replay"
import { namedErrorStatus } from "@/server/error-handler"
import { MissionRoutes } from "@/server/routes/mission"
import { missionDraftRoutes } from "@/server/routes/mission-drafts"
import { GlobalRoutes } from "@/server/routes/global"
import { globalConversationRoutes } from "@/server/routes/global-conversations"
import { createTaskRetentionService } from "@/task-api/retention"
import { createRetentionOperations } from "@/task-api/retention-operations"
import { SessionProcessor } from "@/session/processor"
import { ProcessorUnsafeRetryError } from "@/session/processor-parts"
import { runProviderStep } from "@/session/processor-provider-step"
import { BuildAgent, prepareBuildEvidence } from "@/build/agent"
import * as preparation from "@/build/agent-preparation"
import * as ingress from "@/engine/task-root-ingress-facts"
import * as store from "@/engine/task-root-fact-store"
import { tmpdir } from "./fixture/fixture"
import { resetMemoryDatabase } from "./fixture/memory"
import { holdPromptOwner } from "./fixture/session-prompt-owner"
import { createProcessorToolState } from "@/session/processor-tool-state"
import { createProcessorAttempts } from "@/session/processor-attempts"
import { executeBatch } from "@/session/processor-tool-batch"
import { ToolWavePreemptedError } from "@/runtime/tool-pipeline"
import { bindToolExecutionMode } from "@/tool/execution-mode"
import { PtyHost } from "@/pty/host"
import { Pty } from "@/pty"
import { LspManager } from "@/lsp/manager"
import * as scripts from "@/lsp/typescript-service"
import { AuthorOfficeSpreadsheetInput } from "@/work-artifact/office/spreadsheet-plan"
import { Server } from "@/server/server"
import { ExtensionBundle, EXTENSION_SOCKET } from "@/browser-use/extension-bundle"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { appendTaskDeletedBoundaryInTransaction, appendSessionDeletedBoundaryInTransaction } from "@/task-api/retention-boundaries"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { PackageToolCapsuleRpc, runPackageToolRpc, executePackageToolInCapsule } from "@/expert-squad/package-tool-capsule"
import { PackageToolBundle } from "@/expert-squad/package-tool-bundle"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import type { ToolHost } from "@opencorvus-ai/plugin"
import { createTask } from "./fixture/conversation-artifact"
import { createTaskArtifactStoreExecution } from "@/task-artifact/store"
import { readTaskArtifact } from "@/artifact-catalog"
import { registerBaselineSpec } from "@/metrics/store"
import { executeMetrics } from "@/metrics/executor"

afterEach(resetMemoryDatabase)

async function inProject(run: (directory: string) => Promise<void>) {
  declareNativeTaskProcessDeployment()
  await using project = await tmpdir({ git: true })
  try {
    await Instance.provide({ directory: project.path, fn: () => run(project.path) })
  } finally {
    await Instance.disposeAll()
  }
}

test("CW-S1..S8 public constructors retain their implementations and route prefixes", () => {
  expect(lookupExecutionSession).toBe(replay.lookupExecutionSession)
  expect(PublicSessionExecutionTestHooks).toBe(replay.PublicSessionExecutionTestHooks)
  expect(Skill.Info).toBe(Info)
  expect(typeof loadSkillCatalog).toBe("function")
  const cancel = async () => true
  const retention = createTaskRetentionService(cancel)
  expect(Object.keys(retention)).toEqual(["deleteTask", "setTaskArchived", "replaySessionDeletion", "deleteSession"])
  expect(typeof createRetentionOperations(cancel).deleteTask).toBe("function")
  expect(SessionProcessor.ProcessorUnsafeRetryError).toBe(ProcessorUnsafeRetryError)
  expect(typeof runProviderStep).toBe("function")
  expect(typeof BuildAgent.run).toBe("function")
  expect(prepareBuildEvidence).toBe(preparation.prepareBuildEvidence)
  expect(store.projectTaskRootIngress).toBe(ingress.projectTaskRootIngress)
  expect(store.acceptTaskRootIngressInTransaction).toBe(ingress.acceptTaskRootIngressInTransaction)
  expect(store.taskRootIngressLeasesInTransaction).toBe(ingress.taskRootIngressLeasesInTransaction)
  const routes = (app: { routes: { method: string; path: string }[] }) =>
    Array.from(new Set(app.routes.map(route => route.method + " " + route.path)))
  expect(routes(SessionExecutionRoutes())).toHaveLength(5)
  expect(routes(MissionRoutes())).toHaveLength(12)
  for (const [child, parent] of [[routes(missionDraftRoutes()), routes(MissionRoutes())],
    [routes(globalConversationRoutes()), routes(GlobalRoutes())]]) {
    expect(parent!.slice(0, child!.length)).toEqual(child!)
  }
  expect(GlobalRoutes()).toBe(GlobalRoutes())
})

const model = { providerID: "cw", modelID: "model" }
function user(sessionID: string, id = Identifier.ascending("message")) {
  return Message.User.parse({ id, sessionID, role: "user", author: "user", agent: "chat", model, time: { created: Date.now() } })
}
function assistant(input: Message.User) {
  return Message.Assistant.parse({
    role: "assistant", author: "chat", agent: "chat", sessionID: input.sessionID,
    id: Identifier.ascending("message"), parentID: input.id, acceptedInputMessageIDs: [input.id],
    path: { cwd: Instance.directory, root: Instance.worktree }, ...model, protocol: "anthropic-messages",
    cost: 0.125, billing: { status: "priced" }, time: { created: input.time.created + 1 },
    tokens: { total: 24, input: 14, output: 5, reasoning: 2, cache: { read: 2, write: 1 } },
  })
}
function queue(sessionID: string) {
  const messageID = Identifier.ascending("message")
  const parts = [{ type: "text" as const, text: "queued turn" }]
  const fingerprint = replay.publicSessionExecutionFingerprint({ messageID, parts })
  const extra = { publicSessionPromptIdentity: { version: 1, fingerprint }, sessionInboxMessageID: messageID }
  const { item } = SessionInbox.enqueue({ sessionID, requestID: messageID, parts, metadata: extra }, { wakeup: false })
  const prompt = { sessionID, messageID, author: "user", agent: "chat", parts, extra }
  return { item, messageID, prompt, submit: () => replay.executePublicSessionPrompt(sessionID, prompt) }
}

test("CW-01 queued failure settles with the stored typed provider error and releases replay ownership", () =>
  inProject(async () => {
    const { id } = await Session.create({ kind: "assistant" })
    const queued = queue(id)
    const pending = queued.submit().catch((error: unknown) => error)
    await Bun.sleep(10)
    using owner = holdPromptOwner(id)
    const claim = SessionInbox.claim({ sessionID: id, target: "next_turn", ownerGeneration: owner.generation })!.claim
    const input = user(id, queued.messageID)
    await Session.updateMessage({ ...input, extra: queued.prompt.extra })
    Database.immediateTransaction(db => SessionInbox.markAdmittedInTransaction(db, {
      sessionID: id, claimID: claim.claimID, admittedMessageIDs: [input.id],
    }))
    expect(SessionInbox.requestOccurrence(id, input.id)?.disposition).toBe("admitted")
    const failure = new Message.APIError({ message: "provider exhausted", isRetryable: false })
    const output = assistant(input)
    await Session.updateMessage({ ...output, finish: "error", error: failure.toObject(),
      time: { ...output.time, completed: Date.now() + 1 } })
    expect(await pending).toMatchObject(failure.toObject())
    await expect(replay.awaitQueuedPublicPromptReply(id, input.id, queued.item.id)).rejects.toBeInstanceOf(SessionPromptReplyError)
    const result = await replay.executePublicSessionExecution({
      sessionID: id, messageID: input.id, fingerprint: queued.prompt.extra.publicSessionPromptIdentity.fingerprint,
      execute: queued.submit, converge: async existing => existing,
    })
    expect(result.info.id).toBe(input.id)
  }))

test("CW-01 an operator stop identifies the exact input before assistant creation", () =>
  inProject(async () => {
    const { id } = await Session.create({ kind: "assistant" })
    const queued = queue(id)
    await Session.updateMessage(user(id, queued.messageID))
    const origin = createExecutionCancellationOrigin({
      actor: "user", source: "session.abort", surface: "session", reason: "Stop turn", targetSessionID: id,
    })
    Database.immediateTransaction(db => recordOperatorInputStop(db, id, queued.messageID, "generation", origin))
    await expect(replay.awaitQueuedPublicPromptReply(id, queued.messageID, queued.item.id))
      .rejects.toMatchObject({ name: "PublicSessionPromptIdentityConflictError", data: { messageID: queued.messageID } })
  }))

test.each(["removed", "cleared"])("CW-02 %s request replays as a public conflict and preserves unrelated parked work", action =>
  inProject(async () => {
    const { id } = await Session.create({ kind: "assistant" })
    const queued = queue(id)
    if (action === "removed") SessionInbox.remove({ sessionID: id, itemID: queued.item.id })
    else SessionInbox.clear({ sessionID: id })
    expect(SessionInbox.requestOccurrence(id, queued.messageID)?.disposition).toBe("cancelled")
    const conflict = await queued.submit().catch((error: Error) => error)
    expect(conflict).toMatchObject({ name: "PublicSessionPromptIdentityConflictError" })
    if (conflict instanceof Error) expect(namedErrorStatus(conflict)).toBe(409)
    const pending = queue(id)
    const other = queue(id)
    const retry = pending.submit().catch((error: unknown) => error)
    await Bun.sleep(15)
    SessionInbox.remove({ sessionID: id, itemID: pending.item.id })
    expect(await retry).toMatchObject({ name: "PublicSessionPromptIdentityConflictError" })
    expect(SessionInbox.view(id)).toMatchObject({ parked: true, nextTurn: [{ id: other.item.id }] })
  }))

test("CW-04 CW-11 model failure publishes one durable terminal assistant with accumulated evidence and suggestions", () =>
  inProject(async () => {
    const { id } = await Session.create({ kind: "assistant" })
    const previous = user(id)
    await Session.updateMessage(previous)
    const lastUser = user(id)
    await Session.updateMessage(lastUser)
    const openAssistant = { ...assistant(lastUser), acceptedInputMessageIDs: [previous.id, lastUser.id] }
    await Session.updateMessage(openAssistant)
    const publications: unknown[] = []
    const unsubscribe = Bus.subscribe(Session.Event.Error, event => {
      if (event.properties.sessionID === id) publications.push({
        error: event.properties.error, persisted: MessageStore.info({ sessionID: id, messageID: openAssistant.id }),
      })
    })
    try {
      const missing = new Provider.ModelNotFoundError({ ...model, suggestions: ["model-next"] })
      using _model = spyOn(Provider, "getModel").mockRejectedValueOnce(missing)
      const failure = await resolveSessionTurnModel({ sessionID: id, lastUser, runtimeContract: undefined, openAssistant })
        .catch((error: unknown) => error)
      expect(failure).toBe(missing)
      await settleModelResolutionFailure({
        sessionID: id, lastUser, acceptedInputMessageIDs: [lastUser.id], openAssistant, error: failure,
      })
      const error = { data: { message: "Model not found: cw/model. Did you mean: model-next?" } }
      expect(publications).toMatchObject([{ error, persisted: { ...openAssistant, finish: "error", error,
        time: { ...openAssistant.time, completed: expect.any(Number) } } }])
      expect(publications).toHaveLength(1)
    } finally { unsubscribe() }
  }))

test("CW-05 a serialized preemption preserves its receipt and attributes the admitted tool only", () =>
  inProject(async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const assistantMessage = assistant(user(sessionID))
    const abort = new AbortController().signal
    const input = { sessionID, assistantMessage, model: Provider.Model.parse({
      id: model.modelID, providerID: model.providerID, name: "CW",
      limit: { context: 10000, output: 1000 },
      cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
      capabilities: {
        toolcall: true, attachment: false, reasoning: false, temperature: true, interleaved: false,
        input: { text: true, image: false, video: false, audio: false, pdf: false }, output: { text: true, image: false, video: false, audio: false, pdf: false },
      },
      api: { id: "model", url: "https://cw.invalid", npm: "@ai-sdk/anthropic", protocol: "anthropic-messages" },
      options: {}, headers: {}, status: "active", release_date: "2026-12-27",
    }), abort }
    const state = createProcessorToolState(input)
    const receipts: unknown[] = []
    const outcomes: string[] = []
    const calls = ["read", "bash"].map(toolName => ({ toolCallId: toolName, toolName, input: {} }))
    const tools = Object.fromEntries(calls.map(call => [call.toolName, bindToolExecutionMode({
      inputSchema: z.object({}),
      async execute() {
        SessionInbox.enqueue({ sessionID, lane: "next_step", parts: [{ type: "text", text: "steer" }] }, { wakeup: false })
        return { title: "read", output: "done", metadata: {} }
      },
    }, "serialized")]))
    await executeBatch({
      input, toolLoop: SessionProcessor.createToolLoopState(sessionID),
      toolState: { ...state, recordWorkspaceToolOutcome(tool, _args, outcome) { outcomes.push(tool + ":" + outcome) },
        async completeToolPart() { return undefined } },
      attempts: createProcessorAttempts(input, state),
      streamInput: { sessionID, tools, abort, model: input.model, agentID: "chat", agent: { options: {} }, messages: [], system: [] },
      stepMessages: [], pendingBatchToolCalls: new Map(calls.map(call => [call.toolCallId, call])),
      speculativeStepExecutions: new Map(), applyToolResultControl() {},
      async persistToolCallError(receipt) { receipts.push(receipt); return true },
      lastAttemptNumber: 1, requestDeferred: false, idleMs: 5000, async settleStepFinish() {},
      async retireStagedPhase1Calls() {}, async commitStagedPhase1ToolParts() {},
    })
    expect(outcomes).toEqual(["read:completed"])
    expect(receipts).toMatchObject([{ toolName: "bash", error: expect.any(ToolWavePreemptedError) }])
  }))

test("CW-06 warm inventory follows binary edits, quarantine and restored equivalence", () =>
  inProject(async directory => {
    const name = "cw-binary"
    const files = await Promise.all([".codex", ".dsh"].map(async root => {
      const dir = path.join(directory, root, "skills", name)
      await mkdir(path.join(dir, "assets"), { recursive: true })
      await writeFile(path.join(dir, "SKILL.md"), "---\nname: cw-binary\ndescription: Binary comparison\n---\nInspect.")
      const file = path.join(dir, "assets", "payload.bin")
      await writeFile(file, Uint8Array.of(0, 255))
      return file
    }))
    const selection = async () => {
      const skills = await Skill.all()
      const installed = await SkillManager.installed()
      return [skills, installed].map(items => items.filter(item => item.name === name).map(item => item.merged_locations?.length))
    }
    expect(await selection()).toEqual([[1], [1]])
    await writeFile(files[1]!, Uint8Array.of(0, 254))
    expect(await Skill.warnings()).toContainEqual(expect.objectContaining({ kind: "duplicate_external_skill", skillName: name }))
    await writeFile(files[0]!, Uint8Array.of(0, 254))
    expect(await selection()).toEqual([[1], [1]])
  }))

test("CW-12 an exited terminal can finish a failed connection close and publish one deletion", () =>
  inProject(async directory => {
    const { id } = await PtyHost.startPrepared({
      command: { command: process.execPath, args: ["-e", "setInterval(() => {}, 5000)"], cwd: directory, directory, env: process.env },
    })
    if (!id) throw new Error("Missing terminal identity")
    const deleted: string[] = []
    const unsubscribe = Bus.subscribe(Pty.Event.Deleted, event => { deleted.push(event.properties.id) })
    let blocked = true
    PtyHost.preparePtyConnect({ id }).attach({
      send() {},
      close() { if (blocked) throw new Error("connection busy") },
    })
    try {
      await expect(Pty.remove(id)).rejects.toThrow("cleanup failed")
      expect(PtyHost.get(id).status).toBe("exited")
      blocked = false
      expect(await Pty.remove(id)).toBe(true)
      expect(deleted).toEqual([id])
    } finally {
      blocked = false
      unsubscribe()
      if (PtyHost.list().some(item => item.id === id)) await PtyHost.remove({ id })
    }
  }))

test("CW-13 CW-14 configured declaration roots survive the scan cap and diagnostic totals precede clipping", async () => {
  await using root = await tmpdir()
  const workspaceRoot = root.path
  const names = Array.from({ length: 201 }, (_, i) => `unit-${i}.ts`)
  const ambient = ["app.d.ts", "api.d.mts", "env.d.cts"]
  await writeFile(path.join(workspaceRoot, "tsconfig.json"), JSON.stringify({ files: [...names, ...ambient] }))
  await Promise.all(ambient.map((name, index) => writeFile(path.join(workspaceRoot, name), `declare const injected${index}: string`)))
  const errors = Array.from({ length: 507 }, (_, i) => `const bad${i}: number = 'invalid'`).join("\n")
  await Promise.all(names.map((name, i) => writeFile(path.join(workspaceRoot, name),
    i === 0 ? "injected0 + injected1 + injected2" : i === 1 || i === 200 ? errors : "export {}")))
  try {
    // The declaration roots are deliberately listed after the first 200 sources.
    // Inspect only the two consumers to avoid rescanning the entire program per file.
    const result = await LspManager.workspaceProblems({ workspaceRoot, paths: names.slice(0, 2), limit: 2 })
    expect(result.totalErrors).toBe(507)
    expect(result.files[0]).toMatchObject({ path: "unit-1.ts", errors: 507 })
    expect(result.files[0]!.diagnostics).toHaveLength(2)
    const direct = await scripts.workspaceProblems(workspaceRoot, { paths: [path.join(workspaceRoot, names[1]!)] })
    expect(direct.totalErrors).toBe(507)
    expect(direct.files[0]!.diagnostics).toHaveLength(500)
    expect(await LspManager.diagnosticsForEditor({ workspaceRoot, path: "unit-0.ts", content: "injected0 + injected1 + injected2" }))
      .toMatchObject({ server: "ts", diagnostics: [] })
  } finally { await LspManager.disposeWorkspace(workspaceRoot) }
})

test("CW-15 AVERAGE validates a nonempty literal numeric selection with both conditions", () => {
  function plan(value: number | null, where?: unknown) {
    return { profile: "office.spreadsheet@1", filename: "average.xlsx", sheets: [{
      name: "Data", columns: ["Group", "Flag", "Value", "Mean"], rows: [
        ["T*?", 0, value, { formula: { function: "AVERAGE", column: 3, start_row: 2, end_row: 3, where } }],
        ["Test", null, null, null],
      ],
    }] }
  }
  const where = { column: 1, equals: "t*?", and: { column: 2, compare: "=", value: 0 } }
  for (const input of [plan(null), plan(0, { ...where, equals: "Test" }), plan(2, { ...where, and: { ...where.and, value: 1 } })]) {
    const result = AuthorOfficeSpreadsheetInput.safeParse(input)
    expect(result.error?.issues).toContainEqual(expect.objectContaining({
      path: ["sheets", 0, "rows", 0, 3, "formula"], message: "AVERAGE requires at least one matching numeric cell",
    }))
  }
  expect(AuthorOfficeSpreadsheetInput.parse(plan(0, where)).sheets[0]?.rows[0]?.[2]).toBe(0)
})

function firstPacket(socket: WebSocket, hello?: object) {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("Socket handshake timed out")); socket.close() }, 5000)
    socket.onopen = () => { if (hello) socket.send(JSON.stringify(hello)) }
    socket.onmessage = event => {
      clearTimeout(timer)
      resolve(JSON.parse(String(event.data)))
      socket.close()
    }
    socket.onclose = event => {
      clearTimeout(timer)
      reject(new Error("Socket closed during handshake " + event.code))
    }
  })
}

test("CW-07 failed shutdown keeps stream tickets and the extension relay usable before a clean retry", async () => {
  const listener = Server.listenPrepared({ hostname: "127.0.0.1", port: 0, randomPort: true })
  try {
    using _failure = Server.TestHooks.failNextListenerStop(1)
    const result = await listener.stop(true).catch((error: Error) => error)
    expect(result).toBeInstanceOf(Error)
    const response = await fetch(new URL(STREAM_SOCKET_PATH, listener.url), {
      method: "POST", headers: { [STREAM_SOCKET_METHOD_HEADER]: "GET", [STREAM_SOCKET_TARGET_HEADER]: "/global/health" },
    })
    expect(response.status).toBe(200)
    const { ticket } = await response.json() as { ticket: string }
    const base = "ws://127.0.0.1:" + listener.port
    const stream = new WebSocket(base + STREAM_SOCKET_PATH, [STREAM_SOCKET_PROTOCOL, STREAM_SOCKET_TICKET_PREFIX + ticket])
    expect(await firstPacket(stream)).toMatchObject({ type: "response", status: 200 })
    const bundle = new ExtensionBundle(listener.port!)
    const pairing = await bundle.exclusive(() => bundle.pair())
    expect(await firstPacket(new WebSocket(base + EXTENSION_SOCKET), {
      type: "hello", token: pairing.token, paused: false, tabs: [],
      browserName: "Test", extensionVersion: "1.0", userAgent: "test",
    })).toEqual({ type: "ready" })
  } finally {
    await listener.stop(true)
  }
})

async function taskFixture(directory: string) {
  const session = Session.prepareRootNext({ kind: "root", directory, title: "CW task" })
  const taskID = Identifier.ascending("task")
  const projectID = Instance.project.id
  const now = Date.now()
  const packageRevision = {
    scope: "project" as const, projectID, namespace: "test", id: "coherence", version: "1.0.0", packageDigest: "a".repeat(64),
  }
  persistEstablishedTask({
    taskID, projectID, now, rootSession: session, title: "CW task", request: "Observe task",
    productPillar: "work", source: "test", priority: "normal", metadata: {}, packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native", taskID, projectID, rootDirectory: directory,
      packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
    }),
  })
  return { taskID, session, projectID, packageRevision }
}

test("CW-03 terminal membership detects a late descendant and replay retires a deep tree", () =>
  inProject(async directory => {
    const { taskID, session, projectID } = await taskFixture(directory)
    const child = await Session.create({ kind: "assistant", parentID: session.id })
    const grandchild = await Session.create({ kind: "assistant", parentID: child.id })
    const ids = [session.id, child.id, grandchild.id]
    const service = createTaskRetentionService(async () => true)
    settleEstablishedTaskIdle(taskID)
    // An already-authorized creation can commit after cancellation enumerates the tree.
    const prepared = await Session.prepareNext({ kind: "assistant", parentID: grandchild.id, directory })
    const release = Worktree.releaseManagedWorktreeTaskOwners
    using _race = spyOn(Worktree, "releaseManagedWorktreeTaskOwners").mockImplementationOnce(async (...args) => {
      await release(...args)
      const leaf = Session.persistPreparedNext(prepared)
      ids.push(leaf.id)
    })
    await expect(service.deleteTask(taskID, { projectID })).rejects.toBeInstanceOf(SessionDeletionRuntimeNotSettledError)
    expect(ids).toHaveLength(4)
    const task = requireTaskInCurrentProject(taskID)
    Database.immediateTransaction(db => {
      appendTaskDeletedBoundaryInTransaction(db, task)
      appendSessionDeletedBoundaryInTransaction(db, session.id)
    })
    expect(await service.deleteTask(taskID)).toBe(true)
    expect(Database.use(db => ids.filter(id => Session.deletedInTransaction(db, id)))).toEqual(ids)
    expect(await service.deleteTask(taskID)).toBe(true)
  }))

test("CW-09 RPC record keys, bytes, dates and integers survive JSON framing and a real worker", () =>
  inProject(async directory => {
    const business = {
      __rpc_type: "undefined", value: "business", ["__proto__"]: "own", tag: "date",
      entries: [undefined, new Date(15), Buffer.from([0, 255]), 9007199254740993n],
    }
    const wire = JSON.parse(JSON.stringify(await PackageToolCapsuleRpc.encode(business)))
    const decoded = PackageToolCapsuleRpc.decode(wire)
    expect(decoded).toEqual(business)
    expect(Object.hasOwn(decoded as object, "__proto__")).toBe(true)
    const { taskID, session } = await taskFixture(directory)
    const sourcePath = path.join(directory, "tools", "roundtrip.ts")
    await mkdir(path.dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, `import { tool } from "@opencorvus-ai/plugin"
export default tool({ description: "Round trip", args: {}, async execute(_args, context) {
  const business = await context.host.engineArtifacts.publish({ __rpc_type: "undefined", value: "business" })
  context.metadata({ metadata: { business } })
  return "done"
} })`)
    const prepared = await PackageToolBundle.prepare({
      packageID: "coherence", packageRoot: directory, ref: "coherence/shared/roundtrip", owner: "shared", sourcePath,
    })
    const requests: unknown[] = []
    const host = { kind: "task", engineArtifacts: { async publish(value: unknown) { requests.push(value); return business } } }
    const result = await executePackageToolInCapsule({
      prepared, taskID, cwd: directory, args: {}, abort: new AbortController().signal, host: host as unknown as ToolHost,
      context: { agent: "chat", configuration: {}, directory, worktree: directory,
        sessionID: session.id, messageID: Identifier.ascending("message") },
    })
    expect(requests).toEqual([{ __rpc_type: "undefined", value: "business" }])
    expect(result.metadata.business).toEqual(business)
  }))

test("CW-10 worker output limits settle noisy, oversized and diagnostic-only processes", () =>
  inProject(async directory => {
    const { taskID } = await taskFixture(directory)
    async function probe(source: string, inactivityMs = 5000) {
      const handle = await ProcessSupervisor.spawnTaskCommand({ taskID, cwd: directory }, {
        executable: Bun.which("node")!, args: ["-e", 'process.stdin.once("data", () => {' + source + '})'],
        stdin: "pipe", owner: "cw-rpc",
      })
      return runPackageToolRpc({ handle, ref: "coherence/noise", inactivityMs, start: {} })
    }
    await expect(probe('setInterval(() => process.stderr.write("noise"), 20)', 700)).rejects.toThrow("no RPC activity")
    await expect(probe('process.stdout.write("x".repeat(17 * 1024 * 1024))')).rejects.toThrow("RPC frame limit")
    const failure = await probe('process.stderr.write("x".repeat(200000) + "end"); process.stdin.unref()')
      .catch((error: Error) => error)
    if (!(failure instanceof Error)) throw new Error("Expected a missing terminal frame")
    expect(failure.message.endsWith("end")).toBe(true)
    expect(failure.message.length).toBeLessThan(66000)
  }))

test("CW-08 shell evidence distinguishes finite numbers from invalid tokens and surrounding prose", () =>
  inProject(async directory => {
    const { taskID, scope } = await createTask(directory, "Shell observations")
    const execution = createTaskArtifactStoreExecution(scope)
    const stage = await execution.stage({ trees: ["run-evidence"] })
    await writeFile(path.join(stage.treeDirectories["run-evidence"]!, "run.json"), "{}")
    const resource = (await execution.publish(stage, {
      snapshot_kind: "catalog", files: [{ tree: "run-evidence", path: "run.json", media_type: "application/json" }],
    })).artifacts[0]!
    const cases = [" 1e-6 ", "2.5E+3", ".75", "score: 3", "1e", "2e500"]
    const ids = cases.map((token, i) => registerBaselineSpec({
      task_id: taskID, scope: "global", goal_id: null, description: "Observe stdout", unit: "count",
      direction: "higher_better", target: 1, floor: 0, weight: 1, observation_class: "quality",
      evaluator_kind: "shell", name: "stdout-" + i,
      evaluator_config: {
        scorer_revision: "d".repeat(64), workspace_digest: "d".repeat(64),
        executable: Bun.which("node")!, args: ["-e", "console.log(" + JSON.stringify(token) + ")"],
        parse: "stdout_number", inactivity_timeout_ms: 10000,
      },
    }).id)
    const outcome = await executeMetrics({ task_id: taskID, iteration: 0, selected_evidence_locators: [] }, {
      subject: {
        identity: { resource, trial_task_id: taskID, canonical_sha256: "f".repeat(64),
          result: { kind: "terminal_git", commit: "1".repeat(40), tree: "2".repeat(40) } },
        workspace: async () => ({ status: "available", directory }),
      },
      taskArtifacts: execution,
      evidenceReader: { read: read => readTaskArtifact({
        authority: { projectID: Instance.project.id, projectDirectory: directory, taskID }, read,
      }) },
    })
    expect(ids.slice(0, 3).map(id => outcome.results.find(row => row.metric_spec_id === id)?.raw_value))
      .toEqual([1e-6, 2500, 0.75])
    expect(ids.slice(3).map(id => outcome.unavailable.find(row => row.spec_id === id)?.reason_code))
      .toEqual(["parse_failed", "parse_failed", "parse_failed"])
  }))

test("CW-13 external language server severity counts include the tail beyond 500 results", async () => {
  await using root = await tmpdir()
  const workspaceRoot = root.path
  await writeFile(path.join(workspaceRoot, "probe.cw"), "input")
  const peer = String.raw`
let input = Buffer.alloc(0)
function send(data) {
  const body = JSON.stringify({jsonrpc:"2.0", ...data})
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body)
}
process.stdin.on("data", chunk => {
  input = Buffer.concat([input, chunk])
  while (true) {
    const start = input.indexOf("\r\n\r\n")
    if (start < 0) return
    const end = start + 4 + Number(/Content-Length: (\d+)/i.exec(input.subarray(0,start).toString())[1])
    if (input.length < end) return
    const {id, method, params} = JSON.parse(input.subarray(start+4,end))
    input = input.subarray(end)
    if (method === "exit") process.exit(0)
    if (id !== undefined) send({id, result: method === "initialize" ? {capabilities:{textDocumentSync:1}} : null})
    if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
      const location = {line:0,character:0}
      const diagnostics = Array.from({length:509}, (_, i) => ({
        message: "issue " + i, severity: i < 502 ? 1 : 2, range:{start:location,end:location}
      }))
      const {uri, version} = params.textDocument
      send({method:"textDocument/publishDiagnostics", params:{uri,version,diagnostics}})
    }
  }
})`
  const config = { diagnostics_timeout_ms: 5000, servers: {
    cw: { command: [Bun.which("node")!, "-e", peer], extensions: [".cw"] },
  } }
  try {
    const result = await LspManager.workspaceProblems({ workspaceRoot, paths: ["probe.cw"], config, limit: 3 })
    expect(result).toMatchObject({ totalErrors: 502, totalWarnings: 7,
      files: [{ path: "probe.cw", errors: 502, warnings: 7 }] })
    expect(result.files[0]?.diagnostics).toHaveLength(3)
  } finally { await LspManager.disposeWorkspace(workspaceRoot) }
})
