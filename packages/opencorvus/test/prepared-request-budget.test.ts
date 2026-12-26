import { afterEach, expect, spyOn, test } from "bun:test"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import { Bus } from "../src/bus"
import { sessionRuntimeFromNativeAgent } from "../src/agent/session-agent-runtime"
import { Config } from "../src/config/config"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner, updateContinuousGoal } from "../src/continuous-goal/store"
import { Identifier } from "../src/id/id"
import { Plugin } from "../src/plugin"
import { Provider } from "../src/provider/provider"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { MessageStore } from "../src/session/message-store"
import { ProviderActivityOutcomeTable, ProviderActivityRequestTable } from "../src/session/session.sql"
import { Database, eq } from "../src/storage/db"
import { SessionPrompt } from "../src/session/prompt"
import { SessionProcessor } from "../src/session/processor"
import { SystemPrompt } from "../src/session/system"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const target = { providerID: "prepared-budget", modelID: "continuation" }
const answer = "The local streaming response completed."

type LocalProvider = {
  project: string
  requests: Record<string, unknown>[]
  onOverload?: () => void
}

async function withProvider(
  options: {
    context: number; output: number; budget: number; threshold: number
    usage?: number; firstAnswer?: string; overloadAt?: number; afterSummary?: "reject" | "usage"
  },
  run: (fixture: LocalProvider) => Promise<void>,
) {
  await using project = await memoryProject("prepared-request-budget")
  const requests: Record<string, unknown>[] = []
  const fixture: LocalProvider = { project: project.path, requests }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>
      requests.push(body)
      if (requests.length === options.overloadAt) {
        if (fixture.onOverload) await Instance.provide({ directory: project.path, fn: fixture.onOverload })
        return Response.json({ error: { message: "Temporary overload", type: "server_error" } }, {
          status: 503, headers: { "retry-after": "0" },
        })
      }
      const pressure = requests.length === 3 ? options.afterSummary : undefined
      if (pressure === "reject") {
        return Response.json({
          error: { message: "maximum context length exceeded", type: "invalid_request_error", code: "context_length_exceeded" },
        }, { status: 400 })
      }
      const usage = pressure === "usage" ? 96_000 : options.usage
      const content = requests.length === 1 ? options.firstAnswer ?? answer : answer
      const event = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: "prepared-budget-response",
          object: "chat.completion.chunk",
          created: 1,
          model: target.modelID,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(finish && usage ? {
            usage: { prompt_tokens: usage - 100, completion_tokens: 100, total_tokens: usage },
          } : {}),
        })}\n\n`
      return new Response(
        event({ role: "assistant", content: pressure === "usage" ? "" : content }, null) +
          event({}, "stop") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateGlobalPatch({
          model: `${target.providerID}/${target.modelID}`,
          experimental: { memory: { enabled: false } },
          compaction: { max_context_tokens: options.budget, threshold: options.threshold },
          provider: {
            [target.providerID]: {
              name: "Local prepared request budget",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                [target.modelID]: {
                  name: "Prepared request",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: options.context, output: options.output },
                },
              },
            },
          },
        })
        await run(fixture)
      },
    })
  } finally {
    await server.stop(true)
  }
}

test("a one-step chat streams its text-only answer at the configured execution limit", async () => {
  await withProvider({ context: 128_000, output: 8_192, budget: 120_000, threshold: 0.9 }, async ({ requests }) => {
    await Config.updateProjectPatch({ agent: { chat: { steps: 1 } } })
    const session = await Session.create({ kind: "assistant", title: "Step limit" })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id,
      agent: "chat",
      author: "user",
      model: target,
      parts: [{ type: "text", text: "Summarize the result." }],
    })
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", time: { completed: expect.any(Number) } })
    expect(requests).toMatchObject([{ model: target.modelID, stream: true, tool_choice: "none" }])
    const tools = requests[0]!.tools as { type: string; function: { name: string } }[]
    expect(tools.map((item) => item.function.name)).toContain("read")
    expect(tools.map((item) => item.function.name)).toEqual(Object.keys(SystemPrompt.activePrefix(session.id)!.tools))
    expect(reply.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([answer])
  })
}, 30_000)

test("the final system hook is included in the ordinary request pressure decision", async () => {
  await withProvider({ context: 1_000_000, output: 16_000, budget: 256_000, threshold: 0.6 }, async () => {
    const session = await Session.create({ kind: "assistant", title: "Prepared budget contract" })
    await (await Plugin.extensionHost()).register({
      id: "test:system-capacity", kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("experimental.chat.system.transform", (_event, _input, output) => {
          const prompt = output as { system: string[] }
          prompt.system = [...prompt.system, "SYSTEM_CAPACITY_DETAIL ".repeat(25_000)]
        })
      },
    })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id,
      agent: "chat",
      author: "user",
      model: target,
      parts: [{ type: "text", text: "Confirm the final request budget." }],
    })
    const expected = {
      role: "assistant",
      finish: "error",
      error: { name: "PromptBudgetOverflowError", data: { limit: 153_600 } },
      time: { completed: expect.any(Number) },
    }
    expect(reply.info).toMatchObject(expected)
    expect((await MessageStore.get({ sessionID: session.id, messageID: reply.info.id })).info).toMatchObject(expected)
  })
})

test("the final output reservation admits and streams the same prepared request", async () => {
  await withProvider({ context: 120_000, output: 100_000, budget: 120_000, threshold: 0.9 }, async ({ requests }) => {
    const session = await Session.create({ kind: "assistant", title: "Prepared output reservation" })
    using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, output) => {
      if (name === "chat.params") (output as { maxOutputTokens?: number }).maxOutputTokens = 20_000
      return output
    })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id,
      agent: "chat",
      author: "user",
      model: target,
      parts: [{ type: "text", text: "Confirm the final output reservation." }],
    })
    expect(reply.info).toMatchObject({ finish: "stop", time: { completed: expect.any(Number) } })
    expect(
      reply.parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join(""),
    ).toBe(answer)
    expect(requests).toEqual([expect.objectContaining({ model: target.modelID, stream: true, max_tokens: 20_000 })])
  })
})

function providerOutcomes(messageID: string) {
  return Database.use((db) => db.select({ data: ProviderActivityOutcomeTable.data })
    .from(ProviderActivityRequestTable)
    .innerJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
    .where(eq(ProviderActivityRequestTable.assistant_message_id, messageID)).all().map((row) => row.data))
}

for (const mode of ["retry", "summary"] as const) {
  test(`a pending follow-up is accepted after a preparation ${mode}`, async () => {
    await withProvider({
      context: 120_000, output: 20_000, budget: 100_000, threshold: 0.9,
      firstAnswer: mode === "summary" ? "Old ".repeat(83_000) : answer,
    }, async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: mode })
      const send = (text: string) => SessionPrompt.prompt({
        sessionID, agent: "chat", author: "user", model: target, parts: [{ type: "text", text }],
      })
      await send("Start here.")
      const pending: number[] = []
      using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, output) => {
        if (name === "chat.params") {
          pending.push(MessageStore.pendingInputCount(sessionID))
          if (mode === "retry" && pending.length === 1) {
            throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
          }
        }
        return output
      })
      const reply = await send("Now follow up.")
      const history = await Session.messages({ sessionID })
      const followUp = history.findLast(({ info }) => info.role === "user")!
      expect(pending).toEqual(mode === "retry" ? [1, 1] : [1, 1, 1])
      expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
      expect(reply.info).toMatchObject({
        role: "assistant", finish: "stop", parentID: followUp.info.id, acceptedInputMessageIDs: [followUp.info.id],
      })
      expect(providerOutcomes(reply.info.id)).toMatchObject([{ outcome: "done", attempt_count: mode === "retry" ? 2 : 1 }])
      if (mode === "summary") expect(history.at(-2)?.info).toMatchObject({ author: "compaction", finish: "stop" })
    })
  }, 90_000)
}

for (const pressure of ["threshold", "capacity"] as const) {
  test(`a 503 retry crossing the ${pressure} retains its original activity and settles the reply`, async () => {
    await withProvider({
      context: 120_000, output: 100_000, budget: 120_000, threshold: 0.9, overloadAt: 2,
    }, async ({ requests }) => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: pressure })
      const send = (text: string) => SessionPrompt.prompt({
        sessionID, agent: "chat", author: "user", model: target, parts: [{ type: "text", text }],
      })
      await send("Start here.")
      const output = pressure === "threshold" ? 20_000 : 5_000
      let preparations = 0
      using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, params) => {
        if (name === "chat.params") (params as { maxOutputTokens?: number }).maxOutputTokens = ++preparations === 2 ? 30_000 : output
        return params
      })
      const reply = await send("Read this. " + "abc ".repeat(pressure === "threshold" ? 73_000 : 84_000))
      const history = await Session.messages({ sessionID })
      const [source, original] = history.slice(2)
      expect(reply.info).toMatchObject({ role: "assistant", parentID: source!.info.id, finish: "stop" })
      const sent = requests.slice(1).map((request) => request.max_tokens)
      if (pressure === "threshold") {
        expect(sent).toEqual([20_000, 30_000])
        expect(original!.info).toMatchObject({ id: reply.info.id, time: { completed: expect.any(Number) } })
        expect(providerOutcomes(reply.info.id)).toMatchObject([{ outcome: "done", attempt_count: 2 }])
      } else {
        expect(sent).toEqual([5_000, 5_000, 5_000])
        expect(history.slice(3).map(({ info }) => info)).toMatchObject([
          { finish: "error", error: { name: "ContextOverflowError" }, time: { completed: expect.any(Number) } },
          { author: "compaction", finish: "stop" },
          { id: reply.info.id, finish: "stop" },
        ])
        expect(providerOutcomes(original!.info.id)).toMatchObject([
          { outcome: "failed", error_class: "context_overflow", attempt_count: 2 },
        ])
      }
    })
  }, 90_000)
}

test("a preparation retry admits the original input and settles one activity for the successful send", async () => {
  await withProvider({ context: 120_000, output: 16_000, budget: 100_000, threshold: 0.9 }, async ({ requests }) => {
    const session = await Session.create({ kind: "assistant", title: "Retry during preparation" })
    let attempts = 0
    using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, output) => {
      if (name === "chat.params" && ++attempts === 1) {
        throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
      }
      return output
    })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id, agent: "chat", author: "user", model: target,
      parts: [{ type: "text", text: "Continue after retry." }],
    })
    const history = await Session.messages({ sessionID: session.id })
    expect(history.map(({ info }) => info)).toMatchObject([
      { role: "user" },
      { role: "assistant", id: reply.info.id, acceptedInputMessageIDs: [history[0]!.info.id], finish: "stop" },
    ])
    expect(providerOutcomes(reply.info.id)).toMatchObject([{ outcome: "done", attempt_count: 2 }])
    expect(requests).toMatchObject([{ model: target.modelID, stream: true }])
  })
}, 60_000)

for (const { size, afterSummary } of [
  { size: 86_000, afterSummary: undefined },
  { size: 94_000, afterSummary: undefined },
  { size: 86_000, afterSummary: "reject" },
  { size: 86_000, afterSummary: "usage" },
] as const) {
  const title = afterSummary
    ? `a post-checkpoint ${afterSummary} terminal belongs to the original admitted reply`
    : `a completed summary uses the same hard capacity for retained input as a fresh turn (${size})`
  test(title, async () => {
    await withProvider({
      context: 120_000, output: 20_000, budget: 100_000, threshold: 0.9,
      firstAnswer: "Earlier confirmed observations. ".repeat(100), afterSummary,
    }, async ({ requests }) => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title })
      const send = (text: string) => SessionPrompt.prompt({
        sessionID, agent: "chat", author: "user", model: target, parts: [{ type: "text", text }],
      })
      await send("Summarize the initial review.")
      const events: unknown[] = []
      const unsubscribe = Bus.subscribe(Session.Event.Error, ({ properties }) => {
        if (properties.sessionID === sessionID) events.push(properties)
      })
      const reply = await send("Read this. " + "abc ".repeat(size)).finally(unsubscribe)
      Database.close()
      const history = await Session.messages({ sessionID })
      const source = history[2]!.info.id
      expect(history.slice(3).map(({ info }) => info)).toMatchObject([
        { author: "compaction", summary: true, parentID: source, finish: "stop" },
        { author: "chat", id: reply.info.id, parentID: source, acceptedInputMessageIDs: [source], time: { completed: expect.any(Number) } },
      ])
      expect(reply.info).toEqual(history.at(-1)!.info)
      if (afterSummary) {
        const rejected = afterSummary === "reject"
        const error = rejected
          ? { name: "ContextOverflowError", data: { message: expect.stringContaining("maximum context length exceeded") } }
          : { name: "PromptBudgetOverflowError", data: { usableBudget: 100_000, limit: 90_000 } }
        const failureOccurrence = { session_id: sessionID, assistant_message_id: reply.info.id, error_name: error.name }
        expect(reply.info).toMatchObject({ finish: "error", error, failureOccurrence })
        expect(events).toMatchObject([{ error, failureOccurrence }])
        expect(providerOutcomes(reply.info.id)).toMatchObject([rejected
          ? { outcome: "failed", error_class: "context_overflow", attempt_count: 1 }
          : { outcome: "done", attempt_count: 1 }])
        expect(requests.map(request => request.stream)).toEqual([true, true, true])
      } else if (size === 86_000) {
        expect(reply.info).toMatchObject({ finish: "stop" })
        expect(reply.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([answer])
      } else {
        expect(reply.info).toMatchObject({
          finish: "error", error: { name: "PromptBudgetOverflowError", data: { usableBudget: 100_000 } },
        })
      }
    })
  }, 90_000)
}

test("the final request admits a single protected input up to its actual capacity", async () => {
  await withProvider({ context: 120_000, output: 100_000, budget: 120_000, threshold: 0.9 }, async ({ requests }) => {
    using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, params) => {
      if (name === "chat.params") (params as { maxOutputTokens?: number }).maxOutputTokens = 20_000
      return params
    })
    const send = async (size: number) => {
      const session = await Session.create({ kind: "assistant", title: "First input " + size })
      return SessionPrompt.prompt({
        sessionID: session.id, agent: "chat", author: "user", model: target,
        parts: [{ type: "text", text: "Read this. " + "abc ".repeat(size) }],
      })
    }
    // One input fits below the final threshold, the other above it but within capacity.
    for (const size of [73_000, 80_000]) {
      const reply = await send(size)
      expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
      expect(providerOutcomes(reply.info.id)).toMatchObject([{ outcome: "done", attempt_count: 1 }])
    }
    expect(requests.map((request) => request.max_tokens)).toEqual([20_000, 20_000])
    expect((await send(94_000)).info).toMatchObject({
      role: "assistant", finish: "error", error: { name: "PromptBudgetOverflowError", data: { usableBudget: 100_000 } },
    })
  })
}, 90_000)

async function preparedTurn(project: string) {
  const session = await Session.create({ kind: "assistant", title: "Prepared stream" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "user",
    agent: "chat",
    model: target,
    time: { created: Date.now() },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    parentID: user.id,
    acceptedInputMessageIDs: [user.id],
    role: "assistant",
    author: "chat",
    agent: "chat",
    path: { cwd: project, root: project },
    ...target,
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
  if (user.role !== "user" || assistant.role !== "assistant") throw new Error("Actual participant roles required")
  const controller = new AbortController()
  const model = await Provider.getModel(target.providerID, target.modelID)
  const agent = sessionRuntimeFromNativeAgent(
    await PrimaryAssistantRegistry.get("chat", { config: await Config.get() }),
  )
  const processor = SessionProcessor.create({
    assistantMessage: assistant,
    sessionID: session.id,
    model,
    abort: controller.signal,
  })
  const input = {
    user,
    agentID: "chat",
    agent,
    abort: controller.signal,
    sessionID: session.id,
    system: [],
    tools: {},
    model,
    messages: [{ role: "user" as const, content: "Prepare the requested operation." }],
  }
  return { processor, controller, input, assistant, user, session }
}

test("a goal created after preparation owns the stream started after admission", async () => {
  await withProvider({ context: 120_000, output: 16_000, budget: 100_000, threshold: 0.9, usage: 827 },
    async ({ project, requests }) => {
      const { processor, input, assistant } = await preparedTurn(project)
      const owner = resolveGoalOwner({ kind: "chat", id: input.sessionID })
      await processor.process(input, {
        beforeRequest: async () => {
          createContinuousGoal(owner, { requestID: "accepted", objective: "Review the prepared operation" }, "user")
          return true
        },
      })
      expect(requests).toMatchObject([{ model: target.modelID, stream: true }])
      const stored = await MessageStore.get({ sessionID: input.sessionID, messageID: assistant.id })
      expect(stored.info).toMatchObject({ finish: "stop", tokens: { total: 827 } })
      expect(readContinuousGoal(owner)).toMatchObject({ status: "active", tokensUsed: 827 })
    })
}, 90_000)

test("a 503 retry retains its activity and projects the goal at the second send into instructions and usage", async () => {
  await withProvider({ context: 120_000, output: 16_000, budget: 100_000, threshold: 0.9, usage: 931, overloadAt: 1 },
    async (fixture) => {
      const { requests } = fixture
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Usage on retry" })
      const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
      const first = createContinuousGoal(owner, { requestID: "first", objective: "Review draft" }, "user")
      fixture.onOverload = () => {
        updateContinuousGoal(owner, {
          requestID: "finish", goalID: first.id, expectedRevision: first.revision,
          status: "complete", reason: "Draft reviewed by the user",
        }, "user")
        createContinuousGoal(owner, { requestID: "second", objective: "Review final" }, "user")
      }
      const reply = await SessionPrompt.prompt({
        sessionID, agent: "chat", author: "user", model: target, parts: [{ type: "text", text: "Confirm receipt." }],
      })
      expect(requests.map(request => request.stream)).toEqual([true, true])
      expect(providerOutcomes(reply.info.id)).toMatchObject([{ outcome: "done", attempt_count: 2 }])
      expect(reply.info).toMatchObject({ finish: "stop", tokens: { total: 931 } })
      const second = readContinuousGoal(owner)!
      expect(second).toMatchObject({ objective: "Review final", tokensUsed: 931 })
      const goals = requests.map(request => {
        const messages = request.messages as { role: string; content: string }[]
        const system = messages.filter(item => item.role === "system").map(item => item.content).join("\n")
        return system.split("Continuous goal (separate from Task or Mission completion)\n")
          .slice(1).map(block => JSON.parse(block.split("\n")[0]!))
      })
      expect(goals).toMatchObject([first, second].map(({ id, revision, objective }) => [{ id, revision, objective }]))
    })
}, 90_000)

test("recorded usage uses the output reservation and threshold of the request actually sent", async () => {
  await withProvider({ context: 120_000, output: 100_000, budget: 120_000, threshold: 0.9, usage: 85_000 },
    async ({ project, requests }) => {
      for (const [output, limit, disposition] of [[20_000, 90_000, "continue"], [30_000, 81_000, "compact"]] as const) {
        const { processor, input, assistant } = await preparedTurn(project)
        using hook = spyOn(Plugin, "trigger").mockImplementation(async (name, _input, params) => {
          if (name === "chat.params") (params as { maxOutputTokens?: number }).maxOutputTokens = output
          return params
        })
        const result = await processor.process(input, {
          beforeRequest: async (request) => {
            expect(request.contextBudget.limit).toBe(limit)
            return true
          },
        })
        expect(requests.at(-1)).toMatchObject({ model: target.modelID, stream: true, max_tokens: output })
        expect(result).toBe(disposition)
        const stored = await MessageStore.get({ sessionID: input.sessionID, messageID: assistant.id })
        expect(stored.info).toMatchObject({ finish: "stop", tokens: { total: 85_000, input: 84_900, output: 100 } })
      }
    })
})

for (const mode of ["cancel", "resume"] as const) {
  test(
    mode === "cancel"
      ? "cancellation during preparation persists its real completed error before budget handoff"
      : "a deferred request resumes the same assistant and accepted input identity through a real stream",
    async () => {
      await withProvider({ context: 120_000, output: 16_000, budget: 100_000, threshold: 0.9 }, async ({ project }) => {
        const { processor, controller, input, assistant, user, session } = await preparedTurn(project)
        const result = await processor.process(
          input,
          {
            beforeRequest: async () => {
              if (mode === "cancel") controller.abort(new DOMException("Cancel prepared request", "AbortError"))
              return false
            },
          },
        )
        if (mode === "resume") {
          expect(result).toBe("deferred")
          const retained = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect(retained.info).toMatchObject({
            id: assistant.id,
            parentID: user.id,
            acceptedInputMessageIDs: [user.id],
          })
          await processor.process({
            ...input,
            messages: [{ role: "user", content: "Complete the prepared operation." }],
          })
          const completed = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect(completed.info).toMatchObject({
            id: assistant.id,
            parentID: user.id,
            acceptedInputMessageIDs: [user.id],
            finish: "stop",
            time: { completed: expect.any(Number) },
          })
          expect(
            completed.parts
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(""),
          ).toBe(answer)
          return
        }
        expect(result).toBe("stop")
        expect((await MessageStore.get({ sessionID: session.id, messageID: assistant.id })).info).toMatchObject({
          role: "assistant",
          finish: "error",
          error: { name: "MessageAbortedError" },
          time: { completed: expect.any(Number) },
        })
      })
    },
  )
}

test("explicit config limit.output=128000 is sent verbatim on the wire without being capped at 64,000", async () => {
  await withProvider({ context: 1_050_000, output: 128_000, budget: 256_000, threshold: 0.9 }, async ({ requests }) => {
    const session = await Session.create({ kind: "assistant", title: "Explicit 128k output cap" })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id,
      agent: "chat",
      author: "user",
      model: target,
      parts: [{ type: "text", text: "Reply briefly." }],
    })
    expect(reply.info).toMatchObject({ finish: "stop" })
    expect(requests[0]?.max_tokens).toBe(128_000)
  })
}, 30_000)

test("undeclared custom output budget uses the OpenAI-compatible gateway request shape", async () => {
  await withProvider({ context: 0, output: 0, budget: 256_000, threshold: 0.9 }, async ({ requests }) => {
    const session = await Session.create({ kind: "assistant", title: "Undeclared custom output cap" })
    const reply = await SessionPrompt.prompt({
      sessionID: session.id,
      agent: "chat",
      author: "user",
      model: target,
      parts: [{ type: "text", text: "Reply briefly." }],
    })
    expect(reply.info).toMatchObject({ finish: "stop" })
    const request = requests[0]!
    expect(Object.keys(request).sort()).toEqual(["messages", "model", "stream", "stream_options", "tool_choice", "tools"])
    expect(request).toMatchObject({
      model: target.modelID, stream: true, stream_options: { include_usage: true }, tool_choice: "auto",
      messages: expect.arrayContaining([expect.objectContaining({ role: "user", content: expect.stringContaining("Reply briefly.") })]),
    })
  })
}, 30_000)
