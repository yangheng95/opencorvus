import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { EngineTaskTable } from "@/engine/engine.sql"
import { insertTaskProcessBinding, prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { SessionEventLog } from "@/session/event-log"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { Database, sql } from "@/storage/db"
import { ToolResultDelivery } from "@/tool/execution-mode"
import { Tool } from "@/tool/tool"
import { WriteTool } from "@/tool/write"
import { configurePermissionProject } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

afterEach(resetMemoryDatabase)

function invocation(sessionID: string, toolName: string, args: unknown) {
  return {
    projectID: Instance.project.id, sessionID, messageID: Identifier.ascending("message"),
    toolCallID: Identifier.ascending("call"), providerKind: "builtin" as const, providerID: "builtin", toolName, args,
  }
}

async function write(sessionID: string, filePath: string, options?: { taskID?: string; afterAdmission?: () => Promise<void> }) {
  const args = { filePath, content: "delivered\n" }
  const request = invocation(sessionID, "write", args)
  const taskID = options?.taskID
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID, projectID: request.projectID, expected: taskID ? { kind: "task", taskID } : { kind: "conversation" },
  })
  const tool = await WriteTool.init()
  await PermissionAuthority.authorizeAndExecute(request, async () => {
    await options?.afterAdmission?.()
    return tool.execute(args, {
      sessionID, messageID: request.messageID, callID: request.toolCallID, agent: "coding",
      abort: AbortSignal.timeout(30000), messages: [], metadata() {}, executionAuthority,
      executionSurface: Tool.executionSurface(["write"], []),
    })
  })
  expect(await fs.readFile(filePath, "utf8")).toBe(args.content)
}

const workspaceConfig = { permission_mode: "full_access", sandbox: { mode: "workspace-write" } } as const

test("full access records only executable workspace approvals across edit, write and patch moves", async () => {
  await using project = await memoryProject("preflight")
  await using external = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch(workspaceConfig)
    const { id } = await Session.create({ kind: "assistant" })
    const filePath = path.join(external.path, "result.txt")
    await write(id, path.join(project.path, "result.txt"))
    for (const [name, args] of [
      ["edit", { filePath, oldString: "a", newString: "b" }],
      ["write", { filePath, content: "b" }],
      ["apply_patch", { patchText: `*** Begin Patch\n*** Update File: packages/opencorvus/result.txt\n*** Move to:${filePath}\n@@\n-delivered\n+b\n*** End Patch` }],
    ] as const) {
      await expect(PermissionAuthority.authorizeAndExecute(invocation(id, name, args), async () => "admitted"))
        .rejects.toMatchObject({ name: "SandboxWriteDeniedError", mode: "workspace-write", code: "SANDBOX_WRITE_DENIED", targetPath: filePath })
    }
    await expect(write(id, path.join(project.path, ".env"))).rejects.toBeInstanceOf(Sandbox.SandboxWriteDeniedError)
    const decisions = SessionEventLog.list(id).filter(event => event.kind === "permission_decision")
    expect(decisions.map(event => event.payload)).toEqual([
      expect.objectContaining({ event_type: "allowed_once", tool: "write", actor_id: "full-access-policy" }),
    ])
    const ledger = Database.use(db => db.all(sql`
      SELECT event_type FROM permission_ledger WHERE request_id IN (
        SELECT request_id FROM permission_ledger WHERE session_id=${id}
      ) ORDER BY rowid`))
    expect(ledger).toEqual([{ event_type: "requested" }, { event_type: "allowed_once" }, { event_type: "stale" }])
  } })
})

test("assigned build directory and Task-owned design skeleton pass admission and actual file execution", async () => {
  await using project = await memoryProject("scoped-writes")
  await using assigned = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch(workspaceConfig)
    const build = await Session.createNext({ kind: "build", directory: assigned.path })
    await write(build.id, path.join(assigned.path, "build.txt"))
    await expect(write(build.id, path.join(project.path, "other.txt"))).rejects.toMatchObject({
      code: "SANDBOX_WRITE_DENIED", mode: "workspace-write",
    })
    const root = await Session.create({ kind: "root" })
    const taskID = Identifier.ascending("task")
    const binding = await prepareTaskProcessBinding({
      mode: "native", taskID, projectID: root.projectID, rootDirectory: project.path,
      packageRevisionSHA256: "a".repeat(64), timeCreated: Date.now(),
    })
    Database.immediateTransaction(db => {
      db.insert(EngineTaskTable).values({
        id: taskID, project_id: root.projectID, session_id: root.id, source: "test", product_pillar: "code",
        title: "Design", request: "Write design skeleton", time_created: Date.now(),
      }).run()
      insertTaskProcessBinding({ db, payload: binding })
    })
    const designer = await Session.create({ kind: "frontend-design", parentID: root.id })
    const paths = ProjectRuntimePaths.frontendDesignPaths(project.path, taskID)
    await write(designer.id, path.join(ProjectRuntimePaths.frontendDesignSkeletonDir(paths), "tokens.css"), { taskID })
    await expect(write(designer.id, path.join(paths.absoluteDir, "sibling.css"), { taskID }))
      .rejects.toMatchObject({ code: "SANDBOX_WRITE_DENIED", mode: "workspace-write" })
  } })
})

test("configured writable roots are honored while execution rechecks a newly linked ancestor", async () => {
  await using project = await memoryProject("late-link")
  await using allowed = await memoryDirectory()
  await using external = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({
      ...workspaceConfig, sandbox: { ...workspaceConfig.sandbox, extra_writable_paths: [allowed.path] },
    })
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    await write(sessionID, path.join(allowed.path, "export.txt"))
    const parent = path.join(project.path, "generated")
    await expect(write(sessionID, path.join(parent, "late.txt"), {
      afterAdmission: () => fs.symlink(external.path, parent, process.platform === "win32" ? "junction" : "dir"),
    })).rejects.toMatchObject({
      code: "SANDBOX_WRITE_DENIED", targetPath: path.join(external.path, "late.txt"),
    })
  } })
})

const model = { providerID: "wake-source", modelID: "test-model" }

test("tool context and other participants retain distinct input counts in both scorecard projections", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    for (const payload of [{ author: "user" }, { sourceKind: "tool_context" }, { author: "hook" }]) {
      SessionEventLog.append({ sessionID, refID: Identifier.ascending("message"), kind: "user_input", payload })
    }
    const events = SessionEventLog.list(sessionID)
    const score = SessionEventLog.evaluateHarnessScorecard(sessionID)
    expect(score).toEqual(SessionEventLog.evaluateHarnessScorecard(sessionID, events))
    expect(score).toMatchObject({ userTurns: 1, systemParticipantTurns: 2, processTurns: 1 })
    expect(SessionEventLog.formatHarnessScorecard(score)).toContain("1 human / 2 system participants (1 process)")
  } })
})

async function completedReply(sessionID: string, parentID: string) {
  const id = Identifier.ascending("message")
  await Session.updateMessage({
    id, sessionID, parentID, role: "assistant", author: "assistant", agent: "coding", ...model,
    time: { created: Date.now(), completed: Date.now() }, finish: "stop",
    path: { cwd: Instance.directory, root: Instance.worktree }, cost: 0,
    tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  return id
}

function register(sessionID: string, messageID: string, id: string) {
  const process = BackgroundProcessRegistry.register({
    sessionID, id, pid: null, command: "check", description: "Check build", cwd: Instance.directory,
    stop: async () => 0, onExited: BackgroundWakeup.bindProcessSettlement({ sessionID, messageID }),
  })
  process.append(`result for ${id}`)
  return process
}

async function pending(sessionID: string, count: number) {
  const limit = AbortSignal.timeout(5000)
  while (SessionInbox.pendingCount(sessionID) < count) {
    limit.throwIfAborted()
    await Bun.sleep(10)
  }
  return SessionInbox.state(sessionID).nextTurn
}

test("concurrent process completions retain independent receipts, attribution and synchronous delivery", async () => {
  await using project = await memoryProject("process-attribution")
  await configurePermissionProject(project.path, model, "http://127.0.0.1:1/v1")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant" })
    const sessionID = session.id
    const userID = Identifier.ascending("message")
    await Session.updateMessage({
      id: userID, sessionID, role: "user", author: "user", agent: "coding", time: { created: Date.now() }, model,
    })
    const messageID = await completedReply(sessionID, userID)
    const abort = SessionPromptState.start(sessionID, project.path)
    if (!abort) throw new Error("Missing prompt owner")
    try {
      const first = register(sessionID, messageID, "bg_collected")
      const second = register(sessionID, messageID, "bg_actionable")
      first.markExited(0)
      second.markExited(7)
      const notices = await pending(sessionID, 2)
      const collected = notices.find(entry => entry.requestID === "process-settled:bg_collected")!
      const actionable = notices.find(entry => entry.requestID === "process-settled:bg_actionable")!
      expect(actionable).toMatchObject({
        author: "process", sourceKind: "tool_context", lane: "next_turn",
        metadata: { backgroundWakeup: { kind: "process", processID: "bg_actionable", exitCode: 7 } },
      })
      expect(actionable.textPreview).toContain(`origin_message_id="${messageID}"`)
      expect(actionable.textPreview).toContain("result for bg_actionable")
      expect(actionable.textPreview).toContain("already reported")
      const delivery = new ToolResultDelivery()
      const page = await BackgroundProcessRegistry.readOutput({ sessionID, processID: "bg_collected", delivery })
      expect(page).toMatchObject({ output: "result for bg_collected", snapshot: { status: "exited", exitCode: 0 } })
      expect(SessionInbox.requestOccurrence(sessionID, collected.requestID!)).toMatchObject({ disposition: "pending" })
      delivery.delivered()
      expect(SessionInbox.requestOccurrence(sessionID, collected.requestID!)).toMatchObject({ disposition: "cancelled" })
      expect(await claimAndAdmitSessionInbox({
        session, target: "next_turn", ownerGeneration: SessionPromptOwner.current(sessionID)!.generation, abort,
      })).toBe(true)
      expect(SessionInbox.requestOccurrence(sessionID, actionable.requestID!)).toMatchObject({ disposition: "admitted" })
      const inputs = SessionEventLog.list(sessionID).filter(event => event.kind === "user_input")
      expect(inputs.map(event => event.payload.author)).toEqual(["user", "process"])
      await completedReply(sessionID, inputs[1]!.ref_id)
      const events = SessionEventLog.list(sessionID)
      expect(SessionEventLog.projectSummary(events).counts.user_input).toBe(2)
      const score = SessionEventLog.evaluateHarnessScorecard(sessionID)
      expect(score).toEqual(SessionEventLog.evaluateHarnessScorecard(sessionID, events))
      expect(score).toMatchObject({
        userTurns: 1, systemParticipantTurns: 1, processTurns: 1, assistantTurns: 2, avgAssistantTurnsPerUserTurn: 2,
      })
      const observations = Database.use(db => db.all(sql`
        SELECT json_extract(result,'$.inputTurns.userTurns') human, json_extract(result,'$.inputTurns.processTurns') process,
          json_extract(result,'$.terminal') terminal FROM rsi_operation
        WHERE kind='observe' AND json_extract(request,'$.sessionID')=${sessionID} ORDER BY rowid`))
      expect(observations).toEqual([
        { human: 1, process: 0, terminal: "completed" }, { human: 0, process: 1, terminal: "completed" },
      ])
    } finally {
      await SessionPromptState.finish(sessionID, abort, project.path)
    }
  } })
})

test("a reopened Mission retains the current process receipt across instance and database restart", async () => {
  await using project = await memoryProject("reopened-process")
  const receipt = await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, missionID } = await ensureMissionSession({
      missionID: "process-reopen", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const origin = () => completedReply(sessionID, SessionEventLog.list(sessionID).findLast(event => event.kind === "user_input")!.ref_id)
    await openMissionThroughRealWake({ sessionID, missionID, source: "mission.dispatch", requestID: "start" })
    const prior = register(sessionID, await origin(), "bg_prior")
    await closeMissionExecutionOperation({
      sessionID, missionID, source: "mission.abort", requestID: "stop",
      provenance: { kind: "request", surface: "api", reason: "Stop this Mission occurrence" },
    })
    await openMissionThroughRealWake({ sessionID, missionID, source: "mission.wake", requestID: "reopen" })
    const current = register(sessionID, await origin(), "bg_current")
    const abort = SessionPromptState.start(sessionID, project.path)
    if (!abort) throw new Error("Missing Mission owner")
    try {
      prior.markExited(0)
      current.markExited(0)
      const notices = await pending(sessionID, 1)
      expect(notices.map(item => item.requestID)).toEqual(["process-settled:bg_current"])
      return { sessionID, itemID: notices[0]!.id }
    } finally {
      await SessionPromptState.finish(sessionID, abort, project.path)
    }
  } })
  await Instance.disposeAll()
  Database.close()
  await Instance.provide({ directory: project.path, fn: async () => {
    expect(SessionInbox.state(receipt.sessionID).nextTurn).toMatchObject([{
      id: receipt.itemID, requestID: "process-settled:bg_current", sourceKind: "tool_context", author: "process",
      metadata: { backgroundWakeup: { processID: "bg_current", exitCode: 0 } },
    }])
  } })
})
