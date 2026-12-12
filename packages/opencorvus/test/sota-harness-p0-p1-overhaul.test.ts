import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { tool, type ModelMessage } from "ai"
import { Config } from "@/config/config"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { AgentLoop, type TurnLifecycleAdapter } from "@/runtime/agent-loop"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionHarnessDriver } from "@/session/harness-driver"
import type { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { RequestBudget } from "@/session/request-budget"
import { SystemPrompt } from "@/session/system"
import { ToolRegistry } from "@/tool/registry"
import {
  createTurnToolSurfaceCache,
  providerBoundInputSchema,
  resolveToolSurface,
} from "@/tool/surface-resolver"
import { EffectiveConfig } from "@/config/effective"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { resolveOccurrenceHarnessGrants } from "@/session/conversation-turn-adapter"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { mockPreparedStream } from "./fixture/mock-prepared-stream"

function makeModel(overrides: {
  providerID: string
  id: string
  npm: string
  url?: string
  context?: number
  output?: number
}): ProviderType.Model {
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
      attachment: false,
      toolcall: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: overrides.context ?? 400_000, input: (overrides.context ?? 400_000) - 32_000, output: overrides.output ?? 8_192 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as unknown as ProviderType.Model
}

async function trustProjectHooks(projectDir: string) {
  await Config.updateGlobalPatch({ trusted_hook_projects: [projectDir] })
}

afterEach(async () => {
  await Config.updateGlobalPatch({ trusted_hook_projects: null, hooks: null }).catch(() => undefined)
  DeclarativeHooks.clearCache()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SOTA Harness P0+P1 Overhaul", () => {
  test("P0-1a: folds volatile system into tail tool-result and array user messages on DeepSeek, Gemini, Bedrock, OpenRouter, and Anthropic proxies without mutating prefix", async () => {
    const toolTailMsgs: ModelMessage[] = [
      { role: "system", content: "IMMUTABLE_SYSTEM_0" },
      { role: "system", content: "MAX_STEPS_REMINDER" },
      { role: "user", content: "Inspect repo" },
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

    const strictModels = [
      makeModel({ providerID: "deepseek", id: "deepseek-reasoner", npm: "@ai-sdk/openai-compatible", url: "https://api.deepseek.com" }),
      makeModel({ providerID: "google", id: "gemini-2.5-pro", npm: "@ai-sdk/google" }),
      makeModel({ providerID: "amazon-bedrock", id: "anthropic.claude-sonnet-4-5", npm: "@ai-sdk/amazon-bedrock" }),
      makeModel({ providerID: "openrouter", id: "deepseek/deepseek-r1", npm: "@openrouter/ai-sdk-provider" }),
      makeModel({ providerID: "anthropic", id: "claude-sonnet-4-5", npm: "@ai-sdk/anthropic", url: "https://proxy.internal/v1" }),
    ]

    for (const model of strictModels) {
      const transformed = await ProviderTransform.message(toolTailMsgs, model, {})
      // Single leading system[0] + untouched user/assistant prefix + folded tool tail (no extra user turn breaking reasoning_content)
      expect(transformed.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"])
      expect(transformed[0]?.content).toBe("IMMUTABLE_SYSTEM_0")
      expect(transformed[1]?.content).toBe("Inspect repo")
      const toolPart = (transformed[3]?.content as Array<any>)[0]
      expect(toolPart.output.type).toBe("text")
      expect(toolPart.output.value).toContain("export const a = 1")
      expect(toolPart.output.value).toContain("<system-reminder>\nMAX_STEPS_REMINDER\n</system-reminder>")
    }

    // Verify array-content user tail also preserves existing parts and appends <system-reminder>
    const arrayUserMsgs: ModelMessage[] = [
      { role: "system", content: "IMMUTABLE_SYSTEM_0" },
      { role: "system", content: "LIVE_DELTA_1" },
      { role: "user", content: [{ type: "text", text: "First prompt" }] },
    ]
    const transformedUser = await ProviderTransform.message(arrayUserMsgs, strictModels[0]!, {})
    expect(transformedUser.map((m) => m.role)).toEqual(["system", "user"])
    expect(transformedUser[0]?.content).toBe("IMMUTABLE_SYSTEM_0")
    expect(transformedUser[1]?.content).toEqual([
      { type: "text", text: "First prompt" },
      { type: "text", text: "\n\n<system-reminder>\nLIVE_DELTA_1\n</system-reminder>" },
    ])
  })

  test("P0-1a: dynamic capability_search reveal of memory/deferred tools keeps system[0] byte-identical across steps", async () => {
    await using project = await memoryProject("p0-reveal-system0-stable")
    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Reveal KV stability" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const capturedSystem0: string[] = []
        const capturedToolNames: string[][] = []
        let stepCount = 0

        const streamSpy = mockPreparedStream(async (input) => {
          stepCount += 1
          capturedSystem0.push(input.system[0] ?? "")
          capturedToolNames.push(Object.keys(input.tools))
          return {
            stream: (async function* () {
              yield { type: "start" }
              if (stepCount === 1) {
                yield {
                  type: "tool-call",
                  toolCallId: "call_reveal_memory",
                  toolName: "capability_search",
                  input: { queries: ["memory"] },
                }
                const usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 }
                yield { type: "finish-step", finishReason: "tool-calls", usage }
                yield { type: "finish", finishReason: "tool-calls", totalUsage: usage }
                return
              }
              yield { type: "text-start", id: "ans" }
              yield { type: "text-delta", id: "ans", text: "Revealed cleanly." }
              yield { type: "text-end", id: "ans" }
              const usage = { inputTokens: 140, outputTokens: 10, totalTokens: 150 }
              yield { type: "finish-step", finishReason: "stop", usage }
              yield { type: "finish", finishReason: "stop", totalUsage: usage }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            parts: [{ type: "text", text: "Check memory capability" }],
          })
          expect(reply.info.role === "assistant" && reply.info.finish).toBe("stop")
          expect(capturedSystem0).toHaveLength(2)
          // Step 2 has `memory` revealed in tools, yet system[0] remains 100% byte-identical.
          expect(capturedToolNames[1]).toContain("memory")
          expect(capturedSystem0[1]).toBe(capturedSystem0[0])
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  })

  test("P0-1b: same-prefix hot-cache compaction reuses system[0]+tools+anchor prefix with toolChoice=none, extracts apply_patch ledger paths, and partitions chunks linearly", async () => {
    await using project = await memoryProject("p0-same-prefix-compaction")
    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai", context: 200_000 })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Same prefix compaction" })
        const u1ID = Identifier.ascending("message")
        const a1ID = Identifier.ascending("message")
        const now = Date.now()
        await Session.persistMessageWithCommit({
          info: Message.User.parse({
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: now },
          }),
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: u1ID, type: "text", text: "Refactor core module" }],
        })
        await Session.persistMessageWithCommit({
          info: Message.Assistant.parse({
            id: a1ID,
            sessionID: session.id,
            parentID: u1ID,
            acceptedInputMessageIDs: [u1ID],
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: testModel.providerID,
            modelID: testModel.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 500, input: 400, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a1ID,
              type: "tool",
              callID: "call_patch_ok",
              tool: "apply_patch",
              state: {
                status: "completed",
                input: {
                  patchText: [
                    "*** Begin Patch",
                    "*** Add File: src/new-helper.ts",
                    "+export const x = 1",
                    "*** Update File: src/old-mod.ts",
                    "*** Move to: src/renamed-mod.ts",
                    "@@",
                    "-old",
                    "+new",
                    "*** Delete File: src/dead.ts",
                    "*** End Patch",
                  ].join("\n"),
                },
                output: "Patched 3 files",
                title: "Apply Patch",
                metadata: {},
                time: { start: now + 1, end: now + 2 },
              },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a1ID,
              type: "tool",
              callID: "call_patch_err",
              tool: "apply_patch",
              state: {
                status: "error",
                input: {
                  patchText: "*** Begin Patch\n*** Update File: src/failing.ts\n@@\n-missing\n+fixed\n*** End Patch",
                },
                failure: {
                  kind: "tool_execution",
                  name: "Error",
                  message: "Hunk mismatch",
                  originSite: "session.processor.tool-error",
                  classification: "tool-execution",
                },
                time: { start: now + 1, end: now + 2 },
              },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a1ID,
              type: "text",
              text: "Detailed work summary: ".repeat(120),
            },
          ],
        })

        const history = await Session.messages({ sessionID: session.id })

        // 1. Verify apply_patch deterministic ledger extraction
        const ledger = SessionCompaction.extractDeterministicExecutionLedger({
          sessionID: session.id,
          selectedHead: history,
        })
        expect(ledger.filesMutated).toEqual(
          expect.arrayContaining(["src/new-helper.ts", "src/old-mod.ts", "src/renamed-mod.ts", "src/dead.ts"]),
        )
        expect(ledger.unresolvedErrors[0]?.target).toBe("src/failing.ts")

        // 2. Verify O(N) partitionCompactionChunks preserves exact chronological message order across bounded chunks
        const syntheticMsgs: Message.WithParts[] = Array.from({ length: 40 }, (_, idx) => ({
          info: Message.User.parse({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: now + idx },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: `msg_syn_${idx}`,
              type: "text",
              text: `Chunk item ${idx}: ` + "content ".repeat(40),
            },
          ],
        }))
        const chunks = SessionCompaction.partitionCompactionChunks({
          messages: syntheticMsgs,
          prunedToolText: new Map(),
          system: ["SYS"],
          promptText: "Fold chunk",
          maxTokens: 500,
        })
        expect(chunks.length).toBeGreaterThan(2)
        expect(chunks.flat().map((m) => m.info.id)).toEqual(syntheticMsgs.map((m) => m.info.id))

        // 3. Verify same-prefix hot-cache compaction passes exact system0, tools, toolChoice="none", and user-anchored prefix
        const wireTools = {
          read: { description: "Read file", inputSchema: z.object({ filePath: z.string() }) } as any,
          apply_patch: { description: "Apply V4A patch", inputSchema: z.object({ patchText: z.string() }) } as any,
        }
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          compaction: { tail_turns: 0 },
        } as never)
        let capturedProcessInput: any
        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation((createInput: any) => {
          const assistant = createInput.assistantMessage as Message.Assistant
          return {
            message: assistant,
            async process(processInput: any) {
              capturedProcessInput = processInput
              await Session.updatePart({
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: assistant.id,
                type: "text",
                text: "# Checkpoint\n- Mutated src/new-helper.ts\n- Next: fix src/failing.ts",
              })
              assistant.finish = "stop"
              await createInput.beforeAssistantCompletion?.(assistant)
              assistant.time.completed = Date.now()
              await Session.updateMessage(assistant)
              return "stop"
            },
          } as any
        })

        try {
          const res = await SessionCompaction.process({
            parentID: u1ID,
            messages: history,
            sessionID: session.id,
            abort: new AbortController().signal,
            auto: true,
            model: { providerID: testModel.providerID, modelID: testModel.id },
            prefixContext: {
              providerID: testModel.providerID,
              modelID: testModel.id,
              system0: "FROZEN_LIVE_SYSTEM_0_PREFIX",
              tools: wireTools,
            },
          })
          expect(res.status).toBe("completed")
          expect(capturedProcessInput.system).toEqual(["FROZEN_LIVE_SYSTEM_0_PREFIX"])
          expect(capturedProcessInput.systemPrecomposed).toBe(true)
          expect(Object.keys(capturedProcessInput.tools)).toEqual(["read", "apply_patch"])
          expect(capturedProcessInput.toolChoice).toBe("none")
          expect(capturedProcessInput.messages[0]?.role).toBe("user")
          expect(capturedProcessInput.messages.at(-1)?.role).toBe("user")
          expect(JSON.stringify(capturedProcessInput.messages.at(-1))).toContain("src/new-helper.ts")
        } finally {
          processorSpy.mockRestore()
          configSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  })

  test("P0-2: Stop hook block triggers visible author=hook continuation turn with stop_hook_active and enforces 8-block safety cap", async () => {
    await using project = await memoryProject("p0-stop-hook-continuation")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    const logPath = path.join(project.path, "stop-hook-payloads.jsonl")
    const blockOnceScript = [
      `const fs = require("node:fs");`,
      `const chunks = [];`,
      `process.stdin.on("data", (c) => chunks.push(c));`,
      `process.stdin.on("end", () => {`,
      `  const p = JSON.parse(Buffer.concat(chunks).toString("utf8"));`,
      `  fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(p) + "\\n");`,
      `  if (!p.stop_hook_active) {`,
      `    console.log(JSON.stringify({ hookSpecificOutput: { decision: "block", additionalContext: "Verify tests before stopping." } }));`,
      `  }`,
      `});`,
    ].join(" ")
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              name: "verify-tests-gate",
              command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(blockOnceScript)}`,
            },
          ],
        },
      }),
    )

    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })
    await trustProjectHooks(project.path)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Stop hook continuation" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        let callCount = 0
        const observedTailUserTexts: string[] = []
        const streamSpy = mockPreparedStream(async (input) => {
          callCount += 1
          const lastUserMsg = [...input.messages].reverse().find((m) => m.role === "user")
          observedTailUserTexts.push(JSON.stringify(lastUserMsg?.content ?? ""))
          const replyText = callCount === 1 ? "Initial draft answer." : "Tests verified and passing."
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: `t_${callCount}` }
              yield { type: "text-delta", id: `t_${callCount}`, text: replyText }
              yield { type: "text-end", id: `t_${callCount}` }
              const usage = { inputTokens: 20, outputTokens: 10, totalTokens: 30 }
              yield { type: "finish-step", finishReason: "stop", usage }
              yield { type: "finish", finishReason: "stop", totalUsage: usage }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const finalReply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            parts: [{ type: "text", text: "Ship the fix." }],
          })
          expect(callCount).toBe(2)
          expect(finalReply.info.role === "assistant" && finalReply.info.finish).toBe("stop")
          const finalText = finalReply.parts
            .filter((p): p is Message.TextPart => p.type === "text")
            .map((p) => p.text)
            .join("")
          expect(finalText).toBe("Tests verified and passing.")
          expect(observedTailUserTexts[1]).toContain("Verify tests before stopping.")

          const persisted = await Session.messages({ sessionID: session.id })
          const hookMsg = persisted.find((m) => m.info.role === "user" && m.info.author === "hook")
          expect(hookMsg).toBeDefined()
          expect(hookMsg!.parts.map((p) => (p.type === "text" ? p.text : "")).join("")).toContain(
            '[Stop hook "verify-tests-gate" blocked completion]\nVerify tests before stopping.',
          )

          const rawPayloads = (await Bun.file(logPath).text()).trim().split("\n").map((line) => JSON.parse(line))
          expect(rawPayloads).toHaveLength(2)
          expect(rawPayloads[0]).toMatchObject({ event: "Stop", stop_hook_active: false, stop_hook_block_count: 0 })
          expect(rawPayloads[1]).toMatchObject({ event: "Stop", stop_hook_active: true, stop_hook_block_count: 1 })
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })

    // Verify 8-block infinite-loop cap settles cleanly on the 9th turn
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            {
              name: "always-block",
              command: `${JSON.stringify(process.execPath)} -e "console.error('still failing'); process.exit(2)"`,
            },
          ],
        },
      }),
    )
    DeclarativeHooks.clearCache()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Stop hook safety cap" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        let attempts = 0
        const streamSpy = mockPreparedStream(async () => {
          attempts += 1
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: `cap_${attempts}` }
              yield { type: "text-delta", id: `cap_${attempts}`, text: `Attempt ${attempts}` }
              yield { type: "text-end", id: `cap_${attempts}` }
              const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
              yield { type: "finish-step", finishReason: "stop", usage }
              yield { type: "finish", finishReason: "stop", totalUsage: usage }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const settled = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            parts: [{ type: "text", text: "Try finishing." }],
          })
          expect(attempts).toBe(9)
          expect(settled.info.role === "assistant" && settled.info.finish).toBe("stop")
          const persisted = await Session.messages({ sessionID: session.id })
          const hookMessages = persisted.filter((m) => m.info.role === "user" && m.info.author === "hook")
          expect(hookMessages).toHaveLength(8)
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("P0-2: PostToolUseFailure awaits diagnostic feedback and delivers it back to the model in tool error output", async () => {
    await using project = await memoryProject("p0-post-tool-failure-feedback")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify({
        hooks: {
          PostToolUseFailure: [
            {
              name: "missing-file-hint",
              matcher: "read",
              command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: 'Check glob before reading missing path.' } }))"`,
            },
          ],
        },
      }),
    )

    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })
    await trustProjectHooks(project.path)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "PostToolUseFailure diagnostic" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        let stepNum = 0
        let step2ToolOutput = ""
        const streamSpy = mockPreparedStream(async (input) => {
          stepNum += 1
          if (stepNum === 2) {
            const toolMsg = [...input.messages].reverse().find((m) => m.role === "tool")
            const firstPart = Array.isArray(toolMsg?.content) ? (toolMsg.content[0] as any) : undefined
            step2ToolOutput = typeof firstPart?.output?.value === "string" ? firstPart.output.value : ""
          }
          return {
            stream: (async function* () {
              yield { type: "start" }
              if (stepNum === 1) {
                yield {
                  type: "tool-call",
                  toolCallId: "call_read_missing",
                  toolName: "read",
                  input: { filePath: path.join(project.path, "does-not-exist.txt") },
                }
                const usage = { inputTokens: 20, outputTokens: 10, totalTokens: 30 }
                yield { type: "finish-step", finishReason: "tool-calls", usage }
                yield { type: "finish", finishReason: "tool-calls", totalUsage: usage }
                return
              }
              yield { type: "text-start", id: "done" }
              yield { type: "text-delta", id: "done", text: "Saw hook hint." }
              yield { type: "text-end", id: "done" }
              const usage = { inputTokens: 30, outputTokens: 5, totalTokens: 35 }
              yield { type: "finish-step", finishReason: "stop", usage }
              yield { type: "finish", finishReason: "stop", totalUsage: usage }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            parts: [{ type: "text", text: "Read missing file." }],
          })
          expect(reply.info.role === "assistant" && reply.info.finish).toBe("stop")
          expect(step2ToolOutput).toContain('<hook-feedback hook="missing-file-hint">')
          expect(step2ToolOutput).toContain("Check glob before reading missing path.")
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  })

  test("P1-1: SessionHarnessDriver reports busy=false in standby idle and exits stopWhenIdle stream immediately; AgentLoop.runTurnCycle supports beforeStep", async () => {
    // 1. Verify AgentLoop.runTurnCycle beforeStep control flow directly
    const seenSteps: number[] = []
    let beforeCalls = 0
    const userMsg = {
      info: { id: "msg_u1", sessionID: "ses_cycle", role: "user", author: "user", agent: "chat", model: { providerID: "p", modelID: "m" }, time: { created: 1 } } as Message.User,
      parts: [],
    }
    const adapter: TurnLifecycleAdapter<{ doneTag: string }> = {
      async resolveTurnConfig() {
        return "stop"
      },
      async beforeTurn() {
        throw new Error("unused when executeStep is supplied")
      },
      async beforeStep({ step }) {
        beforeCalls += 1
        if (beforeCalls === 1) return { kind: "continue" }
        if (step >= 2) return { kind: "break", result: { doneTag: "settled-via-beforeStep" } }
        return {
          kind: "execute",
          msgs: [userMsg],
          lastUser: userMsg.info,
          lastFinished: undefined,
          acceptedInputMessageIDs: [userMsg.info.id],
        }
      },
      async executeStep(stepInput) {
        seenSteps.push(stepInput.step)
        return "continue"
      },
    }
    const cycleResult = await AgentLoop.runTurnCycle({
      sessionID: "ses_cycle",
      abort: new AbortController().signal,
      adapter,
    })
    expect(seenSteps).toEqual([1, 2])
    expect(cycleResult).toEqual({ steps: 2, outcome: "stop", result: { doneTag: "settled-via-beforeStep" } })

    // 2. Verify SessionHarnessDriver reports busy=false once SessionLoop settles into standby
    await using project = await memoryProject("p1-harness-driver-idle")
    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "HarnessDriver idle check" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const streamSpy = mockPreparedStream(async () => ({
          stream: (async function* () {
            yield { type: "start" }
            yield { type: "text-start", id: "t1" }
            yield { type: "text-delta", id: "t1", text: "Ready." }
            yield { type: "text-end", id: "t1" }
            const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
            yield { type: "finish-step", finishReason: "stop", usage }
            yield { type: "finish", finishReason: "stop", totalUsage: usage }
          })(),
        }) as Awaited<ReturnType<typeof LLM.stream>>)

        try {
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            parts: [{ type: "text", text: "Ping" }],
          })
          const port = SessionHarnessDriver.open(session.id)
          const snap = await port.snapshot()
          expect(snap.busy).toBe(false)

          const events: unknown[] = []
          await Promise.race([
            (async () => {
              for await (const ev of port.events({ afterSeq: 0, stopWhenIdle: true })) {
                events.push(ev)
              }
            })(),
            Bun.sleep(2_000).then(() => {
              throw new Error("HarnessPort stopWhenIdle stream hung on idle standby session")
            }),
          ])
          expect(events.length).toBeGreaterThan(0)
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  })

  test("P1-2: caches providerBoundInputSchema, TurnToolSurfaceCache across unchanged steps, and memoizes RequestBudget tool payload", async () => {
    const modelA = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })
    const modelB = makeModel({ providerID: "anthropic", id: "claude-sonnet-4-5", npm: "@ai-sdk/anthropic" })
    const schema = z.object({ query: z.string(), limit: z.number().optional() })

    const boundA1 = providerBoundInputSchema({ name: "search", source: "registry", model: modelA, inputSchema: schema })
    const boundA2 = providerBoundInputSchema({ name: "search", source: "registry", model: modelA, inputSchema: schema })
    const boundB1 = providerBoundInputSchema({ name: "search", source: "registry", model: modelB, inputSchema: schema })
    expect(boundA1).toBe(boundA2)
    expect(boundB1).not.toBe(boundA1)

    const sampleTools = {
      search: tool({ description: "Search docs", inputSchema: schema, execute: async () => "ok" }),
    }
    const est1 = RequestBudget.estimateToolPayload(sampleTools)
    const est2 = RequestBudget.estimateToolPayload(sampleTools)
    expect(est2).toEqual(est1)
    expect(est1.chars).toBeGreaterThan(0)
    expect(est1.tokensEst).toBeGreaterThan(0)

    // Verify AgentLoop.executeStep reuses the exact pre-admission RequestBudget estimate when final request is unchanged
    const budgetSpy = spyOn(RequestBudget, "estimateModelMessagePayload")
    const recordedBudgets: number[] = []
    try {
      const dummyUser = {
        id: "msg_u_budget",
        sessionID: "ses_budget",
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: modelA.providerID, modelID: modelA.id },
        time: { created: 1 },
      } as Message.User
      const sharedMessages: ModelMessage[] = [{ role: "user", content: "Hello budget" }]
      const sharedSystem = ["STATIC_SYS_0"]
      const outcome = await AgentLoop.executeStep(
        {
          step: 1,
          sessionID: "ses_budget",
          msgs: [{ info: dummyUser, parts: [] }],
          lastUser: dummyUser,
          lastFinished: undefined,
          acceptedInputMessageIDs: [dummyUser.id],
          abort: new AbortController().signal,
        },
        {
          async resolveTurnConfig() {
            return {
              agentID: "chat",
              maxSteps: 4,
              model: modelA,
              config: {} as Config.Info,
            }
          },
          async beforeTurn() {
            return {
              assistantMessageID: "msg_a_budget",
              tools: sampleTools,
              async admitTurn() {},
              async buildPrompt() {
                return {
                  system: sharedSystem,
                  systemLabels: ["core"],
                  modelMessages: sharedMessages,
                  budgetSystem: sharedSystem,
                  maxOutputTokens: modelA.limit.output,
                }
              },
              async executeProviderStep({ beforeRequest, system, modelMessages, tools }) {
                const allowed = await beforeRequest({
                  system,
                  messages: modelMessages,
                  tools,
                  capacityTokens: 300_000,
                  maxOutputTokens: modelA.limit.output,
                  recordValidatedBudget(est) {
                    recordedBudgets.push(est.totalTokensEst)
                  },
                })
                expect(allowed).toBe(true)
                return { disposition: "stop" }
              },
              async readPostStepMessages() {
                return []
              },
              async stopWithBudgetError() {},
              async onPredictiveCompaction() {},
              async onReactiveCompaction() {},
              async onReactiveBudgetOverflow() {},
            }
          },
        },
      )
      expect(outcome).toBe("stop")
      expect(budgetSpy.mock.calls.length).toBe(1)
      expect(recordedBudgets).toHaveLength(1)
      expect(recordedBudgets[0]).toBeGreaterThan(0)
    } finally {
      budgetSpy.mockRestore()
    }

    await using project = await memoryProject("p1-surface-cache")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await EffectiveConfig.effective()
        const session = await Session.create({ kind: "assistant", title: "Surface cache reuse" })
        const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
        const grants = await resolveOccurrenceHarnessGrants({
          agentID: "coding",
          session,
          agent,
          config,
          includeMcpTools: false,
        })
        const surfaceCache = createTurnToolSurfaceCache()
        const exactSpy = spyOn(ToolRegistry, "exactRuntimeTools")
        const stubProcessor = {
          message: { id: Identifier.ascending("message") },
          ensureToolPart: async () => ({ id: "p1", messageID: "m1", state: { status: "running", metadata: {} } }),
          partFromToolCall: () => undefined,
          holdToolExecutionDeadline: () => ({ [Symbol.dispose]() {} }),
          registerMcpAppToolLifecycle: () => undefined,
        } as any

        try {
          await resolveToolSurface({
            agent,
            agentID: "coding",
            model: modelA,
            session,
            processor: stubProcessor,
            messages: [],
            config,
            harnessGrants: grants,
            occurrenceID: "occ_1",
            prompt: SessionPrompt.prompt,
            surfaceCache,
          })
          const callsAfterStep1 = exactSpy.mock.calls.length

          await resolveToolSurface({
            agent,
            agentID: "coding",
            model: modelA,
            session,
            processor: stubProcessor,
            messages: [],
            config,
            harnessGrants: grants,
            occurrenceID: "occ_1",
            prompt: SessionPrompt.prompt,
            surfaceCache,
          })
          // Base registry tools are reused on unchanged step 2 (zero additional base exactRuntimeTools calls;
          // only empty revealed-tool array if any, or exact same count if base skipped).
          const step2BaseCalls = exactSpy.mock.calls
            .slice(callsAfterStep1)
            .filter((call) => Array.isArray(call[4]) && (call[4] as string[]).length > 0)
          expect(step2BaseCalls).toHaveLength(0)

          // New occurrenceID invalidates cache and re-fetches base tools
          const beforeNewOcc = exactSpy.mock.calls.length
          await resolveToolSurface({
            agent,
            agentID: "coding",
            model: modelA,
            session,
            processor: stubProcessor,
            messages: [],
            config,
            harnessGrants: grants,
            occurrenceID: "occ_2",
            prompt: SessionPrompt.prompt,
            surfaceCache,
          })
          const newOccBaseCalls = exactSpy.mock.calls
            .slice(beforeNewOcc)
            .filter((call) => Array.isArray(call[4]) && (call[4] as string[]).length > 0)
          expect(newOccBaseCalls.length).toBeGreaterThan(0)
        } finally {
          exactSpy.mockRestore()
        }
      },
    })
  })
})
