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
test("v17 archives are lossless, untrusted capsules reopen in development and balances survive", async () => {
  await using temp = await memoryDirectory()
  const file = path.join(temp.path, "v17.sqlite")
  const db = new SQLite(file)
  try {
    db.exec("PRAGMA journal_mode=WAL; BEGIN")
    for (const m of DATABASE_MIGRATIONS.slice(0, 17)) db.exec(m.ddl ?? m.sql!)
    db.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=17;
 INSERT INTO rsi_eval_capsule(id,scope_key,scope,bucket,fingerprint,title,task_prompt,oracle,time_created,time_updated)
 VALUES('a','global','global','anchor_holdout','same','title','original','{"kind":"rubric"}',2,3);
 INSERT INTO rsi_skill_telemetry(scope_key,skill_name,scope,origin,lifecycle,source_session_ids,invocations,time_created,time_updated)
 VALUES('global','readme','global','manual','active','[]',7,1,2);
 INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms) VALUES('o','global','o','o','import','{}','done','done',1,1,1);
 INSERT INTO rsi_budget_reservation(call_id,op_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms) VALUES('bill','o','one',1,'2026-12-19',50000,'{}','opening',1,2); COMMIT`)
    expect(upgrade(db, file)).toMatchObject({ from: 17, to: 18, action: "migrated", backupPath: expect.any(String) })
  } finally {
    db.close()
  }
  const reopened = new SQLite(file)
  try {
    expect(upgrade(reopened, file)).toMatchObject({ from: 18, to: 18, action: "validated" })
    expect(reopened.query("SELECT task_prompt,bucket,oracle FROM rsi_capsule_v16").get()).toEqual({
      task_prompt: "original",
      bucket: "anchor_holdout",
      oracle: '{"kind":"rubric"}',
    })
    expect(
      reopened.query("SELECT f.bucket,r.state FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id").get(),
    ).toEqual({ bucket: "hot", state: "draft" })
    expect(
      reopened.query("SELECT invocations,cap_micro FROM rsi_skill_v16 CROSS JOIN rsi_budget_reservation").get(),
    ).toEqual({ invocations: 7, cap_micro: 50000 })
    expect(reopened.query("SELECT count(*) n FROM pragma_foreign_key_check").get()).toEqual({ n: 0 })
  } finally {
    reopened.close()
  }
})
