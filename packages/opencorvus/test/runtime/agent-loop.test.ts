import { describe, expect, test } from "bun:test"
import { tool, jsonSchema, type Tool as AITool, type ModelMessage } from "ai"
import type { Config } from "@/config/config"
import { ContextBudget } from "@/session/context-budget"
import type { Provider } from "@/provider/provider"
import { Message } from "@/session/message"
import { preparedCycle, withPreparedRequest } from "../fixture/prepared-request-adapter"
import {
  AgentLoop,
  collectLoopState,
  currentUnacceptedInputBatch,
  partitionPendingDelivery,
  predictiveCompactionDecision,
  structuredOutputReservation,
  type PreparedTurnStep,
  type TurnCycleAdapter,
  type TurnStepAdapter,
  type TurnStepConfig,
} from "@/runtime/agent-loop"

function mockModel(overrides?: Partial<Provider.Model>): Provider.Model {
  return {
    id: "gpt-test",
    providerID: "openai",
    api: {
      id: "gpt-test",
      url: "https://example.invalid/v1",
      npm: "@ai-sdk/openai",
    },
    name: "GPT Test",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: {
      context: 32_000,
      input: 28_000,
      output: 4_000,
    },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
    ...overrides,
  } as Provider.Model
}

function userMessage(id: string, text: string, extra?: Partial<Message.User>): Message.WithParts {
  return {
    info: {
      id,
      sessionID: "ses_agent_loop_test",
      role: "user",
      author: "user",
      agent: "build",
      model: { providerID: "openai", modelID: "gpt-test" },
      time: { created: 1_000 },
      orderKey: `0000000001000:${id}`,
      ...extra,
    } as Message.User,
    parts: [
      {
        id: `prt_${id}`,
        sessionID: "ses_agent_loop_test",
        messageID: id,
        type: "text",
        text,
      } as Message.TextPart,
    ],
  }
}

function simpleTool(name: string): AITool {
  return tool({
    id: name as any,
    description: `Test tool ${name}`,
    inputSchema: jsonSchema({
      type: "object",
      properties: { value: { type: "string" } },
    }),
    async execute() {
      return { output: "ok" }
    },
  })
}

describe("AgentLoop business-agnostic microkernel", () => {
  test("runTurnCycle drives multi-step ReAct loop via the session adapter until stop and cleanup runs on every step", async () => {
    const events: string[] = []
    const msgs = [userMessage("msg_u1", "solve the task")]
    let stepCalls = 0
    const adapter: TurnStepAdapter & Pick<TurnCycleAdapter, "afterStep"> = {
      async resolveTurnConfig({ step }): Promise<TurnStepConfig> {
        events.push(`resolve:${step}`)
        return {
          agentID: "build",
          maxSteps: 2,
          model: mockModel(),
          config: {} as Config.Info,
          extraSystemBlocks: step === 2 ? [{ label: "domain-hint", text: "verify answer" }] : undefined,
        }
      },
      async beforeTurn({ stepInput, isLastStep }): Promise<PreparedTurnStep> {
        events.push(`before:${stepInput.step}:last=${isLastStep}`)
        return {
          assistantMessageID: `msg_a_${stepInput.step}`,
          tools: { echo: simpleTool("echo") },
          async buildPrompt({ maxStepsPrompt, extraSystemBlocks }) {
            const system = ["base system"]
            const systemLabels = ["base"]
            if (maxStepsPrompt) {
              system.push(maxStepsPrompt)
              systemLabels.push("max-steps")
            }
            for (const block of extraSystemBlocks ?? []) {
              system.push(block.text)
              systemLabels.push(block.label)
            }
            return {
              system,
              systemLabels,
              modelMessages: [{ role: "user", content: "solve the task" }] as ModelMessage[],
            }
          },
          async executeProviderStep({ systemLabels, tools, toolChoice }) {
            stepCalls++
            events.push(`exec:${stepCalls}:${systemLabels.join(",")}`)
            expect(Object.keys(tools)).toEqual(["echo"])
            expect(toolChoice).toBe(stepCalls === 1 ? undefined : "none")
            return {
              disposition: "continue",
            }
          },
          async readPostStepMessages() {
            return msgs
          },
          async onTermination(event) {
            throw new Error(`unexpected termination: ${event.kind}`)
          },
          cleanup() {
            events.push(`cleanup:${stepInput.step}`)
          },
        }
      },
      async afterStep({ step, turn }) {
        events.push(`after:${step}:${turn}`)
        if (turn === "continue") return { kind: "continue" }
        events.push(`complete:${step}`)
        return { kind: "stop" }
      },
    }

    const result = await AgentLoop.runTurnCycle({
      sessionID: "ses_agent_loop_test",
      abort: new AbortController().signal,
      adapter: preparedCycle(msgs, adapter),
    })

    expect(result).toEqual({ steps: 2, outcome: "stop" })
    expect(events).toEqual([
      "resolve:1",
      "before:1:last=false",
      "exec:1:base",
      "cleanup:1",
      "after:1:continue",
      "resolve:2",
      "before:2:last=true",
      "exec:2:base,max-steps,domain-hint",
      "cleanup:2",
      "after:2:stop",
      "complete:2",
    ])
  })

  test("executeStep captures StructuredOutput payload via Ajv validator and stops the turn", async () => {
    const msgs = [
      userMessage("msg_u_struct", "return JSON", {
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: { answer: { type: "number" } },
            required: ["answer"],
            additionalProperties: false,
          },
        },
      }),
    ]
    let capturedInAdapter: unknown
    const adapter: TurnStepAdapter = {
      async resolveTurnConfig() {
        return {
          agentID: "build",
          maxSteps: 3,
          model: mockModel(),
          config: {} as Config.Info,
          outputFormat: (msgs[0]!.info as Message.User).format,
          forceStructuredOutput: true,
        }
      },
      async beforeTurn({ turnConfig }) {
        const reserved = structuredOutputReservation({
          assistantMessageID: "msg_a_struct",
          format: turnConfig.outputFormat,
          model: turnConfig.model,
          onSuccess(value) {
            capturedInAdapter = value
          },
        })
        expect(reserved?.name).toBe("StructuredOutput")
        return {
          assistantMessageID: "msg_a_struct",
          tools: { echo: simpleTool("echo"), StructuredOutput: reserved!.tool },
          async buildPrompt() {
            return {
              system: ["sys"],
              systemLabels: ["base"],
              modelMessages: [{ role: "user", content: "return JSON" }] as ModelMessage[],
            }
          },
          async executeProviderStep({ tools, toolChoice }) {
            expect(Object.keys(tools).sort()).toEqual(["StructuredOutput", "echo"])
            expect(toolChoice).toEqual({ type: "tool", toolName: "StructuredOutput" })
            const invalid = tools.StructuredOutput.execute!(
              { answer: "not-a-number" },
              { toolCallId: "call_bad", messages: [] },
            )
            await expect(invalid).rejects.toThrow("did not match the registered JSON schema")

            const valid = await tools.StructuredOutput.execute!(
              { answer: 42 },
              { toolCallId: "call_ok", messages: [] },
            )
            expect(valid).toMatchObject({ metadata: { valid: true } })
            return { disposition: "continue", structuredOutput: capturedInAdapter }
          },
          async readPostStepMessages() {
            return msgs
          },
          async onTermination() {},
        }
      },
    }

    const { lastUser, lastFinished } = collectLoopState(msgs)
    const outcome = await AgentLoop.executeStep(
      {
        step: 1,
        sessionID: "ses_agent_loop_test",
        msgs,
        lastUser,
        lastFinished,
        acceptedInputMessageIDs: ["msg_u_struct"],
        abort: new AbortController().signal,
      },
      withPreparedRequest(adapter),
    )

    expect(outcome).toBe("stop")
    expect(capturedInAdapter).toEqual({ answer: 42 })
  })

  test("executeStep publishes the owned predictive compaction decision for an oversized message payload", async () => {
    const msgs = [userMessage("msg_anchor", "Start the review"), userMessage("msg_u_big", "x".repeat(40_000))]
    let predictiveCompactionAssistantID: string | undefined

    const adapter: TurnStepAdapter = {
      async resolveTurnConfig() {
        return {
          agentID: "build",
          maxSteps: 4,
          model: mockModel({ limit: { context: 8_000, input: 6_000, output: 1_000 } }),
          config: {} as Config.Info,
        }
      },
      async beforeTurn() {
        return {
          assistantMessageID: "msg_a_compact",
          tools: { echo: simpleTool("echo") },
          async buildPrompt() {
            return {
              system: ["short system"],
              systemLabels: ["base"],
              modelMessages: [{ role: "user", content: "x".repeat(40_000) }] as ModelMessage[],
            }
          },
          async executeProviderStep() {
            return { disposition: "stop" }
          },
          async readPostStepMessages() {
            return msgs
          },
          async onTermination(event) {
            if (event.kind === "budget_error") {
              throw new Error(`unexpected budget error: ${event.error.name}`)
            }
            if (event.kind === "predictive_compaction") {
              predictiveCompactionAssistantID = event.assistantMessageID
            }
          },
        }
      },
    }

    const { lastUser, lastFinished } = collectLoopState(msgs)
    const outcome = await AgentLoop.executeStep(
      {
        step: 1,
        sessionID: "ses_agent_loop_test",
        msgs,
        lastUser,
        lastFinished,
        acceptedInputMessageIDs: ["msg_u_big"],
        abort: new AbortController().signal,
      },
      withPreparedRequest(adapter),
    )

    expect(outcome).toBe("continue")
    expect(predictiveCompactionAssistantID).toBe("msg_a_compact")
  })

  test("executeStep lets provider decide on rough estimate without explicit cap, and enforces ToolSchemaBudgetError when explicit cap is configured", async () => {
    const msgs = [userMessage("msg_u_tools", "hello")]
    const bloatedTools: Record<string, AITool> = {}
    for (let i = 0; i < 40; i++) {
      bloatedTools[`huge_${i}`] = tool({
        id: `huge_${i}` as any,
        description: "D".repeat(1_200),
        inputSchema: jsonSchema({ type: "object", properties: { payload: { type: "string" } } }),
        async execute() {
          return { output: "ok" }
        },
      })
    }

    // 1. Default (no explicit `compaction.max_context_tokens`): rough estimate advises but lets the provider decide.
    let providerCalledWithoutCap = false
    const passthroughAdapter: TurnStepAdapter = {
      async resolveTurnConfig() {
        return {
          agentID: "build",
          maxSteps: 4,
          model: mockModel({ limit: { context: 8_000, input: 6_000, output: 1_000 } }),
          config: {} as Config.Info,
        }
      },
      async beforeTurn({ turnConfig }) {
        return {
          assistantMessageID: "msg_a_schema_passthrough",
          tools: bloatedTools,
          async buildPrompt() {
            return {
              system: ["short system"],
              systemLabels: ["base"],
              modelMessages: [{ role: "user", content: "hello" }] as ModelMessage[],
            }
          },
          async executeProviderStep({ beforeRequest, system, modelMessages, tools }) {
            const allowed = await beforeRequest({
              system,
              messages: modelMessages,
              tools,
              contextBudget: ContextBudget.forRequest({ ...turnConfig, effectiveOutputTokens: 1_000 }),
              maxOutputTokens: 1_000,
            })
            expect(allowed).toBe(true)
            providerCalledWithoutCap = true
            return { disposition: "stop" }
          },
          async readPostStepMessages() {
            return msgs
          },
          async onTermination(event) {
            if (event.kind === "budget_error") {
              throw new Error("must not hard-fail locally without an explicit max_context_tokens cap")
            }
            if (event.kind === "predictive_compaction") {
              throw new Error("must not compact when tool schemas alone exceed budget")
            }
          },
        }
      },
    }

    const { lastUser, lastFinished } = collectLoopState(msgs)
    const passthroughOutcome = await AgentLoop.executeStep(
      {
        step: 1,
        sessionID: "ses_agent_loop_test",
        msgs,
        lastUser,
        lastFinished,
        acceptedInputMessageIDs: ["msg_u_tools"],
        abort: new AbortController().signal,
      },
      passthroughAdapter,
    )
    expect(passthroughOutcome).toBe("stop")
    expect(providerCalledWithoutCap).toBe(true)

    // 2. Explicit `compaction.max_context_tokens`: fails fast with ToolSchemaBudgetError to honor operator cap.
    let recordedErrorName: string | undefined
    const cappedAdapter: TurnStepAdapter = {
      async resolveTurnConfig() {
        return {
          agentID: "build",
          maxSteps: 4,
          model: mockModel({ limit: { context: 8_000, input: 6_000, output: 1_000 } }),
          config: { compaction: { max_context_tokens: 6_000 } } as Config.Info,
        }
      },
      async beforeTurn() {
        return {
          assistantMessageID: "msg_a_schema_fail",
          tools: bloatedTools,
          async buildPrompt() {
            return {
              system: ["short system"],
              systemLabels: ["base"],
              modelMessages: [{ role: "user", content: "hello" }] as ModelMessage[],
            }
          },
          async executeProviderStep() {
            throw new Error("provider must not be called when explicit max_context_tokens budget fails")
          },
          async readPostStepMessages() {
            return msgs
          },
          async onTermination(event) {
            if (event.kind === "budget_error") {
              recordedErrorName = event.error.name
              return
            }
            if (event.kind === "predictive_compaction") {
              throw new Error("must not compact when tool schemas alone exceed budget")
            }
          },
        }
      },
    }

    const outcome = await AgentLoop.executeStep(
      {
        step: 1,
        sessionID: "ses_agent_loop_test",
        msgs,
        lastUser,
        lastFinished,
        acceptedInputMessageIDs: ["msg_u_tools"],
        abort: new AbortController().signal,
      },
      withPreparedRequest(cappedAdapter),
    )

    expect(outcome).toBe("stop")
    expect(recordedErrorName).toBe("ToolSchemaBudgetError")
  })

  test("an earlier queued input joins a fresh target while later arrivals wait for the next turn", () => {
    const queued = userMessage("msg_a", "already queued", { pendingDelivery: true })
    const target = userMessage("msg_b", "current")
    const later = userMessage("msg_c", "arrived during execution", { pendingDelivery: true })
    const history = [queued, target, later]
    const attached = new Set([target.info.id])
    const fresh = partitionPendingDelivery(history, attached)
    const running = partitionPendingDelivery(history, attached, [target.info.id])
    const prepared = partitionPendingDelivery(history, attached, [queued.info.id, target.info.id])
    expect({
      visible: fresh.visible.map((msg) => msg.info.id),
      batch: currentUnacceptedInputBatch(fresh.visible, target.info as Message.User, fresh.deliver),
      running: running.visible.map((msg) => msg.info.id),
      afterCompaction: prepared.visible.map((msg) => msg.info.id),
    }).toEqual({
      visible: ["msg_a", "msg_b"], batch: ["msg_a", "msg_b"], running: ["msg_b"], afterCompaction: ["msg_a", "msg_b"],
    })
  })

  test("copied pending history stays visible alongside the actual local input", () => {
    const copy = userMessage("msg_copy", "source", { copySources: [], pendingDelivery: true })
    const local = userMessage("msg_local", "follow up")
    const { visible, deliver } = partitionPendingDelivery([copy, local], new Set([local.info.id]))
    expect({
      visible: visible.map((msg) => msg.info.id),
      batch: currentUnacceptedInputBatch(visible, local.info as Message.User, deliver),
    }).toEqual({ visible: ["msg_copy", "msg_local"], batch: ["msg_local"] })
  })

  test("partitionPendingDelivery, currentUnacceptedInputBatch, and predictiveCompactionDecision preserve pure contracts", () => {
    const u1 = userMessage("msg_u1", "first")
    const u2 = userMessage("msg_u2", "queued", { pendingDelivery: true })

    const whileAnsweringU1 = partitionPendingDelivery([u1, u2], new Set(["msg_u1"]))
    expect(whileAnsweringU1.visible.map((m) => m.info.id)).toEqual(["msg_u1"])

    const atBoundary = partitionPendingDelivery([u1, u2], new Set())
    expect(atBoundary.visible.map((m) => m.info.id)).toEqual(["msg_u1", "msg_u2"])
    expect(atBoundary.deliver.map((m) => m.info.id)).toEqual(["msg_u2"])

    const batch = currentUnacceptedInputBatch(atBoundary.visible, u2.info as Message.User, atBoundary.deliver)
    expect(batch).toEqual(["msg_u1", "msg_u2"])

    expect(
      predictiveCompactionDecision({
        totalTokensEst: 10_000,
        limit: 8_000,
        usableBudget: 10_000,
        systemTokensEst: 1_000,
        toolSchemaTokensEst: 1_000,
        messagePayloadTokensEst: 8_000,
        mediaTokensEst: 0,
        toolSchemaBudgetRatio: 0.5,
      }),
    ).toEqual({ kind: "compact" })
  })
})
