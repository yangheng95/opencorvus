/**
 * A model that repeats one Tool call or a short Tool-call cycle forever must be
 * stopped with feedback.
 *
 * `DOOM_LOOP_THRESHOLD` only inspects parts of the current assistant message,
 * so it never fires for the common one-Tool-call-per-message shape. Observed
 * 2026-08-17 on Mission ses_-zUXWiACkzzlEtt8eqES: 40+ `panel read_task_artifact`
 * calls alternating two locators, each returning `complete: true,
 * next_offset: null`, one call per completed message, every ~12s for nine
 * minutes until the operator aborted. Every call succeeded, so no error
 * surfaced and nothing bounded it.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { tool, stepCountIs } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { bindToolRepeatCallPolicy } from "@/tool/execution-mode"
import { BashTool } from "@/tool/bash"
import {
  LIVE_PROCESS_POLL_HARD_THRESHOLD,
  LIVE_PROCESS_POLL_SOFT_THRESHOLD,
  ProcessTool,
} from "@/tool/process"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const {
  observeRepeatedToolCall,
  observeRepeatedToolCallDetail,
  evaluateRepeatedToolCall,
  repeatedCallThreshold,
  forgetRepeatedToolCalls,
  DOOM_LOOP_THRESHOLD,
  REPEATED_CALL_SOFT_THRESHOLD,
  REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
  REPEATED_CALL_MAX_CYCLE_LENGTH,
  REPEATED_CALL_RUN_IDLE_MS,
} = SessionProcessor.RepeatedCallTestHooks

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("repeated Tool call runs across assistant turns", () => {
  test.each(["output", "list"])("process %s starts a new run on output, exit and fresh user input", async (action) => {
    const sessionID = `ses_progress_${action}`
    const id = `bg_${action}`
    const handle = BackgroundProcessRegistry.register({
      id, sessionID, pid: 42423, command: "job", description: "progress", cwd: process.cwd(), stop: async () => 0,
    })
    try {
      const tool = bindToolRepeatCallPolicy({}, (await ProcessTool.init()).repeatCallPolicy!)
      const args = action === "list" ? { action } : { action, process_id: id, cursor: 0 }
      let step = 0
      const poll = (user = "first") =>
        evaluateRepeatedToolCall(sessionID, "process", args, Date.now(), String(++step), tool, user)
      for (let i = 1; i <= 7; i++) expect(poll()).toMatchObject({ action: "allow", count: i })
      handle.append("working")
      expect(poll()).toMatchObject({ action: "allow", count: 1 })
      for (let i = 2; i <= 7; i++) expect(poll()).toMatchObject({ action: "allow", count: i })
      handle.markExited(0)
      expect(poll()).toMatchObject({ action: "allow", count: 1, hardThreshold: 6 })
      expect(await BackgroundProcessRegistry.readOutput({ sessionID, processID: id })).toMatchObject({
        output: "working", snapshot: { status: "exited", exitCode: 0 },
      })
      expect([poll().action, poll().action, poll().action]).toEqual(["allow", "allow", "soft_warn"])
      expect(poll("follow-up")).toMatchObject({ action: "allow", count: 1 })
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("compares object values independently of key order and preserves array order and business fields", () => {
    const sessionID = "ses_repeat_semantics"
    const item = { description: "first", order: [1, 2] }
    try {
      const calls = [
        { key: "a", item },
        { item: { order: [1, 2], description: "first" }, key: "a" },
        { item: { ...item, order: [2, 1] }, key: "a" },
        { key: "a", item: { order: [2, 1], description: "second" } },
      ]
      expect(calls.map((args) => observeRepeatedToolCall(sessionID, "save", args))).toEqual([1, 2, 1, 1])
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("foreground descriptions leave the same operation while directory, timeout and command identify new work", async () => {
    await using project = await memoryProject("repeat-bash")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = "ses_repeat_description"
        const tool = bindToolRepeatCallPolicy({}, (await BashTool.init()).repeatCallPolicy!)
        let step = 0
        const check = (overrides: Record<string, unknown> = {}) => {
          const args = { command: "cat report.txt", description: `Read ${++step}`, ...overrides }
          const result = evaluateRepeatedToolCall(sessionID, "bash", args, Date.now(), String(step), tool, "input")
          expect(args.description).toBe(`Read ${step}`)
          return result
        }
        try {
          expect([check(), check(), check(), check()].map((call) => call.action))
            .toEqual(["allow", "allow", "allow", "soft_warn"])
          expect(check({ workdir: "other" })).toMatchObject({ action: "allow", count: 1 })
          expect(check({ workdir: "other", timeout: 2000 })).toMatchObject({ action: "allow", count: 1 })
          expect(check({ workdir: "other", timeout: 2000, command: "cat totals.txt" })).toMatchObject({ action: "allow", count: 1 })
          expect([check({ background: true }).count, check({ background: true }).count]).toEqual([1, 1])
        } finally {
          forgetRepeatedToolCalls(sessionID)
        }
      },
    })
  })

  test("counts byte-identical calls that span separate assistant messages", () => {
    const sessionID = `ses_repeat_${Date.now()}`
    const input = { action: "read_task_artifact", artifact_locator_ref: "al_GIh18i81dETs6b3d", byte_offset: 0 }
    try {
      const observations = Array.from({ length: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1 }, () =>
        observeRepeatedToolCallDetail(sessionID, "panel", input),
      )
      expect(observations.map((entry) => entry.count)).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(observations.at(-1)).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 1,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("detects an A-B-A-B alternating Tool loop across turns", () => {
    const sessionID = `ses_ab_loop_${Date.now()}`
    const first = { action: "read_task_artifact", artifact_locator_ref: "al_first", byte_offset: 0 }
    const second = { action: "read_task_artifact", artifact_locator_ref: "al_second", byte_offset: 0 }
    try {
      let last = { count: 0, cycleLength: 0 }
      const cycleCounts: number[] = []
      for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
        observeRepeatedToolCallDetail(sessionID, "panel", first)
        last = observeRepeatedToolCallDetail(sessionID, "panel", second)
        cycleCounts.push(last.count)
      }
      expect(cycleCounts).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(last).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 2,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("detects a 3-call A-B-C repeating Tool loop across turns", () => {
    const sessionID = `ses_abc_loop_${Date.now()}`
    const calls = [
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_1" }],
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_2" }],
      ["read", { filePath: "notes.md" }],
    ] as const
    try {
      let last = { count: 0, cycleLength: 0 }
      for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
        for (const [tool, input] of calls) {
          last = observeRepeatedToolCallDetail(sessionID, tool, input)
        }
      }
      expect(REPEATED_CALL_MAX_CYCLE_LENGTH).toBeGreaterThanOrEqual(3)
      expect(last).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 3,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("keeps brief interleaving and progressing edit-test cycles below the threshold", () => {
    const sessionID = `ses_progress_${Date.now()}`
    try {
      // Brief A-B interleaving stays well below the repeat threshold.
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 })).toBe(2)

      // Progressing edit -> identical test runs change the edit payload every
      // step, so they form no repeating cycle even past the threshold.
      const observed: number[] = []
      for (let step = 1; step <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 3; step++) {
        observed.push(observeRepeatedToolCall(sessionID, "edit", { filePath: "app.ts", oldString: `v${step - 1}`, newString: `v${step}` }))
        observed.push(observeRepeatedToolCall(sessionID, "bash", { command: "bun test" }))
      }
      expect(observed.every((count) => count === 1)).toBe(true)
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("resets history after the idle window elapses", () => {
    const sessionID = `ses_idle_${Date.now()}`
    const start = 1_700_000_000_000
    try {
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 1_000)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start + 2_000)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 3_000)).toBe(2)
      expect(
        observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start + 3_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
      ).toBe(1)
      expect(
        observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 4_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
      ).toBe(1)
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("keeps sessions independent and forgets a session on demand", () => {
    const first = `ses_a_${Date.now()}`
    const second = `ses_b_${Date.now()}`
    try {
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(second, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(2)
      forgetRepeatedToolCalls(first)
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(second, "panel", { a: 1 })).toBe(2)
    } finally {
      forgetRepeatedToolCalls(first)
      forgetRepeatedToolCalls(second)
    }
  })

  test("applies the higher live-poll ceiling declared by ProcessTool while a background process is running and restores the normal ceiling once stopped", async () => {
    const sessionID = `ses_live_poll_${Date.now()}`
    const processID = `bg_live_${Date.now()}`
    const pollInput = { action: "output", process_id: processID, wait_ms: 1000 }
    const processInit = await ProcessTool.init()
    const processToolObj = bindToolRepeatCallPolicy({}, processInit.repeatCallPolicy!)
    BackgroundProcessRegistry.register({
      id: processID,
      sessionID,
      pid: 42424,
      command: "python -B -m quant.run_research",
      description: "Run quant research",
      cwd: process.cwd(),
      stop: async () => 0,
    })
    try {
      expect(repeatedCallThreshold(sessionID, "process", pollInput, processToolObj)).toMatchObject({
        softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
        threshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
        liveProcessPoll: true,
      })
      expect(repeatedCallThreshold(sessionID, "process", { action: "list" }, processToolObj)).toMatchObject({
        softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
        threshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
        liveProcessPoll: true,
      })
      for (let i = 1; i <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 4; i++) {
        const obs = observeRepeatedToolCallDetail(sessionID, "process", pollInput)
        expect(obs.count).toBe(i)
        expect(obs.count).toBeLessThanOrEqual(LIVE_PROCESS_POLL_HARD_THRESHOLD)
      }

      await BackgroundProcessRegistry.stop({ sessionID, processID })
      expect(repeatedCallThreshold(sessionID, "process", pollInput, processToolObj)).toMatchObject({
        softThreshold: REPEATED_CALL_SOFT_THRESHOLD,
        threshold: REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
        liveProcessPoll: false,
      })
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("evaluateRepeatedToolCall transitions cleanly from allow -> soft_warn -> hard_break across turns and live process polls", async () => {
    const sessionID = `ses_two_tier_${Date.now()}`
    const input = { filePath: "report.md" }
    const processInit = await ProcessTool.init()
    const processToolObj = bindToolRepeatCallPolicy({}, processInit.repeatCallPolicy!)
    try {
      const actions: string[] = []
      for (let i = 1; i <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; i++) {
        const decision = evaluateRepeatedToolCall(sessionID, "read", input, Date.now(), `step:${i}`)
        actions.push(decision.action)
        if (i > REPEATED_CALL_SOFT_THRESHOLD) {
          expect(decision.message).toContain("read")
        }
      }
      expect(actions).toEqual(["allow", "allow", "allow", "soft_warn", "soft_warn", "soft_warn", "hard_break"])

      // Same-step parallel burst triggers soft_warn on the 3rd duplicate before hitting hard_break.
      forgetRepeatedToolCalls(sessionID)
      const burstActions = [1, 2, 3].map(
        () => evaluateRepeatedToolCall(sessionID, "write", { filePath: "out.txt" }, Date.now(), "same-step:0").action,
      )
      expect(burstActions).toEqual(["allow", "allow", "soft_warn"])
      expect(DOOM_LOOP_THRESHOLD).toBe(3)

      // Live background process polls allow up to LIVE_PROCESS_POLL_SOFT_THRESHOLD, then soft-warn with wait_ms, then hard-break.
      forgetRepeatedToolCalls(sessionID)
      const processID = `bg_two_tier_${Date.now()}`
      const pollInput = { action: "output", process_id: processID, wait_ms: 1000 }
      BackgroundProcessRegistry.register({
        id: processID,
        sessionID,
        pid: 42425,
        command: "python train.py",
        description: "Train model",
        cwd: process.cwd(),
        stop: async () => 0,
      })
      const pollDecisions = Array.from({ length: LIVE_PROCESS_POLL_HARD_THRESHOLD + 1 }, (_, idx) =>
        evaluateRepeatedToolCall(sessionID, "process", pollInput, Date.now(), `poll:${idx}`, processToolObj),
      )
      expect(pollDecisions.slice(0, LIVE_PROCESS_POLL_SOFT_THRESHOLD).every((d) => d.action === "allow")).toBe(
        true,
      )
      expect(
        pollDecisions
          .slice(LIVE_PROCESS_POLL_SOFT_THRESHOLD, LIVE_PROCESS_POLL_HARD_THRESHOLD)
          .every((d) => d.action === "soft_warn" && d.message?.includes("wait_ms")),
      ).toBe(true)
      expect(pollDecisions.at(-1)?.action).toBe("hard_break")
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
      forgetRepeatedToolCalls(sessionID)
    }
  })
})

describe("SessionProcessor live two-tier Doom-Loop streaming contract", () => {
  const target = { providerID: "doom-loop-local", modelID: "breaker" }

  function sseChunk(id: string, delta: unknown, finish: string | null) {
    return `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model: target.modelID,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
    })}\n\n`
  }

  async function runProcessorTurn(input: {
    shellPolicy?: boolean
    scriptedStep: (step: number, body: any) => string
    onExecute: (args: { id: string }) => { title: string; output: string; metadata: Record<string, unknown> }
  }) {
    const requests: any[] = []
    let step = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as any
        requests.push(body)
        step += 1
        return new Response(input.scriptedStep(step, body) + "data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        })
      },
    })
    try {
      await using project = await memoryProject("doom-loop-live")
      return await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Local doom-loop transport",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Breaker",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 8_192 },
                  },
                },
              },
            },
          })
          const model = await Provider.getModel(target.providerID, target.modelID)
          const session = await Session.create({ kind: "assistant", title: "Doom-loop test" })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: target,
            time: { created: Date.now() },
          })
          if (user.role !== "user") throw new Error("Expected user message")
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: user.id,
            type: "text",
            text: "Inspect records without looping.",
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: user.id,
            agent: "chat",
            modelID: target.modelID,
            providerID: target.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() },
          })
          if (assistant.role !== "assistant") throw new Error("Expected assistant message")
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.timeout(30_000),
          })
          const inspectTool = tool({
            description: "Inspect one record by id.",
            inputSchema: z.object({ id: z.string() }),
            execute: async (args) => input.onExecute(args),
          })
          if (input.shellPolicy) {
            const policy = (await BashTool.init()).repeatCallPolicy
            if (policy) bindToolRepeatCallPolicy(inspectTool, policy)
          }
          const outcome = await processor.process({
            user,
            sessionID: session.id,
            model,
            agentID: "chat",
            agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat")),
            system: [],
            messages: [{ role: "user", content: "Inspect records without looping." }],
            tools: { inspect_record: inspectTool },
            stopWhen: stepCountIs(10),
            abort: AbortSignal.timeout(30_000),
          })
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          forgetRepeatedToolCalls(session.id)
          return { outcome, persisted, requests }
        },
      })
    } finally {
      await server.stop(true)
    }
  }

  test.each(["advancing", "stalled", "alternating", "failed", "background", "truncated"])(
    "compares completed shell output across streamed steps (%s)",
    async (mode) => {
      const executed: number[] = []
      const advancing = mode === "advancing"
      const attempts = advancing || mode === "alternating" ? 8 : 4
      const { persisted } = await runProcessorTurn({
        shellPolicy: true,
        onExecute: () => {
          const page = mode === "stalled" ? 1 : mode === "alternating" ? 1 + executed.length % 2 : executed.length + 1
          executed.push(page)
          const output = `page ${page}`
          return {
            title: "Page",
            output,
            metadata: {
              refused: false, exit: mode === "failed" ? 1 : 0, background: mode === "background",
              truncated: mode === "truncated", output_bytes: output.length,
            },
          }
        },
        scriptedStep: (step) => {
          if (step > attempts) {
            return sseChunk("complete", { role: "assistant", content: "Finished." }, null) +
              sseChunk("complete-end", {}, "stop")
          }
          return sseChunk(`page-${step}`, {
            role: "assistant",
            tool_calls: [{
              index: 0, id: `page_call_${step}`, type: "function",
              function: { name: "inspect_record", arguments: JSON.stringify({ id: "cursor" }) },
            }],
          }, null) + sseChunk(`page-${step}-end`, {}, "tool_calls")
        },
      })
      const tools = persisted.parts.filter((part) => part.type === "tool")
      expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
      if (advancing) {
        expect(executed).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
        expect(tools.at(-1)?.state).toMatchObject({ status: "completed", output: "page 8" })
      } else {
        if (mode === "alternating") expect(executed).toEqual([1, 2, 1, 2, 1, 2, 1])
        expect(tools[attempts - 1]?.state).toMatchObject({ status: "error", failure: { kind: "repeated-tool-call-warning" } })
      }
    },
    30_000,
  )

  test("soft warning skips the 4th duplicate execution, feeds guidance to the model, and recovers in the same turn", async () => {
    const executedIDs: string[] = []
    const { outcome, persisted, requests } = await runProcessorTurn({
      onExecute: ({ id }) => {
        executedIDs.push(id)
        return { title: `Inspect ${id}`, output: `record:${id}:ok`, metadata: {} }
      },
      scriptedStep: (step) => {
        if (step <= 4) {
          return (
            sseChunk(
              `step-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call_dup_${step}`,
                    type: "function",
                    function: { name: "inspect_record", arguments: JSON.stringify({ id: "rec-1" }) },
                  },
                ],
              },
              null,
            ) + sseChunk(`step-${step}-end`, {}, "tool_calls")
          )
        }
        if (step === 5) {
          return (
            sseChunk(
              `step-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_recovered_5",
                    type: "function",
                    function: { name: "inspect_record", arguments: JSON.stringify({ id: "rec-2" }) },
                  },
                ],
              },
              null,
            ) + sseChunk(`step-${step}-end`, {}, "tool_calls")
          )
        }
        return (
          sseChunk(`step-${step}`, { role: "assistant", content: "Recovered using rec-2 after soft warning." }, null) +
          sseChunk(`step-${step}-end`, {}, "stop")
        )
      },
    })

    expect(outcome).toBe("continue")
    expect(persisted.info.role).toBe("assistant")
    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("stop")
    expect(persisted.info.error).toBeUndefined()
    // 4th duplicate call was skipped before executing underlying tool!
    expect(executedIDs).toEqual(["rec-1", "rec-1", "rec-1", "rec-2"])
    const toolParts = persisted.parts.filter((part) => part.type === "tool")
    const warned = toolParts.find((part) => part.callID === "call_dup_4")
    expect(warned?.state).toMatchObject({
      status: "error",
      failure: {
        classification: "tool-execution",
        kind: "repeated-tool-call-warning",
        message: expect.stringContaining("execution was skipped"),
      },
    })
    // Step 5 received the soft warning tool error in its model input messages.
    expect(JSON.stringify(requests[4]?.messages ?? [])).toContain("execution was skipped")
  }, 30_000)

  test.each([
    ["consecutive", ["same-1", "same-1", "same-1"]],
    ["interleaved", ["same-1", "other", "same-1", "other", "same-1"]],
  ] as const)("same-step third duplicate is skipped before execution (%s)", async (_, ids) => {
    const executedIDs: string[] = []
    const { persisted } = await runProcessorTurn({
      onExecute: ({ id }) => {
        executedIDs.push(id)
        return { title: `Inspect ${id}`, output: `record:${id}:ok`, metadata: {} }
      },
      scriptedStep: (step) => {
        if (step === 1) {
          return (
            sseChunk(
              "burst-1",
              {
                role: "assistant",
                tool_calls: ids.map((id, index) => ({
                  index,
                  id: `burst_call_${index + 1}`,
                  type: "function",
                  function: { name: "inspect_record", arguments: JSON.stringify({ id }) },
                })),
              },
              null,
            ) + sseChunk("burst-1-end", {}, "tool_calls")
          )
        }
        return (
          sseChunk("burst-2", { role: "assistant", content: "Reused existing same-1 result." }, null) +
          sseChunk("burst-2-end", {}, "stop")
        )
      },
    })

    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("stop")
    expect(executedIDs).toEqual(ids.slice(0, -1))
    const warned = persisted.parts.find((part) => part.type === "tool" && part.callID === `burst_call_${ids.length}`)
    expect(warned?.type === "tool" && warned.state).toMatchObject({
      status: "error",
      failure: {
        classification: "tool-execution",
        kind: "repeated-tool-call-warning",
        message: expect.stringContaining("same step"),
      },
    })
  }, 30_000)

  test("ignoring soft warnings past the hard threshold terminates the runaway turn cleanly with zero dangling tool parts", async () => {
    const executedIDs: string[] = []
    const { outcome, persisted } = await runProcessorTurn({
      onExecute: ({ id }) => {
        executedIDs.push(id)
        return { title: `Inspect ${id}`, output: `record:${id}:ok`, metadata: {} }
      },
      scriptedStep: (step) =>
        sseChunk(
          `loop-${step}`,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_stuck_${step}`,
                type: "function",
                function: { name: "inspect_record", arguments: JSON.stringify({ id: "stuck-1" }) },
              },
            ],
          },
          null,
        ) + sseChunk(`loop-${step}-end`, {}, "tool_calls"),
    })

    expect(outcome).toBe("stop")
    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("error")
    expect(persisted.info.error).toBeDefined()
    // Underlying tool executed ONLY 3 times; calls 4, 5, 6 soft-warned, call 7 hard-broke.
    expect(executedIDs).toEqual(["stuck-1", "stuck-1", "stuck-1"])
    const toolParts = persisted.parts.filter((part) => part.type === "tool")
    expect(toolParts).toHaveLength(7)
    expect(toolParts.every((part) => part.state.status === "completed" || part.state.status === "error")).toBe(true)
    const hardBroken = toolParts.find((part) => part.callID === "call_stuck_7")
    expect(hardBroken?.state).toMatchObject({
      status: "error",
      failure: {
        classification: "tool-execution",
        kind: "repeated-tool-call-hard-break",
      },
    })
  }, 30_000)
})
