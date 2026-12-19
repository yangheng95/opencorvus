import { test, expect } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import { memoryDirectory } from "../fixture/memory"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { SCHEMA_DDL } from "../../src/storage/ddl"
import {
  migrateSchema,
  SchemaMigrationError,
  DATABASE_APPLICATION_ID,
  schemaVersion,
} from "../../src/storage/schema-migration"

function upgrade(sqlite: SQLite, databasePath: string) {
  return migrateSchema({
    sqlite,
    databasePath,
    applicationId: DATABASE_APPLICATION_ID,
    migrations: DATABASE_MIGRATIONS,
    currentDDL: SCHEMA_DDL,
    validate: () => {
      expect(sqlite.query("pragma integrity_check").get()).toEqual({ integrity_check: "ok" })
    },
  })
}
function fixture(file: string, version: number) {
  const db = new SQLite(file)
  db.exec("PRAGMA journal_mode=WAL; BEGIN")
  for (const step of DATABASE_MIGRATIONS.slice(0, version)) db.exec(step.ddl ?? step.sql!)
  db.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID};PRAGMA user_version=${version};
 INSERT INTO rsi_genome_pointer(scope_key,scope,repo_path,active_commit,staged_commit,pareto_commits,daily_budget_usd,spent_today_usd,reserved_budget_usd,spent_day_utc,time_created,time_updated)
 VALUES('global','global','local','deployed','old-stage','[]',1.234567,0.04,0.08,'2026-12-18',9,10);
 INSERT INTO rsi_genome_generation(rowid,scope_key,scope,commit_sha,parent_commits,tier,origin,title,hypothesis,changed_assets,status,time_created,time_updated)
 VALUES(42,'global','global','deployed','[]',1,'manual','title','hypothesis','[]','active',9,10);`)
  db.exec("COMMIT")
  return db
}
for (const variant of ["v15", "notes", "audit", "both", "v16"]) {
  test("file migration retains identity, accounting and audit order: " + variant, async () => {
    await using dir = await memoryDirectory()
    const file = path.join(dir.path, "upgrade.sqlite")
    const version = variant === "v16" ? 16 : 15
    const db = fixture(file, version)
    const [notes, ...audit] = DATABASE_MIGRATIONS[15].sql!.split(";")
    if (["both", "notes"].includes(variant)) db.exec(notes)
    if (["both", "audit"].includes(variant)) db.exec(audit.join(";"))
    const saved = ["notes", "both", "v16"].includes(variant)
    if (saved) db.exec("UPDATE rsi_genome_generation SET version_notes='原始版本说明'")
    if (["audit", "both", "v16"].includes(variant))
      db.exec(`INSERT INTO rsi_audit_log(id,scope_key,scope,action,actor,status,modules,title,summary,details,time_created)
 VALUES ('b','global','global','asset_edit','user','ok','[]','b','b','{}',1),('a','global','global','asset_edit','user','ok','[]','a','a','{}',1)`)
    try {
      expect(upgrade(db, file)).toMatchObject({
        from: version,
        to: DATABASE_MIGRATIONS.at(-1)!.version,
        action: "migrated",
        backupPath: expect.any(String),
      })
    } finally {
      db.close()
    }
    const reopened = new SQLite(file)
    try {
      const current = DATABASE_MIGRATIONS.at(-1)!.version
      expect(upgrade(reopened, file)).toMatchObject({ from: current, to: current, action: "validated" })
      expect(reopened.query("SELECT rowid,version_notes FROM rsi_genome_generation").get()).toEqual({
        rowid: 42,
        version_notes: saved ? "原始版本说明" : "",
      })
      expect(
        reopened
          .query(
            "SELECT commit_sha,daily_micro,rev FROM rsi_genome_pointer p JOIN rsi_activation a ON a.id=p.active_id",
          )
          .get(),
      ).toEqual({ commit_sha: "deployed", daily_micro: 1234567, rev: 1 })
      expect(reopened.query("SELECT state,cap_micro,day FROM rsi_budget_reservation ORDER BY state").all()).toEqual([
        { state: "opening", cap_micro: 40000, day: "2026-12-18" },
        { state: "uncertain", cap_micro: 80000, day: "2026-12-18" },
      ])
      expect(reopened.query("SELECT state FROM rsi_operation WHERE commit_sha='old-stage'").get()).toEqual({
        state: "superseded",
      })
      if (["audit", "both", "v16"].includes(variant))
        expect(reopened.query("SELECT seq,audit_id FROM rsi_event ORDER BY seq").all()).toEqual([
          { seq: 1, audit_id: "a" },
          { seq: 2, audit_id: "b" },
        ])
    } finally {
      reopened.close()
    }
  })
}
test("unknown early audit shape yields migration-required and readable original backup", async () => {
  await using dir = await memoryDirectory()
  const file = path.join(dir.path, "unknown.sqlite")
  const db = fixture(file, 15)
  db.exec("CREATE TABLE rsi_audit_log(extra TEXT);INSERT INTO rsi_audit_log VALUES('original')")
  let failure: unknown
  try {
    upgrade(db, file)
  } catch (error) {
    failure = error
  } finally {
    db.close()
  }
  expect(failure).toBeInstanceOf(SchemaMigrationError)
  expect((failure as SchemaMigrationError).code).toBe("SCHEMA_MIGRATION_REQUIRED")
  expect(typeof (failure as SchemaMigrationError).backupPath).toBe("string")
  const backup = new SQLite((failure as SchemaMigrationError).backupPath!, { readonly: true })
  try {
    expect(schemaVersion(backup)).toBe(15)
    expect(backup.query("select * from rsi_audit_log").get()).toEqual({ extra: "original" })
  } finally {
    backup.close()
  }
})
