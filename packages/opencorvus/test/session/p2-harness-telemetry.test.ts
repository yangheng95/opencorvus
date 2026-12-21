import { afterEach, describe, expect, test } from "bun:test"
import { tool } from "ai"
import z from "zod"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { REPEAT_CALL_GUARD_METADATA_KEY, SessionEventLog, type SessionEventRecord } from "@/session/event-log"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { Database } from "@/storage/db"
import {
  analyzePromptCompositionSeries,
  fingerprintPromptComposition,
} from "@/session/prompt-composition"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("P2 harness observability: repeat-call guard & capability_search cache loss", () => {
  test("projects repeat-call advisory and hard-break telemetry from SessionProcessor into SessionEventLog and HarnessBenchmarkScorecard", async () => {
    const target = { providerID: "p2-repeat-local", modelID: "runner" }
    let callStep = 0
    const sseChunk = (id: string, delta: unknown, finish: string | null) =>
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: 1,
        model: target.modelID,
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } } : {}),
      })}\n\n`

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        callStep += 1
        return new Response(
          sseChunk(
            `rep-${callStep}`,
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call_probe_${callStep}`,
                  type: "function",
                  function: { name: "probe_status", arguments: JSON.stringify({ target: "same" }) },
                },
              ],
            },
            null,
          ) +
            sseChunk(`rep-${callStep}-end`, {}, "tool_calls") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })

    try {
      await using project = await memoryProject("p2-repeat-guard-telemetry")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Local repeat telemetry transport",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Runner",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 4_096 },
                  },
                },
              },
            },
          })

          const model = await Provider.getModel(target.providerID, target.modelID)
          const session = await Session.create({ kind: "assistant", title: "Repeat telemetry" })
          const uid = Identifier.ascending("message")
          const user = await Session.persistMessage({
            info: {
              id: uid,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: target,
              time: { created: Date.now() },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: uid,
                type: "text",
                text: "Check status repeatedly",
              },
            ],
          })

          const toolLoop = SessionProcessor.createToolLoopState(session.id)
          const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
          const probeStatus = tool({
            description: "Read static status.",
            inputSchema: z.object({ target: z.string() }),
            execute: async () => ({ title: "Status", output: "unchanged-status", metadata: {} }),
          })

          // 7 consecutive identical steps:
          // steps 1-3: allow; steps 4-6: advisory_allow (3 advisories); step 7: hard_break (1 hard break).
          for (let i = 1; i <= 7; i += 1) {
            const assistant = await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID: session.id,
              role: "assistant",
              author: "coding",
              parentID: user.info.id,
              agent: "coding",
              modelID: target.modelID,
              providerID: target.providerID,
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: Date.now() },
            })
            if (assistant.role !== "assistant") throw new Error("Expected assistant")
            const messages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model)
            const processor = SessionProcessor.create({
              assistantMessage: assistant,
              toolLoop,
              sessionID: session.id,
              model,
              abort: AbortSignal.timeout(30_000),
            })
            const disposition = await processor.process({
              user: user.info as Message.User,
              sessionID: session.id,
              model,
              agentID: "coding",
              agent,
              system: [],
              messages,
              tools: { probe_status: probeStatus },
              abort: AbortSignal.timeout(30_000),
            })
            if (i === 7) {
              expect(disposition).toBe("stop")
            }
          }

          // Verify ToolPart metadata persisted on advisory (#4) and hard_break (#7).
          const toolParts = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter((p): p is Message.ToolPart => p.type === "tool")
          const call4 = toolParts.find((p) => p.callID === "call_probe_4")
          const call7 = toolParts.find((p) => p.callID === "call_probe_7")
          expect(call4?.state.status).toBe("completed")
          expect(call4?.state.status === "completed" ? call4.state.metadata[REPEAT_CALL_GUARD_METADATA_KEY] : undefined).toEqual({
            action: "advisory",
            count: 4,
            cycle_length: 1,
          })
          expect(call7?.state.status).toBe("error")
          expect(call7?.state.status === "error" ? call7.state.metadata?.[REPEAT_CALL_GUARD_METADATA_KEY] : undefined).toEqual({
            action: "hard_break",
            count: 7,
            cycle_length: 1,
            same_step_count: 1,
          })

          const events = SessionEventLog.list(session.id)
          expect(events.filter((e) => e.kind === "session_control").map((e) => e.payload.control_kind))
            .toEqual(["genome_pin", "active_prefix_snapshot"])
          expect(events.filter((e) => e.kind === "tool_result" && e.payload.repeat_guard)
            .map((e) => e.payload.repeat_guard)).toEqual([
            { action: "advisory", count: 4, cycle_length: 1 },
            { action: "advisory", count: 5, cycle_length: 1 },
            { action: "advisory", count: 6, cycle_length: 1 },
            { action: "hard_break", count: 7, cycle_length: 1, same_step_count: 1 },
          ])

          const scorecard = SessionEventLog.evaluateHarnessScorecard(session.id)
          let usageReads = 0
          const measured = events.map((event) => event.kind !== "assistant_turn" ? event : {
            ...event,
            payload: {
              ...event.payload,
              get tokens() {
                usageReads++
                return event.payload.tokens
              },
            },
          })
          expect(SessionEventLog.evaluateHarnessScorecard(session.id, measured)).toEqual(scorecard)
          expect(usageReads).toBe(events.filter((event) => event.kind === "assistant_turn").length)
          expect(scorecard.repeatCallAdvisories).toBe(3)
          expect(scorecard.repeatCallSoftWarnings).toBe(0)
          expect(scorecard.repeatCallHardBreaks).toBe(1)
          expect(scorecard.verdict).toBe("needs_attention")
          expect(scorecard.findings.some((f) => f.includes("Repeat-call hard circuit breaker tripped 1 time(s)"))).toBe(true)

          const formatted = SessionEventLog.formatHarnessScorecard(scorecard)
          expect(formatted).toContain("Repeat-call guard: advisories=3 | soft_warnings=0 | hard_breaks=1")
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 30_000)

  test("projects capability_search tool reveals into SessionEventLog and isolates post-reveal KV cache loss from steady follow-ups", async () => {
    await using project = await memoryProject("p2-capability-reveal-cache-loss")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Reveal cache telemetry" })
        const u1ID = Identifier.ascending("message")
        const modelRef = { providerID: "anthropic", modelID: "claude-sonnet-4-5" }
        await Session.persistMessage({
          info: {
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: Date.now() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u1ID,
              type: "text",
              text: "Discover MCP tools then inspect.",
            },
          ],
        })

        const persistAssistantStep = async (input: {
          tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
          finish: string
          addedProviderTools?: number
        }) => {
          const id = Identifier.ascending("message")
          const now = Date.now()
          const baseInfo = {
            id,
            sessionID: session.id,
            parentID: u1ID,
            role: "assistant" as const,
            author: "coding",
            agent: "coding",
            modelID: modelRef.modelID,
            providerID: modelRef.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now },
          }
          await Session.updateMessage(baseInfo)
          if (input.addedProviderTools !== undefined) {
            const partID = Identifier.ascending("part")
            const part = Message.ToolPart.parse({
              id: partID,
              sessionID: session.id,
              messageID: id,
              type: "tool",
              callID: `call_${partID}`,
              tool: "capability_search",
              state: {
                status: "completed",
                input: { queries: ["mcp"], exact_refs: [], limit: 5 },
                output: "{}",
                title: "Capability search",
                metadata: {},
                time: { start: now, end: now + 2 },
              },
            })
            Database.immediateTransaction((db) =>
              Session.writePartInTransaction(db, part, { publish: true, addedProviderTools: input.addedProviderTools }),
            )
          }
          await Session.updateMessage({
            ...baseInfo,
            cost: 0.01,
            tokens: {
              total: input.tokens.input + input.tokens.output + input.tokens.cacheRead + input.tokens.cacheWrite,
              input: input.tokens.input,
              output: input.tokens.output,
              reasoning: 0,
              cache: { read: input.tokens.cacheRead, write: input.tokens.cacheWrite },
            },
            finish: input.finish,
            time: { created: now, completed: now + 5 },
          })
          return id
        }

        // Step 1: initial 10,000-token prefix written to cache; reveals 2 MCP tools (mutates Byte-0 tools table).
        await persistAssistantStep({
          tokens: { input: 0, output: 100, cacheRead: 0, cacheWrite: 10_000 },
          finish: "tool-calls",
          addedProviderTools: 2,
        })
        // Step 2 (post-reveal): Byte-0 tools table changed -> 0 cache read, 12,000 cache write (10,000 prefix tokens lost).
        await persistAssistantStep({
          tokens: { input: 0, output: 120, cacheRead: 0, cacheWrite: 12_000 },
          finish: "tool-calls",
          // A search that reuses an active definition keeps the next step in the steady group.
          addedProviderTools: 0,
        })
        // Step 3 (steady follow-up after skill-only reveal): 12,000/13,000 cache hit (92.31%).
        await persistAssistantStep({
          tokens: { input: 1_000, output: 150, cacheRead: 12_000, cacheWrite: 0 },
          finish: "stop",
        })

        const scorecard = SessionEventLog.evaluateHarnessScorecard(session.id)
        expect(scorecard.capabilitySearchCalls).toBe(2)
        expect(scorecard.capabilityToolRevealEvents).toBe(1)
        expect(scorecard.postRevealFollowUpTurns).toBe(1)
        expect(scorecard.postRevealCacheHitRatePct).toBe(0)
        expect(scorecard.steadyFollowUpCacheHitRatePct).toBe(92.31)
        expect(scorecard.estimatedRevealCacheLossTokens).toBe(10_000)
        expect(scorecard.findings.some((f) => f.includes("capability_search tool-table reveal(s)"))).toBe(true)

        const formatted = SessionEventLog.formatHarnessScorecard(scorecard)
        expect(formatted).toContain("same_input_steady=1 (hit=92.31%) | post_reveal=1 (hit=0%)")
        expect(formatted).toContain("Capability reveals: searches=2 | tool_table_reveals=1 | est_loss_tokens=10000")
      },
    })
  }, 30_000)

  test("a recorded completion without a finish reason closes the timeline step after reopen", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Recorded step" })
      const sessionID = session.id
      const now = Date.now()
      const model = { providerID: "local", modelID: "recorded" }
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
        model, time: { created: now },
      })
      const begin = async (created: number) => Message.Assistant.parse(await Session.beginAssistantReply({
        id: Identifier.ascending("message"), sessionID, parentID: user.id, acceptedInputMessageIDs: [user.id],
        role: "assistant", agent: "chat", author: "chat", ...model, time: { created },
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }))
      const step = await begin(now + 1)
      await Session.updateMessage({
        ...step, time: { ...step.time, completed: now + 2 },
        tokens: { total: 24, input: 10, output: 4, reasoning: 2, cache: { read: 5, write: 3 } },
      })
      Database.close()
      const events = SessionEventLog.list(sessionID)
      expect(events.filter((item) => item.kind === "assistant_turn")).toMatchObject([
        { ref_id: step.id, time_created: now + 1 },
        { ref_id: step.id, payload: { completed_at: now + 2 } },
      ])
      expect(SessionEventLog.projectTimeline(events).entries.filter((item) => item.kind === "assistant_turn")).toMatchObject([
        { label: "assistant_turn [local/recorded] started" },
        { label: "assistant_turn [local/recorded] completed", totalTokens: 24, cacheReadTokens: 5 },
      ])
      const first = SessionEventLog.evaluateHarnessScorecard(sessionID)
      async function followUp(input: number, created: number) {
        const reply = await begin(created)
        await Session.updateMessage({
          ...reply, time: { created, completed: created + 1 },
          tokens: { ...reply.tokens, total: input, input },
        })
        Database.close()
        return SessionEventLog.evaluateHarnessScorecard(sessionID)
      }
      const unknown = await followUp(0, now + 3)
      const miss = await followUp(32, now + 5)
      expect(unknown).toMatchObject({
        assistantTurns: 2, cacheHitRatePct: 27.78, followUpCacheHitRatePct: null, verdict: "sota_healthy",
      })
      expect(first).toMatchObject({
        assistantTurns: 1, firstTurnPromptTokens: 18, outputTokens: 4, reasoningTokens: 2,
        cacheHitRatePct: 27.78, followUpCacheHitRatePct: null, verdict: "sota_healthy",
      })
      expect(miss).toMatchObject({
        assistantTurns: 3, cacheHitRatePct: 10, followUpCacheHitRatePct: 0, verdict: "needs_attention",
      })
      expect(SessionEventLog.formatHarnessScorecard(first)).toContain("overall=27.78% | follow_up=n/a")
      expect(SessionEventLog.formatHarnessScorecard(miss)).toContain("overall=10% | follow_up=0%")
    } })
  }, 30_000)

  test("cache stalls require adjacent measured steps of the same agent, provider and model", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Cache transitions" })
      let now = Date.now()
      async function turn(agent: string, providerID: string, modelID: string, input: number) {
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent,
          model: { providerID, modelID }, time: { created: now++ },
        })
        const reply = await Session.beginAssistantReply({
          id: Identifier.ascending("message"), sessionID, parentID: user.id, acceptedInputMessageIDs: [user.id],
          role: "assistant", agent, author: agent, providerID, modelID, time: { created: now++ },
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updateMessage({
          ...Message.Assistant.parse(reply), time: { ...reply.time, completed: now++ }, finish: "stop",
          tokens: { total: input, input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
      }
      await turn("chat", "local", "first", 100)
      await turn("chat", "local", "second", 200)
      await turn("chat", "other", "second", 300)
      await turn("coding", "other", "second", 400)
      await turn("coding", "other", "second", 0)
      await turn("coding", "other", "second", 500)
      Database.close()
      const warmup = await SessionContextDiagnostics.inspect(sessionID)
      await turn("coding", "other", "second", 600)
      const measured = await SessionContextDiagnostics.inspect(sessionID)
      expect(warmup.cacheHealth).toEqual({
        status: "insufficient_data", multiTurnSteps: 0, stalledCacheSteps: 0, uncachedInputTokens: 1500,
      })
      expect(measured.cacheHealth).toEqual({
        status: "cold", multiTurnSteps: 1, stalledCacheSteps: 1, uncachedInputTokens: 2100,
      })
    } })
  })

  test("cache attribution follows the actual input and tool owner across handoffs and model changes", () => {
    const events: SessionEventRecord[] = []
    const append = (kind: SessionEventRecord["kind"], ref_id: string, payload: Record<string, unknown>) => {
      const seq = events.length + 1
      events.push({ session_id: "s", seq, time_created: seq, kind, ref_id, payload })
    }
    function step(id: string, parent: string, input: number, read: number, overrides: Record<string, unknown> = {}) {
      append("assistant_turn", id, {
        message_id: id, parent_id: parent, agent: "work", provider_id: "p", model_id: "m",
        finish: "tool-calls", tokens: { input, cache: { read } }, ...overrides,
      })
    }
    const reveal = { tool: "capability_search", outcome: "completed", capability_reveal_tools: 1 }
    step("a", "one", 1000, 0)
    append("tool_result", "r1", { ...reveal, message_id: "a" })
    step("b", "one", 300, 200)
    // A reveal at the end of an input cannot explain a new input's tool list.
    append("tool_result", "r2", { ...reveal, message_id: "b" })
    step("c", "two", 500, 0)
    step("d", "two", 100, 900)
    // A late receipt for an earlier step still belongs to its own message.
    append("tool_result", "r3", { ...reveal, message_id: "a" })
    append("tool_result", "unowned", reveal)
    events.push({ ...events[0]!, session_id: "peer", ref_id: "parallel" })
    step("e", "two", 100, 900)
    step("f", "three", 200, 800)
    step("g", "three", 1000, 0, { model_id: "other" })
    step("h", "three", 1000, 0, { model_id: "other", agent: "coding" })
    step("i", "three", 1000, 0, { model_id: "other", agent: "coding", provider_id: "second" })
    step("j", "three", 0, 0, { finish: "error" })
    step("k", "three", 1000, 0)
    step("l", "", 1000, 0)

    const score = SessionEventLog.evaluateHarnessScorecard("s", events)
    expect(score).toMatchObject({
      assistantTurns: 12, capabilityToolRevealEvents: 4,
      postRevealFollowUpTurns: 1, postRevealCacheHitRatePct: 40, estimatedRevealCacheLossTokens: 300,
      steadyFollowUpTurns: 2, steadyFollowUpCacheHitRatePct: 90,
      crossInputTurns: 2, crossInputCacheHitRatePct: 53.33,
      otherFollowUpTurns: 6,
    })
    expect(SessionEventLog.formatHarnessScorecard(score)).toContain("cross_input=2 (hit=53.33%)")
  })

  test("analyzePromptCompositionSeries separates Byte-0 tool-table divergences from system drift and append-only growth", () => {
    const baseSystem = ["STATIC_SYSTEM_PREFIX ".repeat(400)]
    const msg1 = { role: "user", content: "Inspect repository" }
    const msg2 = { role: "assistant", content: "Searching capability..." }
    const msg3 = { role: "tool", content: "Revealed mcp_github_list_prs" }
    const msg4 = { role: "assistant", content: "Listing PRs..." }
    const baseTools = [
      { name: "read", text: '{"type":"object","properties":{"path":{"type":"string"}}}' },
      { name: "capability_search", text: '{"type":"object","properties":{"query":{"type":"string"}}}' },
    ]
    const expandedTools = [
      ...baseTools,
      { name: "mcp_github_list_prs", text: '{"type":"object","properties":{"repo":{"type":"string"}}}' },
    ]

    const s1 = fingerprintPromptComposition({ system: baseSystem, messages: [msg1], toolPayloads: baseTools })
    // Healthy append-only growth with identical tools & system.
    const s2 = fingerprintPromptComposition({ system: baseSystem, messages: [msg1, msg2], toolPayloads: baseTools })
    // Byte-0 tool-table mutation right after capability_search reveal.
    const s3 = fingerprintPromptComposition({
      system: baseSystem,
      messages: [msg1, msg2, msg3],
      toolPayloads: expandedTools,
    })
    // Steady append-only turn after tool-table settles.
    const s4 = fingerprintPromptComposition({
      system: baseSystem,
      messages: [msg1, msg2, msg3, msg4],
      toolPayloads: expandedTools,
    })
    // Hypothetical system[0] drift.
    const s5 = fingerprintPromptComposition({
      system: ["MUTATED_SYSTEM_PREFIX ".repeat(400)],
      messages: [msg1, msg2, msg3, msg4],
      toolPayloads: expandedTools,
    })

    const report = analyzePromptCompositionSeries([
      { fingerprint: s1, usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 8_000 } },
      { fingerprint: s2, usage: { inputTokens: 200, cacheReadTokens: 8_000, cacheWriteTokens: 0 } },
      { fingerprint: s3, usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 9_500 } },
      { fingerprint: s4, usage: { inputTokens: 300, cacheReadTokens: 9_500, cacheWriteTokens: 0 } },
      { fingerprint: s5, usage: { inputTokens: 0, cacheReadTokens: 500, cacheWriteTokens: 9_300 } },
    ])

    expect(report.comparableTransitions).toBe(4)
    expect(report.appendOnlyTransitions).toBe(2)
    expect(report.toolTableDivergences).toBe(1)
    expect(report.systemDivergences).toBe(1)
    expect(report.messagePrefixDivergences).toBe(0)
    expect(report.estimatedToolTableLostPrefixTokens).toBe(s2.totalTokensEst)
    expect(report.observedToolTableCacheLossTokens).toBe(8_200)

    const revealTransition = report.transitions[1]!
    expect(revealTransition.firstDivergentKind).toBe("tools")
    expect(revealTransition.firstDivergentLabel).toBe("tools")
    expect(revealTransition.addedToolNames).toEqual(["mcp_github_list_prs"])
    expect(revealTransition.removedToolNames).toEqual([])
    expect(revealTransition.observedCacheHitRatePct).toBe(0)
    expect(revealTransition.observedCacheLossTokens).toBe(8_200)
  })
})
