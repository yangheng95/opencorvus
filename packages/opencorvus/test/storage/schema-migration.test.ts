import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import {
  DATABASE_APPLICATION_ID,
  migrateSchema,
  validateMigrationRegistry,
  schemaVersion,
  SchemaMigrationError,
  type SchemaMigration,
  type SchemaMigrationProgress,
} from "../../src/storage/schema-migration"
import { readSchemaObjectShape } from "../../src/storage/schema-contract"
import { Database, DatabaseUnavailableError } from "../../src/storage/db"
import { extractDatabaseFailureDiagnostics } from "../../src/storage/db-errors"
import { SCHEMA_DDL } from "../../src/storage/ddl"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { resetDatabase, createTestDatabase, editTestDatabase } from "../fixture/db"

afterEach(resetDatabase)

const first = 'CREATE TABLE "note" ("id" TEXT PRIMARY KEY, "body" TEXT NOT NULL, "bytes" BLOB);'
const second =
  'CREATE TABLE "note" ("id" TEXT PRIMARY KEY, "body" TEXT NOT NULL, "bytes" BLOB, "priority" INTEGER NOT NULL DEFAULT 3); CREATE INDEX "note_body" ON "note"("body");'

function read<T = Record<string, unknown>>(sqlite: SQLite, sql: string): T[] {
  const statement = sqlite.query(sql)
  try {
    return statement.all() as T[]
  } finally {
    statement.finalize()
  }
}

function fixture(ddl = first, version = 1) {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration tests require the isolated test runtime")
  const directory = fs.mkdtempSync(path.join(root, "sqlite-migration-"))
  const databasePath = path.join(directory, "history.db")
  const sqlite = new SQLite(databasePath)
  sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000")
  sqlite.exec(ddl)
  sqlite.exec(`PRAGMA user_version = ${version}`)
  return {
    sqlite,
    databasePath,
    directory,
    [Symbol.dispose]() {
      this.sqlite.close(true)
      fs.rmSync(directory, { recursive: true, force: true })
    },
  }
}

function run(value: ReturnType<typeof fixture>, migrations: SchemaMigration[], validate = () => {}) {
  return migrateSchema({ ...value, migrations, currentDDL: migrations.at(-1)!.ddl!, validate })
}

test("a later preparation runs between its declared predecessor and the unchanged historical guard", () => {
  using value = fixture()
  value.sqlite.exec("INSERT INTO note(id,body) VALUES('original','uncertain')")
  const calls: string[] = []
  const receipt = run(value, [
    { version: 1, name: "baseline", ddl: first },
    {
      version: 2,
      name: "historical guard",
      ddl: first,
      migrate: (db) => {
        calls.push("historical guard")
        expect(read(db, "SELECT id,body FROM note")).toEqual([{ id: "original", body: "preserved recovery" }])
      },
    },
    {
      version: 3,
      name: "published recovery",
      ddl: first,
      prepare: {
        beforeVersion: 2,
        run: (db) => {
          calls.push("preparation")
          db.exec("UPDATE note SET body='preserved recovery'")
        },
      },
      migrate: () => {
        calls.push("recovery revision")
      },
    },
  ])
  expect({ calls, version: schemaVersion(value.sqlite) }).toEqual({
    calls: ["preparation", "historical guard", "recovery revision"],
    version: 3,
  })
  using backup = new SQLite(receipt.backupPath!, { readonly: true })
  expect(read(backup, "SELECT id,body FROM note")).toEqual([{ id: "original", body: "uncertain" }])
})

test("an invalid preparation boundary returns the explicit registry contract", () => {
  using value = fixture()
  expect(() =>
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      { version: 2, name: "invalid preparation", ddl: first, prepare: { beforeVersion: 2, run() {} } },
    ]),
  ).toThrow("Migration 2 preparation must precede an existing earlier migration after its predecessor.")
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, "SELECT * FROM note") }).toEqual({
    version: 1,
    rows: [],
  })
})

test("the application migration chain constructs the current schema", () => {
  expect(validateMigrationRegistry(DATABASE_MIGRATIONS, SCHEMA_DDL)).toBe(DATABASE_MIGRATIONS.at(-1)!.version)
})

const writableNotes = `
  CREATE VIEW notes AS SELECT id, body FROM note;
  CREATE TRIGGER add_note INSTEAD OF INSERT ON notes BEGIN
    INSERT INTO note(id,body) VALUES(NEW.id, NEW.body);
  END;
`

test("the registry accepts declarative additions at the same version and the opener installs them", () => {
  const migrations = [{ version: 1, name: "notes", ddl: first }]
  const currentDDL = first + "CREATE INDEX note_body ON note(body);" + writableNotes
  expect(validateMigrationRegistry(migrations, currentDDL)).toBe(1)
  using value = fixture()
  expect(migrateSchema({ ...value, migrations, currentDDL, validate() {} })).toEqual({
    action: "validated",
    from: 1,
    to: 1,
    reconciledSchemaObjects: ["index:note_body", "trigger:add_note", "view:notes"],
  })
  value.sqlite.exec("INSERT INTO notes VALUES('one', 'written through the view')")
  expect(read(value.sqlite, "SELECT id,body FROM note INDEXED BY note_body")).toEqual([
    { id: "one", body: "written through the view" },
  ])
})

test("a versioned table rebuild restores the view before its write trigger and enforces uniqueness", () => {
  const dependencies = "CREATE UNIQUE INDEX note_unique ON note(body);" + writableNotes
  using value = fixture(first + dependencies)
  value.sqlite.exec("INSERT INTO notes VALUES('a', 'original')")
  expect(run(value, [
    { version: 1, name: "notes", ddl: first + dependencies },
    { version: 2, name: "priority", ddl: second + dependencies },
  ])).toMatchObject({ action: "migrated", from: 1, to: 2 })
  value.sqlite.exec("INSERT INTO notes VALUES('b', 'added')")
  expect(read(value.sqlite, "SELECT id,body,priority FROM note ORDER BY id")).toEqual([
    { id: "a", body: "original", priority: 3 },
    { id: "b", body: "added", priority: 3 },
  ])
  expect(() => value.sqlite.exec("INSERT INTO notes VALUES('c', 'original')")).toThrow(
    expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }),
  )
})

test.each([
  ["CREATE VIEW notes AS SELECT label FROM note", "no such column: label"],
  ["CREATE TRIGGER edited AFTER UPDATE OF body ON note BEGIN SELECT NEW.label; END", "no such column: NEW.label"],
])("registry replay resolves deferred references in %s", (declaration, message) => {
  const migrations = [{ version: 1, name: "notes", ddl: first }]
  expect(() => validateMigrationRegistry(migrations, first + declaration)).toThrow(
    expect.objectContaining({ code: "SQLITE_ERROR", message }),
  )
})

test.each([
  ["CREATE TABLE extra(id TEXT)", "missing schema object table:extra"],
  ["ALTER TABLE note ADD COLUMN updated INTEGER", "schema object table:note differs from current DDL"],
  ["CREATE UNIQUE INDEX note_unique ON note(body)", "missing schema object index:note_unique"],
])("the registry requires a migration for %s", (change, drift) => {
  const migrations = [{ version: 1, name: "notes", ddl: first }]
  const currentDDL = first + change
  const failure = expect.objectContaining({
    code: "SCHEMA_MIGRATION_REQUIRED",
    message: `The application schema requires a new versioned migration: ${drift}`,
  })
  expect(() => validateMigrationRegistry(migrations, currentDDL)).toThrow(failure)
  using value = fixture(currentDDL)
  expect(() => migrateSchema({ ...value, migrations, currentDDL, validate() {} })).toThrow(failure)
})

test("the production fast path checks registry metadata and validates the actual database", () => {
  using value = fixture()
  const open = (migrations: SchemaMigration[]) =>
    migrateSchema({ ...value, migrations, currentDDL: first, skipRegistryReplay: true, validate() {} })
  const baseline = { version: 1, name: "notes", ddl: first }
  expect(() => open([baseline, { version: 3, name: "gap" }])).toThrow(
    "Database migrations must declare a contiguous sequence beginning at version 1.",
  )
  expect(() => open([{ version: 1, name: "missing baseline" }])).toThrow(
    "Database migration version 1 must declare the baseline ddl.",
  )
  expect(() => open([baseline, { version: 2, name: "repair", prepare: { beforeVersion: 2, run() {} } }])).toThrow(
    "Migration 2 preparation must precede an existing earlier migration after its predecessor.",
  )
  expect(open([{ ...baseline, ddl: second }])).toEqual({ action: "validated", from: 1, to: 1 })
  value.sqlite.exec("ALTER TABLE note ADD COLUMN extra TEXT")
  expect(() => open([baseline])).toThrow(expect.objectContaining({ code: "SCHEMA_MIGRATION_REQUIRED" }))
})

test("version 11 goals retain their current reply delay and immutable history through upgrade", () => {
  const before = DATABASE_MIGRATIONS.slice(0, 11).map(step => step.ddl ?? step.sql).join("\n")
  using value = fixture(before, 11)
  const { sqlite } = value
  sqlite.exec(`
    PRAGMA application_id=${DATABASE_APPLICATION_ID};
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES ('p','/project',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES ('s','p','goal','/project','Keep working','1','assistant',1,1);
    INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,source,seq,emitted_at,payload) VALUES
      ('g','event','continuous_goal.created','session','s','continuous-goal',1,5,
        '{"owner":{"kind":"chat","id":"s"},"input":{"requestID":"start","objective":"Finish the review"}}'),
      ('r','event','continuous_goal.updated','session','s','continuous-goal',2,20,
        '{"goal_id":"g","input":{"status":"active","reason":"user_resumed","requestID":"resume","goalID":"g","expectedRevision":"g"}}');
    INSERT INTO session_event(session_id,seq,kind,ref_id,time_created,payload) VALUES
      ('s',1,'assistant_turn','prior',10,'{"completed_at":10}'),
      ('s',2,'assistant_turn','same',20,'{"completed_at":20}'),
      ('s',3,'assistant_turn','later',21,'{"completed_at":21}');
  `)
  const upgrade = () => migrateSchema({
    sqlite, databasePath: value.databasePath, currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID, validate() {},
  })
  const migrated = upgrade()
  const history = "SELECT ref_id, payload FROM session_event WHERE session_id='s' ORDER BY seq"
  const original = [
    { ref_id: "prior", payload: '{"completed_at":10}' },
    { ref_id: "same", payload: '{"completed_at":20}' },
    { ref_id: "later", payload: '{"completed_at":21}' },
  ]
  const backup = new SQLite(migrated.backupPath!, { readonly: true })
  try {
    expect(schemaVersion(backup)).toBe(11)
    expect(read(backup, history)).toEqual(original)
    expect(upgrade().action).toBe("validated")
    expect(read(sqlite, history)).toEqual([
      ...original, { ref_id: "r", payload: '{"control_kind":"goal_reply_boundary","through_seq":1}' },
    ])
    sqlite.exec(`INSERT INTO session_event(session_id,seq,kind,ref_id,time_created,payload)
      VALUES ('s',5,'assistant_turn','after',22,'{"completed_at":22}')`)
    expect(read(sqlite, "SELECT seq, ref_id FROM session_event WHERE seq=5")).toEqual([{ seq: 5, ref_id: "after" }])
  } finally {
    backup.close()
  }
})

test("upgrading a version 5 project preserves original permission replies and their backup", () => {
  const before = DATABASE_MIGRATIONS.slice(0, 5).map(step => step.ddl ?? step.sql).join("\n")
  using value = fixture(before, 5)
  const { sqlite } = value
  sqlite.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}`)
  const properties = JSON.stringify({ requestID: "r", sessionID: "s", decision: "deny", actorID: "review", autoReply: true })
  sqlite.run(`INSERT INTO bus_publication_outbox (occurrence_id, project_id, directory, event_type, properties, time_created)
    VALUES ('reply', 'p', 'project', 'permission.replied', ?, 145)`, [properties])
  const result = migrateSchema({
    sqlite, databasePath: value.databasePath, currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID,
    validate() {
      expect(read(sqlite, "SELECT properties FROM bus_publication_outbox WHERE occurrence_id = 'reply'"))
        .toEqual([{ properties }])
    },
  })
  expect(result).toMatchObject({ action: "migrated", from: 5, to: DATABASE_MIGRATIONS.at(-1)!.version })
  const backup = new SQLite(result.backupPath!, { readonly: true })
  try {
    expect(schemaVersion(backup)).toBe(5)
    const selection = "SELECT occurrence_id, properties, time_created FROM bus_publication_outbox"
    const rows = [{ occurrence_id: "reply", properties, time_created: 145 }]
    expect(read(backup, selection)).toEqual(rows)
    expect(read(sqlite, selection)).toEqual(rows)
    const plan = read(sqlite, `EXPLAIN QUERY PLAN
      SELECT occurrence_id FROM bus_publication_outbox
      WHERE project_id = 'p' AND event_type = 'permission.replied'
        AND json_type(properties, '$.autoReply') = 'true'
        AND json_extract(properties, '$.requestID') = 'r'
        AND json_extract(properties, '$.sessionID') = 's'
        AND json_extract(properties, '$.decision') = 'deny'
        AND json_extract(properties, '$.actorID') = 'review'
        AND json_type(properties, '$.userInput') IS NULL`)
    expect(plan).toMatchObject([{ detail: expect.stringContaining("permission_auto_reply_idx") }])
  } finally {
    backup.close(true)
  }
})

test("version 45 keeps existing Question answer bytes in the upgraded database and version 44 backup", () => {
  const through44 = DATABASE_MIGRATIONS.slice(0, 44)
  const before = through44.slice(through44.findLastIndex(step => step.ddl !== undefined))
    .map(step => step.ddl ?? step.sql).join("\n;\n")
  using value = fixture(before, 44)
  const { sqlite, databasePath } = value
  sqlite.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}`)
  const properties = JSON.stringify({ sessionID: "s", requestID: "q", answers: [["2 "], ["6"], [" 03  "]], timeResolved: 145 })
  sqlite.run(`INSERT INTO bus_publication_outbox (occurrence_id, project_id, directory, event_type, properties, time_created)
    VALUES ('question-reply', 'p', 'project', 'question.replied', ?, 145)`, [properties])
  const select = "SELECT properties FROM bus_publication_outbox WHERE occurrence_id = 'question-reply'"
  const result = migrateSchema({
    sqlite, databasePath, currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID,
    validate() {
      expect(read(sqlite, select)).toEqual([{ properties }])
    },
  })
  expect(result).toMatchObject({ action: "migrated", from: 44, to: DATABASE_MIGRATIONS.at(-1)!.version })
  const backup = new SQLite(result.backupPath!, { readonly: true })
  try {
    expect(schemaVersion(backup)).toBe(44)
    expect(read(backup, select)).toEqual([{ properties }])
  } finally {
    backup.close(true)
  }
})

test("incremental sql-only revisions advance schema cleanly without duplicating full baseline DDL", () => {
  using value = fixture(first, 1)
  value.sqlite.run('INSERT INTO "note" (rowid, id, body, bytes) VALUES (17, ?, ?, ?)', [
    "inc-1",
    "增量迁移验证",
    Buffer.from([1, 2, 3]),
  ])
  const result = migrateSchema({
    ...value,
    currentDDL: second,
    migrations: [
      { version: 1, name: "baseline", ddl: first },
      {
        version: 2,
        name: "add-priority-incremental",
        sql: 'ALTER TABLE "note" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 3; CREATE INDEX "note_body" ON "note"("body");',
      },
    ],
    validate() {},
  })
  expect(result).toMatchObject({
    action: "migrated",
    from: 1,
    to: 2,
    backupPath: expect.any(String),
  })
  expect(read(value.sqlite, 'SELECT rowid, id, body, priority FROM "note"')).toEqual([
    { rowid: 17, id: "inc-1", body: "增量迁移验证", priority: 3 },
  ])
})

test("the production opener creates and reopens the current database version and identity", async () => {
  await createTestDatabase()
  const progress: SchemaMigrationProgress[] = []
  const version = DATABASE_MIGRATIONS.length
  Database.prepareClient((event) => {
    progress.push(event)
    throw new Error("Progress sink unavailable")
  })
  const identity = Database.Identity()
  expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: version }])
  Database.close()
  expect(Database.Identity()).toBe(identity)
  expect(progress).toEqual([{ stage: "opening_db" }, { stage: "reconciling_schema", from: version, to: version }])
})

const priorityMigrations = [
  { version: 1, name: "baseline", ddl: first },
  { version: 2, name: "priority", ddl: second },
]

test("a cached WAL reader keeps the original version until its real close permits the upgrade", () => {
  using value = fixture()
  value.sqlite.exec("INSERT INTO note(id,body) VALUES('owner','original')")
  const reader = new SQLite(value.databasePath, { readonly: true })
  try {
    expect({ version: schemaVersion(reader), rows: read(reader, "SELECT id,body FROM note") }).toEqual({
      version: 1,
      rows: [{ id: "owner", body: "original" }],
    })
    value.sqlite.exec("PRAGMA busy_timeout=20")
    expect(() => run(value, priorityMigrations)).toThrow(expect.objectContaining({ code: "SQLITE_BUSY" }))
    expect({
      version: schemaVersion(value.sqlite),
      mode: read(value.sqlite, "PRAGMA main.locking_mode"),
      timeout: read(value.sqlite, "PRAGMA busy_timeout"),
      rows: read(reader, "SELECT id,body FROM note"),
    }).toEqual({
      version: 1,
      mode: [{ locking_mode: "normal" }],
      timeout: [{ timeout: 20 }],
      rows: [{ id: "owner", body: "original" }],
    })
  } finally {
    reader.close(true)
  }
  const result = run(value, priorityMigrations)
  const reopened = new SQLite(value.databasePath, { readonly: true })
  try {
    expect({
      from: result.from,
      to: result.to,
      version: schemaVersion(reopened),
      rows: read(reopened, "SELECT id,body,priority FROM note"),
    }).toEqual({
      from: 1,
      to: 2,
      version: 2,
      rows: [{ id: "owner", body: "original", priority: 3 }],
    })
    expect(read(value.sqlite, "PRAGMA main.locking_mode")).toEqual([{ locking_mode: "normal" }])
  } finally {
    reopened.close(true)
  }
}, 35_000)

test.each(["DELETE", "TRUNCATE", "PERSIST"])(
  "a %s database and its restored snapshot upgrade under a releasable WAL guard",
  (mode) => {
    using value = fixture()
    value.sqlite.exec(`PRAGMA journal_mode=${mode}; INSERT INTO note(id,body) VALUES('a','one'),('b','two')`)
    const original = [
      { id: "a", body: "one" },
      { id: "b", body: "two" },
    ]
    function upgrade(sqlite: SQLite, databasePath: string, timeout: number) {
      sqlite.exec(`PRAGMA busy_timeout=${timeout}; PRAGMA foreign_keys=ON`)
      const receipt = migrateSchema({
        sqlite,
        databasePath,
        migrations: priorityMigrations,
        currentDDL: second,
        validate() {
          expect(read(sqlite, "PRAGMA main.locking_mode")).toEqual([{ locking_mode: "exclusive" }])
          expect(read(sqlite, "PRAGMA busy_timeout")).toEqual([{ timeout: Math.max(15_000, timeout) }])
        },
      })
      expect(receipt).toMatchObject({ action: "migrated", from: 1, to: 2 })
      expect(read(sqlite, "PRAGMA main.journal_mode")).toEqual([{ journal_mode: "wal" }])
      expect(read(sqlite, "PRAGMA main.locking_mode")).toEqual([{ locking_mode: "normal" }])
      expect(read(sqlite, "PRAGMA busy_timeout")).toEqual([{ timeout }])
      expect(read(sqlite, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }])
      using reader = new SQLite(databasePath, { readonly: true })
      expect(schemaVersion(reader)).toBe(2)
      expect(read(reader, "SELECT id,body,priority FROM note ORDER BY id")).toEqual(
        original.map((row) => ({ ...row, priority: 3 })),
      )
      const backupPath = receipt.backupPath!
      expect(path.dirname(backupPath)).toBe(path.join(value.directory, "migration-backups"))
      expect([...fs.readFileSync(backupPath).subarray(18, 20)]).toEqual([1, 1])
      using backup = new SQLite(backupPath, { readonly: true })
      expect(schemaVersion(backup)).toBe(1)
      expect(read(backup, "SELECT id,body FROM note ORDER BY id")).toEqual(original)
      return backupPath
    }
    const snapshot = upgrade(value.sqlite, value.databasePath, 57)
    const restoredPath = path.join(value.directory, "restored.db")
    fs.copyFileSync(snapshot, restoredPath)
    using restored = new SQLite(restoredPath)
    expect(read(restored, "PRAGMA main.journal_mode")).toEqual([{ journal_mode: "delete" }])
    upgrade(restored, restoredPath, 21_000)
  },
)

test("a rollback writer retains ownership and the upgrader reports SQLite busy with its settings restored", () => {
  using value = fixture()
  value.sqlite.exec(
    "PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=37; INSERT INTO note(id,body) VALUES('rollback','retained')",
  )
  using writer = new SQLite(value.databasePath)
  writer.exec("BEGIN IMMEDIATE; UPDATE note SET body='in progress'")
  let error: unknown
  try {
    run(value, priorityMigrations)
  } catch (caught) {
    error = caught
  }
  expect(error).toMatchObject({ code: "SQLITE_BUSY" })
  expect(extractDatabaseFailureDiagnostics(error)).toEqual({ errorCode: "SQLITE_BUSY" })
  expect(read(writer, "SELECT body FROM note")).toEqual([{ body: "in progress" }])
  writer.exec("ROLLBACK")
  expect({
    version: schemaVersion(value.sqlite),
    journal: read(value.sqlite, "PRAGMA journal_mode"),
    locking: read(value.sqlite, "PRAGMA locking_mode"),
    timeout: read(value.sqlite, "PRAGMA busy_timeout"),
    integrity: read(value.sqlite, "PRAGMA integrity_check"),
    rows: read(value.sqlite, "SELECT id,body FROM note"),
  }).toEqual({
    version: 1,
    journal: [{ journal_mode: "delete" }],
    locking: [{ locking_mode: "normal" }],
    timeout: [{ timeout: 37 }],
    integrity: [{ integrity_check: "ok" }],
    rows: [{ id: "rollback", body: "retained" }],
  })
}, 35_000)

test("migration progress precedes each operation and observer errors leave the transaction intact", () => {
  using value = fixture()
  const events: (SchemaMigrationProgress | string)[] = []
  const receipt = migrateSchema({
    ...value,
    migrations: [
      priorityMigrations[0]!,
      {
        ...priorityMigrations[1]!,
        migrate() {
          events.push("apply 2")
        },
      },
      {
        version: 3,
        name: "final",
        migrate() {
          events.push("apply 3")
        },
      },
    ],
    currentDDL: second,
    onProgress(event) {
      events.push(event)
      throw new Error("Progress sink unavailable")
    },
    reconcileDerivedIndexes() {
      events.push("reconcile")
      return { rebuilt: [] }
    },
    validate() {
      events.push("validate")
    },
  })
  expect(events).toEqual([
    { stage: "backing_up", from: 1, to: 3 },
    { stage: "migrating", from: 1, to: 3, current: 2 },
    "apply 2",
    { stage: "migrating", from: 1, to: 3, current: 3 },
    "apply 3",
    { stage: "reconciling_schema", from: 1, to: 3 },
    "reconcile",
    { stage: "verifying", from: 1, to: 3 },
    "validate",
  ])
  expect({ action: receipt.action, version: schemaVersion(value.sqlite) }).toEqual({ action: "migrated", version: 3 })
})

test("failed retries retain the last two recoverable snapshots per upgrade tag", () => {
  using value = fixture()
  const failedUpgrade = (migrations: SchemaMigration[], body: string) => {
    value.sqlite.run("INSERT OR REPLACE INTO note(id,body) VALUES('retry',?)", [body])
    let error: unknown
    try {
      run(value, migrations, () => {
        throw new Error("invalid application fact")
      })
    } catch (caught) {
      error = caught
    }
    if (!(error instanceof SchemaMigrationError) || !error.backupPath) throw error
    const backupPath = error.backupPath
    expect(extractDatabaseFailureDiagnostics(error)).toEqual({ errorCode: "SCHEMA_MIGRATION_FAILED", backupPath })
    using backup = new SQLite(backupPath, { readonly: true })
    expect({ version: schemaVersion(backup), rows: read(backup, "SELECT body FROM note") }).toEqual({
      version: 1,
      rows: [{ body }],
    })
    return path.basename(backupPath)
  }
  const other = failedUpgrade([...priorityMigrations, { version: 3, name: "third", ddl: second }], "other")
  const directory = path.join(value.directory, "migration-backups")
  const recent: string[] = []
  for (const body of ["first", "second", "third", "fourth"]) {
    recent.push(failedUpgrade(priorityMigrations, body))
    expect(fs.readdirSync(directory).sort()).toEqual([other, ...recent.slice(-2)].sort())
  }
})

test("a blocked production upgrade exposes the source and backup through nested startup errors", async () => {
  await resetDatabase()
  const databasePath = Database.Path()
  fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  editTestDatabase((sqlite) => {
    for (const step of DATABASE_MIGRATIONS.slice(0, 20)) sqlite.exec(step.ddl ?? step.sql!)
    sqlite.exec(`
      CREATE TABLE retained_note(body TEXT);
      INSERT INTO retained_note VALUES ('original');
      PRAGMA application_id = ${DATABASE_APPLICATION_ID};
      PRAGMA user_version = 20;
    `)
  })
  let error: unknown
  try {
    Database.prepareClient()
  } catch (caught) {
    error = caught
  }
  const diagnostics = extractDatabaseFailureDiagnostics(new AggregateError([error], "startup failed"))
  expect(diagnostics).toMatchObject({ errorCode: "SCHEMA_MIGRATION_REQUIRED", databasePath })
  using backup = new SQLite(diagnostics.backupPath!, { readonly: true })
  expect(schemaVersion(backup)).toBe(20)
  expect(read(backup, "SELECT body FROM retained_note")).toEqual([{ body: "original" }])
}, 35_000)

test("the production opener diagnoses a pre-baseline database and retains its physical identity", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  editTestDatabase((sqlite) => sqlite.exec("PRAGMA user_version=0"))
  let error: unknown
  try {
    Database.Client()
  } catch (caught) {
    error = caught
  }
  expect(DatabaseUnavailableError.isInstance(error) ? error.data : undefined).toMatchObject({
    code: "SCHEMA_BASELINE_REQUIRED",
    operation: "Database.Client.schemaMigration",
  })
  expect(extractDatabaseFailureDiagnostics(error)).toEqual({
    errorCode: "SCHEMA_BASELINE_REQUIRED",
    databasePath: Database.Path(),
  })
  editTestDatabase((sqlite) => {
    expect(schemaVersion(sqlite)).toBe(0)
    sqlite.exec(`PRAGMA user_version=${DATABASE_MIGRATIONS.at(-1)!.version}`)
  })
  expect(Database.Identity()).toBe(identity)
})

test("sequential revisions retain rowid, Unicode text and binary values while adding a required default", () => {
  using value = fixture()
  value.sqlite.run('INSERT INTO "note" (rowid,id,body,bytes) VALUES (41,?,?,?)', [
    "n1",
    "来源与历史",
    Buffer.from([0, 127, 255]),
  ])
  const receipt = run(value, [
    { version: 1, name: "initial", ddl: first },
    { version: 2, name: "priority", ddl: second },
  ])
  expect({ from: receipt.from, to: receipt.to, version: schemaVersion(value.sqlite) }).toEqual({
    from: 1,
    to: 2,
    version: 2,
  })
  expect(read(value.sqlite, 'SELECT rowid,id,body,bytes,priority FROM "note"')).toEqual([
    { rowid: 41, id: "n1", body: "来源与历史", bytes: Buffer.from([0, 127, 255]), priority: 3 },
  ])
  expect(read(value.sqlite, "SELECT name FROM sqlite_schema WHERE type='index' AND name='note_body'")).toEqual([
    { name: "note_body" },
  ])
  const backup = new SQLite(receipt.backupPath!, { readonly: true })
  try {
    expect(read(backup, 'SELECT rowid,id,body,bytes FROM "note"')).toEqual([
      { rowid: 41, id: "n1", body: "来源与历史", bytes: Buffer.from([0, 127, 255]) },
    ])
    expect(schemaVersion(backup)).toBe(1)
  } finally {
    backup.close(true)
  }
  expect(
    run(value, [
      { version: 1, name: "initial", ddl: first },
      { version: 2, name: "priority", ddl: second },
    ]),
  ).toEqual({ action: "validated", from: 2, to: 2 })
})

test("an explicit version migration renames the original field before reaching the new canonical table", () => {
  using value = fixture(first, 1)
  value.sqlite.run('INSERT INTO "note" (id,body) VALUES (?,?)', ["rename", "原始正文"])
  const target = first.replace('"body"', '"content"')
  run(value, [
    { version: 1, name: "initial", ddl: first },
    {
      version: 2,
      name: "rename-body",
      ddl: target,
      migrate: (sqlite) => {
        sqlite.exec('ALTER TABLE "note" RENAME COLUMN "body" TO "content"')
      },
    },
  ])
  expect(read(value.sqlite, 'SELECT id,content FROM "note"')).toEqual([{ id: "rename", content: "原始正文" }])
  expect(schemaVersion(value.sqlite)).toBe(2)
})

test("the complete current baseline advances to a declared revision with its real objects and identity retained", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  const databasePath = Database.Path()
  Database.close()
  const sqlite = new SQLite(databasePath)
  const addition = 'CREATE TABLE "migration_receipt" ("id" TEXT PRIMARY KEY, "body" TEXT NOT NULL);'
  const target = SCHEMA_DDL + addition
  const fromVersion = DATABASE_MIGRATIONS.at(-1)!.version
  const nextVersion = fromVersion + 1
  try {
    const result = migrateSchema({
      sqlite,
      databasePath,
      currentDDL: target,
      migrations: [
        ...DATABASE_MIGRATIONS,
        {
          version: nextVersion,
          name: "future-receipt",
          ddl: target,
          migrate(db) {
            db.exec(addition)
            db.exec("INSERT INTO migration_receipt(id,body) VALUES('future','retained authority')")
          },
        },
      ],
      validate() {
        expect(read(sqlite, "SELECT id,body FROM migration_receipt")).toEqual([
          { id: "future", body: "retained authority" },
        ])
      },
    })
    expect({ from: result.from, to: result.to, version: schemaVersion(sqlite) }).toEqual({
      from: fromVersion,
      to: nextVersion,
      version: nextVersion,
    })
    const backup = new SQLite(result.backupPath!, { readonly: true })
    try {
      expect(read(sqlite, "SELECT * FROM database_authority")).toEqual(read(backup, "SELECT * FROM database_authority"))
      expect(read(backup, "SELECT instance_id FROM database_authority")).toEqual([{ instance_id: identity }])
      expect([...readSchemaObjectShape(backup)]).toEqual(
        [...readSchemaObjectShape(sqlite)].filter(([key]) => key !== "table:migration_receipt"),
      )
    } finally {
      backup.close(true)
    }
  } finally {
    sqlite.close(true)
  }
})

test("table reconstruction preserves foreign-key relationships and composite identities", () => {
  const parent = 'CREATE TABLE "parent" ("id" TEXT PRIMARY KEY, "body" TEXT NOT NULL);'
  const child =
    'CREATE TABLE "child" ("parent_id" TEXT REFERENCES "parent"("id") ON DELETE CASCADE, "seq" INTEGER, "body" TEXT, PRIMARY KEY("parent_id","seq")) WITHOUT ROWID;'
  using value = fixture(parent + child)
  value.sqlite.exec(
    "PRAGMA foreign_keys=ON; INSERT INTO parent(id,body) VALUES('p','original'); INSERT INTO child VALUES('p',2,'linked')",
  )
  const target = parent.replace('"body" TEXT NOT NULL', '"body" TEXT NOT NULL, "priority" INTEGER DEFAULT 3') + child
  run(value, [
    { version: 1, name: "relations", ddl: parent + child },
    { version: 2, name: "priority", ddl: target },
  ])
  expect(
    read(
      value.sqlite,
      "SELECT parent.id,parent.priority,child.seq,child.body FROM parent JOIN child ON child.parent_id=parent.id",
    ),
  ).toEqual([{ id: "p", priority: 3, seq: 2, body: "linked" }])
  expect(read(value.sqlite, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }])
})

test("a new trigger enforces its declared current write contract after upgrading existing rows", () => {
  using value = fixture()
  value.sqlite.run('INSERT INTO "note" (id,body) VALUES (?,?)', ["retained", "original"])
  const target =
    first +
    `CREATE TRIGGER "note_body_required" BEFORE INSERT ON "note" WHEN length(NEW.body)=0 BEGIN SELECT RAISE(ABORT,'note body is required'); END;`
  run(value, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "body-rule", ddl: target },
  ])
  expect(read(value.sqlite, 'SELECT id,body FROM "note"')).toEqual([{ id: "retained", body: "original" }])
  expect(() => value.sqlite.run('INSERT INTO "note" (id,body) VALUES (?,?)', ["empty", ""])).toThrow(
    "note body is required",
  )
})

test("an unsupported field removal returns a migration contract and retains the exact original schema and values", () => {
  using value = fixture()
  value.sqlite.run('INSERT INTO "note" (id,body) VALUES (?,?)', ["retained", "Keep this history"])
  const before = [...readSchemaObjectShape(value.sqlite)]
  let error: unknown
  try {
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      { version: 2, name: "lossy", ddl: 'CREATE TABLE "note" ("id" TEXT PRIMARY KEY);' },
    ])
  } catch (caught) {
    error = caught
  }
  expect(error).toMatchObject({
    name: "SchemaMigrationError",
    code: "SCHEMA_MIGRATION_REQUIRED",
    backupPath: expect.any(String),
  })
  expect([...readSchemaObjectShape(value.sqlite)]).toEqual(before)
  expect(read(value.sqlite, 'SELECT id,body FROM "note"')).toEqual([{ id: "retained", body: "Keep this history" }])
  expect(schemaVersion(value.sqlite)).toBe(1)
})

test("a failed new uniqueness constraint rolls back every pending revision and leaves a usable backup", () => {
  using value = fixture()
  value.sqlite.exec(`INSERT INTO "note" (id,body) VALUES ('a','same'),('b','same')`)
  const before = [...readSchemaObjectShape(value.sqlite)]
  let error: unknown
  try {
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      { version: 2, name: "priority", ddl: second },
      { version: 3, name: "unique", ddl: second + 'CREATE UNIQUE INDEX "note_unique" ON "note"("body");' },
    ])
  } catch (caught) {
    error = caught
  }
  const backupPath = (error as SchemaMigrationError).backupPath
  expect({ code: (error as SchemaMigrationError).code, backupPath }).toMatchObject({
    code: "SCHEMA_MIGRATION_FAILED",
    backupPath: expect.any(String),
  })
  expect([...readSchemaObjectShape(value.sqlite)]).toEqual(before)
  expect(read(value.sqlite, 'SELECT id,body FROM "note" ORDER BY id')).toEqual([
    { id: "a", body: "same" },
    { id: "b", body: "same" },
  ])
  expect(schemaVersion(value.sqlite)).toBe(1)
  const backup = new SQLite(backupPath!, { readonly: true })
  try {
    expect(read(backup, 'SELECT id,body FROM "note" ORDER BY id')).toEqual(
      read(value.sqlite, 'SELECT id,body FROM "note" ORDER BY id'),
    )
  } finally {
    backup.close(true)
  }
})

test("a final data validation error rolls back structure, data and version together", () => {
  using value = fixture()
  value.sqlite.exec(`INSERT INTO "note" (id,body) VALUES ('a','original')`)
  expect(() =>
    run(
      value,
      [
        { version: 1, name: "baseline", ddl: first },
        {
          version: 2,
          name: "priority",
          ddl: second,
          migrate: (sqlite) => {
            sqlite.exec(`UPDATE note SET body='changed'`)
          },
        },
      ],
      () => {
        throw new Error("invalid application fact")
      },
    ),
  ).toThrow("invalid application fact")
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, 'SELECT id,body FROM "note"') }).toEqual({
    version: 1,
    rows: [{ id: "a", body: "original" }],
  })
})

test("a newer database returns an exact version error with its committed data retained", () => {
  using value = fixture(first, 7)
  value.sqlite.exec(`INSERT INTO "note" (id,body) VALUES ('newer','history')`)
  expect(() => run(value, [{ version: 1, name: "initial", ddl: first }])).toThrow(
    expect.objectContaining({ code: "SCHEMA_VERSION_AHEAD" }),
  )
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, 'SELECT id,body FROM "note"') }).toEqual({
    version: 7,
    rows: [{ id: "newer", body: "history" }],
  })
})

test("the pre-upgrade backup includes committed records still resident in the write-ahead log", () => {
  using value = fixture()
  value.sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0")
  value.sqlite.exec(`INSERT INTO "note" (id,body) VALUES ('wal','durable input')`)
  expect(fs.statSync(value.databasePath + "-wal").size).toBeGreaterThan(0)
  const result = run(value, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "priority", ddl: second },
  ])
  using snapshot = SQLite.deserialize(fs.readFileSync(result.backupPath!), { readonly: true })
  expect({ version: schemaVersion(snapshot), rows: read(snapshot, 'SELECT id,body FROM "note"') }).toEqual({
    version: 1,
    rows: [{ id: "wal", body: "durable input" }],
  })
  const backup = new SQLite(result.backupPath!, { readonly: true })
  try {
    expect(read(backup, 'SELECT id,body FROM "note"')).toEqual([{ id: "wal", body: "durable input" }])
    expect(schemaVersion(backup)).toBe(1)
  } finally {
    backup.close(true)
  }
})

test("independent database files keep their own history, identities and upgrade backups", () => {
  using a = fixture()
  using b = fixture()
  a.sqlite.exec(`INSERT INTO note(id,body) VALUES('first','A')`)
  b.sqlite.exec(`INSERT INTO note(id,body) VALUES('second','B')`)
  const ma = run(a, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "priority", ddl: second },
  ])
  const mb = run(b, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "priority", ddl: second },
  ])
  expect([read(a.sqlite, "SELECT id,body FROM note"), read(b.sqlite, "SELECT id,body FROM note")]).toEqual([
    [{ id: "first", body: "A" }],
    [{ id: "second", body: "B" }],
  ])
  expect([path.dirname(ma.backupPath!), path.dirname(mb.backupPath!)]).toEqual([
    path.join(a.directory, "migration-backups"),
    path.join(b.directory, "migration-backups"),
  ])
})

function worker(mode: string, databasePath: string, ready: string, start: string) {
  const child = Bun.spawn(
    [
      process.execPath,
      `--config=${path.resolve(import.meta.dir, "../empty-bunfig.toml")}`,
      path.resolve(import.meta.dir, "../fixture/schema-migration-process-worker.ts"),
      mode,
      databasePath,
      ready,
      start,
    ],
    { cwd: path.resolve(import.meta.dir, "../.."), env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
  )
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return {
    child,
    output,
    async [Symbol.asyncDispose]() {
      if (child.exitCode === null) child.kill()
      await output
    },
  }
}

async function readyFile(file: string, child: ReturnType<typeof worker>["child"]) {
  const deadline = Date.now() + 30_000
  while (!fs.existsSync(file)) {
    if (child.exitCode !== null) throw new Error(`Migration worker exited before its barrier (${child.exitCode})`)
    if (Date.now() > deadline) throw new Error("Migration worker did not reach its barrier")
    await Bun.sleep(10)
  }
}

test("two production processes reopen the same current baseline and the original database identity", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  Database.close()
  using barrier = fixture()
  const start = path.join(barrier.directory, "start")
  const readyA = path.join(barrier.directory, "a.ready")
  const readyB = path.join(barrier.directory, "b.ready")
  await using a = worker("production", Database.Path(), readyA, start)
  await using b = worker("production", Database.Path(), readyB, start)
  await Promise.all([readyFile(readyA, a.child), readyFile(readyB, b.child)])
  fs.writeFileSync(start, "start", { flag: "wx" })
  const results = await Promise.all([a.output, b.output])
  for (const [stdout, stderr, code] of results) {
    expect(code, stderr).toBe(0)
    const row = stdout.split(/\r?\n/).findLast((line) => line.startsWith("{"))!
    expect(JSON.parse(row)).toEqual({ identity, version: DATABASE_MIGRATIONS.at(-1)!.version })
  }
  expect(Database.Identity()).toBe(identity)
}, 60_000)

test("a killed migration writer recovers its original committed rows and upgrades on the next open", async () => {
  using value = fixture()
  value.sqlite.exec(`INSERT INTO note(id,body) VALUES('recover','committed')`)
  const ready = path.join(value.directory, "crash.ready")
  value.sqlite.close(true)
  await using owner = worker("crash", value.databasePath, ready, path.join(value.directory, "unused-start"))
  await readyFile(ready, owner.child)
  owner.child.kill()
  await owner.output
  value.sqlite = new SQLite(value.databasePath)
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, "SELECT id,body FROM note") }).toEqual({
    version: 1,
    rows: [{ id: "recover", body: "committed" }],
  })
  const result = run(value, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "recovered", ddl: first },
  ])
  expect({ from: result.from, to: result.to, rows: read(value.sqlite, "SELECT id,body FROM note") }).toEqual({
    from: 1,
    to: 2,
    rows: [{ id: "recover", body: "committed" }],
  })
}, 60_000)

test("a backup filesystem failure retains the old database and a later retry completes the same upgrade", () => {
  using value = fixture()
  value.sqlite.exec(`INSERT INTO note(id,body) VALUES('backup','retained')`)
  const blocker = path.join(value.directory, "migration-backups")
  fs.writeFileSync(blocker, "owned test barrier", { flag: "wx" })
  expect(() =>
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      { version: 2, name: "priority", ddl: second },
    ]),
  ).toThrow(expect.objectContaining({ code: "SCHEMA_MIGRATION_FAILED" }))
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, "SELECT id,body FROM note") }).toEqual({
    version: 1,
    rows: [{ id: "backup", body: "retained" }],
  })
  fs.unlinkSync(blocker)
  expect(
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      { version: 2, name: "priority", ddl: second },
    ]),
  ).toMatchObject({
    from: 1,
    to: 2,
    backupPath: expect.any(String),
  })
  expect(read(value.sqlite, "SELECT id,body,priority FROM note")).toEqual([
    { id: "backup", body: "retained", priority: 3 },
  ])
})

test("a migration with broken references returns an integrity failure and restores the original database", () => {
  using value = fixture()
  value.sqlite.exec(`INSERT INTO note(id,body) VALUES('parent','retained')`)
  const before = [...readSchemaObjectShape(value.sqlite)]
  const child = 'CREATE TABLE "child" ("id" TEXT PRIMARY KEY, "note_id" TEXT REFERENCES "note"("id"));'
  expect(() =>
    run(value, [
      { version: 1, name: "baseline", ddl: first },
      {
        version: 2,
        name: "broken-reference",
        ddl: first + child,
        migrate: (sqlite) => {
          sqlite.exec(child)
          sqlite.exec(`INSERT INTO child(id,note_id) VALUES('c','missing')`)
        },
      },
    ]),
  ).toThrow("Foreign-key integrity failed")
  expect([...readSchemaObjectShape(value.sqlite)]).toEqual(before)
  expect({ version: schemaVersion(value.sqlite), rows: read(value.sqlite, "SELECT id,body FROM note") }).toEqual({
    version: 1,
    rows: [{ id: "parent", body: "retained" }],
  })
})

test("two first-start processes create one current database and converge on its physical identity", async () => {
  await resetDatabase()
  using barrier = fixture()
  const start = path.join(barrier.directory, "fresh.start"),
    readyA = path.join(barrier.directory, "fresh.a"),
    readyB = path.join(barrier.directory, "fresh.b")
  await using a = worker("production", Database.Path(), readyA, start)
  await using b = worker("production", Database.Path(), readyB, start)
  await Promise.all([readyFile(readyA, a.child), readyFile(readyB, b.child)])
  fs.writeFileSync(start, "start", { flag: "wx" })
  const results = await Promise.all([a.output, b.output])
  const identities: { identity: string; version: number }[] = []
  for (const [stdout, stderr, code] of results) {
    expect(code, stderr).toBe(0)
    identities.push(JSON.parse(stdout.split(/\r?\n/).findLast((line) => line.startsWith("{"))!))
  }
  expect(identities).toEqual([
    { identity: Database.Identity(), version: DATABASE_MIGRATIONS.at(-1)!.version },
    { identity: Database.Identity(), version: DATABASE_MIGRATIONS.at(-1)!.version },
  ])
}, 60_000)

test("two independent writer processes upgrade a versioned database once and preserve its rows", async () => {
  using value = fixture()
  value.sqlite.exec("INSERT INTO note(rowid,id,body) VALUES(29,'concurrent','retained')")
  const start = path.join(value.directory, "upgrade.start")
  const readyA = path.join(value.directory, "upgrade.a")
  const readyB = path.join(value.directory, "upgrade.b")
  value.sqlite.close(true)
  await using a = worker("upgrade", value.databasePath, readyA, start)
  await using b = worker("upgrade", value.databasePath, readyB, start)
  await Promise.all([readyFile(readyA, a.child), readyFile(readyB, b.child)])
  fs.writeFileSync(start, "start", { flag: "wx" })
  const receipts: { outcome: "busy" | "current" | "upgraded"; backupPath?: string }[] = []
  for (const [stdout, stderr, code] of await Promise.all([a.output, b.output])) {
    expect(code, stderr).toBe(0)
    receipts.push(JSON.parse(stdout.trim()))
  }
  const signature = receipts
    .map(({ outcome }) => outcome)
    .sort()
    .join("+")
  expect(["busy+busy", "busy+upgraded", "current+upgraded"]).toContain(signature)
  value.sqlite = new SQLite(value.databasePath)
  const reopened = run(value, [
    { version: 1, name: "baseline", ddl: first },
    { version: 2, name: "priority", ddl: second },
  ])
  expect({ from: reopened.from, to: reopened.to, version: schemaVersion(value.sqlite) }).toEqual({
    from: signature === "busy+busy" ? 1 : 2,
    to: 2,
    version: 2,
  })
  const applied = signature === "busy+busy" ? reopened : receipts.find((receipt) => receipt.outcome === "upgraded")!
  const backup = new SQLite(applied.backupPath!, { readonly: true })
  try {
    expect({ version: schemaVersion(backup), rows: read(backup, "SELECT rowid,id,body FROM note") }).toEqual({
      version: 1,
      rows: [{ rowid: 29, id: "concurrent", body: "retained" }],
    })
  } finally {
    backup.close(true)
  }
  expect(read(value.sqlite, "SELECT rowid,id,body,priority FROM note")).toEqual([
    { rowid: 29, id: "concurrent", body: "retained", priority: 3 },
  ])
}, 60_000)

test("migration backup stages VACUUM INTO at an uncreated file inside a private staging directory", () => {
  using value = fixture(first, 1)
  value.sqlite.exec("INSERT INTO note(rowid,id,body) VALUES(7,'backup-contract','preserved')")
  const observedVacuum: Array<{ existedBeforeRun: boolean; parentDirName: string }> = []
  const originalRun = value.sqlite.run.bind(value.sqlite)
  value.sqlite.run = ((...parameters: Parameters<typeof originalRun>) => {
    const [sql, ...args] = parameters
    if (sql === "VACUUM main INTO ?" && Array.isArray(args[0]) && typeof args[0][0] === "string") {
      const targetPath = args[0][0]
      observedVacuum.push({
        existedBeforeRun: fs.existsSync(targetPath),
        parentDirName: path.basename(path.dirname(targetPath)),
      })
    }
    return originalRun(...parameters)
  }) as typeof value.sqlite.run

  const result = migrateSchema({
    ...value,
    currentDDL: second,
    migrations: [
      { version: 1, name: "baseline", ddl: first },
      {
        version: 2,
        name: "add-priority",
        sql: 'ALTER TABLE "note" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 3; CREATE INDEX "note_body" ON "note"("body");',
      },
    ],
    validate() {},
  })

  const backupPath = result.backupPath!
  expect(result).toMatchObject({ action: "migrated", from: 1, to: 2, backupPath: expect.any(String) })
  expect(observedVacuum).toEqual([
    { existedBeforeRun: false, parentDirName: expect.stringMatching(/^\.snapshot-/) },
  ])
  expect(fs.readdirSync(path.dirname(backupPath))).toEqual([path.basename(backupPath)])
  const header = fs.readFileSync(backupPath).subarray(18, 20)
  expect([...header]).toEqual([1, 1])
  const backup = new SQLite(backupPath, { readonly: true })
  try {
    expect({ version: schemaVersion(backup), rows: read(backup, "SELECT rowid,id,body FROM note") }).toEqual({
      version: 1,
      rows: [{ rowid: 7, id: "backup-contract", body: "preserved" }],
    })
  } finally {
    backup.close(true)
  }
})

test("exclusive lock contention during upgrade preserves SQLITE_BUSY and restores pragmas without extra timeout", () => {
  using value = fixture()
  value.sqlite.exec(
    "PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=25; PRAGMA foreign_keys=ON; INSERT INTO note(id,body) VALUES('a','kept')",
  )
  using holder = new SQLite(value.databasePath)
  const originalExec = value.sqlite.exec.bind(value.sqlite)
  let grabbed = false
  value.sqlite.exec = ((sql: string) => {
    if (!grabbed && sql === "PRAGMA main.locking_mode = EXCLUSIVE") {
      grabbed = true
      holder.exec("BEGIN EXCLUSIVE; INSERT INTO note(id,body) VALUES('holder','locked')")
    }
    return originalExec(sql)
  }) as typeof value.sqlite.exec

  const started = performance.now()
  let error: unknown
  try {
    run(value, priorityMigrations)
  } catch (caught) {
    error = caught
  } finally {
    value.sqlite.exec = originalExec
  }
  const elapsed = performance.now() - started

  expect(grabbed).toBe(true)
  expect(error).toMatchObject({ code: "SQLITE_BUSY" })
  expect(extractDatabaseFailureDiagnostics(error)).toEqual({ errorCode: "SQLITE_BUSY" })
  // Restoring busy_timeout before cleanup prevents a second 15s wait (~44s total on Windows) during lock release.
  expect(elapsed).toBeLessThan(30_000)
  expect(read(value.sqlite, "PRAGMA main.locking_mode")).toEqual([{ locking_mode: "normal" }])
  expect(read(value.sqlite, "PRAGMA busy_timeout")).toEqual([{ timeout: 25 }])
  expect(read(value.sqlite, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }])

  holder.exec("ROLLBACK")
  expect(run(value, priorityMigrations)).toMatchObject({ action: "migrated", from: 1, to: 2 })
  expect(read(value.sqlite, "SELECT id,body,priority FROM note")).toEqual([{ id: "a", body: "kept", priority: 3 }])
}, 35_000)

test("current-version declarative reconciliation emits verifying progress before data validation", () => {
  using value = fixture()
  const events: (SchemaMigrationProgress | string)[] = []
  const receipt = migrateSchema({
    ...value,
    migrations: [{ version: 1, name: "baseline", ddl: first }],
    currentDDL: first + 'CREATE INDEX "note_body" ON "note"("body");',
    onProgress(event) {
      events.push(event)
    },
    validate() {
      events.push("validate")
    },
  })
  expect(receipt).toEqual({
    action: "validated",
    from: 1,
    to: 1,
    reconciledSchemaObjects: ["index:note_body"],
  })
  expect(events).toEqual([
    { stage: "reconciling_schema", from: 1, to: 1 },
    { stage: "verifying", from: 1, to: 1 },
    "validate",
  ])
})

test("read-only physical storage failure during upgrade surfaces SQLITE_READONLY instead of SCHEMA_MIGRATION_FAILED", async () => {
  await resetDatabase()
  const databasePath = Database.Path()
  fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  editTestDatabase((sqlite) => {
    sqlite.exec("PRAGMA journal_mode=WAL")
    for (const step of DATABASE_MIGRATIONS.slice(0, 20)) sqlite.exec(step.ddl ?? step.sql!)
    sqlite.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA user_version = 20;`)
  })
  fs.chmodSync(databasePath, 0o444)
  let error: unknown
  try {
    Database.prepareClient()
  } catch (caught) {
    error = caught
  } finally {
    fs.chmodSync(databasePath, 0o666)
  }
  expect(DatabaseUnavailableError.isInstance(error)).toBe(true)
  const unavailable = error as InstanceType<typeof DatabaseUnavailableError>
  expect(unavailable.data.code).toMatch(/^SQLITE_READONLY/)
  expect(unavailable.data.path).toBe(databasePath)
  const diagnostics = extractDatabaseFailureDiagnostics(error)
  expect(diagnostics.errorCode).toMatch(/^SQLITE_READONLY/)
  expect(diagnostics.databasePath).toBe(databasePath)
  expect(diagnostics.backupPath).toBeTruthy()
  using backup = new SQLite(diagnostics.backupPath!, { readonly: true })
  expect(schemaVersion(backup)).toBe(20)
}, 35_000)

test("unknown nonzero application identity survives admission on an empty database", () => {
  using sqlite = new SQLite(":memory:")
  sqlite.exec("PRAGMA application_id=1234")
  expect(() => migrateSchema({
    sqlite, databasePath: ":memory:", currentDDL: first, migrations: [{ version: 1, name: "baseline", ddl: first }],
    applicationId: DATABASE_APPLICATION_ID, rebuildLegacy: true, validate() {},
  })).toThrow(expect.objectContaining({ code: "SCHEMA_BASELINE_REQUIRED" }))
  expect(read(sqlite, "PRAGMA application_id")).toEqual([{ application_id: 1234 }])
})

test("independent backup validation rejects an altered staged version and preserves the source", () => {
  using value = fixture()
  value.sqlite.exec("INSERT INTO note(id,body) VALUES('source','retained')")
  const runStatement = value.sqlite.run.bind(value.sqlite)
  value.sqlite.run = (statement, ...args) => {
    const result = runStatement(statement, ...args)
    if (statement === "VACUUM main INTO ?" && Array.isArray(args[0]) && typeof args[0][0] === "string") {
      using staged = new SQLite(args[0][0])
      staged.exec("PRAGMA user_version=77")
    }
    return result
  }
  expect(() => run(value, priorityMigrations)).toThrow("Staged database backup differs")
  expect(schemaVersion(value.sqlite)).toBe(1)
  expect(read(value.sqlite, "SELECT body FROM note")).toEqual([{ body: "retained" }])
})

test.each([
  [10, "DROP TRIGGER engine_task_root_ingress_disposition_insert"],
  [12, "DROP INDEX engine_task_root_ingress_epoch_idx"],
  [19, "DROP TRIGGER engine_control_activation_lease_grant_no_delete"],
  [24, "CREATE INDEX engine_artifact_incident_idx ON engine_artifact(id)"],
  [25, "CREATE INDEX rsi_run_queued ON rsi_capsule_run(id)"],
] as const)("v%i restores immutable migration prerequisites before replay", (version, drift) => {
  using sqlite = new SQLite(":memory:")
  for (const step of DATABASE_MIGRATIONS.slice(0, version)) sqlite.exec(step.ddl ?? step.sql!)
  sqlite.exec(`PRAGMA user_version=${version}; PRAGMA application_id=${DATABASE_APPLICATION_ID};
    INSERT INTO database_authority VALUES('primary','retained',1); ${drift}`)
  const result = migrateSchema({
    sqlite, databasePath: ":memory:", currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID, skipRegistryReplay: true, validate() {},
  })
  expect(result).toMatchObject({ from: version, to: DATABASE_MIGRATIONS.length, action: "migrated" })
  expect(read(sqlite, "SELECT instance_id FROM database_authority")).toEqual([{ instance_id: "retained" }])
})

test("v27 binds an unambiguous historical price while retaining both events and the v26 usage link", () => {
  using sqlite = new SQLite(":memory:")
  for (const step of DATABASE_MIGRATIONS.slice(0, 26)) sqlite.exec(step.ddl ?? step.sql!)
  sqlite.exec(`PRAGMA user_version=26; PRAGMA application_id=${DATABASE_APPLICATION_ID};
    INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES('op','global','corr','idem','evolve','{}','done','done',1,1,1);
    INSERT INTO rsi_budget_reservation(call_id,op_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
      VALUES('call','op','step',1,'2026-12-25',100,'{"providerID":"p","modelID":"m"}','settled',1,1);
    INSERT INTO provider_usage_event(id,occurred_at,provider_id,model_id,purpose,input_tokens,output_tokens,
      reasoning_tokens,cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,billing_status)
      VALUES('first',1,'p','m','session',1,1,0,0,0,2,0,'unpriced'),
            ('late',2,'p','m','session',1,1,0,0,0,2,0.00001,'priced');
    INSERT INTO rsi_usage_link VALUES('first','call',NULL);
    INSERT INTO rsi_budget_resolution VALUES('settlement','call','global','settle_uncertain',10,'late_priced_usage:late','system',2);
    CREATE TRIGGER unsafe BEFORE UPDATE ON rsi_budget_resolution BEGIN DELETE FROM rsi_usage_link; END;`)
  const events = read(sqlite, "SELECT * FROM provider_usage_event ORDER BY id")
  const receipt = migrateSchema({
    sqlite, databasePath: ":memory:", currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID, skipRegistryReplay: true, validate() {},
  })
  expect(receipt).toMatchObject({ from: 26, action: "migrated", reconciledSchemaObjects: ["trigger:unsafe"] })
  expect(read(sqlite, "SELECT * FROM provider_usage_event ORDER BY id")).toEqual(
    events.map((event) => ({ ...event, project_id: null, provider_activity_id: null, step_ordinal: null })),
  )
  expect(read(sqlite, "SELECT * FROM rsi_usage_link")).toEqual([{ usage_id: "first", call_id: "call", micro: null }])
  expect(read(sqlite, "SELECT id,priced_usage_id,resolved_micro FROM rsi_budget_resolution"))
    .toEqual([{ id: "settlement", priced_usage_id: "late", resolved_micro: 10 }])
})

function openSkillDatabase(sqlite: SQLite) {
  return migrateSchema({
    sqlite, databasePath: ":memory:", currentDDL: SCHEMA_DDL, migrations: DATABASE_MIGRATIONS,
    applicationId: DATABASE_APPLICATION_ID, validate() {},
  })
}

function seedV29SkillDatabase(sqlite: SQLite) {
  for (const step of DATABASE_MIGRATIONS.slice(0, 29)) {
    const ddl = step.ddl ?? step.sql
    if (ddl) sqlite.exec(ddl)
  }
  sqlite.exec(`PRAGMA user_version=29; PRAGMA application_id=${DATABASE_APPLICATION_ID};`)
}

test("fresh OCV2 creates current version, and v29 converts only skill payloads under the immutable trigger", () => {
  using fresh = new SQLite(":memory:")
  expect(openSkillDatabase(fresh).to).toBe(DATABASE_MIGRATIONS.length)
  using sqlite = new SQLite(":memory:")
  seedV29SkillDatabase(sqlite)
  sqlite.exec(`
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES('p','/legacy',1,1,'[]','11111111-1111-4111-8111-111111111111');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES('s','p','legacy','/legacy','History','1','assistant',1,1);`)
  const base = { control_kind: "skill_surface_baseline", agent: "coding", tool_id: "skill", stable_section: "  顺序\n " }
  const actual = [{ name: "real", description: "original description" }]
  const inputs = [
    { ...base, baseline_names: ["b", "a"] },
    { ...base, baseline_names: ["old"], baseline_entries: actual },
    { ...base, baseline_entries: [] },
    { control_kind: "calendar_baseline", snapshot: "delivered" },
  ]
  for (const [i, payload] of inputs.entries()) sqlite.run(
    "INSERT INTO session_event VALUES('s',?,'session_control','coding:skill',?,43)", [i + 1, JSON.stringify(payload)])
  const identities = () => read(sqlite, "SELECT rowid,session_id,seq,ref_id,time_created FROM session_event ORDER BY seq")
  const before = identities()
  const trigger = () => read(sqlite, "SELECT sql FROM sqlite_schema WHERE name='session_event_no_update'")
  const original = trigger()
  expect(openSkillDatabase(sqlite)).toMatchObject({ action: "migrated", from: 29, to: DATABASE_MIGRATIONS.length })
  expect(identities()).toEqual(before)
  expect(read<{ payload: string }>(sqlite, "SELECT payload FROM session_event ORDER BY seq").map(row => JSON.parse(row.payload)))
    .toEqual([{ ...base, baseline_entries: ["b", "a"].map(name => ({ name, description: "" })) },
      { ...base, baseline_entries: actual }, inputs[2], inputs[3]])
  expect(trigger()).toEqual(original)
  expect(() => sqlite.exec("UPDATE session_event SET payload='{}'")).toThrow("immutable event log")
  expect(read(sqlite, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }])
})

test("malformed structured evidence rolls the whole upgrade back to immutable v29", () => {
  using sqlite = new SQLite(":memory:")
  seedV29SkillDatabase(sqlite)
  sqlite.exec(`
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES('p','/legacy',1,1,'[]','11111111-1111-4111-8111-111111111111');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES('s','p','legacy','/legacy','History','1','assistant',1,1);
    INSERT INTO session_event VALUES
      ('s',1,'session_control','a:skill','{"control_kind":"skill_surface_baseline","agent":"a","tool_id":"skill","baseline_names":["a"]}',1),
      ('s',2,'session_control','a:skill','{"control_kind":"skill_surface_baseline","agent":"a","tool_id":"skill","baseline_entries":null,"baseline_names":["b"]}',2);`)
  const original = read(sqlite, "SELECT * FROM session_event ORDER BY seq")
  expect(() => openSkillDatabase(sqlite)).toThrow("Invalid skill surface baseline")
  expect(schemaVersion(sqlite)).toBe(29)
  expect(read(sqlite, "SELECT * FROM session_event ORDER BY seq")).toEqual(original)
  expect(() => sqlite.exec("UPDATE session_event SET payload='{}'")).toThrow("immutable event log")
})
