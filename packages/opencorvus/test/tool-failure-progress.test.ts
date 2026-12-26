import { afterEach, expect, test } from "bun:test"
import { bridgePeerPart } from "@/orchestrator/protocol/message-bridge"
import { ProtocolStore } from "@/protocol/store"
import { ConversationHistory } from "@/memory/conversation-history"
import { AttachmentStore } from "@/storage/attachment-store"
import { CapabilityRules } from "@/capability/rules"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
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

async function openRequest(root: string) {
  const session = await Session.create({ kind: "assistant", title: "Original stopped command progress" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
    agent: "chat", model: { providerID: "test", modelID: "tool-facts" }, time: { created: Date.now() },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"), parentID: user.id, sessionID: session.id,
    role: "assistant", author: "chat", agent: "chat", providerID: "test", modelID: "tool-facts",
    time: { created: Date.now() }, path: { cwd: root, root }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  const start = Date.now()
  return { session, assistant, start }
}

for (const source of [
  { name: "command", tool: "bash" },
  { name: "script", tool: "run_script" },
  { name: "default MCP", tool: defaultMcpToolProviderName("default/mcp/research/tool/read_text"), mcp: { providerKind: "default-mcp-tool", ref: "default/mcp/research/tool/read_text" } },
  { name: "package MCP", tool: packageMcpToolProviderName("mcp/research/tool/read_text"), mcp: { providerKind: "package-mcp-tool", ref: "mcp/research/tool/read_text" } },
] as const) {
  const mcp = "mcp" in source ? source.mcp : undefined
  test.each([undefined, { phase: "stopped", exit: 143 }])(
    `failed ${source.name} reads preserve committed progress and explicit terminal metadata %j across reopen`,
    async (terminalMetadata) => {
      await using project = await memoryProject()
      const receipt = await Instance.provide({ directory: project.path, fn: async () => {
        const { session, assistant, start } = await openRequest(project.path)
        const input = mcp
          ? { document: "notes.txt" }
          : source.tool === "run_script" ? { code: "console.log(value)" } : { command: "original-command" }
        const running = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id,
          type: "tool", tool: source.tool, callID: "call_stopped_progress",
          state: { status: "running", input, time: { start } },
        })
        if (running.type !== "tool") throw new Error("Canonical running Tool Part required")
        const metadata = mcp
          ? projectedMcpToolMetadata({ providerKind: mcp.providerKind, toolRef: mcp.ref, providerName: source.tool })!
          : { output: "已观察中文🙂\n", output_bytes: Buffer.byteLength("已观察中文🙂\n"), phase: "running" }
        await Session.appendToolProgress({
          sessionID: session.id, messageID: assistant.id, partID: running.id, metadata: { phase: "started" },
        })
        const progress = await Session.appendToolProgress({
          sessionID: session.id, messageID: assistant.id, partID: running.id, title: "Collecting", metadata,
        })
        expect(progress.part.state).toMatchObject({ status: "running", metadata })
        if (mcp) {
          expect(conversationToolIdentity(source.tool, input, metadata)).toEqual({ kind: "mcp", ref: mcp.ref })
        }
        const failure: ToolFailureCause = { kind: "MessageAbortedError", name: "MessageAbortedError", message: "Operator stopped this command", originSite: "tool-progress-contract", classification: "llm-activity" }
        const stopped = await Session.updatePart({ ...running, state: {
          status: "error", input: running.state.input, failure,
          ...(terminalMetadata ? { metadata: terminalMetadata } : {}), time: { start, end: start + 1 },
        } })
        if (stopped.type !== "tool") throw new Error("Canonical stopped Tool Part required")
        const expectedMetadata = { ...metadata, ...terminalMetadata }
        expect(stopped.state).toMatchObject({ status: "error", failure, metadata: expectedMetadata })
        if (mcp) {
          expect(conversationToolIdentity(source.tool, input, expectedMetadata)).toEqual({ kind: "mcp", ref: mcp.ref })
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
            value: mcp
              ? original
              : original + "\n\nRecorded output before cancellation (partial):\n已观察中文🙂\n",
          },
        })
      } })
    }, 30_000,
  )
}

test("late progress preserves each settled tool and the current parallel call in the live protocol", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant, start } = await openRequest(project.path)
    const owner = { sessionID: session.id, messageID: assistant.id }
    const input = { code: "return 1" }
    const running = await Promise.all(["failure", "success", "cancel", "next"].map(async callID => {
      const partID = Identifier.ascending("part")
      await Session.updatePart({
        ...owner, id: partID, type: "tool", tool: "run_script", callID,
        state: { status: "running", input, time: { start } },
      })
      return (await Session.appendToolProgress({ ...owner, partID, metadata: { output: callID } })).part
    }))
    const time = { start, end: start + 1 }
    const failure: ToolFailureCause = {
      kind: "tool-execution", name: "Error", message: "after write", originSite: "run_script", classification: "tool-execution",
    }
    const cancelled: ToolFailureCause = {
      kind: "MessageAbortedError", name: "MessageAbortedError", message: "stopped", originSite: "run_script", classification: "llm-activity",
    }
    const settled = await Promise.all([
      Session.updatePart({ ...running[0]!, state: { status: "error", input, time, failure } }),
      Session.updatePart({ ...running[1]!, state: { status: "completed", input, time, output: "1", title: "result", metadata: {} } }),
      Session.updatePart({ ...running[2]!, state: { status: "error", input, time, failure: cancelled } }),
    ])
    const latest = new Map<string, Message.ToolPart["state"]>()
    const stop = ProtocolStore.subscribeEvents(event => {
      const part = event.payload?.part as Message.ToolPart | undefined
      if (part?.messageID === assistant.id && part.type === "tool") latest.set(part.callID, part.state)
    })
    try {
      for (const part of [...settled, ...running]) bridgePeerPart(part)
      await stop.drain()
      expect(Object.fromEntries(latest)).toMatchObject({
        failure: { status: "error", failure, metadata: { output: "failure" } },
        success: { status: "completed", output: "1" },
        cancel: { status: "error", failure: cancelled },
        next: { status: "running", metadata: { output: "next" } },
      })
    } finally {
      stop()
    }
  } })
})

test.each(["progress", "outcome"])("a failed script keeps committed originals from %s across reopen and copy", async (source) => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant, start } = await openRequest(project.path)
    const projectID = Instance.project.id
    const partID = Identifier.ascending("part")
    const owner = { sessionID: session.id, messageID: assistant.id }
    const a = await AttachmentStore.write(projectID, Buffer.from([1, 0, 2]), "application/octet-stream", "same.bin")
    const b = await AttachmentStore.write(projectID, Buffer.from([2, 0, 1, 3]), "application/octet-stream", "same.bin")
    const filePath = "proof/印版.bin"
    const input = {
      allow_mutations: true,
      code: `await tools.write({filePath:"${filePath}",attachmentUrl:"${a.url}"})
        await tools.write({filePath:"note.txt",content:"note"})
        await tools.write({filePath:"${filePath}",attachmentUrl:"${b.url}",expectedAttachmentUrl:"${a.url}"})
        throw new Error("after writes")`,
    }
    let latest: Record<string, unknown> | undefined
    const ctx: Tool.Context = {
      ...owner, callID: "save", agent: "chat", messages: [], abort: new AbortController().signal,
      metadata({ metadata }) { latest = metadata },
      executionSurface: Tool.executionSurface(["write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: project.path },
    }
    const running = await Session.updatePart({
      ...owner, id: partID, type: "tool", tool: "run_script", callID: ctx.callID!,
      state: { status: "running", input, time: { start } },
    })
    await expect((await RunScriptTool.init()).execute(input, ctx)).rejects.toThrow("after writes")
    const files = latest?.files
    if (!Array.isArray(files)) throw new Error("Expected committed comparisons in final progress")
    await Session.appendToolProgress({ ...owner, partID, metadata: { files: files.slice(0, 1) } })
    if (source === "progress") await Session.appendToolProgress({ ...owner, partID, metadata: latest })
    if (running.type !== "tool") throw new Error("Expected a running tool part")
    await Session.updatePart({ ...running, state: {
      status: "error", input, time: { start, end: Date.now() }, metadata: source === "progress" ? { phase: "stopped" } : latest,
      failure: { kind: "tool-execution", name: "Error", message: "after writes", originSite: "run_script", classification: "tool-execution" },
    } })
    const fork = await Session.fork({ sessionID: session.id })
    const imported = await Session.create({ kind: "assistant", title: "Recovered" })
    await SessionEventLog.importJsonl(imported.id, await SessionEventLog.exportJsonl(session.id))
    Database.close()
    for (const copy of [session, fork, imported]) {
      const part = (await Session.messages({ sessionID: copy.id })).flatMap(m => m.parts).find(p => p.type === "tool")!
      expect(Message.observedFileChanges(part)?.map(c => c.fileIndex)).toEqual([0, 1, 2])
      const page = ConversationHistory.readContext({ projectId: projectID, messageID: part.messageID, before: 0, after: 0 })
      const refs = page?.messages[0]?.attachmentRefs
      expect(refs).toMatchObject([
        { role: "after", fileIndex: 0, filePath, url: a.url, bytes: 3 },
        { role: "before", fileIndex: 2, filePath, url: a.url, bytes: 3 },
        { role: "after", fileIndex: 2, filePath, url: b.url, bytes: 4 },
      ])
      expect(ConversationHistory.resolveAttachmentLocator(refs![1]!.locator!, projectID)).toMatchObject({ url: a.url })
    }
    for (const scope of [projectID, undefined]) {
      expect(AttachmentStore.collectReferencedShas(scope).get(projectID)).toEqual(new Set([a.sha, b.sha]))
    }
  } })
}, 30_000)

test("reentrant progress completes the leading write before the latest pending value", async () => {
  const events: string[] = []
  const sink = new ToolLiveMetadataSink<number>(async (value) => {
    events.push(`start ${value}`)
    if (value === 1) {
      sink.update(2)
      sink.update(3)
    }
    await Promise.resolve()
    events.push(`end ${value}`)
  })
  sink.update(1)
  await sink.flush()
  sink.update(4)
  await sink.close()
  expect(events).toEqual(["start 1", "end 1", "start 3", "end 3", "start 4", "end 4"])
})

test("a rejected write without a reason remains rejected through flush and close", async () => {
  const sink = new ToolLiveMetadataSink<string>(() => Promise.reject())
  sink.update("deadline")
  const flush = await Promise.allSettled([sink.flush()])
  const close = await Promise.allSettled([sink.close()])
  expect([...flush, ...close]).toEqual([
    { status: "rejected", reason: undefined },
    { status: "rejected", reason: undefined },
  ])
})

test("titleless progress advances once per stored value across a writer clock change", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant, start } = await openRequest(project.path)
    const owner = { sessionID: session.id, messageID: assistant.id, partID: Identifier.ascending("part") }
    await Session.updatePart({
      id: owner.partID, sessionID: session.id, messageID: assistant.id,
      type: "tool", tool: "bash", callID: "call_clock",
      state: { status: "running", input: { command: "example" }, time: { start } },
    })
    const prior = Date.now() + 60_000
    Database.immediateTransaction(db => db.insert(ToolPartProgressTable).values({
      id: Identifier.create("part", false, prior), request_part_id: owner.partID,
      metadata: { output: "first" }, time_created: prior,
    }).run())
    Database.close()
    const progress = await Session.appendToolProgress({ ...owner, metadata: { output: "second", description: undefined } })
    expect(progress).toMatchObject({ persisted: true, part: { state: { metadata: { output: "second" } } } })
    await Session.appendToolProgress({ ...owner, metadata: { output: "second" } })
    await Session.appendToolProgress({ ...owner, metadata: { output: "third" } })
    await Session.appendToolProgress({ ...owner, metadata: { output: "third", detail: undefined } })
    const history = Database.use(db => db.select().from(ToolPartProgressTable)
      .where(eq(ToolPartProgressTable.request_part_id, owner.partID))
      .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all())
    expect(history.map(row => row.metadata)).toEqual([{ output: "first" }, { output: "second" }, { output: "third" }])
    const fork = await Session.fork({ sessionID: session.id })
    Database.close()
    for (const copy of [session, fork]) {
      const tool = (await Session.messages({ sessionID: copy.id })).flatMap(m => m.parts).find(p => p.type === "tool")
      expect(tool).toMatchObject({ state: { status: "running", metadata: { output: "third" } } })
    }
  } })
}, 30_000)

test("stopped progress preserves diagnostic receipts across legacy rows, archive import and fork", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant, start } = await openRequest(project.path)
    const url = "data:text/plain;base64,SGVsbG8="
    const note = "inline_binary_omitted(kind=data_url offset=0 media=text/plain payload_chars=8)"
    const input = { command: "echo " + url }
    const owner = { sessionID: session.id, messageID: assistant.id, partID: Identifier.ascending("part") }
    const running = await Session.updatePart({
      id: owner.partID, sessionID: session.id, messageID: assistant.id,
      type: "tool", tool: "bash", callID: "call_progress_data",
      state: { status: "running", input, time: { start } },
    })
    if (running.type !== "tool") throw new Error("Expected tool request")
    const live = await Session.appendToolProgress({ ...owner, title: url, metadata: { detail: [url] } })
    expect(live.part.state).toMatchObject({ title: note, metadata: { detail: [note] } })
    Database.immediateTransaction(db => db.insert(ToolPartProgressTable).values({
      id: Identifier.ascending("part"), request_part_id: owner.partID,
      metadata: { output: url, phase: "working" }, time_created: Date.now(),
    }).run())
    await Session.updatePart({ ...running, state: {
      status: "error", input, metadata: { phase: "stopped" }, time: { start, end: Date.now() },
      failure: { kind: "MessageAbortedError", name: "MessageAbortedError", message: "Operator stopped",
        originSite: "tool-progress-contract", classification: "llm-activity" },
    } })
    const lines = (await SessionEventLog.exportJsonl(session.id)).split("\n")
    const first = JSON.parse(lines[0]!)
    const progress = first.payload._rollout_hydration.messages[1].tool_requests[0].progress
    expect(progress).toMatchObject([{ title: note, metadata: { detail: [note] } }, { metadata: { output: note } }])
    progress[1].metadata.output = url
    lines[0] = JSON.stringify(first)
    const target = await Session.create({ kind: "assistant", title: "Imported older progress" })
    await SessionEventLog.importJsonl(target.id, lines.join("\n"))
    const fork = await Session.fork({ sessionID: session.id })
    Database.close()
    for (const copy of [target, fork]) {
      const tool = (await Session.messages({ sessionID: copy.id })).flatMap(m => m.parts).find(p => p.type === "tool")!
      expect(tool.state).toMatchObject({ status: "error", input, metadata: { output: note, phase: "stopped" } })
      const rows = Database.use(db => db.select().from(ToolPartProgressTable)
        .where(eq(ToolPartProgressTable.request_part_id, tool.id))
        .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all())
      expect(rows.map(row => row.metadata)).toEqual([{ detail: [note] }, { output: note, phase: "working" }])
    }
  } })
}, 30_000)
