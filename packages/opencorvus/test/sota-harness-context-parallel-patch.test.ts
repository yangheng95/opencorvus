import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { simulateReadableStream } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import {
  CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS,
} from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import {
  isWorkspaceReadOnlyBuiltin,
  isWorkspaceSerializedBuiltin,
  permissionDescriptor,
} from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function testOpenAIProviderConfig(modelID: string) {
  return {
    model: `openai/${modelID}`,
    enabled_providers: ["openai"],
    provider: {
      openai: {
        id: "openai",
        name: "OpenAI Test",
        npm: "@ai-sdk/openai",
        env: [],
        options: { apiKey: "test-key" },
        models: {
          [modelID]: {
            id: modelID,
            name: modelID,
            tool_call: true,
            temperature: true,
            reasoning: false,
            attachment: false,
            options: { parallelToolCalls: true },
            modalities: { input: ["text" as const], output: ["text" as const] },
            limit: { context: 128_000, output: 4_096 },
          },
        },
      },
    },
  }
}

describe("SOTA Harness context, Byte-0 KV invariance, native parallel OpenAI calls, and multi-file apply_patch", () => {
  test("Wave 1: OpenAI turn executes 3 parallel read calls + 1 serialized apply_patch call in a single LLM step", async () => {
    await using project = await memoryProject("sota-wave1-openai-parallel-tools")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const modelID = "gpt-5.6-terra"
        await Config.updateProjectPatch(testOpenAIProviderConfig(modelID))

        const fileA = path.join(project.path, "alpha.ts")
        const fileB = path.join(project.path, "beta.ts")
        const fileC = path.join(project.path, "gamma.ts")
        await fs.writeFile(fileA, "export const alpha = 1\n")
        await fs.writeFile(fileB, "export const beta = 2\n")
        await fs.writeFile(fileC, "export const gamma = 3\n")

        const patchText = [
          "*** Begin Patch",
          "*** Update File: alpha.ts",
          "@@",
          "-export const alpha = 1",
          "+export const alpha = 10",
          "*** Add File: summary.ts",
          "+export const total = 15",
          "*** End Patch",
        ].join("\n")

        let streamCalls = 0
        const observedParallelFlags: unknown[] = []
        using _langSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async (options) => {
              streamCalls += 1
              observedParallelFlags.push((options.providerOptions as any)?.openai?.parallelToolCalls)
              if (streamCalls === 1) {
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      {
                        type: "tool-call",
                        toolCallId: "call_read_a",
                        toolName: "read",
                        input: JSON.stringify({ filePath: fileA }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_read_b",
                        toolName: "read",
                        input: JSON.stringify({ filePath: fileB }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_read_c",
                        toolName: "read",
                        input: JSON.stringify({ filePath: fileC }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_patch_multi",
                        toolName: "apply_patch",
                        input: JSON.stringify({ patchText }),
                      },
                      {
                        type: "finish",
                        finishReason: { unified: "tool-calls", raw: "tool_calls" },
                        usage: {
                          inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 20, text: 20, reasoning: 0 },
                        },
                      },
                    ],
                  }),
                }
              }
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: "txt_done" },
                    { type: "text-delta", id: "txt_done", delta: "Read 3 files and applied multi-file patch." },
                    { type: "text-end", id: "txt_done" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 60, noCache: 20, cacheRead: 40, cacheWrite: 0 },
                        outputTokens: { total: 10, text: 10, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const session = await Session.create({ kind: "assistant", title: "OpenAI Native Parallel Batch" })
        const reply = await SessionPrompt.prompt({
          sessionID: session.id,
          agent: "coding",
          author: "user",
          model: { providerID: "openai", modelID },
          parts: [{ type: "text", text: "Inspect alpha, beta, gamma and patch alpha + summary." }],
        })

        expect(reply.info.role).toBe("assistant")
        expect(streamCalls).toBe(2)
        expect(observedParallelFlags).toEqual([true, true])

        const allParts = (await Session.messages({ sessionID: session.id })).flatMap((msg) => msg.parts)
        const completedTools = allParts
          .filter((part): part is Extract<(typeof allParts)[number], { type: "tool" }> => part.type === "tool")
          .map((part) => [part.tool, part.state.status])
        expect(completedTools).toEqual([
          ["read", "completed"],
          ["read", "completed"],
          ["read", "completed"],
          ["apply_patch", "completed"],
        ])

        expect(await fs.readFile(fileA, "utf-8")).toBe("export const alpha = 10\n")
        expect(await fs.readFile(path.join(project.path, "summary.ts"), "utf-8")).toBe("export const total = 15\n")
      },
    })
  }, 30_000)

  test("Wave 2: Byte-0 tools and system[0] remain 100% byte-identical on maxSteps final step via toolChoice: none", async () => {
    await using project = await memoryProject("sota-wave2-byte0-tools-kv")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const modelID = "gpt-5.6-kv"
        await Config.updateProjectPatch({
          ...testOpenAIProviderConfig(modelID),
          agent: {
            coding: {
              steps: 2,
            },
          },
        })

        const targetFile = path.join(project.path, "kv.txt")
        await fs.writeFile(targetFile, "kv-cache-line\n")

        const wireSteps: Array<{
          toolsSerialized: string
          toolCount: number
          systemMessages: string[]
          toolChoice: unknown
        }> = []

        let callCount = 0
        using _langSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async (options) => {
              callCount += 1
              wireSteps.push({
                toolsSerialized: JSON.stringify(options.tools ?? []),
                toolCount: Array.isArray(options.tools) ? options.tools.length : 0,
                systemMessages: options.prompt
                  .filter((msg) => msg.role === "system")
                  .map((msg) => (typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content))),
                toolChoice: options.toolChoice,
              })
              if (callCount === 1) {
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      {
                        type: "tool-call",
                        toolCallId: "call_kv_step1",
                        toolName: "read",
                        input: JSON.stringify({ filePath: targetFile }),
                      },
                      {
                        type: "finish",
                        finishReason: { unified: "tool-calls", raw: "tool_calls" },
                        usage: {
                          inputTokens: { total: 25, noCache: 25, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 6, text: 6, reasoning: 0 },
                        },
                      },
                    ],
                  }),
                }
              }
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: "txt_last" },
                    { type: "text-delta", id: "txt_last", delta: "Final step summary with preserved Byte-0 KV prefix." },
                    { type: "text-end", id: "txt_last" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 35, noCache: 10, cacheRead: 25, cacheWrite: 0 },
                        outputTokens: { total: 8, text: 8, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const session = await Session.create({ kind: "assistant", title: "Byte-0 Tools Invariance" })
        await SessionPrompt.prompt({
          sessionID: session.id,
          agent: "coding",
          author: "user",
          model: { providerID: "openai", modelID },
          parts: [{ type: "text", text: "Read kv.txt and conclude on step 2." }],
        })

        expect(wireSteps).toHaveLength(2)
        // GPT-5 family materializes `apply_patch` as its primary editor and defers `edit` to zero-schema index.
        expect(wireSteps[0]!.toolCount).toBe(CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS.size - 1)
        expect(wireSteps[1]!.toolCount).toBe(wireSteps[0]!.toolCount)
        expect(wireSteps[1]!.toolsSerialized).toBe(wireSteps[0]!.toolsSerialized)
        expect(wireSteps[1]!.systemMessages[0]).toBe(wireSteps[0]!.systemMessages[0])
        expect(wireSteps[1]!.systemMessages).toHaveLength(2)
        expect(wireSteps[1]!.toolChoice).toEqual({ type: "none" })
      },
    })
  }, 30_000)

  test("Wave 3: chat, work, and coding Turn-1 wire context stays within SOTA budget while deferred specialist tools reveal on demand", async () => {
    await using project = await memoryProject("sota-wave3-context-tax")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const modelID = "gpt-5.6-slim"
        await Config.updateProjectPatch(testOpenAIProviderConfig(modelID))

        const measureTurn1 = async (agent: "coding" | "chat" | "work") => {
          let systemChars = 0
          let toolsChars = 0
          let toolNames: string[] = []
          using _spy = spyOn(Provider, "getLanguage").mockResolvedValue(
            new MockLanguageModelV3({
              doStream: async (options) => {
                systemChars = options.prompt
                  .filter((msg) => msg.role === "system")
                  .reduce(
                    (acc, msg) =>
                      acc + (typeof msg.content === "string" ? msg.content.length : JSON.stringify(msg.content).length),
                    0,
                  )
                toolsChars = JSON.stringify(options.tools ?? []).length
                toolNames = Array.isArray(options.tools)
                  ? options.tools.map((item: any) => item.name).sort()
                  : []
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      { type: "text-start", id: "t1" },
                      { type: "text-delta", id: "t1", delta: "ok" },
                      { type: "text-end", id: "t1" },
                      {
                        type: "finish",
                        finishReason: { unified: "stop", raw: "stop" },
                        usage: {
                          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 1, text: 1, reasoning: 0 },
                        },
                      },
                    ],
                  }),
                }
              },
            }),
          )
          const session = await Session.create({ kind: "assistant", title: `Measure ${agent}` })
          await SessionPrompt.prompt({
            sessionID: session.id,
            agent,
            author: "user",
            model: { providerID: "openai", modelID },
            parts: [{ type: "text", text: "hi" }],
          })
          return { totalChars: systemChars + toolsChars, systemChars, toolsChars, toolNames }
        }

        const codingWire = await measureTurn1("coding")
        const chatWire = await measureTurn1("chat")
        const workWire = await measureTurn1("work")

        // GPT-5 family keeps `apply_patch` materialized at Revision 0 and moves `edit` to deferred index.
        const gpt5Expected = (ids: ReadonlySet<string>) => [...ids].filter((id) => id !== "edit").sort()
        expect(codingWire.toolNames).toEqual(gpt5Expected(CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS))
        expect(chatWire.toolNames).toEqual(gpt5Expected(CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS))
        expect(workWire.toolNames).toEqual(gpt5Expected(CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS))
        expect(codingWire.toolNames).toContain("apply_patch")
        expect(workWire.toolNames).toContain("work_artifact_inspect")

        // Verified SOTA budget ceilings (down from 206.7 KB on chat and 272.5 KB on work):
        expect(codingWire.totalChars).toBeLessThan(98_000)
        expect(chatWire.totalChars).toBeLessThan(112_000)
        expect(workWire.totalChars).toBeLessThan(115_000)

        // Verify deferred specialist capabilities appear in zero-schema system[0] index,
        // reveal monotonically on demand by exact tool names in 1 step, and keep system[0] byte-identical across steps:
        let revealStep = 0
        let revealedStep2Tools: string[] = []
        const revealStepSystems: string[] = []
        using _revealSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async (options) => {
              revealStep += 1
              const sys0 = options.prompt.find((msg) => msg.role === "system")
              revealStepSystems.push(typeof sys0?.content === "string" ? sys0.content : JSON.stringify(sys0?.content ?? ""))
              if (revealStep === 1) {
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      {
                        type: "tool-call",
                        toolCallId: "call_work_skill",
                        toolName: "skill",
                        input: JSON.stringify({ name: "work-artifacts" }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_reveal_work_specialists",
                        toolName: "capability_search",
                        input: JSON.stringify({
                          queries: ["work_artifact_author", "work_artifact_inspect", "publish_interactive_artifact", "schedule"],
                          kinds: ["tool"],
                          limit: 5,
                        }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_work_glob",
                        toolName: "glob",
                        input: JSON.stringify({ patterns: ["*.xlsx"] }),
                      },
                      {
                        type: "tool-call",
                        toolCallId: "call_reveal_work_review",
                        toolName: "capability_search",
                        input: JSON.stringify({ queries: ["work_artifact_validate", "work_artifact_deliver"], kinds: ["tool"] }),
                      },
                      {
                        type: "finish",
                        finishReason: { unified: "tool-calls", raw: "tool_calls" },
                        usage: {
                          inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 8, text: 8, reasoning: 0 },
                        },
                      },
                    ],
                  }),
                }
              }
              revealedStep2Tools = Array.isArray(options.tools)
                ? options.tools.map((item: any) => item.name).sort()
                : []
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: "t_rev" },
                    { type: "text-delta", id: "t_rev", delta: "Specialists revealed." },
                    { type: "text-end", id: "t_rev" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 30, noCache: 15, cacheRead: 15, cacheWrite: 0 },
                        outputTokens: { total: 4, text: 4, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const workSession = await Session.create({ kind: "assistant", title: "Work Specialist Reveal" })
        await SessionPrompt.prompt({
          sessionID: workSession.id,
          agent: "work",
          author: "user",
          model: { providerID: "openai", modelID },
          parts: [{ type: "text", text: "Inspect the project, load work-artifacts and reveal Office authoring and review tools, publish_interactive_artifact, and schedule." }],
        })
        const workMessages = await Session.messages({ sessionID: workSession.id })
        const receipts = workMessages.flatMap(({ parts }) => parts.flatMap((part) =>
          part.type === "tool" ? [[part.callID, part.state.status]] : [],
        ))
        expect(receipts).toEqual([
          ["call_work_skill", "completed"],
          ["call_reveal_work_specialists", "completed"],
          ["call_work_glob", "completed"],
          ["call_reveal_work_review", "completed"],
        ])
        expect(revealStepSystems).toHaveLength(2)
        expect(revealStepSystems[0]).toContain("Deferred authorized tools (call capability_search with exact tool names or keywords to load schemas on demand):")
        expect(revealStepSystems[0]).toContain("work_artifact_author")
        expect(revealStepSystems[0]).toContain("schedule")
        expect(revealStepSystems[1]).toBe(revealStepSystems[0])
        expect(revealedStep2Tools).toEqual(
          expect.arrayContaining([
            "work_artifact_author",
            "work_artifact_inspect",
            "work_artifact_validate",
            "work_artifact_deliver",
            "publish_interactive_artifact",
            "schedule",
          ]),
        )
      },
    })
  }, 45_000)

  test("Wave 4: apply_patch atomically executes Add + Update/Move + Delete with FileCheckpoints revert, write_local permission scope, and zero-write rollback on hunk mismatch", async () => {
    await using project = await memoryProject("sota-wave4-apply-patch")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const srcDir = path.join(project.path, "src")
        await fs.mkdir(srcDir, { recursive: true })
        const legacyPath = path.join(srcDir, "legacy.ts")
        const modernPath = path.join(srcDir, "modern.ts")
        const obsoletePath = path.join(srcDir, "obsolete.ts")
        const createdPath = path.join(srcDir, "created.ts")

        const initialLegacy = [
          "export function greet(name: string) {",
          "  return `hello ${name}`",
          "}",
          "",
          "export const version = 1",
          "",
        ].join("\n")
        const initialObsolete = "export const deprecated = true\n"
        await fs.writeFile(legacyPath, initialLegacy, "utf-8")
        await fs.writeFile(obsoletePath, initialObsolete, "utf-8")

        const multiPatch = [
          "*** Begin Patch",
          "*** Add File: src/created.ts",
          "+export const created = 'v4a'",
          "*** Update File: src/legacy.ts",
          "*** Move to: src/modern.ts",
          "@@ export function greet(name: string) {",
          "-  return `hello ${name}`",
          "+  return `welcome ${name}`",
          "@@",
          "-export const version = 1",
          "+export const version = 2",
          "*** Delete File: src/obsolete.ts",
          "*** End Patch",
        ].join("\n")

        // 1. Verify permission classification, serialization flags, and filesystem scope extraction (including Move to):
        expect(isWorkspaceReadOnlyBuiltin("apply_patch", { patchText: multiPatch })).toBe(false)
        expect(isWorkspaceSerializedBuiltin("apply_patch", { patchText: multiPatch })).toBe(true)
        const descriptor = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "apply_patch",
          args: { patchText: multiPatch },
        })
        expect(descriptor?.effectClass).toBe("write_local")
        expect(descriptor?.scope.resource).toMatchObject({
          scope_type: "filesystem",
          paths: [createdPath, legacyPath, modernPath, obsoletePath].sort(),
        })

        // 2. Execute atomic multi-file patch:
        const session = await Session.create({ kind: "assistant", title: "ApplyPatch Atomic Suite" })
        FileTime.read(session.id, legacyPath, await fs.readFile(legacyPath))
        FileTime.read(session.id, obsoletePath, await fs.readFile(obsoletePath))

        const applyPatch = await ApplyPatchTool.init()
        const messageID = Identifier.ascending("message")
        const result = await applyPatch.execute(
          { patchText: multiPatch },
          {
            sessionID: session.id,
            messageID,
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            metadata() {},
            executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
            executionSurface: Tool.executionSurface(["apply_patch"], []),
          },
        )

        expect(result.title).toBe(
          ["Success. Updated the following files:", "A src/created.ts", "M src/modern.ts", "D src/obsolete.ts"].join(
            "\n",
          ),
        )
        expect(result.metadata.files.map((file) => [file.type, file.relativePath])).toEqual([
          ["add", "src/created.ts"],
          ["move", "src/modern.ts"],
          ["delete", "src/obsolete.ts"],
        ])
        expect(await fs.readFile(createdPath, "utf-8")).toBe("export const created = 'v4a'\n")
        expect(await fs.readFile(modernPath, "utf-8")).toContain("return `welcome ${name}`")
        expect(await fs.readFile(modernPath, "utf-8")).toContain("export const version = 2")
        expect(await fs.stat(legacyPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
        expect(await fs.stat(obsoletePath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")

        // 3. Zero-write pre-verification rollback when a later file hunk mismatches:
        const modernBeforeFailedBatch = await fs.readFile(modernPath, "utf-8")
        const untouchedAddPath = path.join(srcDir, "untouched.ts")
        const failingBatch = [
          "*** Begin Patch",
          "*** Add File: src/untouched.ts",
          "+export const untouched = 1",
          "*** Update File: src/modern.ts",
          "@@",
          "-export const version = 2",
          "+export const version = 99",
          "*** Update File: src/created.ts",
          "@@",
          "-export const nonexistent = 'mismatch'",
          "+export const nonexistent = 'boom'",
          "*** End Patch",
        ].join("\n")

        await expect(
          applyPatch.execute(
            { patchText: failingBatch },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
              executionSurface: Tool.executionSurface(["apply_patch"], []),
            },
          ),
        ).rejects.toThrow("apply_patch verification failed")

        expect(await fs.readFile(modernPath, "utf-8")).toBe(modernBeforeFailedBatch)
        expect(await fs.stat(untouchedAddPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")

        // 4. FileCheckpoints revert restores all 4 paths back to exact pre-patch state:
        const records = await FileCheckpoints.forMessages(session.id, new Set([messageID]))
        expect(records).toHaveLength(1)
        await FileCheckpoints.revert(session.id, records)
        expect(await fs.readFile(legacyPath, "utf-8")).toBe(initialLegacy)
        expect(await fs.readFile(obsoletePath, "utf-8")).toBe(initialObsolete)
        expect(await fs.stat(createdPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
        expect(await fs.stat(modernPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
      },
    })
  }, 30_000)
})
