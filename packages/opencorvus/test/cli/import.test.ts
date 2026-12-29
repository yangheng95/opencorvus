import { afterEach, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "@/config/paths"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { projectPersistedSessionTranscript } from "@/orchestrator/protocol/message-projection"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionEventLog } from "@/session/event-log"
import { Database } from "@/storage/db"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function runSnapshot(directory: string, ...args: string[]) {
  const child = Bun.spawn([
    process.execPath, "run", "--no-env-file",
    `--tsconfig-override=${path.resolve(import.meta.dir, "../../tsconfig.json")}`,
    path.resolve(import.meta.dir, "../../src/index.ts"), ...args,
  ], { cwd: directory, env: currentTestChildEnvironment(), stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  return { exit, stdout: stdout.trim(), stderr }
}

test("rollout timeline distinguishes control creation, consumption and failure across reopen", async () => {
  await using project = await memoryProject("rollout-controls")
  const { sessionID, wake, summary } = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review controls" })
      const wake = SessionControl.create({ sessionID, kind: "wake_reason", payload: { reason: "review" } })
      const summary = SessionControl.create({ sessionID, kind: "manual_summarize", payload: {} })
      expect(SessionControl.consume({ sessionID, id: wake.id })?.status).toBe("consumed")
      expect(SessionControl.fail({ sessionID, id: summary.id, error: "Insufficient reduction" })?.status).toBe("failed")
      return { sessionID, wake: wake.id, summary: summary.id }
    },
  })
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const args = ["session", "rollout", sessionID, "--timeline"]
  const json = await runSnapshot(project.path, ...args, "--json")
  expect(json.exit, json.stderr).toBe(0)
  const entries = [
    { refID: wake, action: "created", label: "session_control (wake_reason) -> created" },
    { refID: summary, action: "created", label: "session_control (manual_summarize) -> created" },
    { refID: wake, action: "consumed", label: "session_control (wake_reason) -> consumed" },
    { refID: summary, action: "failed", label: "session_control (manual_summarize) -> failed" },
  ]
  expect(JSON.parse(json.stdout).entries).toMatchObject(entries)
  const plain = await runSnapshot(project.path, ...args)
  expect(plain.exit, plain.stderr).toBe(0)
}, 120_000)

test("rollout summary keeps the latest checkpoint and per-tool totals across ordering and reopen", async () => {
  await using project = await memoryProject("rollout-counts")
  const sessionID = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Checkpoints" })
      const other = await Session.create({ kind: "assistant", title: "Other tools" })
      SessionEventLog.append({ sessionID: other.id, kind: "tool_call", refID: "other", payload: { tool: "read" } })
      Database.transaction(db => SessionEventLog.appendBatchInTransaction(db, session.id, [
        { kind: "session_control", refID: "baseline", payload: { text: "x".repeat(512 * 1024) } },
        { kind: "compaction_checkpoint", refID: "first", payload: {} },
        { kind: "tool_call", refID: "a", payload: { tool: "read" } },
        { kind: "tool_call", refID: "b", payload: { tool: "constructor" } },
        { kind: "tool_call", refID: "c", payload: { tool: "read" } },
        { kind: "compaction_checkpoint", refID: "latest", payload: {} },
        { kind: "tool_call", refID: "d", payload: {} },
      ]))
      return session.id
    },
  })
  const expected = {
    totalEvents: 7, latestSeq: 7, lastCompactionSeq: 6,
    counts: {
      user_input: 0, assistant_turn: 0, tool_call: 4, tool_result: 0,
      compaction_checkpoint: 2, permission_decision: 0, session_control: 1,
    },
    toolCallCounts: { read: 2, constructor: 1 },
  }
  const summary = SessionEventLog.readSummary(sessionID)
  expect(SessionEventLog.projectSummary(SessionEventLog.list(sessionID, { newestFirst: true }))).toEqual(expected)
  expect(summary).toEqual(expected)
  expect(Object.entries(summary.toolCallCounts)).toEqual([["read", 2], ["constructor", 1]])
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const result = await runSnapshot(project.path, "session", "rollout", sessionID, "--summary", "--json")
  expect(result.exit, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ sessionID, ...expected })
}, 120_000)

test("an empty session list is a complete JSON array", async () => {
  await using project = await memoryProject("empty-list")
  const result = await runSnapshot(project.path, "session", "list", "--format", "json")
  expect(result.exit, result.stderr).toBe(0)
  expect(result.stdout).toBe("[]")
}, 60_000)

async function configureUnavailableModel(directory: string) {
  const config = ConfigPaths.projectFile(directory)
  await mkdir(path.dirname(config), { recursive: true })
  await writeFile(config, JSON.stringify({ model: "export-unavailable/model", small_model: "export-unavailable/model" }))
}

test("cold history commands read the same project when the configured model is unavailable", async () => {
  await using project = await memoryProject("cold-history")
  const info = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: () => Session.create({ kind: "assistant", title: "Inspection" }),
  })
  await configureUnavailableModel(project.path)
  const listed = await runSnapshot(project.path, "session", "list", "--format", "json")
  const exported = await runSnapshot(project.path, "export", info.id)
  expect([listed.exit, exported.exit], listed.stderr + exported.stderr).toEqual([0, 0])
  expect(JSON.parse(listed.stdout)).toMatchObject([{ id: info.id, title: info.title, projectId: info.projectID }])
  expect(JSON.parse(exported.stdout)).toMatchObject({ info: { id: info.id, title: info.title }, messages: [] })
}, 120_000)

test("rollout summary distinguishes a missing session from zero events and a saved input", async () => {
  await using project = await memoryProject("rollout-summary")
  const session = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: () => Session.create({ kind: "assistant", title: "Inspection" }),
  })
  const summary = (id: string) => runSnapshot(project.path, "session", "rollout", id, "--summary", "--json")
  const missingID = Identifier.ascending("session")
  const missing = await summary(missingID)
  const empty = await summary(session.id)
  await Instance.provideProjectIdentity({ directory: project.path, fn: () => Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "chat",
    model: { providerID: "local", modelID: "retained" }, time: { created: Date.now() },
  }) })
  await configureUnavailableModel(project.path)
  const saved = await summary(session.id)
  expect([missing.exit, empty.exit, saved.exit], missing.stdout + empty.stderr + saved.stderr).toEqual([1, 0, 0])
  expect(JSON.parse(missing.stdout)).toMatchObject({
    type: "error",
    error: {
      name: "NotFoundError",
      data: {
        message: `Session not found: ${missingID}`,
      },
    },
  })
  expect(JSON.parse(empty.stdout)).toMatchObject({ sessionID: session.id, totalEvents: 0, latestSeq: 0 })
  expect(JSON.parse(saved.stdout)).toMatchObject({ sessionID: session.id, totalEvents: 1, latestSeq: 1, counts: { user_input: 1 } })
}, 120_000)

test("a snapshot keeps distinct messages and diagnoses a repeated identity before import", async () => {
  await using project = await memoryProject()
  const info = await Instance.provide({
    directory: project.path,
    fn: () => Session.prepareRootNext({ directory: project.path, kind: "assistant", title: "Inspection" }),
  })
  const message = (id: string, text: string, created: number) => ({
    info: {
      id, sessionID: info.id, role: "user", author: "user", agent: "chat",
      model: { providerID: "local", modelID: "test" }, time: { created },
    },
    parts: [{ id: Identifier.ascending("part"), messageID: id, sessionID: info.id, type: "text", text }],
  })
  const first = message(Identifier.ascending("message"), "West 41", info.time.created)
  const file = path.join(project.path, "snapshot.json")
  const load = async (secondID: string) => {
    const messages = [first, message(secondID, "East 42", info.time.created + 1)]
    await writeFile(file, JSON.stringify({ info, messages }))
    return runSnapshot(project.path, "import", file)
  }
  const rejected = await load(first.info.id)
  expect(rejected.exit, rejected.stderr || rejected.stdout).toBe(1)
  expect(rejected.stderr).toContain("Duplicate message ID in session snapshot")
  const secondID = Identifier.ascending("message")
  const accepted = await load(secondID)
  expect(accepted, accepted.stderr).toMatchObject({ exit: 0, stdout: `Imported session: ${info.id}` })
  Database.close()
  const messages = await Session.messages({ sessionID: info.id })
  expect(messages).toMatchObject([
    { info: { id: first.info.id }, parts: [{ text: "West 41" }] },
    { info: { id: secondID }, parts: [{ text: "East 42" }] },
  ])
  const exported = await runSnapshot(project.path, "export", info.id)
  expect(exported.exit, exported.stderr).toBe(0)
  expect(JSON.parse(exported.stdout)).toEqual(
    JSON.parse(JSON.stringify({ schemaVersion: 1, info, messages: projectPersistedSessionTranscript(messages) })),
  )
}, 120_000)

test("session export distinguishes an invalid identifier from an unavailable session", async () => {
  await using project = await memoryProject()
  const invalid = await runSnapshot(project.path, "export", "invalid")
  expect(invalid.exit).toBe(1)
  expect(JSON.parse(invalid.stdout)).toMatchObject({
    type: "error",
    error: { name: "Error", data: { message: expect.any(String) } },
  })
  const id = Identifier.ascending("session")
  const missing = await runSnapshot(project.path, "export", id)
  expect(missing.exit).toBe(1)
  expect(JSON.parse(missing.stdout)).toMatchObject({
    type: "error",
    error: { name: "NotFoundError", data: { statusCode: 404, message: expect.stringContaining(id) } },
  })
}, 120_000)

test("session export resolves the requested identity in the active project", async () => {
  await using owner = await memoryProject("export-owner")
  await using peer = await memoryProject("export-peer")
  const session = await Instance.provide({
    directory: owner.path,
    fn: () => Session.create({ kind: "assistant", title: "Inspection" }),
  })
  const result = await runSnapshot(peer.path, "export", session.id)
  expect(result.exit, result.stderr).toBe(1)
  expect(JSON.parse(result.stdout)).toMatchObject({
    type: "error",
    error: { name: "NotFoundError", data: { statusCode: 404, message: expect.stringContaining(session.id) } },
  })
}, 120_000)

test("session import reports the file that is missing or malformed", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "bad.json")
  const missing = await runSnapshot(project.path, "import", file)
  expect(missing.exit).toBe(1)
  expect(missing.stderr).toContain(`Import file not found: ${file}`)
  await writeFile(file, "{")
  const malformed = await runSnapshot(project.path, "import", file)
  expect(malformed.exit).toBe(1)
  expect(malformed.stderr).toContain(`Import file is not valid JSON: ${file}`)
}, 120_000)
