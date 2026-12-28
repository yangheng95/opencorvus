import { afterEach, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Database } from "@/storage/db"
import { SCHEMA_DDL } from "@/storage/ddl"
import {
  DERIVED_INDEX_DEFINITIONS,
  reconcileDerivedIndexesInTransaction,
} from "@/storage/derived-index"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import {
  DATABASE_APPLICATION_ID,
  migrateSchema,
  schemaApplicationId,
  schemaVersion,
  validateMigrationRegistry,
} from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { createTestDatabase, editTestDatabase, resetDatabase } from "../fixture/db"

const currentVersion = DATABASE_MIGRATIONS.at(-1)!.version

afterEach(resetDatabase)

describe("Clean OCV2 database baseline, legacy auto-archival, incremental migrations, and rebuildable derived FTS5 indexes", () => {
  test("archives a WAL-backed pre-OCV2 legacy v21 database into legacy-backups and cleanly rebuilds current OCV2 in-place", async () => {
    await resetDatabase()
    const dbPath = Database.Path()
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const legacy = new SQLite(dbPath)
    const oldIdentity = randomUUID()
    try {
      legacy.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0")
      legacy.exec(`
        CREATE TABLE database_authority (key TEXT PRIMARY KEY, instance_id TEXT NOT NULL UNIQUE, time_created INTEGER NOT NULL);
        CREATE TABLE legacy_session_table (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
        CREATE VIRTUAL TABLE legacy_fts USING fts5(content);
      `)
      legacy.run("INSERT INTO database_authority(key, instance_id, time_created) VALUES('primary', ?, ?)", [
        oldIdentity,
        100,
      ])
      legacy.run("INSERT INTO legacy_session_table(id, payload) VALUES(?, ?)", ["ses_old", "keep-in-backup"])
      legacy.run("INSERT INTO legacy_fts(content) VALUES(?)", ["legacy indexed text"])
      legacy.exec("PRAGMA user_version = 21")
    } finally {
      legacy.close(true)
    }

    // Production open automatically archives legacy DB and rebuilds current OCV2 in-place:
    const newIdentity = Database.Identity()
    expect(Database.allFinalized("SELECT instance_id FROM database_authority WHERE key='primary'")).toEqual([{ instance_id: newIdentity }])
    expect(Database.allFinalized("PRAGMA application_id")).toEqual([{ application_id: DATABASE_APPLICATION_ID }])
    expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: currentVersion }])

    // Verify all registered derived FTS5 indexes were initialized with current definition versions:
    const indexState = Database.allFinalized<{ name: string; definition_version: string }>(
      "SELECT name, definition_version FROM database_derived_index ORDER BY name",
    )
    expect(indexState).toEqual(
      DERIVED_INDEX_DEFINITIONS.map((def) => ({
        name: def.name,
        definition_version: def.definitionVersion,
      })).sort((a, b) => a.name.localeCompare(b.name)),
    )

    // Verify the complete standalone WAL-included legacy archive is intact and readable:
    const legacyDir = path.join(path.dirname(dbPath), "legacy-backups")
    const archives = fs.readdirSync(legacyDir).filter((name) => name.includes(".legacy-v21."))
    expect(archives.length).toBeGreaterThanOrEqual(1)
    const archive = new SQLite(path.join(legacyDir, archives.at(-1)!), { readonly: true })
    try {
      expect(schemaVersion(archive)).toBe(21)
      expect(schemaApplicationId(archive)).toBe(0)
      expect(queryAllFinalized(archive, "SELECT id, payload FROM legacy_session_table")).toEqual([
        { id: "ses_old", payload: "keep-in-backup" },
      ])
      expect(queryAllFinalized(archive, "SELECT instance_id FROM database_authority")).toEqual([
        { instance_id: oldIdentity },
      ])
    } finally {
      archive.close(true)
    }

    // Reopening the rebuilt OCV2 DB preserves its new identity and validates cleanly:
    Database.close()
    expect(Database.Identity()).toBe(newIdentity)
  })

  test("v20 upgrades with the conversation intact and all three missing query indexes restored", async () => {
    await resetDatabase()
    const databasePath = Database.Path()
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
    const history = (db: SQLite) =>
      ["project", "session", "message", "part"].map((table) =>
        queryAllFinalized(db, `SELECT rowid, * FROM ${table} ORDER BY rowid`),
      )
    const upgrade = (sqlite: SQLite) => migrateSchema({
      sqlite,
      databasePath,
      applicationId: DATABASE_APPLICATION_ID,
      migrations: DATABASE_MIGRATIONS,
      currentDDL: SCHEMA_DDL,
      reconcileDerivedIndexes: reconcileDerivedIndexesInTransaction,
      validate() {
        expect(queryAllFinalized(sqlite, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }])
      },
    })
    const db = new SQLite(databasePath)
    let original: ReturnType<typeof history>
    try {
      db.exec("PRAGMA journal_mode=WAL; BEGIN")
      for (const step of DATABASE_MIGRATIONS.slice(0, 20)) db.exec(step.ddl ?? step.sql!)
      db.exec(`
        PRAGMA application_id = ${DATABASE_APPLICATION_ID};
        PRAGMA user_version = 20;
        DROP INDEX message_summary_idx;
        DROP INDEX part_calendar_idx;
        DROP INDEX tool_part_outcome_calendar_idx;
        INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
          VALUES ('p','/project',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
        INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
          VALUES ('s','p','chat','/project','User history','1','assistant',1,1);
        INSERT INTO message(id,session_id,time_created,time_updated,data)
          VALUES ('u','s',2,2,'{"role":"user","author":"user","time":{"created":2}}'),
                 ('a','s',3,3,'{"role":"assistant","parentID":"u","summary":true,"time":{"created":3}}');
        INSERT INTO part(id,message_id,time_created,time_updated,data)
          VALUES ('text','u',2,2,'{"type":"text","text":"Original question"}');
        COMMIT;
      `)
      original = history(db)
      const receipt = upgrade(db)
      expect(receipt).toMatchObject({
        action: "migrated",
        from: 20,
        to: currentVersion,
        reconciledSchemaObjects: [
          "index:message_summary_idx",
          "index:part_calendar_idx",
          "index:tool_part_outcome_calendar_idx",
        ],
      })
      expect(schemaVersion(db)).toBe(currentVersion)
      expect(history(db)).toEqual(original)
      using backup = new SQLite(receipt.backupPath!, { readonly: true })
      expect(schemaVersion(backup)).toBe(20)
      expect(history(backup)).toEqual(original)
    } finally {
      db.close(true)
    }
    using reopened = new SQLite(databasePath)
    expect(upgrade(reopened)).toEqual({ action: "validated", from: currentVersion, to: currentVersion })
    expect(history(reopened)).toEqual(original)
    expect(queryAllFinalized(reopened, "SELECT part_id, message_id FROM conversation_user_fts")).toEqual([
      { part_id: "text", message_id: "u" },
    ])
  })

  const historicalVersions = DATABASE_MIGRATIONS.slice(0, -1).map(step => step.version)
  test.each(historicalVersions)("the production opener upgrades v%i and preserves owner, inbox, messages and identity", async (from) => {
    await resetDatabase()
    const dbPath = Database.Path()
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const identity = randomUUID()
    const baseline = new SQLite(dbPath)
    const content = JSON.stringify({ role: "assistant", activationID: "lease-a", time: { created: 3, completed: 4 } })
    const pending = { role: "user", author: "user", pendingDelivery: true, time: { created: 5 } }
    const deliveries = [
      { rowid: 48, id: "msg_queue", data: JSON.stringify(pending) },
      { rowid: 49, id: "msg_copy", data: JSON.stringify({ ...pending, copySources: [] }) },
    ]
    try {
      baseline.exec("PRAGMA journal_mode=WAL")
      // Build the empty historical schema from its last complete definition.
      // Data-only steps have no SQL to execute before the fixture rows exist.
      const steps = DATABASE_MIGRATIONS.slice(0, from)
      const anchor = steps.findLast(step => step.ddl !== undefined)!
      baseline.exec(anchor.ddl!)
      for (const step of steps.slice(anchor.version)) {
        if (step.sql) baseline.exec(step.sql)
      }
      baseline.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA user_version = ${from}`)
      baseline.run("INSERT INTO database_authority(key, instance_id, time_created) VALUES('primary', ?, 1)", [identity])
      baseline.run(
        "INSERT INTO project(id, worktree, sandboxes, generation, time_created, time_updated) VALUES('p', '/p', '[]', ?, 1, 1)",
        [randomUUID()],
      )
      baseline.exec(`
        INSERT INTO session(id, project_id, slug, directory, title, version, kind, metadata, time_created, time_updated)
          VALUES('s', 'p', 'slug', '/p', 'Activation lookup', '1', 'assistant', '{}', 2, 2);
        INSERT INTO message(id, session_id, time_created, time_updated, data)
          VALUES('source', 's', 2, 2, '{"role":"user","author":"user"}'),
                ('msg_running', 's', 3, 3, '{"role":"user","author":"user"}');
        INSERT INTO engine_task(id,project_id,source,product_pillar,title,request,system_artifacts,priority,time_created)
          VALUES('tsk_history','p','test','code','Migration','Read input','[]','normal',1);
        INSERT INTO engine_task_root_ingress_policy(id,semantic_turn_limit,activation_limit,time_created)
          VALUES('policy',1,1,1);
        INSERT INTO engine_task_root_ingress(id,task_id,project_id,execution_epoch,sequence,source,source_id,policy_id,time_accepted)
          VALUES('ingress','tsk_history','p',1,1,'message','source','policy',2);
        INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,source,seq,emitted_at,payload)
          VALUES('execution','event','agent.execution.lifecycle','session','s','session',1,3,
            '{"inputMessageID":"msg_running","status":{"type":"streaming"}}');
        INSERT INTO session_prompt_owner(session_id,project_id,directory,generation,owner_pid,owner_process_instance_id,owner_occurrence_id,time_acquired)
          VALUES('s','p','/p','generation-1',12,'instance','occurrence',2);
        INSERT INTO session_inbox_item(id,session_id,source_kind,author,agent,parts,time_created)
          VALUES('item','s','user','user','chat','[{"type":"text","text":"still parked"}]',4);
        INSERT INTO session_inbox_event(id,session_id,seq,kind,payload,time_created)
          VALUES('event','s',1,'enqueued','{"itemID":"item","lane":"next_turn"}',4);
      `)
      if (from >= 3) baseline.run("UPDATE session_prompt_owner SET inbox_wake_seq = 1")
      if (from === 4) baseline.run("UPDATE session_prompt_owner SET inbox_closing = 1")
      if (from === 39) baseline.exec(`
        INSERT INTO session_peer_change(project_id,generation,session_id,writer,lane,previous_other)
          SELECT id,generation,'s','live','assistant',0 FROM project WHERE id='p';
        INSERT INTO session_peer_change(project_id,generation,session_id,writer,lane,previous_other)
          VALUES('p','superseded','s','old','assistant',0),
                ('retired','deleted','other','old','refresh',0);
      `)
      baseline.run(
        "INSERT INTO message(rowid, id, session_id, time_created, time_updated, data) VALUES(47, 'reply', 's', 3, 4, ?)",
        [content],
      )
      for (const row of deliveries) {
        baseline.run("INSERT INTO message(rowid, id, session_id, time_created, time_updated, data) VALUES(?, ?, 's', 5, 5, ?)",
          [row.rowid, row.id, row.data])
      }
    } finally {
      baseline.close(true)
    }

    expect(Database.Identity()).toBe(identity)
    const byActivation = "SELECT rowid, id, data FROM message WHERE json_extract(data, '$.activationID')"
    if (from === 39) {
      expect(Database.allFinalized("SELECT revision, writer FROM session_peer_change")).toEqual([{ revision: 1, writer: "live" }])
      expect(Database.allFinalized("SELECT seq FROM sqlite_sequence WHERE name='session_peer_change'")).toEqual([{ seq: 3 }])
    }
    const match = [{ rowid: 47, id: "reply", data: content }]
    for (const filter of ["= 'lease-a'", "IN ('lease-a', 'lease-b') ORDER BY time_created, id"]) {
      const query = `${byActivation} ${filter}`
      expect(Database.allFinalized(query)).toEqual(match)
      expect(Database.allFinalized<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`).map((row) => row.detail))
        .toContainEqual(expect.stringContaining("SEARCH message USING INDEX message_activation_idx"))
    }
    expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: currentVersion }])
    Database.close()
    expect(Database.Identity()).toBe(identity)

    const directory = path.join(path.dirname(dbPath), "migration-backups")
    const prefix = `${path.basename(dbPath)}.v${from}-to-v${currentVersion}.`
    const name = fs.readdirSync(directory).filter((file) => file.startsWith(prefix)).sort().at(-1)
    if (!name) throw new Error(`Missing automatic backup for ${prefix}`)
    const original = new SQLite(path.join(directory, name), { readonly: true })
    try {
      expect(schemaVersion(original)).toBe(from)
      for (const [messageID, query, id, index] of [
        ["source", "SELECT id FROM engine_task_root_ingress WHERE source='message' AND source_id='source'",
          "ingress", "engine_task_root_ingress_source_id_idx"],
        ["msg_running", "SELECT id FROM protocol_event WHERE json_extract(payload, '$.inputMessageID')='msg_running'",
          "execution", "protocol_event_input_message_idx"],
      ] as const) {
        expect(queryAllFinalized(original, query)).toEqual([{ id }])
        expect(Database.allFinalized(query)).toEqual([{ id }])
        expect(Session.isTaskRootCausalMessage(messageID)).toBe(true)
        expect(() => Database.allFinalized(`INSERT INTO part(id,message_id,time_created,time_updated,data)
          VALUES('late','${messageID}',6,6,'{"type":"text","text":"late"}') RETURNING id`))
          .toThrow("part: accepted Task-root input bundle is immutable")
        expect(Database.allFinalized(`EXPLAIN QUERY PLAN ${query}`)).toMatchObject([
          { detail: expect.stringMatching(new RegExp(`^SEARCH .+ USING INDEX ${index} `)) },
        ])
      }
      const marked = "SELECT rowid, id, data FROM message WHERE session_id = 's' AND json_extract(data, '$.pendingDelivery') = 1"
      expect(queryAllFinalized(original, marked + " ORDER BY rowid")).toEqual(deliveries)
      expect(Database.allFinalized(marked + " ORDER BY rowid")).toEqual(deliveries)
      // A full schema rebuild changes index creation order. Give SQLite the
      // real marker selectivity before comparing two session_id access paths.
      Database.use(db => db.run("ANALYZE message"))
      expect(Database.allFinalized(`EXPLAIN QUERY PLAN ${marked}`)).toMatchObject([
        { detail: expect.stringContaining("message_pending_delivery_idx") },
      ])
      expect([MessageStore.hasPendingInput("s"), MessageStore.pendingInputCount("s")]).toEqual([true, 1])
      const queue = "SELECT generation, seq, json_extract(parts, '$[0].text') AS text FROM session_prompt_owner " +
        "JOIN session_inbox_event USING(session_id) JOIN session_inbox_item USING(session_id)"
      const retained = [{ generation: "generation-1", seq: 1, text: "still parked" }]
      expect(queryAllFinalized(original, queue)).toEqual(retained)
      expect(Database.allFinalized(queue)).toEqual(retained)
      expect(Database.allFinalized("SELECT id, variant FROM session_inbox_item")).toEqual([{ id: "item", variant: null }])
      expect(Database.allFinalized("SELECT generation, inbox_wake_seq, inbox_closing, active_input_message_id FROM session_prompt_owner"))
        .toEqual([{
          generation: "generation-1",
          inbox_wake_seq: from >= 3 ? 1 : 0,
          inbox_closing: from === 4 ? 1 : 0,
          active_input_message_id: null,
        }])
      expect(queryAllFinalized(original, "SELECT instance_id FROM database_authority WHERE key='primary'")).toEqual([
        { instance_id: identity },
      ])
      expect(queryAllFinalized(original, `${byActivation} = 'lease-a'`)).toEqual(match)
    } finally {
      original.close(true)
    }
  })

  test("validateMigrationRegistry replays baseline v1 + lightweight incremental sql v2/v3 without duplicating full DDL", () => {
    const base = 'CREATE TABLE "item" ("id" TEXT PRIMARY KEY, "title" TEXT NOT NULL);'
    const v2Sql = 'ALTER TABLE "item" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 1;'
    const v3Sql = 'CREATE INDEX "item_priority_idx" ON "item"("priority");'
    const targetDDL =
      'CREATE TABLE "item" ("id" TEXT PRIMARY KEY, "title" TEXT NOT NULL, "priority" INTEGER NOT NULL DEFAULT 1);\nCREATE INDEX "item_priority_idx" ON "item"("priority");'

    const migrations = [
      { version: 1, name: "baseline", ddl: base },
      { version: 2, name: "add-priority", sql: v2Sql },
      { version: 3, name: "index-priority", sql: v3Sql },
    ]
    expect(validateMigrationRegistry(migrations, targetDDL)).toBe(3)

    const sqlite = new SQLite(":memory:")
    try {
      sqlite.exec(base)
      sqlite.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA user_version = 1`)
      sqlite.run('INSERT INTO "item"("id", "title") VALUES(?, ?)', ["i1", "incremental-row"])
      const receipt = migrateSchema({
        sqlite,
        databasePath: ":memory:",
        migrations,
        currentDDL: targetDDL,
        applicationId: DATABASE_APPLICATION_ID,
        validate() {},
      })
      expect(receipt).toEqual({ action: "migrated", from: 1, to: 3 })
      expect(queryAllFinalized(sqlite, 'SELECT id, title, priority FROM "item"')).toEqual([
        { id: "i1", title: "incremental-row", priority: 1 },
      ])
    } finally {
      sqlite.close(true)
    }
  })

  test("DerivedIndexRegistry automatically self-heals stale memory_fts and conversation_user_fts on open and via Database.rebuildDerivedIndexes", async () => {
    await createTestDatabase()
    const projectID = Identifier.ascending("project")
    const fileID = Identifier.ascending("memory")
    const chunkID = Identifier.ascending("memory")
    const sessionID = Identifier.ascending("session")
    const messageID = Identifier.ascending("message")
    const partID = Identifier.ascending("part")
    const now = Date.now()

    // Seed authoritative rows in memory_file/memory_chunk and session/message/part,
    // then simulate a stale derived index version + empty FTS tables (as after a tokenizer update):
    editTestDatabase((sqlite) => {
      sqlite.run(
        "INSERT INTO project(id, worktree, sandboxes, generation, time_created, time_updated) VALUES(?, ?, '[]', ?, ?, ?)",
        [projectID, "/tmp/derived-index-test", randomUUID(), now, now],
      )
      sqlite.run(
        "INSERT INTO memory_file(id, project_id, title, source, kind, key, importance, confidence, time_created, time_updated) VALUES(?, ?, ?, 'user', 'fact', 'k1', 60, 75, ?, ?)",
        [fileID, projectID, "架构规范", now, now],
      )
      sqlite.run(
        "INSERT INTO memory_chunk(id, file_id, project_id, content, token_count, time_created, time_updated) VALUES(?, ?, ?, ?, 12, ?, ?)",
        [chunkID, fileID, projectID, "数据库派生索引自动重建机制", now, now],
      )
      sqlite.run(
        "INSERT INTO session(id, project_id, slug, directory, title, version, kind, metadata, permission, time_created, time_updated) VALUES(?, ?, 'slug', '/tmp/derived-index-test', 'Title', '1', 'assistant', '{}', NULL, ?, ?)",
        [sessionID, projectID, now, now],
      )
      sqlite.run(
        "INSERT INTO message(id, session_id, time_created, time_updated, data) VALUES(?, ?, ?, ?, ?)",
        [messageID, sessionID, now, now, JSON.stringify({ role: "user", author: "user" })],
      )
      sqlite.run(
        "INSERT INTO part(id, message_id, time_created, time_updated, data) VALUES(?, ?, ?, ?, ?)",
        [
          partID,
          messageID,
          now,
          now,
          JSON.stringify({ type: "text", text: "框架性一次改好数据库派生索引", source: "user", kind: "user_content" }),
        ],
      )
      // Simulate stale derived index versions while authoritative rows remain intact:
      sqlite.exec("DELETE FROM memory_fts; DELETE FROM conversation_user_fts;")
      sqlite.exec("UPDATE database_derived_index SET definition_version = 'stale@v0'")
    })

    // Reopen through Database.Client() — DerivedIndexRegistry reconciles both FTS5 indexes automatically without bumping user_version:
    expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: currentVersion }])
    expect(
      Database.allFinalized<{ chunk_id: string }>(
        "SELECT chunk_id FROM memory_fts WHERE memory_fts MATCH '派 生 索 引'",
      ),
    ).toEqual([{ chunk_id: chunkID }])
    expect(
      Database.allFinalized<{ part_id: string }>(
        "SELECT part_id FROM conversation_user_fts WHERE conversation_user_fts MATCH '框 架 性'",
      ),
    ).toEqual([{ part_id: partID }])

    // Verify fast-path reconcile on current versions performs zero rebuilds, while explicit rebuildDerivedIndexes refreshes targeted index:
    const explicit = Database.rebuildDerivedIndexes(["memory_fts"])
    expect(explicit).toEqual({ rebuilt: ["memory_fts"] })
    expect(
      Database.allFinalized<{ chunk_id: string }>(
        "SELECT chunk_id FROM memory_fts WHERE memory_fts MATCH '架 构 规 范'",
      ),
    ).toEqual([{ chunk_id: chunkID }])
  })

  test("reconcileDerivedIndexesInTransaction skips already-current indexes on the warm fast path", () => {
    const sqlite = new SQLite(":memory:")
    try {
      sqlite.exec(SCHEMA_DDL)
      const firstPass = reconcileDerivedIndexesInTransaction(sqlite)
      expect(firstPass.rebuilt.sort()).toEqual(DERIVED_INDEX_DEFINITIONS.map((d) => d.name).sort())
      const secondPass = reconcileDerivedIndexesInTransaction(sqlite)
      expect(secondPass).toEqual({ rebuilt: [] })
    } finally {
      sqlite.close(true)
    }
  })
})
