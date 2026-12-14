import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionEventLog } from "@/session/event-log"
import { ToolPartOutcomeTable, ToolPartProgressTable } from "@/session/session.sql"
import { renderToolFailureCause, type ToolFailureCause } from "@/session/tool-failure-cause"
import { streamingModelMetadata } from "./fixture/streaming-language"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { projectedMcpToolMetadata } from "@/tool/projected-task-tool-runtime-binding"
import { defaultMcpToolProviderName, packageMcpToolProviderName } from "@/expert-squad/provider-names"
import { conversationToolIdentity } from "@opencorvus-ai/transport-protocol"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

for (const source of [
  { name: "command", tool: "bash" },
  { name: "script", tool: "run_script" },
  { name: "default MCP", tool: defaultMcpToolProviderName("default/mcp/browser/tool/get_text"), providerKind: "default-mcp-tool", ref: "default/mcp/browser/tool/get_text" },
  { name: "package MCP", tool: packageMcpToolProviderName("mcp/research/tool/read_text"), providerKind: "package-mcp-tool", ref: "mcp/research/tool/read_text" },
] as const) {
  test.each([undefined, { phase: "stopped", exit: 143 }])(
    `failed ${source.name} reads preserve committed progress and explicit terminal metadata %j across reopen`,
    async (terminalMetadata) => {
      await using project = await memoryProject()
      const receipt = await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Original stopped command progress" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
          agent: "chat", model: { providerID: "test", modelID: "tool-facts" }, time: { created: Date.now() },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"), parentID: user.id, sessionID: session.id,
          role: "assistant", author: "chat", agent: "chat", providerID: "test", modelID: "tool-facts",
          time: { created: Date.now() }, path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const start = Date.now()
        const input = "providerKind" in source
          ? { sessionId: "browser-session", selector: "#min-size-auto" }
          : source.tool === "run_script" ? { code: "console.log(value)" } : { command: "original-command" }
        const running = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id,
          type: "tool", tool: source.tool, callID: "call_stopped_progress",
          state: { status: "running", input, time: { start } },
        })
        if (running.type !== "tool") throw new Error("Canonical running Tool Part required")
        const metadata = "providerKind" in source
          ? projectedMcpToolMetadata({ providerKind: source.providerKind, toolRef: source.ref, providerName: source.tool })!
          : { output: "已观察中文🙂\n", output_bytes: Buffer.byteLength("已观察中文🙂\n"), phase: "running" }
        await Session.appendToolProgress({
          sessionID: session.id, messageID: assistant.id, partID: running.id, metadata: { phase: "started" },
        })
        const progress = await Session.appendToolProgress({
          sessionID: session.id, messageID: assistant.id, partID: running.id, title: "Collecting", metadata,
        })
        expect(progress.part.state).toMatchObject({ status: "running", metadata })
        if ("ref" in source) {
          expect(conversationToolIdentity(source.tool, input, metadata)).toEqual({ kind: "mcp", ref: source.ref })
        }
        const failure: ToolFailureCause = { kind: "MessageAbortedError", name: "MessageAbortedError", message: "Operator stopped this command", originSite: "tool-progress-contract", classification: "llm-activity" }
        const stopped = await Session.updatePart({ ...running, state: {
          status: "error", input: running.state.input, failure,
          ...(terminalMetadata ? { metadata: terminalMetadata } : {}), time: { start, end: start + 1 },
        } })
        if (stopped.type !== "tool") throw new Error("Canonical stopped Tool Part required")
        const expectedMetadata = { ...metadata, ...terminalMetadata }
        expect(stopped.state).toMatchObject({ status: "error", failure, metadata: expectedMetadata })
        if ("ref" in source) {
          expect(conversationToolIdentity(source.tool, input, expectedMetadata)).toEqual({ kind: "mcp", ref: source.ref })
        }
        const facts = Database.use(db => ({
          progress: db.select().from(ToolPartProgressTable).where(eq(ToolPartProgressTable.request_part_id, running.id))
            .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all(),
          outcome: db.select().from(ToolPartOutcomeTable).where(eq(ToolPartOutcomeTable.request_part_id, running.id)).get(),
        }))
        expect(facts.progress.map(row => row.metadata)).toEqual([{ phase: "started" }, metadata])
        expect(facts.outcome!.data).toEqual({
          outcome: "failed", failure, ...(terminalMetadata ? { metadata: terminalMetadata } : {}), time: { end: start + 1 },
        })
        return {
          sessionID: session.id, messageID: assistant.id, partID: running.id, failure, expectedMetadata,
          outcome: facts.outcome!.data, progress: facts.progress.map(({ title, metadata, time_created }) => ({ title, metadata, time_created })),
        }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory: project.path, fn: async () => {
        const restored = await MessageStore.get({ sessionID: receipt.sessionID, messageID: receipt.messageID })
        expect(restored.parts.find(part => part.id === receipt.partID)).toMatchObject({
          type: "tool", state: { status: "error", failure: receipt.failure, metadata: receipt.expectedMetadata },
        })
        const replay = await Message.toModelProjection([restored], streamingModelMetadata)
        const entry = replay.toolResults.get(receipt.partID)
        const target = await Session.create({ kind: "assistant", title: "Imported interruption" })
        await SessionEventLog.importJsonl(target.id, await SessionEventLog.exportJsonl(receipt.sessionID))
        const fork = await Session.fork({ sessionID: receipt.sessionID })
        Database.close()
        for (const copy of [target, fork]) {
          const messages = await Session.messages({ sessionID: copy.id })
          const part = messages.flatMap(m => m.parts).find(p => p.type === "tool")!
          expect(part.state).toMatchObject({ status: "error", failure: receipt.failure, metadata: receipt.expectedMetadata })
          const history = Database.use(db => db.select().from(ToolPartProgressTable)
            .where(eq(ToolPartProgressTable.request_part_id, part.id))
            .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all())
          expect(history.map(({ title, metadata, time_created }) => ({ title, metadata, time_created }))).toEqual(receipt.progress)
          const terminal = Database.use(db => db.select().from(ToolPartOutcomeTable)
            .where(eq(ToolPartOutcomeTable.request_part_id, part.id)).get())
          expect(terminal!.data).toEqual(receipt.outcome)
          const projected = await Message.toModelProjection(messages, streamingModelMetadata)
          expect(projected.toolResults.get(part.id)?.result).toEqual(entry!.result)
        }
        const original = renderToolFailureCause(receipt.failure)
        expect(entry?.result).toMatchObject({
          toolCallId: "call_stopped_progress",
          toolName: source.tool,
          output: {
            type: "error-text",
            value: "providerKind" in source
              ? original
              : original + "\n\nRecorded output before cancellation (partial):\n已观察中文🙂\n",
          },
        })
      } })
    }, 30_000,
  )
}
