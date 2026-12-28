import "@/application/composition"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { ControlMessage } from "@/control/message"
import { PanelMessageStreamEvent } from "@/control/message-schema"
import { inspectGoalFrontier } from "@/continuous-goal/admission"
import { reconcileContinuousGoal } from "@/continuous-goal/controller"
import { appendMissionExecutionClosureInTransaction } from "@/mission/execution-closure-transactions"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { ensureMissionSession } from "@/mission/session"
import { goalContinuationIdentity, requestGoalContinuation, createContinuousGoal, goalOwnerForAgent, goalScope } from "@/continuous-goal/store"
import { Ownership } from "@/engine/ownership"
import { Identifier } from "@/id/id"
import { owningProjectState } from "@/mcp/instance-state"
import { disconnect } from "@/mcp/project-connections"
import { discoveredTools, status } from "@/mcp/project-catalog"
import { resources, prompts } from "@/mcp/resources-prompts"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Question } from "@/question"
import { persistGenomePin } from "@/rsi/session-pin"
import { Server } from "@/server/server"
import { sseCompletion } from "@/server/sse"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { withExternalMutationTransaction } from "@/session/message-mutations"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt/execution"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { retainedCleanup } from "@/session/prompt/owner-settlement"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionEventTable } from "@/session/session.sql"
import { SkillManager } from "@/skill/manager"
import { setReplacementCutHook } from "@/skill/publication-recovery"
import { SkillReplacementPublication } from "@/skill/replacement-publication"
import { Database, eq } from "@/storage/db"
import { completedReadResult, resultRecoveryModel } from "./fixture/completed-read-result"
import { configurePermissionProject, startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase, scopedDirectory } from "./fixture/memory"
import { conforms, documentFor, operation, request } from "./fixture/openapi"
import { holdPromptOwner } from "./fixture/session-prompt-owner"
import { snapshotSkillConfig } from "./fixture/skill-config"

afterEach(resetMemoryDatabase, 60_000)

async function projectFixture() {
  const directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  return directory
}

const model = { providerID: resultRecoveryModel.providerID, modelID: resultRecoveryModel.id }
async function waitFor(check: () => boolean, label: string) {
  const end = Date.now() + 35_000
  while (!check()) {
    if (Date.now() >= end) throw new Error(`Timed out waiting for ${label}`)
    await Bun.sleep(20)
  }
}

test("DI-01 permission recovery releases the physical turn and orders both accepted replies", async () => {
  await using project = await projectFixture()
  await using outside = await memoryDirectory()
  const filePath = path.join(outside.path, "receipt.txt")
  await fs.writeFile(filePath, "first receipt")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Permission handoff" })
      const sessionID = session.id
      let permission: PermissionAuthority.Request | undefined
      const first = await completedReadResult({ mode: "ask", session, filePath, approve: async pending => {
        permission = pending
        const queued = SessionInbox.enqueue({ sessionID, agent: "coding", model, requestID: "later",
          parts: [{ type: "text", text: "Report the follow-up." }] }, { wakeup: true })
        await expect(SessionPrompt.loop({ sessionID })).rejects.toMatchObject({ name: "SessionPromptLoopFinishedError" })
        await SessionPrompt.waitForFinish(sessionID)
        expect(SessionInbox.view(sessionID)).toMatchObject({ revision: queued.view.revision, nextTurn: [{ id: queued.item.id }] })
        expect((await PermissionAuthority.list()).map(item => item.id)).toContain(pending.id)
        await PermissionAuthority.reply({ requestID: pending.id, decision: "allow_once", actorID: "operator" })
      } })
      await first.processor.completeRecoveredToolPart({ toolCallID: first.callID, toolInput: first.args, output: first.result })
      expect(await SessionLoop.resumePermissionContinuation(permission!, { backgroundLoop: true })).toBe("resumed")
      await waitFor(() => provider.promptRequests().length >= 2, "ordered follow-up")
      await waitFor(() => SessionPromptState.localPromptOccupancy(sessionID).status === "idle_standby", "standby")
      const rows = await Session.messages({ sessionID })
      const users = rows.filter(row => row.info.role === "user")
      expect(users).toHaveLength(2)
      expect(rows.flatMap(({ info }) => info.role === "assistant" && info.finish === "stop" && info.time.completed
        ? [info.parentID] : [])).toEqual(users.map(row => row.info.id))
      await SessionPromptState.retireIdleStandbyPrompts([sessionID])
    } })
  } finally { await provider.server.stop(true) }
})

test("DI-02 a later manual summary owns its checkpoint after an ownerless interrupt", async () => {
  await using project = await projectFixture()
  const controls = { autoRelease: true, promptDeltas: [{ content: "Completed transaction details. ".repeat(500) }] }
  const provider = startControlledStreamingProvider(controls)
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Summaries" })
      await SessionPrompt.prompt({ sessionID, author: "user", agent: "coding", model,
        parts: [{ type: "text", text: "Review and archive this transaction receipt. ".repeat(500) }] })
      await SessionPromptState.retireIdleStandbyPrompts([sessionID])
      controls.promptDeltas = [{ content: "Transactions archived." }]
      const source = await SessionPrompt.prompt({ sessionID, author: "user", agent: "coding", model, noReply: true,
        parts: [{ type: "text", text: "Keep the current receipts and their dates. ".repeat(500) }] })
      const manual = () => SessionControl.create({ sessionID, kind: "manual_summarize",
        payload: { source_user_message_id: source.info.id, model } })
      const original = manual()
      const stop = SessionHarnessDriver.open(sessionID).submit({ type: "interrupt", reason: "Stop the first summary" })
      const successor = manual()
      await stop
      expect(SessionControl.get(original.id)).toMatchObject({ status: "failed",
        payload: { error_name: "CompactionCancelledError", error_data: { controlID: original.id } } })
      expect(SessionControl.get(successor.id)?.status).toBe("pending")
      const summary = await SessionPrompt.loop({ sessionID, result_mode: "summary",
        summary_source_message_id: source.info.id, summary_control_id: successor.id })
      expect(summary.info).toMatchObject({ summary: true, parentID: source.info.id })
      expect(SessionControl.get(successor.id)).toMatchObject({ status: "consumed",
        payload: { result_summary_message_id: summary.info.id } })
    } })
  } finally { await provider.server.stop(true) }
})

async function runPeer(directory: string, body: string): Promise<unknown> {
  const script = `
    import "./src/application/composition"
    import { Instance } from "./src/project/instance"
    import { ControlMessage } from "./src/control/message"
    import { SessionPromptOwner } from "./src/session/prompt/owner"
    import { Database } from "./src/storage/db"
    import { declareNativeTaskProcessDeployment } from "./src/runtime/task-process-deployment"
    declareNativeTaskProcessDeployment()
    const value = await Instance.provide({ directory: ${JSON.stringify(directory)}, fn: async () => {
      ${body}
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(15000)
    Database.close()
    console.log(JSON.stringify(value))
  `
  const home = process.env.OPENCORVUS_HOME
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!home || !root || !path.resolve(home).startsWith(path.resolve(root) + path.sep)) {
    throw new Error("Expected a shared isolated test runtime")
  }
  const peer = Bun.spawn([process.execPath, "--config=" + path.join(import.meta.dir, "empty-bunfig.toml"), "-e", script], {
    cwd: path.dirname(import.meta.dir), env: { ...process.env, OPENCORVUS_HOME: home, OPENCORVUS_PROJECT_DIR: directory },
    stdout: "pipe", stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([
    peer.exited, new Response(peer.stdout).text(), new Response(peer.stderr).text(),
  ])
  if (code !== 0) throw new Error(stderr)
  return JSON.parse(stdout.trim().split("\n").at(-1)!)
}

test("DI-03 a mutation retires the exact dead closing generation", async () => {
  await using project = await projectFixture()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const generation = await runPeer(project.path, `
      const sessionID = ${JSON.stringify(sessionID)}
      const owner = SessionPromptOwner.acquire({ sessionID, projectID: Instance.project.id, directory: Instance.directory })
      if (!owner.acquired) throw new Error("Expected the peer to own the session")
      SessionPromptOwner.beginInboxClose(sessionID, owner.authority.generation, "finish")
      return owner.authority.generation
    `)
    expect(SessionPromptOwner.observeCurrent(sessionID)).toMatchObject({
      authority: { generation, inbox_closing: true }, observation: "dead_or_reused",
    })
    withExternalMutationTransaction(sessionID, () =>
      Session.setTitleInTransaction({ sessionID, title: "Retired closing generation" }))
    expect((await Session.get(sessionID)).title).toBe("Retired closing generation")
    using next = holdPromptOwner(sessionID)
    expect(SessionPromptOwner.current(sessionID)).toMatchObject({ generation: next.generation, inbox_closing: false })
  } })
})

test("DI-04 normal finish retains a captured marker through an exact-owner cleanup retry", async () => {
  await using project = await projectFixture()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const owner = SessionPromptState.start(sessionID)!
    const marker = await Ownership.Worktree.record({ primaryWorktreeDir: Instance.project.worktree,
      worktreeDir: project.path, sessionID, taskID: Identifier.ascending("task") })
    const release = Ownership.Worktree.releaseSessionOwner
    const spy = spyOn(Ownership.Worktree, "releaseSessionOwner").mockRejectedValue(new Error("marker unavailable"))
    try {
      await expect(SessionPromptState.finish(sessionID, owner)).rejects.toThrow("marker unavailable")
      expect(retainedCleanup.get(sessionID)?.get(owner)?.owner).toBe(owner)
      const completed = Promise.withResolvers<string[]>()
      spy.mockImplementation(async input => {
        const result = await release(input)
        completed.resolve(result.released.map(entry => entry.sessionID))
        return result
      })
      await SessionPromptState.finish(sessionID, owner)
      expect(await completed.promise).toEqual([sessionID])
      expect(path.isAbsolute(marker)).toBe(true)
    } finally { spy.mockRestore() }
  } })
})

test("DI-05 both waiters receive the durable deadline after a rolled-back publication", async () => {
  await using project = await projectFixture()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const requestID = Identifier.ascending("question")
    const input = { sessionID, requestID, timeoutMs: 1000,
      questions: [{ header: "Go", question: "Proceed?", options: [{ label: "Go", value: "go", description: "Proceed" }] }] }
    const waiters = Promise.allSettled([Question.ask(input), Question.ask(input)])
    const publish = Bus.publishOwnedExactInTransaction
    let attempts = 0
    const spy = spyOn(Bus, "publishOwnedExactInTransaction").mockImplementation((event, properties, slot) => {
      if (event.type === Question.Event.Expired.type && ++attempts === 1) throw new Error("transient writer fault")
      return publish(event, properties, slot)
    })
    try {
      const results = await waiters
      const facts = Question.publicationFacts({ projectID: Instance.project.id, sessionID, requestID })
      expect(attempts).toBe(2)
      expect(facts.terminal?.type).toBe("question.expired")
      for (const result of results) expect(result).toMatchObject({ status: "rejected",
        reason: { name: "QuestionExpiredError", requestID, timeResolved: facts.terminal!.properties.timeResolved } })
    } finally { spy.mockRestore() }
  } })
})

test("DI-06 an accepted budget-limited goal waits for a claimed descendant and recovers the same input", async () => {
  await using project = await projectFixture()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const root = await Session.create({ kind: "assistant", title: "Continue" })
      const child = await Session.create({ kind: "assistant", parentID: root.id })
      const owner = goalOwnerForAgent(root.id)
      const goal = createContinuousGoal(owner, { requestID: "open", objective: "Review receipts", turnBudget: 1 }, "user")
      const continuation = requestGoalContinuation(owner, goal, "start")
      const { messageID } = goalContinuationIdentity(continuation)
      await SessionPrompt.prompt({ sessionID: root.id, author: "goal-controller", agent: "chat", messageID,
        model, noReply: true, parts: [{ type: "text", text: goal.objective }],
        extra: { wake_reason: { source: "continuous_goal", goalID: goal.id, revision: goal.revision, requestID: continuation.id } } })
      using lease = holdPromptOwner(child.id)
      const queued = SessionInbox.enqueue({ sessionID: child.id, parts: [{ type: "text", text: "Operator edit" }] }, { wakeup: false })
      const claimed = SessionInbox.claim({ sessionID: child.id, ownerGeneration: lease.generation, target: "next_turn" })!
      expect(inspectGoalFrontier(goalScope(owner), goal)).toMatchObject({ queued: true })
      expect(await reconcileContinuousGoal(owner)).toBe("waiting")
      SessionInbox.returnClaim({ sessionID: child.id, claimID: claimed.claim.claimID, reason: "interrupted" })
      SessionInbox.remove({ sessionID: child.id, itemID: queued.item.id })
      expect(await reconcileContinuousGoal(owner)).toBe("recovered")
      const reply = await SessionPrompt.loop({ sessionID: root.id, reply_to_message_id: messageID })
      expect(reply.info).toMatchObject({ parentID: messageID, finish: "stop" })
      await SessionPrompt.release(root.id, project.path)
    } })
  } finally { await provider.server.stop(true) }
})

test("DI-07 default Mission wake validates the role model before issuing a queue receipt", async () => {
  await using project = await projectFixture()
  const mission = await Instance.provide({ directory: project.path, fn: () =>
    ensureMissionSession({ missionID: crypto.randomUUID(), defaultCwd: project.path, productPillar: "code", heldExpertSquadIDs: ["base"] }) })
  const route = "/session/" + mission.id + "/inbox"
  const input = { requestID: "mission-inbox", parts: [{ type: "text", text: "Review current work" }] }
  const invalid = await request(project.path, "POST", route, input)
  expect(invalid).toMatchObject({ status: 400, body: { name: "MissingModelConfigError" } })
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      Database.immediateTransaction(() => appendMissionExecutionClosureInTransaction({
        sessionID: mission.id, missionID: mission.missionID, operationID: crypto.randomUUID(),
        state: "opened", source: "mission.dispatch", requestID: "opening",
        requestFingerprint: canonicalWireSha256("mission.dispatch", input),
      }))
      const owner = SessionPromptState.start(mission.id)!
      try {
        const valid = await request(project.path, "POST", route, input)
        expect(valid).toMatchObject({ status: 200, body: { accepted: true, item: { requestID: input.requestID } } })
        expect(SessionInbox.view(mission.id).nextTurn.map(item => item.requestID)).toEqual([input.requestID])
      } finally {
        SessionInbox.clear({ sessionID: mission.id })
        await SessionPromptState.finish(mission.id, owner)
      }
    } })
  } finally { await provider.server.stop(true) }
})

async function panelStream(directory: string, input: object, encoding = "identity") {
  const response = await Server.App().request("/panel/message/stream", {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencorvus-directory": directory, "accept-encoding": encoding },
    body: JSON.stringify(input),
  })
  expect(response.status).toBe(200)
  return response
}

async function readPanelEvents(response: Response) {
  const wire = response.headers.get("content-encoding") === "gzip"
    ? gunzipSync(await response.arrayBuffer()).toString()
    : await response.text()
  const events = wire.trimEnd().split("\n\n").map(frame =>
    PanelMessageStreamEvent.parse(JSON.parse(frame.replace(/^data: /, ""))),
  )
  expect(wire).toBe(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""))
  return events
}

test("concurrent panel readers share one accepted prompt and cancellation belongs to the disconnecting reader", async () => {
  await using project = await projectFixture()
  const provider = startControlledStreamingProvider()
  const input = { surface: "panel", request_id: "panel-join", text: "Reply once." }
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    const owner = await panelStream(project.path, input)
    await waitFor(() => provider.promptRequests().length === 1, "panel provider request")
    const joined = await panelStream(project.path, input)
    const cancelled = await panelStream(project.path, input)
    const reader = cancelled.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: {"type":"start"}\n\n')
    await reader.cancel()
    reader.releaseLock()
    expect(await sseCompletion(cancelled)).toBe("cancelled")
    provider.promptRequests()[0]!.release()
    const [first, second] = await Promise.all([readPanelEvents(owner), readPanelEvents(joined)])
    expect(first).toMatchObject([{ type: "start" }, { type: "done", result: { kind: "panel_response", tool_result_refs: [] } }])
    expect(second).toEqual(first)
    expect(await Promise.all([sseCompletion(owner), sseCompletion(joined)])).toEqual(["completed", "completed"])
    expect(provider.promptRequests()).toHaveLength(1)
  } finally {
    for (const prompt of provider.promptRequests()) prompt.release()
    await provider.server.stop(true)
  }
})

test("panel tool progress is ordered between start and the final tool result", async () => {
  await using project = await projectFixture()
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ id: "panel-tool", name: "panel_query_task", arguments: {} }],
  })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    const response = await panelStream(project.path, { surface: "panel", request_id: "panel-tools", text: "List tasks." })
    const events = await readPanelEvents(response)
    expect(events[0]).toEqual({ type: "start" })
    const progress = events.slice(1, -1)
    expect(progress.length).toBeGreaterThan(0)
    for (const event of progress) expect(event).toEqual({ type: "tool", tool: "panel_query_task" })
    expect(events.at(-1)).toMatchObject({
      type: "done", result: { tool_result_refs: [{ call_id: "panel-tool", tool_name: "panel_query_task" }] },
    })
    expect(await sseCompletion(response)).toBe("completed")
  } finally { await provider.server.stop(true) }
})

test("panel provider failure and durable replay each emit one sanitized terminal error and settle failed", async () => {
  await using project = await projectFixture()
  const provider = startControlledStreamingProvider({ failPromptFrom: 1 })
  const input = { surface: "panel" as const, request_id: "panel-failure", text: "Read the report." }
  const expected: PanelMessageStreamEvent[] = [
    { type: "start" },
    { type: "error", message: "Internal server error. See x-opencorvus-request-id for diagnostics." },
  ]
  const identity = () => Instance.provide({ directory: project.path, fn: async () => {
    const admission = await ControlMessage.admit(input)
    const { control, inputID, replay } = admission
    expect(replay?.settled.info).toMatchObject({ role: "assistant", parentID: inputID, error: { name: "APIError" } })
    return { sessionID: control.info.id, inputID, replyID: replay!.settled.info.id }
  } })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    const live = await panelStream(project.path, input, "gzip")
    expect(live.headers.get("content-encoding")).toBe("gzip")
    expect(await readPanelEvents(live)).toEqual(expected)
    expect(await sseCompletion(live)).toBe("failed")
    const original = await identity()
    await Instance.disposeAll()
    const replay = await panelStream(project.path, input)
    expect(await readPanelEvents(replay)).toEqual(expected)
    expect(await sseCompletion(replay)).toBe("failed")
    expect(await identity()).toEqual(original)
    expect(provider.promptRequests()).toHaveLength(1)
    const conflict = await request(project.path, "POST", "/panel/message/stream", { ...input, text: "Changed" })
    expect(conflict).toMatchObject({
      status: 409, body: { name: "ControlMessageRequestConflictError", data: { requestID: input.request_id, sessionID: original.sessionID } },
    })
  } finally { await provider.server.stop(true) }
})

test("DI-08, DI-09, DI-10 original control identity survives concurrency, a fork and streaming replay", async () => {
  await using project = await projectFixture()
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ id: "original-tool", name: "panel_query_task", arguments: {} }],
  })
  const payload = { surface: "panel" as const, request_id: "control-1", text: "List current tasks.",
    model: model.providerID + "/" + model.modelID }
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    const original = await Instance.provide({ directory: project.path, fn: async () => {
      // Start admission in two processes from the same project and database.
      const ready = Promise.withResolvers<void>()
      const barrier = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
        ready.resolve()
        return new Response("admit")
      } })
      const remote = runPeer(project.path, `
        await fetch("http://127.0.0.1:${barrier.port}/")
        const accepted = await ControlMessage.admit(${JSON.stringify(payload)})
        const result = await ControlMessage.executeStream(accepted, () => {}, { signal: new AbortController().signal })
        return { sessionID: accepted.control.info.id, inputID: accepted.inputID, result }
      `)
      try { await Promise.race([ready.promise, remote]) }
      finally { await barrier.stop() }
      const [first, second, accepted] = await Promise.all([ControlMessage.handle(payload), ControlMessage.handle(payload), remote])
      expect(second).toEqual(first)
      const sessionID = first.control_session_id
      expect(first.tool_result_refs).toMatchObject([{ call_id: "original-tool", session_id: sessionID }])
      const users = (await Session.messages({ sessionID })).filter(row => row.info.role === "user")
      expect(users).toHaveLength(1)
      expect(accepted).toEqual({ sessionID, inputID: users[0]!.info.id, result: first })
      await SessionPrompt.release(sessionID, project.path)
      const child = await Session.fork({ sessionID, requestID: "history" })
      const history = await Session.messages({ sessionID: child.id })
      expect(history[0]?.parts).toMatchObject([{ type: "text", text: payload.text }])
      expect(await ControlMessage.handle(payload)).toEqual(first)
      return first
    } })
    await Instance.disposeAll()
    await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), "{}")
    const route = "/panel/message/stream"
    const conflict = await request(project.path, "POST", route, { ...payload, text: "Another question" })
    expect(conflict).toMatchObject({ status: 409, body: { name: "ControlMessageRequestConflictError" } })
    const replay = await panelStream(project.path, payload)
    expect(await readPanelEvents(replay)).toEqual([{ type: "start" }, { type: "done", result: original }])
    expect(await sseCompletion(replay)).toBe("completed")
    expect(provider.promptRequests()).toHaveLength(2)
  } finally { await provider.server.stop(true) }
})

test("DI-11 worktree disconnect shares the primary project's generation and capability projections", async () => {
  await using project = await projectFixture()
  const worktree = await scopedDirectory(project.path)
  const primary = await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ mcp: { review: { type: "local", command: ["review"] } } })
    return owningProjectState()
  } })
  const generation = primary.durableGeneration.review
  await Instance.provide({ directory: worktree, fn: () => disconnect("review") })
  for (const directory of [project.path, worktree]) {
    await Instance.provide({ directory, fn: async () => {
      const state = await owningProjectState()
      expect(state).toBe(primary)
      expect(state.durableGeneration.review).toBe(generation)
      expect((await status()).review).toEqual({ status: "disabled", reason: "manual_disconnect" })
      expect(await Promise.all([discoveredTools(), resources(), prompts()])).toEqual([{}, {}, {}])
    } })
  }
})

test("DI-12, DI-13 subagent intent and one canonical genome pin survive recursive forks", async () => {
  await using project = await projectFixture()
  await Instance.provide({ directory: project.path, fn: async () => {
    const root = await Session.create({ kind: "assistant" })
    Database.immediateTransaction(db => persistGenomePin(db, root.id, { projectID: root.projectID, globalCommit: "factory",
      projectCommit: "factory", globalActivationID: "activation", factoryRevision: "factory-rev", modelFamily: "general" }))
    const input = { sessionID: root.id, requestID: "child", purpose: "subagent" as const, directory: project.path }
    const child = await Session.fork(input)
    expect((await Session.fork({ ...input, directory: path.join(project.path, ".") })).id).toBe(child.id)
    for (const change of [{ purpose: "fork" as const }, { directory: path.join(project.path, "other") }]) {
      await expect(Session.fork({ ...input, ...change })).rejects.toMatchObject({ name: "SessionForkReplayConflictError" })
    }
    const descendant = await Session.fork({ sessionID: child.id })
    for (const session of [child, descendant]) {
      const pins = Database.use(db => db.select().from(SessionEventTable)
        .where(eq(SessionEventTable.session_id, session.id)).all()).filter(row => row.payload.control_kind === "genome_pin")
      expect(pins).toMatchObject([{ ref_id: "genome-pin:" + session.id,
        payload: { global_activation_id: "activation", factory_revision: "factory-rev" } }])
    }
  } })
})

test("DI-14 failed removal restores the grant, then the retry commits one catalog operation", async () => {
  await using project = await projectFixture()
  await using source = await memoryDirectory()
  const restore = await snapshotSkillConfig()
  const name = "di-review"
  await fs.writeFile(path.join(source.path, "SKILL.md"), "---\nname: di-review\ndescription: Review a change\n---\nRead the change.\n")
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      await SkillManager.install({ kind: "path", value: source.path })
      await Config.updateProjectPatch({ skill_policy: { [name]: "allow" } })
      const remove = () => SkillManager.remove({ kind: "path", source: source.path })
      setReplacementCutHook(cut => { if (cut === "configuration-published") throw new Error("interrupted pruning") })
      try { await expect(remove()).rejects.toThrow("interrupted pruning") }
      finally { setReplacementCutHook(undefined) }
      expect((await Config.getProject()).skill_policy?.[name]).toBe("allow")
      expect((await Config.getGlobal()).skills?.paths).toContain(source.path)
      expect(await remove()).toBe(true)
      const occurrences = (await SkillReplacementPublication.all()).filter(row => row.targets[0]?.name === "skill_removal")
      expect(occurrences.slice(-2).map(row => row.terminal)).toEqual(["rolled_back", "committed"])
      expect(occurrences.at(-1)?.targets).toHaveLength(2)
    } })
  } finally { await restore() }
})

test("DI-14 an inherited source preserves project grants until owned installation removal succeeds", async () => {
  await using project = await projectFixture()
  await Instance.provide({ directory: project.path, fn: async () => {
    const content = "---\nname: di-local\ndescription: Local skill\n---\nCheck the project.\n"
    const { source } = await SkillManager.importFile({ filename: "SKILL.md", content })
    await Config.updateProjectPatch({ skill_policy: { "di-local": "allow" } })
    const global = await Config.getGlobal()
    const inherited = spyOn(Config, "getGlobal").mockResolvedValue({
      ...global, skills: { ...global.skills, paths: [path.dirname(source)] },
    })
    try {
      await expect(SkillManager.remove({ kind: "path", source })).rejects.toThrow("lower-priority global config")
    } finally { inherited.mockRestore() }
    expect((await Config.getProject()).skill_policy?.["di-local"]).toBe("allow")
    expect(await fs.readFile(source, "utf8")).toContain("Check the project.")
    expect(await SkillManager.remove({ kind: "path", source })).toBe(true)
    expect((await SkillReplacementPublication.all()).at(-1)).toMatchObject({
      terminal: "committed", configurationBefore: { kind: "skill_removal", installation: { kind: "project" } },
    })
  } })
})

test("DI-15 both mount mutations advertise the emitted unavailable skill error", async () => {
  await using project = await projectFixture()
  const doc = await documentFor(project.path)
  const batch = operation(doc, "skill.batchMountOverride")
  const actual = await request(project.path, batch.method, batch.route, { defaultSkillRef: "default/skill/di-unavailable", override: true })
  expect(actual).toMatchObject({ status: 400, body: { name: "SkillSelectionError", data: { reason: "not_installed" } } })
  for (const id of ["skill.setMountOverride", "skill.batchMountOverride"]) conforms(doc, id, actual)
})
