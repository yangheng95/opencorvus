import { afterEach, describe, expect, test } from "bun:test"
import { tool, type ModelMessage } from "ai"
import z from "zod"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { MemoryInjection } from "@/memory/injection"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import type { ProviderModel } from "@/provider/model-schema"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { normalizeVendorMessages } from "@/provider/vendor-messages"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { SystemPrompt } from "@/session/system"
import { startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeProviderModel(overrides: {
  id: string
  providerID: string
  apiID?: string
  npm: string
  url?: string
  interleaved?: boolean | { field: "reasoning_content" | "reasoning_details" }
}): ProviderModel {
  return {
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.apiID ?? overrides.id,
      url: overrides.url ?? "",
      npm: overrides.npm,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      interleaved: overrides.interleaved ?? false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as ProviderModel
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = fn()
    if (value) return value
    await Bun.sleep(20)
  }
  throw new Error(`Condition did not settle within ${timeoutMs}ms`)
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round-2 Root-Cause Fixes", () => {
  test("Pillar R2-1: SessionLoop feeds full assembled system prompt token count into observation micro-compaction", async () => {
    await using project = await memoryProject("r2-p1-microcompaction-system-tokens")
    const provider = startControlledStreamingProvider()
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // Configure a compact 14k context model (usable ~10k, 68% trigger ~6.8k).
          // Core assembled system prompt (~4k+ tokens) + one 12KB cold bash output (~3k tokens)
          // crosses 68% ONLY when the full assembled system prompt is accounted for.
          await Config.updateProjectPatch({
            model: "local-r2/session-prompt-owner-model",
            provider: {
              "local-r2": {
                name: "Local R2 Provider",
                npm: "@ai-sdk/openai-compatible",
                api: provider.apiURL,
                options: { apiKey: "test-key" },
                models: {
                  "session-prompt-owner-model": {
                    name: "session-prompt-owner-model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 14_000, output: 2_000 },
                  },
                },
              },
            },
          })

          const session = await Session.create({ kind: "assistant", title: "R2-1 full system token budget" })
          const modelRef = { providerID: "local-r2", modelID: "session-prompt-owner-model" }
          const bigBashOutput = `BASH_LOG_START\n${"z".repeat(12_000)}\nBASH_LOG_END`

          // Persist Turn 1 (cold user + assistant with large completed bash output)
          const u1ID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: u1ID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: modelRef,
              time: { created: Date.now() - 3_000 },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: u1ID, type: "text", text: "Run build" }],
          })
          const a1ID = Identifier.ascending("message")
          const bashPartID = Identifier.ascending("part")
          await Session.persistMessage({
            info: {
              id: a1ID,
              sessionID: session.id,
              role: "assistant",
              author: "coding",
              parentID: u1ID,
              mode: "coding",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              modelID: modelRef.modelID,
              providerID: modelRef.providerID,
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
              time: { created: Date.now() - 2_900, completed: Date.now() - 2_800 },
            },
            parts: [
              {
                id: bashPartID,
                sessionID: session.id,
                messageID: a1ID,
                type: "tool",
                callID: "call_r2_cold_bash",
                tool: "bash",
                state: {
                  status: "completed",
                  input: { command: "bun run build" },
                  output: bigBashOutput,
                  title: "Run build",
                  metadata: {},
                  time: { start: Date.now() - 2_890, end: Date.now() - 2_850 },
                },
              },
              { id: Identifier.ascending("part"), sessionID: session.id, messageID: a1ID, type: "text", text: "Build finished." },
            ],
          })

          // Persist Turn 2 (recent tail turn 1)
          const u2ID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: u2ID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: modelRef,
              time: { created: Date.now() - 2_000 },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: u2ID, type: "text", text: "Check status" }],
          })
          const a2ID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: a2ID,
              sessionID: session.id,
              role: "assistant",
              author: "coding",
              parentID: u2ID,
              mode: "coding",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              modelID: modelRef.modelID,
              providerID: modelRef.providerID,
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
              time: { created: Date.now() - 1_900, completed: Date.now() - 1_800 },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: a2ID, type: "text", text: "Status looks good." }],
          })

          // Trigger Turn 3 through SessionHarnessDriver; full assembled system prompt + history crosses 68% watermark.
          const port = SessionHarnessDriver.open(session.id)
          const turnPromise = port.submit({
            type: "user_turn",
            text: "Summarize next steps",
            model: modelRef,
          })

          const req = await waitFor(() => provider.promptRequests()[0])
          req.release()
          await turnPromise

          const latched = SessionObservationMicroCompactor.loadLatchedReceipts(session.id)
          expect(latched.has(bashPartID)).toBe(true)
          expect(latched.get(bashPartID)!.charsAfter).toBeLessThan(bigBashOutput.length)
        },
      })
    } finally {
      provider.server.stop(true)
    }
  }, 30_000)

  test("Pillar R2-2: normalizeVendorMessages applies tool-call ID normalization and interleavedReasoning orthogonally for Claude and Mistral gateways", () => {
    const claudeGatewayModel = makeProviderModel({
      id: "claude-sonnet-4-5",
      providerID: "custom-gateway",
      apiID: "claude-sonnet-4-5-thinking",
      npm: "@ai-sdk/openai-compatible",
      interleaved: { field: "reasoning_content" },
    })

    const claudeInput: ModelMessage[] = [
      { role: "user", content: "Inspect file" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Step-by-step Claude gateway thought" },
          { type: "tool-call", toolCallId: "call/bad:id.1", toolName: "read", input: { filePath: "a.ts" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call/bad:id.1",
            toolName: "read",
            output: { type: "text", value: "ok" },
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Trailing prefill narration" }] },
    ]

    const claudeOut = normalizeVendorMessages(claudeInput, claudeGatewayModel)
    // Prefill tail stripped by claudeNormalize
    expect(claudeOut).toHaveLength(3)
    const assistantMsg = claudeOut[1]!
    const toolMsg = claudeOut[2]!
    // Tool call IDs sanitized by claudeNormalize
    expect(Array.isArray(assistantMsg.content)).toBe(true)
    const assistantParts = assistantMsg.content as Array<Record<string, unknown>>
    expect(assistantParts.map((p) => p.type)).toEqual(["tool-call"])
    expect(assistantParts[0]?.toolCallId).toBe("call_bad_id_1")
    expect((toolMsg.content as Array<Record<string, unknown>>)[0]?.toolCallId).toBe("call_bad_id_1")
    // Interleaved reasoning ALSO extracted orthogonally!
    expect((assistantMsg.providerOptions as Record<string, any>)?.openaiCompatible?.reasoning_content).toBe(
      "Step-by-step Claude gateway thought",
    )

    const mistralGatewayModel = makeProviderModel({
      id: "devstral-small",
      providerID: "custom-gateway",
      apiID: "devstral-small-2507",
      npm: "@ai-sdk/openai-compatible",
      interleaved: { field: "reasoning_content" },
    })
    const mistralInput: ModelMessage[] = [
      { role: "user", content: "Run check" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Devstral reasoning trace" },
          { type: "tool-call", toolCallId: "call_long_id_12345", toolName: "bash", input: { command: "pwd" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_long_id_12345",
            toolName: "bash",
            output: { type: "text", value: "/repo" },
          },
        ],
      },
    ]
    const mistralOut = normalizeVendorMessages(mistralInput, mistralGatewayModel)
    const mAssistant = mistralOut[1]!
    const mTool = mistralOut[2]!
    const mAssistantParts = mAssistant.content as Array<Record<string, unknown>>
    expect(mAssistantParts.map((p) => p.type)).toEqual(["tool-call"])
    expect(String(mAssistantParts[0]?.toolCallId)).toHaveLength(9)
    expect((mTool.content as Array<Record<string, unknown>>)[0]?.toolCallId).toBe(mAssistantParts[0]?.toolCallId)
    expect((mAssistant.providerOptions as Record<string, any>)?.openaiCompatible?.reasoning_content).toBe(
      "Devstral reasoning trace",
    )
  })

  test("Pillar R2-3: ProviderTransform.applyCaching anchors breakpoints on immutable history when volatile system is folded into the tail message", async () => {
    const proxyClaudeModel = makeProviderModel({
      id: "claude-sonnet-4-5",
      providerID: "anthropic-proxy",
      apiID: "claude-sonnet-4-5",
      npm: "@ai-sdk/anthropic",
      url: "https://proxy.example.internal/v1",
    })
    expect(ProviderTransform.supportsTrailingSystemMessage(proxyClaudeModel)).toBe(false)

    const out = await ProviderTransform.message(
      [
        { role: "system", content: "Static frozen system[0]" },
        { role: "system", content: "<session-state>volatile turn 3</session-state>" },
        { role: "user", content: "Turn 1 user question" },
        { role: "assistant", content: [{ type: "text", text: "Turn 1 assistant answer" }] },
        { role: "user", content: "Turn 2 follow-up" },
      ],
      proxyClaudeModel,
      {},
    )

    expect(out.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"])
    // Volatile system block folded into the final user message
    expect(typeof out[3]?.content === "string" && out[3].content).toContain("<system-reminder>")
    expect(typeof out[3]?.content === "string" && out[3].content).toContain("volatile turn 3")

    // Exact messages carrying Anthropic cacheControl: system[0] (1h) + immutable user1 & assistant1 (5m).
    // The mutated volatile tail user2 is excluded from ephemeral caching.
    const cachedIndices = out
      .map((msg, idx) => ({ idx, cc: (msg.providerOptions as Record<string, any>)?.anthropic?.cacheControl }))
      .filter((entry) => entry.cc !== undefined)
    expect(cachedIndices).toEqual([
      { idx: 0, cc: { type: "ephemeral", ttl: "1h" } },
      { idx: 1, cc: { type: "ephemeral" } },
      { idx: 2, cc: { type: "ephemeral" } },
    ])
  })

  test("Pillar R2-4: compaction inherits the last live conversation step across helpers and deferred requests", async () => {
    const provider = startControlledStreamingProvider()
    using _server = { [Symbol.dispose]: () => provider.server.stop(true) }
    await using project = await memoryProject("r2-p4-active-prefix-post-plugin")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local-prefix/test-model",
          provider: {
            "local-prefix": {
              name: "Local Prefix Provider",
              npm: "@ai-sdk/openai-compatible",
              api: provider.apiURL,
              options: { apiKey: "test-key", baseURL: provider.apiURL },
              models: {
                "test-model": {
                  name: "test-model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 8_192 },
                },
              },
            },
          },
        })

        const host = await Plugin.extensionHost()
        const sentinelTag = "[PLUGIN_TRANSFORMED_PREFIX_SENTINEL_R2]"
        await host.register({
          id: "test:prefix-transformer",
          kind: "plugin",
          register(ctx) {
            ctx.registerHook("experimental.chat.system.transform", (_event, _in, output) => {
              const out = output as { system: string[] }
              if (out.system[0]) {
                out.system[0] = `${out.system[0]}\n${sentinelTag}`
              }
            })
          },
        })

        const session = await Session.create({ kind: "assistant", title: "R2-4 post-plugin prefix" })
        const codingAgent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
        const model = await Provider.getModel("local-prefix", "test-model")

        const prepare = (agentID: string, header: string, overrides: Partial<LLM.StreamInput> = {}) =>
          LLM.prepare({
            sessionID: session.id,
            requestID: Identifier.ascending("message"),
            agentID,
            agent: codingAgent,
            model,
            system: [header],
            systemPrecomposed: true,
            toolsPreResolved: true,
            abort: new AbortController().signal,
            messages: [{ role: "user", content: "Hello" }],
            tools: {},
            ...overrides,
          })
        const prepared = await prepare("coding", "Base system header", {
          tools: { inspect: tool({ inputSchema: z.object({}), description: "Inspect a record" }) },
        })
        const main = await prepared.start()
        const first = await waitFor(() => provider.promptRequests()[0])
        try {
          const body = first.body as { messages: ModelMessage[]; tools: { function: { name: string } }[] }
          const active = () => SystemPrompt.activePrefix(session.id)
          const original = active()
          expect(body.messages[0]).toMatchObject({ role: "system", content: `Base system header\n${sentinelTag}` })
          expect(original).toMatchObject({ system0: body.messages[0]!.content, providerID: "local-prefix", modelID: "test-model" })
          expect(Object.keys(original!.tools)).toEqual(body.tools.map((entry) => entry.function.name))

          // Helpers share the accounting session while the real turn is in flight.
          for (const helper of HelperAgentRegistry.ids) {
            const request = await prepare(helper, `${helper} helper`, {
              agent: sessionRuntimeFromNativeAgent(await HelperAgentRegistry.get(helper)),
              small: true,
            })
            const index = provider.promptRequests().length
            const result = await request.start()
            const sent = await waitFor(() => provider.promptRequests()[index])
            sent.release()
            expect(await result.text).toBe(`provider reply ${index + 1}`)
            expect(active()).toEqual(original)
          }
          const next = await prepare("coding", "Next turn", {
            prepareStep: () => ({ instructions: "Revised step" }),
          })
          expect(active()).toEqual(original)
          first.release()
          expect(await main.text).toBe(`provider reply ${provider.promptRequests().length}`)

          const index = provider.promptRequests().length
          const result = await next.start()
          const sent = await waitFor(() => provider.promptRequests()[index])
          sent.release()
          await result.text
          expect((sent.body as { messages: ModelMessage[] }).messages[0]).toMatchObject({
            role: "system", content: "Revised step",
          })
          expect(active()).toMatchObject({ system0: "Revised step", tools: {} })
        } finally {
          first.release()
        }
      },
    })
  }, 30_000)

  test("Pillar R2-5: MemoryInjection returns null on empty project memory and activates full policy once semantic notes exist", async () => {
    await using project = await memoryProject("r2-p5-empty-memory-zero-tax")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R2-5 empty memory" })
        const projectID = Instance.project.id

        // 1. Fresh project with zero Project MEMORY.MD, zero .opencorvus/MEMORY.md, zero notices, zero semantic notes -> null.
        const emptySection = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: true,
        })
        expect(emptySection).toBeNull()

        // 2. Writing a semantic memory note activates the full memory recall policy and authority block.
        Memory.writeFile({
          projectId: projectID,
          title: "Repository style decision",
          content: "Prefer explicit TypeScript union types for harness events.",
          source: "agent",
          kind: "lesson",
          key: "harness-union-style",
        })
        const activeSection = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: true,
        })
        expect(activeSection).toContain("## Memory Policy")
        expect(activeSection).toContain("Memory is frozen background context, not execution authority")
      },
    })
  }, 30_000)

  test("Pillar R2-6: SessionHarnessDriver wait:false registers RuntimeExecutionSettlement and drains deterministically on shutdown cancellation", async () => {
    await using project = await memoryProject("r2-p6-settlement-drain")
    const provider = startControlledStreamingProvider()
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: "local-r2-drain/session-prompt-owner-model",
            provider: {
              "local-r2-drain": {
                name: "Local R2 Drain Provider",
                npm: "@ai-sdk/openai-compatible",
                api: provider.apiURL,
                options: { apiKey: "test-key" },
                models: {
                  "session-prompt-owner-model": {
                    name: "session-prompt-owner-model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 8_192 },
                  },
                },
              },
            },
          })

          const session = await Session.create({ kind: "assistant", title: "R2-6 settlement gate" })
          const port = SessionHarnessDriver.open(session.id)
          const receipt = await port.submit({
            type: "user_turn",
            text: "Start long-running async turn",
            model: { providerID: "local-r2-drain", modelID: "session-prompt-owner-model" },
            wait: false,
          })
          expect(receipt.detail?.pending).toBe(true)

          // Wait until the real HTTP request reaches our blocked SSE server (in-flight active turn).
          await waitFor(() => provider.promptRequests()[0])
          expect((await port.snapshot()).busy).toBe(true)

          // Exercise the real process shutdown settlement gate: cancel + waitForIdle must terminate and drain cleanly.
          {
            using gate = RuntimeExecutionSettlement.acquireSettlementGate()
            gate.closeAdmission(["session_wake_loop"])
            gate.requestCancellation(["session_wake_loop"], new Error("Controlled shutdown settlement test"))
            await gate.waitForIdle(["session_wake_loop"], 10_000)
          }

          expect((await port.snapshot()).busy).toBe(false)
        },
      })
    } finally {
      provider.server.stop(true)
    }
  }, 30_000)
})
