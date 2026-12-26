/**
 * The Orchestrator's public Tool surface is assembled by `createExactOrchestratorTool`,
 * but two separate declarations describe it from the outside:
 *
 *  1. `ORCHESTRATOR_SCHEDULER_PROJECTABLE_TOOL_IDS` tells expert-squad manifest
 *     validation which scheduler Tool capability refs are legal. When it names a
 *     tool the exact factory never builds, scheduler materialization fails at
 *     task start and every Task on that squad dies within seconds (observed:
 *     research-studio projecting `browser_preview_capture`).
 *  2. The decision declarations bound to each `ORCHESTRATOR_DECISION_TOOL_NAMES`
 *     entry let `ToolTurnExecutionCoordinator` refuse a mixed decision set while
 *     it is still only a call. They live in a WeakMap keyed by the Tool object,
 *     so the assembled surface must expose the exact bound objects — any
 *     re-wrap that copies a Tool drops its bindings silently, and a completed
 *     `dispatch_agent` + `wait` turn then settles as a `host_fault` ingress
 *     whose work is abandoned — before the head-of-line release it wedged the
 *     Task outright until an operator retried it (observed with the
 *     since-deleted terminal-authority wrapper).
 *
 * Both are cross-module invariants that unit tests of the coordinator class and
 * of manifest resolution each pass individually. These assert them against the
 * real assembled surface.
 */
import { afterAll, expect, test } from "bun:test"
import { ZodError } from "zod"
import { recordEngineArtifact } from "../src/engine/artifact"
import { ORCHESTRATOR_SCHEDULER_PROJECTABLE_TOOL_IDS, TASK_OWNER_REGISTRY_TOOL_IDS } from "../src/agent/tool-pool-data"
import { PlatformCapabilitySetRegistry } from "../src/agent/platform-capability-sets"
import { createDecisionLog, DecisionLogTable } from "../src/decision-log"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Identifier } from "../src/id/id"
import { ORCHESTRATOR_DECISION_TOOL_NAMES } from "../src/engine/decision-tool-names"
import { createExactOrchestratorTool, OrchestratorToolsTestHooks } from "../src/orchestrator/tools"
import { dispatchAgentExecutionContract } from "../src/orchestrator/dispatch-agent-tool"
import { Instance } from "../src/project/instance"
import { sendSchedulerMessage } from "../src/protocol/scheduler-message"
import { Session } from "../src/session"
import { Database, NotFoundError } from "../src/storage/db"
import {
  ToolTurnExecutionConflictError,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
} from "../src/tool/execution-mode"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { ToolRegistry } from "../src/tool/registry"
import { nativeTaskToolBindingOf } from "../src/tool/native-task-tool-binding"
import { withTaskToolInvocation } from "../src/tool/task-tool-invocation"
import { Config } from "../src/config/config"
import { permissionDescriptor } from "../src/permission/invocation"

afterAll(async () => {
  await resetMemoryDatabase()
})

async function orchestratorToolSurface(
  title: string,
  schedulerMessageSender: typeof sendSchedulerMessage,
  exactToolID?: string,
) {
  const taskID = Identifier.ascending("task")
  const root = await Session.create({ kind: "root", title })
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title,
        request: "Assemble the public Orchestrator Tool surface.",
        time_created: now,
      })
      .run()
  })

  const exact = (toolID: string) => createExactOrchestratorTool({
    taskID,
    agentSessionID: root.id,
    sendSchedulerMessage: schedulerMessageSender,
    toolID,
    dispatchAgents: [
      {
        identity: {
          agentID: "base-developer",
          baseRole: "build",
          sessionKind: "build",
          dispatchAdapterID: "build",
          runtimeTemplateABIVersion: 1,
          dispatchAdapterABIVersion: 1,
          projectionHash: "b".repeat(64),
        },
        packageRevision: {
          scope: "built_in",
          projectID: null,
          namespace: "opencorvus",
          id: "base",
          version: "1.0.0",
          packageDigest: "a".repeat(64),
        },
        virtualWorkflows: {},
        capabilityOwner: "platform",
        label: "orchestrator-tool-surface-contract",
        builtInToolIDs: [],
        projectedToolIDs: [],
        packageToolDescriptions: {},
      },
    ],
  })
  const select = (toolID?: string): Record<string, object> => {
    const ids = toolID ? [toolID] : [...new Set(ORCHESTRATOR_SCHEDULER_PROJECTABLE_TOOL_IDS)]
      .filter(id => !["capability_search", ...TASK_OWNER_REGISTRY_TOOL_IDS].includes(id))
    return Object.fromEntries(ids.map(id => [id, exact(id)]))
  }
  return { taskID, root, select, tools: select(exactToolID) }
}

test("materializes only the exact scheduler Tool leaf selected by its runtime factory", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const materialized: string[] = []
      using observer = OrchestratorToolsTestHooks.replaceToolFactoryObserver((toolID) => {
        materialized.push(toolID)
      })
      const first = await orchestratorToolSurface(
        "Exact read-context scheduler leaf",
        sendSchedulerMessage,
        "read_context",
      )
      expect(Object.keys(first.tools)).toEqual(["read_context"])
      expect(materialized).toEqual(["read_context"])

      const second = await orchestratorToolSurface("Exact wait scheduler leaf", sendSchedulerMessage, "wait")
      expect(Object.keys(second.tools)).toEqual(["wait"])
      expect(materialized).toEqual(["read_context", "wait"])
    },
  })
})

test("single and collection dispatch bind the projected build adapter", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const bindings: { tools: string[]; factories: string[] }[] = []
    for (const id of ["dispatch_agent", "dispatch_agents"]) {
      const factories: string[] = []
      using observer = OrchestratorToolsTestHooks.replaceToolFactoryObserver(toolID => factories.push(toolID))
      const { tools } = await orchestratorToolSurface("Build dispatch", sendSchedulerMessage, id)
      if (id === "dispatch_agent") {
        expect(dispatchAgentExecutionContract(tools[id]!).ownsWorktreeUsage("base-developer")).toBe(true)
      }
      bindings.push({ tools: Object.keys(tools), factories })
    }
    expect(bindings).toEqual([
      { tools: ["dispatch_agent"], factories: ["build"] },
      { tools: ["dispatch_agents"], factories: ["build"] },
    ])
  } })
})

test("the scheduler base projects project memory through the shared registry", () => {
  const base = PlatformCapabilitySetRegistry.get(PlatformCapabilitySetRegistry.baseRef({ kind: "scheduler" }))
  const registered = base.member_refs
    .filter((ref) => ref.kind === "tool" && TASK_OWNER_REGISTRY_TOOL_IDS.includes(ref.local_ref))
    .map((ref) => ref.local_ref)
  expect(registered).toContain("memory")
})

test("builds every scheduler-projectable built-in Tool an expert-squad manifest may declare", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const factories: string[] = []
      using observer = OrchestratorToolsTestHooks.replaceToolFactoryObserver(toolID => factories.push(toolID))
      const { tools } = await orchestratorToolSurface("Scheduler projectable tool surface", sendSchedulerMessage)
      expect(factories.sort()).toEqual([
        "build", "build", "cancel_subagent", "question", "read_agent_message", "read_context",
        "read_task_message", "respond_agent_coordination", "scheduler_message", "skill", "wait",
      ])
      const built = new Set(Object.keys(tools))
      const registryOwned = ["capability_search", ...TASK_OWNER_REGISTRY_TOOL_IDS]
      const factoryOwned = [...new Set(ORCHESTRATOR_SCHEDULER_PROJECTABLE_TOOL_IDS)].filter(
        (id) => !registryOwned.includes(id),
      )
      expect(factoryOwned.map((id) => built.has(id))).toEqual(factoryOwned.map(() => true))
      expect(await ToolRegistry.ids()).toEqual(expect.arrayContaining(registryOwned))
    },
  })
})

test("exposes delivery slice management actions on the public management Tool", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const factories: string[] = []
      using observer = OrchestratorToolsTestHooks.replaceToolFactoryObserver(toolID => factories.push(toolID))
      const { taskID, tools } = await orchestratorToolSurface(
        "Delivery slice management scope",
        sendSchedulerMessage,
        "manage_task",
      )
      const management = tools.manage_task as {
        inputSchema: { options: Array<{ shape: { action: { value: string } } }> }
        execute(input: unknown, options: unknown): Promise<unknown>
      }
      expect(management.inputSchema.options.map((option) => option.shape.action.value)).toEqual([
        "add_goal",
        "modify_goal",
        "delete_goal",
      ])
      await expect(management.execute({
        action: "delete_goal", goalID: "goal_obsolete", reason: "Replaced by the current slice",
      }, {})).rejects.toThrow(`Goal goal_obsolete is not a member of the current GoalGraph for Task ${taskID}`)
      expect(factories).toEqual(["delete_goal"])
    },
  })
})

async function readDecisionPage(
  surface: { root: { id: string }; tools: Record<string, object> },
  input: unknown = { scope: "decisions" },
) {
  const tool = surface.tools.read_context as {
    inputSchema: { parse(value: unknown): Record<string, unknown> }
    execute(args: unknown, options: unknown): Promise<string>
  }
  const args = tool.inputSchema.parse(input)
  const toolCallID = Identifier.ascending("call")
  return withTaskToolInvocation(
    {
      projectID: Instance.project.id,
      sessionID: surface.root.id,
      messageID: Identifier.ascending("message"),
      toolCallID,
      toolPartID: Identifier.ascending("part"),
      providerName: "read_context",
      providerID: "read_context",
      providerKind: "internal",
      args,
    },
    { toolIDs: ["read_context"], permission: [] },
    () => tool.execute(args, { toolCallId: toolCallID, messages: [] }),
  )
}

test("read_context reopens decisions independently of a malformed dispatch acceptance ledger", async () => {
  await using project = await memoryDirectory()
  await using peer = await memoryDirectory()
  const surface = await Instance.provide({ directory: project.path, fn: async () => {
    const surface = await orchestratorToolSurface("Durable decision", sendSchedulerMessage, "read_context")
    createDecisionLog(surface.taskID).append({ phase: "plan", key: "scope", value: "local", reason: "chosen" })
    recordEngineArtifact({
      taskID: surface.taskID, kind: "task_acceptance_ledger", label: "incomplete ledger", payload: { revision: 1 },
    })
    await Database.awaitEffectIdle(30_000)
    Database.close()
    for (const id of ["dispatch_agent", "dispatch_agents"]) expect(() => surface.select(id)).toThrow(ZodError)
    const page = await readDecisionPage({ root: surface.root, tools: surface.select("read_context") })
    expect(page.split("\n")[2]).toBe("- **scope**: local (chosen)")
    return surface
  } })
  await Instance.provide({ directory: peer.path, fn: async () => {
    expect(() => surface.select("read_context")).toThrow(NotFoundError)
  } })
})

test("read_context pages the latest decisions and resumes inside a long entry after reopen", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const surface = await orchestratorToolSurface("Decision history", sendSchedulerMessage, "read_context")
      const log = createDecisionLog(surface.taskID)
      const earlier = Array.from({ length: 22 }, (_, i) => ({
        phase: "plan", key: `decision-${i}`, value: `choice ${i}`, reason: "task tradeoff".repeat(24),
      }))
      const newest = { phase: "execute", key: "latest", value: "初版🦉".repeat(2900), reason: "Keep the original schedule" }
      for (const entry of [...earlier, newest]) log.append(entry)
      log.append({ phase: "review", key: "review", value: "Separate review record", reason: "review" })
      let page = await readDecisionPage(surface)
      expect(page.indexOf("- **latest**")).toBe("## Decision Log (newest first)\n\n".length)
      Database.close()
      log.append({ phase: "execute", key: "new arrival", value: "after page one", reason: "fresh input" })
      const peer = await orchestratorToolSurface("Other task", sendSchedulerMessage, "read_context")
      const marker = "\nContinue with read_context "
      let body = ""
      let pages = 0
      while (true) {
        expect(page.length).toBeLessThanOrEqual(5_500)
        expect(page.isWellFormed()).toBe(true)
        const end = page.lastIndexOf(marker)
        body += page.slice(page.indexOf("\n\n") + 2, end < 0 ? page.length : end)
        if (end < 0) break
        const next = JSON.parse(page.slice(end + marker.length))
        if (pages++ === 0) await expect(readDecisionPage(peer, next)).rejects.toThrow("Invalid decision cursor")
        if (pages > 8) throw new Error("Decision pages failed to advance")
        page = await readDecisionPage(surface, next)
      }
      expect(body).toBe([newest, ...earlier.reverse()].map(e => `- **${e.key}**: ${e.value} (${e.reason})\n`).join(""))
      expect((await readDecisionPage(surface)).split("\n")[2]).toBe("- **new arrival**: after page one (fresh input)")
    },
  })
}, 60_000)

test("read_context continues from the exact decision at a same-millisecond page boundary", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const surface = await orchestratorToolSurface("Decision order", sendSchedulerMessage, "read_context")
      const time = Date.now()
      const rows = Array.from({ length: 21 }, (_, index) => ({
        id: Identifier.ascending("decision_log"), task_id: surface.taskID, time_created: time,
        phase: "plan", key: `entry-${index}`, value: "chosen", reason: "required",
      })).sort((a, b) => a.id < b.id ? 1 : -1)
      Database.immediateTransaction(db => db.insert(DecisionLogTable).values(rows).run())
      const [body, step] = (await readDecisionPage(surface)).split("\nContinue with read_context ")
      const line = (entry: typeof rows[number]) => `- **${entry.key}**: chosen (required)`
      expect(body!.trim().split("\n").slice(2)).toEqual(rows.slice(0, 20).map(line))
      const next = JSON.parse(step!)
      expect(next).toEqual({ scope: "decisions", cursor: { id: rows[20]!.id, offset: 0 } })
      expect((await readDecisionPage(surface, next)).trim().split("\n").slice(2)).toEqual([line(rows[20]!)])
    },
  })
}, 45_000)

test("retains Core origin on exact Task readers and executes persisted context in Ask mode", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      for (const [toolName, providerKind] of [
        ["get_continuous_goal", "builtin"],
        ["read_task_message", "internal"],
        ["read_context", "internal"],
      ] as const) {
        const { taskID, root, tools } = await orchestratorToolSurface(
          "Core Task reader",
          sendSchedulerMessage,
          toolName,
        )
        expect(nativeTaskToolBindingOf(tools[toolName])).toEqual({ taskID, sessionID: root.id, toolName, providerKind })
        if (toolName !== "read_context") continue
        const result = await readDecisionPage({ root, tools })
        expect(result).toBe("No context available yet.")
      }
    },
  })
})

test("preserves Core mutation and same-name package permission effects", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { tools } = await orchestratorToolSurface(
        "Core Goal mutation",
        sendSchedulerMessage,
        "update_continuous_goal",
      )
      const binding = nativeTaskToolBindingOf(tools.update_continuous_goal)!
      const mutation = await permissionDescriptor({
        providerKind: binding.providerKind,
        providerID: binding.toolName,
        toolName: binding.toolName,
        args: { status: "complete", reason: "Verified goal" },
      })
      const external = await permissionDescriptor({
        providerKind: "projected",
        providerID: "get_continuous_goal",
        providerDigest: "package-revision",
        toolName: "get_continuous_goal",
        args: {},
      })
      expect(mutation!.scope).toMatchObject({ provider_kind: "builtin", effect_class: "external_effect" })
      expect(external!.scope).toMatchObject({ provider_kind: "projected", effect_class: "external_effect" })
    },
  })
})

test("keeps the decision declaration on every Orchestrator decision Tool on the assembled surface", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { tools } = await orchestratorToolSurface("Decision declaration survival", sendSchedulerMessage)
      expect(ORCHESTRATOR_DECISION_TOOL_NAMES.map((name) => toolDecisionDeclarationOf(tools[name])?.command)).toEqual([
        ...ORCHESTRATOR_DECISION_TOOL_NAMES,
      ])
      // The assembled surface carries execution mode; `wait` parks the turn.
      expect(toolExecutionModeOf(tools.wait)).toBe("turn_control_exclusive")
    },
  })
})

test("refuses a wait decision that joins a dispatch_agent turn on the assembled surface", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { tools } = await orchestratorToolSurface("Mixed decision refusal", sendSchedulerMessage)
      const coordinator = new ToolTurnExecutionCoordinator()
      const admit = (name: (typeof ORCHESTRATOR_DECISION_TOOL_NAMES)[number], args: unknown) => {
        const declaration = toolDecisionDeclarationOf(tools[name])
        if (!declaration) throw new Error(`${name} lost its decision declaration`)
        return coordinator.run(toolExecutionModeOf(tools[name]), async () => name, {
          command: declaration.command,
          commits: declaration.commits(args),
          allowMultipleSameCommand: declaration.allowMultipleSameCommand,
        })
      }

      expect(await admit("dispatch_agent", { target_agent_id: "base-developer" })).toBe("dispatch_agent")
      // A second dispatch_agent is a legal fan-out; `wait` is the mixed set the
      // durable reduction would have to call an integrity conflict.
      expect(await admit("dispatch_agent", { target_agent_id: "base-developer" })).toBe("dispatch_agent")
      await expect(admit("wait", { duration_ms: 1_000, reason: "poll" })).rejects.toBeInstanceOf(
        ToolTurnExecutionConflictError,
      )
    },
  })
})

test("routes the scheduler_message Tool through the exact injected sender port", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let observed: Parameters<typeof sendSchedulerMessage>[0] | undefined
      const expectedReceipt = { marker: "injected-scheduler-message-receipt" } as unknown as Awaited<
        ReturnType<typeof sendSchedulerMessage>
      >
      const observingSender: typeof sendSchedulerMessage = async (input) => {
        observed = input
        return expectedReceipt
      }
      const { taskID, root, tools } = await orchestratorToolSurface(
        "Injected scheduler Message sender",
        observingSender,
      )
      const now = Date.now()
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: root.id,
        role: "user",
        author: "user",
        time: { created: now },
        agent: "orchestrator",
        model: { providerID: "test", modelID: "test" },
      })
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        parentID: user.id,
        sessionID: root.id,
        role: "assistant",
        author: "orchestrator",
        agent: "orchestrator",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: "test",
        providerID: "test",
        time: { created: now + 1 },
      })
      const toolCallID = "call_injected_scheduler_message"
      const toolPart = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: root.id,
        messageID: assistant.id,
        type: "tool",
        callID: toolCallID,
        tool: "scheduler_message",
        state: {
          status: "running",
          input: {
            kind: "notification",
            target: { kind: "task", task_id: taskID },
            subject: "Injected sender authority",
            message: "Use the exact production composition port.",
          },
          time: { start: now + 2 },
        },
      })
      const scheduler = tools.scheduler_message as {
        execute(input: Record<string, unknown>, options: Record<string, unknown>): Promise<unknown>
      }
      const result = await scheduler.execute(
        {
          kind: "notification",
          target: { kind: "task", task_id: taskID },
          subject: "Injected sender authority",
          message: "Use the exact production composition port.",
        },
        {
          toolCallId: toolCallID,
          messages: [],
          abortSignal: new AbortController().signal,
          opencorvus: {
            sessionID: root.id,
            messageID: assistant.id,
            toolCallID,
            toolPartID: toolPart.id,
            visibleToolName: "scheduler_message",
          },
        },
      )

      expect(result).toBe(expectedReceipt)
      expect(observed).toEqual({
        invocationID: `scheduler-message:${root.id}:${assistant.id}:${toolCallID}`,
        kind: "notification",
        source: {
          kind: "task_scheduler",
          project_id: Instance.project.id,
          task_id: taskID,
          root_session_id: root.id,
        },
        target: {
          kind: "task_scheduler",
          project_id: Instance.project.id,
          task_id: taskID,
          root_session_id: root.id,
        },
        replyTo: undefined,
        subject: "Injected sender authority",
        sourceMessageID: assistant.id,
        sourcePartID: toolPart.id,
      })
    },
  })
})
