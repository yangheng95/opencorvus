import { afterEach, describe, expect, test } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { ModelMessage } from "ai"
import { CodexAuthPlugin } from "@/plugin/openai/codex"
import { Instance } from "@/project/instance"
import { ProviderTransform } from "@/provider/transform"
import { LLM } from "@/session/llm"
import { SystemPrompt } from "@/session/system"
import { MemoryInjection } from "@/memory/injection"
import { ProjectMemory } from "@/memory/project-memory"
import { TaskPlan } from "@/memory/task-plan"
import { PlannerTool } from "@/tool/planner"
import { createContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { SessionLoop } from "@/session/loop"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeModel(overrides: {
  providerID: string
  id: string
  npm: string
  url?: string
}) {
  return {
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.id,
      url: overrides.url ?? "",
      npm: overrides.npm,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      interleaved: false,
      input: { text: true, image: true, audio: false, video: false, pdf: true },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 500_000, output: 64_000 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as any
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("global KV prompt cache prefix architecture", () => {
  test("separates all five live volatile orchestrator labels from the frozen system[0] prefix", async () => {
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
    const agent = { name: "orchestrator", options: {} } as any
    const labels = [
      "runtime:orchestrator-instructions",
      "runtime:orchestrator-wake-and-capabilities",
      "runtime:orchestrator-live-task-baseline",
      "runtime:orchestrator-live-task-delta",
      "runtime:orchestrator-current-ingress",
      "runtime:orchestrator-attachment-inventory",
      "runtime:orchestrator-current-task-execution",
      "runtime:orchestrator-terminal-conversation",
    ]
    const wake1 = await LLM.composeSystem({
      agentID: "orchestrator",
      agent,
      model,
      runtimeSystemMode: "complete",
      systemLabels: labels,
      system: [
        "STATIC_ORCH_INSTRUCTIONS",
        "STATIC_WAKE_CAPABILITIES",
        "STATIC_TASK_BASELINE_REV_0",
        "DELTA_WAKE_1",
        "INGRESS_MSG_1",
        "ATTACHMENTS_1",
        "EXECUTION_ACTIVE_1",
        "TERMINAL_NOTICE_1",
      ],
    })
    const wake2 = await LLM.composeSystem({
      agentID: "orchestrator",
      agent,
      model,
      runtimeSystemMode: "complete",
      systemLabels: labels,
      system: [
        "STATIC_ORCH_INSTRUCTIONS",
        "STATIC_WAKE_CAPABILITIES",
        "STATIC_TASK_BASELINE_REV_0",
        "DELTA_WAKE_2_UPDATED",
        "INGRESS_MSG_2_UPDATED",
        "ATTACHMENTS_2_UPDATED",
        "EXECUTION_ACTIVE_2_UPDATED",
        "TERMINAL_NOTICE_2_UPDATED",
      ],
    })

    expect(wake1.length).toBe(2)
    expect(wake2.length).toBe(2)
    // Entire static orchestrator prefix stays byte-identical across wakes.
    expect(wake1[0]).toBe(wake2[0])
    expect(wake1[0]).toContain("STATIC_ORCH_INSTRUCTIONS")
    expect(wake1[0]).toContain("STATIC_TASK_BASELINE_REV_0")
    expect(wake1[1]).toContain("DELTA_WAKE_1")
    expect(wake1[1]).toContain("INGRESS_MSG_1")
    expect(wake1[1]).toContain("EXECUTION_ACTIVE_1")
    expect(wake2[1]).toContain("DELTA_WAKE_2_UPDATED")
    expect(wake2[1]).toContain("INGRESS_MSG_2_UPDATED")
    expect(wake2[1]).toContain("EXECUTION_ACTIVE_2_UPDATED")
  })

  test("projects OpenAI OAuth multi-part system into developer messages + minimal constant top-level instructions and relocates volatile system to tail", async () => {
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
    const projected = ProviderTransform.instructionOptions(model, {
      text: "STATIC_CORE\n<session-state>step=1</session-state>",
      parts: ["STATIC_CORE", "<session-state>step=1</session-state>"],
      oauth: true,
      options: { store: false, promptCacheKey: "ses_demo" },
    })

    expect(projected.options.instructions).toBe(ProviderTransform.OPENAI_OAUTH_BASE_INSTRUCTIONS)
    expect(projected.instructions).toEqual([
      { role: "system", content: "STATIC_CORE" },
      { role: "system", content: "<session-state>step=1</session-state>" },
    ])

    const afterToolMsgs: ModelMessage[] = [
      { role: "system", content: "STATIC_CORE" },
      { role: "system", content: "<session-state>step=2</session-state>" },
      { role: "user", content: "Inspect codebase" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call_1", toolName: "read", input: { filePath: "a.ts" } }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_1",
            toolName: "read",
            output: { type: "text", value: "export const a = 1" },
          },
        ],
      },
    ]

    const transformed = await ProviderTransform.message(afterToolMsgs, model, {})
    expect(transformed.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "system"])
    expect(transformed[0]?.content).toBe("STATIC_CORE")
    expect(transformed[transformed.length - 1]?.content).toBe("<session-state>step=2</session-state>")
  })

  test("relocates volatile system to tail on Azure and official Anthropic while keeping leading system on Bedrock, Google, DeepSeek, and custom Anthropic proxies", async () => {
    const baseMsgs: ModelMessage[] = [
      { role: "system", content: "STATIC_PREFIX" },
      { role: "system", content: "<session-state>step=3</session-state>" },
      { role: "user", content: "Turn 1" },
      { role: "assistant", content: "Answer 1" },
      { role: "user", content: "Turn 2" },
    ]

    const azure = makeModel({ providerID: "azure", id: "gpt-5.4", npm: "@ai-sdk/azure" })
    const anthropicDirect = makeModel({
      providerID: "anthropic",
      id: "claude-sonnet-4-5",
      npm: "@ai-sdk/anthropic",
      url: "https://api.anthropic.com/v1",
    })
    const anthropicProxy = makeModel({
      providerID: "anthropic",
      id: "claude-sonnet-4-5",
      npm: "@ai-sdk/anthropic",
      url: "https://proxy.example.internal/v1",
    })
    const bedrock = makeModel({
      providerID: "amazon-bedrock",
      id: "anthropic.claude-sonnet-4-5",
      npm: "@ai-sdk/amazon-bedrock",
    })
    const google = makeModel({
      providerID: "google",
      id: "gemini-3-pro",
      npm: "@ai-sdk/google",
    })
    const deepseek = makeModel({
      providerID: "deepseek",
      id: "deepseek-reasoner",
      npm: "@ai-sdk/openai-compatible",
      url: "https://api.deepseek.com",
    })

    // Trailing system supported -> relocated after conversation tail
    expect((await ProviderTransform.message(baseMsgs, azure, {})).map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "system",
    ])
    const anthropicOut = await ProviderTransform.message(baseMsgs, anthropicDirect, {})
    expect(anthropicOut.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "system"])
    expect((anthropicOut[0]?.providerOptions as any)?.anthropic?.cacheControl).toEqual({
      type: "ephemeral",
      ttl: "1h",
    })
    // Breakpoints anchor on conversation[-2] (assistant) and conversation[-1] (user), NOT mutating tail system
    expect((anthropicOut[2]?.providerOptions as any)?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect((anthropicOut[3]?.providerOptions as any)?.anthropic?.cacheControl).toEqual({ type: "ephemeral" })
    expect((anthropicOut[4]?.providerOptions as any)?.anthropic?.cacheControl).toBeUndefined()

    // Providers rejecting non-leading system -> keep system[1] leading safely
    for (const strictModel of [anthropicProxy, bedrock, google, deepseek]) {
      expect((await ProviderTransform.message(baseMsgs, strictModel, {})).map((m) => m.role)).toEqual([
        "system",
        "system",
        "user",
        "assistant",
        "user",
      ])
    }

    // Bare trailing assistant turn stays leading even on OpenAI/Azure to preserve role alternation
    const trailingAssistant: ModelMessage[] = [
      { role: "system", content: "STATIC_PREFIX" },
      { role: "system", content: "VOLATILE" },
      { role: "user", content: "Turn 1" },
      { role: "assistant", content: "Prefill" },
    ]
    expect((await ProviderTransform.message(trailingAssistant, azure, {})).map((m) => m.role)).toEqual([
      "system",
      "system",
      "user",
      "assistant",
    ])
  })

  test("freezes SystemPrompt.environment per sessionID across timestamps and sorts skills deterministically", async () => {
    await using project = await memoryProject("kv-env-freeze")
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day1 = Date.UTC(2026, 11, 10, 23, 59, 0)
        const day2 = Date.UTC(2026, 11, 11, 0, 5, 0)
        const envTurn1 = await SystemPrompt.environment(model, { sessionID: "ses_freeze_1", sessionCreatedAt: day1 })
        const envTurn2 = await SystemPrompt.environment(model, { sessionID: "ses_freeze_1", sessionCreatedAt: day2 })
        expect(envTurn1).toEqual(envTurn2)

        SystemPrompt.clearSession("ses_freeze_1")
        const envAfterClear = await SystemPrompt.environment(model, {
          sessionID: "ses_freeze_1",
          sessionCreatedAt: day2,
        })
        expect(envAfterClear[0]).toContain(new Date(day2).toDateString())

        const unsortedSkills = await SystemPrompt.skills({} as any, {
          surface: {
            family: "skill",
            tool_id: "skill",
            tool_available: true,
            skills: [
              { name: "zeta-skill", description: "Last", enabled: true },
              { name: "alpha-skill", description: "First", enabled: true },
              { name: "mid-skill", description: "Middle", enabled: true },
            ],
          } as any,
        })
        const alphaIdx = unsortedSkills!.indexOf("- alpha-skill:")
        const midIdx = unsortedSkills!.indexOf("- mid-skill:")
        const zetaIdx = unsortedSkills!.indexOf("- zeta-skill:")
        expect(alphaIdx).toBeGreaterThan(-1)
        expect(alphaIdx).toBeLessThan(midIdx)
        expect(midIdx).toBeLessThan(zetaIdx)
      },
    })
  })

  test("CodexAuthPlugin emits session_id and replays x-codex-turn-state scoped strictly by (account, model, session)", async () => {
    const observed: Array<{
      sessionId: string | null
      sessionDash: string | null
      turnState: string | null
      model: string
    }> = []
    let seq = 0
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk.toString("utf8")))
      req.on("end", () => {
        seq++
        const parsed = body ? (JSON.parse(body) as { model?: string }) : {}
        observed.push({
          sessionId: (req.headers["session_id"] as string | undefined) ?? null,
          sessionDash: (req.headers["session-id"] as string | undefined) ?? null,
          turnState: (req.headers["x-codex-turn-state"] as string | undefined) ?? null,
          model: parsed.model ?? "",
        })
        if (seq === 1) {
          res.writeHead(200, { "x-codex-turn-state": "ts_bucket_a_1" })
          res.end("ok")
          return
        }
        if (seq === 4) {
          // Simulate 400 error clearing stale turn state for bucket A
          res.writeHead(400)
          res.end("bad")
          return
        }
        res.writeHead(200)
        res.end("ok")
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port
    try {
      let activeAccount = "acct_1"
      const hooks = await CodexAuthPlugin(
        {
          credentials: {
            refresh: async () => {
              throw new Error("unexpected refresh")
            },
          },
        } as any,
        { codexApiEndpoint: `http://127.0.0.1:${port}/backend-api/codex/responses` },
      )

      const chatHeaders: Record<string, string> = {}
      await hooks["provider.chat.headers"]!(
        { model: makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" }), sessionID: "ses_sticky_1" } as any,
        { headers: chatHeaders },
      )
      expect(chatHeaders["session_id"]).toBe("ses_sticky_1")
      expect(chatHeaders["session-id"]).toBe("ses_sticky_1")

      const loaded = await hooks.auth!.loader!(
        async () => ({
          type: "oauth",
          access: "tok_test",
          refresh: "ref_test",
          expires: Date.now() + 3_600_000,
          accountId: activeAccount,
        }),
        {} as any,
      )

      const post = (sessionID: string, model: string) =>
        loaded.fetch!("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { session_id: sessionID, "session-id": sessionID, "content-type": "application/json" },
          body: JSON.stringify({ model }),
        })

      // 1. Initial call captures x-codex-turn-state
      await post("ses_sticky_1", "gpt-6.2-sol")
      // 2. Second call in same (acct_1, gpt-6.2-sol, ses_sticky_1) bucket replays turn-state
      await post("ses_sticky_1", "gpt-6.2-sol")
      // 3. Different account MUST NOT receive acct_1's turn-state
      activeAccount = "acct_2"
      await post("ses_sticky_1", "gpt-6.2-sol")
      // 4. Back to acct_1 -> hits 400, clearing stale turn-state
      activeAccount = "acct_1"
      await post("ses_sticky_1", "gpt-6.2-sol")
      // 5. Retry on acct_1 sends no stale turn-state
      await post("ses_sticky_1", "gpt-6.2-sol")

      expect(observed.map((o) => o.turnState)).toEqual([
        null,
        "ts_bucket_a_1",
        null,
        "ts_bucket_a_1",
        null,
      ])
    } finally {
      server.close()
    }
  })

  test("freezes project-memory inside system[0] so tool loops stay strictly append-only without trailing developer relocation", async () => {
    await using project = await memoryProject("kv-project-memory-freeze")
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
    const agent = { name: "work", options: {} } as any

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "KV Memory Freeze" })
        const sessionID = session.id
        const msg1ID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: msg1ID,
            sessionID,
            role: "user",
            author: "user",
            agent: "work",
            model: { providerID: "openai", modelID: "gpt-6.2-sol" },
            time: { created: Date.now() },
            pendingDelivery: true,
            extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: "Revision 1 request" }),
          },
          parts: [{ id: Identifier.ascending("part"), messageID: msg1ID, sessionID, type: "text", text: "Revision 1 request" }],
        })
        Database.transaction((db) => {
          ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: "kv-rev-1", expectedRevision: 0 })
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID,
            leaseID: "kv-rev-1",
            baseRevision: 0,
            coveredOccurrenceIDs: [msg1ID],
            markdown: "# Project context\n\nRevision 1 facts.\n",
          })
        })

        const memTurn1 = await SessionLoop.TestHooks.projectMemoryContext({
          projectID,
          sessionID,
          memoryToolAvailable: true,
        })
        expect(memTurn1).toContain("Revision 1 facts.")

        // Mutate Project MEMORY.MD mid-session — frozen snapshot must remain byte-identical
        const msg2ID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: msg2ID,
            sessionID,
            role: "user",
            author: "user",
            agent: "work",
            model: { providerID: "openai", modelID: "gpt-6.2-sol" },
            time: { created: Date.now() + 1 },
            pendingDelivery: true,
            extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: "Revision 2 request" }),
          },
          parts: [{ id: Identifier.ascending("part"), messageID: msg2ID, sessionID, type: "text", text: "Revision 2 request" }],
        })
        Database.transaction((db) => {
          ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: "kv-rev-2", expectedRevision: 1 })
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID,
            leaseID: "kv-rev-2",
            baseRevision: 1,
            coveredOccurrenceIDs: [msg2ID],
            markdown: "# Project context\n\nRevision 2 updated facts.\n",
          })
        })
        const memTurn2 = await SessionLoop.TestHooks.projectMemoryContext({
          projectID,
          sessionID,
          memoryToolAvailable: true,
        })
        expect(memTurn2).toBe(memTurn1)

        // Composing with project-memory label places everything in single static system[0]
        const composed = await LLM.composeSystem({
          agentID: "work",
          agent,
          model,
          sessionID,
          systemLabels: ["environment[0]", "project-memory"],
          system: ["ENV_STATIC", memTurn1],
        })
        expect(composed.length).toBe(1)
        expect(composed[0]).toContain("Revision 1 facts.")

        // Pure append-only conversation keeps exact role order with no trailing system message
        const msgs: ModelMessage[] = [
          { role: "system", content: composed[0]! },
          { role: "user", content: "Run research" },
          {
            role: "assistant",
            content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { filePath: "a.py" } }],
          },
          {
            role: "tool",
            content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: { type: "text", value: "ok" } }],
          },
        ]
        const transformed = await ProviderTransform.message(msgs, model, {})
        expect(transformed.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"])

        // Clearing the session snapshot (compaction / disposal) picks up Revision 2 cleanly
        MemoryInjection.clearSession(sessionID)
        const memAfterRefresh = await SessionLoop.TestHooks.projectMemoryContext({
          projectID,
          sessionID,
          memoryToolAvailable: true,
        })
        expect(memAfterRefresh).toContain("Revision 2 updated facts.")
      },
    })
  })

  test("freezes TaskPlan baseline and promotes ContinuousGoal into single static system[0] while PlannerTool returns live tree", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Frozen task plan + continuous goal KV prefix" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        createContinuousGoal(
          owner,
          { requestID: "kv-goal-1", objective: "Keep single static system[0]", tokenBudget: 50_000, turnBudget: 8 },
          "user",
        )
        const initialTask = TaskPlan.add({ sessionID: session.id, goal: "Initial baseline step" })

        const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
        const deepseek = makeModel({
          providerID: "deepseek",
          id: "deepseek-reasoner",
          npm: "@ai-sdk/openai-compatible",
          url: "https://api.deepseek.com",
        })
        const agent = { name: "work", options: {} } as any

        const baselineTurn1 = SessionLoop.TestHooks.sessionStateContext({ sessionID: session.id })
        expect(baselineTurn1).toContain("<task-plan-baseline>")
        expect(baselineTurn1).toContain(`Initial baseline step [${initialTask.id}]`)

        const composedTurn1 = await LLM.composeSystem({
          agentID: "work",
          agent,
          model,
          sessionID: session.id,
          systemLabels: ["environment[0]", "task-plan-baseline"],
          system: ["ENV_STATIC", baselineTurn1],
        })
        // Both TaskPlan baseline AND ContinuousGoal live inside a single static system[0]
        expect(composedTurn1).toHaveLength(1)
        expect(composedTurn1[0]).toContain("Keep single static system[0]")
        expect(composedTurn1[0]).toContain("Initial baseline step")

        // Mid-turn planner mutations return live tree in tool output without mutating system[0]
        const planner = await PlannerTool.init()
        const addResult = await planner.execute(
          { action: "add_task", goal: "Mid-turn follow-up step" },
          { sessionID: session.id } as any,
        )
        const addedPayload = JSON.parse(addResult.output)
        expect(addedPayload.tree).toContain("Initial baseline step")
        expect(addedPayload.tree).toContain("Mid-turn follow-up step")

        const updateResult = await planner.execute(
          { action: "update_task", taskId: initialTask.id, status: "completed" },
          { sessionID: session.id } as any,
        )
        const updatedPayload = JSON.parse(updateResult.output)
        expect(updatedPayload.tree).toContain(`[x] Initial baseline step [${initialTask.id}]`)

        const baselineTurn2 = SessionLoop.TestHooks.sessionStateContext({ sessionID: session.id })
        expect(baselineTurn2).toBe(baselineTurn1)
        const composedTurn2 = await LLM.composeSystem({
          agentID: "work",
          agent,
          model,
          sessionID: session.id,
          systemLabels: ["environment[0]", "task-plan-baseline"],
          system: ["ENV_STATIC", baselineTurn2],
        })
        expect(composedTurn2).toEqual(composedTurn1)

        // Pure append-only conversation on both trailing-capable and strict-leading providers
        const msgs: ModelMessage[] = [
          { role: "system", content: composedTurn2[0]! },
          { role: "user", content: "Plan and execute" },
          { role: "assistant", content: "Updated plan." },
        ]
        expect((await ProviderTransform.message(msgs, model, {})).map((m) => m.role)).toEqual([
          "system",
          "user",
          "assistant",
        ])
        expect((await ProviderTransform.message(msgs, deepseek, {})).map((m) => m.role)).toEqual([
          "system",
          "user",
          "assistant",
        ])

        // Compaction / session clear refreshes the frozen baseline cleanly
        TaskPlan.clearSession(session.id)
        const baselineAfterCompaction = SessionLoop.TestHooks.sessionStateContext({ sessionID: session.id })
        expect(baselineAfterCompaction).toContain(`[x] Initial baseline step [${initialTask.id}]`)
        expect(baselineAfterCompaction).toContain("Mid-turn follow-up step")
      },
    })
  })
})
