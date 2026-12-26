import { afterEach, expect, spyOn, test } from "bun:test"
import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import { migrateCanonicalConfigText, parseStoredLayer } from "@/config/parse"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { ContextBudget } from "@/session/context-budget"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { SessionEventLog } from "@/session/event-log"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { RequestBudget } from "@/session/request-budget"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const policy: ToolContextPruning.Policy = { threshold_chars: 300, head_chars: 8, tail_chars: 8 }
const defaultReplayPolicy: ToolContextPruning.Policy = { threshold_chars: 8192, head_chars: 4096, tail_chars: 1024 }
const text = "甲🙂".repeat(200)
const markerForText = ToolContextPruning.marker(ToolContextPruning.CURRENT_VERSION, 384, 400)
const expected = "甲🙂".repeat(4) + markerForText + "甲🙂".repeat(4)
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
  test(`replay policy preserves the complete ${length}-code-point result at or under threshold`, () => {
    const output = { type: "text" as const, value: "🙂".repeat(length) }
    expect(ToolContextPruning.project(output, defaultReplayPolicy, ToolContextPruning.CURRENT_VERSION)).toEqual({
      output,
      charsBefore: length,
      charsAfter: length,
    })
  })
}

for (const type of ["text", "error-text"] as const) {
  test(`${type} retains Unicode head and tail with one explicit middle marker`, () => {
    const output = { type, value: text, providerOptions: { test: { marker: "original" } } }
    expect(ToolContextPruning.project(output, policy, ToolContextPruning.CURRENT_VERSION)).toEqual({
      output: { ...output, value: expected },
      charsBefore: 400,
      charsAfter: 16 + Array.from(markerForText).length,
    })
  })
}

test("one shared text budget preserves binary block identity and original block order", () => {
  const media = { type: "image-data" as const, data: "original-image", mediaType: "image/png" }
  const output: ToolResultOutput = {
    type: "content",
    value: [{ type: "text", text: "甲🙂".repeat(100) }, media, { type: "text", text: "AB".repeat(100) }],
  }
  const projected = ToolContextPruning.project(output, policy, ToolContextPruning.CURRENT_VERSION)
  expect(projected).toEqual({
    output: {
      type: "content",
      value: [
        { type: "text", text: "甲🙂".repeat(4) + markerForText },
        media,
        { type: "text", text: "AB".repeat(4) },
      ],
    },
    charsBefore: 400,
    charsAfter: 16 + Array.from(markerForText).length,
  })
  if (projected.output.type !== "content") throw Error("Expected rich result")
  expect(projected.output.value[1]).toBe(media)
})

test("zero head and tail retain the explicit compression marker", () => {
  const zeroMarker = ToolContextPruning.marker(ToolContextPruning.CURRENT_VERSION, 400, 400)
  expect(
    ToolContextPruning.project(
      { type: "text", value: text },
      { threshold_chars: 300, head_chars: 0, tail_chars: 0 },
      ToolContextPruning.CURRENT_VERSION,
    ),
  ).toEqual({
    output: { type: "text", value: zeroMarker },
    charsBefore: 400,
    charsAfter: Array.from(zeroMarker).length,
  })
})

test("current receipts state the omitted size and how to recover it", () => {
  const largePolicy: ToolContextPruning.Policy = { threshold_chars: 400, head_chars: 8, tail_chars: 8 }
  const value = "H".repeat(8) + "m".repeat(984) + "T".repeat(8)
  const marker = ToolContextPruning.marker(ToolContextPruning.CURRENT_VERSION, 984, 1_000)
  const projected = ToolContextPruning.project({ type: "text", value }, largePolicy, ToolContextPruning.CURRENT_VERSION)
  expect(marker).toBe(
    "\n\n[... 984 of 1000 characters omitted from this earlier tool result to save context. " +
      "Call the tool again, narrowing the range when possible, if the omitted content is needed. ...]\n\n",
  )
  expect(projected).toEqual({
    output: { type: "text", value: "H".repeat(8) + marker + "T".repeat(8) },
    charsBefore: 1_000,
    charsAfter: 16 + marker.length,
  })
  expect(
    ToolContextPruning.Receipt.parse({
      version: ToolContextPruning.CURRENT_VERSION,
      actor: "orchestrator",
      policy: largePolicy,
      providerID: "test",
      modelID: "context-pruning",
      charsBefore: 1_000,
      charsAfter: projected.charsAfter,
      timeCreated: 1,
      sourceMessageID: "msg_source",
      promptGeneration: "prt_generation",
    }),
  ).toMatchObject({ version: 2, charsAfter: projected.charsAfter })
})

test("an omitted middle text block is represented by the shared marker between retained rich blocks", () => {
  const first = { type: "image-data" as const, data: "first", mediaType: "image/png" }
  const second = { type: "image-data" as const, data: "second", mediaType: "image/png" }
  const output: ToolResultOutput = {
    type: "content",
    value: [
      { type: "text", text: "HEAD".repeat(5) },
      first,
      { type: "text", text: "middle".repeat(60) },
      second,
      { type: "text", text: "TAIL".repeat(5) },
    ],
  }
  const middleMarker = ToolContextPruning.marker(ToolContextPruning.CURRENT_VERSION, 384, 400)
  expect(ToolContextPruning.project(output, policy, ToolContextPruning.CURRENT_VERSION)).toEqual({
    output: {
      type: "content",
      value: [
        { type: "text", text: "HEADHEAD" + middleMarker },
        first,
        second,
        { type: "text", text: "TAILTAIL" },
      ],
    },
    charsBefore: 400,
    charsAfter: 16 + Array.from(middleMarker).length,
  })
})

test("structured JSON remains a complete typed result", () => {
  const output: ToolResultOutput = { type: "json", value: { original: text } }
  expect(ToolContextPruning.project(output, policy, ToolContextPruning.CURRENT_VERSION)).toEqual({
    output,
    charsBefore: 0,
    charsAfter: 0,
  })
})

test("policy schema reports the exact text-budget constraint", () => {
  const result = ToolContextPruning.Policy.safeParse({ threshold_chars: 40, head_chars: 10, tail_chars: 10 })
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

test("historical pruning follows the source assistant and diagnostics read the same receipts once", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Observation history" })
    const user = await source(sessionID)
    const first = await resultPart(sessionID, user.id, text)
    const original = "b".repeat(400)
    const second = await resultPart(sessionID, user.id, original)
    const charsAfter = Array.from(expected).length
    const receipt = ToolContextPruning.Receipt.parse({
      version: ToolContextPruning.CURRENT_VERSION, actor: "orchestrator", policy,
      providerID: model.providerID, modelID: model.id, sourceMessageID: first.info.id,
      charsBefore: 400, charsAfter, timeCreated: Date.now(), promptGeneration: user.id,
    })
    SessionEventLog.append({
      sessionID, kind: "session_control", refID: `micro-compaction:${first.info.id}`,
      payload: {
        control_kind: ToolContextPruning.CONTROL_KIND,
        part_count: 2, chars_saved: 2 * (400 - charsAfter),
        receipts: { [first.part.id]: receipt, [second.part.id]: receipt },
      },
    })
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const projected = await Message.toModelProjection(await Session.messages({ sessionID }), model)
    const stats = SessionEventLog.evaluateHarnessScorecard(sessionID)
    expect(stats).toMatchObject({
      microCompactionEvents: 1, microCompactionPartsMasked: 1, microCompactionCharsSaved: 400 - charsAfter,
    })
    expect(SessionEventLog.evaluateHarnessScorecard(sessionID, SessionEventLog.list(sessionID))).toEqual(stats)
    using events = spyOn(SessionEventLog, "listAfterLatestKind")
    using projections = spyOn(ToolContextPruning, "project")
    const report = await SessionContextDiagnostics.inspect(sessionID)
    const reads = events.mock.calls.filter(([, options]) => options.controlKind === ToolContextPruning.CONTROL_KIND)
    expect({
      first: projected.toolResults.get(first.part.id)?.result.output,
      second: projected.toolResults.get(second.part.id)?.result.output,
      chars: report.payloadChars.toolOutputChars,
      readChars: report.topToolsByOutputChars[0]?.outputChars,
      active: report.composition.toolDetail.tools.find(entry => entry.tool === "read")?.chars,
      reads: reads.length, projections: projections.mock.calls.length,
    }).toEqual({
      first: { type: "text", value: expected },
      second: { type: "text", value: original },
      chars: expected.length + original.length,
      readChars: expected.length + original.length,
      active: 2 * JSON.stringify({ filePath: "original.txt" }).length + expected.length + original.length,
      reads: 1, projections: 1,
    })
  } })
})

test("append-only projection preserves historical tool results verbatim at the 90% compaction boundary and accepts legacy compaction config keys", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const legacy = {
        compaction: {
          auto: true,
          max_context_tokens: 10_000,
          prune: false,
          tool_result: { threshold_chars: 1024, head_chars: 256, tail_chars: 256 },
        },
      }
      const path = project.path + "/opencorvus.jsonc"
      const migrated = await migrateCanonicalConfigText(JSON.stringify(legacy), path)
      expect(migrated.changed).toBe(true)
      const parsedConfig = Config.Info.parse(parseStoredLayer(migrated.source, path))
      expect(parsedConfig.compaction).toEqual({ auto: true, max_context_tokens: 10_000 })

      const session = await Session.create({ kind: "assistant", title: "Append-only prefix preservation" })
      const user = await source(session.id)
      const largeOutput = "line-payload-".repeat(3_500)
      const first = await resultPart(session.id, user.id, largeOutput)
      const msgs = await Session.messages({ sessionID: session.id })

      const projected = await Message.toModelProjection(msgs, model)

      const budget = ContextBudget.forRequest({ config: parsedConfig, model })
      const estimate = RequestBudget.estimate({ system: ["STATIC_SYSTEM"], messages: projected.messages })
      expect(estimate.totalTokensEst).toBeGreaterThan(budget.limit)
      expect(
        SessionLoop.predictiveCompactionDecision({
          ...budget,
          totalTokensEst: estimate.totalTokensEst,
          systemTokensEst: 10,
          toolSchemaTokensEst: 0,
          messagePayloadTokensEst: estimate.totalTokensEst - 10,
          mediaTokensEst: 0,
          toolSchemaBudgetRatio: 0.5,
        }),
      ).toEqual({ kind: "compact" })

      expect(projected.toolResults.get(first.part.id)?.result.output).toEqual({ type: "text", value: largeOutput })
    },
  })
})
