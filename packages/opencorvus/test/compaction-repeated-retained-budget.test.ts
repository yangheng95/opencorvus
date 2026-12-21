import { afterEach, expect, test } from "bun:test"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const target = { providerID: "openai", modelID: "gpt-4o" } as const

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function addUser(sessionID: string, text: string) {
  const msg: Message.User = {
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "build",
    model: { ...target },
  }
  await Session.updateMessage(msg)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: msg.id,
    type: "text",
    text,
  })
  return msg
}

async function addCompletedCompaction(sessionID: string, parentID: string, anchorID: string, summaryText: string) {
  const now = Date.now()
  const assistant: Message.Assistant = {
    id: Identifier.ascending("message"),
    sessionID,
    role: "assistant",
    author: "compaction",
    parentID,
    agent: "compaction",
    summary: false,
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 4000, input: 1000, output: 3000, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: target.modelID,
    providerID: target.providerID,
    time: { created: now },
  }
  await Session.updateMessage(assistant)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: assistant.id,
    type: "step-start",
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: assistant.id,
    type: "text",
    text: summaryText,
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: assistant.id,
    type: "compaction",
    auto: true,
    overflow: false,
    anchor_id: anchorID,
    covered_parts: [],
  })
  await Session.updateMessage({
    ...assistant,
    summary: true,
    finish: "stop",
    time: { created: now, completed: now + 1 },
  })
  return assistant
}

test("repeated compaction with >12 retained user messages compares replaced history apples-to-apples", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      const compactSummary = "Concise continuation checkpoint: resume Track B at attempt 24,291 without replaying."
      const chunk = (delta: Record<string, unknown>, reason: string | null) => ({
        id: "chatcmpl-repeat-compaction",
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
              chunk({ content: compactSummary }, null),
              chunk({}, "stop"),
            ]) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(item)}\n\n`))
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            controller.close()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })

  try {
    await using project = await memoryProject("compaction-repeated-retained-budget")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateGlobalPatch({
          compaction: {
            tail_turns: 0,
            max_context_tokens: 256_000,
          },
          provider: {
            [target.providerID]: {
              name: "Local compaction transport",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              options: { apiKey: "test-key" },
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
        const session = await Session.create({ kind: "orchestrator", title: "Repeated compaction retained budget" })
        const anchor = await addUser(session.id, "Initial task dispatch anchor for long-horizon PINN study.")
        let lastUser = anchor
        for (let i = 1; i <= 18; i++) {
          lastUser = await addUser(
            session.id,
            `Orchestrator wake #${i}: ` + `checkpoint verification telemetry block ${i}. `.repeat(25),
          )
        }
        const verbosePreviousSummary =
          "Verbose prior continuation summary: " +
          "Detailed milestone recap and intermediate logs that can be tightened. ".repeat(140)
        await addCompletedCompaction(session.id, lastUser.id, anchor.id, verbosePreviousSummary)

        const result = await SessionCompaction.process({
          parentID: lastUser.id,
          sessionID: session.id,
          abort: new AbortController().signal,
          auto: true,
          overflow: false,
          model: { ...target },
        })

        expect(result.status).toBe("completed")
        if (result.status !== "completed") return
        const stored = await MessageStore.get({ sessionID: session.id, messageID: result.summaryMessageID })
        expect(stored.info.role === "assistant" && stored.info.summary).toBe(true)
      },
    })
  } finally {
    await server.stop(true)
  }
}, 30_000)
