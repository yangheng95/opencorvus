import { afterEach, beforeEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { Database } from "@/storage/db"
import { inspectDatabaseHealth, repairDatabase } from "@/storage/db-doctor"
import { DERIVED_INDEX_DEFINITIONS } from "@/storage/derived-index"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { DATABASE_APPLICATION_ID, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { createTestDatabase, editTestDatabase, resetDatabase } from "../fixture/db"

const targetVersion = DATABASE_MIGRATIONS.at(-1)!.version
const missingIndexes = ["message_summary_idx", "part_calendar_idx", "tool_part_outcome_calendar_idx"]
const conversation = ["project", "session", "message", "part"].map(
  (table) => `SELECT rowid, * FROM ${table} ORDER BY rowid`,
)

beforeEach(resetDatabase)
afterEach(resetDatabase)

function createDriftedV20() {
  let original: unknown[][] = []
  editTestDatabase((db) => {
    db.exec("PRAGMA journal_mode=WAL; BEGIN")
    for (const migration of DATABASE_MIGRATIONS.slice(0, 20)) db.exec(migration.ddl ?? migration.sql!)
    db.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA user_version = 20`)
    for (const name of missingIndexes) db.exec(`DROP INDEX ${name}`)
    db.exec(`
      INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
        VALUES ('p','/project',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
      INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
        VALUES ('s','p','chat','/project','Preserved chat','1','assistant',1,1);
      INSERT INTO message(id,session_id,time_created,time_updated,data)
        VALUES ('u','s',2,2,'{"role":"user","author":"user","time":{"created":2}}'),
               ('a','s',3,3,'{"role":"assistant","parentID":"u","summary":true,"time":{"created":3}}');
      INSERT INTO part(id,message_id,time_created,time_updated,data)
        VALUES ('text','u',2,2,'{"type":"text","text":"Preserved question"}');
      COMMIT;
    `)
    original = conversation.map((sql) => queryAllFinalized(db, sql))
  })
  return original
}

test("missing database reports the requested path, target version and bilingual guidance", () => {
  const databasePath = path.join(path.dirname(Database.Path()), "missing.db")
  expect(inspectDatabaseHealth({ databasePath })).toMatchObject({
    status: "missing",
    exists: false,
    path: databasePath,
    sizeBytes: 0,
    targetVersion,
    recommendation: { en: expect.stringContaining("OpenCorvus"), zh: expect.stringContaining("数据库") },
  })
})

test("a healthy closed database retains its exact directory entries and file metadata", async () => {
  await createTestDatabase()
  const file = Database.Path()
  const inventory = () => ({
    names: fs.readdirSync(path.dirname(file)).sort(),
    size: fs.statSync(file).size,
    modified: fs.statSync(file).mtimeMs,
  })
  const before = inventory()
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "healthy",
    path: file,
    exists: true,
    sizeBytes: before.size,
    epoch: "ocv2",
    applicationId: DATABASE_APPLICATION_ID,
    userVersion: targetVersion,
    schemaVersion: expect.any(Number),
    journalMode: "wal",
    pendingMigrations: 0,
  })
  expect(inventory()).toEqual(before)
})

test("v20 with three missing indexes stays at v20 with the same backups until repair", () => {
  createDriftedV20()
  const backupDirectory = path.join(path.dirname(Database.Path()), "migration-backups")
  const backups = () => (fs.existsSync(backupDirectory) ? fs.readdirSync(backupDirectory).sort() : [])
  const before = backups()
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "upgrade_available",
    epoch: "ocv2",
    userVersion: 20,
    targetVersion,
    pendingMigrations: targetVersion - 20,
    backups: { migration: before.length },
  })
  expect(backups()).toEqual(before)
  using original = new SQLite(Database.Path(), { readonly: true })
  expect(schemaVersion(original)).toBe(20)
})

test("inspection reads committed changes from an active write-ahead log and preserves all three files", async () => {
  await createTestDatabase()
  const file = Database.Path()
  using writer = new SQLite(file)
  writer.exec(`PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = ${targetVersion + 1}`)
  const files = () => [file, `${file}-wal`, `${file}-shm`].map((name) => fs.readFileSync(name))
  const before = files()
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "version_ahead",
    userVersion: targetVersion + 1,
    targetVersion,
    journalMode: "wal",
    walSizeBytes: before[1].length,
    shmSizeBytes: before[2].length,
  })
  expect(files()).toEqual(before)
})

test("current schema reports every repairable difference in order and identifies stale full-text indexes", async () => {
  await createTestDatabase()
  editTestDatabase((db) =>
    db.exec(`
    DROP INDEX message_summary_idx;
    DROP TRIGGER project_generation_required_insert;
    DROP INDEX part_calendar_idx;
    CREATE INDEX part_calendar_idx ON part(id);
    CREATE INDEX extra_query_idx ON part(time_created);
    UPDATE database_derived_index SET definition_version = 'old' WHERE name = 'memory_fts';
  `),
  )
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "reconcilable_drift",
    reconcilableDrift: [
      "missing schema object index:message_summary_idx",
      "missing schema object trigger:project_generation_required_insert",
      "schema object index:part_calendar_idx differs from current DDL",
      "unexpected schema object index:extra_query_idx",
    ],
    staleDerivedIndexes: ["memory_fts"],
  })
})

test("missing authoritative metadata takes precedence over a missing query index", async () => {
  await createTestDatabase()
  editTestDatabase((db) => db.exec("DROP TABLE database_derived_index; DROP INDEX part_calendar_idx"))
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "authoritative_drift",
    authoritativeDrift: ["missing schema object table:database_derived_index"],
    reconcilableDrift: ["missing schema object index:part_calendar_idx"],
  })
})

test("a missing search definition record alone identifies the index to rebuild", async () => {
  await createTestDatabase()
  editTestDatabase((db) => db.exec("DELETE FROM database_derived_index WHERE name = 'conversation_user_fts'"))
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "reconcilable_drift",
    staleDerivedIndexes: ["conversation_user_fts"],
  })
  expect(repairDatabase().receipt.rebuiltDerivedIndexes).toEqual(["conversation_user_fts"])
  Database.close()
  expect(inspectDatabaseHealth().status).toBe("healthy")
})

test.each([
  [0, 21, "legacy", "legacy_rebuild_available"],
  [123, 20, "unknown", "authoritative_drift"],
  [DATABASE_APPLICATION_ID, 0, "ocv2", "authoritative_drift"],
] as const)(
  "classifies a populated file with application_id %i and user_version %i",
  (appId, version, epoch, status) => {
    editTestDatabase((db) =>
      db.exec(`
    CREATE TABLE history(id INTEGER PRIMARY KEY);
    PRAGMA application_id = ${appId};
    PRAGMA user_version = ${version};
  `),
    )
    expect(inspectDatabaseHealth()).toMatchObject({ status, epoch, applicationId: appId, userVersion: version })
  },
)

test("unreadable bytes retain SQLite's diagnostic code and message", () => {
  fs.writeFileSync(Database.Path(), "This file is not a SQLite database.")
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "locked_or_unreadable",
    exists: true,
    errorCode: "SQLITE_NOTADB",
    errorMessage: expect.any(String),
  })
})

test("an exclusive SQLite writer produces a busy diagnostic until it releases the file", () => {
  using writer = new SQLite(Database.Path())
  writer.exec("PRAGMA journal_mode = DELETE; PRAGMA user_version = 21; BEGIN EXCLUSIVE")
  expect(inspectDatabaseHealth()).toMatchObject({ status: "locked_or_unreadable", errorCode: "SQLITE_BUSY" })
  writer.exec("COMMIT")
  expect(inspectDatabaseHealth()).toMatchObject({ status: "legacy_rebuild_available", userVersion: 21 })
})

test("one repair archives a rollback-mode legacy database and opens the rebuilt database in WAL mode", () => {
  editTestDatabase((db) =>
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA user_version = 21;
      CREATE TABLE history(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
      INSERT INTO history VALUES (7, 'First question'), (12, '保留的回答');
    `),
  )
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "legacy_rebuild_available",
    userVersion: 21,
    journalMode: "delete",
  })

  const { path: file, receipt } = repairDatabase()
  expect(receipt).toMatchObject({ action: "rebuilt", legacyVersion: 21, to: targetVersion })
  Database.close()
  expect(path.dirname(receipt.backupPath!)).toBe(path.join(path.dirname(file), "legacy-backups"))
  using backup = new SQLite(receipt.backupPath!, { readonly: true })
  expect(schemaVersion(backup)).toBe(21)
  expect(queryAllFinalized(backup, "SELECT id, body FROM history ORDER BY id")).toEqual([
    { id: 7, body: "First question" },
    { id: 12, body: "保留的回答" },
  ])
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "healthy",
    epoch: "ocv2",
    userVersion: targetVersion,
    journalMode: "wal",
  })
})

test("repair upgrades v20, backs up the original rows and preserves the entire conversation", () => {
  const original = createDriftedV20()
  const result = repairDatabase()
  expect(result).toMatchObject({
    path: Database.Path(),
    receipt: {
      action: "migrated",
      from: 20,
      to: targetVersion,
      reconciledSchemaObjects: missingIndexes.map((name) => `index:${name}`),
    },
  })
  expect(conversation.map((sql) => Database.allFinalized(sql))).toEqual(original)
  expect(Database.allFinalized("SELECT part_id, message_id FROM conversation_user_fts")).toEqual([
    { part_id: "text", message_id: "u" },
  ])
  Database.close()
  using backup = new SQLite(result.receipt.backupPath!, { readonly: true })
  expect(schemaVersion(backup)).toBe(20)
  expect(conversation.map((sql) => queryAllFinalized(backup, sql))).toEqual(original)
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "healthy",
    userVersion: targetVersion,
    backups: { latestMigrationBackup: result.receipt.backupPath },
  })
})

test("repair restores current objects, refreshes stale metadata and explicitly rebuilds every search index", async () => {
  await createTestDatabase()
  editTestDatabase((db) =>
    db.exec(`
    DROP INDEX part_calendar_idx;
    DROP TRIGGER project_generation_required_insert;
    UPDATE database_derived_index SET definition_version = 'stale' WHERE name = 'memory_fts';
  `),
  )
  expect(inspectDatabaseHealth().status).toBe("reconcilable_drift")
  const result = repairDatabase({ rebuildFts: true })
  expect(result).toEqual({
    path: Database.Path(),
    receipt: {
      action: "validated",
      from: targetVersion,
      to: targetVersion,
      reconciledSchemaObjects: ["index:part_calendar_idx", "trigger:project_generation_required_insert"],
      rebuiltDerivedIndexes: DERIVED_INDEX_DEFINITIONS.map(({ name }) => name),
    },
    rebuiltDerivedIndexes: DERIVED_INDEX_DEFINITIONS.map(({ name }) => name),
  })
  result.receipt.from = 0
  expect(Database.lastSchemaReceipt()?.from).toBe(targetVersion)
  Database.close()
  expect(inspectDatabaseHealth().status).toBe("healthy")
})

test("metadata triggers retire before the first rebuild write, preserving database identity", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  editTestDatabase((db) =>
    db.exec(`
    UPDATE database_derived_index SET definition_version='old' WHERE name='memory_fts';
    CREATE TRIGGER old_cleanup AFTER UPDATE ON database_derived_index BEGIN DELETE FROM database_authority; END;
  `),
  )
  expect(repairDatabase().receipt).toMatchObject({
    action: "validated",
    rebuiltDerivedIndexes: ["memory_fts"],
    reconciledSchemaObjects: ["trigger:old_cleanup"],
  })
  expect(Database.Identity()).toBe(identity)
  Database.close()
  expect(inspectDatabaseHealth().status).toBe("healthy")
})

test.each(DERIVED_INDEX_DEFINITIONS.map(({ name }) => name))("ordinary %s retains its original rows", async (name) => {
  await createTestDatabase()
  editTestDatabase((db) =>
    db.exec(`DROP TABLE ${name}; CREATE TABLE ${name}(body TEXT);
    INSERT INTO ${name} VALUES('preserved'); DELETE FROM database_derived_index WHERE name='${name}'`),
  )
  expect(inspectDatabaseHealth().status).toBe("authoritative_drift")
  expect(() => repairDatabase({ rebuildFts: true })).toThrow("Unrecognized FTS5 ownership")
  Database.close()
  using retained = new SQLite(Database.Path(), { readonly: true })
  expect(queryAllFinalized(retained, `SELECT body FROM ${name}`)).toEqual([{ body: "preserved" }])
})

test.each([false, true])("a missing projection with current metadata rebuilds from source, forced=%s", (force) => {
  createDriftedV20()
  repairDatabase()
  editTestDatabase((db) => db.exec("DROP TABLE conversation_user_fts"))
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "reconcilable_drift",
    staleDerivedIndexes: ["conversation_user_fts"],
  })
  if (force) repairDatabase({ rebuildFts: true })
  else Database.Client()
  expect(Database.lastSchemaReceipt()?.rebuiltDerivedIndexes).toEqual(
    force ? DERIVED_INDEX_DEFINITIONS.map(({ name }) => name) : ["conversation_user_fts"],
  )
  expect(
    Database.allFinalized("SELECT part_id FROM conversation_user_fts WHERE conversation_user_fts MATCH 'preserved'"),
  ).toEqual([{ part_id: "text" }])
})

test("doctor and admission identify the offending foreign key from committed WAL frames", async () => {
  await createTestDatabase()
  using writer = new SQLite(Database.Path())
  writer.exec(`PRAGMA foreign_keys=OFF; PRAGMA wal_autocheckpoint=0;
    INSERT INTO rsi_budget_reservation(call_id,op_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    VALUES('orphan','missing','step',1,'2026-12-25',1,'{}','held',1,1)`)
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "integrity_error",
    errorCode: "DATA_INTEGRITY_ERROR",
    errorMessage: expect.stringContaining('"parent":"rsi_operation"'),
  })
  try {
    Database.Client()
    throw new Error("expected integrity failure")
  } catch (error) {
    expect(error).toMatchObject({
      data: { code: "DATA_INTEGRITY_ERROR", message: expect.stringContaining("rsi_budget_reservation") },
    })
  }
  expect(queryAllFinalized(writer, "SELECT call_id FROM rsi_budget_reservation")).toEqual([{ call_id: "orphan" }])
})

test("doctor reports the unknown epoch of an otherwise empty database", () => {
  editTestDatabase((db) => db.exec("PRAGMA application_id=1234"))
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "authoritative_drift",
    errorCode: "SCHEMA_BASELINE_REQUIRED",
    applicationId: 1234,
    userVersion: 0,
  })
})

test("a live explicit rebuild retires a peer's stale trigger before touching metadata", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  using peer = new SQLite(Database.Path())
  peer.exec(
    `CREATE TRIGGER stale_peer AFTER UPDATE ON database_derived_index BEGIN DELETE FROM database_authority; END`,
  )
  expect(Database.rebuildDerivedIndexes(["memory_fts"])).toEqual({ rebuilt: ["memory_fts"] })
  expect(Database.Identity()).toBe(identity)
  expect(inspectDatabaseHealth().status).toBe("healthy")
})

test("a WAL commit during the copy yields busy, then a coherent version on retry", async () => {
  await createTestDatabase()
  const file = Database.Path()
  using writer = new SQLite(file)
  writer.exec(`PRAGMA wal_autocheckpoint=0; PRAGMA user_version=${targetVersion}`)
  const copy = fs.copyFileSync
  fs.copyFileSync = (source, destination, flags) => {
    copy(source, destination, flags)
    if (source === file + "-wal") writer.exec(`PRAGMA user_version=${targetVersion + 1}`)
  }
  try {
    expect(inspectDatabaseHealth()).toMatchObject({ status: "locked_or_unreadable", errorCode: "EBUSY" })
  } finally {
    fs.copyFileSync = copy
  }
  expect(inspectDatabaseHealth()).toMatchObject({ status: "version_ahead", userVersion: targetVersion + 1 })
})
