import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { Config } from "../src/config/config"
import { Identifier } from "../src/id/id"
import { createMcpAppToolLifecycle } from "../src/interactive-artifact/mcp-app-lifecycle"
import { handleMcpAppHostRequest } from "../src/interactive-artifact/mcp-app-host"
import { findInteractiveArtifact } from "../src/interactive-artifact/persist"
import { MCP } from "../src/mcp"
import { materializeMcpToolResult } from "../src/mcp/materialize"
import { PermissionAuthority } from "../src/permission/authority"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionEventLog } from "../src/session/event-log"
import { SessionLoop } from "../src/session/loop"
import { MessageStore } from "../src/session/message-store"
import { SessionProcessor } from "../src/session/processor"
import { normalizeToolResult } from "../src/session/tool-result-normalization"
import { Database, sql } from "../src/storage/db"
import { SCHEMA_DDL } from "../src/storage/ddl"
import { DATABASE_MIGRATIONS } from "../src/storage/migrations"
import { readSchemaObjectShape } from "../src/storage/schema-contract"
import { DATABASE_APPLICATION_ID, schemaApplicationId, schemaVersion } from "../src/storage/schema-migration"
import { Log } from "../src/util/log"
import { editTestDatabase, resetDatabase } from "./fixture/db"
import { assistantOccurrence, binding } from "./fixture/mcp-app"
import { memoryDirectory } from "./fixture/memory"
import { resultRecoveryModel } from "./fixture/completed-read-result"

afterEach(async () => {
  await Log.close()
  await resetDatabase()
})

// SQLite images captured before v23 from the shipped v1 baseline and v22
// fresh schema, including populated FTS5 and its original definition receipts.
// Never create these files from the migration registry under test.
async function installHistory(version: 1 | 22) {
  await resetDatabase()
  const file = Database.Path()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, gunzipSync(fs.readFileSync(path.join(import.meta.dir, `fixture/ocv2-v${version}.sqlite.gz`))))
  using db = new SQLite(file)
  db.exec("PRAGMA journal_mode=WAL")
  expect(schemaApplicationId(db)).toBe(DATABASE_APPLICATION_ID)
  expect(schemaVersion(db)).toBe(version)
  return { schema: readSchemaObjectShape(db), history: history(db) }
}

function history(db: SQLite) {
  return {
    projects: db.query("SELECT id, worktree, generation FROM project").all(),
    sessions: db.query("SELECT * FROM session").all(),
    messages: db.query("SELECT * FROM message ORDER BY id").all(),
    parts: db.query("SELECT * FROM part").all(),
    artifacts: db.query("SELECT id,message_id,payload,time_created,time_updated FROM interactive_artifact").all(),
    files: db.query("SELECT * FROM memory_file").all(),
    chunks: db.query("SELECT * FROM memory_chunk").all(),
    search: db.query("SELECT rowid,* FROM memory_fts WHERE memory_fts MATCH 'needle'").all(),
    definitions: db.query<{ name: string; definition_version: string; rebuilt_at: number }, []>("SELECT * FROM database_derived_index ORDER BY name").all(),
  }
}

function checkHistoricalFile(file: string, version: number, original: Awaited<ReturnType<typeof installHistory>>) {
  using db = new SQLite(file, { readonly: true })
  expect(schemaVersion(db)).toBe(version)
  expect(readSchemaObjectShape(db)).toEqual(original.schema)
  expect(history(db)).toEqual(original.history)
  expect(db.query("SELECT chunk_id, hex(embedding) AS bytes, model, time_created, time_updated FROM memory_embedding").all())
    .toEqual([{ chunk_id: "chunk", bytes: "000102FF", model: "historical-model", time_created: 1, time_updated: 2 }])
  expect(db.query("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }])
}

async function lastOpen() {
  await Log.flush()
  return fs.readFileSync(Log.file(), "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line))
    .findLast(row => row.service === "db" && row.message === "database schema ready").data
}

const latestSchemaVersion = DATABASE_MIGRATIONS.at(-1)!.version

for (const version of [1, 22] as const) {
  test(`v${version} replay matches the frozen file and the production opener preserves history through v${latestSchemaVersion}`, async () => {
    const original = await installHistory(version)
    using replay = new SQLite(":memory:")
    for (const step of DATABASE_MIGRATIONS.slice(0, version)) replay.exec((step.ddl ?? step.sql)!)
    expect(readSchemaObjectShape(replay)).toEqual(original.schema)
    expect(original.history.search).toMatchObject([{ chunk_id: "chunk", content: "persistent needle" }])
    expect(original.history.artifacts).toMatchObject([{ id: "art_history", message_id: "msg_history" }])

    await Log.init({ print: false })
    Database.Client()
    const receipt = await lastOpen()
    expect(receipt).toMatchObject({ action: "migrated", from: version, to: latestSchemaVersion })
    expect(typeof receipt.backupPath).toBe("string")
    checkHistoricalFile(receipt.backupPath, version, original)
    expect(findInteractiveArtifact({ projectID: "p", sessionID: "ses_history", artifactID: "art_history" }))
      .toMatchObject({ payload: { renderer: "table@1", rows: [{ raw: "historical" }] } })
    Database.close()
    using fresh = new SQLite(":memory:")
    fresh.exec(SCHEMA_DDL)
    {
      using upgraded = new SQLite(Database.Path(), { readonly: true })
      expect(schemaVersion(upgraded)).toBe(latestSchemaVersion)
      expect(readSchemaObjectShape(upgraded)).toEqual(readSchemaObjectShape(fresh))
      expect(upgraded.query("PRAGMA foreign_key_check").all()).toEqual([])
      expect(upgraded.query("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }])
      expect(history(upgraded)).toEqual({
        ...original.history,
        definitions: [
          expect.objectContaining({ name: "artifact_space_fts", definition_version: "artifact_space_fts@v1-han-space" }),
          ...original.history.definitions.map(entry => entry.name === "memory_fts"
            ? expect.objectContaining({ name: entry.name, definition_version: "memory_fts@v4-nfc-nul-safe" })
            : entry.name === "memory_rollout_fts"
              ? expect.objectContaining({ name: entry.name, definition_version: "memory_rollout_fts@v2-nfc-nul-safe" })
              : entry),
        ],
      })
      expect(upgraded.query("SELECT id,mcp_tool_call_id FROM interactive_artifact").all())
        .toEqual([{ id: "art_history", mcp_tool_call_id: null }])
      expect(upgraded.query("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('memory_chunk','memory_embedding','memory_fts') ORDER BY name").all())
        .toEqual([{ name: "memory_chunk" }, { name: "memory_fts" }])
    }
    Database.Client()
    expect(await lastOpen()).toMatchObject({ action: "validated", from: latestSchemaVersion, to: latestSchemaVersion })
  })
}

test("a real post-migration publication integrity failure rolls the file and its vector bytes back to v22", async () => {
  const original = await installHistory(22)
  editTestDatabase(db => db.exec(`INSERT INTO bus_publication_outbox
    (occurrence_id, project_id, directory, event_type, properties, time_created)
    VALUES ('orphan', 'p', '/history', 'session.updated', '{}', 5)`))
  let failure: unknown
  try {
    Database.Client()
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({
    data: { code: "SCHEMA_MIGRATION_FAILED", message: expect.stringContaining("missing its immutable owner fact") },
  })
  const backup = (failure as { cause: { cause: { backupPath: string } } }).cause.cause.backupPath
  expect(typeof backup).toBe("string")
  for (const file of [Database.Path(), backup]) {
    checkHistoricalFile(file, 22, original)
    using db = new SQLite(file, { readonly: true })
    expect(db.query("SELECT occurrence_id FROM bus_publication_outbox").all()).toEqual([{ occurrence_id: "orphan" }])
  }
})

test("the partial unique key admits separate messages, calls and historical null bindings", async () => {
  await installHistory(22)
  Database.Client()
  editTestDatabase(db => {
    const add = db.query(`INSERT INTO interactive_artifact(id,message_id,mcp_tool_call_id,payload,time_created,time_updated)
      SELECT ?,?,?,payload,5,5 FROM interactive_artifact WHERE id='art_history'`)
    add.run("a", "msg_history", "one")
    add.run("b", "msg_history", "two")
    add.run("c", "msg_input", "one")
    add.run("d", "msg_history", null)
    expect(() => add.run("duplicate", "msg_history", "one")).toThrow(
      "UNIQUE constraint failed: interactive_artifact.message_id, interactive_artifact.mcp_tool_call_id",
    )
    expect(db.query("SELECT id FROM interactive_artifact ORDER BY id").all())
      .toEqual(["a", "art_history", "b", "c", "d"].map(id => ({ id })))
    expect(db.query("SELECT name, [unique], partial FROM pragma_index_list('interactive_artifact') WHERE partial=1").all())
      .toEqual([{ name: "interactive_artifact_mcp_call_idx", unique: 1, partial: 1 }])
  })
})

async function occurrence() {
  const { session, assistant } = await assistantOccurrence()
  const owner = { sessionID: session.id, messageID: assistant.id }
  const options = { ...owner, binding: binding("a".repeat(64)), authority: { kind: "configured" as const } }
  const lifecycle = createMcpAppToolLifecycle(options)
  const processor = SessionProcessor.create({
    sessionID: session.id, assistantMessage: assistant, model: resultRecoveryModel, abort: new AbortController().signal,
  })
  processor.registerMcpAppToolLifecycle("render", lifecycle)
  return { owner, options, lifecycle, processor, assistant }
}

async function trace(owner: { sessionID: string; messageID: string }) {
  const parts = await MessageStore.parts(owner.messageID)
  return parts.flatMap(part => {
    if (part.type !== "interactive-artifact") return []
    const record = findInteractiveArtifact({
      sessionID: owner.sessionID, projectID: Instance.project.id, artifactID: part.artifactID,
    })
    if (record?.payload.renderer !== "mcp-app@1") throw new Error("Missing MCP App participant")
    return [{ id: record.id, call: record.mcpToolCallID, state: record.payload.tool.lifecycle, updated: record.timeUpdated }]
  }).sort((a, b) => (a.call ?? "").localeCompare(b.call ?? ""))
}

test("concurrent starts and cold reentry bind each same-name call to one verified display", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { owner, options, lifecycle } = await occurrence()
    const rival = createMcpAppToolLifecycle(options)
    const [a, b] = await Promise.all([lifecycle.start("left"), rival.start("left")])
    expect(b.artifact.id).toBe(a.artifact.id)
    await lifecycle.partial("left", { value: "L" })
    const right = await lifecycle.input("right", { value: "R" })
    await Database.awaitEffectIdle(60_000)
    Database.close()
    const reopened = createMcpAppToolLifecycle({
      ...options, binding: { ...options.binding, withClient: async () => { throw new Error("Server offline") } },
    })
    const restored = await Promise.all(["right", "left"].map(id => reopened.start(id)))
    expect(restored.map(({ artifact, input }) => [artifact.id, artifact.mcpToolCallID, input])).toEqual([
      [right.id, "right", { value: "R" }], [a.artifact.id, "left", { value: "L" }],
    ])
    for (const change of [
      { resourceURI: "ui://different" },
      { configDigest: "b".repeat(64) },
      { tool: { ...options.binding.tool, description: "Different definition" } },
    ]) {
      const conflict = createMcpAppToolLifecycle({ ...options, binding: { ...options.binding, ...change } })
      await expect(conflict.start("left")).rejects.toMatchObject({
        name: "InteractiveArtifactConflictError", data: { artifactID: a.artifact.id },
      })
    }
    expect(await trace(owner)).toMatchObject([
      { call: "left", id: a.artifact.id, state: { status: "input-streaming", partialInput: { value: "L" } } },
      { call: "right", id: right.id, state: { status: "running", input: { value: "R" } } },
    ])
  } })
})

test("publication and actual Tool settlement each roll back with a rejected display, then retry atomically", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { owner, options, lifecycle, processor } = await occurrence()
    const cut = () => Database.use(db => db.run(sql.raw(`CREATE TEMP TRIGGER display_cut BEFORE INSERT ON part
      WHEN json_extract(NEW.data, '$.type')='interactive-artifact'
      BEGIN SELECT RAISE(ABORT, 'rejected display'); END`)))
    const release = () => Database.use(db => db.run(sql.raw("DROP TRIGGER display_cut")))
    cut()
    try { await expect(lifecycle.start("one")).rejects.toThrow("rejected display") }
    finally { release() }
    const args = { value: "one" }
    const app = await lifecycle.input("one", args)
    expect(Database.allFinalized("SELECT id,mcp_tool_call_id FROM interactive_artifact"))
      .toEqual([{ id: app.id, mcp_tool_call_id: "one" }])
    await processor.ensureToolPart("one", "render", args)
    const result = { content: [{ type: "text", text: "full" }], structuredContent: { total: 3 }, isError: false }
    const commit = (display?: unknown[]) => processor.completeRecoveredToolPart({
      toolCallID: "one", toolInput: args, output: normalizeToolResult({ ...result, output: "normalized", display }),
    })
    cut()
    try {
      await expect(commit([{ ...owner, type: "interactive-artifact", id: Identifier.ascending("part"), artifactID: app.id }]))
        .rejects.toThrow("rejected display")
    } finally { release() }
    expect(MessageStore.toolPartByCall({ ...owner, callID: "one" })).toMatchObject({ state: { status: "running" } })
    expect(await trace(owner)).toMatchObject([{ state: { status: "running" } }])
    await commit()
    expect(MessageStore.toolPartByCall({ ...owner, callID: "one" }))
      .toMatchObject({ state: { status: "completed", output: "normalized" } })
    const confirmed = await trace(owner)
    expect(confirmed).toMatchObject([{ call: "one", state: { status: "completed", input: args, result } }])
    expect((await lifecycle.start("one")).artifact.payload).toMatchObject({ tool: { lifecycle: confirmed[0]!.state } })
    const downstream = createMcpAppToolLifecycle(options)
    await downstream.fail("one", {}, new Error("late materialization failure"))
    await downstream.cancel("one", {}, "late abort")
    await lifecycle.partial("one", {})
    expect(await trace(owner)).toEqual(confirmed)
  } })
})

test("shared process recovery settles exact calls and abandoned drafts, preserving other occurrences and terminal facts", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { owner, lifecycle, processor } = await occurrence()
    const other = await occurrence()
    await other.lifecycle.input("running", { value: "other session" })
    const legacy = await lifecycle.input("legacy", { value: "unbound" })
    Database.use(db => db.run(sql`UPDATE interactive_artifact SET mcp_tool_call_id=NULL WHERE id=${legacy.id}`))
    await lifecycle.partial("draft", { value: "partial" })
    await lifecycle.input("running", { value: "full" })
    await processor.ensureToolPart("running", "render", { value: "full" })
    await lifecycle.cancel("cancelled", {}, "operator")
    await lifecycle.fail("cancelled", {}, "late error")
    const target = [{ messageID: owner.messageID, completedAt: Date.now() }]
    await Database.awaitEffectIdle(60_000)
    Database.close()
    expect(await SessionLoop.terminalizeRecoveredIncompleteAssistant(owner.sessionID, undefined, target)).toBe(true)
    const settled = await trace(owner)
    expect(settled).toMatchObject([
      { id: legacy.id, call: undefined, state: { status: "cancelled", input: { value: "unbound" } } },
      { call: "cancelled", state: { status: "cancelled", reason: "operator" } },
      { call: "draft", state: { status: "cancelled", input: { value: "partial" }, reason: expect.stringContaining(owner.messageID) } },
      { call: "running", state: { status: "error", input: { value: "full" }, message: expect.stringContaining(owner.messageID) } },
    ])
    expect(MessageStore.toolPartByCall({ ...owner, callID: "running" }))
      .toMatchObject({ state: { status: "error", failure: { kind: "process-execution-interrupted" } } })
    await lifecycle.complete("running", {}, { content: [] })
    await SessionLoop.terminalizeRecoveredIncompleteAssistant(owner.sessionID, undefined, target)
    expect(await trace(owner)).toEqual(settled)
    expect(await trace(other.owner)).toMatchObject([{ call: "running", state: { status: "running" } }])
  } })
})

test("an interrupted local MCP execution settles from its durable permission result after the server closes", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "full_access" })
    const { owner, processor } = await occurrence()
    const projectID = Instance.project.id
    const state = path.join(project.path, "state.json")
    const log = path.join(project.path, "calls.jsonl")
    fs.writeFileSync(state, JSON.stringify({ version: 1 }))
    const client = new Client({ name: "recovery", version: "1" })
    const args = { value: "committed" }
    const callID = "echo-call"
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [path.join(import.meta.dir, "fixture/search-native-mcp-server.mjs"), state, log],
      }))
      const tool = (await client.listTools()).tools[0]!
      const configDigest = "b".repeat(64)
      const app = createMcpAppToolLifecycle({
        ...owner, authority: { kind: "configured" },
        binding: { tool, serverID: "local", configDigest, resourceURI: "ui://echo", withClient: run => run(client, 5000) },
      })
      const part = await processor.ensureToolPart(callID, "local_echo", args)
      await app.input(callID, args)
      await PermissionAuthority.authorizeAndExecute({
        ...owner, projectID, toolCallID: callID, toolPartID: part.id, providerKind: "mcp_app",
        providerID: "local", providerDigest: `${configDigest}:${MCP.toolDefinitionDigest(tool)}`,
        toolName: "local_echo", args,
      }, async () => {
        const result = await MCP.callToolWithTaskRecovery({ client, tool, args, timeout: 5000 })
        const materialized = await materializeMcpToolResult({ projectID, result })
        return { ...result, output: materialized.text, metadata: materialized.metadata }
      })
    } finally {
      await client.close()
    }
    await Database.awaitEffectIdle(60_000)
    Database.close()
    await SessionLoop.terminalizeRecoveredIncompleteAssistant(owner.sessionID)
    expect(MessageStore.toolPartByCall({ ...owner, callID })).toMatchObject({
      state: { status: "completed", output: "executed-v1" },
    })
    expect(await trace(owner)).toMatchObject([{ call: callID, state: {
      status: "completed", input: args, result: { content: [{ type: "text", text: "executed-v1" }] },
    } }])
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line))
    expect(calls.filter(call => call.event === "tools_call")).toMatchObject([{ params: { arguments: args } }])
  } })
})

test("fork and Rollout import rebind message and artifact IDs while preserving exact call identities", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { owner, assistant, processor, lifecycle } = await occurrence()
    for (const call of ["first", "second"]) {
      const args = { value: call }
      await lifecycle.input(call, args)
      await processor.ensureToolPart(call, "render", args)
      await processor.completeRecoveredToolPart({
        toolCallID: call, toolInput: args,
        output: normalizeToolResult({ output: call, content: [{ type: "text", text: call }] }),
      })
    }
    const [first, second] = await trace(owner)
    const update = (artifactID: string, text?: string) => handleMcpAppHostRequest({
      sessionID: owner.sessionID, artifactID,
      request: { method: "ui/update-model-context", params: { content: text ? [{ type: "text", text }] : [] } },
    })
    const contexts = async () => (await MessageStore.parts(owner.messageID))
      .flatMap(part => part.type === "text" && part.source === "mcp_app" ? [part.text] : []).sort()
    await Promise.all([update(first!.id, "Independent"), update(second!.id, "Opening"), update(second!.id, "Selected row")])
    expect(await contexts()).toEqual(["[MCP App context: render]\nIndependent", "[MCP App context: render]\nSelected row"])
    await update(first!.id)
    expect(await contexts()).toEqual(["[MCP App context: render]\nSelected row"])
    await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
    const fork = await Session.fork({ sessionID: owner.sessionID })
    const archive = await SessionEventLog.exportJsonl(owner.sessionID)
    const snapshots = JSON.parse(archive.split("\n")[0]!).payload._rollout_hydration.resources.artifacts
    expect(snapshots.map((row: { mcp_tool_call_id: string }) => row.mcp_tool_call_id).sort()).toEqual(["first", "second"])
    const imported = await Session.create({ kind: "assistant", title: "Restored history" })
    await SessionEventLog.importJsonl(imported.id, archive)
    const ids = new Set<string>()
    for (const sessionID of [owner.sessionID, fork.id, imported.id]) {
      const turn = (await Session.messages({ sessionID })).find(m => m.info.role === "assistant")!
      const records = await trace({ sessionID, messageID: turn.info.id })
      expect(turn.parts.find(part => part.type === "text")).toMatchObject({
        metadata: { origin: "mcp-app-context", artifactID: records[1]!.id, mcpToolCallID: "second" },
      })
      expect(records.map(({ call, state }) => ({ call, state }))).toEqual(["first", "second"].map(call => ({
        call, state: { status: "completed", input: { value: call }, result: { content: [{ type: "text", text: call }] } },
      })))
      for (const record of records) ids.add(record.id)
    }
    expect(ids.size).toBe(6)
  } })
})
