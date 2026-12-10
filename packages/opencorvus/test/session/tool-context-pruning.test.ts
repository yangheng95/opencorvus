import { afterEach, expect, test } from "bun:test"
import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { pruneToolContext } from "@/session/tool-context-pruning-store"
import { RequestBudget } from "@/session/request-budget"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { Database, eq } from "@/storage/db"
import { ToolContextPruningTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { AttachmentStore } from "@/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const policy = { threshold_chars: 64, head_chars: 8, tail_chars: 8 }
const text = "甲🙂".repeat(50)
const expected = "甲🙂".repeat(4) + ToolContextPruning.MARKER + "甲🙂".repeat(4)
const model = {
  id: "context-pruning",
  providerID: "test",
  name: "Context projection",
  api: { id: "context-pruning", url: "https://test.invalid", npm: "@ai-sdk/openai-compatible" },
  limit: { context: 256_000, input: 240_000, output: 4096 },
  capabilities: {
    attachment: true,
    toolcall: true,
    reasoning: false,
    temperature: true,
    interleaved: false,
    input: { text: true, image: true, audio: false, video: false, pdf: true },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-10",
} as Provider.Model

for (const length of [0, 1, 8192]) {
  test(`default policy preserves the complete ${length}-code-point result`, () => {
    const output = { type: "text" as const, value: "🙂".repeat(length) }
    expect(ToolContextPruning.project(output, ToolContextPruning.resolve())).toEqual({
      output,
      charsBefore: length,
      charsAfter: length,
    })
  })
}

for (const type of ["text", "error-text"] as const) {
  test(`${type} retains Unicode head and tail with one explicit middle marker`, () => {
    const output = { type, value: text, providerOptions: { test: { marker: "original" } } }
    expect(ToolContextPruning.project(output, policy)).toEqual({
      output: { ...output, value: expected },
      charsBefore: 100,
      charsAfter: 55,
    })
  })
}

test("one shared text budget preserves binary block identity and original block order", () => {
  const media = { type: "image-data" as const, data: "original-image", mediaType: "image/png" }
  const output: ToolResultOutput = {
    type: "content",
    value: [{ type: "text", text: "甲🙂".repeat(25) }, media, { type: "text", text: "AB".repeat(25) }],
  }
  const projected = ToolContextPruning.project(output, policy)
  expect(projected).toEqual({
    output: {
      type: "content",
      value: [
        { type: "text", text: "甲🙂".repeat(4) + ToolContextPruning.MARKER },
        media,
        { type: "text", text: "AB".repeat(4) },
      ],
    },
    charsBefore: 100,
    charsAfter: 55,
  })
  if (projected.output.type !== "content") throw Error("Expected rich result")
  expect(projected.output.value[1]).toBe(media)
})

test("zero head and tail retain the explicit compression marker", () => {
  expect(
    ToolContextPruning.project({ type: "text", value: text }, { threshold_chars: 64, head_chars: 0, tail_chars: 0 }),
  ).toEqual({ output: { type: "text", value: ToolContextPruning.MARKER }, charsBefore: 100, charsAfter: 39 })
})

test("an omitted middle text block is represented by the shared marker between retained rich blocks", () => {
  const first = { type: "image-data" as const, data: "first", mediaType: "image/png" }
  const second = { type: "image-data" as const, data: "second", mediaType: "image/png" }
  const output: ToolResultOutput = {
    type: "content",
    value: [
      { type: "text", text: "HEAD".repeat(5) },
      first,
      { type: "text", text: "middle".repeat(20) },
      second,
      { type: "text", text: "TAIL".repeat(5) },
    ],
  }
  expect(ToolContextPruning.project(output, policy)).toEqual({
    output: {
      type: "content",
      value: [
        { type: "text", text: "HEADHEAD" + ToolContextPruning.MARKER },
        first,
        second,
        { type: "text", text: "TAILTAIL" },
      ],
    },
    charsBefore: 160,
    charsAfter: 55,
  })
})

test("structured JSON remains a complete typed result", () => {
  const output: ToolResultOutput = { type: "json", value: { original: text } }
  expect(ToolContextPruning.project(output, policy)).toEqual({ output, charsBefore: 0, charsAfter: 0 })
})

test("configuration reports the exact text-budget constraint", () => {
  const result = ToolContextPruning.Config.safeParse({ threshold_chars: 40, head_chars: 10, tail_chars: 10 })
  if (result.success) throw Error("Expected a budget validation result")
  expect(result.error.issues.map(({ message }) => message)).toEqual([
    "head_chars + marker + tail_chars must fit threshold_chars",
  ])
})

async function source(sessionID: string) {
  return Message.User.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: model.providerID, modelID: model.id },
      time: { created: Date.now() },
    }),
  )
}

async function resultPart(sessionID: string, parentID: string, output = text, attachments?: Message.FilePart[]) {
  const info = Message.Assistant.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID,
      parentID,
      role: "assistant",
      author: "chat",
      agent: "chat",
      time: { created: Date.now() },
      providerID: model.providerID,
      modelID: model.id,
      path: { cwd: Instance.directory, root: Instance.worktree },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    }),
  )
  const part = Message.ToolPart.parse(
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: info.id,
      sessionID,
      type: "tool",
      tool: "read",
      callID: "reused-call-id",
      state: {
        status: "completed",
        input: { filePath: "original.txt" },
        output,
        title: "Read original",
        metadata: {},
        time: { start: Date.now(), end: Date.now() + 1 },
        ...(attachments ? { attachments } : {}),
      },
    }),
  )
  return { info, part }
}

test("accepted decisions preserve Tool facts, lower the real request estimate and replay the first policy", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Pressure pruning" })
      const user = await source(session.id)
      const first = await resultPart(session.id, user.id)
      const second = await resultPart(session.id, user.id, "AB".repeat(50))
      const owner = SessionPromptOwner.acquire({
        sessionID: session.id,
        projectID: session.projectID,
        directory: session.directory,
      })
      if (!owner.acquired) throw Error("Expected actual Prompt authority")
      try {
        const originals = Database.use((db) => db.select().from(ToolPartOutcomeTable).all())
        const history = await Session.messages({ sessionID: session.id })
        const coverage = CompactionCoverage.snapshot(history)!
        const before = await Message.toModelProjection(history, model)
        expect([...before.toolResults.keys()]).toEqual([first.part.id, second.part.id])
        const config = Config.Info.parse({ compaction: { tool_result: policy } })
        const accepted = await pruneToolContext({
          sessionID: session.id,
          sourceMessageID: user.id,
          toolResults: before.toolResults,
          model,
          config,
          abort: new AbortController().signal,
        })
        expect(accepted.map((part) => part.contextPruning)).toEqual(
          [first, second].map(() =>
            expect.objectContaining({
              actor: "orchestrator",
              sourceMessageID: user.id,
              promptGeneration: owner.authority.generation,
              policy,
              charsBefore: 100,
              charsAfter: 55,
            }),
          ),
        )
        const replay = await Message.toModelProjection(await Session.messages({ sessionID: session.id }), model)
        expect([...replay.toolResults.values()].map(({ result }) => result.output)).toEqual([
          { type: "text", value: expected },
          { type: "text", value: "AB".repeat(4) + ToolContextPruning.MARKER + "AB".repeat(4) },
        ])
        expect(RequestBudget.estimate({ messages: replay.messages }).totalTokensEst).toBeLessThan(
          RequestBudget.estimate({ messages: before.messages }).totalTokensEst,
        )
        await pruneToolContext({
          sessionID: session.id,
          sourceMessageID: user.id,
          toolResults: replay.toolResults,
          model,
          config: Config.Info.parse({
            compaction: { tool_result: { threshold_chars: 80, head_chars: 10, tail_chars: 10 } },
          }),
          abort: new AbortController().signal,
        })
        expect(Database.use((db) => db.select().from(ToolPartOutcomeTable).all())).toEqual(originals)
        expect(
          Database.use((db) => db.select().from(ToolContextPruningTable).all()).map((row) => row.data.policy),
        ).toEqual([policy, policy])
        const retained = await MessageStore.get({ sessionID: session.id, messageID: first.info.id })
        expect(retained.parts.find((part) => part.id === first.part.id)).toMatchObject({
          state: { status: "completed", output: text },
          contextPruning: { policy },
        })
        expect(
          CompactionCoverage.matchingPartIDs(coverage.find((entry) => entry.messageID === first.info.id)!, retained),
        ).toEqual(new Set([first.part.id]))
      } finally {
        SessionPromptOwner.release(owner.authority)
      }
      for (const { info } of [first, second]) {
        await Session.updateMessage({ ...info, finish: "stop", time: { ...info.time, completed: Date.now() } })
      }
      const copied = await Session.fork({ sessionID: session.id })
      const copiedProjection = await Message.toModelProjection(await Session.messages({ sessionID: copied.id }), model)
      expect([...copiedProjection.toolResults.values()].map(({ result }) => result.output)).toEqual([
        { type: "text", value: text },
        { type: "text", value: "AB".repeat(50) },
      ])
    },
  })
})

test("a different Session input produces an explicit ownership error and the original Tool remains readable", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Exact source ownership" })
      const other = await Session.create({ kind: "assistant", title: "Independent input" })
      const user = await source(session.id),
        foreign = await source(other.id)
      const { part } = await resultPart(session.id, user.id)
      const owner = SessionPromptOwner.acquire({
        sessionID: session.id,
        projectID: session.projectID,
        directory: session.directory,
      })
      if (!owner.acquired) throw Error("Expected Prompt authority")
      try {
        const projection = await Message.toModelProjection(await Session.messages({ sessionID: session.id }), model)
        await expect(
          pruneToolContext({
            sessionID: session.id,
            sourceMessageID: foreign.id,
            toolResults: projection.toolResults,
            model,
            config: Config.Info.parse({ compaction: { tool_result: policy } }),
            abort: new AbortController().signal,
          }),
        ).rejects.toMatchObject({
          name: "HostProcessingFaultError",
          message: `Tool context pruning source ${foreign.id} is not this Session's input`,
        })
        expect(
          Database.use((db) =>
            db.select().from(ToolPartOutcomeTable).where(eq(ToolPartOutcomeTable.request_part_id, part.id)).get(),
          )?.data,
        ).toMatchObject({ outcome: "completed", output: text })
      } finally {
        SessionPromptOwner.release(owner.authority)
      }
    },
  })
})

test("decoded text attachments participate in the actual tool-result budget while the complete attachment stays readable", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Text attachment context" })
      const user = await source(session.id)
      const bytes = Buffer.from(text.repeat(10))
      const reference = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "原件.txt")
      const file: Message.FilePart = {
        id: Identifier.ascending("part"),
        messageID: user.id,
        sessionID: session.id,
        type: "file",
        mime: "text/plain",
        filename: "原件.txt",
        url: reference.url,
      }
      const { part } = await resultPart(session.id, user.id, "Attached original.", [file])
      const owner = SessionPromptOwner.acquire({
        sessionID: session.id,
        projectID: session.projectID,
        directory: session.directory,
      })
      if (!owner.acquired) throw Error("Expected actual Prompt authority")
      try {
        const before = await Message.toModelProjection(await Session.messages({ sessionID: session.id }), model)
        const raw = before.toolResults.get(part.id)!.result.output
        const expectedProjection = ToolContextPruning.project(raw, policy)
        const accepted = await pruneToolContext({
          sessionID: session.id,
          sourceMessageID: user.id,
          toolResults: before.toolResults,
          model,
          config: Config.Info.parse({ compaction: { tool_result: policy } }),
          abort: new AbortController().signal,
        })
        expect(accepted[0]?.contextPruning).toMatchObject({
          charsBefore: expectedProjection.charsBefore,
          charsAfter: 55,
        })
        const replay = await Message.toModelProjection(await Session.messages({ sessionID: session.id }), model)
        expect(replay.toolResults.get(part.id)?.result.output).toEqual(expectedProjection.output)
        expect(
          await AttachmentStore.readVerifiedReference({
            projectID: Instance.project.id,
            url: reference.url,
            mime: "text/plain",
          }),
        ).toEqual({ reference, bytes })
      } finally {
        SessionPromptOwner.release(owner.authority)
      }
    },
  })
})
