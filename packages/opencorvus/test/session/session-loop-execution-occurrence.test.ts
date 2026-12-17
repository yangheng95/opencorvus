import { afterEach, expect, spyOn, test } from "bun:test"
import { Bus } from "../../src/bus"
import { ensureTaskMessageProtocolBridge } from "../../src/orchestrator/protocol/message-bridge"
import { ProtocolStore } from "../../src/protocol/store"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { Session } from "../../src/session"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionProcessor } from "../../src/session/processor"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { SessionStatus } from "../../src/session/status"
import { SessionPromptState } from "../../src/session/prompt/state"
import { createExecutionCancellationOrigin } from "../../src/session/prompt/cancellation"
import { SessionInbox } from "../../src/session/inbox"
import { completedReplyToUserMessage } from "../../src/session/completed-reply"
import { SessionLoop } from "../../src/session/loop"
import { ToolRegistry } from "../../src/tool/registry"
import { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { PartTable } from "../../src/session/session.sql"
import { Database } from "../../src/storage/db"
import { timelineMessageOrderKey } from "../../src/timeline/order"
import { withStreamActivity } from "../../src/util/stream-activity"
import { ProjectGitLock } from "../../src/worktree/git-lock"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { resetDatabase } from "../fixture/db"
import { tmpdir } from "../fixture/fixture"
import { memoryDirectory, memoryProject } from "../fixture/memory"

const model = { providerID: "test", modelID: "session-loop-occurrence" }

function providerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Session Loop Occurrence Test",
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
    api: { id: model.modelID, url: "https://session-loop.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-09",
  } as ProviderType.Model
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetDatabase()
})

test("Session standby wakes for queued input older than the prior Turn final assistant", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Mid-Turn queued wake" })
    const other = await Session.create({ kind: "assistant", title: "Independent queued wake" })
    const now = Date.now()
    const queue = async (sessionID: string, time: number) => {
      const id = Identifier.ascending("message")
      await Session.persistMessage({ info: { id, sessionID, role: "user", author: "user",
        time: { created: time }, pendingDelivery: true, agent: "chat", model }, parts: [] })
      return id
    }
    await queue(other.id, now)
    expect([MessageStore.hasPendingInput(session.id), MessageStore.hasPendingInput(other.id)]).toEqual([false, true])
    const queuedID = await queue(session.id, now + 1)
    const final: Message.Assistant = { id: Identifier.ascending("message"), sessionID: session.id,
      role: "assistant", author: "chat", parentID: Identifier.ascending("message"),
      time: { created: now + 2, completed: now + 3 }, agent: "chat", providerID: model.providerID,
      modelID: model.modelID, path: { cwd: project.path, root: project.path }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } }, finish: "stop" }
    await Session.persistMessage({ info: final, parts: [] })
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2_000)
    try {
      await SessionLoop.TestHooks.waitForUserMessage({
        sessionID: session.id, abort: controller.signal, afterOrderKey: timelineMessageOrderKey({ info: final }),
      })
      expect({ awakened: !controller.signal.aborted, pending: MessageStore.hasPendingInput(session.id) })
        .toEqual({ awakened: true, pending: true })
      const stored = await MessageStore.get({ sessionID: session.id, messageID: queuedID })
      expect(stored.info).toMatchObject({ id: queuedID, pendingDelivery: true })
    } finally { clearTimeout(timeout); controller.abort() }
  } })
})

async function retryInput() {
  const { id: sessionID } = await Session.create({ kind: "assistant", title: "Retry the same input" })
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
    time: { created: Date.now() }, model,
  })
  return { sessionID, input }
}

for (const transient of [true, false]) {
  test(`a ${transient ? "transient" : "persistent"} terminal delivery failure settles before releasing the prompt owner`, async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider()
    const ref = { providerID: "loop-terminal", modelID: "session-prompt-owner-model" }
    const release = setInterval(() => {
      for (const request of provider.promptRequests()) request.release()
    }, 25)
    try {
      await configurePermissionProject(project.path, ref, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          ensureTaskMessageProtocolBridge()
          const session = await Session.create({ kind: "assistant", title: "Terminal delivery" })
          const sessionID = session.id
          const failure = new Error("Interrupted settlement")
          const terminal = { type: "terminal", reason: "error", error: failure.message } as const
          const delivered: SessionStatus.Info[] = []
          const order: string[] = []
          const started = Promise.withResolvers<void>()
          let firstID: string | undefined
          let owner: AbortSignal | undefined
          const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async ({ properties }) => {
            if (properties.sessionID !== sessionID) return
            if (properties.status.type === "streaming") {
              owner = SessionPrompt.promptOwner(sessionID)
              firstID = properties.inputMessageID
              started.resolve()
            }
            if (properties.status.type === "idle") throw failure
            if (properties.status.type !== "terminal") return
            await Bun.sleep(10)
            delivered.push(properties.status)
            if (owner && SessionPrompt.promptOwner(sessionID) === owner) order.push("owned")
            if (!transient || delivered.length === 1) throw new Error("Subscriber failed")
          })
          try {
            const reply = SessionPrompt.prompt({
              sessionID, author: "user", agent: "chat", model: ref,
              parts: [{ type: "text", text: "Verify the delivery boundary." }],
            })
            await Promise.race([started.promise, reply])
            const finish = SessionPrompt.waitForFinish(sessionID, project.path).then(() => order.push("finished"))
            await Promise.all([reply, finish])
            expect(order).toEqual(["owned", "owned", "finished"])
            expect(delivered).toEqual([terminal, terminal])
            expect(SessionStatus.get(sessionID)).toEqual(transient ? terminal : { type: "idle" })
            expect(ProtocolStore.latestSessionOccurrenceEvent(sessionID, SessionStatus.Event.Status.type, firstID!)?.payload)
              .toMatchObject({ inputMessageID: firstID, status: terminal })
            expect(provider.promptRequests().map((request) => request.body)).toMatchObject([{ model: ref.modelID, stream: true }])
          } finally {
            unsubscribe()
            await SessionPromptState.release(sessionID, project.path)
          }
        },
      })
    } finally {
      clearInterval(release)
      provider.server.stop(true)
    }
  }, 120_000)
}

test("late delivery rechecks retention when the owner released during dispatch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      SessionStatus.pruneSettledSessions(0)
      for (const mode of ["retry", "terminal-failure", "late-monitor"]) {
        const failed = mode === "terminal-failure"
        const { sessionID, input } = await retryInput()
        const owner = SessionPromptState.start(sessionID, project.path)!
        SessionStatus.beginExecutionOccurrence(sessionID, input.id, owner)
        await SessionStatus.set(sessionID, { type: "streaming" }, { promptGenerationOwner: owner })
        const release = Promise.withResolvers<void>()
        const monitor = mode === "late-monitor" ? withStreamActivity({ idleMs: 60_000, label: mode }) : undefined
        const unregister = monitor && SessionStatus.registerActivityMonitor(sessionID, monitor)
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async ({ properties }) => {
          if (properties.sessionID !== sessionID) return
          await release.promise
          if (failed) throw new Error("Late interruption")
        })
        try {
          const next = failed
            ? { type: "terminal", reason: "error" } as const
            : { type: "retry", attempt: 1, message: "retry", next: Date.now() + 100 } as const
          const pending = SessionStatus.set(sessionID, next, { promptGenerationOwner: owner })
          await SessionPromptState.finish(sessionID, owner, project.path)
          release.resolve()
          if (failed) await expect(pending).rejects.toThrow("Late interruption")
          else await pending
          expect(SessionStatus.get(sessionID)).toEqual({ type: "idle" })
          unregister?.()
          expect(SessionStatus.pruneSettledSessions(0)).toBe(1)
        } finally {
          unregister?.()
          monitor?.dispose()
          release.resolve()
          unsubscribe()
          await SessionPromptState.release(sessionID, project.path)
        }
      }
    },
  })
}, 60_000)

test("late publication failure belongs to the generation that issued it", async () => {
  await using project = await memoryProject("late-status-publication")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { sessionID, input } = await retryInput()
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const failure = new Error("first publication failed")
      const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, async ({ properties }) => {
        if (properties.sessionID !== sessionID) return
        entered.resolve()
        await release.promise
        throw failure
      })
      const publish = (owner: AbortSignal) => {
        SessionStatus.beginExecutionOccurrence(sessionID, input.id, owner)
        return SessionStatus.set(sessionID, { type: "streaming" }, { promptGenerationOwner: owner })
      }
      try {
        const first = SessionPromptState.start(sessionID, project.path)!
        const late = publish(first).catch((error) => error)
        await entered.promise
        unsubscribe()
        const settled = SessionStatus.waitForExecutionSettlement({ sessionID, inputMessageID: input.id, owner: first })
        await SessionPromptState.finish(sessionID, first, project.path)
        await settled
        expect(SessionStatus.getExecution(sessionID, input.id)).toEqual({ type: "idle" })
        const next = SessionPromptState.start(sessionID, project.path)!
        await publish(next)
        release.resolve()
        expect(await late).toBe(failure)
        expect(SessionStatus.executionOccurrence(sessionID)?.owner).toBe(next)
        expect(SessionStatus.get(sessionID)).toEqual({ type: "streaming" })
      } finally {
        release.resolve()
        unsubscribe()
        await SessionPromptState.release(sessionID, project.path)
      }
    },
  })
}, 60_000)

test("a new owner can retry the same input after a terminal and publishes every distinct transition", async () => {
  await using project = await memoryProject("retry-one-input")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { sessionID, input } = await retryInput()
      const published: SessionStatus.Info["type"][] = []
      const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
        if (properties.sessionID === sessionID && properties.inputMessageID === input.id) published.push(properties.status.type)
      })
      const run = async (steps: SessionStatus.Info[]) => {
        const owner = SessionPromptState.start(sessionID, project.path)!
        try {
          SessionStatus.beginExecutionOccurrence(sessionID, input.id, owner)
          for (const status of steps) {
            await SessionStatus.set(sessionID, status, { promptGenerationOwner: owner })
            expect(SessionStatus.getExecution(sessionID, input.id)).toEqual(status)
          }
        } finally {
          await SessionPromptState.finish(sessionID, owner, project.path)
        }
      }
      try {
        const stream = { type: "streaming" } as const
        const retry = { type: "retry", attempt: 1, message: "temporary failure", next: Date.now() + 100 } as const
        await run([stream, stream, retry, retry, stream, { type: "terminal", reason: "error", error: "failed" }])
        await run([stream, { type: "idle" }])
        expect(published).toEqual(["streaming", "retry", "streaming", "terminal", "streaming", "idle"])
      } finally {
        unsubscribe()
      }
    },
  })
}, 60_000)

function controlProcessorStep(
  run: (assistant: Message.Assistant, abort: AbortSignal) => ReturnType<ReturnType<typeof SessionProcessor.create>["process"]>,
) {
  const create = SessionProcessor.create
  return spyOn(SessionProcessor, "create").mockImplementation(input => ({
    ...create(input),
    process: withPreparedProcessorStep(() => run(input.assistantMessage, input.abort)),
  }))
}

test("SessionLoop binds each accepted user message to its streaming execution occurrence", async () => {
  await using project = await tmpdir({ git: true })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "SessionLoop occurrence owner" })
        const lifecycle: Array<{ inputMessageID: string; status: SessionStatus.Info }> = []
        const observedInsideProcessor: Array<{ inputMessageID: string; status: SessionStatus.Info }> = []
        let awaitedIdleInputMessageID: string | undefined
        let resolveFinalIdle!: () => void
        const finalIdle = new Promise<void>((resolve) => (resolveFinalIdle = resolve))
        const stopLifecycle = Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID !== session.id) return
          lifecycle.push({
            inputMessageID: event.properties.inputMessageID,
            status: event.properties.status,
          })
          if (
            event.properties.inputMessageID === awaitedIdleInputMessageID &&
            event.properties.status.type === "idle"
          ) {
            resolveFinalIdle()
          }
        })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
        const processorSpy = controlProcessorStep(async (assistant, abort) => {
          const occurrence = SessionStatus.executionOccurrence(session.id)
          expect(occurrence?.owner).toBe(abort)
          expect(occurrence?.inputMessageID).toBe(assistant.parentID)
          observedInsideProcessor.push({
            inputMessageID: occurrence!.inputMessageID,
            status: SessionStatus.get(session.id),
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistant.id,
            type: "text",
            text: `completed ${observedInsideProcessor.length}`,
          })
          assistant.finish = "stop"
          assistant.time.completed = Date.now()
          await Session.updateMessage(assistant)
          return "stop"
        })

        try {
          const first = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model,
            parts: [{ type: "text", text: "first accepted input" }],
          })
          await SessionPrompt.waitForFinish(session.id, project.path)
          expect(SessionStatus.get(session.id)).toEqual({ type: "idle" })
          const lock = await ProjectGitLock.acquire(
            ProjectRuntimePaths.projectGitLock(Instance.project.worktree),
            Instance.project.id,
          )
          let second: Awaited<ReturnType<typeof SessionPrompt.prompt>>
          let third: Awaited<ReturnType<typeof SessionPrompt.prompt>>
          try {
            second = await SessionPrompt.prompt({
              sessionID: session.id,
              author: "user",
              agent: "chat",
              model,
              parts: [{ type: "text", text: "second accepted input" }],
            })
            while (!SessionPromptState.TestHooks.isPromptTerminating(session.id, project.path)) {
              await Bun.sleep(10)
            }
            expect(SessionPromptState.TestHooks.isPromptTerminating(session.id, project.path)).toBe(true)
            const thirdPrompt = SessionPrompt.prompt({
              sessionID: session.id,
              author: "user",
              agent: "chat",
              model,
              parts: [{ type: "text", text: "third accepted input during prior cleanup" }],
            })
            await lock.release()
            third = await thirdPrompt
          } finally {
            await lock.release()
          }
          await SessionPrompt.waitForFinish(session.id, project.path)
          const inputIDs = [first, second, third].map(reply => {
            if (reply.info.role !== "assistant") throw new Error("Expected an admitted assistant reply")
            return reply.info.parentID
          })
          expect(new Set(inputIDs).size).toBe(3)
          awaitedIdleInputMessageID = inputIDs[2]
          if (
            lifecycle.some(
              (event) => event.inputMessageID === awaitedIdleInputMessageID && event.status.type === "idle",
            )
          ) {
            resolveFinalIdle()
          }
          await Promise.race([
            finalIdle,
            Bun.sleep(2_000).then(() => {
              throw new Error(`Session ${session.id} final idle lifecycle did not arrive`)
            }),
          ])

          expect(observedInsideProcessor).toEqual(inputIDs.map(inputMessageID => ({
            inputMessageID, status: { type: "streaming" },
          })))
          expect(lifecycle).toEqual(inputIDs.flatMap(inputMessageID => [
            { inputMessageID, status: { type: "streaming" } },
            { inputMessageID, status: { type: "idle" } },
          ]))
          expect(SessionStatus.executionOccurrence(session.id)?.inputMessageID).toBe(inputIDs[2])
          const inputParts = (
            await Promise.all(inputIDs.map(messageID => MessageStore.get({ sessionID: session.id, messageID })))
          ).flatMap((message) => message.parts)
          expect(
            inputParts
              .filter((part) => part.type === "text")
              .map((part) => part.metadata ?? {}),
          ).toEqual([{}, {}, {}])
        } finally {
          processorSpy.mockRestore()
          providerSpy.mockRestore()
          stopLifecycle()
        }
      },
    })
  } finally {
    // SessionLoop initializes directory-scoped services that retain Windows
    // handles until the Instance is disposed. Release them before tmpdir's
    // async-dispose removes the fixture directory.
    await Instance.disposeAll()
  }
}, 90_000)

for (const summary of [false, true]) {
  test(`untargeted loop settlement reads the latest partial-history reply once (summary=${summary})`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Partial history" })
      const now = Date.now()
      const rows = ["msg_window_z", "msg_window_a", "msg_window_b"]
      const latest = rows.at(-1)!
      for (const id of rows) {
        await Session.persistMessage({
          info: {
            id, sessionID, role: "assistant", author: "chat", parentID: Identifier.ascending("message"),
            time: { created: now, completed: now + 1 }, agent: "chat", summary: summary && id === latest,
            ...model, path: { cwd: project.path, root: project.path }, cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } }, finish: "stop",
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text: id }],
        })
      }
      await Database.awaitEffectIdle(30_000)
      const compact = Message.compactedHistory
      using projection = spyOn(Message.VisiblePart, "safeParse")
      using history = spyOn(Message, "compactedHistory").mockImplementation(async stream => {
        const result = await compact(stream)
        projection.mockClear()
        return result
      })
      const reply = SessionLoop.loop({ sessionID, result_mode: "reply" })
      if (summary) {
        await expect(reply).rejects.toThrow("Session prompt loop ended after internal chat summary checkpoint before continuation")
      } else {
        expect(await reply).toMatchObject({ info: { id: latest }, parts: [{ type: "text", text: latest }] })
      }
      await SessionPrompt.waitForFinish(sessionID, project.path)
      expect(projection.mock.calls.map(([part]) => (part as { messageID: string }).messageID)).toEqual([latest])
    } })
  })
}

test("Session standby wakes from a later durable Message whose deterministic ID sorts below the prior assistant", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Deterministic wake ordering" })
      const before = Date.now()
      const assistant: Message.Assistant = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "assistant",
        author: "chat",
        parentID: Identifier.ascending("message"),
        time: { created: before, completed: before + 1 },
        agent: "chat",
        providerID: model.providerID,
        modelID: model.modelID,
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      }
      await Session.persistMessage({ info: assistant, parts: [] })
      const afterOrderKey = timelineMessageOrderKey({ info: assistant })
      const waiting = SessionLoop.TestHooks.waitForUserMessage({
        sessionID: session.id, abort: new AbortController().signal, afterOrderKey,
      })
      const deterministicMessageID = "msg_automation_00000000000000000000000000000000"
      await Session.persistMessage({
        info: {
          id: deterministicMessageID,
          sessionID: session.id,
          role: "user",
          author: "orchestrator",
          time: { created: before + 2 },
          agent: "chat",
          model,
        },
        parts: [
          {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: deterministicMessageID,
            type: "text",
            text: "wake the standby owner by persisted timeline order",
          },
        ],
      })
      await waiting
      expect({
        deterministicIDSortsBeforePriorAssistant: deterministicMessageID < assistant.id,
        laterTimelineOrder:
          timelineMessageOrderKey({ info: { id: deterministicMessageID, time: { created: before + 2 } } }) >
          afterOrderKey,
      }).toEqual({ deterministicIDSortsBeforePriorAssistant: true, laterTimelineOrder: true })
    },
  })
})

test.each(["tool-calls", "stop"] as const)(
  "a correction at %s settles the original caller and the new input",
  async (finish) => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Steer settlement" })
        const sessionID = session.id
        const original = Identifier.ascending("message")
        const steps: Message.Assistant[] = []
        const events: [string, string][] = []
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
          if (properties.sessionID === sessionID) events.push([properties.inputMessageID, properties.status.type])
        })
        const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
        const processor = controlProcessorStep(async assistant => {
          steps.push(assistant)
          if (steps.length === 1) {
            SessionInbox.enqueue({
              sessionID,
              lane: "next_step",
              model,
              parts: [{ type: "text", text: "Also include returns" }],
            })
            SessionInbox.enqueue({
              sessionID,
              lane: "next_turn",
              model,
              parts: [{ type: "text", text: "Round the rate separately" }],
            })
          }
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID,
            messageID: assistant.id,
            type: "text",
            text: "step " + steps.length,
          })
          assistant.finish = steps.length === 1 ? finish : "stop"
          assistant.time.completed = Date.now()
          await Session.updateMessage(assistant)
          return steps.length < 3 ? "continue" : "stop"
        })
        try {
          const reply = await SessionPrompt.prompt({
            sessionID,
            messageID: original,
            author: "user",
            agent: "chat",
            model,
            parts: [{ type: "text", text: "Report net orders" }],
          })
          await SessionPrompt.waitForFinish(sessionID, project.path)
          const correction = steps[1]!.parentID
          const accepted = finish === "tool-calls" ? [original, correction] : [correction]
          expect(steps.map((step) => step.acceptedInputMessageIDs)).toEqual([
            [original],
            accepted,
            [steps[2]!.parentID],
          ])
          expect(events.filter(([id]) => id === original)).toEqual([
            [original, "streaming"],
            [original, "idle"],
          ])
          expect(events.findIndex(([id]) => id === correction)).toBeGreaterThan(
            events.findIndex(([, state]) => state === "idle"),
          )
          expect(reply.info.id).toBe(steps[finish === "tool-calls" ? 1 : 0]!.id)
          expect((await completedReplyToUserMessage(sessionID, original, false))?.info.id).toBe(reply.info.id)
          expect((await completedReplyToUserMessage(sessionID, correction, false))?.info.id).toBe(steps[1]!.id)
        } finally {
          unsubscribe()
          processor.mockRestore()
          provider.mockRestore()
          await SessionPromptState.release(sessionID, project.path)
        }
      },
    })
  },
  30_000,
)

test("a processor failure settles its admitted assistant even when a tool part has conflicting owners", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Failure after tool completion" })
    const failure = new Error("Processor stopped after committed result")
    const partID = Identifier.ascending("part")
    let messageID = ""
    using provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
    using processor = controlProcessorStep(async assistant => {
      messageID = assistant.id
      const now = Date.now()
      await Session.updatePart({
        id: partID, sessionID: session.id, messageID, type: "tool", tool: "read", callID: "call_before_failure",
        state: { status: "completed", input: { filePath: "result" }, output: "read", title: "Result",
          metadata: {}, time: { start: now - 1, end: now } },
      })
      Database.immediateTransaction(db => db.insert(PartTable).values({
        id: partID, message_id: messageID, time_created: now,
        data: { type: "text", text: "Duplicate persisted owner" },
      }).run())
      throw failure
    })
    await expect(SessionPrompt.prompt({
      sessionID: session.id, author: "user", agent: "chat", model,
      parts: [{ type: "text", text: "Read the result" }],
    })).rejects.toThrow(failure.message)
    await SessionPrompt.waitForFinish(session.id, project.path)
    await Database.awaitEffectIdle(30_000)
    Database.close()
    const target = { sessionID: session.id, messageID }
    await expect(MessageStore.get(target)).rejects.toThrow(`Part ${partID} has conflicting persisted owners`)
    expect(MessageStore.info(target)).toMatchObject({
      role: "assistant", finish: "error", time: { completed: expect.any(Number) },
      error: { data: { message: failure.toString() } },
    })
  } })
}, 30_000)

test("a queued mid-Turn input receives its own reply after the prior multi-step Turn settles", async () => {
  await using project = await tmpdir()
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Queued Turn boundary" })
      const queuedID = Identifier.ascending("message")
      let queuedReply: Promise<Message.WithParts> | undefined
      const parents: string[] = []
      const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
      const processor = controlProcessorStep(async assistant => {
        parents.push(assistant.parentID)
        if (parents.length === 1) {
          queuedReply = SessionPrompt.prompt({ sessionID: session.id, messageID: queuedID,
            author: "user", agent: "chat", model, parts: [{ type: "text", text: "queued while prior tools execute" }] })
          void queuedReply.catch(() => undefined)
          const deadline = Date.now() + 5_000
          while (!MessageStore.hasPendingInput(session.id)) {
            if (Date.now() >= deadline) throw new Error("Queued input did not persist")
            await Bun.sleep(10)
          }
        }
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: session.id,
          messageID: assistant.id, type: "text", text: `accepted ${assistant.parentID}` })
        assistant.finish = parents.length === 1 ? "tool-calls" : "stop"
        assistant.time.completed = Date.now()
        await Session.updateMessage(assistant)
        return parents.length < 3 ? "continue" : "stop"
      })
      try {
        const firstID = Identifier.ascending("message")
        const first = await SessionPrompt.prompt({ sessionID: session.id, messageID: firstID, author: "user", agent: "chat", model,
          parts: [{ type: "text", text: "complete the initial multi-step Turn" }] })
        const second = await Promise.race([queuedReply!, Bun.sleep(5_000).then(() => { throw new Error("Queued Turn was stranded") })])
        expect(first.info).toMatchObject({ role: "assistant", parentID: firstID, finish: "stop" })
        expect(parents).toEqual([firstID, firstID, queuedID])
        expect(second.info).toMatchObject({ role: "assistant", parentID: queuedID, acceptedInputMessageIDs: [queuedID], finish: "stop" })
        await SessionPrompt.waitForFinish(session.id, project.path)
      } finally { processor.mockRestore(); provider.mockRestore(); await SessionPromptState.release(session.id, project.path) }
    } })
  } finally {
    await Instance.disposeAll()
  }
}, 30_000)

test("SessionStatus.set settles an aborted prompt owner without emitting late executing or duplicate idle events", async () => {
  await using project = await memoryProject("status-aborted-owner-dedupe")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Status abort dedupe" })
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        time: { created: Date.now() },
        model,
      })
      const published: SessionStatus.Info["type"][] = []
      const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
        if (properties.sessionID === session.id && properties.inputMessageID === input.id) {
          published.push(properties.status.type)
        }
      })
      const owner = new AbortController()
      try {
        SessionStatus.beginPromptGeneration(session.id, owner.signal)
        SessionStatus.beginExecutionOccurrence(session.id, input.id, owner.signal)
        await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner.signal })
        owner.abort(new DOMException("Operator stopped", "AbortError"))

        // Late executing updates from the aborted owner are ignored; settlement publishes once.
        await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner.signal })
        await SessionStatus.set(
          session.id,
          { type: "retry", attempt: 1, message: "late retry", next: Date.now() + 1000 },
          { promptGenerationOwner: owner.signal },
        )
        await SessionStatus.set(session.id, { type: "idle" }, { promptGenerationOwner: owner.signal })
        await SessionStatus.set(session.id, { type: "idle" }, { promptGenerationOwner: owner.signal })
        await SessionStatus.set(
          session.id,
          { type: "terminal", reason: "aborted", error: "Operator stopped" },
          { promptGenerationOwner: owner.signal },
        )

        expect(published).toEqual(["streaming", "idle", "terminal"])
        expect(SessionStatus.get(session.id)).toEqual({
          type: "terminal",
          reason: "aborted",
          error: "Operator stopped",
        })
        expect(SessionStatus.isActive(session.id)).toBe(false)
      } finally {
        unsubscribe()
        SessionStatus.finishPromptGeneration(session.id, owner.signal)
      }
    },
  })
})

test("cancellation during tool resolution preserves the user input and releases the owner before admission", async () => {
  await using project = await memoryProject("abort-during-before-turn")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Abort during resolveTools" })
      const inputID = Identifier.ascending("message")
      let resolveToolsEntered!: () => void
      const entered = new Promise<void>((resolve) => {
        resolveToolsEntered = resolve
      })
      let releaseTools!: () => void
      const gate = new Promise<void>((resolve) => {
        releaseTools = resolve
      })
      const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
      const originalExactTools = ToolRegistry.exactRuntimeTools.bind(ToolRegistry)
      const exactToolsSpy = spyOn(ToolRegistry, "exactRuntimeTools").mockImplementation(async (...args) => {
        resolveToolsEntered()
        await gate
        return originalExactTools(...args)
      })
      try {
        const pending = SessionPrompt.prompt({
          sessionID: session.id,
          messageID: inputID,
          author: "user",
          agent: "chat",
          model,
          parts: [{ type: "text", text: "stop while tools resolve" }],
        })
        await Promise.race([
          entered,
          pending.then(() => {
            throw new Error("Prompt resolved before entering tool resolution")
          }),
        ])
        void pending.catch(() => undefined)
        const owner = SessionStatus.executionOccurrence(session.id)?.owner
        if (!owner) throw new Error("Expected active execution occurrence owner during tool resolution")
        owner.addEventListener("abort", () => releaseTools(), { once: true })
        SessionPrompt.cancel(
          session.id,
          project.path,
          createExecutionCancellationOrigin({
            actor: "user",
            source: "session.abort",
            surface: "test",
            reason: "Stopped during tool resolution",
            targetSessionID: session.id,
          }),
        )
        await expect(pending).rejects.toMatchObject({
          name: "ExecutionCancellationError",
          sessionID: session.id,
          origin: { actor: "user", source: "session.abort", reason: "Stopped during tool resolution" },
        })
        await SessionPrompt.waitForFinish(session.id, project.path)

        const original = await MessageStore.get({ sessionID: session.id, messageID: inputID })
        expect(original.info).toMatchObject({ role: "user", id: inputID })
        expect(original.parts.filter(part => part.type === "text").map(part => part.text)).toEqual(["stop while tools resolve"])
        const next = SessionPromptState.start(session.id, project.path)
        expect(next).toBeInstanceOf(AbortSignal)
        await SessionPromptState.finish(session.id, next, project.path)
      } finally {
        releaseTools()
        exactToolsSpy.mockRestore()
        provider.mockRestore()
        await SessionPromptState.release(session.id, project.path)
      }
    },
  })
}, 30_000)
