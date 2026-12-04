import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Bus } from "../../src/bus"
import { GlobalBus } from "../../src/bus/global"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { Config } from "../../src/config/config"
import { EngineConfig } from "../../src/engine/config"
import { Identifier } from "../../src/id/id"
import { DefaultLLMActivityPolicy } from "../../src/llm/activity"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { MessageStore } from "../../src/session/message-store"
import { Message } from "../../src/session/message"
import { SessionProcessor } from "../../src/session/processor"
import { ProviderActivityOutcomeTable, ProviderActivityRequestTable } from "../../src/session/session.sql"
import { Database, eq } from "../../src/storage/db"
import { abortableIterable } from "../../src/util/stream-activity"
import * as StreamActivity from "../../src/util/stream-activity"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

function providerModel(): Provider.Model {
  return {
    id: "processor-activity-model",
    providerID: "processor-activity-provider",
    name: "Processor Activity Model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "processor-activity", npm: "@ai-sdk/anthropic" },
    options: {},
  } as Provider.Model
}

function shortIdleForAttempts(currentAttempt: () => number, shortAttempts: number[]) {
  const createMonitor = StreamActivity.withStreamActivity
  const idleWindows: number[] = []
  // Parked fixture owners time out quickly; ordinary recovery keeps its policy.
  const spy = spyOn(StreamActivity, "withStreamActivity").mockImplementation((options) => {
    const idleMs = shortAttempts.includes(currentAttempt()) ? 250 : options.idleMs
    idleWindows.push(idleMs)
    return createMonitor({ ...options, idleMs })
  })
  return { spy, idleWindows }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SessionProcessor semantic LLM activity retry", () => {
  for (const partType of ["text", "reasoning"] as const) {
    test(`retries a ${partType} start whose committed publication outlives its physical owner`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Publication commit retry" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: session.id,
          role: "user", author: "coding", agent: "coding", time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"), parentID: user.id, sessionID: session.id,
          role: "assistant", author: "coding", agent: "coding",
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id, providerID: model.providerID, time: { created: Date.now() },
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
        const configuredIdleMs = (await EngineConfig.get()).activity.session_llm_idle_ms
        let attempts = 0
        const { spy: idleSpy, idleWindows } = shortIdleForAttempts(() => attempts, [1])
        const order: string[] = []
        let ownerAbortReason: unknown
        let committedPart: Message.Part | undefined
        const unsubscribe = Bus.subscribe(Message.Event.PartUpdated, async (event) => {
          if (attempts === 2 && event.properties.part.type === "text" && event.properties.part.time?.end !== undefined) {
            await new Promise((resolve) => setTimeout(resolve, 350))
            order.push("recovery-publication-settled")
            return
          }
          if (attempts !== 1 || event.properties.part.type !== partType) return
          committedPart = (await MessageStore.parts(assistant.id)).find((part) => part.id === event.properties.part.id)
          order.push("committed")
          await new Promise<void>((resolve) => {
            if (event.signal!.aborted) return resolve()
            event.signal!.addEventListener("abort", () => resolve(), { once: true })
          })
          ownerAbortReason = event.signal!.reason
          await new Promise((resolve) => setTimeout(resolve, 25))
          order.push("publication-settled")
        })
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async () => {
          attempts += 1
          if (attempts === 1) return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: `${partType}-start`, id: "abandoned" }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
          order.push("successor-started")
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "recovered" }
              yield { type: "text-delta", id: "recovered", text: "Recovered complete answer." }
              yield { type: "text-end", id: "recovered" }
              yield { type: "finish-step", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }
              yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })
        try {
          await processor.process({ user, agentID: "coding", agent, abort, sessionID: session.id, system: [], messages: [], tools: {}, model })
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const providerActivity = Database.use((db) => db
            .select({ data: ProviderActivityOutcomeTable.data })
            .from(ProviderActivityRequestTable)
            .innerJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
            .where(eq(ProviderActivityRequestTable.assistant_message_id, assistant.id))
            .all())
          console.log("controlled-publication-owner-handoff", JSON.stringify({ partType, attempts, idleWindows, order, providerActivity }))
          expect(committedPart).toMatchObject({ type: partType, text: "" })
          expect(ownerAbortReason).toMatchObject({ name: "AbortError", _activity_cause: "idle" })
          expect(idleWindows).toEqual([250, configuredIdleMs])
          expect(order).toEqual(["committed", "publication-settled", "successor-started", "recovery-publication-settled"])
          expect(providerActivity).toEqual([{ data: { outcome: "done", attempt_count: 2 } }])
          expect({ attempts, info: persisted.info, parts: persisted.parts }).toMatchObject({
            attempts: 2,
            info: { finish: "stop", tokens: { total: 3, input: 1, output: 2 } },
            parts: [
              { type: "text", text: "Recovered complete answer." },
              { type: "step-finish", reason: "stop", tokens: { total: 3, input: 1, output: 2 } },
            ],
          })
        } finally {
          unsubscribe()
          streamSpy.mockRestore()
          idleSpy.mockRestore()
        }
      } })
    }, 30_000)
  }

  test("persists one recovered answer after the observed idle, network, idle sequence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Processor semantic retry" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
        let attempts = 0
        const { spy: idleSpy } = shortIdleForAttempts(() => attempts, [1, 3])
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async (streamInput) => {
          attempts += 1
          if (attempts === 1) {
            const stream = (async function* () {
              yield { type: "start" }
              yield { type: "tool-input-start", id: "call_abandoned", toolName: "write" }
              while (!streamInput.abort.aborted) {
                yield { type: "tool-input-delta", id: "call_abandoned", delta: " \t\n" }
              }
            })()
            return {
              stream: abortableIterable(stream, streamInput.abort),
            } as Awaited<ReturnType<typeof LLM.stream>>
          }
          if (attempts === 2) {
            return {
              stream: (async function* () {
                yield { type: "start" }
                yield { type: "text-start", id: "network-draft" }
                yield { type: "text-delta", id: "network-draft", text: "Abandoned before network failure." }
                throw new Error("Cannot connect to API: The socket connection was closed unexpectedly")
              })(),
            } as Awaited<ReturnType<typeof LLM.stream>>
          }
          if (attempts === 3) {
            const stream = (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "second-idle-draft" }
              yield { type: "text-delta", id: "second-idle-draft", text: "Abandoned before a second idle." }
              while (!streamInput.abort.aborted) {
                await new Promise((resolve) => setTimeout(resolve, 25))
                yield { type: "text-delta", id: "second-idle-draft", text: " \t\n" }
              }
            })()
            return {
              stream: abortableIterable(stream, streamInput.abort),
            } as Awaited<ReturnType<typeof LLM.stream>>
          }
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "recovered" }
              yield { type: "text-delta", id: "recovered", text: "Recovered after repeated transient stalls." }
              yield { type: "text-end", id: "recovered" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 6, totalTokens: 7 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 1, outputTokens: 6, totalTokens: 7 },
              }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
          idleSpy.mockRestore()
        }

        const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        const providerActivity = Database.use((db) =>
          db
            .select({ data: ProviderActivityOutcomeTable.data })
            .from(ProviderActivityRequestTable)
            .innerJoin(
              ProviderActivityOutcomeTable,
              eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id),
            )
            .where(eq(ProviderActivityRequestTable.assistant_message_id, assistant.id))
            .get(),
        )
        expect({
          attempts,
          providerActivity,
          info: persisted.info,
          parts: persisted.parts.map((part) =>
            part.type === "text"
              ? { type: part.type, text: part.text }
              : part.type === "step-finish"
                ? { type: part.type, reason: part.reason, tokens: part.tokens }
                : { type: part.type },
          ),
        }).toMatchObject({
          attempts: 4,
          providerActivity: { data: { outcome: "done", attempt_count: 4 } },
          info: { finish: "stop", tokens: { total: 7, input: 1, output: 6 } },
          parts: [
            { type: "text", text: "Recovered after repeated transient stalls." },
            { type: "step-finish", reason: "stop", tokens: { total: 7, input: 1, output: 6 } },
          ],
        })
      },
    })
  }, 30_000)

  test("retries after Tool input chunks that do not mutate the pending draft", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Processor unowned delta retry" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
        let attempts = 0
        const { spy: idleSpy } = shortIdleForAttempts(() => attempts, [1])
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async (streamInput) => {
          attempts += 1
          if (attempts === 1) {
            const stream = (async function* () {
              yield { type: "start" }
              yield { type: "tool-input-start", id: "call_abandoned", toolName: "write" }
              yield { type: "text-start", id: "text_owned_by_the_attempt" }
              while (!streamInput.abort.aborted) {
                await new Promise((resolve) => setTimeout(resolve, 25))
                yield { type: "tool-input-end", id: "call_abandoned" }
                yield {
                  type: "tool-input-delta",
                  id: "call_not_owned_by_the_draft",
                  delta: '{"path":"ignored"}',
                }
                yield {
                  type: "text-delta",
                  id: "text_not_owned_by_the_attempt",
                  text: "ignored",
                }
              }
            })()
            return {
              stream: abortableIterable(stream, streamInput.abort),
            } as Awaited<ReturnType<typeof LLM.stream>>
          }
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "recovered" }
              yield { type: "text-end", id: "text_not_owned_by_the_recovered_attempt" }
              yield { type: "text-delta", id: "recovered", text: "Recovered after unowned Tool deltas." }
              yield { type: "text-end", id: "recovered" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 6, totalTokens: 7 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 1, outputTokens: 6, totalTokens: 7 },
              }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
        } finally {
          streamSpy.mockRestore()
          idleSpy.mockRestore()
        }

        const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        expect({
          attempts,
          info: persisted.info,
          parts: persisted.parts.map((part) =>
            part.type === "text"
              ? { type: part.type, text: part.text }
              : part.type === "step-finish"
                ? { type: part.type, reason: part.reason, tokens: part.tokens }
                : { type: part.type },
          ),
        }).toMatchObject({
          attempts: 2,
          info: { finish: "stop", tokens: { total: 7, input: 1, output: 6 } },
          parts: [
            { type: "text", text: "Recovered after unowned Tool deltas." },
            { type: "step-finish", reason: "stop", tokens: { total: 7, input: 1, output: 6 } },
          ],
        })
      },
    })
  }, 30_000)

  test("recovers a parked stream after reasoning-end under the Session subscriber set", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Processor reasoning-end retry" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          time: { created: Date.now() },
          agent: "coding",
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
        let attempts = 0
        const { spy: idleSpy } = shortIdleForAttempts(() => attempts, [1])
        let firstAttemptSignal: AbortSignal | undefined
        let resolveSecondAttemptStarted!: (observedAt: number) => void
        const secondAttemptStarted = new Promise<number>((resolve) => (resolveSecondAttemptStarted = resolve))
        let resolveLateSourceResumed!: () => void
        const lateSourceResumed = new Promise<void>((resolve) => (resolveLateSourceResumed = resolve))
        const firstAttemptStartedAt = Date.now()
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async (streamInput) => {
          attempts += 1
          if (attempts === 1) {
            firstAttemptSignal = streamInput.abort
            const stream = (async function* () {
              yield { type: "start" }
              yield { type: "reasoning-start", id: "parked-reasoning" }
              yield { type: "reasoning-delta", id: "parked-reasoning", text: "Reasoning before the parked read." }
              yield { type: "reasoning-end", id: "parked-reasoning" }
              await new Promise<void>((resolve) => {
                if (streamInput.abort.aborted) return resolve()
                streamInput.abort.addEventListener("abort", () => resolve(), { once: true })
              })
              await new Promise((resolve) => setTimeout(resolve, 40))
              resolveLateSourceResumed()
              yield { type: "reasoning-start", id: "late-reasoning" }
              yield { type: "reasoning-delta", id: "late-reasoning", text: "Late abandoned reasoning." }
              yield { type: "reasoning-end", id: "late-reasoning" }
            })()
            return {
              stream: abortableIterable(stream, streamInput.abort),
            } as Awaited<ReturnType<typeof LLM.stream>>
          }
          resolveSecondAttemptStarted(Date.now())
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "recovered" }
              yield { type: "text-delta", id: "recovered", text: "Recovered after the reasoning-end idle." }
              yield { type: "text-end", id: "recovered" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 7, totalTokens: 8 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 1, outputTokens: 7, totalTokens: 8 },
              }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })

        const processOperation = processor.process({
          user,
          agentID: "coding",
          agent,
          abort,
          sessionID: session.id,
          system: [],
          messages: [],
          tools: {},
          model,
        })
        try {
          await new Promise((resolve) => setTimeout(resolve, 180))
          expect({ attempts, aborted: firstAttemptSignal?.aborted }).toEqual({ attempts: 1, aborted: false })
          const abortDeadline = Date.now() + 1_000
          while (!firstAttemptSignal?.aborted && Date.now() < abortDeadline) {
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
          const firstAttemptAbortedAt = Date.now()
          expect({
            reason: String(firstAttemptSignal?.reason),
            elapsedBeforeAbort: firstAttemptAbortedAt - firstAttemptStartedAt,
            firstAttemptAborted: firstAttemptSignal?.aborted,
          }).toEqual({
            reason: expect.stringContaining("stream idle > 250ms"),
            elapsedBeforeAbort: expect.any(Number),
            firstAttemptAborted: true,
          })
          expect(firstAttemptAbortedAt - firstAttemptStartedAt).toBeGreaterThanOrEqual(230)
          const secondStartedAt = await secondAttemptStarted
          expect(secondStartedAt).toBeGreaterThanOrEqual(firstAttemptAbortedAt)
          await lateSourceResumed
          await processOperation
        } finally {
          await processOperation.catch(() => undefined)
          streamSpy.mockRestore()
          idleSpy.mockRestore()
        }

        const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        expect({
          attempts,
          info: persisted.info,
          parts: persisted.parts.map((part) =>
            part.type === "text"
              ? { type: part.type, text: part.text }
              : part.type === "step-finish"
                ? { type: part.type, reason: part.reason, tokens: part.tokens }
                : { type: part.type },
          ),
        }).toMatchObject({
          attempts: 2,
          info: { finish: "stop", tokens: { total: 8, input: 1, output: 7 } },
          parts: [
            { type: "text", text: "Recovered after the reasoning-end idle." },
            { type: "step-finish", reason: "stop", tokens: { total: 8, input: 1, output: 7 } },
          ],
        })
      },
    })
  }, 30_000)

  test("an aborted reasoning stream settles its delayed delta publication and durable reasoning part", async () => {
    await using project = await memoryProject()
    const globalEvents: Array<{ directory?: string; payload: { type?: string; properties?: unknown } }> = []
    const onGlobalEvent = (event: { directory?: string; payload: { type?: string; properties?: unknown } }) =>
      globalEvents.push(event)
    GlobalBus.on("event", onGlobalEvent)
    let unsubscribe = () => undefined
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const model = providerModel()
          const config = await Config.get()
          const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
          const agent = sessionRuntimeFromNativeAgent(nativeAgent)
          const session = await Session.create({ kind: "assistant", title: "Processor reasoning abort" })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "coding",
            time: { created: Date.now() },
            agent: "coding",
            model: { providerID: model.providerID, modelID: model.id },
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            parentID: user.id,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
          })
          const abortController = new AbortController()
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: abortController.signal,
          })
          const observedDeltas: Array<{
            sessionID: string
            messageID: string
            partID: string
            field: string
            delta: string
          }> = []
          unsubscribe = Bus.subscribe(Message.Event.PartDelta, async (event) => {
            await new Promise((resolve) => setTimeout(resolve, 25))
            await Session.get(event.properties.sessionID)
            observedDeltas.push(event.properties)
          })
          const streamSpy = spyOn(LLM, "stream").mockImplementation(
            async () =>
              ({
                stream: (async function* () {
                  yield { type: "start" }
                  yield { type: "reasoning-start", id: "reasoning-abort" }
                  setTimeout(
                    () => abortController.abort(new DOMException("controlled reasoning abort", "AbortError")),
                    20,
                  )
                  yield {
                    type: "reasoning-delta",
                    id: "reasoning-abort",
                    text: "Bounded reasoning before abort.",
                  }
                  await new Promise((resolve) => setTimeout(resolve, 1_000))
                })(),
              }) as Awaited<ReturnType<typeof LLM.stream>>,
          )

          let processResult: string
          try {
            processResult = await processor.process({
              user,
              agentID: "coding",
              agent,
              abort: abortController.signal,
              sessionID: session.id,
              system: [],
              messages: [],
              tools: {},
              model,
            })
          } finally {
            streamSpy.mockRestore()
          }

          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const reasoning = persisted.parts.find((part) => part.type === "reasoning")
          expect(processResult).toBe("stop")
          expect(persisted.info).toMatchObject({ finish: "error", error: { name: "MessageAbortedError" } })
          expect(reasoning).toMatchObject({
            type: "reasoning",
            text: "Bounded reasoning before abort.",
            time: { start: expect.any(Number), end: expect.any(Number) },
          })
          expect(observedDeltas).toEqual([
            {
              sessionID: session.id,
              messageID: assistant.id,
              partID: reasoning?.id,
              field: "text",
              partType: "reasoning",
              delta: "Bounded reasoning before abort.",
              value: "Bounded reasoning before abort.",
            },
          ])
          expect(
            globalEvents
              .filter((event) => event.payload.type === Message.Event.PartDelta.type)
              .map((event) => event.directory),
          ).toEqual([project.path])
        },
      })
    } finally {
      unsubscribe()
      GlobalBus.off("event", onGlobalEvent)
    }
  }, 30_000)
})
