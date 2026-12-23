import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { Database } from "../../src/storage/db"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { readSchemaObjectShape } from "../../src/storage/schema-contract"
import { DATABASE_APPLICATION_ID } from "../../src/storage/schema-migration"
import { Log } from "../../src/util/log"
import { createTestDatabase, editTestDatabase, resetDatabase } from "../fixture/db"

afterEach(async () => {
  await Log.close()
  await resetDatabase()
})

const version = DATABASE_MIGRATIONS.at(-1)!.version

async function completion() {
  await Log.flush()
  const records = (await fs.readFile(Log.file(), "utf8"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  return records.findLast((record) => record.service === "db" && record.message === "database schema ready")
}

test("the production opener records initialization of a fresh database", async () => {
  await resetDatabase()
  await Log.init({ print: false })

  Database.Client()

  expect(await completion()).toMatchObject({
    level: "info",
    service: "db",
    message: "database schema ready",
    data: { path: Database.Path(), action: "initialized", from: 0, to: version },
  })
  expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: version }])
  expect(Database.allFinalized("PRAGMA application_id")).toEqual([{ application_id: DATABASE_APPLICATION_ID }])
})

test("the production opener records current-version validation and retains database identity", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  Database.close()
  await Log.init({ print: false })

  Database.Client()

  expect(await completion()).toMatchObject({
    level: "info",
    service: "db",
    message: "database schema ready",
    data: { path: Database.Path(), action: "validated", from: version, to: version },
  })
  expect(Database.Identity()).toBe(identity)
})

test("the production opener records current-version repairs and validates the repaired schema on reopen", async () => {
  await createTestDatabase()
  const identity = Database.Identity()
  const canonical = readSchemaObjectShape(Database.Client().$client)
  editTestDatabase((sqlite) => {
    sqlite.exec(`
      DROP INDEX message_summary_idx;
      DROP TRIGGER project_generation_required_insert;
      DROP VIEW bus_retirable_projection;
      CREATE VIEW bus_retirable_projection AS SELECT 1 AS source_position, 'stale' AS occurrence_id;
    `)
  })
  await Log.init({ print: false })

  const repaired = Database.Client()
  expect((await completion()).data).toEqual({
    path: Database.Path(), action: "validated", from: version, to: version,
    reconciledSchemaObjects: [
      "index:message_summary_idx",
      "trigger:project_generation_required_insert",
      "view:bus_retirable_projection",
    ],
  })
  expect(readSchemaObjectShape(repaired.$client)).toEqual(canonical)
  const schemaVersion = Database.allFinalized("PRAGMA schema_version")
  Database.close()

  Database.Client()
  expect((await completion()).data).toEqual({ path: Database.Path(), action: "validated", from: version, to: version })
  expect(Database.allFinalized("PRAGMA schema_version")).toEqual(schemaVersion)
  expect(Database.allFinalized("SELECT total_changes() AS writes")).toEqual([{ writes: 0 }])
  expect(Database.allFinalized("SELECT instance_id FROM database_authority")).toEqual([{ instance_id: identity }])
})

test("the production opener archives a pre-OCV2 legacy database and records a clean rebuild", async () => {
  await resetDatabase()
  const databasePath = Database.Path()
  await fs.mkdir(path.dirname(databasePath), { recursive: true })
  const legacy = new SQLite(databasePath)
  try {
    legacy.exec("PRAGMA journal_mode=WAL")
    legacy.exec('CREATE TABLE "legacy_note" ("id" TEXT PRIMARY KEY, "body" TEXT NOT NULL)')
    legacy.run('INSERT INTO "legacy_note" ("id", "body") VALUES (?, ?)', ["legacy-1", "preserved snapshot"])
    legacy.exec("PRAGMA user_version=21")
  } finally {
    legacy.close(true)
  }
  await Log.init({ print: false })

  Database.Client()

  const record = await completion()
  expect(record).toMatchObject({
    level: "info",
    service: "db",
    message: "database schema ready",
    data: {
      path: databasePath,
      action: "rebuilt",
      from: 0,
      to: version,
      legacyVersion: 21,
    },
  })
  expect(typeof record.data.backupPath).toBe("string")
  const backup = new SQLite(record.data.backupPath, { readonly: true })
  try {
    const statement = backup.query("PRAGMA user_version")
    try {
      expect(statement.all()).toEqual([{ user_version: 21 }])
    } finally {
      statement.finalize()
    }
    const rows = backup.query('SELECT id, body FROM "legacy_note"')
    try {
      expect(rows.all()).toEqual([{ id: "legacy-1", body: "preserved snapshot" }])
    } finally {
      rows.finalize()
    }
  } finally {
    backup.close(true)
  }
  expect(Database.allFinalized("PRAGMA user_version")).toEqual([{ user_version: version }])
  expect(Database.allFinalized("PRAGMA application_id")).toEqual([{ application_id: DATABASE_APPLICATION_ID }])
})
