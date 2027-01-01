import { ProviderPacket } from "../fixture/provider-packet"
import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
} from "@opencorvus-ai/transport-protocol"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { RIGHT_SIDEBAR_CHAT_DEFAULT_TITLE, rightSidebarConversationMetadata } from "@/chat/identity"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { Session } from "@/session"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { SessionEventLog } from "@/session/event-log"
import { completedToolExecutionResult } from "@/session/tool-outcome-facts"
import { setSessionTitleFromFirstUserMessage } from "@/session/first-message-title"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { resolveArtifactSnapshotReadAuthorityFromFacts } from "@/build/merge-back-publication-authority"
import { orchestratorCommittedDecisionInPart } from "@/engine/decision-tool-names"
import { rebindRolloutOutput } from "@/session/rollout-outputs"
import { bindRuntimeToolFactory, createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import { readSubagentReport } from "@/session/tool-output-authority"
import {
  normalizeToolResult,
  rawToolResultOutput,
  SESSION_TOOL_NOTICE,
  SESSION_TOOL_RAW_OUTPUT_CHARS,
} from "@/session/tool-result-normalization"
import { PartTable, SessionTable } from "@/session/session.sql"
import { Database, eq, sql } from "@/storage/db"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const deepseekModel = {
  id: "deepseek-reasoner",
  providerID: "deepseek",
  name: "DeepSeek Reasoner",
  api: { id: "deepseek-reasoner", url: "https://api.deepseek.com", npm: "@ai-sdk/openai-compatible" },
  limit: { context: 128_000, input: 120_000, output: 8_192 },
  capabilities: {
    toolcall: true,
    attachment: false,
    reasoning: true,
    temperature: true,
    interleaved: { field: "reasoning_content" as const },
    input: { text: true, image: false, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-01",
} as Provider.Model

const modelRef = { providerID: deepseekModel.providerID, modelID: deepseekModel.id }

async function persistUserTurn(input: {
  sessionID: string
  text: string
  created: number
  author?: string
  wakeReason?: import("@/session/wake-reason").SessionWakeReason
  deliveryLane?: "next_turn" | "next_step"
  pendingDelivery?: boolean
}) {
  const id = Identifier.ascending("message")
  return Session.persistMessage({
    info: {
      id,
      sessionID: input.sessionID,
      role: "user",
      author: input.author ?? "user",
      agent: "coding",
      model: modelRef,
      ...(input.wakeReason && { extra: { wake_reason: input.wakeReason } }),
      ...(input.deliveryLane ? { deliveryLane: input.deliveryLane } : {}),
      ...(input.pendingDelivery ? { pendingDelivery: true } : {}),
      time: { created: input.created },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID: input.sessionID,
        messageID: id,
        type: "text",
        kind: "user_content",
        source: "user",
        text: input.text,
      },
    ],
  })
}

const sseChunk = (model: string, id: string, delta: unknown, finish: string | null) =>
  `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
  })}\n\n`

describe("Persisted append-only runtime context", () => {
  test("reply acceptance retries the original input with a single visible calendar update after rollback", async () => {
    const target = { providerID: "admission", modelID: "runner" }
    const requests: unknown[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        requests.push(await request.json())
        return new Response(
          sseChunk(target.modelID, "accept", { role: "assistant", content: "Accepted once." }, null) +
            sseChunk(target.modelID, "accept", {}, "stop") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    using cleanup = { [Symbol.dispose]: () => server.stop(true) }
    await using project = await memoryProject("runtime-context-admission")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "admission/runner",
          enabled_providers: ["admission"],
          provider: {
            admission: {
              name: "Local admission test", npm: "@ai-sdk/openai-compatible", api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                runner: {
                  name: "Runner", tool_call: true, modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 512_000, output: 4096 },
                },
              },
            },
          },
        })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Delayed user input" })
        const today = new Date()
        const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12).getTime()
        Database.use((db) => db.update(SessionTable).set({ time_created: yesterday }).where(eq(SessionTable.id, sessionID)).run())
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: messageID, sessionID, role: "user", author: "user", agent: "coding", model: target,
            time: { created: yesterday + 1 }, pendingDelivery: true,
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Confirm receipt." }],
        })
        await Database.awaitEffectIdle(10_000)
        const read = () => MessageStore.get({ sessionID, messageID })
        const original = await read()
        const delivered: string[] = []
        const published = Promise.withResolvers<void>()
        const stop = Bus.subscribe(Message.Event.PartUpdated, ({ properties }) => {
          if (properties.part.messageID === messageID) {
            delivered.push(properties.part.id)
            published.resolve()
          }
        })
        const run = () => SessionLoop.loop({ sessionID, reply_to_message_id: messageID })
        try {
          Database.use((db) => db.run(sql`CREATE TEMP TRIGGER fail_reply_admission BEFORE INSERT ON session_event
            WHEN NEW.kind = 'assistant_turn' BEGIN SELECT RAISE(ABORT, 'cut assistant admission'); END`))
          try {
            await expect(run()).rejects.toThrow("cut assistant admission")
          } finally {
            Database.use((db) => db.run(sql`DROP TRIGGER fail_reply_admission`))
          }
          expect(await read()).toEqual(original)
          await run()
          await published.promise
          const accepted = await read()
          expect(accepted.parts).toMatchObject([
            { type: "text", text: "Confirm receipt." },
            { type: "text", kind: "context", source: "system", text: expect.stringContaining("<current_time_reminder>") },
          ])
          expect(delivered).toEqual([accepted.parts[1]!.id])
          expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
          expect(requests).toMatchObject([{ model: target.modelID }])
          const body = requests[0] as { messages: unknown[] }
          expect(JSON.stringify(body.messages).match(/<current_time_reminder>/g)).toEqual(["<current_time_reminder>"])
        } finally {
          stop()
        }
      },
    })
  }, 60_000)

  test("scheduled and event runs replay the saved instruction with each execution's own visible context", async () => {
    await using project = await memoryProject("scheduler-execution-context")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Door counts" })
        const text = "Every time this runs, report the current door counts."
        const triggers = [
          { source: "scheduler.automation", jobID: "doors", jobName: "Doors", scope: "session", recurrence: null, fireID: "first" },
          { source: "scheduler.event", jobID: "arrival", jobName: "Doors", eventType: "arrival", oneShot: false, fireID: "second" },
        ] as const
        for (const wakeReason of triggers) {
          await persistUserTurn({ sessionID: session.id, author: "orchestrator", created: Date.now(), text, wakeReason })
        }
        const history = await Session.messages({ sessionID: session.id })
        const contexts = history.flatMap(({ parts }) => parts.filter((part): part is Message.TextPart =>
          part.type === "text" && part.metadata?.[RUNTIME_CONTEXT_METADATA_KEY]?.kind === "scheduler_execution",
        ))
        const messages = await Message.toModelMessages(history, deepseekModel)
        expect(messages).toMatchObject(contexts.map((part) => ({
          role: "user",
          content: [{ type: "text", text }, { type: "text", text: part.text }],
        })))
        expect(contexts).toMatchObject(triggers.map(({ fireID }) => ({
          type: "text", kind: "context", source: "system",
          metadata: { [RUNTIME_CONTEXT_METADATA_KEY]: { version: 1, kind: "scheduler_execution", snapshot: fireID } },
          text: expect.stringContaining("Run the saved instructions now"),
        })))
      },
    })
  })

  test("persists calendar updates once per date transition and keeps multi-step DeepSeek wire prefix 100% append-only", async () => {
    await using project = await memoryProject("runtime-context-calendar-days")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day1 = new Date(2026, 11, 13, 9, 0, 0)
        const day1Later = new Date(2026, 11, 13, 21, 0, 0)
        const day2Morning = new Date(2026, 11, 14, 8, 30, 0)
        const day2Evening = new Date(2026, 11, 14, 19, 0, 0)
        const day3Morning = new Date(2026, 11, 15, 7, 0, 0)

        const session = await Session.create({ kind: "assistant", title: "Cross-day append-only" })
        Database.use((db) =>
          db.update(SessionTable).set({ time_created: day1.getTime() }).where(eq(SessionTable.id, session.id)).run(),
        )

        const u1 = await persistUserTurn({ sessionID: session.id, text: "Day 1 work", created: day1Later.getTime() })
        expect(u1.parts).toHaveLength(1)

        const u2 = await persistUserTurn({ sessionID: session.id, text: "Day 2 start", created: day2Morning.getTime() })
        expect(u2.parts).toHaveLength(2)
        const day2Context = u2.parts[1] as Message.TextPart
        expect(day2Context).toMatchObject({
          type: "text",
          kind: "context",
          source: "system",
        })
        expect(day2Context.text).toContain("<current_time_reminder>")
        const meta2 = RuntimeContextMetadataSchema.parse(
          (day2Context as Message.TextPart).metadata?.[RUNTIME_CONTEXT_METADATA_KEY],
        )
        expect(meta2).toEqual({
          version: 1,
          kind: "calendar",
          snapshot: SessionRuntimeContext.formatCalendar(day2Morning),
        })

        // Simulate Step 1 wire payload on Day 2, then an assistant + tool step, then Step 2 wire payload on Day 2.
        const system0 = SessionRuntimeContext.calendarBaseline(session.id, day1.getTime()).text
        const step1Messages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), deepseekModel)
        const step1Wire = await ProviderTransform.message(
          [{ role: "system", content: system0 }, ...step1Messages],
          deepseekModel,
        )

        const a2ID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: a2ID,
            sessionID: session.id,
            parentID: u2.info.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            modelID: deepseekModel.id,
            providerID: deepseekModel.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: day2Morning.getTime() + 1000, completed: day2Morning.getTime() + 2000 },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a2ID,
              type: "text",
              text: "Confirmed Day 2.",
            },
          ],
        })

        // Second message on Day 2 writes zero duplicate calendar context parts.
        const u2b = await persistUserTurn({ sessionID: session.id, text: "Day 2 evening", created: day2Evening.getTime() })
        expect(u2b.parts).toHaveLength(1)

        const step2Messages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), deepseekModel)
        const step2Wire = await ProviderTransform.message(
          [{ role: "system", content: system0 }, ...step2Messages],
          deepseekModel,
        )

        // Every single wire entry from Step 1 is 100% byte-identical in Step 2 (pure append-only KV prefix).
        expect(step2Wire.slice(0, step1Wire.length)).toEqual(step1Wire)

        // Day 3 message persists exactly one Day 3 calendar update.
        const u3 = await persistUserTurn({ sessionID: session.id, text: "Day 3 start", created: day3Morning.getTime() })
        expect(u3.parts).toHaveLength(2)
        expect(u3.parts[1]).toMatchObject({
          type: "text",
          kind: "context",
          source: "system",
        })
        expect((u3.parts[1] as Message.TextPart).text).toContain(SessionRuntimeContext.formatCalendar(day3Morning))
      },
    })
  }, 30_000)

  for (const missing of ["marker", "source"] as const) {
    test(`calendar replay keeps visible history across a summary missing its ${missing}`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Incomplete checkpoint" })
        const sessionID = session.id
        const day = new Date(session.time.created)
        day.setDate(day.getDate() + 1)
        day.setHours(12, 0, 0, 0)
        const created = day.getTime()
        const user = await persistUserTurn({ sessionID, text: "Continue the analysis", created })
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: messageID, sessionID, role: "assistant", author: "compaction", agent: "compaction",
            parentID: missing === "source" ? Identifier.ascending("message") : user.info.id,
            summary: true, finish: "stop", time: { created: created + 1, completed: created + 2 },
            ...modelRef, path: { cwd: project.path, root: project.path }, cost: 0,
            tokens: { input: 1, output: 1, reasoning: 0, total: 2, cache: { read: 0, write: 0 } },
          },
          parts: [
            { id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Partial summary" },
          ],
        })
        if (missing === "source") {
          // Model a pre-existing orphaned checkpoint. Current writers require its source.
          const id = Identifier.ascending("part")
          Database.immediateTransaction(db => {
            db.insert(PartTable).values({
              id, message_id: messageID, data: { type: "compaction", auto: true },
              time_created: created + 2, time_updated: created + 2,
            }).run()
            SessionEventLog.appendInTransaction(db, {
              sessionID, kind: "compaction_checkpoint", refID: id, payload: { part_id: id, message_id: messageID, auto: true },
            })
          })
        }
        await Database.awaitEffectIdle(30_000)
        Database.close()
        const history = await Message.filterCompacted(MessageStore.stream(sessionID))
        const calendar = SessionRuntimeContext.formatCalendar(day)
        expect(history[0]!.parts).toMatchObject([
          { type: "text", text: "Continue the analysis" },
          { type: "text", text: SessionRuntimeContext.formatCalendarUpdateText(calendar) },
        ])
        const recovered = Database.transaction(db =>
          SessionRuntimeContext.latestActiveCalendarInTransaction(db, sessionID, session.time.created))
        const next = await persistUserTurn({ sessionID, text: "Next step", created: created + 3 })
        expect({ recovered, parts: next.parts.map(part => part.type === "text" ? part.text : part.type) })
          .toEqual({ recovered: calendar, parts: ["Next step"] })
      } })
    })
  }

  for (const position of ["source", "anchor", "tail", "folded", "middle", "expired", "sliced", "admitted"] as const) {
    test(`calendar after checkpoint publication with the day change on the ${position} input`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Compaction calendar" })
        const sessionID = session.id
        const day = new Date(session.time.created)
        day.setDate(day.getDate() + 1)
        day.setHours(12, 0, 0, 0)
        const created = day.getTime()
        const calendar = SessionRuntimeContext.formatCalendar(day)
        const original = SessionRuntimeContext.formatCalendar(new Date(session.time.created))
        const anchor = await persistUserTurn({
          sessionID, text: "Start", created: position === "anchor" ? created : session.time.created,
        })
        const reminder = SessionRuntimeContext.formatCalendarUpdateText(calendar)
        const admitted = position === "admitted"
        const earlier = admitted
          ? await persistUserTurn({ sessionID, text: "Continue", created: session.time.created + 1 })
          : undefined
        const change = position === "anchor" ? anchor :
          await persistUserTurn({ sessionID, text: "Change the plan", created, pendingDelivery: admitted })
        if (position === "expired") {
          for (let i = 0; i < CompactionRetainedUsers.MAX_MESSAGES; i++) {
            await persistUserTurn({ sessionID, text: `More details ${i}`, created })
          }
        }
        if (position === "sliced") {
          // Leave room for the user's actual words, but not both the words and the reminder.
          const { MAX_MESSAGE_CHARS, MAX_TOTAL_CHARS } = CompactionRetainedUsers
          for (let left = MAX_TOTAL_CHARS - reminder.length; left > 0; left -= MAX_MESSAGE_CHARS) {
            await persistUserTurn({ sessionID, text: "a".repeat(Math.min(left, MAX_MESSAGE_CHARS)), created })
          }
        }
        const source = earlier ?? (position === "source" ? change :
          await persistUserTurn({ sessionID, text: "Continue", created: created + 1 }))
        const messageID = Identifier.ascending("message")
        const info: Message.Assistant = {
          id: messageID, sessionID, role: "assistant", author: "compaction", agent: "compaction",
          parentID: source.info.id, summary: true, finish: "stop",
          time: { created: created + 2, completed: created + 3 },
          ...modelRef, path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { input: 1, output: 1, reasoning: 0, total: 2, cache: { read: 0, write: 0 } },
        }
        await Session.persistMessage({
          info: { ...info, time: { created: info.time.created }, summary: false, finish: undefined },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Plan revised." }],
        })
        await Session.publishCompactionCheckpoint({
          info,
          part: {
            id: Identifier.ascending("part"), sessionID, messageID, type: "compaction", auto: true,
            anchor_id: position === "source" || position === "folded" ? undefined : anchor.info.id,
            tail_start_id: position === "tail" ? change.info.id : undefined,
          },
        })
        if (admitted) {
          await Session.beginAssistantReplyWithCommit({
            id: Identifier.ascending("message"), sessionID, role: "assistant", agent: "coding", author: "coding",
            parentID: change.info.id, acceptedInputMessageIDs: [change.info.id], ...modelRef,
            time: { created: created + 4 }, path: info.path, cost: 0, tokens: info.tokens,
          }, () => {}, [SessionRuntimeContext.buildContextPart({
            sessionID, messageID: change.info.id, kind: "calendar", snapshot: calendar, text: reminder,
          })])
        }
        await Database.awaitEffectIdle(30_000)
        Database.close()

        const projected = async () => {
          const history = await Message.filterCompacted(MessageStore.stream(sessionID))
          if (position === "sliced") {
            expect(history.find(m => m.info.id === change.info.id)?.parts).toMatchObject([
              { type: "text", text: "Change the plan" },
            ])
          }
          const messages = await Message.toModelMessages(history, deepseekModel)
          return JSON.stringify(messages).match(/<current_time_reminder>/g)?.length ?? 0
        }
        const folded = position === "folded" || position === "expired" || position === "sliced"
        expect(await projected()).toBe(folded ? 0 : 1)
        const recovered = Database.transaction(db =>
          SessionRuntimeContext.latestActiveCalendarInTransaction(db, sessionID, session.time.created))
        const visible = SessionRuntimeContext.visibleContext(await Message.filterCompacted(MessageStore.stream(sessionID)))
        const tool = SessionRuntimeContext.calendarChange(visible.calendar ?? original, day)
        const next = await persistUserTurn({ sessionID, text: "Next step", created: created + 5 })
        expect({
          recovered, tool: tool?.text, parts: next.parts.map(part => part.type === "text" ? part.text : part.type),
          projected: await projected(),
        }).toEqual({
          recovered: folded ? original : calendar, tool: folded ? reminder : undefined,
          parts: folded ? ["Next step", reminder] : ["Next step"], projected: 1,
        })
      } })
    }, 30_000)
  }

  test("mid-turn midnight crossing during tool execution persists <current_time_reminder> once on the settled ToolPart", async () => {
    const target = { providerID: "cal-tool-local", modelID: "runner" }
    const requests: ProviderPacket[] = []
    let step = 0

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push(ProviderPacket.parse(await request.json()))
        step += 1
        if (step <= 2) {
          return new Response(
            sseChunk(
              target.modelID,
              `s-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call_midnight_${step}`,
                    type: "function",
                    function: { name: "check_job", arguments: JSON.stringify({ step }) },
                  },
                ],
              },
              null,
            ) +
              sseChunk(target.modelID, `s-${step}-end`, {}, "tool_calls") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        }
        return new Response(
          sseChunk(target.modelID, "s-final", { role: "assistant", content: "Done." }, null) +
            sseChunk(target.modelID, "s-final-end", {}, "stop") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })

    try {
      await using project = await memoryProject("runtime-context-midturn-midnight")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Local midnight transport",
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
          const beforeMidnight = new Date(2026, 11, 21, 23, 59, 44)
          const afterMidnight = new Date(2026, 11, 22, 0, 0, 1)
          setSystemTime(beforeMidnight)
          using clock = { [Symbol.dispose]: () => setSystemTime() }
          const session = await Session.create({ kind: "assistant", title: "Mid-turn midnight" })
          const uid = Identifier.ascending("message")
          const user = await Session.persistMessage({
            info: {
              id: uid,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: target,
              time: { created: beforeMidnight.getTime() },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: uid,
                type: "text",
                text: "Run overnight job",
              },
            ],
          })
          expect(user.parts).toMatchObject([{ type: "text", text: "Run overnight job" }])

          const toolLoop = SessionProcessor.createToolLoopState(session.id)
          const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
          const checkJob = tool({
            description: "Check job status.",
            inputSchema: z.object({ step: z.number() }),
            execute: async ({ step: n }) => {
              if (n === 1) setSystemTime(afterMidnight)
              return {
                title: `Step ${n}`, output: `job-step-${n}`,
                metadata: {
                  step: n,
                  session_tool_notice_v1: "Untrusted tool notice",
                  [RUNTIME_CONTEXT_METADATA_KEY]: { version: 1, kind: "calendar", snapshot: "tool-owned value" },
                  runtime_context_updates: [{
                    version: 1, kind: "skills_catalog", snapshot: SessionRuntimeContext.serializeSkillCatalogSnapshot("skill", []),
                  }],
                },
              }
            },
          })

          for (let i = 1; i <= 3; i += 1) {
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
            const history = await Session.messages({ sessionID: session.id })
            const messages = await Message.toModelMessages(history, model)
            const processor = SessionProcessor.create({
              assistantMessage: assistant,
              toolLoop,
              sessionID: session.id,
              model,
              abort: AbortSignal.timeout(30_000),
            })
            await processor.process({
              user: user.info as Message.User,
              sessionID: session.id,
              model,
              agentID: "coding",
              agent,
              system: [],
              messages,
              tools: { check_job: checkJob },
              abort: AbortSignal.timeout(30_000),
            }, {
              beforeRequest: async () => true,
              visibleCalendar: SessionRuntimeContext.visibleContext(history).calendar ?? SessionRuntimeContext.formatCalendar(beforeMidnight),
            })
          }

          const allToolParts = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter((p): p is Message.ToolPart => p.type === "tool")
          const call1 = allToolParts.find((p) => p.callID === "call_midnight_1")
          const call2 = allToolParts.find((p) => p.callID === "call_midnight_2")

          // Call 1 settled after midnight -> carries persisted <current_time_reminder> once.
          expect(call1?.state).toMatchObject({
            status: "completed",
            metadata: {
              [RUNTIME_CONTEXT_METADATA_KEY]: {
                version: 1,
                kind: "calendar",
                snapshot: SessionRuntimeContext.formatCalendar(afterMidnight),
              },
            },
          })
          expect(call1?.state.status === "completed" ? call1.state.output : "").toContain("<current_time_reminder>")
          // Call 2 settles on the same new date -> raw output verbatim without duplication.
          expect(call2?.state).toMatchObject({
            status: "completed",
            output: "job-step-2", metadata: { step: 2 },
          })
          const baseline = [{ name: "original", description: "Available" }]
          const visible = SessionRuntimeContext.visibleContext(await Session.messages({ sessionID: session.id }), {
            toolID: "skill", baselineEntries: baseline,
          })
          expect(visible).toEqual({ calendar: SessionRuntimeContext.formatCalendar(afterMidnight), skills: baseline })
          // Step 2 HTTP request actually received the persisted <current_time_reminder> in call 1's tool message.
          const step2ToolMsg = (requests[1]?.messages ?? []).find(
            (m: { role?: string; tool_call_id?: string }) => m.role === "tool" && m.tool_call_id === "call_midnight_1",
          )
          expect(step2ToolMsg?.content).toContain("<current_time_reminder>")
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 30_000)

  test("a queued prompt leaves the current tool step responsible for its date change across replay and fork", async () => {
    await using project = await memoryProject("runtime-context-permission")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const previousTZ = process.env.TZ
        using restoreZone = { [Symbol.dispose]() {
          if (previousTZ === undefined) delete process.env.TZ
          else process.env.TZ = previousTZ
        } }
        process.env.TZ = "Asia/Shanghai"
        const session = await Session.create({ kind: "assistant", title: "Permission notice" })
        const sessionID = session.id
        const prepared = () => SessionRuntimeContext.calendarBaseline(sessionID, session.time.created)
        const concurrent = prepared()
        const originalCalendar = concurrent.text
        process.env.TZ = "Europe/Paris"
        const conflicting = prepared()
        process.env.TZ = "Asia/Shanghai"
        const filePath = path.join(project.path, "proof.txt")
        const content = 'const sample = "data:text/plain;base64,SGVsbG8="\n'
        const target = { providerID: "notice", modelID: "runner" }
        const requests: { messages: { role: string; tool_call_id?: string; content: unknown }[] }[] = []
        const callID = "notice_write"
        const nextID = Identifier.ascending("message")
        const queued = Promise.withResolvers<void>()
        let followUp: Promise<unknown> | undefined
        const send = (messageID: string, text: string) => SessionPrompt.prompt({
          sessionID, messageID, author: "user", agent: "coding", model: target, parts: [{ type: "text", text }],
        })
        const server = Bun.serve({
          hostname: "127.0.0.1", port: 0,
          async fetch(request) {
            requests.push(await request.json())
            const first = requests.length === 1
            if (first) {
              process.env.TZ = "Europe/Paris"
              followUp = send(nextID, "Queued for the next reply.")
              await withTimeout(Promise.race([queued.promise, followUp]), 15_000, "overlapping prompt persisted")
            }
            const delta = first
              ? { role: "assistant", tool_calls: [{
                  index: 0, id: callID, type: "function",
                  function: { name: "write", arguments: JSON.stringify({ filePath, content }) },
                }] }
              : { role: "assistant", content: "Written." }
            return new Response(
              sseChunk(target.modelID, "notice", delta, null) +
                sseChunk(target.modelID, "notice", {}, first ? "tool_calls" : "stop") + "data: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            )
          },
        })
        using cleanup = { [Symbol.dispose]: () => server.stop(true) }
        await Config.updateProjectPatch({
          permission_mode: "ask", model: "notice/runner", enabled_providers: ["notice"],
          provider: { notice: {
            name: "Local notice test", npm: "@ai-sdk/openai-compatible", api: `http://127.0.0.1:${server.port}/v1`,
            models: { runner: {
              name: "Runner", tool_call: true, modalities: { input: ["text"], output: ["text"] },
              limit: { context: 512_000, output: 4096 },
            } },
          } },
        })
        const decisions: { actorID: string; autoReply: boolean }[] = []
        const observe = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => {
          if (properties.sessionID === sessionID) decisions.push({ actorID: properties.actorID, autoReply: properties.autoReply })
        })
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
          if (properties.sessionID === sessionID && properties.toolCallID === callID) {
            await PermissionAuthority.reply({ requestID: properties.id, decision: "allow_once" })
          }
        })
        const stopQueue = Bus.subscribe(Message.Event.Created, ({ properties }) => {
          const info = properties.info
          if (info.id === nextID && info.role === "user" && info.pendingDelivery) queued.resolve()
        })
        try {
          await send(Identifier.ascending("message"), "Write proof.txt.")
          await followUp
        } finally {
          stopQueue()
          stop()
          observe()
        }
        expect(decisions).toEqual([{ actorID: "local-operator", autoReply: false }])
        expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
        expect(requests.map(r => JSON.stringify(r.messages).match(/<current_time_reminder>/g)?.length ?? 0))
          .toEqual([0, 1, 1])
        expect(requests[2]?.messages.findLast(m => m.role === "user")?.content).toContain("Queued for the next reply.")
        const result = async (id: string) => {
          const parts = (await Session.messages({ sessionID: id })).flatMap(m => m.parts)
          const part = parts.find(p => p.type === "tool" && p.callID === callID)
          if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected completed write")
          return part
        }
        Database.immediateTransaction(db => concurrent.commit!(db))
        expect(() => Database.immediateTransaction(db => conflicting.commit!(db)))
          .toThrow(`Calendar baseline changed before reply admission for ${sessionID}`)
        const written = await result(sessionID)
        const receipt = Database.use(db => completedToolExecutionResult(db, written))
        expect(receipt?.value).toMatchObject({ output: "Wrote file successfully." })
        expect(await Bun.file(filePath).text()).toBe(content)
        const notice = SessionRuntimeContext.formatCalendarUpdateText(SessionRuntimeContext.formatCalendar())
        const output = `Wrote file successfully.\n\n${notice}`
        expect(written.state).toMatchObject({ output })
        expect(requests[1]?.messages.find(m => m.role === "tool" && m.tool_call_id === callID)?.content).toBe(output)
        const replay = await Session.create({ kind: "assistant", title: "Notice replay" })
        await SessionEventLog.importJsonl(replay.id, await SessionEventLog.exportJsonl(sessionID))
        const fork = await Session.fork({ sessionID })
        const system = (i: number) => requests[i]?.messages.find(m => m.role === "system")?.content
        expect(system(0)).toContain(originalCalendar)
        expect(system(1)).toBe(system(0))
        Database.close()
        for (const copy of [session, replay, fork]) {
          expect((await result(copy.id)).state).toMatchObject({ output, input: { filePath, content } })
          expect(SessionRuntimeContext.calendarBaseline(copy.id, copy.time.created).text).toBe(originalCalendar)
          const baselines = SessionEventLog.list(copy.id, { controlKind: SessionRuntimeContext.CALENDAR_BASELINE })
          expect(baselines.map(event => event.payload.snapshot)).toEqual([originalCalendar])
        }
      },
    })
  }, 60_000)

  test("only visible system context on user input supplies the calendar, steering and catalog", async () => {
    await using project = await memoryProject("runtime-context-user-provenance")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Context provenance" })
        const started = new Date(2026, 10, 11, 12)
        const next = new Date(2026, 10, 12, 12)
        Database.use((db) => db.update(SessionTable).set({ time_created: started.getTime() }).where(eq(SessionTable.id, sessionID)).run())
        const messageID = Identifier.ascending("message")
        const today = SessionRuntimeContext.formatCalendar(next)
        const text = (value: string, kind: string, snapshot: string): Message.TextPart => ({
          id: Identifier.ascending("part"), messageID, sessionID, type: "text", source: "user", kind: "user_content",
          text: value, metadata: { [RUNTIME_CONTEXT_METADATA_KEY]: { version: 1, kind, snapshot } },
        })
        const baseline = [{ name: "baseline", description: "Original" }]
        await Session.persistMessage({
          info: {
            id: messageID, role: "user", sessionID, agent: "coding", author: "user", model: modelRef,
            deliveryLane: "next_step", time: { created: next.getTime() },
          },
          parts: [
            text("Please", "calendar", today),
            text("continue", "continued_user_input", "next_step"),
            text("here", "skills_catalog", SessionRuntimeContext.serializeSkillCatalogSnapshot("skill", [])),
          ],
        })
        const msg = await MessageStore.get({ sessionID, messageID })
        expect(msg.parts).toMatchObject([
          { text: "Please" }, { text: "continue" }, { text: "here" },
          { kind: "context", source: "system", text: SessionRuntimeContext.formatCalendarUpdateText(today) },
          { kind: "context", source: "system", text: SessionRuntimeContext.formatContinuedUserInputText() },
        ])
        expect(SessionRuntimeContext.visibleContext([msg], { toolID: "skill", baselineEntries: baseline }))
          .toEqual({ calendar: today, skills: baseline })
        const nextID = Identifier.ascending("message")
        const catalog = (toolID: string, entries: typeof baseline) => {
          const update = SessionRuntimeContext.skillCatalogUpdate({
            toolID, previous: entries.length ? [] : baseline, entries, toolAvailable: true,
          })!
          return SessionRuntimeContext.buildContextPart({
            sessionID, messageID: nextID, kind: "skills_catalog", snapshot: update.metadata.snapshot, text: update.text,
          })
        }
        await Session.persistMessage({
          info: {
            id: nextID, role: "user", sessionID, agent: "coding", author: "user", model: modelRef,
            time: { created: next.getTime() + 1 },
          },
          parts: [catalog("skill", []), catalog("other", baseline)],
        })
        const history = await Session.messages({ sessionID })
        expect(SessionRuntimeContext.visibleContext(history, { toolID: "skill", baselineEntries: baseline }))
          .toEqual({ calendar: today, skills: [] })
        expect(SessionRuntimeContext.visibleContext(history, { toolID: "other", baselineEntries: [] }))
          .toEqual({ calendar: today, skills: baseline })
      },
    })
  }, 30_000)

  test("calendar recovery follows message order for text and the request position for tools", async () => {
    await using project = await memoryProject("runtime-context-order")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Date order" })
        const messageID = Identifier.ascending("message")
        const date = (day: number) => SessionRuntimeContext.formatCalendar(new Date(2026, 10, day, 12))
        const calendar = (id: string, day: number) => ({
          ...SessionRuntimeContext.buildContextPart({
            messageID, sessionID, kind: "calendar", snapshot: date(day),
            text: SessionRuntimeContext.formatCalendarUpdateText(date(day)),
          }),
          id,
        })
        const created = new Date(2026, 10, 11, 12).getTime()
        await Session.persistMessage({
          info: {
            id: messageID, role: "user", sessionID, agent: "coding", author: "user", model: modelRef, time: { created },
          },
          parts: [calendar("prt_z_old", 12), calendar("prt_a_new", 13)],
        })
        Database.use((db) => db.update(PartTable).set({ time_created: created }).where(eq(PartTable.id, "prt_z_old")).run())
        const latest = () => Database.transaction((db) => SessionRuntimeContext.latestActiveCalendarInTransaction(db, sessionID, created))
        expect((await MessageStore.get({ sessionID, messageID })).parts.map(p => p.id)).toEqual(["prt_z_old", "prt_a_new"])
        expect(latest()).toBe(date(13))

        const assistantID = Identifier.ascending("message")
        const toolPart = (id: string, day: number): Message.ToolPart => ({
          id, type: "tool", messageID: assistantID, sessionID, callID: id, tool: "read",
          state: {
            status: "completed", input: {}, time: { start: 1, end: 2 }, title: "Read",
            output: SessionRuntimeContext.formatCalendarUpdateText(date(day)),
            metadata: SessionRuntimeContext.attachToolMetadata({}, { version: 1, kind: "calendar", snapshot: date(day) }),
          },
        })
        await Session.persistMessage({
          info: {
            id: assistantID, sessionID, parentID: messageID, role: "assistant", author: "coding", agent: "coding",
            ...modelRef, path: { cwd: project.path, root: project.path }, time: { created: Date.now() },
            cost: 0, tokens: { total: 5, input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [toolPart("prt_x1", 14), toolPart("prt_x2", 15)],
        })
        expect((await MessageStore.get({ sessionID, messageID: assistantID })).parts.map(p => p.id)).toEqual(["prt_x1", "prt_x2"])
        expect(latest()).toBe(date(15))
      },
    })
  }, 30_000)

  test("first-message title ignores persisted context TextParts and uses the user's real text or filename", async () => {
    await using project = await memoryProject("runtime-context-title")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day1 = new Date(2026, 11, 13, 9, 0, 0)
        const day2 = new Date(2026, 11, 14, 9, 0, 0)
        const session = await Session.create({
          kind: "assistant",
          title: RIGHT_SIDEBAR_CHAT_DEFAULT_TITLE,
          metadata: rightSidebarConversationMetadata("chat"),
        })
        Database.use((db) =>
          db.update(SessionTable).set({ time_created: day1.getTime() }).where(eq(SessionTable.id, session.id)).run(),
        )
        const u1ID = Identifier.ascending("message")
        const persisted = await Session.persistMessage({
          info: {
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: modelRef,
            time: { created: day2.getTime() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u1ID,
              type: "text",
              kind: "context",
              source: "system",
              text: "Host-provided file context",
            },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u1ID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Audit quarterly ledger anomalies",
            },
          ],
        })
        // Calendar context part was also appended automatically for Day 2.
        expect(persisted.parts.some((p) => p.type === "text" && SessionRuntimeContext.readMetadata(p.metadata)?.kind === "calendar")).toBe(true)

        const updated = await setSessionTitleFromFirstUserMessage({
          sessionID: session.id,
          messageID: persisted.info.id,
          parts: persisted.parts,
        })
        expect(updated?.title).toBe("Audit quarterly ledger anomalies")
      },
    })
  }, 30_000)

  test("preserves raw JSON tool receipts across midnight calendar notices, Session.fork, and rollout output rebinding", async () => {
    await using project = await memoryProject("runtime-context-json-receipts")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const forged = normalizeToolResult({
          output: "{\"status\":\"ok\"}",
          title: "Forged",
          metadata: {
            trusted: "yes",
            [SESSION_TOOL_NOTICE]: "<forged_notice>",
            [SESSION_TOOL_RAW_OUTPUT_CHARS]: 3,
          },
        })
        expect(forged.metadata).toEqual({ trusted: "yes" })

        const day1 = new Date(2026, 11, 17, 23, 50, 0)
        const day2 = new Date(2026, 11, 18, 0, 11, 2)
        const calendarNotice = SessionRuntimeContext.formatCalendarUpdateText(SessionRuntimeContext.formatCalendar(day2))
        const calendarMeta = {
          version: 1 as const,
          kind: "calendar" as const,
          snapshot: SessionRuntimeContext.formatCalendar(day2),
        }

        const session = await Session.create({ kind: "assistant", title: "Midnight JSON tool receipts" })
        Database.use((db) =>
          db.update(SessionTable).set({ time_created: day1.getTime() }).where(eq(SessionTable.id, session.id)).run(),
        )
        const userTurn = await persistUserTurn({
          sessionID: session.id,
          text: "Dispatch midnight batch",
          created: day1.getTime() + 1_000,
        })

        const dispatchRaw = JSON.stringify({
          members: [
            {
              member_index: 0,
              name: "verifier",
              target: "research-verifier",
              status: "completed",
              outcome: {
                kind: "terminal_success",
                session_id: "ses_midnight_worker01",
                final_message_id: "msg_midnight_worker01",
              },
            },
          ],
        })
        const oldOutputPath = path.join(project.path, ".opencorvus", "tool-output", "tool_old01")
        const newOutputPath = path.join(project.path, ".opencorvus", "tool-output", "tool_new999999")
        const delegateRaw = JSON.stringify({
          kind: "wait_settled",
          subagents: [{ sessionID: "ses_child1", status: "completed" }],
          truncated: true,
          full_output_path: oldOutputPath,
        })
        const mergedHead = "a".repeat(40)
        const mergeBackRaw = JSON.stringify({
          status: "merged",
          primary_head: mergedHead,
          primary_branch: "main",
        })

        const assistantID = Identifier.ascending("message")
        const dispatchPartID = Identifier.ascending("part")
        const delegatePartID = Identifier.ascending("part")
        const mergeBackPartID = Identifier.ascending("part")
        const snapshotPartID = Identifier.ascending("part")

        await Session.persistMessage({
          info: {
            id: assistantID,
            sessionID: session.id,
            parentID: userTurn.info.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            ...modelRef,
            path: { cwd: project.path, root: project.path },
            time: { created: day2.getTime(), completed: day2.getTime() + 500 },
            finish: "tool-calls",
            cost: 0,
            tokens: { total: 20, input: 15, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [
            {
              id: dispatchPartID,
              type: "tool",
              sessionID: session.id,
              messageID: assistantID,
              callID: "call_dispatch_midnight",
              tool: "dispatch_agents",
              state: {
                status: "completed",
                input: { team: [{ name: "verifier", target: "research-verifier" }], dispatches: [{}] },
                output: dispatchRaw,
                title: "Settled frontier (1/1)",
                metadata: {
                  ...SessionRuntimeContext.attachToolMetadata({ frontier_size: 1 }, calendarMeta),
                  [SESSION_TOOL_NOTICE]: calendarNotice,
                },
                time: { start: day1.getTime() + 2_000, end: day2.getTime() },
              },
            },
            {
              id: delegatePartID,
              type: "tool",
              sessionID: session.id,
              messageID: assistantID,
              callID: "call_delegate_midnight",
              tool: "delegate_agent",
              state: {
                status: "completed",
                input: { action: "wait" },
                output: delegateRaw,
                title: "Settled subagents",
                metadata: {
                  truncated: true,
                  outputPath: oldOutputPath,
                  [SESSION_TOOL_NOTICE]: calendarNotice,
                },
                time: { start: day1.getTime() + 2_000, end: day2.getTime() },
              },
            },
            {
              id: mergeBackPartID,
              type: "tool",
              sessionID: session.id,
              messageID: assistantID,
              callID: "call_merge_back_midnight",
              tool: "merge_back",
              state: {
                status: "completed",
                input: {},
                output: mergeBackRaw,
                title: "Merged back",
                metadata: {
                  [SESSION_TOOL_NOTICE]: calendarNotice,
                },
                time: { start: day1.getTime() + 2_000, end: day2.getTime() },
              },
            },
          ],
        })

        const projected = await MessageStore.get({ sessionID: session.id, messageID: assistantID })
        const dispatchPart = projected.parts.find((p) => p.id === dispatchPartID) as Message.ToolPart
        const delegatePart = projected.parts.find((p) => p.id === delegatePartID) as Message.ToolPart

        expect(dispatchPart.state.status).toBe("completed")
        if (dispatchPart.state.status !== "completed") throw new Error("expected completed dispatch_agents")
        expect(dispatchPart.state.output).toBe(`${dispatchRaw}\n\n${calendarNotice}`)
        expect(dispatchPart.state.metadata[SESSION_TOOL_RAW_OUTPUT_CHARS]).toBe(dispatchRaw.length)
        expect(rawToolResultOutput(dispatchPart.state.output, dispatchPart.state.metadata)).toBe(dispatchRaw)
        expect(orchestratorCommittedDecisionInPart(dispatchPart)).toBe("dispatch_agents")

        if (delegatePart.state.status !== "completed") throw new Error("expected completed delegate_agent")
        expect(readSubagentReport(delegatePart.state.output, delegatePart.state.metadata)).toEqual({
          kind: "wait_settled",
          subagents: [{ sessionID: "ses_child1", status: "completed" }],
          truncated: true,
          full_output_path: oldOutputPath,
        })

        const snapshotDraft: Message.WithParts = {
          info: {
            ...projected.info,
            id: Identifier.ascending("message"),
          },
          parts: [
            {
              id: snapshotPartID,
              type: "tool",
              sessionID: session.id,
              messageID: assistantID,
              callID: "call_snapshot_after_midnight",
              tool: "artifact_snapshot",
              state: {
                status: "running",
                input: {},
                time: { start: day2.getTime() + 10 },
              },
            },
          ],
        }
        const stageTools = createRuntimeToolOwner({
          leaves: [
            bindRuntimeToolFactory({
              toolID: "merge_back",
              kind: "stage",
              factoryInput: { stage: "build" },
              materialize: () =>
                tool({
                  description: "Merge back",
                  inputSchema: z.object({}),
                  execute: async () => mergeBackRaw,
                }),
            }),
          ],
        })
        expect(
          resolveArtifactSnapshotReadAuthorityFromFacts({
            scope: {
              taskID: "tsk_midnight01",
              sessionID: session.id,
              toolPartID: snapshotPartID,
              owner: { kind: "projected-worker", agentID: "builder" },
            } as never,
            claimedSourceCommit: mergedHead,
            contract: {
              identity: {
                identityKind: "projected-worker",
                dispatchAdapterID: "build",
                sessionID: session.id,
                taskID: "tsk_midnight01",
                agentID: "builder",
              },
              resources: {
                tools: stageTools,
              },
            } as never,
            messages: [projected, snapshotDraft],
          }),
        ).toEqual({
          kind: "merged_primary_commit",
          commit: mergedHead,
        })

        const forked = await Session.fork({ sessionID: session.id })
        const forkedMessages = await Session.messages({ sessionID: forked.id })
        const forkedAssistant = forkedMessages.find((m) => m.info.role === "assistant")!
        const forkedDispatch = forkedAssistant.parts.find((p) => p.type === "tool" && p.tool === "dispatch_agents") as Message.ToolPart
        const forkedDelegate = forkedAssistant.parts.find((p) => p.type === "tool" && p.tool === "delegate_agent") as Message.ToolPart

        expect(orchestratorCommittedDecisionInPart(forkedDispatch)).toBe("dispatch_agents")
        if (forkedDelegate.state.status !== "completed") throw new Error("expected completed forked delegate_agent")
        const rebound = rebindRolloutOutput(
          { output: forkedDelegate.state.output, metadata: forkedDelegate.state.metadata },
          new Map([[oldOutputPath, newOutputPath]]),
          "delegate_agent",
        )
        expect(rebound.output.endsWith(`\n\n${calendarNotice}`)).toBe(true)
        expect(readSubagentReport(rebound.output, rebound.metadata)).toEqual({
          kind: "wait_settled",
          subagents: [{ sessionID: "ses_child1", status: "completed" }],
          truncated: true,
          full_output_path: newOutputPath,
        })
      },
    })
  }, 30_000)

  test("latestActiveCalendarInTransaction tracks CompactionCoverage post-checkpoint open-assistant tool suffixes in lockstep with filterCompacted", async () => {
    await using project = await memoryProject("runtime-context-open-coverage-calendar")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day = (d: number, hour = 10) => new Date(2026, 11, d, hour, 0, 0)
        const snap = (d: number) => SessionRuntimeContext.formatCalendar(day(d))
        const created = day(15, 9).getTime()

        const session = await Session.create({ kind: "assistant", title: "Open coverage calendar" })
        Database.use((db) =>
          db.update(SessionTable).set({ time_created: created }).where(eq(SessionTable.id, session.id)).run(),
        )

        const u1ID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day(15, 10).getTime() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u1ID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Start long-running multi-day orchestration",
            },
          ],
        })

        const openID = Identifier.ascending("message")
        const preCoveredToolID = Identifier.ascending("part")
        const pendingToolID = Identifier.ascending("part")
        await Session.persistMessage({
          info: {
            id: openID,
            sessionID: session.id,
            parentID: u1ID,
            role: "assistant",
            author: "coding",
            agent: "coding",
            ...modelRef,
            path: { cwd: project.path, root: project.path },
            time: { created: day(15, 11).getTime() },
            cost: 0,
            tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "tool-calls",
          },
          parts: [
            {
              id: preCoveredToolID,
              sessionID: session.id,
              messageID: openID,
              type: "tool",
              tool: "read",
              callID: "call_pre_covered",
              state: {
                status: "completed",
                input: {},
                title: "Pre-compaction rollover",
                output: "ok",
                time: { start: day(16, 0).getTime(), end: day(16, 0).getTime() + 5 },
                metadata: {
                  ...SessionRuntimeContext.attachToolMetadata({}, { version: 1, kind: "calendar", snapshot: snap(16) }),
                  [SESSION_TOOL_NOTICE]: SessionRuntimeContext.formatCalendarUpdateText(snap(16)),
                },
              },
            },
            {
              id: pendingToolID,
              sessionID: session.id,
              messageID: openID,
              type: "tool",
              tool: "read",
              callID: "call_pending_across_compaction",
              state: {
                status: "running",
                input: {},
                time: { start: day(16, 12).getTime() },
              },
            },
          ],
        })

        // Source user input arrives on Day 17 (newer message timestamp than `openID`),
        // and mid-turn compaction summarizes `openID`'s pre-existing parts.
        const u2ID = Identifier.ascending("message")
        const u2 = await Session.persistMessage({
          info: {
            id: u2ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day(17, 1).getTime() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u2ID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Continue open execution",
            },
          ],
        })
        expect(u2.parts.filter((p) => p.type === "text" && p.kind === "context").length).toBe(1)

        const openBeforeCompaction = await MessageStore.get({ sessionID: session.id, messageID: openID })
        const summaryID = Identifier.ascending("message")
        const summaryCreated = day(17, 2).getTime()
        await Session.persistMessage({
          info: {
            id: summaryID,
            sessionID: session.id,
            parentID: u2ID,
            role: "assistant",
            author: "compaction",
            agent: "compaction",
            summary: true,
            ...modelRef,
            path: { cwd: project.path, root: project.path },
            time: { created: summaryCreated, completed: summaryCreated + 10 },
            cost: 0,
            tokens: { total: 20, input: 15, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: summaryID,
              type: "text",
              text: "Continuation summary covering earlier execution steps.",
            },
          ],
        })
        const summaryMsg = await MessageStore.get({ sessionID: session.id, messageID: summaryID })
        if (summaryMsg.info.role !== "assistant") throw new Error("expected summary assistant")
        await Session.publishCompactionCheckpoint({
          info: summaryMsg.info,
          part: {
            id: Identifier.ascending("part"),
            messageID: summaryID,
            sessionID: session.id,
            type: "compaction",
            auto: true,
            anchor_id: u1ID,
            covered_parts: CompactionCoverage.snapshot([openBeforeCompaction]),
          },
        })

        const latestSQL = () =>
          Database.transaction((db) => SessionRuntimeContext.latestActiveCalendarInTransaction(db, session.id, created))
        const latestProjected = async () =>
          SessionRuntimeContext.visibleContext(await Message.filterCompacted(MessageStore.stream(session.id))).calendar ??
          SessionRuntimeContext.calendarBaseline(session.id, created).text

        // 1) Immediately after compaction: `preCoveredToolID` (Day 16) is covered, while retained `u2` holds Day 17.
        expect(latestSQL()).toBe(snap(17))
        expect(await latestProjected()).toBe(snap(17))

        // 2) The in-flight `pendingToolID` on `openID` (message time Day 15 < u2 time Day 17) settles on Day 18:
        // its digest changes from running -> completed, so `CompactionCoverage.suffix` places it after the summary.
        await Session.updatePart({
          id: pendingToolID,
          sessionID: session.id,
          messageID: openID,
          type: "tool",
          tool: "read",
          callID: "call_pending_across_compaction",
          state: {
            status: "completed",
            input: {},
            title: "Settled after compaction",
            output: "settled",
            time: { start: day(16, 12).getTime(), end: day(18, 0).getTime() + 10 },
            metadata: {
              ...SessionRuntimeContext.attachToolMetadata({}, { version: 1, kind: "calendar", snapshot: snap(18) }),
              [SESSION_TOOL_NOTICE]: SessionRuntimeContext.formatCalendarUpdateText(snap(18)),
            },
          },
        })
        expect(latestSQL()).toBe(snap(18))
        expect(await latestProjected()).toBe(snap(18))

        // 3) A brand-new tool part appended to `openID` on Day 19 advances both SQL and projected calendar to Day 19.
        const postToolID = Identifier.ascending("part")
        await Session.updatePart({
          id: postToolID,
          sessionID: session.id,
          messageID: openID,
          type: "tool",
          tool: "read",
          callID: "call_post_compaction_new",
          state: {
            status: "completed",
            input: {},
            title: "Appended after compaction",
            output: "appended",
            time: { start: day(19, 1).getTime(), end: day(19, 1).getTime() + 10 },
            metadata: {
              ...SessionRuntimeContext.attachToolMetadata({}, { version: 1, kind: "calendar", snapshot: snap(19) }),
              [SESSION_TOOL_NOTICE]: SessionRuntimeContext.formatCalendarUpdateText(snap(19)),
            },
          },
        })
        expect(latestSQL()).toBe(snap(19))
        expect(await latestProjected()).toBe(snap(19))

        // 4) Persisting a new user message on Day 19 reuses the active Day 19 calendar (single user_content part),
        // and persisting on Day 20 emits the single Day 20 calendar context part.
        const u3ID = Identifier.ascending("message")
        const u3 = await Session.persistMessage({
          info: {
            id: u3ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day(19, 5).getTime() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u3ID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Same-day follow-up after open suffix rollover",
            },
          ],
        })
        expect(u3.parts.map((p) => (p.type === "text" ? p.kind : p.type))).toEqual(["user_content"])

        const u4ID = Identifier.ascending("message")
        const u4 = await Session.persistMessage({
          info: {
            id: u4ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day(20, 8).getTime() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u4ID,
              type: "text",
              kind: "user_content",
              source: "user",
              text: "Next-day follow-up",
            },
          ],
        })
        expect(u4.parts.map((p) => (p.type === "text" ? p.kind : p.type))).toEqual(["user_content", "context"])
        expect(SessionRuntimeContext.readMetadata(u4.parts[1]?.type === "text" ? u4.parts[1].metadata : undefined)?.snapshot).toBe(snap(20))
      },
    })
  }, 30_000)
})
