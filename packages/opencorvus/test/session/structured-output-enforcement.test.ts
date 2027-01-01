import { afterEach, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import type { Provider as ProviderType } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import {
  STRUCTURED_OUTPUT_DESCRIPTION,
  structuredOutputToolChoice,
} from "@/runtime/turn-budget"
import { Session } from "@/session"
import {
  completedReplyToUserMessage,
  operatorInputStop,
  readStructuredOutputEnforcement,
  settledRecoveryReplyExistsInTransaction,
  STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY,
} from "@/session/completed-reply"
import { Database } from "@/storage/db"
import { SessionPrompt } from "@/session/prompt"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionWake } from "@/session/wake"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

const testModel: ProviderType.Model = {
  id: "structured-enforcement-model",
  providerID: "structured-enforcement-provider",
  name: "Structured Enforcement Model",
  limit: { context: 1_000_000, input: 900_000, output: 4_096 },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  capabilities: {
    toolcall: true,
    attachment: false,
    reasoning: false,
    temperature: true,
    interleaved: false,
    input: { text: true, image: false, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  api: { id: "structured-enforcement-model", url: "https://test.invalid", npm: "@ai-sdk/openai" },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-01",
} as ProviderType.Model

const answerSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    score: { type: "number" },
  },
  required: ["summary", "score"],
  additionalProperties: false,
} as const

const model = { providerID: "local-structured", modelID: "session-prompt-owner-model" }
const answer = { summary: "Recovered structured answer", score: 98 }
const forced = { type: "function", function: { name: "StructuredOutput" } }

async function submit(
  retryCount: number,
  responses: (Record<string, unknown> | undefined)[],
  { schema = answerSchema, failPromptFrom }: { schema?: Record<string, unknown>; failPromptFrom?: number } = {},
) {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    failPromptFrom,
    promptToolCalls: responses.map((args, index) =>
      args && { id: `answer_${index}`, name: "StructuredOutput", arguments: args },
    ),
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    return await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Structured recovery" })
        const recoveryStates = (ids: string[]) => Database.transaction((db) => ids.map((messageID) => ({
          messageID,
          state: settledRecoveryReplyExistsInTransaction(db, { sessionID: session.id, messageID }) ? "settled" : "needs_recovery",
        })))
        const recovery: ReturnType<typeof recoveryStates>[] = []
        const reply = await SessionPrompt.withStepHook(session.id, async ({ turn }) => {
          if (turn !== "restart") return
          const history = await Session.messages({ sessionID: session.id })
          const inputs = history.filter(({ info }) => info.role === "user").map(({ info }) => info.id)
          recovery.push(recoveryStates(inputs))
        }, () => SessionPrompt.prompt({
          sessionID: session.id,
          author: "user",
          agent: "coding",
          model,
          extra: { surface: "right-sidebar" },
          format: { type: "json_schema", schema, retryCount },
          parts: [{ type: "text", text: "Evaluate the release readiness and return JSON." }],
        }))
        await SessionPrompt.waitForFinish(session.id, project.path)
        Database.close()
        Database.Client()
        const history = await Session.messages({ sessionID: session.id })
        const ids = history.filter(({ info }) => info.role === "user").map(({ info }) => info.id)
        recovery.push(recoveryStates(ids))
        expect(recovery).toEqual([
          ...ids.slice(1).map((_, index) => ids.slice(0, index + 2).map((messageID) => ({ messageID, state: "needs_recovery" }))),
          ids.map((messageID) => ({ messageID, state: "settled" })),
        ])
        for (const id of ids) {
          const replay = await completedReplyToUserMessage(session.id, id, true)
          expect(replay?.info.id).toBe(reply.info.id)
        }
        expect(reply.info).toMatchObject({ acceptedInputMessageIDs: ids, parentID: ids.at(-1) })
        const requests = provider.promptRequests().map(({ body }) => body as {
          stream: boolean
          model: string
          tools: { function: { name: string; description: string; parameters: unknown } }[]
          tool_choice?: unknown
        })
        for (const request of requests) expect(request).toMatchObject({ stream: true, model: model.modelID })
        return { reply, history, requests }
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}

afterEach(resetMemoryDatabase)

describe("StructuredOutput json_schema enforcement", () => {
  const integers = { type: "array", items: { type: "integer" } }
  const cases: [string, Record<string, unknown>, unknown][] = [
    ["integer array", integers, [1, 2, 3]],
    ["empty array", integers, []],
    ["string", { type: "string" }, "approved"],
    ["empty string", { type: "string" }, ""],
    ["boolean", { type: "boolean" }, false],
    ["integer", { type: "integer" }, 0],
    ["null", { type: "null" }, null],
    ["union", { anyOf: [integers, { type: "string" }] }, [3, 2]],
    ["reference", { $ref: "#/$defs/rows", $defs: { rows: integers } }, [7]],
  ]
  for (const [label, schema, value] of cases) {
    test(`streams object arguments and persists the original ${label} result across reopen`, async () => {
      const { reply, requests, history } = await submit(0, [{ value }], { schema })
      const { $defs, ...result } = schema
      expect(requests.map((request) => request.tools.find((tool) => tool.function.name === "StructuredOutput")?.function.parameters))
        .toEqual([{
          ...($defs ? { $defs } : {}),
          type: "object", properties: { value: result }, required: ["value"], additionalProperties: false,
        }])
      const stored = history.find(({ info }) => info.id === reply.info.id)
      const expected = { role: "assistant", finish: "stop", structured: value }
      expect(reply.info).toMatchObject(expected)
      expect(stored?.info).toMatchObject(expected)
      expect(stored?.parts.find((part) => part.type === "tool")).toMatchObject({
        tool: "StructuredOutput", state: { status: "completed", input: { value } },
      })
    }, 30_000)
  }

  test("an ordinary object keeps its declared arguments and stored shape", async () => {
    const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false }
    const { requests, history, reply } = await submit(0, [{ answer: "ok" }], { schema })
    expect(requests[0]?.tools.find((tool) => tool.function.name === "StructuredOutput")?.function.parameters).toEqual(schema)
    expect(history.find(({ info }) => info.id === reply.info.id)?.info).toMatchObject({
      finish: "stop", structured: { answer: "ok" },
    })
  }, 30_000)

  test("an invalid array result retries through a visible control and persists the corrected value", async () => {
    const { requests, history, reply } = await submit(2, [undefined, { value: [1, "2"] }, { value: [1, 2] }], { schema: integers })
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced, forced])
    expect(requests[2]?.tools).toEqual(requests[0]?.tools)
    const calls = history.flatMap(({ parts }) => parts.filter((part) => part.type === "tool"))
    expect(calls.map((part) => [part.callID, part.state.status])).toEqual([["answer_1", "error"], ["answer_2", "completed"]])
    const control = history.find(({ info }) => info.role === "user" && readStructuredOutputEnforcement(info)?.attempt === 1)
    expect(control?.parts[0]).toMatchObject({ type: "text", source: "system", kind: "control" })
    expect(history.find(({ info }) => info.id === reply.info.id)?.info).toMatchObject({ finish: "stop", structured: [1, 2] })
  }, 30_000)

  test("a cold permission continuation reconstructs the same response envelope and persists false", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [
        {
          id: "review-command",
          name: "bash",
          arguments: { command: "printf reviewed", description: "Report the review result", timeout: 10_000 },
        },
        { id: "review-result", name: "StructuredOutput", arguments: { value: false } },
      ],
    })
    try {
      await writeControlledProject(project.path, model, provider.apiURL)
      // Exit the original prompt owner at the durable permission request, so
      // the reply must rebuild its tools from the persisted user format.
      const owner = Bun.spawn([process.execPath, "--config=./test/empty-bunfig.toml", "--eval", `
        import "./src/application/composition"
        import { Bus } from "./src/bus"
        import { PermissionAuthority } from "./src/permission/authority"
        import { Instance } from "./src/project/instance"
        import { declareNativeTaskProcessDeployment } from "./src/runtime/task-process-deployment"
        import { Session } from "./src/session"
        import { SessionPrompt } from "./src/session/prompt"
        declareNativeTaskProcessDeployment()
        await Instance.provide({ directory: process.env.REVIEW_PROJECT, fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Structured permission recovery" })
          Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
            if (properties.sessionID === session.id) process.exit(86)
          })
          await SessionPrompt.prompt({
            sessionID: session.id, agent: "coding", author: "user", model: ${JSON.stringify(model)},
            format: { type: "json_schema", schema: { type: "boolean" }, retryCount: 0 },
            parts: [{ type: "text", text: "Run the review command and return a boolean." }],
          })
        } })
      `], {
        cwd: path.resolve(import.meta.dir, "../.."),
        env: { ...process.env, REVIEW_PROJECT: project.path },
        stdout: "ignore", stderr: "pipe",
      })
      const [exit, stderr] = await Promise.all([owner.exited, new Response(owner.stderr).text()])
      expect(exit, stderr.slice(-1000)).toBe(86)
      await Instance.provide({ directory: project.path, fn: async () => {
        const request = (await PermissionAuthority.list()).find((item) => item.toolCallID === "review-command")
        if (!request) throw new Error("Expected the persisted command approval request")
        await PermissionAuthority.reply({
          requestID: request.id, decision: "allow_once", actorID: "review-operator", autoReply: false,
        })
        await SessionPrompt.waitForFinish(request.sessionID, project.path)
        const history = await Session.messages({ sessionID: request.sessionID })
        expect(history.find(({ info }) => info.id === request.messageID)?.parts).toContainEqual(
          expect.objectContaining({ type: "tool", callID: "review-command", state: expect.objectContaining({ status: "completed" }) }),
        )
        expect(history.at(-1)?.info).toMatchObject({ role: "assistant", finish: "stop", structured: false })
        const declarations = provider.promptRequests().map(({ body }) => {
          const request = body as { tools: { function: { name: string; parameters: unknown } }[] }
          return request.tools.find((item) => item.function.name === "StructuredOutput")?.function.parameters
        })
        const parameters = {
          type: "object", properties: { value: { type: "boolean" } }, required: ["value"], additionalProperties: false,
        }
        expect(declarations).toEqual([parameters, parameters])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test("recovers via a visible orchestrator control step with forced toolChoice and invariant Byte-0 tools when the model ends with plain prose", async () => {
    const { reply, requests, history } = await submit(2, [undefined, answer])
    expect(requests).toHaveLength(2)
    const [first, retry] = requests
    expect(first!.tools.find((tool) => tool.function.name === "StructuredOutput")?.function.description)
      .toBe(STRUCTURED_OUTPUT_DESCRIPTION)
    expect(retry!.tools).toEqual(first!.tools)
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced])
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
    const stored = history.find((message) => message.info.id === reply.info.id)!
    expect(stored.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
    expect(stored.parts.find((part) => part.type === "step-finish")).toMatchObject({ reason: "tool-calls" })
    const control = history.find(({ info }) =>
      info.role === "user" && readStructuredOutputEnforcement(info)?.attempt === 1,
    )!
    expect(control.info).toMatchObject({
      extra: { [STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY]: { attempt: 1, max_retries: 2 } },
    })
    expect(control.parts[0]).toMatchObject({ type: "text", kind: "control", source: "system" })
  }, 30_000)

  test("retries after an Ajv schema validation error on a forced step and captures the corrected structured payload", async () => {
    const { reply, requests, history } = await submit(2, [undefined, { ...answer, score: "ninety-eight" }, answer])
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced, forced])
    const calls = history.flatMap(({ parts }) => parts.filter((part) => part.type === "tool"))
    expect(calls.map((call) => [call.callID, call.tool, call.state.status])).toEqual([
      ["answer_1", "StructuredOutput", "error"],
      ["answer_2", "StructuredOutput", "completed"],
    ])
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
  }, 30_000)

  test("retries a forced prose response through the next visible control with the same origin", async () => {
    const { reply, requests, history } = await submit(2, [undefined, undefined, answer])
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced, forced])
    const users = history.flatMap(({ info }) => info.role === "user" ? [info] : [])
    const attempts = history.flatMap(({ info }) => info.role === "assistant" ? [info] : [])
    expect(users.map(user => user.extra?.surface)).toEqual(["right-sidebar", "right-sidebar", "right-sidebar"])
    expect(users.slice(1).map(readStructuredOutputEnforcement)).toEqual(
      [1, 2].map((attempt) => ({
        attempt, max_retries: 2, origin_user_message_id: users[0]!.id, previous_assistant_id: attempts[attempt - 1]!.id,
      })),
    )
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer, parentID: users[2]!.id })
  }, 30_000)

  test("preserves a provider rejection on a forced retry as the original request failure", async () => {
    const { reply, requests, history } = await submit(2, [undefined], { failPromptFrom: 2 })
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced])
    const terminal = {
      finish: "error",
      error: { name: "APIError", data: { statusCode: 400, isRetryable: false } },
      failureOccurrence: { assistant_message_id: reply.info.id, error_name: "APIError" },
    }
    expect(reply.info).toMatchObject(terminal)
    expect(history.find(({ info }) => info.id === reply.info.id)?.info).toMatchObject(terminal)
  }, 30_000)

  for (const retryCount of [0, 1]) {
    test(`fails with typed StructuredOutputPayloadError after ${retryCount} forced retries`, async () => {
      const { reply, requests, history } = await submit(retryCount, [])
      expect(requests).toHaveLength(retryCount + 1)
      const terminal = { role: "assistant", finish: "error", error: { name: "StructuredOutputPayloadError" } }
      expect(reply.info).toMatchObject(terminal)
      const stored = history.find(({ info }) => info.id === reply.info.id)!
      expect(stored.info).toMatchObject(terminal)
      expect(stored.parts.find((part) => part.type === "step-finish")).toMatchObject({ reason: "stop" })
    }, 30_000)
  }

  for (const boundary of ["control commit", "next preparation"] as const) {
    test(`operator stop during ${boundary} settles the entire structured retry on reopen`, async () => {
      await using project = await memoryDirectory()
      const provider = startControlledStreamingProvider({ autoRelease: true })
      try {
        await writeControlledProject(project.path, model, provider.apiURL)
        await Instance.provide({ directory: project.path, fn: async () => {
          const { id: sessionID } = await Session.create({ kind: "assistant", title: "Stop during retry" })
          const origin = createExecutionCancellationOrigin({
            actor: "user", source: "session.abort", surface: "conversation", targetSessionID: sessionID,
            reason: "Stop collecting the score.",
          })
          const queuedID = Identifier.ascending("message")
          let controls = 0
          const bind = SessionPromptOwner.setExecutionInput
          const observed = spyOn(SessionPromptOwner, "setExecutionInput").mockImplementation((owner, id) => {
            bind(owner, id)
            if (boundary === "next preparation" && owner.session_id === sessionID && id && controls === 2) {
              SessionPrompt.cancel(sessionID, project.path, origin)
            }
          })
          try {
            const reply = SessionPrompt.withStepHook(sessionID, async ({ turn }) => {
              if (turn !== "restart" || ++controls !== 2) return
              await Session.persistMessage({
                info: {
                  id: queuedID, sessionID, role: "user", author: "user", agent: "coding", model,
                  time: { created: Date.now() }, pendingDelivery: true,
                },
                parts: [{
                  id: Identifier.ascending("part"), sessionID, messageID: queuedID, type: "text", text: "Review the next report.",
                }],
              })
              if (boundary === "control commit") SessionPrompt.cancel(sessionID, project.path, origin)
            }, () => SessionPrompt.prompt({
              sessionID, agent: "coding", author: "user", model,
              format: { type: "json_schema", schema: answerSchema, retryCount: 2 },
              parts: [{ type: "text", text: "Return a structured score." }],
            }))
            await expect(reply).rejects.toMatchObject({ name: "ExecutionCancellationError", origin })
            await SessionPrompt.waitForFinish(sessionID, project.path)
          } finally {
            observed.mockRestore()
          }

          Database.close()
          Database.Client()
          const history = await Session.messages({ sessionID })
          const queued = history.find(({ info }) => info.id === queuedID)!
          expect(queued.info).toMatchObject({ role: "user", pendingDelivery: true })
          expect(queued.parts[0]).toMatchObject({ type: "text", text: "Review the next report." })
          const inputs = history.flatMap(({ info }) => info.role === "user" && info.id !== queuedID ? [info] : [])
          expect(inputs.map((info) => info.author)).toEqual(["user", "orchestrator", "orchestrator"])
          expect(inputs.map(({ id }) => operatorInputStop(sessionID, id)?.requestID)).toEqual(inputs.map(() => origin.requestID))
          for (const { id: messageID } of inputs) {
            expect(Database.transaction((db) => settledRecoveryReplyExistsInTransaction(db, { sessionID, messageID }))).toBe(true)
            expect(await SessionWake.resumePersistedWake({
              sessionID, messageID, directory: project.path, retryFailedReply: true,
            })).toEqual({ ok: false, cancellation: origin, error: origin.reason })
          }
          expect(provider.promptRequests()).toHaveLength(2)
        } })
      } finally {
        await provider.server.stop(true)
      }
    }, 60_000)
  }

  test("structuredOutputToolChoice and ProviderTransform.optionsForToolRequest avoid thinking conflicts on DeepSeek, Zhipu, and DashScope Kimi", () => {
    const schemaFormat = { type: "json_schema" as const, schema: answerSchema, retryCount: 2 }
    expect(structuredOutputToolChoice(schemaFormat)).toBeUndefined()
    expect(structuredOutputToolChoice(schemaFormat, { force: true })).toEqual({
      type: "tool",
      toolName: "StructuredOutput",
    })
    expect(structuredOutputToolChoice({ type: "text" }, { force: true })).toBeUndefined()

    const forcedChoice = { type: "tool" as const, toolName: "StructuredOutput" }

    const deepseekReasoner = {
      ...testModel,
      id: "deepseek-reasoner",
      providerID: "deepseek",
      api: { id: "deepseek-reasoner", url: "https://api.deepseek.com", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(deepseekReasoner, { temperature: 0 }, { toolChoice: forcedChoice }),
    ).toEqual({ temperature: 0, thinking: { type: "disabled" } })
    expect(
      ProviderTransform.optionsForToolRequest(deepseekReasoner, { temperature: 0 }, { toolChoice: undefined }),
    ).toEqual({ temperature: 0 })

    const zhipuModel = {
      ...testModel,
      id: "glm-4.6",
      providerID: "zhipuai",
      api: { id: "glm-4.6", url: "https://open.bigmodel.cn/api/paas/v4", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(
        zhipuModel,
        { thinking: { type: "enabled", clear_thinking: false } },
        { toolChoice: forcedChoice },
      ),
    ).toEqual({ thinking: { type: "disabled" } })

    const kimiDashScope = {
      ...testModel,
      id: "kimi-k2.5",
      providerID: "dashscope",
      api: { id: "kimi-k2.5", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(
        kimiDashScope,
        { enable_thinking: true },
        { toolChoice: forcedChoice },
      ),
    ).toEqual({ enable_thinking: false })
  })
})
