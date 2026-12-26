import { toolSchemaModel } from "./fixture/tool-schema-model"
import { z } from "zod"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { MockLanguageModelV3, simulateReadableStream } from "ai/test"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { routineToolPrompt, routineToolRefs } from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { isWorkspaceReadOnlyBuiltin, permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { TodoStore } from "@/session/todo-store"
import { BashTool } from "@/tool/bash"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { EditTool } from "@/tool/edit"
import { ProcessTool } from "@/tool/process"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  mock.restore()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function configureSynthesis(steps: number) {
  const ref = { providerID: "openai", modelID: "gpt-sota-kv" }
  await Config.updateProjectPatch({
    model: `${ref.providerID}/${ref.modelID}`,
    agent: { coding: { steps } },
    provider: {
      [ref.providerID]: {
        name: "OpenAI",
        npm: "@ai-sdk/openai",
        api: "http://127.0.0.1:1/v1",
        models: {
          [ref.modelID]: {
            name: "GPT SOTA KV",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 128_000, output: 4_096 },
          },
        },
      },
    },
  })
  return ref
}

describe("SOTA Harness Alignment Contracts", () => {
  test("Wave 1: SessionLoop preserves single static system[0] through maxSteps final synthesis", async () => {
    await using project = await memoryProject("sota-wave1-kv-prefix")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // Verify real 2-step turn (`steps: 2` -> step 2 is `isLastStep === true`) on @ai-sdk/openai
        // keeps `system[0]` byte-for-byte identical between step 1 and final synthesis step 2.
        const ref = await configureSynthesis(2)

        const samplePath = path.join(project.path, "note.txt")
        await fs.writeFile(samplePath, "sota-kv-note\n")

        const capturedPrompts: Array<{
          systemMessages: string[]
          toolCount: number
          toolsJson: string
          toolChoice: unknown
        }> = []
        let callIndex = 0
        using _langSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async (options) => {
              callIndex += 1
              const systemMessages = options.prompt
                .filter((msg) => msg.role === "system")
                .map((msg) => (typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content)))
              const toolCount = Array.isArray(options.tools) ? options.tools.length : 0
              capturedPrompts.push({
                systemMessages,
                toolCount,
                toolsJson: JSON.stringify(options.tools ?? []),
                toolChoice: options.toolChoice,
              })
              if (callIndex === 1) {
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      {
                        type: "tool-call",
                        toolCallId: "call_kv_1",
                        providerExecuted: true,
                        toolName: "read",
                        input: JSON.stringify({ filePath: samplePath }),
                      },
                      {
                        type: "finish",
                        finishReason: { unified: "tool-calls", raw: "tool_calls" },
                        usage: {
                          inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 5, text: 5, reasoning: 0 },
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
                    { type: "text-start", id: "txt_final" },
                    { type: "text-delta", id: "txt_final", delta: "Completed synthesis." },
                    { type: "text-end", id: "txt_final" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 30, noCache: 5, cacheRead: 25, cacheWrite: 0 },
                        outputTokens: { total: 4, text: 4, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const session = await Session.create({ kind: "assistant", title: "Wave 1 KV Prefix Stability" })
        // The execution deadline starts after the real Git project and session exist.
        const signal = AbortSignal.timeout(30_000)
        const reply = await SessionPrompt.prompt({
          sessionID: session.id,
          agent: "coding",
          author: "user",
          model: ref,
          parts: [{ type: "text", text: "Read note.txt and summarize." }],
        }, { signal })
        signal.throwIfAborted()
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
        const history = await Session.messages({ sessionID: session.id })
        const read = history.flatMap((message) => message.parts)
          .find((part) => part.type === "tool" && part.callID === "call_kv_1")
        expect(read).toMatchObject({
          tool: "read",
          state: { status: "completed", output: expect.stringContaining("sota-kv-note") },
        })
        expect(capturedPrompts).toHaveLength(2)

        // Step 1: Single static system[0] (zero volatile system[1] blocks!) + native parallel read-only policy
        expect(capturedPrompts[0]!.systemMessages).toHaveLength(1)
        expect(capturedPrompts[0]!.toolCount).toBeGreaterThan(0)
        expect(capturedPrompts[0]!.systemMessages[0]).toContain(
          "Issue independent read-only calls (`read`, `glob`, `search_code`, `list`, `code_intel`, `webfetch`, `websearch`) in parallel",
        )

        // Step 2 (`isLastStep === true`): Byte-0 `tools` and `system[0]` both stay 100% byte-identical
        // while `toolChoice` switches to `{ type: "none" }` and MAX_STEPS is appended as trailing `system[1]`.
        expect(capturedPrompts[1]!.systemMessages).toHaveLength(2)
        expect(capturedPrompts[1]!.systemMessages[0]).toBe(capturedPrompts[0]!.systemMessages[0])
        expect(capturedPrompts[1]!.toolCount).toBe(capturedPrompts[0]!.toolCount)
        expect(capturedPrompts[1]!.toolsJson).toBe(capturedPrompts[0]!.toolsJson)
        expect(capturedPrompts[1]!.toolChoice).toEqual({ type: "none" })
      },
    })
  }, 90_000)

  test("final synthesis settles disallowed tool responses as protocol errors and accepts the next input", async () => {
    await using project = await memoryProject("synthesis-tool-choice")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = await configureSynthesis(1)
        const session = await Session.create({ kind: "assistant", title: "Synthesis protocol" })
        const filePath = path.join(project.path, "note.txt")
        await fs.writeFile(filePath, "project note")
        const usage = {
          inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        }
        const textParts = (delta: string): LanguageModelV3StreamPart[] => [
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta },
          { type: "text-end", id: "answer" },
        ]
        const signal = AbortSignal.timeout(60_000)
        const ask = async (text: string, chunks: LanguageModelV3StreamPart[], finish: "tool-calls" | "stop") => {
          using _langSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
            new MockLanguageModelV3({
              doStream: async (options) => {
                expect(options.toolChoice).toEqual({ type: "none" })
                expect(options.tools?.length).toBeGreaterThan(0)
                return {
                  stream: simulateReadableStream({
                    chunks: [
                      { type: "stream-start", warnings: [] },
                      ...chunks,
                      { type: "finish", finishReason: { unified: finish, raw: finish }, usage },
                    ],
                  }),
                }
              },
            }),
          )
          return await SessionPrompt.prompt({
            sessionID: session.id,
            agent: "coding",
            author: "user",
            model,
            parts: [{ type: "text", text }],
          }, { signal })
        }
        const violations: LanguageModelV3StreamPart[][] = [
          [{ type: "tool-call", toolCallId: "call_read", toolName: "read", input: JSON.stringify({ filePath }) }],
          [{ type: "tool-input-start", id: "draft", toolName: "read", providerExecuted: true }],
          textParts("Partial answer"),
        ]
        for (const chunks of violations) {
          const reply = await ask("Read note.txt and summarize.", chunks, "tool-calls")
          expect(reply.info).toMatchObject({ finish: "error", error: { name: "APIError", data: { isRetryable: false } } })
          if (reply.info.role !== "assistant" || reply.info.error?.name !== "APIError") throw Error("Expected APIError")
          expect(JSON.parse(reply.info.error.data.responseBody!)).toMatchObject({
            error: { type: "invalid_response_error", code: "tool_choice_violation" },
          })
          if (chunks[0]?.type === "text-start") {
            expect(reply.parts.find((part) => part.type === "text")).toMatchObject({ text: "Partial answer" })
          }
        }
        const final = await ask("Continue with the available context.", textParts("Recovered"), "stop")
        signal.throwIfAborted()
        expect(final.info).toMatchObject({ finish: "stop" })
        expect(final.parts.find((part) => part.type === "text")).toMatchObject({ text: "Recovered" })
      },
    })
  }, 90_000)

  test("Wave 1: Pre-admission predictive compaction gate schedules compaction before admitting any phantom assistant message row", async () => {
    await using project = await memoryProject("sota-wave1-pre-admission-compact")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ref = { providerID: "compact-prov", modelID: "compact-small" }
        await Config.updateProjectPatch({
          model: `${ref.providerID}/${ref.modelID}`,
          compaction: {
            auto: true,
            max_context_tokens: 100_000,
            threshold: 0.7,
            preserve_recent_tokens: 2_000,
          },
          provider: {
            [ref.providerID]: {
              name: "CompactProv",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [ref.modelID]: {
                  name: "Compact Small",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, input: 100_000, output: 4_000 },
                },
              },
            },
          },
        })

        const session = await Session.create({ kind: "assistant", title: "Pre-admission predictive gate" })
        const seedHistoricalTurn = async (index: number, assistantPayload: string, totalTokens: number) => {
          const u = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: ref,
            time: { created: Date.now() - (60 - index * 10) },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: u.id,
            type: "text",
            text: `User question #${index}`,
          })
          const aID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: aID,
              sessionID: session.id,
              parentID: u.id,
              role: "assistant",
              author: "chat",
              agent: "chat",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: {
                total: totalTokens,
                input: totalTokens - 500,
                output: 500,
                reasoning: 0,
                cache: { read: 0, write: 0 },
              },
              providerID: ref.providerID,
              modelID: ref.modelID,
              finish: "stop",
              time: { created: Date.now() - (58 - index * 10), completed: Date.now() - (55 - index * 10) },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: aID,
                type: "text",
                text: assistantPayload,
              },
            ],
          })
        }
        await seedHistoricalTurn(1, "Historical context block alpha ".repeat(4_000), 35_000)
        await seedHistoricalTurn(2, "Short middle turn.", 36_000)
        await seedHistoricalTurn(3, "Short latest turn.", 75_000)

        let observedEventsAtCompactionRequest: string[] = []
        const origControlCreate = SessionControl.create.bind(SessionControl)
        using _controlSpy = spyOn(SessionControl, "create").mockImplementation((input) => {
          const created = origControlCreate(input)
          if (input.sessionID === session.id && input.kind === "compaction_request" && observedEventsAtCompactionRequest.length === 0) {
            observedEventsAtCompactionRequest = SessionEventLog.list(session.id).map((e) => e.kind)
          }
          return created
        })

        let streamCount = 0
        using _langSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async () => {
              streamCount += 1
              const text =
                streamCount === 1
                  ? "## Goal\nContinue follow-up\n## Progress\nCompacted initial turn."
                  : "Post-compaction assistant reply."
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: `txt_${streamCount}` },
                    { type: "text-delta", id: `txt_${streamCount}`, delta: text },
                    { type: "text-end", id: `txt_${streamCount}` },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
                        outputTokens: { total: 12, text: 12, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const reply = await SessionPrompt.prompt({
          sessionID: session.id,
          agent: "chat",
          author: "user",
          model: ref,
          parts: [{ type: "text", text: "Continue with follow-up." }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", time: { completed: expect.any(Number) } })
        expect(streamCount).toBe(2)

        // Exact event log when predictive compaction_request is scheduled transitions from the 4th `user_input`
        // through `active_prefix` and `compaction_request` `session_control` entries (zero phantom `assistant_turn` admitted before compaction!).
        expect(observedEventsAtCompactionRequest).toEqual([
          "user_input",
          "assistant_turn",
          "assistant_turn",
          "user_input",
          "assistant_turn",
          "assistant_turn",
          "user_input",
          "assistant_turn",
          "assistant_turn",
          "user_input",
          "session_control",
          "session_control",
        ])

        // Every recorded assistant_turn event corresponds to a live persisted message in MessageTable (zero deleted phantom rows).
        const persistedIDs = new Set((await Session.messages({ sessionID: session.id })).map((m) => m.info.id))
        const assistantTurnEvents = SessionEventLog.list(session.id, { kinds: ["assistant_turn"] })
        expect(assistantTurnEvents.every((event) => persistedIDs.has(event.ref_id))).toBe(true)
      },
    })
  }, 30_000)

  test("Wave 2: delegate_agent supports background parallel runs, list, wait, multi-turn resume, fork_context, cancel, and parent ownership enforcement", async () => {
    await using project = await memoryProject("sota-wave2-subagent-lifecycle")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const action of ["list", "wait"]) {
          expect(isWorkspaceReadOnlyBuiltin("delegate_agent", { action })).toBe(true)
        }
        expect(
          (
            await permissionDescriptor({
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "delegate_agent",
              args: { instruction: "investigate module" },
            })
          )?.effectClass,
        ).toBe("external_effect")

        const parent = await Session.create({ kind: "assistant", title: "Parent SOTA Subagent Controller" })
        const otherParent = await Session.create({ kind: "assistant", title: "Unrelated Parent" })
        const parentUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: parent.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "parent-model" },
          time: { created: Date.now() },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: parent.id,
          messageID: parentUser.id,
          type: "text",
          text: "Shared parent context fact #42",
        })

        const gates = new Map<string, () => void>()
        const turnCounts = new Map<string, number>()
        const runPrompt = async (promptInput: Parameters<typeof SessionPrompt.prompt>[0]) => {
          const count = (turnCounts.get(promptInput.sessionID) ?? 0) + 1
          turnCounts.set(promptInput.sessionID, count)
          const promptText =
            (promptInput.parts.find((part) => part.type === "text") as { text: string } | undefined)?.text ?? ""
          const inMsg = await Session.updateMessage({
            id: promptInput.messageID ?? Identifier.ascending("message"),
            sessionID: promptInput.sessionID,
            role: "user",
            author: promptInput.author ?? "coding",
            agent: promptInput.agent ?? "coding",
            model: promptInput.model ?? { providerID: "test", modelID: "parent-model" },
            time: { created: Date.now() },
          })
          SessionStatus.beginExecutionOccurrence(promptInput.sessionID, inMsg.id, new AbortController().signal)

          if (promptText.includes("HOLD_UNTIL_GATE")) {
            await new Promise<void>((resolve) => {
              gates.set(promptInput.sessionID, resolve)
            })
          }
          if (promptText.includes("HANG_FOR_CANCEL")) {
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 10_000)
              t.unref?.()
              gates.set(promptInput.sessionID, () => {
                clearTimeout(t)
                resolve()
              })
            })
          }

          const outID = Identifier.ascending("message")
          return Session.persistMessage({
            info: {
              id: outID,
              sessionID: promptInput.sessionID,
              role: "assistant",
              author: "coding",
              parentID: inMsg.id,
              agent: "coding",
              finish: "stop",
              providerID: "test",
              modelID: "parent-model",
              cost: 0,
              tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
              path: { cwd: project.path, root: project.path },
              time: { created: Date.now(), completed: Date.now() },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: promptInput.sessionID,
                messageID: outID,
                type: "text",
                text: `turn=${count}; summary=${promptText.slice(-32).trim()}`,
              },
            ],
          })
        }
        spyOn(SessionPrompt, "prompt").mockImplementation(Object.assign(runPrompt, {
          force: SessionPrompt.prompt.force, schema: SessionPrompt.prompt.schema,
        }))

        const delegate = await DelegateAgentTool.init()
        const makeCtx = (sessionID = parent.id) => ({
          sessionID,
          messageID: "msg_parent_turn",
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          extra: { model: toolSchemaModel("parent-model", "test") },
          messages: [],
          executionAuthority: Object.freeze({
            kind: "conversation" as const,
            sessionID,
            projectID: Instance.project.id,
            directory: Instance.directory,
          }),
          executionSurface: Tool.executionSurface(["delegate_agent"], []),
          metadata: () => {},
        })

        // 2. Spawn two background read-only subagents concurrently
        const bg1Raw = await delegate.execute(
          { instruction: "HOLD_UNTIL_GATE worker-alpha", read_only: true, background: true },
          makeCtx(),
        )
        const bg2Raw = await delegate.execute(
          { instruction: "HOLD_UNTIL_GATE worker-beta", read_only: true, background: true },
          makeCtx(),
        )
        const bg1 = JSON.parse(bg1Raw.output) as { kind: string; session_id: string; status: string; read_only: boolean }
        const bg2 = JSON.parse(bg2Raw.output) as { kind: string; session_id: string; status: string; read_only: boolean }
        expect(bg1).toMatchObject({ kind: "running", status: "running", read_only: true })
        expect(bg2).toMatchObject({ kind: "running", status: "running", read_only: true })

        // 3. List active background subagents
        const batch = z.looseObject({ subagents: z.array(z.object({ status: z.string() })) })
        const listed = batch.parse(JSON.parse((await delegate.execute({ action: "list" }, makeCtx())).output))
        expect(listed.count).toBe(2)
        expect(listed.subagents.map((s) => s.status)).toEqual(["running", "running"])

        // Release both background workers and batch-wait
        gates.get(bg1.session_id)?.()
        gates.get(bg2.session_id)?.()
        const waited = batch.parse(JSON.parse(
          (
            await delegate.execute(
              { action: "wait", session_ids: [bg1.session_id, bg2.session_id], wait_ms: 5_000 },
              makeCtx(),
            )
          ).output,
        ))
        expect(waited.kind).toBe("wait_settled")
        expect(waited.all_settled).toBe(true)
        expect(waited.subagents.map((s) => s.status)).toEqual(["completed", "completed"])

        // 4. Multi-turn resume on bg1 preserves its exact session_id and advances to turn=2
        const resumed = JSON.parse(
          (
            await delegate.execute(
              { action: "resume", session_id: bg1.session_id, instruction: "follow-up check" },
              makeCtx(),
            )
          ).output,
        )
        expect(resumed).toMatchObject({
          kind: "terminal_success",
          session_id: bg1.session_id,
        })
        expect(resumed.handoff).toContain("turn=2")

        // 5. Fork context inherits parent session messages into forked child
        const forked = JSON.parse(
          (
            await delegate.execute(
              { instruction: "inspect inherited context", fork_context: true, read_only: true },
              makeCtx(),
            )
          ).output,
        )
        expect(forked.kind).toBe("terminal_success")
        const forkedHistory = await Session.messages({ sessionID: forked.session_id })
        const forkedTexts = forkedHistory.flatMap((m) =>
          m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text),
        )
        expect(forkedTexts.some((text) => text.includes("Shared parent context fact #42"))).toBe(true)

        // 6. Cancel a running background child & enforce parent ownership isolation
        const hangCancelSpy = spyOn(SessionPrompt, "cancel").mockImplementation((sessionID) => {
          gates.get(sessionID)?.()
          return undefined
        })
        const bgHang = JSON.parse(
          (await delegate.execute({ instruction: "HANG_FOR_CANCEL slow-job", background: true }, makeCtx())).output,
        )
        const cancelled = JSON.parse(
          (await delegate.execute({ action: "cancel", session_id: bgHang.session_id }, makeCtx())).output,
        )
        expect(cancelled.kind).toBe("cancelled")
        expect(cancelled.session_id).toBe(bgHang.session_id)
        expect(SubagentRuntime.getManagedRun(parent.id, bgHang.session_id)).toBeDefined()
        hangCancelSpy.mockRestore()

        await expect(
          delegate.execute({ action: "wait", session_id: bg1.session_id }, makeCtx(otherParent.id)),
        ).rejects.toThrow("not owned by current session")
      },
    })
  }, 30_000)

  test("Wave 3: BashTool yield_time_ms settles fast commands inline and hands running interactive commands to BackgroundProcessRegistry with writable stdin", async () => {
    await using project = await memoryProject("sota-wave3-bash-yield")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Wave 3 Bash Yield" })
        const bash = await BashTool.init()
        const proc = await ProcessTool.init()
        const makeToolCtx = (toolIDs: string[]) => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: { kind: "conversation" as const, projectID: Instance.project.id, directory: Instance.directory, sessionID: session.id },
          executionSurface: Tool.executionSurface(toolIDs, []),
        })

        // 1. Fast command completes within yield_time_ms -> inline settled result, zero background registration
        const fast = await bash.execute(
          {
            command: `bun -e "console.log('FAST_YIELD_OK')"`,
            description: "Run fast inline script",
            yield_time_ms: 10_000,
          },
          makeToolCtx(["bash", "process"]),
        )
        expect(fast.metadata).toMatchObject({
          background: false,
          yielded: false,
          exit: 0,
          process_id: null,
        })
        expect(fast.output).toContain("FAST_YIELD_OK")

        // 2. Interactive command waiting on stdin exceeds yield_time_ms -> auto-promoted to BackgroundProcessRegistry
        const interactiveScript = [
          "process.stdout.write('PROMPT_READY\\n');",
          "process.stdin.setEncoding('utf8');",
          "let buf = '';",
          "process.stdin.on('data', (chunk) => {",
          "  buf += chunk;",
          "  if (buf.includes('\\n')) {",
          "    process.stdout.write('ECHO_REPLY:' + buf.trim() + '\\n');",
          "    process.exit(0);",
          "  }",
          "});",
        ].join(" ")
        const yielded = await bash.execute(
          {
            command: `bun -e ${JSON.stringify(interactiveScript)}`,
            description: "Run interactive REPL script",
            yield_time_ms: 400,
          },
          makeToolCtx(["bash", "process"]),
        )
        expect(yielded.metadata.background).toBe(true)
        expect(yielded.metadata.yielded).toBe(true)
        const processID = yielded.metadata.process_id!
        expect(processID.startsWith("bg_")).toBe(true)

        // Ensure interactive child has emitted PROMPT_READY, then write stdin line via ProcessTool and collect output through exit
        if (!yielded.output.includes("PROMPT_READY")) {
          const ready = await proc.execute(
            {
              action: "output",
              process_id: processID,
              cursor: 0,
              wait_ms: 10_000,
            },
            makeToolCtx(["bash", "process"]),
          )
          expect(ready.output).toContain("PROMPT_READY")
        }

        let interacted = await proc.execute(
          {
            action: "input",
            process_id: processID,
            input: "SOTA_STDIN_PAYLOAD\n",
            eof: true,
            wait_ms: 10_000,
          },
          makeToolCtx(["bash", "process"]),
        )
        let combinedOutput = interacted.output
        let cursor = z.number().optional().parse(interacted.metadata.nextCursor)
        while (interacted.metadata.snapshot?.status === "running") {
          interacted = await proc.execute(
            {
              action: "output",
              process_id: processID,
              cursor,
              wait_ms: 10_000,
            },
            makeToolCtx(["bash", "process"]),
          )
          combinedOutput += `\n${interacted.output}`
          cursor = z.number().optional().parse(interacted.metadata.nextCursor)
        }
        expect(combinedOutput).toContain("ECHO_REPLY:SOTA_STDIN_PAYLOAD")
        expect(interacted.output).toContain("status: exited | exit_code: 0")
      },
    })
  }, 45_000)

  test("Wave 3: EditTool edits[] applies multi-hunk replacements atomically and RunScriptTool bridges read-only todo/memory while blocking mutations", async () => {
    await using project = await memoryProject("sota-wave3-edit-and-ptc")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Wave 3 Atomic Edit & PTC" })
        const target = path.join(project.path, "service.ts")
        const initialContent = [
          "export const host = 'localhost'",
          "export const port = 3000",
          "export const retries = 1",
          "",
        ].join("\n")
        await fs.writeFile(target, initialContent)
        FileTime.read(session.id, target, await fs.readFile(target))

        const edit = await EditTool.init()
        const makeCtx = (tools: string[]) => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: { kind: "conversation" as const, projectID: Instance.project.id, directory: Instance.directory, sessionID: session.id },
          executionSurface: Tool.executionSurface(tools, []),
        })

        // 1. Atomic rollback when a later hunk fails to match
        await expect(
          edit.execute(
            {
              filePath: target,
              edits: [
                { oldString: "export const port = 3000", newString: "export const port = 8080" },
                { oldString: "export const nonExistent = true", newString: "export const nonExistent = false" },
              ],
            },
            makeCtx(["edit"]),
          ),
        ).rejects.toThrow("Edit hunk 2/2 failed (no changes written)")
        expect(await fs.readFile(target, "utf8")).toBe(initialContent)

        // 2. Multi-hunk atomic commit updates all targets in one pass and emits unified diff
        const applied = await edit.execute(
          {
            filePath: target,
            edits: [
              { oldString: "export const host = 'localhost'", newString: "export const host = '0.0.0.0'" },
              { oldString: "export const retries = 1", newString: "export const retries = 5" },
            ],
          },
          makeCtx(["edit"]),
        )
        expect(applied.output).toContain("Edit applied successfully.")
        expect(applied.output).toContain("+export const host = '0.0.0.0'")
        expect(applied.output).toContain("+export const retries = 5")
        expect(await fs.readFile(target, "utf8")).toBe(
          ["export const host = '0.0.0.0'", "export const port = 3000", "export const retries = 5", ""].join("\n"),
        )

        // 3. RunScriptTool bridges read-only todo(read) & memory(list) and rejects mutating actions
        await TodoStore.update({
          sessionID: session.id,
          todos: [{ content: "Verify PTC read-only bridge", status: "in_progress", priority: "high" }],
        })
        const runner = await RunScriptTool.init()
        const ptcOk = await runner.execute(
          {
            code: `
              const todoRes = await tools.todo({ action: "read" });
              const memRes = await tools.memory({ action: "list" });
              const todos = JSON.parse(todoRes.output);
              return { todoCount: todos.length, firstTodo: todos[0].content, memTitle: memRes.title };
            `,
          },
          makeCtx(["run_script", "todo", "memory", "read"]),
        )
        expect(JSON.parse(ptcOk.output.replace(/^Result:\n/, ""))).toMatchObject({
          todoCount: 1,
          firstTodo: "Verify PTC read-only bridge",
        })

        await expect(
          runner.execute(
            { code: `return await tools.todo({ action: "write", todos: [] });` },
            makeCtx(["run_script", "todo", "read"]),
          ),
        ).rejects.toThrow("only permits read-only observation actions inside run_script")

        await expect(
          runner.execute(
            { code: `return await tools.memory({ action: "delete", fileId: "mem_1" });` },
            makeCtx(["run_script", "memory", "read"]),
          ),
        ).rejects.toThrow("only permits read-only observation actions inside run_script")
      },
    })
  }, 30_000)

  test("Wave 4: Fixed minimal tool surface resolves cleanly when capability_search is disabled and SessionEventLog.projectTimeline aggregates rich rollout metrics", async () => {
    await using project = await memoryProject("sota-wave4-minimal-and-timeline")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // 1. Minimal 4-tool surface (`bash`, `edit`, `read`, `write`) with `capability_search: false`
        const cfg = await Config.get()
        const ref = { providerID: "min-prov", modelID: "min-model" }
        await Config.updateProjectPatch({
          model: `${ref.providerID}/${ref.modelID}`,
          provider: {
            [ref.providerID]: {
              name: "MinProv",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [ref.modelID]: {
                  name: "Min Model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        })
        const model = await Provider.getModel(ref.providerID, ref.modelID)
        const nativeCoding = await PrimaryAssistantRegistry.get("coding", { config: await Config.get() })
        const session = await Session.create({ kind: "assistant", title: "Minimal Fixed Surface" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: ref,
          time: { created: Date.now() },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          providerID: ref.providerID,
          modelID: ref.modelID,
          time: { created: Date.now() },
        })
        if (assistant.role !== "assistant") throw new Error("Expected assistant message")

        const minimalTools = ["bash", "edit", "read", "write"] as const
        const grants = createHarnessGrantSet({
          context: { kind: "conversation", agent_id: "coding" },
          owner_revision: "minimal-4",
          grants: minimalTools.map((local_ref) => ({
            ref: capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref }),
            access: "execute",
          })),
        })
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort: new AbortController().signal,
        })
        const resolved = await SessionLoop.resolveTools({
          agent: sessionRuntimeFromNativeAgent({
            ...nativeCoding,
            tools: { global: [...minimalTools] },
          }),
          agentID: "coding",
          model,
          session,
          tools: { capability_search: false },
          processor,
          messages: [],
          config: cfg,
          harnessGrants: grants,
          occurrenceID: user.id,
        })
        expect(Object.keys(resolved)).toEqual(["bash", "edit", "read", "write"])
        const minimalPrompt = routineToolPrompt(routineToolRefs({ harness: grants, visibleToolIDs: minimalTools }))
        expect(minimalPrompt).toContain(
          "The tools declared in your active tool definitions are the complete callable surface for this role.",
        )

        // 2. Rich SessionEventLog payloads & projectTimeline projection
        const toolPartID = Identifier.ascending("part")
        const t0 = Date.now()
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID: "call_tl_1",
          tool: "read",
          state: {
            status: "running",
            input: { filePath: "README.md" },
            time: { start: t0 },
          },
        })
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID: "call_tl_1",
          tool: "read",
          state: {
            status: "completed",
            input: { filePath: "README.md" },
            output: "ok",
            title: "README.md",
            metadata: {},
            time: { start: t0, end: t0 + 42 },
          },
        })
        await Session.updateMessage({
          ...assistant,
          finish: "stop",
          cost: 0.0025,
          tokens: {
            total: 150,
            input: 20,
            output: 30,
            reasoning: 10,
            cache: { read: 90, write: 0 },
          },
          time: { ...assistant.time, completed: t0 + 50 },
        })

        const timeline = SessionEventLog.projectTimeline(SessionEventLog.list(session.id))
        expect(timeline.totals).toMatchObject({
          inputTokens: 20,
          outputTokens: 30,
          reasoningTokens: 10,
          cacheReadTokens: 90,
          cost: 0.0025,
          toolDurationMs: 42,
          toolErrorCount: 0,
          assistantErrorCount: 0,
        })
        expect(timeline.entries.some((entry) => entry.kind === "tool_result" && entry.durationMs === 42)).toBe(true)
        expect(
          timeline.entries.some(
            (entry) =>
              entry.kind === "assistant_turn" &&
              entry.finish === "stop" &&
              entry.model === "min-prov/min-model" &&
              entry.cacheReadTokens === 90,
          ),
        ).toBe(true)
      },
    })
  }, 30_000)
})
