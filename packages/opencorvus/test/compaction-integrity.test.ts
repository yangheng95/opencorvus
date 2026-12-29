import { writeCompactionPreparation } from "@/session/assistant-commits"
import { SessionPromptState } from "@/session/prompt/state"
import { acquireControlLease, releaseControlLease, ControlLeaseFenceLostError } from "@/engine/control-lease"
import { Bus } from "@/bus"
import { analyzeMessages } from "@/session/context-diagnostics"
import { latestActiveCompactionCheckpoint } from "@/runtime/turn-budget"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { isStepCount, tool } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { compactionAnchorIndex } from "@/runtime/turn-budget"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { ContextBudget } from "@/session/context-budget"
import { RequestBudget } from "@/session/request-budget"
import { SessionControl } from "@/session/control"
import { SessionLoop } from "@/session/loop"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionMemory } from "@/memory/session-memory"
import { LLM } from "@/session/llm"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Database } from "@/storage/db"
import { ensureMissionSession } from "@/mission/session"
import path from "node:path"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const target = { providerID: "compaction-local", modelID: "checkpoint-model" }
const limitModel = (limit: { context: number; input?: number; output: number }) => ({ limit }) as Provider.Model

afterEach(resetMemoryDatabase)

describe("compaction request and continuation contracts", () => {
  test.each(["assistant", "mission", "orchestrator"] as const)(
    "%s compaction preserves withdrawal during preparation ahead of empty material",
    async kind => {
      await using project = await memoryProject()
      const provider = startControlledStreamingProvider({ autoRelease: true })
      try {
        await configurePermissionProject(project.path, target, provider.apiURL)
        await Instance.provide({ directory: project.path, fn: async () => {
          const session = kind === "mission" ? (await missionOwner()).session : await Session.create({
            kind, title: "Compact first input",
            ...(kind === "orchestrator" ? { parentID: (await taskOwner()).root.id } : {}),
          })
          const sessionID = session.id
          const source = await user(sessionID, "Review my initial requirements.")
          const auto = kind !== "assistant"
          const control = await SessionCompaction.create({ sessionID, source, auto, model: target })
          const input = { sessionID, parentID: source.id, model: target, auto }
          const owner = new AbortController()
          const reason = new Error("Withdraw first input compaction")
          const attempt = SessionLoop.TestHooks.executeCompactionControl({
            sessionID, control, run: async leaseSignal => {
              const pending = SessionCompaction.process({ ...input, leaseSignal, abort: owner.signal })
              owner.abort(reason)
              return pending
            },
          })
          const failure = await attempt.catch((error: unknown) => error)
          await Database.awaitEffectIdle(30_000)
          Database.close()
          expect(SessionControl.get(control.id)).toMatchObject({
            status: "failed", payload: { error: "Error: Withdraw first input compaction" },
          })
          expect(failure).toBe(reason)
          const lost = new Error("Lease replaced before compaction")
          const abort = AbortSignal.timeout(20_000)
          await expect(SessionCompaction.process({ ...input, abort, leaseSignal: AbortSignal.abort(lost) }))
            .rejects.toBe(lost)
          expect(await SessionCompaction.process({ ...input, abort })).toMatchObject({
            status: "failed", error: { name: "SessionCompactionMaterialUnavailableError" },
          })
        } })
      } finally {
        await provider.server.stop(true)
      }
    }, 90_000,
  )

  test("the first compaction settles empty material before a retired model matters", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, target, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Retired model" })
        const source = await user(sessionID, "Check the invoice.")
        const model = { ...target, modelID: "retired-checkpoint" }
        const input = { sessionID, parentID: source.id, auto: false, model }
        const control = await SessionCompaction.create({ sessionID, source, auto: false, model })
        await expect(SessionLoop.TestHooks.executeCompactionControl({
          sessionID, control, run: leaseSignal =>
            SessionCompaction.process({ ...input, leaseSignal, abort: AbortSignal.timeout(20_000) }),
        })).rejects.toMatchObject({ name: "SessionCompactionMaterialUnavailableError" })
        await Database.awaitEffectIdle(30_000)
        Database.close()
        expect(SessionControl.get(control.id)).toMatchObject({
          status: "failed", payload: { error: expect.stringContaining("SessionCompactionMaterialUnavailableError") },
        })
        await assistant(sessionID, source.id, "I checked the invoice.")
        await expect(SessionCompaction.process({ ...input, abort: AbortSignal.timeout(20_000) }))
          .rejects.toBeInstanceOf(Provider.ModelNotFoundError)
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test("a port, its lazy streams and compaction controls use the active project on each invocation", async () => {
    await using home = await memoryProject("compact-home")
    await using other = await memoryProject("compact-other")
    const { source, port, events, stream } = await Instance.provide({
      directory: home.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Home session" })
        const source = await user(session.id, "Inspect this project")
        const port = SessionHarnessDriver.open(session.id)
        return { source, port, events: port.events(), stream: port.stream({ follow: false }) }
      },
    })
    const sessionID = source.sessionID
    const missing = { name: "NotFoundError", data: { message: `Session not found: ${sessionID}` } }
    await Instance.provide({
      directory: other.path,
      fn: async () => {
        await expect(SessionHarnessDriver.open(sessionID).snapshot()).rejects.toMatchObject(missing)
        await expect(port.snapshot()).rejects.toMatchObject(missing)
        await expect(events[Symbol.asyncIterator]().next()).rejects.toMatchObject(missing)
        await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject(missing)
        await expect(port.submit({ type: "compact", wait: false })).rejects.toMatchObject(missing)
        await expect(SessionCompaction.create({ sessionID, source, auto: true })).rejects.toMatchObject(missing)
        await expect(SessionLoop.loop({ sessionID })).rejects.toMatchObject(missing)
        await expect(SessionCompaction.process({
          sessionID, parentID: source.id,
          auto: true, abort: AbortSignal.timeout(5_000),
        })).rejects.toMatchObject(missing)
      },
    })
    await Instance.provide({
      directory: home.path,
      fn: async () => {
        expect(await port.snapshot()).toMatchObject({ sessionID, title: "Home session" })
        const peer = await Session.create({ kind: "assistant", title: "Independent peer" })
        const otherSource = await user(peer.id, "Unrelated conversation")
        await expect(SessionCompaction.process({
          sessionID, parentID: otherSource.id, auto: false, abort: AbortSignal.timeout(5_000),
        })).rejects.toThrow(`Compaction parent must be a user message: ${otherSource.id}`)
        const receipt = await port.submit({ type: "compact", wait: false })
        const controlID = Identifier.schema("session_control").parse(receipt.detail?.controlID)
        expect(SessionControl.pending(sessionID)).toMatchObject([{
          id: controlID, kind: "manual_summarize", payload: { source_user_message_id: source.id },
        }])
        const replay = await Array.fromAsync(port.events({ kinds: ["session_control"] }))
        expect(replay.map((event) => event.refID)).toEqual([controlID])
        const frames = await Array.fromAsync(port.stream({ follow: false, kinds: ["session_control"] }))
        expect(frames).toMatchObject([{ type: "event", event: { refID: controlID } }])
      },
    })
  }, 30_000)

  for (const kind of ["assistant", "mission"] as const) {
    for (const completed of [false, true]) {
      for (const preserve of [4000, undefined]) {
        test(`${kind} selects its entire first ${completed ? "completed" : "open"} execution with default tail and preserve=${preserve ?? "default"}`, async () => {
          await using project = await memoryProject()
          await Instance.provide({
            directory: project.path,
            fn: async () => {
              const session =
                kind === "mission"
                  ? await ensureMissionSession({
                      missionID: `first-execution-${completed}-${preserve ?? "default"}`,
                      defaultCwd: project.path,
                      productPillar: "work",
                      heldExpertSquadIDs: ["base"],
                    })
                  : await Session.create({ kind, title: "First execution compaction" })
              const source = await user(
                session.id,
                "Preserve the current accepted input and every committed observation.",
              )
              const active = await assistant(
                session.id,
                source.id,
                "Observed transaction evidence. ".repeat(1000),
                true,
                false,
                "Verified result",
                completed,
              )
              const messages = await Session.messages({ sessionID: session.id })
              const selected = await SessionCompaction.TestHooks.selectCompactionInput({
                messages,
                anchorIndex: compactionAnchorIndex(messages),
                config: Config.Info.parse({
                  compaction: preserve === undefined ? {} : { preserve_recent_tokens: preserve },
                }),
                model: limitModel({ context: 128000, output: 16000 }),
                overflow: false,
              })
              expect(selected).toEqual({ anchor_id: source.id, head: messages.slice(1) })
              expect(selected.head[0]!.info).toMatchObject({ id: active.id, time: { created: active.time.created } })
            },
          })
        })
      }
    }
  }

  test("intersects input capacity with the actual combined-window output reservation", () => {
    const model = limitModel({ context: 400_000, input: 272_000, output: 128_000 })
    expect(ContextBudget.capacity({ config: Config.Info.parse({}), model })).toEqual({
      status: "known",
      tokens: 272_000,
      hasExplicitCap: false,
    })
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({}),
        model: limitModel({ context: 200_000, input: 190_000, output: 40_000 }),
        effectiveOutputTokens: 30_000,
      }),
    ).toEqual({ status: "known", tokens: 170_000, hasExplicitCap: false })
    expect(
      ContextBudget.capacity({
        config: Config.Info.parse({}),
        model: limitModel({ context: 0, input: 80_000, output: 8_000 }),
      }),
    ).toEqual({ status: "known", tokens: 80_000, hasExplicitCap: false })
    expect(
      ContextBudget.capacity({ config: Config.Info.parse({}), model: limitModel({ context: 0, output: 8_000 }) }),
    ).toEqual({
      status: "known",
      tokens: 256_000,
      hasExplicitCap: false,
    })
    expect(
      ContextBudget.capacity({ config: Config.Info.parse({}), model: limitModel({ context: 8_000, output: 8_000 }) }),
    ).toEqual({
      status: "known",
      tokens: 6_000,
      hasExplicitCap: false,
    })
    expect(ContextBudget.preserveRecent({ config: Config.Info.parse({}), model })).toBe(68_000)
    expect(
      ContextBudget.preserveRecent({
        config: Config.Info.parse({ compaction: { preserve_recent_tokens: 4_000 } }),
        model,
      }),
    ).toBe(4_000)
  })

  test.each(["before-source", "after-source", "at-source"] as const)(
    "preserves the initial anchor with a retained tail %s and repeated continuation compaction",
    async (placement) => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Stable incremental compaction anchor" })
          const initial = await user(session.id, "Original Task authority")
          await assistant(session.id, initial.id, "Earlier evidence ".repeat(1_000), true)
          let next: Message.User
          let tail: Message.Assistant | Message.User
          if (placement === "before-source") {
            tail = await assistant(session.id, initial.id, "Verified tool result", true)
            next = await user(session.id, "Incremental guidance")
          } else {
            next = await user(session.id, "Incremental guidance")
            tail = placement === "at-source" ? next : await assistant(session.id, next.id, "Verified tool result", true)
          }
          const summary = await assistant(session.id, next.id, "Verified prior work", false, true)
          await Session.publishCompactionCheckpoint({
            info: summary,
            part: {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: summary.id,
              type: "compaction",
              auto: true,
              anchor_id: initial.id,
              tail_start_id: tail.id,
            },
          })
          const projected = await Message.filterCompacted(MessageStore.stream(session.id))
          expect(SessionLoop.completedCompactionForSource(projected, next.id)?.info.id).toBe(summary.id)
          expect(projected.map((message) => message.info.id)).toEqual([
            initial.id,
            ...(placement === "after-source"
              ? [next.id, summary.id, tail.id]
              : [summary.id, ...(placement === "before-source" ? [tail.id, next.id] : [next.id])]),
          ])
          expect(projected[0]?.parts).toEqual(
            expect.arrayContaining([expect.objectContaining({ type: "text", text: "Original Task authority" })]),
          )
          const repeated = SessionCompaction.TestHooks.repeatedCompactionInput(projected, next.id)
          expect(repeated).toMatchObject({ anchor_id: initial.id })
          expect(repeated?.head[0]?.info.id).toBe(summary.id)
          Database.close()
          Database.Client()
          expect(
            (await Message.filterCompacted(MessageStore.stream(session.id))).map((message) => message.info.id),
          ).toEqual(projected.map((message) => message.info.id))
          await assistant(session.id, next.id, "New evidence after the persisted checkpoint", true)
          const updated = await Message.filterCompacted(MessageStore.stream(session.id))
          expect(SessionLoop.compactionMaterial(updated, SessionLoop.completedCompactionForSource(updated, next.id)!)).toBe("new")
        },
      })
    },
  )

  test("prices compaction system, tools and binary images in the same request envelope", () => {
    const request = {
      messages: [
        {
          role: "user" as const,
          content: [{ type: "image" as const, image: new Uint8Array(200_000), mediaType: "image/png" }],
        },
      ],
      system: ["summary instructions ".repeat(100)],
      tools: { reader: tool({ description: "Read the persisted result", inputSchema: z.object({ id: z.string() }) }) },
    }
    const estimate = RequestBudget.estimate(request)
    const capacity = ContextBudget.capacity({
      config: Config.Info.parse({}),
      model: limitModel({ context: 2_000, output: 500 }),
    })
    expect(estimate.mediaCounts).toEqual({ image: 1, pdf: 0, file: 0, audio: 0, video: 0 })
    expect(estimate.messagePayloadChars).toBeLessThan(500)
    expect(capacity).toEqual({ status: "known", tokens: 1_500, hasExplicitCap: false })
    expect(estimate.totalTokensEst).toBeGreaterThan(capacity.tokens)
    expect(estimate.totalTokensEst).toBe(
      estimate.systemTokensEst +
        estimate.toolSchemaTokensEst +
        estimate.messagePayloadTokensEst +
        estimate.mediaTokensEst,
    )
    expect(
      Message.fromError(new Message.ContextOverflowError({ message: "declared capacity exceeded" }), {
        providerID: target.providerID,
      }),
    ).toEqual({ name: "ContextOverflowError", data: { message: "declared capacity exceeded" } })
  })

  test.each(["short", "large", "zero budget"])("replays the priced tail after real compaction (%s)", async mode => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, target, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const keep = mode !== "zero budget"
        await Config.updateProjectPatch({ compaction: { tail_turns: 3, preserve_recent_tokens: keep ? 4_000 : 0 } })
        const session = await Session.create({ kind: "assistant", title: "Compaction closed-step tail" })
        const source = await user(session.id, "Keep the task contract")
        const oldOutput = "earlier tool evidence ".repeat(mode === "large" ? 25_000 : 100)
        const old = await assistant(session.id, source.id, "Earlier investigation.", true, false, oldOutput)
        const recent = await assistant(session.id, source.id, "Latest verified result and next action", true)
        using priced = spyOn(Message, "toModelMessages")
        const outcome = await SessionCompaction.process({
          sessionID: session.id, parentID: source.id, model: target, auto: false, abort: AbortSignal.timeout(60_000),
        })
        if (outcome.status !== "completed") throw outcome.error
        Database.close()
        const projected = await Message.filterCompacted(MessageStore.stream(session.id))
        const summary = await MessageStore.get({ sessionID: session.id, messageID: outcome.summaryMessageID })
        expect(projected.map(message => message.info.id)).toEqual([
          source.id, summary.info.id, ...(keep ? [recent.id] : []),
        ])
        const prompt = JSON.stringify(provider.promptRequests().at(-1)!.body)
        expect(prompt).toContain(old.id)
        if (keep) {
          expect(summary.parts.find(part => part.type === "compaction")).toMatchObject({
            anchor_id: source.id, tail_start_id: recent.id,
          })
          expect(priced.mock.calls.map(([batch]) => batch.map(msg => msg.info.id))).toEqual([[recent.id], [summary.info.id]])
          expect(projected.at(-1)?.parts.find(part => part.type === "text")).toMatchObject({
            text: "Latest verified result and next action",
          })
          expect(projected.at(-1)?.parts.find(part => part.type === "tool")).toMatchObject({
            state: { status: "completed", output: "Verified result" },
          })
        } else expect(prompt).toContain(recent.id)
        const fullHistory = await Session.messages({ sessionID: session.id })
        const projection = await Message.toModelMessages(fullHistory, await Provider.getModel(target.providerID, target.modelID))
        const result = projection.flatMap(message => message.role === "tool" ? message.content : [])[0]
        expect(result).toMatchObject({ type: "tool-result", output: { type: "text", value: oldOutput } })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test("bounded summary input keeps a compact large-result projection and attachment locator", async () => {
    const part = {
      id: "prt_large_result",
      messageID: "msg_result",
      sessionID: "ses_result",
      type: "tool",
      tool: "report",
      callID: "call_result",
      state: {
        status: "completed",
        input: {},
        title: "large result",
        metadata: {},
        output: `${"prefix ".repeat(10_000)}NEXT_OFFSET=87654${" tail".repeat(10_000)}`,
        time: { start: 1, end: 2 },
        attachments: [
          {
            id: "file_evidence",
            sessionID: "ses_result",
            messageID: "msg_result",
            type: "file",
            mime: "image/png",
            filename: "evidence.png",
            url: "opencorvus-attachment://project/evidence.png",
          },
        ],
      },
    } as Message.ToolPart
    const history = [
      { info: { id: "msg_result", parentID: "msg_request", role: "assistant", agent: "work", author: "work" }, parts: [part] },
    ] as Message.WithParts[]
    const rendered = SessionCompaction.TestHooks.createCompactionTranscript(history).render({
      system: [],
      promptText: "Summarize the result.",
      maxTokens: 2_000,
    })
    const transcript = JSON.stringify(rendered.messages)
    expect(transcript.length).toBeLessThan(5_000)
    expect(transcript).toContain("compaction_large_text")
    expect(transcript).toContain("opencorvus-attachment://project/evidence.png")
    expect(rendered.fits).toBe(true)
  })
})

async function user(sessionID: string, text: string) {
  const info = Message.User.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      role: "user",
      author: "user",
      time: { created: Date.now() },
      agent: "chat",
      model: target,
    }),
  )
  await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "text", text })
  return info
}

async function assistant(
  sessionID: string,
  parentID: string,
  text: string,
  step = false,
  summary = false,
  toolOutput = "Verified result",
  completed = true,
) {
  const info = Message.Assistant.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      role: "assistant",
      summary,
      author: summary ? "compaction" : "chat",
      parentID,
      agent: summary ? "compaction" : "chat",
      time: { created: Date.now() },
      finish: "stop",
      path: { cwd: Instance.directory, root: Instance.worktree },
      providerID: target.providerID,
      modelID: target.modelID,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    }),
  )
  if (step)
    await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "step-start" })
  if (step)
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID,
      messageID: info.id,
      type: "tool",
      tool: "read",
      callID: `call_${info.id}`,
      state: {
        status: "completed",
        input: { filePath: "result.txt" },
        output: toolOutput,
        title: "Read evidence",
        metadata: {},
        time: { start: Date.now(), end: Date.now() + 1 },
      },
    })
  await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "text", text })
  return Message.Assistant.parse(
    completed ? await Session.updateMessage({ ...info, time: { ...info.time, completed: Date.now() } }) : info,
  )
}

describe("real local streaming compaction transport", () => {
  test.each(["tool-result", "step-system"] as const)(
    "checks the final continuation envelope after %s growth",
    async (growth) => {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          const chunk = (delta: Record<string, unknown>, finish: string | null) =>
            `data: ${JSON.stringify({
              id: "chatcmpl-read-step",
              object: "chat.completion.chunk",
              created: 1,
              model: target.modelID,
              choices: [{ index: 0, delta, finish_reason: finish }],
            })}\n\n`
          return new Response(
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  { index: 0, id: "call_read", type: "function", function: { name: "Read", arguments: "{}" } },
                ],
              },
              null,
            ) +
              chunk({}, "tool_calls") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })
      try {
        await using project = await memoryProject()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            await Config.updateGlobalPatch({
              compaction: { max_context_tokens: 19_000 },
              provider: {
                [target.providerID]: {
                  name: "Local continuation transport",
                  npm: "@ai-sdk/openai-compatible",
                  api: `http://127.0.0.1:${server.port}/v1`,
                  models: {
                    [target.modelID]: {
                      name: "Checkpoint",
                      tool_call: true,
                      limit: { context: 1_000_000, output: 1_000 },
                    },
                  },
                },
              },
            })
            const session = await Session.create({ kind: "assistant", title: "Final continuation budget" })
            const source = await user(session.id, "Read the exact source result")
            const executed: string[] = []
            const stream = await LLM.stream({
              user: source,
              sessionID: session.id,
              model: await Provider.getModel(target.providerID, target.modelID),
              agentID: "chat",
              agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat")),
              runtimeSystemMode: "complete",
              system: ["Read the source before continuing."],
              messages: [{ role: "user", content: "Read the exact result." }],
              tools: {
                Read: tool({
                  inputSchema: z.object({}),
                  execute: async () => {
                    executed.push("Read")
                    return growth === "tool-result" ? "exact source evidence ".repeat(20_000) : "Exact source result"
                  },
                }),
              },
              prepareStep: ({ stepNumber }) =>
                stepNumber > 0 && growth === "step-system"
                  ? { instructions: [{ role: "system", content: "expanded step instructions ".repeat(20_000) }] }
                  : undefined,
              stopWhen: isStepCount(3),
              abort: AbortSignal.timeout(10_000),
            })
            const errors: unknown[] = []
            for await (const part of stream.stream) {
              if (part.type === "error") errors.push(Message.fromError(part.error, { providerID: target.providerID }))
            }
            expect(executed).toEqual(["Read"])
            expect(errors).toEqual([
              {
                name: "ContextOverflowError",
                data: { message: expect.stringContaining("capacity 19000") },
              },
            ])
          },
        })
      } finally {
        await server.stop(true)
      }
    },
    30_000,
  )

  test.each([
    { finish: "stop", text: "Verified implementation; next inspect the final result.", expected: "completed" },
    { finish: "stop", text: "The retained response follows this checkpoint.", expected: "retained" },
    { finish: "stop", text: "Prior work complete. The retained request follows.", expected: "retained_input" },
    { finish: "length", text: "Partial requirements before output was truncated", expected: "incomplete" },
    { finish: "content_filter", text: "Partial continuation", expected: "incomplete" },
    { finish: "stop", text: "Unhelpful repetition ".repeat(2_000), expected: "not_smaller" },
  ])(
    "publishes the $expected contract through HTTP stream, processor and durable control",
    async ({ finish, text, expected }) => {
      const requests: Record<string, unknown>[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = (await request.json()) as Record<string, unknown>
          requests.push(body)
          const chunk = (delta: Record<string, unknown>, reason: string | null) => ({
            id: "chatcmpl-compaction",
            object: "chat.completion.chunk",
            created: 1,
            model: target.modelID,
            choices: [{ index: 0, delta, finish_reason: reason }],
          })
          const encoder = new TextEncoder()
          return new Response(
            new ReadableStream({
              start(controller) {
                for (const item of [
                  chunk({ role: "assistant" }, null),
                  chunk({ content: text }, null),
                  chunk({}, finish),
                ])
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(item)}\n\n`))
                controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                controller.close()
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })
      try {
        await using project = await memoryProject()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            await Config.updateGlobalPatch({
              compaction: {
                tail_turns: expected === "retained" || expected === "retained_input" ? 2 : 0,
                max_context_tokens: 256_000,
              },
              provider: {
                [target.providerID]: {
                  name: "Local compaction transport",
                  npm: "@ai-sdk/openai-compatible",
                  api: `http://127.0.0.1:${server.port}/v1`,
                  models: {
                    [target.modelID]: {
                      name: "Checkpoint",
                      tool_call: true,
                      modalities: { input: ["text"], output: ["text"] },
                      limit: { context: 1_000_000, output: 16_000 },
                    },
                  },
                },
              },
            })
            const session = await Session.create({ kind: "assistant", title: `Compaction ${expected}` })
            const source = await user(session.id, "Preserve verified work and the pending visual check.")
            const stable = await assistant(session.id, source.id, "Existing valid checkpoint.", false, true)
            await Session.publishCompactionCheckpoint({
              info: { ...stable, summary: true },
              part: {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: stable.id,
                type: "compaction",
                auto: true,
                anchor_id: source.id,
              },
            })
            await assistant(session.id, source.id, "Verified execution evidence ".repeat(1_000))
            const next = await user(session.id, "Continue the same task after compaction.".repeat(expected === "not_smaller" ? 1_000 : 1))
            const retained: Message.Assistant[] = []
            if (expected === "completed") {
              const delivery = await assistant(session.id, next.id, "Reviewing the newly delivered file.", true, false, "Delivered", false)
              await Session.updateMessage({ ...delivery, finish: "tool-calls", time: { ...delivery.time, completed: Date.now() } })
              retained.push(delivery)
            }
            if (expected === "retained" || expected === "retained_input")
              retained.push(await assistant(session.id, next.id, "Read the source.", true))
            if (expected === "retained")
              retained.push(await assistant(session.id, next.id, "Verified the requested source.", true))
            const original = expected === "not_smaller" ? await Message.filterCompacted(MessageStore.stream(session.id)) : []
            const control = await SessionCompaction.create({ sessionID: session.id, source: next, auto: true })
            const publish = Session.publishCompactionCheckpoint
            const drafts: unknown[] = []
            using observed = spyOn(Session, "publishCompactionCheckpoint").mockImplementation(
              Object.assign(async (input: Parameters<typeof publish>[0]) => {
                const row = MessageStore.info({ sessionID: session.id, messageID: input.info.id })
                if (row.role === "assistant") drafts.push({ summary: row.summary, time: row.time.completed ?? "open" })
                return publish(input)
              }, publish),
            )
            const notify = Bus.publish
            using notifications = spyOn(Bus, "publish").mockImplementation((event, properties, options) => {
              if (event.type === SessionCompaction.Event.Compacted.type) throw new Error("observer offline")
              return notify(event, properties, options)
            })
            let outcome: unknown
            try {
              outcome = await SessionLoop.TestHooks.executeCompactionControl({
                control,
                sessionID: session.id,
                run: () =>
                  SessionCompaction.process({
                    sessionID: session.id,
                    parentID: next.id,
                    abort: AbortSignal.timeout(30_000),
                    auto: true,
                    model: target,
                  }),
              })
            } catch (error) {
              outcome = error
            }
            expect(requests).toHaveLength(1)
            expect(requests[0]).toMatchObject({
              stream: true,
              model: target.modelID,
            })
            const history = await Session.messages({ sessionID: session.id })
            const summary = history.find(
              (message) => message.info.role === "assistant" && message.info.parentID === next.id &&
                message.info.author === "compaction",
            )
            if (!summary || summary.info.role !== "assistant") throw new Error("Compaction assistant missing")
            if (expected === "retained_input") {
              expect(outcome).toBe("continue")
              const messages = requests[0]!.messages as Array<{ content: string }>
              const boundary = messages.map((message) => message.content).join("\n")
                .match(/<retained-input>([^<]+)<\/retained-input>/)
              expect(JSON.parse(boundary?.[1] ?? "null")).toEqual({ userMessageID: next.id })
              const projected = await Message.filterCompacted(MessageStore.stream(session.id))
              expect(projected.map((message) => message.info.id)).toEqual([
                source.id, summary.info.id, next.id, retained[0]!.id,
              ])
              expect(SessionControl.get(control.id)?.status).toBe("consumed")
            } else if (expected === "retained") {
              expect(outcome).toBe("continue")
              const messages = requests[0]!.messages as Array<{ content: string }>
              const boundary = messages.map((message) => message.content).join("\n")
                .match(/<retained-reply>([^<]+)<\/retained-reply>/)
              expect(JSON.parse(boundary?.[1] ?? "null")).toEqual({
                userMessageID: next.id,
                firstMessageID: retained[0]!.id,
                lastMessageID: retained[1]!.id,
                lastFinish: "stop",
                tools: { completed: 2, error: 0, pending: 0 },
              })
              const projected = await Message.filterCompacted(MessageStore.stream(session.id))
              expect(projected.map((message) => message.info.id)).toEqual([
                source.id, next.id, summary.info.id, retained[0]!.id, retained[1]!.id,
              ])
              expect(SessionControl.get(control.id)?.status).toBe("consumed")
            } else if (expected === "completed") {
              expect(outcome).toBe("continue")
              const messages = requests[0]!.messages as Array<{ content: string }>
              const transcript = messages.map((message) => message.content).join("\n")
              expect(transcript).toContain("Current Session MEMORY.MD:\nExisting valid checkpoint.")
              const covered = transcript.match(/<covered-request>([^<]+)<\/covered-request>/)
              expect(JSON.parse(covered?.[1] ?? "null")).toEqual({
                userMessageID: next.id,
                lastMessageID: retained[0]!.id,
                lastFinish: "tool-calls",
              })
              const replies = [...transcript.matchAll(/<message id="([^"]+)"[^>]+ parent_id="([^"]+)"/g)]
              expect(replies.map(([, id, parent]) => [id, parent])).toContainEqual([retained[0]!.id, next.id])
              expect(drafts).toEqual([{ summary: false, time: "open" }])
              expect(summary.info).toMatchObject({ finish: "stop", summary: true, time: { completed: expect.any(Number) } })
              expect(latestActiveCompactionCheckpoint(history)?.info.id).toBe(summary.info.id)
              const incomplete = history.map(row => row.info.id === summary.info.id
                ? { ...row, parts: row.parts.filter(part => part.type !== "compaction") } : row)
              expect(latestActiveCompactionCheckpoint(incomplete)?.info.id).toBe(stable.id)
              expect(analyzeMessages(session.id, incomplete).compactionCount).toBe(1)
              expect(analyzeMessages(session.id, history).compactionCount).toBe(2)
              expect(SessionControl.get(control.id)?.status).toBe("consumed")
              const checker = Bun.spawn(
                [process.execPath, path.resolve(import.meta.dir, "../script/replay-compaction-errors-validator.ts")],
                {
                  cwd: path.resolve(import.meta.dir, ".."),
                  env: {
                    ...process.env,
                    OPENCORVUS_DB: Database.Path(),
                    SESSION_ID: session.id,
                    COMPACTION_MESSAGE_ID: summary.info.id,
                  },
                  stdout: "pipe",
                  stderr: "pipe",
                },
              )
              const [exitCode, stdout, stderr] = await Promise.all([
                checker.exited,
                new Response(checker.stdout).text(),
                new Response(checker.stderr).text(),
              ])
              expect(exitCode, stderr).toBe(0)
              expect(JSON.parse(stdout)).toMatchObject({
                status: "valid_checkpoint",
                summaryID: summary.info.id,
                finish: "stop",
              })
              expect(await SessionMemory.read(session.id)).toMatchObject({
                sourceMessageID: summary.info.id,
                content: text,
              })
              const projected = await Message.filterCompacted(MessageStore.stream(session.id))
              expect(projected.map((message) => message.info.id)).toEqual([source.id, next.id, summary.info.id])
              expect(
                await Message.toModelMessages(projected, await Provider.getModel(target.providerID, target.modelID)),
              ).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({ role: "assistant", content: [{ type: "text", text }] }),
                ]),
              )
              const resumedModel = await Provider.getModel(target.providerID, target.modelID)
              const stream = await LLM.stream({
                user: next,
                sessionID: session.id,
                model: resumedModel,
                agentID: "chat",
                agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat")),
                system: [],
                messages: await Message.toModelMessages(projected, resumedModel),
                tools: {},
                abort: AbortSignal.timeout(10_000),
              })
              for await (const _part of stream.stream) {
                /* Consume the real continuation response. */
              }
              expect(requests).toHaveLength(2)
              expect(requests[1]?.messages).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({ role: "assistant", content: text }),
                  expect.objectContaining({ role: "user", content: "Continue the same task after compaction." }),
                ]),
              )
              await assistant(session.id, next.id, "New verified evidence ".repeat(1_000))
              const repeatedControl = await SessionCompaction.create({
                sessionID: session.id,
                source: next,
                auto: true,
              })
              const repeatedOutcome = await SessionLoop.TestHooks.executeCompactionControl({
                control: repeatedControl,
                sessionID: session.id,
                run: async () =>
                  SessionCompaction.process({
                    sessionID: session.id,
                    parentID: next.id,
                    abort: AbortSignal.timeout(30_000),
                    auto: true,
                    model: target,
                  }),
              })
              expect(repeatedOutcome).toBe("continue")
              expect(SessionControl.get(repeatedControl.id)?.status).toBe("consumed")
              const repeatedHistory = await Message.filterCompacted(MessageStore.stream(session.id))
              const repeatedSummary = repeatedHistory.find(
                (message) => message.info.role === "assistant" && message.info.summary,
              )
              expect(repeatedSummary?.parts.find((part) => part.type === "compaction")).toMatchObject({
                anchor_id: source.id,
              })
              expect(repeatedHistory.map((message) => message.info.id)).toEqual([
                source.id,
                next.id,
                repeatedSummary!.info.id,
              ])
              expect(requests).toHaveLength(3)
            } else {
              if (expected === "not_smaller") {
                Database.close()
                const model = await Provider.getModel(target.providerID, target.modelID)
                const sourceTokens = RequestBudget.estimate({
                  messages: await Message.toModelMessages(original.slice(1), model),
                }).totalTokensEst
                const summaryTokens = RequestBudget.estimate({
                  messages: [
                    ...(await Message.toModelMessages([original.at(-1)!], model)),
                    { role: "assistant", content: [{ type: "text", text }] },
                  ],
                }).totalTokensEst
                const replay = await Message.filterCompacted(MessageStore.stream(session.id))
                expect(replay.map(row => row.info.id)).toEqual([...original.map(row => row.info.id), summary.info.id])
                expect(summaryTokens).toBeGreaterThan(sourceTokens)
                expect(outcome).toBe("continue")
                expect(summary.info).toMatchObject({
                  summary: false,
                  finish: "stop",
                })
                expect(summary.info.error).toBeUndefined()
                expect(SessionControl.get(control.id)).toMatchObject({
                  status: "consumed",
                  payload: {
                    outcome: "not_smaller",
                    source_tokens: sourceTokens,
                    summary_tokens: summaryTokens,
                    result_summary_message_id: summary.info.id,
                  },
                })
                expect(await SessionMemory.read(session.id)).toMatchObject({
                  sourceMessageID: stable.id,
                  content: "Existing valid checkpoint.",
                })
              } else {
                expect(outcome).toMatchObject({
                  name: "CompactionSummaryInvalidError",
                  cause: { name: "CompactionSummaryInvalidError", data: { reason: expected } },
                })
                expect(summary.info).toMatchObject({
                  summary: false,
                  finish: "error",
                  error: { name: "CompactionSummaryInvalidError", data: { reason: expected } },
                })
                expect(SessionControl.get(control.id)?.status).toBe("failed")
                expect(await SessionMemory.read(session.id)).toMatchObject({
                  sourceMessageID: stable.id,
                  content: "Existing valid checkpoint.",
                })
              }
            }
          },
        })
      } finally {
        await server.stop(true)
      }
    },
    60_000,
  )
})

test("a replacement compaction lease publishes and consumes its own checkpoint after a stale writer", async () => {
  await using project = await memoryProject("checkpoint-fence")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Checkpoint attempt lease" })
    const source = await user(session.id, "Keep the exact checkpoint")
    const summary = await assistant(session.id, source.id, "Verified prior work", false, true)
    const control = SessionControl.create({
      sessionID: session.id, kind: "compaction_request", payload: { source_user_message_id: source.id },
    })
    const acquire = (ownerOccurrenceID: string) => {
      const target = { target: "session_control" as const, targetID: control.id, ownerOccurrenceID }
      const result = acquireControlLease({ ...target, now: Date.now(), leaseMilliseconds: 120_000 })
      expect(result.acquired).toBe(true)
      return { ...target, leaseID: result.lease.id }
    }
    const first = acquire("initial")
    expect(releaseControlLease({ ...first, now: Date.now() })).toBe(true)
    const signal = SessionPromptState.start(session.id, session.directory)!
    const next = acquire(SessionPromptState.generationForOwner(session.id, signal)!)
    const publish = (controlAttempt: Session.CompactionControlAttempt) => Session.publishCompactionCheckpoint({
      controlAttempt, info: summary,
      part: {
        id: Identifier.ascending("part"), sessionID: session.id, messageID: summary.id,
        type: "compaction", auto: true, anchor_id: source.id,
      },
    })
    const draft = { ...summary, id: Identifier.ascending("message"), time: { created: Date.now() }, summary: false }
    expect(() => writeCompactionPreparation(draft, first)).toThrow(ControlLeaseFenceLostError)
    expect(() => writeCompactionPreparation({ ...draft, finish: "error", time: { ...draft.time, completed: Date.now() } }, first))
      .toThrow(ControlLeaseFenceLostError)
    expect(() => writeCompactionPreparation({ ...draft, parentID: Identifier.ascending("message") }, next))
      .toThrow(ControlLeaseFenceLostError)
    await expect(publish(first)).rejects.toBeInstanceOf(ControlLeaseFenceLostError)
    expect(await publish(next)).toMatchObject({ info: { id: summary.id }, part: { type: "compaction", messageID: summary.id } })
    expect(SessionControl.consume({
      id: control.id, sessionID: session.id, lease: next,
      payload: { ...control.payload, result_summary_message_id: summary.id },
    })).toMatchObject({ status: "consumed", payload: { result_summary_message_id: summary.id } })
    await SessionPromptState.finish(session.id, signal, session.directory)
    const checkpoint = await MessageStore.get({ sessionID: session.id, messageID: summary.id })
    for (const part of checkpoint.parts) {
      await expect(Session.removePart({ sessionID: session.id, messageID: summary.id, partID: part.id }))
        .rejects.toMatchObject({ code: "immutable_part" })
    }
    await expect(Session.removeMessage({ sessionID: session.id, messageID: summary.id }))
      .rejects.toMatchObject({ code: "immutable_message" })
    await expect(Session.updatePart({
      sessionID: session.id, messageID: source.id, id: Identifier.ascending("part"), type: "compaction", auto: false,
    })).rejects.toMatchObject({ code: "immutable_part" })
    expect(await MessageStore.get({ sessionID: session.id, messageID: summary.id })).toEqual(checkpoint)
  } })
})
