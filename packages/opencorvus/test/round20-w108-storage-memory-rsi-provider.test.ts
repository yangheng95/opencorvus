import { afterEach, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { mkdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { WelcomeSuggestions, starterWelcomeSuggestions } from "@/memory/welcome-suggestions"
import { MemoryInjection } from "@/memory/injection"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { LLM } from "@/session/llm"
import { Provider } from "@/provider/provider"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { removeProvider } from "@/provider/removal"
import { RsiConversation } from "@/rsi/conversation"
import { RsiOperationStore } from "@/rsi/operation-store"
import { applyRsiRetention } from "@/rsi/retention"
import { RsiOperationTable } from "@/rsi/rsi.sql"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { acquireDatabaseGuard } from "@/storage/db-lifecycle"
import { inspectDatabaseHealth } from "@/storage/db-doctor"
import { collectTables, SCHEMA_DDL } from "@/storage/ddl"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { DATABASE_APPLICATION_ID, migrateSchema } from "@/storage/schema-migration"
import { MemoryTool } from "@/tool/memory"
import { Tool } from "@/tool/tool"
import { verifyDatabaseMappings } from "../script/check/database-migrations"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("pending archive protects both guard modes, doctor, reset and startup", async () => {
  await using project = await memoryDirectory()
  await resetMemoryDatabase()
  const file = Database.Path()
  const pending = path.join(path.dirname(file), "recovery-backups", "pending.json")
  await mkdir(path.dirname(pending), { recursive: true })
  await writeFile(pending, "{}", { flag: "wx" })
  const failure = { name: "DatabaseUnavailableError", data: { code: "DATABASE_ARCHIVE_PENDING", path: file } }
  try {
    for (const exclusive of [false, true]) {
      await expect(
        Promise.resolve().then(() => {
          using guard = acquireDatabaseGuard(file, exclusive)
        }),
      ).rejects.toMatchObject(failure)
    }
    expect(inspectDatabaseHealth()).toMatchObject({ status: "locked_or_unreadable", errorCode: failure.data.code })
    await expect(Database.reset(project.path)).rejects.toMatchObject(failure)
    await expect(Promise.resolve().then(() => Database.Client())).rejects.toMatchObject(failure)
  } finally {
    await unlink(pending)
  }
  await Database.resetFiles(file)
  Database.Client()
  expect(inspectDatabaseHealth().status).toBe("healthy")
})

test("workspace memory redacts inline credentials and an incomplete private key at the read limit", async () => {
  await using project = await memoryDirectory()
  const dir = path.join(project.path, ".opencorvus")
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, "MEMORY.md"),
    "Keep this\npwd=probevalue\n-----BEGIN RSA PRIVATE KEY-----\n" +
      "key data ".repeat(3500) +
      "\n-----END RSA PRIVATE KEY-----",
  )
  expect(await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)).toBe(
    [
      "## Workspace .opencorvus/MEMORY.md",
      "",
      "Keep this",
      "pwd=<redacted>",
      "<redacted>",
      "",
      "[Truncated to first 200 lines / 25600 bytes; read .opencorvus/MEMORY.md for full notes.]",
    ].join("\n"),
  )
})

function insertProject(id: string, worktree: string) {
  return Database.use((db) => db.insert(ProjectTable).values({ id, worktree, sandboxes: [] }).returning().get())
}

function recordConversation(scopeKey: string, content: string) {
  const correlationID = crypto.randomUUID()
  const operationID = crypto.randomUUID()
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable)
      .values({
        id: operationID,
        scope_key: scopeKey,
        correlation_id: correlationID,
        idem: crypto.randomUUID(),
        kind: "evolve",
        request: {},
        state: "done",
        phase: "done",
        due_ms: 1,
        created_ms: 1,
        updated_ms: 1,
      })
      .run()
    RsiConversation.recordInTransaction(db, {
      correlationID,
      operationID,
      scopeKey,
      content,
      role: "assistant",
      participant: "curator",
      kind: "assistant_turn",
      status: "completed",
    })
  })
  return correlationID
}

test("reusing a project ID lists the new generation and keeps retired conversations addressable", () => {
  const project = insertProject("conversation", "/conversation")
  const scopeKey = "project:" + project.id
  const historical = recordConversation(scopeKey, "Retired decision")
  Database.immediateTransaction((db) => {
    RsiOperationStore.settleUnavailableScopes(db, project.id)
    db.delete(ProjectTable).where(eq(ProjectTable.id, project.id)).run()
  })
  insertProject(project.id, project.worktree)
  const current = recordConversation(scopeKey, "Current decision")
  for (const input of [{ projectID: project.id }, {}]) {
    expect(RsiConversation.list(input).conversations.map((item) => item.correlationID)).toEqual([current])
  }
  expect(RsiConversation.get(historical).messages.map((m) => m.content)).toEqual(["Retired decision"])
  expect(
    Database.use(
      (db) => db.select().from(RsiOperationTable).where(eq(RsiOperationTable.correlation_id, historical)).get()?.result,
    ),
  ).toMatchObject({
    retiredProjectGeneration: project.generation,
  })
})

test("retention advances every affected cursor in the deletion transaction", () => {
  const ids = [recordConversation("global", "Older"), recordConversation("global", "Old")]
  const cursors = ids.map((id) => RsiConversation.readCommitted(id).cursor)
  applyRsiRetention(Date.now() + 181 * 86_400_000)
  for (const [index, id] of ids.entries()) {
    const cursor = cursors[index]!
    expect(RsiConversation.pollCommittedUpdates(id, cursor)).toMatchObject({
      revision: cursor.revision + 1,
      maxSeq: 0,
      snapshot: { correlationID: id, messageCount: 0, messages: [] },
    })
  }
})

test("project removal inventories shared model references and prunes only owned overlay paths", async () => {
  await using local = await memoryDirectory()
  await using peer = await memoryDirectory()
  const peerID = "peer"
  const providerID = "w108-shared"
  const model = providerID + "/shared"
  const credential = { type: "api" as const, key: crypto.randomUUID() }
  await Auth.set(providerID, credential)
  insertProject(peerID, peer.path)
  const peerSession = Database.use((db) =>
    db
      .insert(SessionTable)
      .values({
        id: "peer-session",
        project_id: peerID,
        kind: "assistant",
        title: "Peer",
        directory: peer.path,
        version: "1",
        slug: "peer",
      })
      .returning()
      .get(),
  )
  await Instance.provide({
    directory: local.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const update = (id: string, configOverlay: Record<string, unknown>) =>
        Database.use((db) =>
          db
            .update(SessionTable)
            .set({ metadata: { label: "retained", configOverlay } })
            .where(eq(SessionTable.id, id))
            .run(),
        )
      const remove = async (expectedStatus: "committed" | "committed_with_residue" = "committed") => {
        update(session.id, {
          model,
          variant: "high",
          habit_guard: { model },
          control: { model },
          agent: {
            control: { model },
            coding: { model, variant: "high", temperature: 0.2 },
            chat: { model: "other/m" },
          },
          command: { run: { model } },
          runtime_templates: { template: { model } },
          expert_squads: { squad: { agents: { leader: { runtime: { model, variant: "high" } } } } },
        })
        const receipt = await removeProvider({ providerID, scope: "project" })
        expect(receipt.credential).toBe("residue")
        expect(receipt.status).toBe(expectedStatus)
        expect(await Auth.get(providerID)).toMatchObject(credential)
        return receipt
      }
      using snapshot = spyOn(Config, "snapshotForProject").mockResolvedValue(
        Config.Info.parse({ habit_guard: { model } }),
      )
      const receipt = await remove()
      expect(receipt.removedReferences.map((p) => p.slice(3).join(".")).sort()).toEqual([
        "agent.coding.model",
        "agent.control.model",
        "command.run.model",
        "control.model",
        "expert_squads.squad.agents.leader.runtime.model",
        "habit_guard.model",
        "model",
        "runtime_templates.template.model",
      ])
      expect(
        Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, session.id)).get()?.metadata),
      ).toEqual({
        label: "retained",
        configOverlay: { agent: { coding: { temperature: 0.2 }, chat: { model: "other/m" } } },
      })
      snapshot.mockResolvedValue(Config.Info.parse({}))
      update(peerSession.id, { agent: { control: { model } } })
      await remove()
      const globalRemoval = await removeProvider({ providerID, scope: "global" })
      expect(globalRemoval.credential).toBe("removed")
      expect(globalRemoval.status).toBe("committed")
      expect(globalRemoval.removedReferences).toEqual([["session", peerSession.id, "configOverlay", "agent", "control", "model"]])
      expect(await Auth.get(providerID)).toBeUndefined()
      await Auth.set(providerID, credential)
      update(peerSession.id, {})
      snapshot.mockRejectedValue(new Error("peer snapshot unavailable"))
      await remove("committed_with_residue")
      snapshot.mockResolvedValue(Config.Info.parse({}))
      {
        using global = spyOn(Config, "getGlobal").mockResolvedValue(Config.Info.parse({ model }))
        await remove("committed")
        global.mockRejectedValue(new Error("global configuration unavailable"))
        await remove("committed_with_residue")
      }
      update(session.id, { agent: { coding: { model } } })
      expect((await removeProvider({ providerID, scope: "project" })).credential).toBe("removed")
      expect(
        Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, session.id)).get()?.metadata),
      ).toEqual({ label: "retained" })
    },
  })
}, 120_000)

test("memory tool reads live policy, note capacity and global token budget", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const tool = await MemoryTool.init()
      const ctx: Tool.Context = {
        sessionID: session.id,
        messageID: "message",
        agent: "coding",
        abort: new AbortController().signal,
        messages: [],
        metadata() {},
        executionSurface: Tool.executionSurface(["memory"], []),
      }
      const config = (enabled: boolean, global_enabled: boolean, global_token_limit: number) =>
        Config.Info.parse({ experimental: { memory: { enabled, global_enabled, global_token_limit } } })
      using project = spyOn(Config, "get").mockResolvedValue(config(false, true, 125))
      using global = spyOn(Config, "getGlobal").mockResolvedValue(config(true, true, 125))
      expect(JSON.parse((await tool.execute({ action: "list" }, ctx)).output)).toMatchObject({
        code: "memory_disabled",
      })
      project.mockResolvedValue(config(true, true, 125))
      global.mockResolvedValue(config(true, false, 125))
      for (const action of ["global_read", "global_note"] as const) {
        const result = await tool.execute({ action, content: "Keep it short" }, ctx)
        expect(JSON.parse(result.output)).toMatchObject({ code: "global_memory_disabled" })
      }
      global.mockResolvedValue(config(true, true, 173))
      const read = await tool.execute({ action: "global_read" }, ctx)
      expect(JSON.parse(read.output).document).toMatchObject({ tokenLimit: 173, pendingChanges: 0 })
      const tooLong = { action: "global_note" as const, content: "p".repeat(4001) }
      const validation = tool.parameters.safeParse(tooLong)
      if (validation.success) throw new Error("Expected a global note capacity error")
      expect(validation.error.issues[0]).toMatchObject({ code: "too_big", maximum: 4000, path: ["content"] })
      expect(() => GlobalUserMemory.addNote(tooLong)).toThrow(/4000/)
      const saved = await tool.execute({ action: "global_note", content: "p".repeat(4000) }, ctx)
      expect(JSON.parse(saved.output)).toMatchObject({
        document: { tokenLimit: 173, pendingChanges: 1 },
        note: { content: "p".repeat(4000) },
      })
    },
  })
})

test("global streams use the global model and recheck live policy before committing", async () => {
  await using dir = await memoryDirectory()
  let outcome: "disable" | "tighten" | "commit" | "welcome" = "disable"
  const modelID = "global-memory-model"
  const providerID = "global-memory-provider"
  const provider = startControlledStreamingProvider({
    memoryModelID: modelID,
    autoRelease: true,
    memoryReply: () => {
      if (outcome === "welcome") {
        return JSON.stringify({
          suggestions: starterWelcomeSuggestions("en-US")
            .slice(0, 3)
            .map((item) => ({ ...item, category: "personalized" })),
        })
      }
      const markdown = outcome === "commit" ? "Prefer concise replies." : "Prefer brief summaries. ".repeat(55)
      if (outcome === "disable") global.mockResolvedValue(settings(false, 1500))
      if (outcome === "tighten") global.mockResolvedValue(settings(true, 100))
      return JSON.stringify({ baseRevision: 0, disposition: "organized", markdown })
    },
  })
  const settings = (global_enabled: boolean, global_token_limit: number) =>
    Config.Info.parse({
      model: `${providerID}/${modelID}`,
      enabled_providers: [providerID],
      provider: { [providerID]: controlledProviderDefinition(modelID, provider.apiURL) },
      experimental: { memory: { global_enabled, global_token_limit } },
    })
  using global = spyOn(Config, "getGlobal").mockResolvedValue(settings(true, 1500))
  using stream = spyOn(LLM, "stream")
  using model = spyOn(Provider, "getModelGlobal")
  try {
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        GlobalUserMemory.addNote({ content: "Keep replies concise", sourceSessionID: session.id })
        const run = () => GlobalUserMemory.organize({ sessionID: session.id })
        expect(await run()).toEqual({ status: "idle", revision: 0 })
        expect(provider.requests[0]?.body).toMatchObject({ model: modelID, stream: true })
        expect(model.mock.calls[0]?.slice(0, 2)).toEqual([providerID, modelID])
        expect(stream.mock.calls[0]?.[0]).toMatchObject({ globalScope: true, model: { providerID, id: modelID } })
        outcome = "tighten"
        global.mockResolvedValue(settings(true, 1500))
        expect(await run()).toEqual({ status: "capacity_reached", revision: 0 })
        expect(GlobalUserMemory.read()).toMatchObject({ pendingChanges: 1, revision: 0 })
        outcome = "commit"
        expect(await run()).toEqual({ status: "idle", revision: 1 })
        expect(GlobalUserMemory.read()).toMatchObject({ content: "Prefer concise replies.\n", pendingChanges: 0 })
        outcome = "welcome"
        await WelcomeSuggestions.refresh({ locale: "en-US" })
        expect(stream.mock.calls.at(-1)?.[0]).toMatchObject({
          requestID: expect.stringContaining("welcome-suggestions:global:"),
          globalScope: true,
          model: { providerID, id: modelID },
        })
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

// Preserve literal case and whitespace (including JSON paths) when comparing
// index expressions. SQLite records SQL with the original identifier quoting.
function normalizeIndex(sql: string) {
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\s+|[A-Za-z_]+/g, (token) =>
    token.startsWith("'") ? token : token.replaceAll('"', "").trim().toLowerCase(),
  )
}

test("registered foreign keys and uniqueness rules match every migrated application table in both directions", () => {
  using replay = new SQLite(":memory:")
  replay.exec(DATABASE_MIGRATIONS[0]!.ddl!)
  replay.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=1`)
  migrateSchema({
    sqlite: replay,
    databasePath: ":memory:",
    applicationId: DATABASE_APPLICATION_ID,
    migrations: DATABASE_MIGRATIONS,
    currentDDL: SCHEMA_DDL,
    validate() {},
  })
  const tables = collectTables()
  expect(verifyDatabaseMappings(replay).tables).toBe(tables.length)
  const dialect = new SQLiteSyncDialect()
  for (const table of tables) {
    const { name, columns, indexes, uniqueConstraints } = getTableConfig(table)
    const render = (expr: import("drizzle-orm").SQL) => dialect.sqlToQuery(expr).sql.replaceAll(`"${name}".`, "")
    const rules = [
      ...columns.filter((c) => c.isUnique).map((c) => `(${c.name})`),
      ...uniqueConstraints.map((rule) => `(${rule.columns.map((c) => c.name).join(",")})`),
      ...indexes
        .filter(({ config }) => config.unique)
        .map(({ config }) => {
          const terms = config.columns.map((c) => ("name" in c ? c.name : render(c)))
          const where = config.where ? " WHERE " + render(config.where) : ""
          return config.name + "(" + terms.join(",") + ")" + where
        }),
    ]
    const unique = replay
      .query<{ rule: string }, [string]>(
        `
      SELECT CASE WHEN i.origin='u' THEN
        '(' || (SELECT group_concat(k.name, ',' ORDER BY k.seqno) FROM pragma_index_info(i.name) k) || ')'
        ELSE i.name || substr(s.sql,instr(s.sql,'(')) END AS rule
      FROM pragma_index_list(?) i JOIN sqlite_schema s ON s.name=i.name
      WHERE i."unique"=1 AND i.origin!='pk' AND s.type='index'`,
      )
      .all(name)
    expect({ name, unique: unique.map((u) => normalizeIndex(u.rule)).sort() }).toEqual({
      name,
      unique: rules.map(normalizeIndex).sort(),
    })
  }
})
