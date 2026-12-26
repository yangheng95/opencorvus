import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { credentials, sessions } from "@/plugin/host/internal-providers"
import { emptyResources } from "@/plugin/host/resources"
import { IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import { supervisedHostProcessFacade } from "@/util/process-facade"
import { Skill } from "@/skill/skill"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { resolveProtocol } from "@/provider/protocol-resolver"
import { afterEach, describe, expect, test } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { ModelMessage } from "ai"
import { CodexAuthPlugin } from "@/plugin/openai/codex"
import { Provider } from "@/provider/provider"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { ProviderTransform } from "@/provider/transform"
import { LLM } from "@/session/llm"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { SystemPrompt } from "@/session/system"
import { MemoryInjection } from "@/memory/injection"
import { ProjectMemory } from "@/memory/project-memory"
import { createContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { SessionLoop } from "@/session/loop"
import { SessionEventLog } from "@/session/event-log"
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
  return Provider.Model.parse({
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.id,
      url: overrides.url ?? "",
      ...resolveProtocol({ providerID: overrides.providerID, npm: overrides.npm }),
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
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 500_000, output: 64_000 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  })
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("global KV prompt cache prefix architecture", () => {
  test("separates all live volatile orchestrator labels from the frozen system[0] prefix", async () => {
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
    const agent: SessionAgentRuntime = { options: {} }
    const labels = [
      "runtime:orchestrator-instructions",
      "runtime:orchestrator-wake-and-capabilities",
      "runtime:orchestrator-live-task-baseline",
      "runtime:orchestrator-live-task-delta",
      "runtime:orchestrator-current-ingress",
      "runtime:orchestrator-attachment-inventory",
      "runtime:orchestrator-current-task-execution",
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

    const transformed = await ProviderTransform.message(afterToolMsgs, model)
    expect(transformed.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "system"])
    expect(transformed[0]?.content).toBe("STATIC_CORE")
    expect(transformed[transformed.length - 1]?.content).toBe("<session-state>step=2</session-state>")
  })

  test("relocates volatile system on supported routes and preserves leading roles on strict routes", async () => {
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
    expect((await ProviderTransform.message(baseMsgs, azure)).map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "system",
    ])
    const anthropicOut = await ProviderTransform.message(baseMsgs, anthropicDirect)
    expect(anthropicOut.map(({ role, content }) => ({ role, content }))).toEqual(baseMsgs)
    // Anchor the two leading system segments and the most recent conversation pair.
    expect(anthropicOut.flatMap((message, index) => {
      const marker = message.providerOptions?.anthropic?.cacheControl
      return marker ? [{ index, marker }] : []
    })).toEqual([
      { index: 0, marker: { type: "ephemeral", ttl: "1h" } },
      { index: 1, marker: { type: "ephemeral" } },
      { index: 3, marker: { type: "ephemeral" } },
      { index: 4, marker: { type: "ephemeral" } },
    ])

    for (const strictModel of [anthropicProxy, bedrock, google, deepseek]) {
      const transformed = await ProviderTransform.message(baseMsgs, strictModel)
      expect(transformed.map(({ role, content }) => ({ role, content }))).toEqual(baseMsgs)
    }

    // Bare trailing assistant turn stays leading even on OpenAI/Azure to preserve role alternation
    const trailingAssistant: ModelMessage[] = [
      { role: "system", content: "STATIC_PREFIX" },
      { role: "system", content: "VOLATILE" },
      { role: "user", content: "Turn 1" },
      { role: "assistant", content: "Prefill" },
    ]
    expect((await ProviderTransform.message(trailingAssistant, azure)).map((m) => m.role)).toEqual([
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
        const day1 = new Date(2026, 11, 10, 23, 59, 0)
        const day2 = new Date(2026, 11, 11, 0, 5, 0)
        const envTurn1 = await SystemPrompt.environment(model, { sessionID: "ses_freeze_1" })
        expect(SessionRuntimeContext.formatCalendar(day1)).toContain("Today's date: Thu Dec 10 2026")
        const envTurn2 = await SystemPrompt.environment(model, { sessionID: "ses_freeze_1" })
        expect(SessionRuntimeContext.formatCalendar(day2)).toContain("Today's date: Fri Dec 11 2026")
        expect(envTurn1).toEqual(envTurn2)

        SystemPrompt.clearSession("ses_freeze_1")
        expect(await SystemPrompt.environment(model, { sessionID: "ses_freeze_1" })).toEqual(envTurn1)

        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Sorted skills" })
        function row(name: string, description: string, content = "", auto_detect?: Skill.Info["auto_detect"]) {
          const location = "genome:project:" + name
          return {
            name, description, location, enabled: true,
            skill: Skill.Info.parse({ name, description, location, content, auto_detect }),
          }
        }
        const { stable: unsortedSkills } = SystemPrompt.sessionSkills({
          sessionID,
          surface: {
            agent: "coding",
            base_role: "coding",
            scope: "session",
            family: "production",
            tool_id: "skill",
            tool_available: true,
            unmounted_pool_count: 0,
            skills: [
              row("zeta-skill", "Last"),
              row("alpha-skill", "First"),
              row("mid-skill", "Middle",
                "## Trigger Signature\n\nUse for shift ownership decisions.\n\n## Procedure\nDetails",
                { task_signals: { request_text_any: ["交班", "接手组"] } }),
            ],
          } satisfies ResolvedSkillSurface,
        })
        expect(unsortedSkills).toContain(
          '- alpha-skill: First\n- mid-skill: Request cues: ["交班","接手组"]. Scope: Use for shift ownership decisions.\n- zeta-skill: Last',
        )
      },
    })
  })

  test("Codex routing pins the first response per caller turn and invalidates only its rejected state", async () => {
    const delayed = Promise.withResolvers<() => void>()
    const lateSuccess = Promise.withResolvers<() => void>()
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk.toString("utf8")))
      req.on("end", () => {
        const { issued, outcome } = JSON.parse(body)
        const route = req.headers["x-codex-turn-state"] ?? issued
        const reject = () => {
          res.writeHead(400)
          res.end(route)
        }
        const accept = () => {
          res.writeHead(200, { "x-codex-turn-state": issued })
          res.end(route)
        }
        if (outcome === "delayed") delayed.resolve(reject)
        else if (outcome === "late-success") lateSuccess.resolve(accept)
        else if (outcome === "reject") reject()
        else accept()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port
    try {
      let activeAccount = "acct_1"
      await using project = await memoryProject("codex-routing")
      const pluginInput = await Instance.provide({
        directory: project.path,
        fn: async (): Promise<Parameters<typeof CodexAuthPlugin>[0]> => ({
          credentials: { ...credentials, refresh: async () => { throw Error("Unexpected token refresh") } },
          sessions,
          project: Instance.project,
          directory: Instance.directory,
          worktree: Instance.worktree,
          serverUrl: new URL(IN_PROCESS_BASE_URL),
          process: supervisedHostProcessFacade("plugin:codex-routing", false),
          resources: emptyResources(),
        }),
      })
      const hooks = await CodexAuthPlugin(
        pluginInput,
        { codexApiEndpoint: `http://127.0.0.1:${port}/backend-api/codex/responses` },
      )

      const chatHeaders: Record<string, string> = {}
      const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
      const info = { id: "openai", name: "OpenAI", source: "config" as const, env: [], models: { [model.id]: model }, options: {} }
      const headersInput: Parameters<NonNullable<typeof hooks["provider.chat.headers"]>>[0] = {
        sessionID: "ses_sticky_1", agent: "work", requestID: "input-1", model,
        provider: { source: info.source, info, options: info.options },
      }
      await hooks["provider.chat.headers"]!(
        headersInput,
        { headers: chatHeaders },
      )
      expect(chatHeaders["thread-id"]).toBe("ses_sticky_1")
      expect(chatHeaders["x-client-request-id"]).toBe("ses_sticky_1")
      expect(chatHeaders["session-id"]).toBe("ses_sticky_1")

      const loaded = await hooks.auth!.loader!(
        async () => ({
          type: "oauth",
          access: "tok_test",
          refresh: "ref_test",
          expires: Date.now() + 3_600_000,
          accountId: activeAccount,
        }),
        info,
      )

      const { fetch: send, baseURL } = loaded
      if (typeof send !== "function" || typeof baseURL !== "string") throw Error("Missing Codex transport")
      const post = async (issued: string, {
        agentID = "work", requestID = "input-1", model = "gpt-6.2-sol", sessionID = "ses_sticky_1",
        outcome = "ok", scoped = true,
      } = {}) => {
        const init = Provider.providerFetchInit({
          method: "POST",
          headers: { "session-id": sessionID, "content-type": "application/json" },
          body: JSON.stringify({ model, issued, outcome }),
        }, undefined, scoped ? {
          sessionID, origin: "agent",
          streamRequest: { agentID, requestID, providerID: "openai", modelID: model, apiModelID: model },
        } : undefined)
        const response = await send(`${baseURL}/responses`, init)
        if (!(response instanceof Response)) throw Error("Invalid Codex transport response")
        return [response.status, await response.text()]
      }

      expect(await post("main")).toEqual([200, "main"])
      const pending = post("late", { outcome: "delayed" })
      const release = await delayed.promise
      try {
        expect(await post("organizer", { agentID: "memory" })).toEqual([200, "organizer"])
        expect(await post("next", { requestID: "input-2" })).toEqual([200, "next"])
        expect(await post("other-session", { sessionID: "ses_other" })).toEqual([200, "other-session"])
        expect(await post("other-model", { model: "other-model" })).toEqual([200, "other-model"])
        activeAccount = "acct_2"
        expect(await post("other-account")).toEqual([200, "other-account"])
        activeAccount = "acct_1"
        expect(await post("single", { scoped: false })).toEqual([200, "single"])
        expect(await post("rotated")).toEqual([200, "main"])
        const stale = post("stale", { outcome: "late-success" })
        const resume = await lateSuccess.promise
        try {
          expect(await post("rejected", { outcome: "reject" })).toEqual([400, "main"])
        } finally {
          resume()
        }
        expect(await stale).toEqual([200, "main"])
        expect(await post("retry")).toEqual([200, "retry"])
      } finally {
        release()
      }
      expect(await pending).toEqual([400, "main"])
      expect(await post("continued")).toEqual([200, "retry"])
      expect(await post("helper-retry", { agentID: "memory" })).toEqual([200, "organizer"])
      expect(await post("next-step", { requestID: "input-2" })).toEqual([200, "next"])
    } finally {
      server.close()
    }
  })

  test("freezes project-memory inside system[0] so tool loops stay strictly append-only without trailing developer relocation", async () => {
    await using project = await memoryProject("kv-project-memory-freeze")
    const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
    const agent: SessionAgentRuntime = { options: {} }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "KV Memory Freeze" })
        const sessionID = session.id
        const emptyOwner = await Session.create({ kind: "assistant", title: "Initially empty" })
        const emptyInput = { projectID, sessionID: emptyOwner.id, memoryToolAvailable: true }
        const empty = await SessionLoop.TestHooks.projectMemoryContext(emptyInput)
        expect(empty.text).toBe("")
        SystemPrompt.recordActivePrefix(emptyOwner.id, {
          providerID: model.providerID, modelID: model.id, system0: "ENV_STATIC", tools: {},
        }, empty.source)
        MemoryInjection.clearSession(emptyOwner.id)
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

        const { text: memTurn1, source } = await SessionLoop.TestHooks.projectMemoryContext({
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
        const { text: memTurn2 } = await SessionLoop.TestHooks.projectMemoryContext({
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
        const transformed = await ProviderTransform.message(msgs, model)
        expect(transformed.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"])

        expect((await SessionLoop.TestHooks.projectMemoryContext(emptyInput)).text).toBe("")
        const admitted = {
          providerID: model.providerID, modelID: model.id, system0: composed[0]!, tools: {},
        }
        // An unchanged prefix created before ranges were recorded gains its
        // binding on the first admitted step with known provenance.
        SystemPrompt.recordActivePrefix(sessionID, admitted)
        SystemPrompt.recordActivePrefix(sessionID, admitted, source)
        SystemPrompt.recordActivePrefix(sessionID, admitted, source)
        expect(SessionEventLog.list(sessionID, {
          kinds: ["session_control"], controlKind: SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND,
        })).toHaveLength(2)
        MemoryInjection.clearSession(sessionID)
        const reopened = await SessionLoop.TestHooks.projectMemoryContext({
          projectID, sessionID, memoryToolAvailable: true,
        })
        expect(reopened.text).toBe(memTurn1)
        const readWith = (memory: Record<string, unknown>, id = sessionID) =>
          SessionLoop.TestHooks.projectMemoryContext({
            sessionID: id, projectID, memoryToolAvailable: true,
            config: Config.Info.parse({ experimental: { memory } }),
          })
        expect((await readWith({ enabled: false })).text).toBe("")
        expect((await readWith({ auto_inject: false })).text).toContain("memory.project_read")
        expect((await readWith({ token_budget: 100 })).text).toContain("Revision 2 updated facts.")
        const sibling = await Session.create({ kind: "assistant", title: "Independent memory view" })
        SystemPrompt.recordActivePrefix(sibling.id, admitted, source)
        expect((await readWith({}, sibling.id)).text).toContain("Revision 2 updated facts.")
        SystemPrompt.recordActivePrefix(sessionID, { ...admitted, system0: "Plugin-replaced prefix" }, source)
        MemoryInjection.clearSession(sessionID)
        expect((await readWith({})).text).toContain("Revision 2 updated facts.")
        SystemPrompt.recordActivePrefix(sessionID, admitted, source)
        MemoryInjection.clearSession(sessionID)
        expect((await readWith({})).text).toBe(memTurn1)
        SessionEventLog.append({ sessionID, kind: "compaction_checkpoint", refID: "next-window", payload: {} })
        const memAfterRefresh = await SessionLoop.TestHooks.projectMemoryContext({
          projectID,
          sessionID,
          memoryToolAvailable: true,
        })
        expect(memAfterRefresh.text).toContain("Revision 2 updated facts.")
      },
    })
  })

  test("promotes ContinuousGoal into single static system[0] across turns without volatile relocation", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Continuous goal static KV prefix" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        createContinuousGoal(
          owner,
          { requestID: "kv-goal-1", objective: "Keep single static system[0]", tokenBudget: 50_000, turnBudget: 8 },
          "user",
        )

        const model = makeModel({ providerID: "openai", id: "gpt-6.2-sol", npm: "@ai-sdk/openai" })
        const deepseek = makeModel({
          providerID: "deepseek",
          id: "deepseek-reasoner",
          npm: "@ai-sdk/openai-compatible",
          url: "https://api.deepseek.com",
        })
        const agent: SessionAgentRuntime = { options: {} }

        const composedTurn1 = await LLM.composeSystem({
          agentID: "work",
          agent,
          model,
          sessionID: session.id,
          systemLabels: ["environment[0]"],
          system: ["ENV_STATIC"],
        })
        expect(composedTurn1).toHaveLength(1)
        expect(composedTurn1[0]).toContain("Keep single static system[0]")

        const composedTurn2 = await LLM.composeSystem({
          agentID: "work",
          agent,
          model,
          sessionID: session.id,
          systemLabels: ["environment[0]"],
          system: ["ENV_STATIC"],
        })
        expect(composedTurn2).toEqual(composedTurn1)

        // Pure append-only conversation on both trailing-capable and strict-leading providers
        const msgs: ModelMessage[] = [
          { role: "system", content: composedTurn2[0]! },
          { role: "user", content: "Plan and execute" },
          { role: "assistant", content: "Updated plan." },
        ]
        expect((await ProviderTransform.message(msgs, model)).map((m) => m.role)).toEqual([
          "system",
          "user",
          "assistant",
        ])
        expect((await ProviderTransform.message(msgs, deepseek)).map((m) => m.role)).toEqual([
          "system",
          "user",
          "assistant",
        ])
      },
    })
  })
})
