import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ChannelIngress } from "@/channel/ingress"
import { EffectiveConfig } from "@/config/effective"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { findInteractionByExternal, requireTask } from "@/engine/store"
import { recordTeamMessage, resolveTaskDispatchMembers } from "@/engine/team-collaboration"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Question } from "@/question"
import { RsiEvolutionEngine } from "@/rsi/evolution-engine"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { TodoStore } from "@/session/todo-store"
import { MANIFEST } from "@/skill/installed-inventory"
import { SkillManager } from "@/skill/manager"
import {
  globalConfigRevision, importedSkillDirectoryName, replacementBackup, replacementStaging,
} from "@/skill/publication-recovery"
import { SkillReplacementPublication } from "@/skill/replacement-publication"
import { EngineService } from "@/task-api"
import { ReadTool } from "@/tool/read"
import { Tool } from "@/tool/tool"
import { AgentTrace } from "@/trace"
import { WorktreeReadiness } from "@/worktree/readiness"
import { resultRecoveryModel } from "./fixture/completed-read-result"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { materializeTestDispatchCreatorOccurrence, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { runFixtureGit } from "./fixture/fixture"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, documentFor } from "./fixture/openapi"
import { permissionMessageResult } from "./fixture/permission-message-result"
import { serveModel, streamingModelMetadata } from "./fixture/streaming-language"

afterEach(resetMemoryDatabase, 30_000)

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 30_000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label)
    await Bun.sleep(10)
  }
}

function post(directory: string, route: string, body: unknown) {
  return Server.App().request(route, {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencorvus-directory": directory },
    body: JSON.stringify(body),
  })
}

test("DE-01 detached permission recovery owns both queued replies through final release", async () => {
  await using project = await memoryProject()
  await using outside = await memoryDirectory()
  const file = path.join(outside.path, "contract.txt")
  await fs.writeFile(file, "Permission continuation input")
  const provider = startControlledStreamingProvider()
  const model = { providerID: resultRecoveryModel.providerID, modelID: resultRecoveryModel.id }
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const first = await permissionMessageResult(file)
      const sessionID = first.session.id
      expect(await SessionLoop.resumePermissionContinuation(first.request, { backgroundLoop: true })).toBe("resumed")
      await until(() => provider.promptRequests().length === 1, "recovered reply")
      const generation = SessionPromptOwner.current(sessionID)!.generation
      const messageID = Identifier.ascending("message")
      const queued = SessionPrompt.prompt({
        sessionID, messageID, agent: "coding", author: "user", model,
        parts: [{ type: "text", text: "Confirm the second receipt." }],
      })
      await until(() => MessageStore.hasPendingInput(sessionID), "second input")
      provider.promptRequests()[0]!.release()
      await Promise.race([until(() => provider.promptRequests().length === 2, "second reply"), queued])
      expect(SessionPromptOwner.current(sessionID)?.generation).toBe(generation)
      provider.promptRequests()[1]!.release()
      expect((await queued).info).toMatchObject({ parentID: messageID, finish: "stop" })
      const occupancy = () => SessionPromptState.localPromptOccupancy(sessionID)
      await until(() => occupancy().status === "idle_standby", "settled standby")
      expect(occupancy()).toEqual({ status: "idle_standby", generation })
      await SessionPromptState.retireIdleStandbyPrompts([sessionID])
      expect(occupancy()).toEqual({ status: "unowned" })
      const replies = (await Session.messages({ sessionID })).flatMap(({ info }) =>
        info.role === "assistant" && info.finish === "stop" ? [info.parentID] : [])
      expect(replies).toEqual([first.assistant.parentID, messageID])
    } })
  } finally {
    for (const request of provider.requests) request.release()
    await provider.server.stop(true)
  }
})

test("DE-02 corrected attachment bytes can claim the same channel ingress identity", async () => {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    const model = { providerID: resultRecoveryModel.providerID, modelID: resultRecoveryModel.id }
    await writeControlledProject(project.path, model, provider.apiURL)
    const input = { platform: "slack", channel: "de", thread: "thread", request_id: "corrected", text: "Read this." }
    const file = { filename: "receipt.txt", mime: "text/plain" }
    const valid = { ...file, data: Buffer.from("recorded").toString("base64") }
    const send = (attachments: (typeof file)[]) => post(project.path, "/channel/message", { ...input, attachments })
    const invalid = await send([valid, file])
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ name: "ChannelIngressValidationError", data: { path: "attachments[1]" } })
    const corrected = await send([valid])
    const receipt = await corrected.json()
    expect({ status: corrected.status, receipt }).toMatchObject({ status: 200, receipt: { kind: "panel_response" } })
    await Instance.provide({ directory: project.path, fn: async () => {
      expect(await ChannelIngress.recover({ platform: "slack", requestID: input.request_id })).toEqual(receipt)
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("DE-03 complete proposals preserve Markdown fences and critic prose is inconclusive", async () => {
  const proposal = {
    action: "propose" as const, title: "Example contract", hypothesis: "Examples clarify the expected syntax.",
    tier: 1 as const, edits: [{ path: "guide.md", content: "Example\n```ts\nconst count = 3\n```\n" }],
  }
  expect(RsiEvolutionEngine.parseProposalResponse("  " + JSON.stringify(proposal) + "\n")).toEqual(proposal)
  const approved = { verdict: "approved" as const, notes: "The example is complete." }
  const raw = JSON.stringify(approved)
  await using project = await memoryDirectory()
  await writeControlledProject(project.path, {
    providerID: streamingModelMetadata.providerID, modelID: streamingModelMetadata.id,
  }, "http://127.0.0.1:9/v1")
  using model = await serveModel(streamingModelMetadata, step => step === 1 ? "Example only: " + raw : raw)
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const review = () => RsiEvolutionEngine.streamIndependentCritic({
      scope: "project", projectID, regression: true, unifiedDiff: "+example", aggregate: {}, proposal,
      criticPrompt: "Review the change.",
      conversation: { correlationID: crypto.randomUUID(), operationID: crypto.randomUUID(), scopeKey: "project:" + projectID },
    })
    expect(await review()).toMatchObject({ verdict: "inconclusive" })
    expect(await review()).toEqual(approved)
  } })
})

const questions = [{ header: "Decision", question: "Which revision?", options: [], custom: true }]

test("DE-04/05 explicit question facts bind both waiters to the interrupted terminal occurrence", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const sessionID = (await Session.create({ kind: "assistant", title: "Decision" })).id
    const requestID = Identifier.ascending("question")
    const timeCreated = Date.now()
    const expiry = { origin: "deadline" as const, timeoutMs: 60_000, timeExpires: timeCreated + 60_000 }
    const input = { sessionID, requestID, timeCreated, expiry, questions }
    const pending = await Question.pendingSnapshotReader()
    const first = Question.ask(input)
    await until(() => pending().some(q => q.id === requestID), "live question")
    const second = Question.ask(input)
    const third = Question.ask({ sessionID, requestID, questions })
    await expect(Question.ask({ ...input, timeCreated: timeCreated + 1 })).rejects.toThrow("creation time")
    await expect(Question.ask({ ...input, expiry: null })).rejects.toThrow("expiry contract")
    await expect(Question.ask({ ...input, expiry: { ...expiry, timeExpires: expiry.timeExpires + 1 } }))
      .rejects.toThrow("expiry contract")
    const answers = [["stable"]]
    const decision = { requestID, answers, userInput: { surface: "http.question", text: "stable" } }
    using cut = Question.TestHooks.failAfterNextUserOutboxCommit()
    await expect(Question.reply(decision)).rejects.toThrow("post-commit interruption")
    const terminal = () => Question.publicationFacts({ projectID: Instance.project.id, sessionID, requestID }).terminal!
    const committed = terminal()
    await Bun.sleep(5)
    await Question.reply(decision)
    expect(await Promise.all([first, second, third])).toEqual([answers, answers, answers])
    expect(terminal()).toEqual(committed)
    expect(committed).toMatchObject({
      type: "question.replied", occurrenceID: "bus-occurrence:question-terminal:" + requestID,
      properties: { requestID, answers },
    })
    await expect(Question.reply({ requestID, answers: [["changed"]] })).rejects.toMatchObject({
      name: "QuestionAlreadyResolvedError", data: { requestID, resolution: "replied", timeResolved: committed.properties.timeResolved },
    })
  } })
})

test("DE-04 a contradictory retry settles the surviving waiter with the original rejection", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const sessionID = (await Session.create({ kind: "assistant" })).id
    const requestID = Identifier.ascending("question")
    const pending = await Question.pendingSnapshotReader()
    const outcome = Question.ask({ sessionID, requestID, questions }).catch((error: unknown) => error)
    await until(() => pending().some(q => q.id === requestID), "pending rejection")
    using cut = Question.TestHooks.failAfterNextUserOutboxCommit()
    await expect(Question.reject(requestID, { surface: "http.question", text: "Stop" })).rejects.toThrow("post-commit")
    const { terminal } = Question.publicationFacts({ projectID: Instance.project.id, sessionID, requestID })
    const timeResolved = terminal!.properties.timeResolved
    await expect(Question.reply({ requestID, answers: [["later"]] })).rejects.toMatchObject({
      name: "QuestionAlreadyResolvedError", data: { requestID, resolution: "rejected", timeResolved },
    })
    expect(await outcome).toMatchObject({ name: "QuestionRejectedError", requestID, timeResolved })
  } })
})

test("DE-06 the worktree, lineage and fork event share the pinned primary commit", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const parent = await Session.create({ kind: "assistant" })
    const source = await Session.fork({ sessionID: parent.id, isolation: "worktree" })
    const primary = await runFixtureGit(project.path, ["rev-parse", "HEAD"])
    const alternate = await runFixtureGit(source.directory, ["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Child tip"])
    await runFixtureGit(source.directory, ["merge", "--ff-only", alternate])
    await fs.writeFile(path.join(source.directory, "draft.txt"), "local draft")
    expect(await runFixtureGit(source.directory, ["rev-parse", "HEAD"])).toBe(alternate)
    const fork = await Session.fork({ sessionID: source.id, isolation: "worktree" })
    expect(await runFixtureGit(fork.directory, ["rev-parse", "HEAD"])).toBe(primary)
    expect(Session.forkLineage(fork.metadata)).toMatchObject({ worktreeBaseCommit: primary, worktreeSourceDirty: true })
    expect(SessionEventLog.list(fork.id).map(e => e.payload)).toContainEqual(expect.objectContaining({
      control_kind: "session_forked", worktree_base_commit: primary, worktree_source_dirty: true,
    }))
  } })
})

for (const phase of ["checkout", "startup"] as const) {
  test("DE-07 cancelled fork preserves the exact " + phase + " readiness disposition", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant" })
      const controller = new AbortController()
      const reason = new Error("cancel " + phase)
      let occurrenceID = ""
      const method = phase === "checkout" ? "markCreated" : "markStartupStarted"
      const mark = WorktreeReadiness[method]
      const cut = spyOn(WorktreeReadiness, method).mockImplementation(async (id: string) => {
        await mark(id)
        occurrenceID = id
        controller.abort(reason)
      })
      try {
        await expect(Session.fork({ sessionID: source.id, isolation: "worktree", signal: controller.signal }))
          .rejects.toBe(reason)
        const readiness = await WorktreeReadiness.read(occurrenceID)
        if (phase === "startup") {
          expect(readiness).toMatchObject({
            id: occurrenceID, checkedOut: true, startupStarted: true, outcome: "committed",
            recovery: { kind: "startup_outcome_unknown", occurrenceID },
          })
        } else {
          const reused = await WorktreeReadiness.inspect({
            directory: readiness.directory, projectID: Instance.project.id, projectGeneration: Instance.projectGeneration,
          })
          expect(reused?.id).toBe(occurrenceID)
          expect(await runFixtureGit(readiness.directory, ["rev-parse", "HEAD"])).toBe(
            await runFixtureGit(project.path, ["rev-parse", "HEAD"]),
          )
        }
      } finally {
        cut.mockRestore()
      }
    } })
  })
}

test("DE-08 a full fork inherits the ordered checklist captured with its transcript", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const sessionID = (await Session.create({ kind: "assistant" })).id
    const todos = ["Review", "Ship"].map(content => ({ content, status: "pending" as const, priority: "high" as const }))
    const newer = [{ ...todos[1]!, content: "New goal" }]
    await TodoStore.update({ sessionID, todos })
    const overlay = EffectiveConfig.overlay
    const cut = spyOn(EffectiveConfig, "overlay").mockImplementationOnce(async input => {
      await TodoStore.update({ sessionID, todos: newer })
      return overlay(input)
    })
    try {
      const fork = await Session.fork({ sessionID })
      expect(TodoStore.get(sessionID)).toEqual(newer)
      expect(TodoStore.get(fork.id)).toEqual(todos)
    } finally {
      cut.mockRestore()
    }
  } })
})

test("DE-09 correlated replay preserves the first dispatch after the member name becomes ambiguous", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Roster" })
    const sessionID = requireTask(taskID).session_id!
    await Session.mergeMetadata({ sessionID, patch: { taskConfigSnapshot: { prompt_profile: { active: "base" } } } })
    const dispatchScout = async () => {
      const target = "goal-workload-analyst"
      const child = await Session.create({ kind: target, parentID: sessionID, title: "Scout" })
      const adapterInput = { goal_ids: [], reason: "Assess workload" }
      const origin = createDispatchLineageOrigin({
        taskID, orchestratorSessionID: sessionID, orchestratorMessageID: Identifier.ascending("message"),
        toolPartID: Identifier.ascending("part"), toolCallID: Identifier.ascending("call"), toolName: "dispatch_agents",
        collectionMemberIndex: 0, collectionMemberCount: 1, targetAgentID: target,
        projectedWorkerIdentity: {
          agentID: target, baseRole: target, sessionKind: target, dispatchAdapterID: "workload_analysis",
          runtimeTemplateABIVersion: 1, dispatchAdapterABIVersion: 1, projectionHash: "b".repeat(64),
        },
        workScope: { kind: "task" }, deliverySliceRevisionIDs: [], workflowNodeID: null, adapterInput,
        workflowBinding: selectedWorkflowBinding({ workflowID: null, projection: {
          virtualWorkflows: {}, packageRevision: { scope: "built_in", projectID: null, namespace: "builtin",
            id: "base", version: "2026.08.06.1", packageDigest: "a".repeat(64) },
        } }),
      })
      const dispatch = { origin, childSessionID: child.id }
      materializeTestDispatchCreatorOccurrence(dispatch, { toolName: "dispatch_agents", toolInput: {
        team: [{ name: "scout", target, responsibility: "Inspect", boundary: "Read", expected_result: "Report", depends_on: [] }],
        dispatches: [{ dispatch: { target, work_scope: { kind: "task" }, turn: { kind: "initial", use_worktree: false, input: adapterInput } } }],
      } })
      recordTestDispatchLineage(dispatch)
      return child.id
    }
    const original = await dispatchScout()
    const input = {
      taskID, sessionID, senderAgentID: "orchestrator", recipientType: "member", recipientMemberName: "scout",
      kind: "question", body: "Which goal?", subject: "Workload", correlationID: "roster-invocation",
    } as const
    const first = recordTeamMessage(input)
    const later = await dispatchScout()
    expect(resolveTaskDispatchMembers(taskID).roster.map(member => member.memberName)).toEqual(["scout", "scout"])
    expect(recordTeamMessage(input)).toEqual({ ...first, createdNow: false })
    expect(first.item.recipientSessionID).toBe(original)
    expect(() => recordTeamMessage({ ...input, recipientSessionID: later })).toThrow("replay payload drift")
    expect(() => recordTeamMessage({ ...input, body: "Different question" })).toThrow("replay payload drift")
  } })
})

test("DE-10 legacy project skills migrate intact across restart, replacement and removal", async () => {
  await using project = await memoryProject()
  const root = path.join(project.path, ".opencorvus", "skill")
  const old = path.join(root, "my-tool")
  const current = path.join(root, importedSkillDirectoryName("My Tool"))
  const document = (name: string, body = "Instructions") =>
    `---\nname: "${name}"\ndescription: "Review the project"\n---\n${body}\n`
  await fs.mkdir(old, { recursive: true })
  await fs.writeFile(path.join(old, "SKILL.md"), document("My Tool"))
  await fs.writeFile(path.join(old, "notes.txt"), "retain local notes")
  const installed = { kind: "path", source: path.join(old, "SKILL.md"), installed_at: Date.now() }
  await fs.writeFile(path.join(old, MANIFEST), JSON.stringify(installed))
  const source = path.join(current, "SKILL.md")
  const inventory = async () => (await SkillManager.installed()).find(skill => skill.name === "My Tool")
  await Instance.provide({ directory: project.path, fn: async () => {
    // Simulate a pre-upgrade stop after the whole tree was installed but
    // before the v1 journal recorded publication and configuration.
    const operationID = crypto.randomUUID()
    await SkillManager.withCatalogMutationOwner(async () => {
      await SkillReplacementPublication.record({
        operationID, timeCreated: Date.now(), configuration: { kind: "none" }, requireExisting: false,
        globalConfigBeforeRevision: await globalConfigRevision(),
        targets: [{
          name: "My Tool", target: old, staging: replacementStaging(old, operationID, 0),
          backup: replacementBackup(old, operationID, 0), beforeDigest: null,
          afterDigest: await SkillReplacementPublication.digest(old),
        }],
      })
    })
    expect(await inventory()).toMatchObject({ dir: current, source, writable: true })
    expect((await SkillReplacementPublication.all()).find(entry => entry.operationID === operationID))
      .toMatchObject({ terminal: "committed", published: true })
    expect(JSON.parse(await fs.readFile(path.join(current, MANIFEST), "utf8"))).toEqual({
      ...installed, source, directory_version: 2,
    })
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory: project.path, fn: async () => {
    expect(await inventory()).toMatchObject({ dir: current, source })
    expect(await fs.readFile(path.join(current, "notes.txt"), "utf8")).toBe("retain local notes")
    const content = document("My Tool", "Updated instructions")
    expect(await SkillManager.importFile({ filename: "SKILL.md", content })).toMatchObject({ source })
    expect(await fs.readFile(source, "utf8")).toBe(content)
    expect(await SkillManager.remove({ kind: "path", source })).toBe(true)
    const pair = await SkillManager.importFile({ files: [
      { path: "one/SKILL.md", content: document("Echo") },
      { path: "two/SKILL.md", content: document("echo") },
    ] })
    expect(new Set(pair.sources).size).toBe(2)
    expect(pair.sources).toContain(path.join(root, "echo", "SKILL.md"))
    expect((await SkillManager.installed()).filter(s => pair.sources.includes(s.location)).map(s => s.name).sort())
      .toEqual(["Echo", "echo"])
  } })
})

test("DE-11 read batches account for empty directories, empty files and delivered continuation cursors", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const sessionID = (await Session.create({ kind: "assistant" })).id
    const ctx: Tool.Context = {
      sessionID, messageID: Identifier.ascending("message"), callID: Identifier.ascending("call"),
      agent: "coding", abort: new AbortController().signal, messages: [], metadata() {},
      executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID, directory: project.path },
      executionSurface: Tool.executionSurface(["read"], []),
    }
    const empty = path.join(project.path, "empty")
    const zero = path.join(project.path, "zero.txt")
    const file = path.join(project.path, "large.txt")
    await fs.mkdir(empty)
    await fs.writeFile(zero, "")
    await fs.writeFile(file, "first\nsecond\nthird")
    const reader = await ReadTool.init()
    const mixed = await reader.execute({ files: [empty, zero, { filePath: file, limit: 2 }] }, ctx)
    expect(mixed.metadata).toMatchObject({ nextPages: [null, null, { offset: 3 }], truncated: true })
    expect(Buffer.byteLength(mixed.output)).toBeLessThanOrEqual(51_200)
    const deep = path.join(project.path, ...Array.from({ length: 20 }, () => "界".repeat(55)))
    await fs.mkdir(deep, { recursive: true })
    await expect(reader.execute({ files: Array<string>(16).fill(deep) }, ctx)).rejects.toThrow("51200-byte budget")
  } })
})

test("DE-12/13 task trace indexes deduplicate independently and only referenced blobs consume bytes", async () => {
  await using directory = await memoryDirectory()
  const env = ["OPENCORVUS_AGENT_TRACE_DIR", "OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES",
    "OPENCORVUS_AGENT_TRACE_BLOB_MAX_BYTES", "OPENCORVUS_AGENT_TRACE_TASK_BLOB_MAX_BYTES"]
  const saved = env.map(key => process.env[key])
  const first = Identifier.ascending("task")
  const second = Identifier.ascending("task")
  const model = { providerID: "local", modelID: "helper" }
  const emit = (taskID: string, requestRef: string) =>
    AgentTrace.recordHelperLLMCall({ taskID, agentName: "shared", model, requestRef, outcome: "success" })
  const tracePath = (id: string, ...parts: string[]) =>
    ProjectRuntimePaths.taskAbsoluteFromRuntimeRoot(directory.path, id, "trace", ...parts)
  try {
    process.env.OPENCORVUS_AGENT_TRACE_DIR = directory.path
    process.env.OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES = "1024"
    process.env.OPENCORVUS_AGENT_TRACE_BLOB_MAX_BYTES = "16384"
    process.env.OPENCORVUS_AGENT_TRACE_TASK_BLOB_MAX_BYTES = "16384"
    for (const id of [first, second, first, second]) emit(id, "shared")
    for (const id of [first, second]) {
      const records = (await fs.readFile(tracePath(id, "_index.jsonl"), "utf8")).trim().split("\n").map(s => JSON.parse(s))
      expect(records).toMatchObject([{ kind: "domain_open", agentName: "shared", taskID: id }])
    }
    const before = AgentTrace.metricsSnapshot()
    const large = "z".repeat(4096)
    const bytes = Buffer.byteLength(JSON.stringify({ model, requestRef: large, outcome: "success" }))
    const envelope = { ts: Date.now(), kind: "helper_llm_call", domain: AgentTrace.NON_SESSION_DOMAIN,
      taskID: first, agentName: "shared", payload: { tracePayloadTruncated: true, reason: "event_limit", bytes }, traceBounded: true }
    const minimum = Buffer.byteLength(JSON.stringify(envelope))
    process.env.OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES = String(minimum - 1)
    emit(first, "x".repeat(4096))
    process.env.OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES = String(minimum + 5)
    emit(first, "y".repeat(4096))
    expect(AgentTrace.readTaskEvents(first).at(-1)?.payload).toEqual(envelope.payload)
    process.env.OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES = "1024"
    emit(first, large)
    const ref = AgentTrace.readTaskEvents(first).at(-1)?.payload?.tracePayloadRef as { sha256: string; bytes: number }
    const blobs = tracePath(first, "blobs")
    expect(await fs.readdir(blobs)).toEqual([ref.sha256 + ".json"])
    expect(JSON.parse(await fs.readFile(path.join(blobs, ref.sha256 + ".json"), "utf8"))).toEqual({
      model, requestRef: large, outcome: "success",
    })
    expect(AgentTrace.metricsSnapshot()).toMatchObject({
      eventsWritten: before.eventsWritten + 2, blobRefs: before.blobRefs + 1,
      truncatedPayloads: before.truncatedPayloads + 1, blobBytesWritten: before.blobBytesWritten + bytes,
    })
  } finally {
    for (const [index, key] of env.entries()) {
      if (saved[index] === undefined) delete process.env[key]
      else process.env[key] = saved[index]
    }
  }
})

test("DE-14 interaction replies and rejections expose conflicting, abandoned and expired decisions", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    EngineService.init()
    const document = await documentFor(project.path)
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Task decisions" })
    const sessionID = requireTask(taskID).session_id!
    for (const state of ["answered", "abandoned", "expired"]) {
      const requestID = Identifier.ascending("question")
      const result = Question.ask({ sessionID, requestID, questions, timeoutMs: state === "expired" ? 1000 : 60_000 })
        .catch((error: Error) => error.name)
      await until(() => !!findInteractionByExternal(requestID), "task question")
      const base = "/interaction/" + findInteractionByExternal(requestID)!.id
      if (state === "answered") {
        const answer = await post(project.path, base + "/reply", { answers: [["one"]] })
        expect({ status: answer.status, body: await answer.json() }).toMatchObject({ status: 200, body: { status: "answered" } })
        expect(await result).toEqual([["one"]])
      } else if (state === "abandoned") {
        await Question.abandon({ requestID, error: new Error("owner retired") })
        expect(await result).toBe("Error")
      } else {
        expect(await result).toBe("QuestionExpiredError")
      }
      const [status, name] = state === "answered" ? [409, "QuestionAlreadyResolvedError"]
        : state === "abandoned" ? [410, "QuestionRequestAbandonedError"] : [400, "QuestionAnswerValidationError"]
      for (const action of ["reply", "reject"]) {
        const response = await post(project.path, base + "/" + action, action === "reply" ? { answers: [["two"]] } : {})
        const actual = { status: response.status, body: await response.json() }
        expect(actual).toMatchObject({ status, body: { name } })
        conforms(document, "interaction." + action, actual)
      }
    }
  } })
})

test("DE-15 side chat retries identify the deleted occurrence and fresh requests create a conversation", async () => {
  await using project = await memoryProject()
  const parent = await Instance.provide({ directory: project.path, fn: () => Session.create({ kind: "assistant" }) })
  const create = (requestID: string) => post(project.path, "/session/" + parent.id + "/side-chat", { requestID })
  const created = await create("first")
  expect(created.status).toBe(200)
  const { id } = await created.json() as { id: string }
  await Instance.provide({ directory: project.path, fn: () => EngineService.deleteSession(id, { projectID: parent.projectID }) })
  const retry = await create("first")
  expect(retry.status).toBe(410)
  const body = await retry.json()
  expect(body).toMatchObject({ name: "ProjectConversationCreationUnavailableError", data: { sessionID: id } })
  const document = await documentFor(project.path)
  for (const operation of ["session.fork", "session.createSideChat"]) {
    conforms(document, operation, { status: retry.status, body })
  }
  const fresh = await create("second")
  expect(fresh.status).toBe(200)
  expect(await fresh.json()).toMatchObject({ metadata: { sideChat: { sourceSessionID: parent.id } } })
})
