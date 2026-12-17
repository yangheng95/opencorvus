import { afterEach, expect, spyOn, test } from "bun:test"
import { withPreparedRequest } from "./fixture/prepared-request-adapter"
import { tool } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { AgentLoop, collectLoopState, type TurnStepAdapter } from "@/runtime/agent-loop"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionControl } from "@/session/control"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionEventTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const route = { providerID: "retained-tail-contract", modelID: "continuation" }
const model = {
  id: route.modelID,
  providerID: route.providerID,
  name: "Retained tail contract",
  api: { id: route.modelID, url: "https://test.invalid", npm: "@ai-sdk/openai-compatible" },
  limit: { context: 100_000, input: 100_000, output: 4_096 },
  capabilities: {
    attachment: false,
    toolcall: true,
    reasoning: false,
    temperature: true,
    interleaved: false,
    input: { text: true, image: false, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-12",
} as Provider.Model

async function user(sessionID: string, text: string) {
  const info = Message.User.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      role: "user",
      author: "user",
      agent: "chat",
      model: route,
      time: { created: Date.now() },
    }),
  )
  await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "text", text })
  return info
}

async function assistant(
  sessionID: string,
  parentID: string,
  text: string,
  summary = false,
  output?: string,
  stepFinishTokens?: Message.Assistant["tokens"],
) {
  const info = Message.Assistant.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      parentID,
      role: "assistant",
      summary,
      author: summary ? "compaction" : "chat",
      agent: summary ? "compaction" : "chat",
      finish: "stop",
      path: { cwd: Instance.directory, root: Instance.worktree },
      providerID: route.providerID,
      modelID: route.modelID,
      cost: 0,
      tokens: stepFinishTokens ?? { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now() },
    }),
  )
  if (output !== undefined || stepFinishTokens !== undefined) {
    await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "step-start" })
  }
  if (output !== undefined) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID,
      messageID: info.id,
      type: "tool",
      tool: "read",
      callID: `call_${info.id}`,
      state: {
        status: "completed",
        input: { filePath: "inventory.json" },
        output,
        title: "Inventory export",
        metadata: {},
        time: { start: Date.now(), end: Date.now() + 1 },
      },
    })
  }
  await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "text", text })
  if (stepFinishTokens !== undefined) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID,
      messageID: info.id,
      type: "step-finish",
      reason: "tool-calls",
      cost: 0,
      tokens: stepFinishTokens,
    })
  }
  return Message.Assistant.parse(
    await Session.updateMessage({ ...info, time: { ...info.time, completed: Date.now() } }),
  )
}

async function setup(output = "stock-row🙂 ".repeat(7_000), tailTokens?: Message.Assistant["tokens"]) {
  const session = await Session.create({ kind: "assistant", title: "Retained inventory output" })
  const source = await user(session.id, "Reconcile the complete inventory export and deliver the report.")
  await assistant(session.id, source.id, "Earlier inspection complete.")
  const tail = await assistant(
    session.id,
    source.id,
    "Export returned; reconciliation remains.",
    false,
    output,
    tailTokens,
  )
  const originalControl = await SessionCompaction.create({ sessionID: session.id, source, auto: true })
  const summary = await assistant(session.id, source.id, "Earlier inspection checkpoint.", true)
  await Session.publishCompactionCheckpoint({
    info: summary,
    part: {
      id: Identifier.ascending("part"),
      sessionID: session.id,
      messageID: summary.id,
      type: "compaction",
      auto: true,
      anchor_id: source.id,
      tail_start_id: tail.id,
    },
  })
  return { session, source, tail, summary, originalControl }
}

type Setup = Awaited<ReturnType<typeof setup>>

async function history(seed: Setup) {
  return Message.filterCompacted(MessageStore.stream(seed.session.id))
}

async function disposition(seed: Setup, control: SessionControl.Record) {
  const messages = await history(seed)
  return SessionLoop.TestHooks.completedCompactionControlDisposition({
    control,
    messages,
    summary: SessionLoop.completedCompactionForSource(messages, seed.source.id)!,
  })
}

test("canonical event order distinguishes recovered control from a renewed control within one millisecond", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      using clock = spyOn(Date, "now").mockReturnValue(Date.now())
      const seed = await setup()
      const renewed = await SessionCompaction.create({ sessionID: seed.session.id, source: seed.source, auto: true })
      expect(renewed.time.created).toBe(seed.originalControl.time.created)
      const events = SessionEventLog.list(seed.session.id)
      const oldSeq = events.find((e) => e.kind === "session_control" && e.ref_id === seed.originalControl.id)!.seq
      const checkpointSeq = events.find((e) => e.kind === "compaction_checkpoint")!.seq
      const newSeq = events.find((e) => e.kind === "session_control" && e.ref_id === renewed.id)!.seq
      expect([oldSeq < checkpointSeq, checkpointSeq < newSeq]).toEqual([true, true])
      const sessionID = seed.session.id
      const settled = SessionControl.consume({ sessionID, id: seed.originalControl.id })
      expect(settled?.status).toBe("consumed")
      for (let i = 0; i < 24; i++) {
        SessionControl.create({ sessionID, kind: "wake_reason", payload: { reason: `notice ${i}` } })
      }
      const column = SessionEventTable.payload
      const decode = column.mapFromDriverValue.bind(column)
      const decoded: unknown[] = []
      using read = spyOn(column, "mapFromDriverValue").mockImplementation(value => {
        const event = decode(value)
        decoded.push(event)
        return event
      })
      expect(await disposition(seed, seed.originalControl)).toBe("reuse")
      expect(await disposition(seed, renewed)).toBe("compact")
      const checkpoint = { message_id: seed.summary.id }
      expect(decoded).toHaveLength(4)
      expect(decoded).toMatchObject([
        { control_id: seed.originalControl.id, action: "created" }, checkpoint,
        { control_id: renewed.id, action: "created" }, checkpoint,
      ])
    },
  })
})

test("reopening the actual database preserves the renewed control's compaction disposition", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const seed = await setup()
      const renewed = await SessionCompaction.create({ sessionID: seed.session.id, source: seed.source, auto: true })
      const later = await user(seed.session.id, "Check later deliveries separately.")
      await assistant(seed.session.id, later.id, "Delivery reviewed.")
      Database.close()
      Database.Client()
      expect(await disposition(seed, SessionControl.get(renewed.id)!)).toBe("compact")
      expect(await disposition(seed, SessionControl.get(seed.originalControl.id)!)).toBe("reuse")
    },
  })
})

test("renewed controls converge to the checkpoint that covers the complete retained tail", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const seed = await setup()
      const controls = await Promise.all(
        [1, 2].map(() => SessionCompaction.create({ sessionID: seed.session.id, source: seed.source, auto: true })),
      )
      expect(await Promise.all(controls.map((c) => disposition(seed, c)))).toEqual(["compact", "compact"])
      const complete = await assistant(
        seed.session.id,
        seed.source.id,
        "Inventory export retained in its original source; continue reconciliation.",
        true,
      )
      await Session.publishCompactionCheckpoint({
        info: complete,
        part: {
          id: Identifier.ascending("part"),
          sessionID: seed.session.id,
          messageID: complete.id,
          type: "compaction",
          auto: true,
          anchor_id: seed.source.id,
        },
      })
      expect((await history(seed)).map((m) => m.info.id)).toEqual([seed.source.id, complete.id])
      expect(await Promise.all(controls.map((c) => disposition(seed, c)))).toEqual(["reuse", "reuse"])
      const rejected = await pressure({ ...seed, summary: complete }, "provider-overflow")
      const last = (await history(seed)).at(-1)!
      expect(last.info).toMatchObject({ parentID: seed.source.id, error: { name: "ContextOverflowError" } })
      expect(rejected).toMatchObject({
        outcome: "stop",
        errors: [{ name: "ContextOverflowError", data: { message: "Provider context capacity reached" } }],
      })
      const original = (await Session.messages({ sessionID: seed.session.id })).find((m) => m.info.id === seed.tail.id)!
      expect(original.parts.find((p) => p.type === "tool")).toMatchObject({
        state: { status: "completed", output: "stock-row🙂 ".repeat(7_000) },
      })
    },
  })
})

async function pressure(seed: Setup, mode: "predictive" | "usage" | "provider-overflow", source = seed.source) {
  const messages = await history(seed)
  const controls: SessionControl.Record[] = []
  const errors: unknown[] = []
  const adapter: TurnStepAdapter = {
    async resolveTurnConfig() {
      return {
        agentID: "chat",
        maxSteps: 100,
        model,
        config: Config.Info.parse({ compaction: { max_context_tokens: 20_000 } }),
      }
    },
    async beforeTurn() {
      const assistantMessageID = Identifier.ascending("message")
      return {
        assistantMessageID,
        tools: {
          read: tool({ description: "Read original evidence.", inputSchema: z.object({ filePath: z.string() }) }),
        },
        async buildPrompt() {
          return {
            system: ["Reconcile the original inventory."],
            systemLabels: ["static"],
            modelMessages: await Message.toModelMessages(messages, model),
          }
        },
        async executeProviderStep({ beforeCompaction }) {
          const error = mode === "provider-overflow"
            ? new Message.ContextOverflowError({ message: "Provider context capacity reached" }).toObject()
            : undefined
          if (error) await Session.persistMessage({
            info: {
              ...seed.summary, id: assistantMessageID, orderKey: undefined, parentID: source.id, agent: "chat", author: "chat",
              summary: false, finish: "error", error, time: { created: Date.now(), completed: Date.now() },
            },
            parts: [],
          })
          const failure = await beforeCompaction(error)
          if (failure) errors.push(failure)
          return { disposition: failure ? "stop" : "compact", assistantError: failure ?? error }
        },
        readPostStepMessages: () => history(seed),
        async onTermination(event) {
          switch (event.kind) {
            case "budget_error":
              errors.push(event.error)
              return
            case "predictive_compaction":
              controls.push(await SessionCompaction.create({ sessionID: seed.session.id, source, auto: true }))
              return
            case "reactive_compaction":
              controls.push(
                await SessionCompaction.create({
                  sessionID: seed.session.id,
                  source,
                  auto: true,
                  overflow: event.confirmedOverflow,
                }),
              )
              return
          }
        },
      }
    },
  }
  const outcome = await AgentLoop.executeStep(
    {
      step: 2,
      sessionID: seed.session.id,
      msgs: messages,
      lastUser: source,
      lastFinished: seed.summary,
      acceptedInputMessageIDs: [source.id],
      abort: new AbortController().signal,
    },
    withPreparedRequest(adapter),
  )
  return { outcome, controls, errors }
}

for (const mode of ["predictive", "usage", "provider-overflow"] as const) {
  test(`${mode} pressure produces a new compaction control for the exact retained tail`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const seed = await setup(mode === "predictive" ? undefined : "Complete retained export.")
        const { outcome, controls } = await pressure(seed, mode)
        expect({
          outcome,
          controls: controls.map((c) => ({
            kind: c.kind,
            source: c.payload.source_user_message_id,
            overflow: c.payload.overflow,
          })),
        }).toEqual({
          outcome: "continue",
          controls: [{ kind: "compaction_request", source: seed.source.id, overflow: mode === "provider-overflow" }],
        })
      },
    })
  })
}

test("a later real input receives its own predictive compaction control", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const seed = await setup("Prior retained export.")
      const next = await user(seed.session.id, "Apply the next inventory correction.")
      await assistant(seed.session.id, next.id, "The next export is available.", false, "next-stock🙂 ".repeat(7_000))
      const result = await pressure(seed, "predictive", next)
      expect({ outcome: result.outcome, source: result.controls[0]?.payload.source_user_message_id }).toEqual({
        outcome: "continue",
        source: next.id,
      })
      expect(SessionLoop.completedCompactionForSource(await history(seed), seed.source.id)?.info.id).toBe(
        seed.summary.id,
      )
    },
  })
})

test("two projects retain independent control dispositions when one tail is fully covered", async () => {
  await using north = await memoryProject("retained-tail-north")
  await using south = await memoryProject("retained-tail-south")
  const a = await Instance.provide({ directory: north.path, fn: () => setup("North inventory original.") })
  const b = await Instance.provide({ directory: south.path, fn: () => setup("South inventory original.") })
  const ac = await Instance.provide({
    directory: north.path,
    fn: () => SessionCompaction.create({ sessionID: a.session.id, source: a.source, auto: true }),
  })
  const bc = await Instance.provide({
    directory: south.path,
    fn: () => SessionCompaction.create({ sessionID: b.session.id, source: b.source, auto: true }),
  })
  await Instance.provide({
    directory: north.path,
    fn: async () => {
      const complete = await assistant(a.session.id, a.source.id, "North inventory checkpoint.", true)
      await Session.publishCompactionCheckpoint({
        info: complete,
        part: {
          id: Identifier.ascending("part"),
          sessionID: a.session.id,
          messageID: complete.id,
          type: "compaction",
          auto: true,
          anchor_id: a.source.id,
        },
      })
    },
  })
  expect(
    await Promise.all([
      Instance.provide({ directory: north.path, fn: () => disposition(a, ac) }),
      Instance.provide({ directory: south.path, fn: () => disposition(b, bc) }),
    ]),
  ).toEqual(["reuse", "compact"])
  await Instance.provide({
    directory: south.path,
    fn: async () => {
      expect((await history(b)).map((m) => m.info.id)).toEqual([b.source.id, b.summary.id, b.tail.id])
    },
  })
})

test("collectLoopState binds lastFinished to the newer compaction checkpoint across a high-usage retained tail and advances on post-compaction steps", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const seed = await setup("Concise retained output.", {
        total: 95_000,
        input: 3_000,
        output: 500,
        reasoning: 0,
        cache: { read: 91_500, write: 0 },
      })

      const initialWindow = await history(seed)
      expect(initialWindow.map((m) => m.info.id)).toEqual([seed.source.id, seed.summary.id, seed.tail.id])

      const initialState = collectLoopState(initialWindow)
      expect({
        lastUserID: initialState.lastUser.id,
        lastAssistantID: initialState.lastAssistant?.info.id,
        lastFinishedID: initialState.lastFinished?.id,
        lastFinishedIsSummary: initialState.lastFinished?.summary,
      }).toEqual({
        lastUserID: seed.source.id,
        lastAssistantID: seed.tail.id,
        lastFinishedID: seed.summary.id,
        lastFinishedIsSummary: true,
      })

      let executedProviderSteps = 0
      const controls: SessionControl.Record[] = []
      const makeAdapter = (windowMessages: Message.WithParts[]): TurnStepAdapter => ({
        async resolveTurnConfig() {
          return {
            agentID: "chat",
            maxSteps: 10,
            model,
            config: Config.Info.parse({ compaction: { max_context_tokens: 20_000 } }),
          }
        },
        async beforeTurn() {
          return {
            assistantMessageID: Identifier.ascending("message"),
            tools: {
              read: tool({ description: "Read original evidence.", inputSchema: z.object({ filePath: z.string() }) }),
            },
            async buildPrompt() {
              return {
                system: ["Reconcile the original inventory."],
                systemLabels: ["static"],
                modelMessages: await Message.toModelMessages(windowMessages, model),
              }
            },
            async executeProviderStep() {
              executedProviderSteps += 1
              return { disposition: "stop" }
            },
            readPostStepMessages: () => history(seed),
            async onTermination(event) {
              if (event.kind === "predictive_compaction") {
                controls.push(await SessionCompaction.create({ sessionID: seed.session.id, source: seed.source, auto: true }))
              }
            },
          }
        },
      })

      const firstStepOutcome = await AgentLoop.executeStep(
        {
          step: 1,
          sessionID: seed.session.id,
          msgs: initialWindow,
          lastUser: initialState.lastUser,
          lastFinished: initialState.lastFinished,
          lastFinishedRequestTokens: initialState.lastFinishedRequestTokens,
          acceptedInputMessageIDs: [seed.source.id],
          abort: new AbortController().signal,
        },
        withPreparedRequest(makeAdapter(initialWindow)),
      )
      expect({ firstStepOutcome, executedProviderSteps, controlCount: controls.length }).toEqual({
        firstStepOutcome: "stop",
        executedProviderSteps: 1,
        controlCount: 0,
      })

      const postStep = await assistant(
        seed.session.id,
        seed.source.id,
        "Post-compaction verification step.",
        false,
        undefined,
        { total: 19_200, input: 1_200, output: 300, reasoning: 0, cache: { read: 17_700, write: 0 } },
      )

      const grownWindow = await history(seed)
      const grownState = collectLoopState(grownWindow)
      expect(grownState.lastFinished?.id).toBe(postStep.id)

      const secondStepOutcome = await AgentLoop.executeStep(
        {
          step: 2,
          sessionID: seed.session.id,
          msgs: grownWindow,
          lastUser: grownState.lastUser,
          lastFinished: grownState.lastFinished,
          lastFinishedRequestTokens: grownState.lastFinishedRequestTokens,
          acceptedInputMessageIDs: [seed.source.id],
          abort: new AbortController().signal,
        },
        withPreparedRequest(makeAdapter(grownWindow)),
      )
      expect({
        secondStepOutcome,
        executedProviderSteps,
        controls: controls.map((c) => ({
          kind: c.kind,
          source: c.payload.source_user_message_id,
          overflow: c.payload.overflow,
        })),
      }).toEqual({
        secondStepOutcome: "continue",
        executedProviderSteps: 1,
        controls: [{ kind: "compaction_request", source: seed.source.id, overflow: false }],
      })
    },
  })
})
