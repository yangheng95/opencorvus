import { afterEach, expect, spyOn, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { AssistantMessage, StepFinishPart } from "@opencorvus-ai/sdk"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Server } from "@/server/server"
import { withTimeout } from "@/util/await-with-timeout"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { Question } from "@/question"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionControl } from "@/session/control"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionEventLog } from "@/session/event-log"
import { summarizeSettledTurnUsage } from "@/session/turn-usage"
import { Database, eq } from "@/storage/db"
import { collectLLMText, DefaultLLMActivityPolicy, NonReplayableLLMActivityPolicy, withLLMActivity, type LLMActivityEvent } from "@/llm/activity"
import { RsiConversation } from "@/rsi/conversation"
import { RsiConversationMessageTable as Turns } from "@/rsi/rsi.sql"
import { deterministicAntiOverfittingCheck, RsiEvolutionEngine } from "@/rsi/evolution-engine"
import { progress } from "@/cli/output/progress"
import { LspManager } from "@/lsp/manager"
import { SearchCodeTool } from "@/tool/grep"
import { replaceEditSpan } from "@/util/replace-exact"
import { ProviderAuth } from "@/provider/auth"
import { ProviderOAuthFlowStore } from "@/provider/oauth-flow-store"
import { BrowserTabs } from "@/browser-use/execution"
import type { ManagedSession, ManagedTab } from "@/browser-use/worker-entry.model"
import { sessionsById } from "@/browser-use/worker-entry.registry"
import { closeSession, retireTab } from "@/browser-use/worker-entry.tabs"
import { readTaskArtifact } from "@/artifact-catalog"
import { createTaskArtifactStoreExecution } from "@/task-artifact/store"
import { registerBaselineSpec } from "@/metrics/store"
import { executeMetrics } from "@/metrics/executor"
import * as taskSpawn from "@/shell/process-supervisor/task-spawn"
import { toolOutcomePartIdentity } from "@/session/tool-outcome-facts"
import { createTask } from "./fixture/conversation-artifact"
import { conversationAuthority } from "./fixture/conversation-authority"
import { serveModel, streamingModelMetadata } from "./fixture/streaming-language"
import { writeControlledProject } from "./fixture/controlled-streaming-provider"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase, 30_000)

async function inProject(run: (directory: string) => Promise<void>) {
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  await Instance.provide({ directory: project.path, fn: () => run(project.path) })
}

const model = { providerID: "test-provider", modelID: "test-model" }
const context = { sessionID: "decision", provider: model.providerID, model: model.modelID }

function userTurn(sessionID: string) {
  const id = Identifier.ascending("message")
  return Session.persistMessage({
    info: { id, sessionID, role: "user", author: "user", agent: "coding", model, time: { created: Date.now() } },
    parts: [{ id: Identifier.ascending("part"), type: "text", messageID: id, sessionID, text: "Summarize these notes" }],
  }).then(() => id)
}

test("DA-01 archived sessions admit exact control replay and settlement, then new work after restoration", () =>
  inProject(async directory => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Archive guard" })
    const source = await userTurn(sessionID)
    const port = SessionHarnessDriver.open(sessionID)
    const request = {
      id: Identifier.ascending("session_control"), sessionID, kind: "manual_summarize" as const,
      payload: { source_user_message_id: source },
    }
    const pending = SessionControl.create(request)
    await Session.setArchived({ sessionID, time: Date.now() })
    expect(SessionControl.create(request)).toEqual(pending)
    expect(SessionControl.consume({ id: pending.id, sessionID })).toMatchObject({ status: "consumed" })
    expect(SessionControl.create(request)).toMatchObject({ status: "consumed" })
    for (const auto of [true, false]) {
      const kind = auto ? "compaction_request" : "manual_summarize"
      const id = Identifier.ascending("session_control")
      const error = { name: "SessionInboxEditUnsupportedError", data: { sessionID, itemID: id } }
      await expect(port.submit({ type: "compact", auto, wait: false, submissionID: id })).rejects.toMatchObject(error)
      await expect(Promise.try(() => SessionControl.create({ ...request, id, kind }))).rejects.toMatchObject(error)
      expect(SessionControl.create({ ...request, id, kind, status: "consumed" })).toMatchObject({ id, kind, status: "consumed" })
    }
    const response = await runOutsideInstanceContext(() => Server.App().request(`/session/${sessionID}/summarize`, {
      method: "POST", headers: { "x-opencorvus-directory": directory, "content-type": "application/json" },
      body: JSON.stringify(model),
    }))
    expect([response.status, await response.json()]).toMatchObject([400, {
      success: false, data: { message: `Session ${sessionID} is archived and cannot execute turns until restored` },
    }])
    await Session.setArchived({ sessionID, time: null })
    for (const auto of [true, false]) {
      const receipt = await port.submit({ type: "compact", auto, wait: false })
      expect(SessionControl.get(String(receipt.detail?.controlID))).toMatchObject({
        sessionID, status: "pending", kind: auto ? "compaction_request" : "manual_summarize",
        payload: { source_user_message_id: source },
      })
    }
  }), 90_000)

for (const mode of ["manual", "automatic"] as const) {
  test(`DA-02 ${mode} committed answers survive a failed subscriber and replay the same occurrence`, () =>
    inProject(async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: mode })
      const asked = Promise.withResolvers<Question.Request>()
      const delivered = Promise.withResolvers<string>()
      const attempts: string[] = []
      const stopAsked = Bus.subscribe(Question.Event.Asked, ({ properties }) => asked.resolve(properties))
      const stopReply = Bus.subscribe(Question.Event.Replied, (event) => {
        attempts.push(event.occurrenceID)
        if (attempts.length === 1) throw new Error("subscriber temporarily unavailable")
        delivered.resolve(event.occurrenceID)
      }, { durableID: "da-answer-" + mode, effect: "idempotent_by_occurrence" })
      try {
        const answers = [["Continue"]]
        const waiter = Question.ask({
          sessionID, questions: [{ header: "Choice", question: "Proceed?", options: [{ value: "Continue", label: "Continue", description: "Go ahead" }] }],
          ...(mode === "automatic" ? { automatic: { timeoutMs: 1000, answers } } : { expireOnDeadline: false }),
        })
        void waiter.catch(asked.reject)
        const request = await asked.promise
        if (mode === "manual") await expect(Question.reply({ requestID: request.id, answers })).rejects.toThrow()
        expect(await waiter).toEqual(answers)
        await Question.restore(request)
        const facts = Question.publicationFacts({ projectID: Instance.project.id, sessionID, requestID: request.id })
        expect(facts.terminal).toMatchObject({ type: "question.replied", properties: { answers, requestID: request.id } })
        expect(await delivered.promise).toBe(attempts[0]!)
        expect(attempts).toHaveLength(2)
      } finally {
        stopAsked()
        stopReply()
      }
    }), 30_000)
}

test("DA-03 each observed participant persists its one failed output prefix and transport cause", async () => {
  const correlationID = crypto.randomUUID()
  const conversation = { correlationID, operationID: crypto.randomUUID(), scopeKey: "global" }
  const participants = ["proposer", "critic", "curator", "crystallizer"] as const
  for (const participant of participants) {
    const cause = new Error("The socket connection was closed unexpectedly")
    const decision = RsiConversation.observeDecision(conversation, participant, { ...model, id: model.modelID }, observer =>
      collectLLMText({
        ...observer, context, external: new AbortController().signal, policy: NonReplayableLLMActivityPolicy,
        start: (run) => ({
          stream: (async function* () {
            yield { type: "text-delta", text: run.attempt === 0 ? "PARTIAL" : "FINAL" }
            throw cause
          })(),
        }),
      }),
    )
    await expect(decision).rejects.toMatchObject({ cause, attempts: 0 })
  }
  const rows = Database.use(db => db.select().from(Turns).where(eq(Turns.correlation_id, correlationID)).orderBy(Turns.seq).all())
  expect(rows.map(({ participant, status, content }) => ({ participant, status, content })))
    .toEqual(participants.map(participant => ({ participant, status: "error", content: "PARTIAL" })))
})

test("DA-04 and DA-07 full historical bundles bind each event to the exact entity and enforce contiguous order", () =>
  inProject(async (directory) => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Source" })
    const parentID = await userTurn(sessionID)
    const created = Date.now()
    const assistant = (agent: string) => Message.Assistant.parse({
      ...model, id: Identifier.ascending("message"), sessionID, role: "assistant", parentID, agent, author: agent,
      time: { created }, cost: 0, path: { cwd: directory, root: directory },
      tokens: { total: 5, input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const reply = assistant("coding")
    await Session.updateMessage(reply)
    const tool = { id: Identifier.ascending("part"), sessionID, messageID: reply.id, type: "tool" as const, tool: "read", callID: "call_read" }
    const input = { filePath: "notes.txt" }
    await Session.updatePart({ ...tool, state: { status: "running", input, time: { start: created } } })
    await Session.persistCompletedToolResult({ tool: {
      ...tool, state: { status: "completed", input, output: "notes", title: "read", metadata: {}, time: { start: created, end: created + 1 } },
    } })
    const info = Message.Assistant.parse({
      ...assistant("compaction"), finish: "stop", summary: true, time: { created: created + 2, completed: created + 3 },
    })
    const textID = Identifier.ascending("part")
    await Session.persistMessage({ info, parts: [{ type: "text", id: textID, sessionID, messageID: info.id, text: "Summary" }] })
    await Session.publishCompactionCheckpoint({
      info, part: { id: Identifier.ascending("part"), type: "compaction", messageID: info.id, sessionID, auto: true, anchor_id: parentID },
    })
    const lines = SessionEventLog.parseJsonl(await SessionEventLog.exportJsonl(sessionID))
    const bundle = lines[0]!.payload._rollout_hydration as { version: number; event_count?: number }
    expect(bundle).toMatchObject({ version: 4, event_count: lines.length })
    delete bundle.event_count
    const { id: target } = await Session.create({ kind: "assistant", title: "Rebound" })
    const encode = (events: typeof lines) => events.map(line => JSON.stringify(line)).join("\n")
    const damaged = async (position: number, mutate: (line: typeof lines[number], copy: typeof lines) => void) => {
      const copy = structuredClone(lines)
      mutate(copy[position]!, copy)
      await expect(SessionEventLog.importJsonl(target, encode(copy))).rejects.toMatchObject({
        name: "SessionRolloutImportError", data: { code: "invalid_bundle", message: expect.stringContaining("event " + (position + 1)) },
      })
    }
    const checkpoint = lines.findIndex(x => x.kind === "compaction_checkpoint")
    const call = lines.findIndex(x => x.kind === "tool_call")
    const result = lines.findIndex(x => x.kind === "tool_result")
    const turn = lines.findIndex(x => x.kind === "assistant_turn")
    await damaged(1, (_, copy) => { for (const event of copy.slice(1)) event.seq++ })
    await damaged(checkpoint, line => { line.ref_id = "missing" })
    await damaged(checkpoint, line => { line.payload.part_id = textID })
    await damaged(checkpoint, line => { line.payload.message_id = reply.id })
    await damaged(checkpoint, line => { line.payload.anchor_id = info.id })
    await damaged(turn, line => { line.payload.parent_id = reply.id })
    await damaged(turn, line => { line.ref_id = line.payload.message_id = parentID })
    await damaged(call, line => { line.ref_id = line.payload.part_id = textID })
    await damaged(call, line => { line.payload.call_id = "different" })
    await damaged(result, line => { line.payload.message_id = info.id })
    await damaged(result, line => { line.payload.outcome_id = tool.id })
    const duplicate = structuredClone(lines[result]!)
    duplicate.seq = lines.at(-1)!.seq + 1
    lines.push(duplicate)
    await damaged(lines.length - 1, line => { line.payload.title = "conflict" })
    lines.pop()
    const imported = await SessionEventLog.importJsonl(target, encode(lines))
    const messages = await Session.messages({ sessionID: target })
    const marker = messages.flatMap(x => x.parts).find(x => x.type === "compaction")!
    const request = messages.flatMap(x => x.parts).find(x => x.type === "tool")!
    expect(imported[checkpoint]).toMatchObject({ ref_id: marker.id, payload: {
      message_id: marker.messageID, part_id: marker.id, anchor_id: messages[0]!.info.id,
    } })
    expect(imported[result]).toMatchObject({ ref_id: request.id, payload: {
      message_id: request.messageID, part_id: request.id, outcome_id: toolOutcomePartIdentity(request.id), outcome: "completed",
    } })
  }), 30_000)

test("DA-05 an active shell metric observes evaluation cancellation and settles its process", () =>
  inProject(async directory => {
    const { taskID, scope } = await createTask(directory, "Cancellable metric")
    const taskArtifacts = createTaskArtifactStoreExecution(scope)
    const stage = await taskArtifacts.stage({ trees: ["run-evidence"] })
    await writeFile(path.join(stage.treeDirectories["run-evidence"]!, "subject.json"), "{}")
    const resource = (await taskArtifacts.publish(stage, {
      snapshot_kind: "catalog", files: [{ tree: "run-evidence", path: "subject.json", media_type: "application/json" }],
    })).artifacts[0]!
    registerBaselineSpec({
      task_id: taskID, scope: "global", goal_id: null, name: "progress", description: "Shell progress", unit: "count",
      direction: "higher_better", target: 1, floor: 0, weight: 1, observation_class: "quality", evaluator_kind: "shell",
      evaluator_config: {
        executable: Bun.which("node")!, parse: "stdout_number", inactivity_timeout_ms: 5000,
        scorer_revision: "d".repeat(64), workspace_digest: "d".repeat(64),
        args: ["-e", 'setInterval(() => console.log(1), 30); setTimeout(() => process.exit(0), 8000); require("node:fs").writeFileSync("ready", String(process.pid))'],
      },
    })
    const observed = spyOn(taskSpawn, "spawnTaskCommand")
    const stop = new AbortController()
    const reason = new Error("Evaluation cancelled by owner")
    try {
      const evaluation = executeMetrics({ task_id: taskID, iteration: 0, selected_evidence_locators: [] }, {
        signal: stop.signal, taskArtifacts,
        subject: {
          identity: { resource, trial_task_id: taskID, canonical_sha256: "f".repeat(64),
            result: { kind: "terminal_git", commit: "1".repeat(40), tree: "2".repeat(40) } },
          workspace: async () => ({ status: "available", directory }),
        },
        evidenceReader: { read: read => readTaskArtifact({
          authority: { projectID: Instance.project.id, projectDirectory: directory, taskID }, read,
        }) },
      })
      const result = evaluation.catch((error: unknown) => error)
      const ready = path.join(directory, "ready")
      for (let attempt = 0; attempt < 300 && !(await Bun.file(ready).exists()); attempt++) {
        await Bun.sleep(20)
      }
      const pid = Number(await readFile(ready, "utf8"))
      const spawn = observed.mock.results[0]!
      if (spawn.type !== "return") throw new Error("Expected a supervised process")
      const handle = await spawn.value
      expect(handle.pid).toBe(pid)
      stop.abort(reason)
      expect(await withTimeout(result, 5000, "cancel continuously writing shell scorer")).toBe(reason)
      const exitCode = await handle.exited
      expect(Number.isInteger(exitCode)).toBe(true)
      await handle.settled
      const fact = await handle.terminalFact
      if (fact.signal) expect(fact.signal).toMatch(/^SIG/)
      else expect(fact.exitCode).toBe(exitCode)
    } finally {
      stop.abort(reason)
      observed.mockRestore()
      await taskArtifacts.close()
    }
  }), 30_000)

test("DA-06 a hard deadline emits one terminal while an outstanding retry cleanup keeps its physical owner", async () => {
  const release = Promise.withResolvers<void>()
  const retired = Promise.withResolvers<string>()
  const events: LLMActivityEvent[] = []
  const activity = withLLMActivity(
    context, { ...DefaultLLMActivityPolicy, totalMs: 120 }, new AbortController().signal,
    async () => { throw new Error("The socket connection was closed unexpectedly") },
    event => events.push(event),
    { beforeRetry: async ({ signal }) => {
      await release.promise
      retired.resolve(signal.reason._activity_cause)
    } },
  )
  try {
    await expect(activity).rejects.toMatchObject({ cls: "total_timeout", attempts: 0 })
    expect(events.filter(event => event.type === "terminal")).toMatchObject([
      { outcome: "failed", cls: "total_timeout", attempts: 1 },
    ])
  } finally {
    release.resolve()
  }
  expect(await retired.promise).toBe("total_timeout")
})

test("DA-08 partial and complete live steps project the same final turn accounting", () => {
  const messages = [10, 20].map((total, index) => ({
    info: { ...model, id: "a" + index, role: "assistant", parentID: "input" },
    parts: [{ type: "step-finish" as const, id: "s" + index, cost: total / 100,
      tokens: { total, input: total - 3, output: 3, reasoning: 0, cache: { read: 0, write: 0 } } }],
  }))
  const settled = summarizeSettledTurnUsage(messages, "input")
  expect(settled.tokens.total).toBe(30)
  for (const stream of [messages.slice(1), messages]) {
    const display = progress("usage", { quiet: true })
    for (const { parts } of stream) display.emit({ type: "step_finish", part: parts[0] as StepFinishPart })
    const summary = display.finish(messages[1]!.info as AssistantMessage, settled)
    expect(summary).toMatchObject({ stepCount: 2, usage: { input: 24, output: 6 } })
    expect(summary.costUSD).toBeCloseTo(0.3)
  }
})

test("DA-09 discovery preserves an explicit icon and its update timestamp across a stale scan", () =>
  inProject(async directory => {
    const original = Instance.project
    await writeFile(path.join(directory, "favicon.svg"), "<svg/>")
    const discovering = Project.discover(original)
    const url = "https://example.test/intentional.svg"
    const updated = await Project.update({ projectID: original.id, icon: { url } })
    await discovering
    const row = Database.use(db => db.select().from(ProjectTable).where(eq(ProjectTable.id, original.id)).get())
    expect(row).toMatchObject({ icon_url: url, time_updated: updated.time.updated })
    expect(Project.get(original.id)).toMatchObject({ icon: { url }, time: { updated: updated.time.updated } })
    const cleared = await Project.update({ projectID: original.id, icon: { url: "", color: "blue" } })
    await Project.discover(cleared)
    expect(Project.get(original.id)?.icon?.url).toMatch(/^data:image\/svg\+xml;base64,/)
  }), 30_000)

test("DA-10 tool and editor expose selected server failure while embedded queries resolve real TypeScript", async () => {
  await using dir = await memoryDirectory()
  const filePath = path.join(dir.path, "example.ts")
  await writeFile(filePath, "const answer = 42\nconsole.log(answer)\n")
  const config = { servers: { selected: { command: [process.execPath, "-e", "process.exit(4)"], extensions: [".ts"] } } }
  const position = { workspaceRoot: dir.path, line: 2, character: 14 }
  try {
    await expect(LspManager.queryCodeIntelligence({ ...position, config, action: "hover", filePath })).rejects.toThrow("selected")
    await expect(LspManager.hoverForEditor({ ...position, config, path: "example.ts" })).rejects.toThrow("selected")
    const embedded = { servers: { typescript: { command: [path.join(dir.path, "uninstalled")], extensions: [".ts"] } } }
    for (const action of ["diagnostics", "hover", "definition"] as const) {
      const response = await LspManager.queryCodeIntelligence({ ...position, action, filePath, config: embedded })
      expect(response.serverID).toBe("ts")
      if (action === "hover") expect(response.result).toMatchObject({ contents: { value: expect.stringContaining("answer") } })
      if (action === "definition") expect(response.result).toMatchObject([{ range: { start: { line: 0 } } }])
      if (action === "diagnostics") expect(response.result).toMatchObject({ file: filePath, uri: LspManager.filePathToUri(filePath) })
    }
  } finally {
    await LspManager.disposeWorkspace(dir.path)
  }
}, 30_000)

test("DA-11 native anchored search keeps counts, context and page positions for four physical newline formats", () =>
  inProject(async directory => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Newlines" })
    const tool = await SearchCodeTool.init()
    const ctx = {
      sessionID, messageID: Identifier.ascending("message"), agent: "coding", abort: new AbortController().signal,
      callID: "search", extra: {}, messages: [], metadata: () => {}, executionAuthority: await conversationAuthority(sessionID),
    } as never
    for (const [index, data] of ["A\nB\nC\nB\nD", "A\r\nB\r\nC\r\nB\r\nD", "A\rB\rC\rB\rD", "A\rB\r\nC\nB\rD"].entries()) {
      const file = path.join(directory, "lines-" + index + ".txt")
      await writeFile(file, data)
      const query = { pattern: "^B$", path: file }
      const counts = await tool.execute({ ...query, output_mode: "count" }, ctx)
      expect(counts.metadata).toMatchObject({ matches: 2, files: 1 })
      const page = await tool.execute({ ...query, context_lines: 1, limit: 1, offset: 1 }, ctx)
      expect(page.metadata).toMatchObject({ matches: 2, offset: 1, hasMore: false })
      expect(page.output).toContain("Line 3: C")
      expect(page.output).toContain("Line 4: B")
      expect(page.output).toContain("Line 5: D")
    }
  }), 30_000)

test("DA-12 dense spans use each local terminator including the unterminated tail", () => {
  const dense = "x".repeat(30_000)
  expect(replaceEditSpan(dense, "x", "y\nz", "\r\n", true)).toBe("y\r\nz".repeat(dense.length))
  expect(replaceEditSpan("xx\rx\r\nx\nx", "x", "a\nb", "\r", true))
    .toBe("a\rba\rb\ra\r\nb\r\na\nb\na\nb")
})

test("DA-13 only a confirmed pending owner publishes an executor and an expired owner disposes its plugin", async () => {
  const providerID = "da-test-" + crypto.randomUUID()
  const input = { providerID, method: 0, scope: "global" as const }
  const attempts: Array<{ id: string; ownerID: string }> = []
  let disposals = 0
  using hooks = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([{
    auth: { provider: providerID, methods: [{
      type: "oauth", label: "Local flow",
      authorize: async () => ({
        url: "https://example.test/local", instructions: "Local authorization", method: "code" as const,
        callback: async () => ({ type: "failed" as const }),
        dispose: async () => { disposals++ },
      }),
    }] },
  }])
  const previous = ProviderOAuthFlowStore.TestHooks.beforeRenewPending
  try {
    ProviderOAuthFlowStore.TestHooks.beforeRenewPending = async flow => {
      attempts.push(flow)
      if (attempts.length === 1) throw new Error("Transient renewal observation")
    }
    const authorization = await ProviderAuth.authorize(input)
    const flow = await ProviderOAuthFlowStore.get(authorization.flowID)
    expect(flow).toMatchObject({ state: "pending", exchangeOwnerID: attempts[0]!.ownerID })
    expect(attempts).toEqual([attempts[0]!, { id: authorization.flowID, ownerID: attempts[0]!.ownerID }])
    expect(await ProviderAuth.cancel({ ...input, flowID: authorization.flowID })).toEqual({ ok: true })
    let expiredID = ""
    ProviderOAuthFlowStore.TestHooks.beforeRenewPending = async ({ id }) => {
      expiredID = id
      await ProviderOAuthFlowStore.TestHooks.expirePending(id)
      throw new Error("Observation failed after expiry")
    }
    await expect(ProviderAuth.authorize(input)).rejects.toThrow("lost its executor owner")
    expect(await ProviderOAuthFlowStore.get(expiredID)).toMatchObject({
      state: "failed", error: "Provider OAuth executor owner expired before callback",
    })
    expect(disposals).toBe(2)
  } finally {
    ProviderOAuthFlowStore.TestHooks.beforeRenewPending = previous
  }
})

test("DA-14 session close joins a detached crash release and retries it before transport disposal", async () => {
  const sessionId = crypto.randomUUID()
  const order: string[] = []
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const tabs = new BrowserTabs<ManagedTab>(() => {})
  const tab = (tabId: string, close: () => Promise<void>) => ({
    sessionId, tabId, ownsPage: true, listeners: [], navigation: 0, page: { isClosed: () => false, close },
  }) as unknown as ManagedTab
  let attempts = 0
  const crashed = tab("crashed", async () => {
    order.push("crash-" + ++attempts)
    if (attempts === 1) {
      started.resolve()
      await release.promise
    }
  })
  tabs.add(crashed)
  tabs.add(tab("live", async () => { order.push("live") }))
  const session = {
    sessionId, tabs, ownerKey: "da-owner", browser: { isConnected: () => true },
    ownsBrowser: false, ownsContext: false, disposeTransport: async () => { order.push("transport") },
  } as unknown as ManagedSession
  sessionsById.set(sessionId, session)
  try {
    retireTab(session, crashed, "renderer_crashed")
    await started.promise
    expect([...session.pendingRetirements!.keys()]).toEqual([crashed])
    const closed = closeSession(session, "owner_disposed")
    release.reject(new Error("Injected failed tab release"))
    await closed
    expect(order).toEqual(["crash-1", "crash-2", "live", "transport"])
    expect(session.pendingRetirements?.size).toBe(0)
  } finally {
    sessionsById.delete(sessionId)
  }
})

test("DA-15 only actual protected revisions preempt the independent streaming critic", async () => {
  const id = crypto.randomUUID()
  const check = (content: string) => deterministicAntiOverfittingCheck({
    capsuleRevisionIDs: [id], changedEntries: [["glossary.md", content]],
  })
  expect(check("See evaluation " + id)).toEqual({
    verdict: "rejected", notes: "Rejected overfitting artifact in glossary.md: references literal evaluation capsule identifiers",
  })

  await using project = await memoryDirectory()
  const { providerID, id: modelID } = streamingModelMetadata
  await writeControlledProject(project.path, { providerID, modelID }, "http://127.0.0.1:9/v1")
  const decision = { verdict: "inconclusive", notes: "Need independent evidence for the glossary revision." } as const
  using provider = await serveModel(streamingModelMetadata, () => JSON.stringify(decision))
  await Instance.provide({ directory: project.path, fn: async () => {
    const content = "Document cap_temperature and fake_benchmark_answer. Other revision " + crypto.randomUUID()
    const correlationID = crypto.randomUUID()
    const projectID = Instance.project.id
    const review = check(content) ?? await RsiEvolutionEngine.streamIndependentCritic({
      scope: "project", projectID, regression: true, unifiedDiff: content, aggregate: {},
      criticPrompt: "Review the supplied glossary change.",
      conversation: { correlationID, operationID: crypto.randomUUID(), scopeKey: "project:" + projectID },
      proposal: { action: "propose", title: "Glossary terms", hypothesis: "Documenting terminology improves clarity.",
        tier: 1, edits: [{ path: "glossary.md", content }] },
    })
    expect(review).toEqual(decision)
    expect(Database.use(db => db.select().from(Turns).where(eq(Turns.correlation_id, correlationID)).all()))
      .toMatchObject([{ participant: "critic", status: "completed", content: JSON.stringify(decision) }])
  } })
}, 30_000)
