import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { AgentToolPool } from "../src/agent/tool-pool-contract"
import { applyRightSidebarConversationPromptOverlay, createRightSidebarConversationSession } from "../src/chat/session"
import { formatCliFailure } from "../src/cli/error"
import { CodingCli } from "../src/coding-cli"
import { NativeCuaComputerBackend, type ComputerBackend, type RawWindowRecord } from "../src/computer-use/backend"
import { discoverTargets } from "../src/computer-use/observation-reader"
import { ComputerDiscoverParamsSchema, DEFAULT_COMPUTER_USE_CONFIG } from "../src/computer-use/protocol"
import { Config } from "../src/config/config"
import { controlPromptProjection, withControlPromptContext } from "../src/control/prompt"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { MISSION_PANEL_LEAF_TOOL_IDS } from "../src/panel/action-ids"
import { panelActionSetForActor } from "../src/panel/capability"
import { Instance } from "../src/project/instance"
import { Question } from "../src/question"
import { SubagentRuntime } from "../src/runtime/subagent-runtime"
import { Session } from "../src/session"
import { SessionPrompt } from "../src/session/prompt"
import { Database } from "../src/storage/db"
import { TerminalProfile } from "../src/system-terminal/profile"
import { DelegateAgentTool } from "../src/tool/delegate-agent"
import { SearchCodeTool } from "../src/tool/grep"
import { Tool } from "../src/tool/tool"
import { resolveExecutableFile } from "../src/util/which"
import { configurePermissionProject, startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function context(sessionID: string): Promise<Tool.Context> {
  return {
    sessionID, agent: "coding", messageID: "wave7c-message", callID: "wave7c-call",
    messages: [], abort: new AbortController().signal, metadata() {},
    executionSurface: Tool.executionSurface(["delegate_agent", "search_code"], []),
    executionAuthority: await resolveSessionExecutionAuthority({
      sessionID, projectID: Instance.project.id, expected: { kind: "conversation" },
    }),
  }
}

const model = { providerID: "wave7c", modelID: "session-prompt-owner-model" }

function providerTools(body: unknown) {
  const request = body as { stream: boolean; tools: { function: { name: string } }[] }
  expect(request.stream).toBe(true)
  return request.tools.map(tool => tool.function.name).sort()
}

test.each(["panel", "gateway", "slack"] as const)("F-09 Control dispatch and streamed tools on %s", async surface => {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ name: "panel_query_task", arguments: {}, id: "control-query" }],
  })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Task query" })
      const allowed = [...panelActionSetForActor("control_agent", surface)].map(action => "panel_" + action).sort()
      await withControlPromptContext(session.id, { surface, allowCreate: true }, async () => {
        const projection = controlPromptProjection("control", session.id)!
        expect(Object.keys(projection.tools).filter(id => projection.tools[id]).sort()).toEqual(allowed)
        expect([...projection.system[0].matchAll(/^- (panel_\w+):/gm)].map(match => match[1]).sort()).toEqual(allowed)
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "control", model,
          parts: [{ type: "text", text: "Show my current tasks" }],
        })
      })
      const requests = provider.promptRequests()
      expect(requests.length).toBe(2)
      for (const { body } of requests) expect(providerTools(body)).toEqual(["capability_search", ...allowed])
      const messages = await Session.messages({ sessionID: session.id })
      expect(messages.flatMap(row => row.parts).find(part => part.type === "tool" && part.callID === "control-query"))
        .toMatchObject({ tool: "panel_query_task", state: { status: "completed" } })
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("F-09 Mission receives its full independent dispatch set", () => {
  const mission = [...panelActionSetForActor("mission", "panel")].map(action => "panel_" + action)
  expect(mission.sort()).toEqual([...MISSION_PANEL_LEAF_TOOL_IDS].sort())
})

test.each(["chat", "work"] as const)("F-14 %s advertises its exact handoffs and delivers the operator decision", async agent => {
  await using project = await memoryProject()
  const target = agent === "chat" ? "work" : "mission"
  const tool = "panel_wake_" + target
  const reason = "Continue in " + target + "?"
  const expected = [
    "expert_squad_inspect", "query_task", "query_task_artifacts", "create_task", "wake_mission",
    ...(agent === "chat" ? ["wake_work"] : []), "send_task_message", "respond_interaction", "cancel_task",
    "update_checks", "select_workspace", "update_goal", "delete_goal",
  ].map(action => "panel_" + action).sort()
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [
      { id: "catalog-a", name: "capability_search", arguments: { queries: expected.slice(0, 7) } },
      { id: "catalog-b", name: "capability_search", arguments: { queries: expected.slice(7) } },
      { id: "handoff", name: tool, arguments: { reason, request: "Prepare a brief" } }],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await createRightSidebarConversationSession(agent, { title: "Handoff" })
      const panels = (ids: string[]) => ids.filter(name => name.startsWith("panel_")).sort()
      expect(panels(AgentToolPool.assignment(agent).global)).toEqual(expected)
      const input = applyRightSidebarConversationPromptOverlay({
        author: "user" as const, model, tools: { panel_wake_work: true, panel_wake_mission: false },
        parts: [{ type: "text" as const, text: "Prepare a brief" }],
      }, { experience: agent })
      expect(panels(Object.keys(input.tools).filter(name => input.tools[name]))).toEqual(expected)
      const asked = Promise.withResolvers<Question.Request>()
      const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id) asked.resolve(properties)
      })
      try {
        const turn = SessionPrompt.prompt({ ...input, sessionID: session.id })
        const decision = await Promise.race([asked.promise, turn.then(() => undefined)])
        if (decision) {
          await Question.reply({ requestID: decision.id, answers: [["no"]] })
          expect(decision.questions[0].question).toBe(reason)
        }
        await turn
      } finally {
        stop()
      }
      expect(panels(providerTools(provider.promptRequests()[2].body))).toEqual(expected)
      const parts = (await Session.messages({ sessionID: session.id })).flatMap(row => row.parts)
      const handoff = parts.find(part => part.type === "tool" && part.callID === "handoff")
      if (handoff?.type !== "tool" || handoff.state.status !== "completed") throw Error("Expected completed handoff")
      expect(JSON.parse(handoff.state.output).kind).toEqual(target + "_declined")
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("F-20 coding and terminal profiles admit the same quoted executable, environment and file types", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "plain.txt")
  await fs.writeFile(file, "plain text", { mode: 0o600 })
  const binary = path.basename(process.execPath)
  const env = { PATH: path.dirname(process.execPath), PATHEXT: ".EXE" }
  const quoted = '"' + process.execPath + '"'
  expect(resolveExecutableFile(quoted, env)).toBe(process.execPath)
  expect(resolveExecutableFile(binary, env)).toBe(process.execPath)
  const variable = "OPENCORVUS_CODING_CLI_CODEX_BIN"
  const original = process.env[variable]
  try {
    process.env[variable] = quoted
    expect(CodingCli.resolve("codex").command).toBe(process.execPath)
    for (const invalid of [project.path, file]) {
      process.env[variable] = invalid
      expect(() => CodingCli.resolve("codex")).toThrow(CodingCli.ConfigError)
    }
  } finally {
    if (original === undefined) delete process.env[variable]
    else process.env[variable] = original
  }
  await Instance.provide({ directory: project.path, fn: async () => {
    const profile = (command: string) => ({ command, label: "Shell", env, args: [] })
    await Config.updateProjectPatch({ terminal: { default_profile_id: "ok", profiles: {
      ok: profile(binary), quoted: profile(quoted), dir: profile(project.path), text: profile(file),
      ...(process.platform === "win32" && { excluded: { ...profile(quoted), env: { PATHEXT: ".CMD" } } }),
    } } })
    const list = await TerminalProfile.list()
    for (const { id, available } of list.profiles) {
      if (["ok", "quoted"].includes(id)) {
        expect((await TerminalProfile.resolve(id)).command).toBe(process.execPath)
      } else {
        expect(available).toBe(false)
        await expect(TerminalProfile.resolve(id)).rejects.toThrow(TerminalProfile.ConfigError)
      }
    }
  } })
  const shells = ["bash", "zsh", "fish"]
  const generated = TerminalProfile.createSystemTerminalProfilesForTest({
    platform: "darwin", env: { SHELL: '"/custom/fish"', PATH: "/bin" },
    resolveCommand: (command, env) => path.posix.resolve(env.PATH!, command),
  })
  expect(shells.map(name => generated?.profiles?.[name].command)).toEqual(["/bin/bash", "/bin/zsh", "/custom/fish"])
})

test.each(["index.ts", "overlay-server.ts"])("F-41 %s can query a live server with unusable local storage", async entry => {
  await using project = await memoryProject()
  const blockedRoot = path.join(project.path, "blocked-root")
  await fs.writeFile(blockedRoot, "A file cannot be used as a runtime directory")
  const { Server } = await import("../src/server/server")
  const app = Server.App()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => app.fetch(request) })
  try {
    for (const [command, flag] of [["list", "--url"], ["ls", "--attach"], ["list", "environment"], ["list", "local"]]) {
      const env: NodeJS.ProcessEnv = {
        ...process.env, OPENCORVUS_LANG: "en-US", OPENCORVUS_HOME: blockedRoot,
        OPENCORVUS_URL: flag === "environment" ? server.url.origin : "",
      }
      delete env.OPENCORVUS_SERVER_PASSWORD
      delete env.OPENCORVUS_SERVER_USERNAME
      const argv = [process.execPath, path.join(import.meta.dir, "../src", entry), "mcp", command, "--dir", project.path]
      if (flag.startsWith("--")) argv.push(flag, server.url.origin)
      const child = Bun.spawn(argv, { env, stdout: "pipe", stderr: "pipe", timeout: 20_000 })
      const [status, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ])
      if (flag === "local") {
        expect(status).toBe(1)
        expect(stderr.trim()).toMatch(/^(EEXIST|ENOTDIR): .*mkdir [^\r\n]+$/)
      } else {
        expect({ status, output: stdout + stderr }).toEqual({
          status: 0, output: expect.stringContaining("MCP Servers · live server (" + server.url.origin),
        })
      }
    }
    const error = new Error("Storage initialization failed")
    expect(formatCliFailure(error, "")).toEqual(error.message)
    expect(formatCliFailure(error, "run.log")).toContain("run.log")
  } finally {
    await server.stop(true)
  }
})

test("F-75 direct and delegated planning share the accepted blueprint and independent evidence contract", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const input = { projectDirectory: project.path, config: Config.Info.parse({ prompt_profile: { active: "squad-sdk" } }) }
    const scheduler = await PromptProfileResolver.resolveSchedulerCapability(input)
    const worker = async (agentID: string) =>
      (await PromptProfileResolver.resolveWorkerTurnProjection({ ...input, agentID })).workerCapability
    const planner = await worker("squad-sdk-planner")
    expect(scheduler.promptOverlay).toContain("derive the identity/capability blueprint directly")
    expect(planner.promptOverlay).toContain("Orchestrator may also prepare the blueprint directly")
    const source = await worker("squad-sdk-source-analyst")
    const review = await worker("squad-sdk-contract-reviewer")
    for (const consumer of [source, review]) {
      expect(consumer.promptOverlay).toContain("exact accepted blueprint and original source evidence")
      expect(consumer.promptOverlay).toContain("prepared the blueprint directly or delegated it to the Planner")
    }
    expect(review.promptOverlay).toContain("Independently validate that revision")
    expect(review.promptOverlay).toContain("positive verdict or concrete typed blockers")
  } })
})

test("F-185 occurrence totals survive merged spans, context, page boundaries and zero-width patterns", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context((await Session.create({ kind: "assistant" })).id)
    const tool = await SearchCodeTool.init()
    const file = path.join(project.path, "occurrences.txt")
    await fs.writeFile(file, "before\nx x\nmiddle\nx\nafter\n")
    for (const [pattern, matches] of [["x", 3], ["^", 5]] as const) {
      for (const output_mode of ["content", "count", "files_with_matches"] as const) {
        const result = await tool.execute({ pattern, path: file, output_mode, limit: 1, context_lines: 1 }, ctx)
        expect(result.metadata).toMatchObject({ matches })
        if (output_mode === "content") {
          expect(result.metadata).toMatchObject({ spans: pattern === "x" ? 2 : 5, returnedSpans: 1, hasMore: true })
          expect(result.sources).toMatchObject([{ path: file, range: { startLine: pattern === "x" ? 2 : 1 } }])
        }
      }
    }
    const end = await tool.execute({ pattern: "x", path: file, offset: 2 }, ctx)
    expect(end.metadata).toMatchObject({ matches: 3, spans: 2, returnedSpans: 0, hasMore: false })
    await fs.writeFile(file, "before\nleft\nright\nafter\n")
    for (const output_mode of ["content", "files_with_matches", "count"] as const) {
      const result = await tool.execute({ pattern: "left\\nright", path: file, output_mode }, ctx)
      expect(result.metadata).toMatchObject({ matches: 1 })
      if (output_mode === "content") {
        expect(result.metadata).toMatchObject({ spans: 1, returnedSpans: 1, hasMore: false })
        expect(result.sources).toMatchObject([{ range: { startLine: 2, endLine: 3 } }])
      }
    }
    await fs.writeFile(file, "a a a\n".repeat(200))
    const dense = await tool.execute({ pattern: "a", path: file, offset: 199, limit: 2 }, ctx)
    expect(dense.metadata).toMatchObject({ matches: 600, spans: 200, returnedSpans: 1, hasMore: false })
    expect(dense.sources).toMatchObject([{ range: { startLine: 200, endLine: 200 } }])
  } })
})

test("F-214 list receipts count scoped children once and resume across history pages after reopening", async () => {
  await using project = await memoryProject()
  const parentID = await Instance.provide({ directory: project.path, fn: async () => {
    const parent = await Session.create({ kind: "assistant" })
    const peer = await Session.create({ kind: "assistant" })
    const child = (parentID: string) => Session.create({
      kind: "assistant", parentID, metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
    })
    await child(peer.id)
    await Session.create({ kind: "assistant", parentID: parent.id })
    const deleted = await child(parent.id)
    Database.transaction(db => Session.deleteExactTreeInProject(db, {
      sessionID: deleted.id, projectID: Instance.project.id, expectedSessionIDs: [deleted.id],
    }))
    const ctx = await context(parent.id)
    const tool = await DelegateAgentTool.init()
    for (let count = 1; count <= 100; count++) {
      await child(parent.id)
      if (![31, 32, 33, 100].includes(count)) continue
      const returned = Math.min(32, count)
      const receipt = await tool.execute({ action: "list" }, ctx)
      expect(receipt.metadata).toMatchObject({ count, returned, hasMore: count > 32, nextOffset: count > 32 ? 32 : null })
      const result = JSON.parse(receipt.output)
      expect(result).toMatchObject({
        kind: "subagent_list", count, returned, has_more: count > 32, next_offset: count > 32 ? 32 : null,
      })
      expect(result.subagents).toHaveLength(returned)
    }
    expect(SubagentRuntime.listManagedRuns(parent.id)).toHaveLength(32)
    return parent.id
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ids = new Set<string>()
    const ctx = await context(parentID)
    const tool = await DelegateAgentTool.init()
    for (const offset of [0, 32, 64, 96, 100]) {
      const receipt = await tool.execute({ action: "list", offset }, ctx)
      const result = JSON.parse(receipt.output)
      expect(result).toMatchObject({ count: 100, offset, returned: Math.min(32, 100 - offset) })
      for (const row of result.subagents) ids.add(row.sessionID)
    }
    expect(ids.size).toBe(100)
  } })
})

test("F-214 the same live child is visible via its persisted owner and its local handle, including on resume", async () => {
  await using project = await memoryProject()
  const controls = { autoRelease: false }
  const provider = startControlledStreamingProvider(controls)
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const turn = {
        agent: "coding", model,
        fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancelled" },
      } as const
      const metadata = { delegation: { kind: "session-local", parentAgent: "coding" } }
      const child = await SubagentRuntime.spawn({
        ...turn, directory: project.path, parentID: parent.id, title: "Review", metadata, promptText: "First review",
      })
      const sessionID = child.session.id
      const deadline = AbortSignal.timeout(20_000)
      while (!provider.promptRequests().length) {
        deadline.throwIfAborted()
        await Bun.sleep(20)
      }
      for (let i = 0; i < 33; i++) await Session.create({ kind: "assistant", parentID: parent.id, metadata })
      const livePage = () => {
        const page = SubagentRuntime.listManagedRunPage(parent.id)
        expect(page).toMatchObject({ total: 34, returned: 32, nextOffset: 32 })
        expect(page.runs.filter(run => run.status === "running")).toMatchObject([{ sessionID }])
        expect(page.runs[0].sessionID).toBe(sessionID)
      }
      livePage()
      SubagentRuntime.registerManagedRun(child)
      livePage()
      provider.promptRequests()[0].release()
      await SubagentRuntime.awaitResult(child)
      const resumed = await SubagentRuntime.resume({ ...turn, sessionID, promptText: "Review the updated brief" })
      SubagentRuntime.registerManagedRun(resumed)
      livePage()
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      const reply = await SubagentRuntime.awaitResult(resumed)
      const page = SubagentRuntime.listManagedRunPage(parent.id)
      expect(page.total).toBe(34)
      expect(page.runs[0]).toMatchObject({ sessionID, status: "completed", finalMessageID: reply.finalMessageID })
    } })
  } finally {
    controls.autoRelease = true
    for (const request of provider.requests) request.release()
    await provider.server.stop(true)
  }
})

test("F-245 list_apps intersects process and native visible windows before forming the receipt", async () => {
  const backend: ComputerBackend = new NativeCuaComputerBackend()
  const apps = [10, 20, 30].map(pid => ({ pid, app_name: "Editor " + pid }))
  const windows: RawWindowRecord[] = [10, 10, 20, 30].map((pid, i) => ({
    pid, window_id: String(i + 1), title: "File", app_name: "Editor " + pid,
    bounds: { x: 0, y: 0, width: 400, height: 300 }, z_index: i, is_on_screen: pid !== 30, minimized: pid === 20,
  }))
  using inventory = spyOn(backend, "listApps").mockResolvedValue(apps)
  using visible = spyOn(backend, "listWindows").mockResolvedValue(windows)
  const list = (pid?: number, on_screen_only = false) => discoverTargets(
    backend, ComputerDiscoverParamsSchema.parse({ action: "list_apps", pid, on_screen_only }),
    DEFAULT_COMPUTER_USE_CONFIG, new AbortController().signal,
  )
  for (const [pid, onScreen, expected] of [
    [undefined, false, apps], [20, false, [apps[1]]], [undefined, true, [apps[0]]],
    [10, true, [apps[0]]], [20, true, []], [30, true, []], [99, false, []],
  ] as const) {
    const result = await list(pid, onScreen)
    expect(JSON.parse(result.output)).toEqual({ apps: expected })
    expect(result.metadata).toEqual({ computer: { appCount: expected.length } })
    expect(result.title).toBe("Discovered " + expected.length + " applications")
  }
  expect(visible).toHaveBeenCalledWith({ pid: 10, onScreenOnly: true })
  visible.mockRejectedValueOnce(new Error("Native window failure"))
  await expect(list(10, true)).rejects.toThrow("Native window failure")
  inventory.mockRejectedValueOnce(new Error("Native application failure"))
  await expect(list()).rejects.toThrow("Native application failure")
})
