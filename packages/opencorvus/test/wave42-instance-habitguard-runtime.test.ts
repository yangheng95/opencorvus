import { afterEach, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { type LanguageModelV3StreamPart, UnsupportedFunctionalityError } from "@ai-sdk/provider"
import { Config } from "@/config/config"
import { activeModelReferences } from "@/config/model-references"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import * as DispatchSettlement from "@/engine/dispatch-settlement"
import { EngineGit } from "@/engine/git"
import { EngineGitProcess } from "@/engine/git-process"
import { requireTask } from "@/engine/store"
import { currentOrchestratorControlMessage } from "@/orchestrator/agent"
import { recordTestProcessIdentity } from "./fixture/process-liveness"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { ExpertSquadInstallLock } from "@/expert-squad/install-lock"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { Identifier } from "@/id/id"
import { MemoryInjection } from "@/memory/injection"
import { taskDispatchesSettled } from "@/orchestrator/loop"
import * as PermissionExecution from "@/permission/authority-execution"
import { CopilotAuthPlugin } from "@/plugin/github-copilot/copilot"
import "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { ProjectTable } from "@/project/project.sql"
import { createOpenaiCompatible } from "@/provider/github-copilot/copilot-provider"
import { ModelsDev } from "@/provider/models"
import { removalPatch } from "@/provider/removal"
import { settleOccurrence } from "@/rsi/occurrence"
import { AgentLoop, currentUnacceptedInputBatch } from "@/runtime/agent-loop"
import { Session } from "@/session"
import { consumedTurnSteps, continuationInputs } from "@/session/completed-reply"
import { SessionEventLog } from "@/session/event-log"
import { collectHabitGuardEvidence, evaluateHabitDeliveryGuard } from "@/session/habit-guard"
import { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { Database, eq, sql } from "@/storage/db"
import { installDefaultControlPlaneToolLoaders } from "@/tool/control-plane-tool-composition"
import { requireControlPlaneToolLoaders } from "@/tool/control-plane-tool-provider"
import { builtInGlobalTools } from "@/tool/global-tools"
import { RunScriptTool } from "@/tool/registry"
import { withTimeout } from "@/util/await-with-timeout"
import { bindProviderRequestContext } from "@/util/provider-response-observation"
import { Worktree } from "@/worktree"
import { UsageLedger } from "@/usage"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { settleEstablishedTaskIdle } from "./fixture/engine-task"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { streamingModelMetadata as model } from "./fixture/streaming-language"

afterEach(resetMemoryDatabase)

test("concurrent global tool callers share a failed attempt and the next complete catalog", async () => {
  installDefaultControlPlaneToolLoaders()
  using schedule = spyOn(requireControlPlaneToolLoaders(), "schedule").mockRejectedValueOnce(new Error("loader offline"))
  const first = builtInGlobalTools(RunScriptTool)
  expect(builtInGlobalTools(RunScriptTool)).toBe(first)
  await expect(first).rejects.toThrow("loader offline")
  const catalog = await builtInGlobalTools(RunScriptTool)
  expect(await builtInGlobalTools(RunScriptTool)).toBe(catalog)
  expect(catalog.map(tool => tool.id)).toContain(RunScriptTool.id)
  expect(schedule.mock.calls.length).toBe(2)
})

test("admitted leases join one recovery, a retryable scan converges and a new generation owns fresh state", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const converged = Promise.withResolvers<void>()
  const owners: string[] = []
  const disposed: string[] = []
  const state = createInstanceState(() => Instance.projectGeneration, async value => {
    disposed.push(value)
  }, "wave42-generation")
  const init = async () => { state() }
  const counts = { resumed: 0, retired: 0, live: 0, retryable: 0 }
  using scans = spyOn(PermissionExecution, "resumeApprovedContinuations").mockImplementation(async () => {
    owners.push(Instance.projectGeneration)
    if (owners.length === 1) {
      entered.resolve()
      await resume.promise
      return { ...counts, retryable: 1 }
    }
    converged.resolve()
    return { ...counts, resumed: 1 }
  })
  const admit = () => Instance.provide({ directory, init, fn: state })
  const first = admit()
  await entered.promise
  const second = admit()
  await Instance.provide({ directory, fn: () => Instance.project.id })
  resume.resolve()
  const old = await first
  expect(await second).toBe(old)
  await withTimeout(converged.promise, 5000, "retrying the outstanding permission")
  expect(await admit()).toBe(old)
  const generation = crypto.randomUUID()
  const projectID = await Instance.provide({ directory, fn: () => Instance.project.id })
  Database.immediateTransaction(db => {
    const row = db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()!
    db.delete(ProjectTable).where(eq(ProjectTable.id, projectID)).run()
    db.insert(ProjectTable).values({ ...row, generation }).run()
  })
  expect(await Promise.all([admit(), admit()])).toEqual([generation, generation])
  expect({ owners, disposed }).toEqual({ owners: [old, old, generation], disposed: [old] })
  expect(scans.mock.calls.length).toBe(3)
}, 60_000)

test("inherited initialization retries a rejected scan and async state retains its serving ownership through drain", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const order: string[] = []
  const init = async () => {}
  using scans = spyOn(PermissionExecution, "resumeApprovedContinuations")
    .mockRejectedValueOnce(new Error("ledger unavailable"))
    .mockResolvedValue({ retryable: 0, resumed: 0, retired: 1, live: 0 })
  await Instance.provide({ directory, fn: () => Instance.provide({ directory, init, fn: () => Instance.project.id }) })
  const release = Promise.withResolvers<void>()
  const state = createInstanceState(async () => {
    await release.promise
    order.push("state")
    return Instance.project.id
  }, async () => { order.push("dispose") }, "wave42-retained-state")
  let pending!: Promise<string>
  const id = await Instance.provide({ directory, init, fn: () => {
    pending = state()
    return Instance.project.id
  } })
  const closing = Instance.disposeAll()
  await Bun.sleep(20)
  release.resolve()
  expect(await pending).toBe(id)
  await closing
  expect({ order, attempts: scans.mock.calls.length }).toEqual({ order: ["state", "dispose"], attempts: 2 })
}, 60_000)

async function inputMessage(sessionID: string, extra?: Message.User["extra"]) {
  const info: Message.User = {
    sessionID, id: Identifier.ascending("message"), role: "user", author: extra ? "hook" : "user",
    agent: "chat", model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() }, extra,
  }
  await Session.persistMessage({ info, parts: [{
    type: "text", id: Identifier.ascending("part"), messageID: info.id, sessionID, text: extra ? "Repair" : "Verify this.",
  }] })
  return info
}

async function draft(source: Message.User) {
  return Message.Assistant.parse(await Session.updateMessage({
    role: "assistant", author: "chat", agent: "chat", id: Identifier.ascending("message"),
    sessionID: source.sessionID, parentID: source.id, acceptedInputMessageIDs: continuationInputs(source) ?? [source.id],
    path: { cwd: Instance.directory, root: Instance.worktree }, providerID: model.providerID, modelID: model.id,
    cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  }))
}

async function recordTool(message: Message.Assistant, tool: string, command: string, metadata: Record<string, unknown>) {
  const id = Identifier.ascending("part")
  const part = { id, sessionID: message.sessionID, messageID: message.id, type: "tool" as const, tool, callID: id }
  const input = { command }
  const start = Date.now()
  await Session.updatePart({ ...part, state: { status: "running", input, time: { start } } })
  await Session.updatePart({ ...part, state: {
    status: "completed", input, metadata, title: tool, output: command, time: Message.completedToolTime(start),
  } })
  return id
}

test("ordinary tool restart restores the accepted step count, steering retains it and new input starts at one", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Step budget" })
    const original = await inputMessage(sessionID)
    const step = await draft(original)
    await recordTool(step, "bash", "npm test", { exit: 1 })
    const completed = { ...step, finish: "tool-calls", time: { ...step.time, completed: Date.now() } }
    await Session.updateMessage(completed)
    await Session.updateMessage(completed)
    const rows = await Session.messages({ sessionID })
    const accepted = currentUnacceptedInputBatch(rows, original, [])
    const cycle = await AgentLoop.runTurnCycle({
      sessionID, abort: new AbortController().signal,
      adapter: {
        beforeStep: async () => ({
          kind: "execute", msgs: rows, lastUser: original, lastFinished: step, acceptedInputMessageIDs: accepted,
          consumedSteps: consumedTurnSteps(sessionID, accepted),
        }),
        executeStep: async () => "stop",
      },
    })
    expect(cycle.steps).toBe(2)
    const steering = await inputMessage(sessionID)
    expect(consumedTurnSteps(sessionID, [original.id, steering.id])).toBe(1)
    expect(consumedTurnSteps(sessionID, [steering.id]) + 1).toBe(1)
  } })
})

test("reviewer binding, answered clarification, one preparation deadline and accepted repair evidence", async () => {
  await using project = await memoryDirectory()
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(project.path, ".opencorvus", "MEMORY.md"), "Verify changes.")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Accepted repair" })
    const sessionID = session.id
    const source = await inputMessage(sessionID)
    const message = await draft(source)
    await recordTool(message, "question", "Confirm", { status: "answered" })
    const failed = await recordTool(message, "bash", "npm test", { exit: 1 })
    await recordTool(message, "bash", "npm test || true", { exit: 0 })
    await recordTool(message, "checker", "custom", { verdict: "pass" })
    const flag = {
      decision: "flag", category: "unverified_completion", summary: "Check failed", violatedHabit: "Verify changes",
      evidence: "Failed check", actionableFix: "Repair", habitSources: ["workspace_memory"],
    }
    const input = {
      session, source, message, model, replyText: "Done", abort: new AbortController().signal,
      isLastStep: false, committedToolControl: false, config: Config.Info.parse({}),
    }
    const config = Config.Info.parse({ habit_guard: { model: "missing-wave42/judge" } })
    expect(activeModelReferences(config)).toContainEqual({
      path: ["habit_guard", "model"], providerID: "missing-wave42", modelID: "judge",
    })
    expect(removalPatch(config, "missing-wave42").dependencies).toEqual([["habit_guard", "model"]])
    await expect(validateConfigModelReferences(config)).rejects.toMatchObject({ name: "ProviderModelNotFoundError" })
    expect(await evaluateHabitDeliveryGuard({ ...input, config, reviewStream: async () => JSON.stringify(flag) }))
      .toMatchObject({ action: "pass", unavailable: { reviewer: "missing-wave42/judge", reason: "ProviderModelNotFoundError" } })
    using memory = spyOn(MemoryInjection, "readWorkspaceMemoryMarkdown")
    let reviewed: AbortSignal | undefined
    const result = await evaluateHabitDeliveryGuard({ ...input, reviewStream: async request => {
      reviewed = request.abort
      return JSON.stringify(flag)
    } })
    expect(result.action).toBe("intercept")
    expect(memory.mock.calls[0]?.[1]).toBe(reviewed!)
    const cancellation = new AbortController()
    const blocked = Promise.withResolvers<AbortSignal>()
    memory.mockImplementationOnce(async (_, signal) => {
      blocked.resolve(signal!)
      return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }))
    })
    const waiting = evaluateHabitDeliveryGuard({ ...input, abort: cancellation.signal })
    const readSignal = await blocked.promise
    cancellation.abort(new Error("review cancelled"))
    expect(await withTimeout(waiting, 1000, "workspace memory cancellation")).toEqual({ action: "pass" })
    expect(readSignal.reason).toEqual(cancellation.signal.reason)
    expect(collectHabitGuardEvidence(input)).toMatchObject({
      summary: { totalTools: 4, checks: { passed: 1, failed: 1, unknown: 1 } },
      tools: [{ tool: "question" }, { verification: "failed" }, { exit: 0, verification: "unknown" }, { verification: "passed" }],
    })
    if (result.action !== "intercept") throw new Error("Expected a correction")
    await Session.updateMessage({ ...message, time: { ...message.time, completed: Date.now() } })
    const hook = await inputMessage(sessionID, {
      habit_guard: result.review,
      stop_hook: { hook: "habit-delivery-guard", block_count: 1, blocked_message_id: message.id, origin_user_message_id: source.id },
    })
    const terminal = await draft(hook)
    const repaired = await recordTool(terminal, "bash", "npm test", { exit: 0 })
    await Session.updateMessage({
      ...terminal, finish: "stop", habitGuard: { ...result.review, verdict: "exhausted" },
      time: { ...terminal.time, completed: Date.now() },
    })
    const id = Database.immediateTransaction(db => settleOccurrence(db, {
      kind: "session", sessionID, projectID: session.projectID, userMessageID: hook.id, terminalAssistantMessageID: terminal.id,
    }))
    const row = Database.use(db => db.get<{ result: string }>(sql`SELECT result FROM rsi_operation WHERE id=${id}`)!)
    expect(JSON.parse(row.result)).toMatchObject({ failed: [failed], verified: expect.arrayContaining([repaired]) })
    expect(Database.use(db => db.all(sql`SELECT kind FROM rsi_friction_event WHERE session_id=${sessionID}`)))
      .toEqual([{ kind: "unresolved_quality" }])
  } })
}, 60_000)

test("one peer write wakes both observers after the first data-version probe fails", async () => {
  await using project = await memoryDirectory()
  const session = await Instance.provide({ directory: project.path, fn: () =>
    Session.create({ kind: "assistant", title: "Before" }) })
  await Database.awaitEffectIdle(10_000)
  const first = Promise.withResolvers<string>()
  const second = Promise.withResolvers<string>()
  const title = () => Database.use(db => db.get<{ title: string }>(sql`SELECT title FROM session WHERE id=${session.id}`)!.title)
  const stopOne = SessionEventLog.subscribeExternalDatabaseWake(() => first.resolve(title()))
  const stopTwo = SessionEventLog.subscribeExternalDatabaseWake(() => second.resolve(title()))
  const peer = new SQLite(Database.Path(), { readwrite: true })
  try {
    const read = Database.allFinalized
    const attempts: string[] = []
    using probe = spyOn(Database, "allFinalized").mockImplementation((...args) => {
      if (args[0] === "PRAGMA data_version") {
        if (attempts.length === 0) {
          attempts.push("busy")
          throw new Error("version temporarily busy")
        }
        attempts.push("verified")
      }
      return read(...args)
    })
    peer.run("UPDATE session SET title = 'Peer commit' WHERE id = ?", [session.id])
    expect(await withTimeout(Promise.all([first.promise, second.promise]), 5000, "database wake"))
      .toEqual(["Peer commit", "Peer commit"])
    expect(attempts.slice(0, 2)).toEqual(["busy", "verified"])
  } finally {
    stopTwo()
    stopOne()
    peer.close()
  }
})

test("event-only import validates source identity and order before target sequencing", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Rollout events" })
    const event = (seq: number, session_id = "source") => JSON.stringify({
      version: 1, session_id, seq, kind: "session_control", ref_id: "control-" + seq, time_created: 123, payload: {},
    })
    for (const [line, message] of [
      [event(3, "other"), "Source Session changed at event 2"],
      [event(2), "Non-increasing sequence at event 2"],
      [event(1), "Non-increasing sequence at event 2"],
    ] as const) {
      await expect(SessionEventLog.importJsonl(session.id, event(2) + "\n" + line)).rejects.toMatchObject({
        name: "SessionRolloutImportError", data: { code: "invalid_bundle", message },
      })
    }
    const imported = await SessionEventLog.importJsonl(session.id, event(2) + "\n" + event(5))
    expect(imported.map(row => [row.seq, row.ref_id])).toEqual([[1, "control-2"], [2, "control-5"]])
  } })
})

test("same-epoch decisions own exact result refs, reentry reconciles and a later pending checkpoint retains history", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Decision authority" })
    settleEstablishedTaskIdle(taskID)
    const task = requireTask(taskID)
    await EngineGit.prepare(task)
    const scheduler = await Session.create({ kind: "orchestrator", parentID: task.session_id!, title: "Decisions" })
    const decision = async (finalMessageID: string) => {
      const ingress = Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
        taskID, executionEpoch: "current", source: "inline", sourceID: finalMessageID,
        inlinePayload: { note: finalMessageID }, semanticTurnLimit: 2, activationLimit: 2, now: Date.now(),
      }))
      const ownerOccurrenceID = crypto.randomUUID()
      recordTestProcessIdentity(ownerOccurrenceID, "live")
      const lease = acquireTaskRootIngressLease({
        ingressID: ingress.id, ownerOccurrenceID, now: Date.now(), leaseMilliseconds: 60000,
        assertControlOwnerInTransaction: () => undefined,
      })
      if (!lease.acquired) throw new Error("Expected decision lease " + JSON.stringify(lease))
      const control = currentOrchestratorControlMessage({ taskCreation: { taskID } }, taskID, ingress.id, ingress.id)!
      const sessionID = scheduler.id
      await Session.persistMessage({ info: {
        id: control.messageID, sessionID, role: "user", author: "orchestrator", agent: "orchestrator",
        model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() }, extra: control.extra,
      }, parts: [{
        id: control.partID, sessionID, messageID: control.messageID, type: "text", kind: "control",
        source: "system", text: control.text,
      }] })
      const assistant: Message.Assistant = {
        id: finalMessageID, sessionID, parentID: control.messageID, role: "assistant", author: "orchestrator",
        agent: "orchestrator", activationID: lease.activationID, providerID: model.providerID, modelID: model.id,
        time: { created: Date.now() }, cost: 0, path: { cwd: project.path, root: project.path },
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      }
      await Session.updateMessage(assistant)
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID: finalMessageID, type: "text", text: "Decision complete",
      })
      await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
      Database.immediateTransaction(db => recordTaskRootIngressDispositionInTransaction(db, {
        taskID, ingressID: ingress.id, executionEpoch: ingress.execution_epoch, now: Date.now(), evidenceIDs: [finalMessageID],
        disposition: "resolved", decisionOccurrence: {
          assistant_message_id: finalMessageID, control_message_id: control.messageID,
          predecessor_id: ingress.id, activation_id: lease.activationID,
        },
      }))
    }
    const a = Identifier.ascending("message")
    const b = Identifier.ascending("message")
    await fs.writeFile(path.join(project.path, "change.txt"), "first")
    await decision(a)
    await EngineGit.captureCheckpoint(task, { finalMessageID: a })
    const prior = EngineGit.resultCheckpoint(task)!
    expect(prior).toMatchObject({ mode: "created_commit" })
    await decision(b)
    await fs.writeFile(path.join(project.path, "change.txt"), "second")
    let anchor: unknown
    {
      using interruption = EngineGit.setCheckpointOutcomePersistenceHookForTest(({ result }) => {
        anchor = result.commit
        throw new Error("after physical publication")
      })
      await expect(EngineGit.captureCheckpoint(task, { finalMessageID: b })).rejects.toThrow("after physical publication")
    }
    expect(EngineGit.project(task).metadata).toMatchObject({ git: { result_history: [prior] } })
    const replay = await EngineGit.captureCheckpoint(task, { finalMessageID: b })
    expect(replay.task.metadata).toMatchObject({ git: {
      result: { commit: anchor, checkpoint_receipt: { reconciled: true } }, result_history: [prior],
    } })
    expect(EngineGit.resultCheckpoint(task)).toEqual(EngineGit.resultCheckpoint(task, b))
    expect(EngineGit.resultCheckpoint(task, a)).toEqual(prior)
    const keys = Database.use(db => db.all(sql`SELECT operation_key FROM engine_git_checkpoint_request
      WHERE task_id=${taskID} AND stage='result' ORDER BY rowid`))
    expect(keys).toEqual([{ operation_key: "result:" + a }, { operation_key: "result:" + b }])
    const c = Identifier.ascending("message")
    await decision(c)
    using failedTree = spyOn(EngineGitProcess, "writeTree").mockRejectedValueOnce(new Error("checkpoint offline"))
    const failed = await EngineGit.captureCheckpoint(task, { finalMessageID: c })
    expect(EngineGit.resultCheckpoint(task)).toMatchObject({ error: expect.stringContaining("checkpoint offline") })
    expect(failed.task.metadata).toMatchObject({ git: { result_history: [prior, { commit: anchor }] } })
    expect(await taskDispatchesSettled(taskID)).toBe(true)
    // Storage rejects corrupt writes. Inject the validator failures at the
    // orchestrator boundary to check its exact error discrimination.
    const pending = new DispatchSettlement.TaskDispatchSettlementPendingError(taskID, [
      { artifactID: "lineage", dispatchID: "dispatch", sessionID: "child" },
    ])
    const malformed = new Error("Dispatch lineage broken has invalid settlement identity")
    using validate = spyOn(DispatchSettlement, "assertTaskDispatchesSettledInTransaction")
      .mockImplementationOnce(() => { throw pending })
      .mockImplementationOnce(() => { throw malformed })
    expect(await taskDispatchesSettled(taskID)).toBe(false)
    await expect(taskDispatchesSettled(taskID)).rejects.toBe(malformed)
  } })
}, 120_000)

function controlledFetch(handler: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch {
  return Object.assign(handler, { preconnect: fetch.preconnect })
}

test("registry publication merges the locked live identities and stale discovery reports a revision conflict", async () => {
  const original = await ModelsDev.versionedCatalog()
  const provider = original.catalog.opencorvus!
  const template = Object.values(provider.models)[0]!
  const fetching = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using remote = spyOn(globalThis, "fetch").mockImplementation(controlledFetch(async () => {
    fetching.resolve()
    await release.promise
    return Response.json({ ...original.catalog, opencorvus: { ...provider, name: "Registry revision" } })
  }))
  const refresh = ModelsDev.refresh()
  await fetching.promise
  const live = { ...template, id: "wave42-live", name: "Live model" }
  try {
    await ModelsDev.replaceProviderModels("opencorvus", { [live.id]: live }, original.revision)
    release.resolve()
    expect(await refresh).toMatchObject({ ok: true })
    expect((await ModelsDev.get()).opencorvus).toMatchObject({
      name: "Registry revision", models: { [live.id]: live },
    })
    await expect(ModelsDev.replaceProviderModels("opencorvus", provider.models, original.revision))
      .rejects.toThrow("Model catalog revision changed before publication")
  } finally {
    release.resolve()
    await refresh
    await fs.writeFile(ModelsDev.catalogPath(), JSON.stringify(original.catalog))
    ModelsDev.Data.reset()
  }
})

test("Copilot streams preserve physical caller intent, request usage and distinguish measured zero", async () => {
  const captures: { origin: string | null; stream: boolean; usage: boolean }[] = []
  const plugin = await CopilotAuthPlugin({} as Parameters<typeof CopilotAuthPlugin>[0])
  const loader = plugin.auth!.loader!
  const options = await loader(async () => ({ type: "api" as const, key: crypto.randomUUID() }), {} as Parameters<typeof loader>[1])
  const transport = options.fetch as typeof fetch
  const requests = ["user", "hook", "helper", "child", "compaction", "tool"] as const
  using network = spyOn(globalThis, "fetch").mockImplementation(controlledFetch(async (_, init) => {
    const body = JSON.parse(String(init?.body))
    captures.push({ origin: new Headers(init?.headers).get("x-initiator"), stream: body.stream, usage: body.stream_options.include_usage })
    const frame = { choices: [{ index: 0, delta: { content: "accepted" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }
    return new Response("data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    })
  }))
  const user: Message.User = {
    role: "user", author: "user", sessionID: "ses_origin", id: "msg_origin", agent: "chat",
    time: { created: Date.now() }, model: { providerID: model.providerID, modelID: model.id },
  }
  const origin = (kind: typeof requests[number]) => {
    if (kind === "helper" || kind === "compaction") return LLM.requestOrigin()
    return LLM.requestOrigin(kind === "hook" ? { ...user, author: "hook" } : user,
      kind === "tool" ? 2 : 1, kind === "child" ? "ses_parent" : undefined)
  }
  for (const kind of requests) {
    const provider = createOpenaiCompatible({
      baseURL: "http://localhost/copilot",
      includeUsage: true,
      fetch: controlledFetch(async (url, init) => {
        bindProviderRequestContext(init!, {
          sessionID: user.sessionID, origin: origin(kind),
          streamRequest: LLM.streamRequestIdentity({ user, agentID: user.agent, model }),
        })
        return transport(url, init)
      }),
    })
    const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Evidence" }] }]
    const response = await provider.chat("judge").doStream({ prompt })
    const parts: LanguageModelV3StreamPart[] = []
    for await (const part of response.stream) parts.push(part)
    expect(parts).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "accepted" }))
    expect(parts.at(-1)).toMatchObject({ type: "finish", usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } } })
    if (kind === "user") {
      for (const adapter of [provider.chat("judge"), provider.responses("judge")]) {
        await expect(adapter.doGenerate({ prompt })).rejects.toBeInstanceOf(UnsupportedFunctionalityError)
      }
    }
  }
  expect(captures).toEqual(requests.map(kind => ({ origin: kind === "user" ? "user" : "agent", stream: true, usage: true })))
  const usage = (count?: number) => Session.getUsage({
    model, usage: {
      inputTokens: count, outputTokens: count, totalTokens: count, raw: undefined,
      inputTokenDetails: { noCacheTokens: count, cacheReadTokens: undefined, cacheWriteTokens: undefined },
      outputTokenDetails: { textTokens: count, reasoningTokens: undefined },
    },
  })
  const missing = usage()
  const id = UsageLedger.record({
    providerID: model.providerID, modelID: model.id, tokens: missing.tokens, costUSD: missing.cost, billing: missing.billing,
  })
  expect(Database.use(db => db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.id, id)).get()))
    .toMatchObject({ billing_status: "unknown" })
  expect(usage(0)).toMatchObject({ billing: { status: "priced" }, cost: 0, tokens: { total: 0 } })
})

test("package export waits for the manifest owner and round-trips a complete locked revision", async () => {
  await using project = await memoryDirectory()
  const input = { projectDirectory: project.path, id: "frontend-replica", installationScope: "project" as const }
  const installed = await ExpertSquadPackageManager.installPayloadPackage(input)
  const order: string[] = []
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const mutation = ExpertSquadInstallLock.run(input.id, async lease => {
    ExpertSquadInstallLock.assertHeld(lease, input.id)
    const root = installed.after.targetRoot
    const temporary = path.join(project.path, "publishing")
    await fs.rename(root, temporary)
    ready.resolve()
    try {
      await release.promise
    } finally {
      await fs.rename(temporary, root)
      order.push("published")
    }
  })
  await ready.promise
  const pending = ExpertSquadPackageManager.exportArchive(input).then(archive => {
    order.push("captured")
    return archive
  })
  await Bun.sleep(25)
  release.resolve()
  await mutation
  const archive = await pending
  expect(order).toEqual(["published", "captured"])
  expect(installed.after.version).toBe(archive.version)
  const receipt = await ExpertSquadPackageManager.importArchive({
    projectDirectory: project.path, installationScope: "project", archiveBase64: Buffer.from(archive.bytes).toString("base64"),
    filename: archive.filename, expectedID: input.id,
    expectedNamespace: installed.after.namespace,
    expectedVersion: archive.version, expectedPackageDigest: installed.after.packageDigest,
  })
  expect(receipt).toMatchObject({ operation: "unchanged", after: installed.after })
}, 60_000)

test("a registered checkout with another checkout's backlink reports ownership conflict and preserves files", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const first = await Worktree.create({ name: "wave42-one" })
    const second = await Worktree.create({ name: "wave42-two" })
    const marker = path.join(first.directory, ".git")
    const correct = await fs.readFile(marker)
    const file = path.join(first.directory, "operator.txt")
    await fs.writeFile(file, "retain")
    try {
      await fs.writeFile(marker, await fs.readFile(path.join(second.directory, ".git")))
      expect(await Worktree.recoverRecorded(first)).toMatchObject({
        status: "unrecoverable", reason: expect.stringContaining("Worktree linkage conflict"),
      })
      await expect(Worktree.create({ name: first.name, reuseIfValid: true })).rejects.toMatchObject({
        name: "WorktreeCreateFailedError", data: { message: expect.stringContaining("Worktree linkage conflict") },
      })
      expect(await fs.readFile(file, "utf8")).toBe("retain")
    } finally {
      await fs.writeFile(marker, correct)
    }
    expect(await Worktree.recoverRecorded(first)).toMatchObject({ status: "recovered", branch: first.branch })
  } })
}, 120_000)
