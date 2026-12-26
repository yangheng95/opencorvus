import { afterEach, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import sharp from "sharp"
import { Identifier } from "@/id/id"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { toolResultFileParts } from "@/tool/result-attachment-materialization"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionEventLog } from "@/session/event-log"
import { RequestBudget } from "@/session/request-budget"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const model = {
  id: "gpt-5", providerID: "openai", name: "MCP protocol facts",
  api: { id: "gpt-5", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
  limit: { context: 256_000, input: 240_000, output: 4096 },
  capabilities: {
    attachment: true, toolcall: true, reasoning: false, temperature: true, interleaved: false,
    input: { text: true, image: true, audio: false, video: false, pdf: true },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  options: {}, headers: {}, status: "active", release_date: "2026-12-11",
} as Provider.Model

const policy = ToolContextPruning.Policy.parse({ threshold_chars: 512, head_chars: 0, tail_chars: 0 })
const version = ToolContextPruning.CURRENT_VERSION
const longText = "文🙂".repeat(350)
const metadata = (is_error: boolean) => ({ mcp_tool_result: { is_error } })
const messages = (output: ToolResultOutput): ModelMessage[] => [{
  role: "tool", content: [{ type: "tool-result", toolName: "mcp_receipt", toolCallId: "call_source", output }],
}]
function result(input: ModelMessage[]): ToolResultOutput {
  const message = input[0]
  if (message.role !== "tool") throw Error("Expected the original tool participant")
  const part = message.content[0]
  if (part.type !== "tool-result") throw Error("Expected the original tool result")
  return part.output
}

for (const is_error of [false, true]) {
  test(`live MCP isError=${is_error} reaches the provider as a producer fact`, async () => {
    const output = await Message.toolResultToModelOutput({ toolCallId: "call_source", output: {
      output: "same opaque receipt", metadata: { ...metadata(is_error), privatePath: "producer-owned-only" },
    } }, model)
    expect(output).toEqual({
      type: is_error ? "error-text" : "text", value: "same opaque receipt", providerOptions: metadata(is_error),
    })
    const encoded = await ProviderTransform.message(messages(output), model)
    expect(result(encoded)).toEqual({
      type: is_error ? "error-text" : "text", value: `MCP isError=${is_error}\n\nsame opaque receipt`, providerOptions: undefined,
    })
    expect(await ProviderTransform.message(encoded, model)).toEqual(encoded)
    expect(RequestBudget.estimate({ messages: messages(output) }).totalTokensEst)
      .toBeGreaterThanOrEqual(RequestBudget.estimate({ messages: encoded }).totalTokensEst)
  })

  test(`an empty MCP isError=${is_error} result still carries its explicit outcome`, async () => {
    const output = await Message.toolResultToModelOutput({ output: "", metadata: metadata(is_error) }, model)
    expect(result(await ProviderTransform.message(messages(output), model))).toEqual({
      type: is_error ? "error-text" : "text", value: `MCP isError=${is_error}`, providerOptions: undefined,
    })
  })

  for (const text of ["", "same opaque receipt", longText]) {
    const pruned = text === longText
    test(`MCP isError=${is_error} preserves real image pixels with ${pruned ? "pruned text" : text ? "text" : "image-only"} content`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        const png = await sharp({ create: {
          width: 1, height: 1, channels: 3, background: { r: 31, g: 97, b: 183 },
        } }).png().toBuffer()
        const materialized = await materializeMcpToolResult({ projectID: Instance.project.id, result: {
          isError: is_error,
          content: [...(text ? [{ type: "text" as const, text }] : []), {
            type: "image", mimeType: "image/png", data: png.toString("base64"),
          }],
        } })
        const output = await Message.toolResultToModelOutput({
          output: materialized.text, metadata: materialized.metadata,
          attachments: toolResultFileParts(materialized.attachments, {
            sessionID: Identifier.ascending("session"), messageID: Identifier.ascending("message") }),
        }, model)
        const projected = ToolContextPruning.project(output, policy, version)
        const encoded = await ProviderTransform.message(messages(projected.output), model)
        const actual = result(encoded)
        if (actual.type !== "content") throw Error("Expected the original typed rich content")
        const reference = materialized.attachments[0]!
        const locator = `[model-image-input] Tool attachment 1 -> image 1; ref=${reference.url}; upright 1x1 px`
        const body = [text, locator].filter(Boolean).join("\n\n")
        const chars = Array.from(body).length
        const retained = pruned ? ToolContextPruning.marker(version, chars, chars) : body
        expect(actual.value[0]).toEqual({ type: "text", text: `MCP isError=${is_error}\n\n${retained}` })
        const image = actual.value[1]
        if (image.type !== "file" || image.data.type !== "data" || typeof image.data.data !== "string") {
          throw Error("Expected the original prepared image")
        }
        expect(await sharp(Buffer.from(image.data.data, "base64")).removeAlpha().raw().toBuffer())
          .toEqual(Buffer.from([31, 97, 183]))
        expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: reference.url, mime: reference.mime })).bytes)
          .toEqual(png)
        expect(await ProviderTransform.message(encoded, model)).toEqual(encoded)
        expect(RequestBudget.estimate({ messages: messages(projected.output) }).totalTokensEst)
          .toBeGreaterThanOrEqual(RequestBudget.estimate({ messages: encoded }).totalTokensEst)
      } })
    })
  }

  test(`canonical MCP isError=${is_error} survives a persisted zero-head zero-tail pruning receipt replay`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Canonical MCP result" })
      const user = Message.User.parse(await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "work",
        model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() },
      }))
      const assistant = Message.Assistant.parse(await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: session.id, parentID: user.id, role: "assistant", author: "work", agent: "work",
        time: { created: Date.now() }, providerID: model.providerID, modelID: model.id,
        path: { cwd: Instance.directory, root: Instance.worktree }, cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      }))
      const text = longText
      const part = Message.ToolPart.parse(await Session.updatePart({
        id: Identifier.ascending("part"), messageID: assistant.id, sessionID: session.id, type: "tool",
        tool: "mcp_receipt", callID: "call_source", state: { status: "completed", input: {}, output: text,
          title: "Receipt", metadata: metadata(is_error), time: { start: Date.now(), end: Date.now() + 1 } },
      }))
      const original = await Message.toModelProjection(await Session.messages({ sessionID: session.id }), model)
      expect(original.toolResults.get(part.id)!.result.output)
        .toEqual(await Message.toolResultToModelOutput({ output: text, metadata: metadata(is_error) }, model))
      const chars = Array.from(text).length
      const marker = ToolContextPruning.marker(version, chars, chars)
      const receipt = ToolContextPruning.Receipt.parse({
        version, actor: "orchestrator", policy, providerID: model.providerID, modelID: model.id,
        charsBefore: chars, charsAfter: Array.from(marker).length, timeCreated: Date.now(),
        sourceMessageID: assistant.id, promptGeneration: "mcp-result-replay",
      })
      SessionEventLog.append({
        sessionID: session.id, kind: "session_control", refID: part.id,
        payload: { control_kind: ToolContextPruning.CONTROL_KIND, receipts: { [part.id]: receipt } },
      })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const restored = await Session.create({ kind: "assistant", title: "Imported MCP result" })
      await SessionEventLog.importJsonl(restored.id, await SessionEventLog.exportJsonl(session.id))
      const fork = await Session.fork({ sessionID: restored.id })
      const projected = await Promise.all([session, restored, fork].map(async owner => {
        const history = await Session.messages({ sessionID: owner.id })
        const tool = history.flatMap(msg => msg.parts).find(p => p.type === "tool")
        if (tool?.type !== "tool") throw new Error("Expected the copied MCP invocation")
        const lookup = MessageStore.toolPartByCall({
          sessionID: owner.id, messageID: tool.messageID, callID: tool.callID,
        })
        const persisted = await MessageStore.part({
          sessionID: owner.id, messageID: tool.messageID, partID: tool.id,
        })
        if (!lookup || persisted?.type !== "tool") throw new Error("Expected a persisted tool invocation by call and part")
        expect(persisted).toEqual(lookup)
        expect(lookup).toMatchObject({ id: tool.id, orderKey: tool.orderKey, state: { output: text } })
        expect(tool.contextPruning).toMatchObject({ sourceMessageID: tool.messageID, charsBefore: chars })
        expect(tool.state).toMatchObject({ status: "completed", output: text, metadata: metadata(is_error) })
        return (await Message.toModelProjection(history, model)).toolResults.get(tool.id)!.result.output
      }))
      const prunedOutput = projected[0]!
      expect(projected).toEqual([prunedOutput, prunedOutput, prunedOutput])
      expect(prunedOutput).toEqual({
        type: is_error ? "error-text" : "text",
        value: marker,
        providerOptions: metadata(is_error),
      })
      expect(result(await ProviderTransform.message(messages(prunedOutput), model))).toEqual({
        type: is_error ? "error-text" : "text",
        value: `MCP isError=${is_error}\n\n${marker}`,
        providerOptions: undefined,
      })
      expect(await MessageStore.part({ sessionID: session.id, messageID: assistant.id, partID: part.id }))
        .toMatchObject({ state: { status: "completed", output: text, metadata: metadata(is_error) } })
    } })
  })
}

for (const type of ["json", "error-json"] as const) {
  test(`final ${type} framing preserves the complete structured value`, async () => {
    const output: ToolResultOutput = { type, value: { receipt: "opaque", rows: [1, 2] }, providerOptions: metadata(true) }
    expect(result(await ProviderTransform.message(messages(output), model))).toEqual({
      type, value: { ...metadata(true), output: { receipt: "opaque", rows: [1, 2] } }, providerOptions: undefined,
    })
  })
}

test("final denied framing preserves the real denial reason", async () => {
  const output: ToolResultOutput = { type: "execution-denied", reason: "Original denied operation", providerOptions: metadata(true) }
  expect(result(await ProviderTransform.message(messages(output), model))).toEqual({
    type: "execution-denied", reason: "MCP isError=true\n\nOriginal denied operation", providerOptions: undefined,
  })
})
