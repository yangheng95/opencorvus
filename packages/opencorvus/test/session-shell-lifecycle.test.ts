import { afterEach, expect, spyOn, test } from "bun:test"
import { fn } from "@opencorvus-ai/util/fn"
import { Hono } from "hono"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionTable, ToolPartProgressTable } from "@/session/session.sql"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, and, eq } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { LIVE_OUTPUT_PREVIEW_BYTES } from "@/tool/live-metadata-sink"
import { SessionPrompt } from "@/session/prompt"
import { SessionShell } from "@/session/shell-exec"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)
const model = { providerID: "test", modelID: "real-user-shell-lifecycle" }

async function occurrenceView(sessionID: string, inputMessageID: string) {
  const app = new Hono().route("/session", SessionRoutes())
  app.onError(serverErrorResponse)
  const response = await app.request(`/session/${sessionID}/conversation`, {
    headers: { "x-opencorvus-directory": Instance.directory },
  })
  expect(response.status).toBe(200)
  const body = await response.json() as { agentView: { sessions: Array<{ inputMessageID: string; status: string }> } }
  return body.agentView.sessions.find((entry) => entry.inputMessageID === inputMessageID)
}

function lifecycle(sessionID: string, inputMessageID: string) {
  return ProtocolStore.latestSessionOccurrenceEvent(sessionID, "agent.execution.lifecycle", inputMessageID)?.payload?.status
}

test("successive real user commands publish completed occurrences with their actual final messages", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    const session = await Session.create({ kind: "assistant", title: "Observed shell lifecycles" })
    const completed: Array<{ inputMessageID: string; finalMessageID: string; exit: number }> = []
    for (const exit of [7, 0]) {
      const messageID = Identifier.ascending("message")
      const command = `\n  echo 原始输入🙂\necho 第二行\nexit ${exit}\n`
      const result = await SessionShell.shell({ sessionID: session.id, messageID, agent: "chat", model, command })
      const originalInput = (await Session.messages({ sessionID: session.id })).find(message => message.info.id === messageID)
      expect(originalInput?.parts.filter(part => part.type === "text").map(part => part.text)).toEqual([command])
      expect(result.parts[0]).toMatchObject({ type: "tool", state: {
        status: "completed",
        metadata: { exit },
      } })
      const part = result.parts[0]
      if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Completed original shell required")
      const streams = JSON.parse(shellCommandOutput(part.state.output, exit))
      expect({ ...streams, stdout: streams.stdout.replaceAll("\r\n", "\n") }).toEqual({
        stdout: "原始输入🙂\n第二行\n",
        stderr: "",
      })
      completed.push({ inputMessageID: messageID, finalMessageID: result.info.id, exit })
      expect(await occurrenceView(session.id, messageID)).toMatchObject({ inputMessageID: messageID, status: "completed" })
      expect(lifecycle(session.id, messageID)).toEqual({ type: "terminal", reason: "completed", final_message_id: result.info.id })
    }
    expect(completed.map(({ inputMessageID }) => lifecycle(session.id, inputMessageID))).toEqual(
      completed.map(({ finalMessageID }) => ({ type: "terminal", reason: "completed", final_message_id: finalMessageID })),
    )
  } })
}, 30_000)

test("a real shell retains its exit and one terminal time across a wall clock rollback", async () => {
  await using project = await memoryProject()
  const inputID = Identifier.ascending("message")
  const saved = await Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    const session = await Session.create({ kind: "assistant", title: "Command clock correction" })
    const append = Session.appendToolProgress
    using clock = spyOn(Date, "now")
    let start = 0
    using observed = spyOn(Session, "appendToolProgress").mockImplementation(fn(append.schema, async (input) => {
      const result = await append.force(input)
      if (input.sessionID === session.id && input.metadata?.exit === 7) {
        start = result.part.state.time.start
        clock.mockReturnValue(start - 5000)
      }
      return result
    }))
    const response = await SessionShell.shell({
      sessionID: session.id, messageID: inputID, agent: "chat", model, command: "echo receipt && exit 7",
    })
    expect(start).toBeGreaterThan(0)
    const expected = {
      info: { id: response.info.id, finish: "stop", time: { completed: start + 1 } },
      parts: [{ type: "tool", state: { status: "completed", metadata: { exit: 7 }, time: { start, end: start + 1 } } }],
    }
    expect(response).toMatchObject(expected)
    return { sessionID: session.id, expected }
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory: project.path, fn: async () => {
    const result = (await Session.messages({ sessionID: saved.sessionID })).find((message) => message.info.id === saved.expected.info.id)
    expect(result).toMatchObject(saved.expected)
    const history = Database.use((db) => db.select().from(ProtocolEventTable).where(and(
      eq(ProtocolEventTable.aggregate_type, "session"),
      eq(ProtocolEventTable.aggregate_id, saved.sessionID),
      eq(ProtocolEventTable.type, "agent.execution.lifecycle"),
    )).orderBy(ProtocolEventTable.seq).all())
    expect(history.map((event) => event.payload?.status)).toEqual([
      { type: "streaming" },
      { type: "terminal", reason: "completed", final_message_id: saved.expected.info.id },
    ])
    expect(history[1]!.emitted_at).toBeLessThan(history[0]!.emitted_at)
    expect(lifecycle(saved.sessionID, inputID)).toEqual({
      type: "terminal", reason: "completed", final_message_id: saved.expected.info.id,
    })
  } })
}, 60_000)

test.each(["operator", "shutdown"] as const)("a real running user command retains its %s stop disposition", async (mode) => {
  await using project = await memoryProject()
  await fs.writeFile(path.join(project.path, "owned-command.cjs"),
    "require('fs').writeFileSync('started.txt', 'ready'); console.log('COMMAND_READY'); setInterval(() => {}, 1000)\n")
  await Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    const session = await Session.create({ kind: "assistant", title: "Running shell lifecycle" })
    const cancellation = mode === "operator"
      ? { actor: "user", source: "session.abort", requestID: "stop-owned-command" }
      : { actor: "runtime", source: "process.shutdown", requestID: expect.any(String) }
    const messageID = Identifier.ascending("message")
    const execution = SessionShell.shell({ sessionID: session.id, messageID, agent: "chat", model,
      command: `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} owned-command.cjs`,
    })
    try {
      const deadline = Date.now() + 10_000
      while ((await fs.readFile(path.join(project.path, "started.txt"), "utf8").catch(() => "")) !== "ready") {
        if (Date.now() >= deadline) throw new Error("Original command readiness deadline exceeded")
        await Bun.sleep(20)
      }
      expect(await occurrenceView(session.id, messageID)).toMatchObject({ inputMessageID: messageID, status: "running" })
      expect(lifecycle(session.id, messageID)).toEqual({ type: "streaming" })
    } finally {
      if (mode === "operator") {
        await SessionPrompt.cancel(session.id, project.path, {
          actor: "user", source: "session.abort", surface: "session.shell", requestID: "stop-owned-command",
          reason: "Operator stopped the original command", targetSessionID: session.id,
        })
        await execution
      } else {
        const { terminateCurrentProcessOwnedExecution } = await import("@/engine/writer")
        const [shutdown] = await Promise.allSettled([
          terminateCurrentProcessOwnedExecution({ reason: "Close a running user command" }),
          execution,
        ])
        if (shutdown.status === "rejected") throw shutdown.reason
        shutdown.value.releaseHandoff()
      }
    }
    expect(await occurrenceView(session.id, messageID)).toMatchObject({ inputMessageID: messageID, status: "skipped" })
    expect(lifecycle(session.id, messageID)).toMatchObject({ type: "terminal", reason: "aborted" })
    const stopped = await execution
    expect(stopped.info).toMatchObject({
      role: "assistant", finish: "error", error: { name: "MessageAbortedError", data: {
        cancellation,
      } },
    })
    expect(stopped.parts[0]).toMatchObject({ type: "tool", state: {
      status: "error", failure: { kind: "MessageAbortedError", name: "MessageAbortedError", data: {
        canonical_error_metadata: { cancellation },
      } }, metadata: { output: expect.stringContaining("COMMAND_READY"), exit: expect.any(Number) },
    } })
    const next = await SessionShell.shell({ sessionID: session.id, agent: "chat", model, command: "exit 0" })
    if (next.info.role !== "assistant") throw new Error("Next original shell assistant required")
    expect(lifecycle(session.id, next.info.parentID)).toMatchObject({ type: "terminal", reason: "completed", final_message_id: next.info.id })
    expect(lifecycle(session.id, messageID)).toMatchObject({ type: "terminal", reason: "aborted", final_message_id: stopped.info.id })
  } })
}, 30_000)

test("parallel Projects retain each completed user command's exact lifecycle", async () => {
  await using first = await memoryProject("shell-lifecycle-first")
  await using second = await memoryProject("shell-lifecycle-second")
  const results = await Promise.all([first, second].map(project => Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    const session = await Session.create({ kind: "assistant", title: "Independent shell lifecycle" })
    const result = await SessionShell.shell({ sessionID: session.id, agent: "chat", model, command: "exit 0" })
    if (result.info.role !== "assistant") throw new Error("Original shell assistant required")
    return { projectID: session.projectID, observed: lifecycle(session.id, result.info.parentID),
      expected: { type: "terminal", reason: "completed", final_message_id: result.info.id } }
  } })))
  expect(results.map(result => result.observed)).toEqual(results.map(result => result.expected))
  expect(new Set(results.map(result => result.projectID)).size).toBe(2)
}, 30_000)

function progressOf(partID: string) {
  return Database.use(db => db.select().from(ToolPartProgressTable)
    .where(eq(ToolPartProgressTable.request_part_id, partID))
    .orderBy(ToolPartProgressTable.time_created, ToolPartProgressTable.id).all())
}

test("a user command stores emitted data as a verified project file and keeps its observed exit", async () => {
  await using project = await memoryProject("shell-inline-output")
  await using target = await memoryProject("shell-inline-replay")
  await fs.writeFile(path.join(project.path, "payload.cjs"),
    "process.stdout.write('data:text/plain;base64,' + Buffer.from('original 中文').toString('base64'))")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "File-producing command" })
    const messageID = Identifier.ascending("message")
    const result = await SessionShell.shell({
      sessionID: session.id, messageID, agent: "chat", model,
      command: `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} payload.cjs`,
    })
    expect(result.info).toMatchObject({ finish: "stop" })
    const part = result.parts[0]
    if (part?.type !== "tool" || part.state.status !== "completed") throw Error("Expected completed shell")
    const originalOutput = part.state.output
    const emitted = Buffer.from("original 中文")
    const outputBytes = Buffer.byteLength("data:text/plain;base64," + emitted.toString("base64"))
    expect(part.state.metadata).toMatchObject({ exit: 0, output_bytes: outputBytes })
    const { stdout, stderr } = JSON.parse(shellCommandOutput(part.state.output, 0))
    expect(stderr).toBe("")
    const stored = await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: stdout, mime: "text/plain" })
    expect(stored.bytes).toEqual(emitted)
    expect(progressOf(part.id).at(-1)?.metadata).toMatchObject({
      output: expect.stringContaining("inline_binary_omitted"), exit: 0, output_bytes: outputBytes,
    })
    expect(part.state.attachments).toMatchObject([{
      sessionID: session.id, messageID: part.messageID, url: stdout, presentation: "attachment-index",
    }])
    const archive = await SessionEventLog.exportJsonl(session.id)
    Database.immediateTransaction(db => db.delete(SessionTable).where(eq(SessionTable.id, session.id)).run())
    await Instance.provide({ directory: target.path, fn: async () => {
      const imported = await Session.create({ kind: "assistant", title: "Shell replay" })
      await SessionEventLog.importJsonl(imported.id, archive)
      const fork = await Session.fork({ sessionID: imported.id })
      const replay = await Session.create({ kind: "assistant", title: "Re-exported" })
      await SessionEventLog.importJsonl(replay.id, await SessionEventLog.exportJsonl(fork.id))
      Database.close()
      const local = AttachmentStore.describe(imported.projectID, emitted, "text/plain").reference
      for (const copy of [imported, fork, replay]) {
        const tool = (await Session.messages({ sessionID: copy.id })).flatMap(m => m.parts).find(p => p.type === "tool")!
        expect(tool.state).toMatchObject({
          status: "completed", output: originalOutput, metadata: { exit: 0, output_bytes: outputBytes },
          attachments: [{
            sessionID: copy.id, messageID: tool.messageID, type: "file", url: local.url,
            mime: "text/plain", presentation: "attachment-index",
          }],
        })
        const file = await AttachmentStore.readVerifiedReference({ projectID: copy.projectID, url: local.url })
        expect(file.bytes).toEqual(emitted)
      }
    } })
  } })
}, 60_000)

test("a real command keeps default-typed text files and a partial example in the same result", async () => {
  await using project = await memoryProject("shell-output-examples")
  const stdout = "data:;base64,SGVsbG8= then data:text/plain;base64,a then data:;charset=UTF-8;base64,5Lit5paH"
  await fs.writeFile(path.join(project.path, "example.cjs"), `process.stdout.write(${JSON.stringify(stdout)})`)
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Output example" })
    const result = await SessionShell.shell({
      sessionID, agent: "chat", model, command: `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} example.cjs`,
    })
    expect(result.info).toMatchObject({ finish: "stop" })
    Database.close()
    const tool = (await Session.messages({ sessionID })).flatMap(m => m.parts).find(p => p.type === "tool")!
    if (tool.state.status !== "completed") throw Error("Expected the original command result")
    expect(tool.state.metadata).toMatchObject({ exit: 0, output_bytes: Buffer.byteLength(stdout) })
    const files = tool.state.attachments!
    expect(await Promise.all(files.map(async file =>
      (await AttachmentStore.readVerifiedReference({ projectID, url: file.url, mime: "text/plain" })).bytes.toString(),
    ))).toEqual(["Hello", "中文"])
    const body = JSON.parse(shellCommandOutput(tool.state.output, 0))
    expect(body).toEqual({
      stdout: `${files[0]!.url} then inline_binary_omitted(kind=data_url offset=${JSON.stringify({ stdout, stderr: "" }, null, 2).indexOf("data:text/plain")} media=text/plain payload_chars=1) then ${files[1]!.url}`,
      stderr: "",
    })
  } })
}, 60_000)

test("chunked user commands retain exact streams and bounded durable progress", async () => {
  await using project = await memoryProject("shell-chunked-output")
  await fs.writeFile(path.join(project.path, "streams.cjs"), [
    "let i = 0",
    "function write() {",
    "  process.stdout.write('line'.repeat(2000))",
    "  if (++i < 16) setTimeout(write, 12)",
    "  else { process.stderr.write('终点🙂'); process.exitCode = 7 }",
    "}",
    "write()",
  ].join("\n"))
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Long user command" })
    const result = await SessionShell.shell({
      sessionID: session.id, agent: "chat", model,
      command: `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} streams.cjs`,
    })
    const part = result.parts[0]
    if (part?.type !== "tool" || part.state.status !== "completed") throw Error("Expected completed command")
    const stdout = "line".repeat(32_000)
    const stderr = "终点🙂"
    const bytes = Buffer.byteLength(stdout + stderr)
    expect(JSON.parse(shellCommandOutput(part.state.output, 7))).toEqual({ stdout, stderr })
    expect(part.state.metadata).toMatchObject({ exit: 7, output_bytes: bytes })
    const samples = progressOf(part.id).flatMap(row =>
      typeof row.metadata?.output === "string" ? [row.metadata] : [])
    expect(samples.at(-1)).toMatchObject({ output_bytes: bytes, exit: 7 })
    expect(samples[0]?.output_bytes).toBeGreaterThan(0)
    for (const sample of samples) {
      expect(Buffer.byteLength(String(sample.output))).toBeLessThanOrEqual(LIVE_OUTPUT_PREVIEW_BYTES)
      expect(sample.sessionShellChildProcessOccurrence).toEqual(expect.objectContaining({ pid: expect.any(Number) }))
    }
    if (result.info.role !== "assistant") throw Error("Expected assistant completion")
    expect(lifecycle(session.id, result.info.parentID)).toMatchObject({ reason: "completed" })
  } })
}, 60_000)
