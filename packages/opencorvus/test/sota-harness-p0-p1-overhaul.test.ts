import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { tool, type ModelMessage } from "ai"
import { Config } from "@/config/config"
import { ContextBudget } from "@/session/context-budget"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { AgentLoop, type TurnCycleAdapter } from "@/runtime/agent-loop"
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
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { mockPreparedStream } from "./fixture/mock-prepared-stream"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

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
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SOTA Harness P0+P1 Overhaul", () => {
  test("P0-1a: leading system roles preserve tool results and user content across adapters", async () => {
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
      const transformed = await ProviderTransform.message(toolTailMsgs, model)
      expect(transformed.map((m) => m.role)).toEqual(["system", "system", "user", "assistant", "tool"])
      expect(transformed[0]?.content).toBe("IMMUTABLE_SYSTEM_0")
      expect(transformed[1]?.content).toBe("MAX_STEPS_REMINDER")
      expect(transformed[2]?.content).toBe("Inspect repo")
      expect(transformed[4]?.content).toMatchObject([
        { type: "tool-result", output: { type: "text", value: "export const a = 1" } },
      ])
    }

    const arrayUserMsgs: ModelMessage[] = [
      { role: "system", content: "IMMUTABLE_SYSTEM_0" },
      { role: "system", content: "LIVE_DELTA_1" },
      { role: "user", content: [{ type: "text", text: "First prompt" }] },
    ]
    const transformedUser = await ProviderTransform.message(arrayUserMsgs, strictModels[0]!)
    expect(transformedUser.map((m) => m.role)).toEqual(["system", "system", "user"])
    expect(transformedUser[1]?.content).toBe("LIVE_DELTA_1")
    expect(transformedUser[2]?.content).toEqual([{ type: "text", text: "First prompt" }])
  })

  test("a deferred tool joins the next streaming request with the routine system prefix intact", async () => {
    await using project = await memoryProject("reveal-system-prefix")
    const model = { providerID: "local-reveal", modelID: "session-prompt-owner-model" }
    const thoughtSignature = "controlled-search-signature"
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [{ name: "capability_search", arguments: { queries: ["browser_observe"] }, thoughtSignature }],
    })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({ browser: { enabled: true } })
        const session = await Session.create({ kind: "assistant", title: "Deferred tool prefix" })
        const reply = await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: "Look up the browser observation capability." }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
        const steps = provider.promptRequests().map(request => {
          const body = request.body as {
            stream: boolean
            tools: { function: { name: string; description: string } }[]
            messages: { role: string; content: string; tool_calls?: unknown[] }[]
          }
          expect(body.stream).toBe(true)
          return {
            system: body.messages.filter(item => item.role === "system").map(item => item.content),
            calls: body.messages.flatMap(item => item.tool_calls ?? []),
            tools: body.tools.map(item => item.function.name),
            search: body.tools.find(item => item.function.name === "capability_search")?.function.description,
          }
        })
        expect(steps).toHaveLength(2)
        const [before, after] = steps
        expect(before!.system[0]).toContain("# Available routine capabilities")
        expect(before!.system[0]).toContain("Use capability_search for missing specialists and extensions.")
        expect(before!.search).toContain("Keywords browse by default.")
        expect(before!.search).toContain("Pass selected results[].ref values in exact_refs")
        expect(before!.tools).toContain("capability_search")
        expect(after!.tools).toEqual([...before!.tools, "browser_observe"])
        expect(after!.system[0]).toBe(before!.system[0])
        expect(after!.calls).toMatchObject([{
          function: { name: "capability_search" }, extra_content: { google: { thought_signature: thoughtSignature } },
        }])
        const history = await Session.messages({ sessionID: session.id })
        expect(history.flatMap(msg => msg.parts).filter(part => part.type === "tool")).toMatchObject([
          { tool: "capability_search", state: { status: "completed" }, metadata: { localReveal: { thoughtSignature } } },
        ])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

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
                metadata: { files: [
                  { filePath: "src/new-helper.ts", type: "add" },
                  { filePath: "src/old-mod.ts", movePath: "src/renamed-mod.ts", type: "move" },
                  { filePath: "src/dead.ts", type: "delete" },
                ] },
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

        // 2. Partition the compact transcript and retain exact chronological order.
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
        const chunks = SessionCompaction.TestHooks.createCompactionTranscript(syntheticMsgs).partition({
          system: ["SYS"],
          promptText: "Fold chunk",
          maxTokens: 500,
        })
        expect(chunks.length - 1).toBeGreaterThanOrEqual(10)
        expect(chunks.flat().map((m) => m.info.id)).toEqual(syntheticMsgs.map((m) => m.info.id))
        for (const [index, chunk] of chunks.slice(0, -1).entries()) {
          const projected = SessionCompaction.TestHooks.createCompactionTranscript(chunk).render({
            system: ["SYS"], promptText: `Fold chunk\n(Chronological segment ${index + 1} of ${chunks.length - 1})`,
            maxTokens: 500,
          })
          expect(projected.totalTokens).toBeLessThanOrEqual(500)
        }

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

  test("P0-2: Stop hook block triggers visible author=hook continuation turn with stop_hook_active", async () => {
    await using project = await memoryDirectory()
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
  }, 30_000)

  test("P0-2: Stop hook settles on the ninth turn after eight blocks", async () => {
    await using project = await memoryDirectory()
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    const testModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })
    await trustProjectHooks(project.path)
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
    const adapter: TurnCycleAdapter<{ doneTag: string }> = {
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

          const events = await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true }))
          expect(events[0]).toMatchObject({ sessionID: session.id, seq: 1, kind: "user_input" })
          expect(events.map((event) => event.seq)).toEqual(Array.from({ length: snap.latestSeq }, (_, i) => i + 1))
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

    // Price the final prepared request once and forward that estimate to the stream.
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
              async buildPrompt() {
                return {
                  system: sharedSystem,
                  systemLabels: ["core"],
                  modelMessages: sharedMessages,
                }
              },
              async executeProviderStep({ beforeRequest, system, modelMessages, tools }) {
                const allowed = await beforeRequest({
                  system,
                  messages: modelMessages,
                  tools,
                  contextBudget: ContextBudget.forRequest({ config: {}, model: modelA, effectiveOutputTokens: modelA.limit.output }),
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
              async onTermination() {},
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
