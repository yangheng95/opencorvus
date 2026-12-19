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
    expect(upgrade(db, file)).toMatchObject({ from: 17, to: DATABASE_MIGRATIONS.at(-1)!.version, action: "migrated", backupPath: expect.any(String) })
  } finally {
    db.close()
  }
  const reopened = new SQLite(file)
  try {
    const current = DATABASE_MIGRATIONS.at(-1)!.version
    expect(upgrade(reopened, file)).toMatchObject({ from: current, to: current, action: "validated" })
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

test("v18 identifies evidence-only replay projects while retaining real projects and receipts on reopen", async () => {
  await using temp = await memoryDirectory()
  const file = path.join(temp.path, "v18.sqlite")
  const db = new SQLite(file)
  try {
    db.exec("PRAGMA journal_mode=WAL; BEGIN")
    for (const m of DATABASE_MIGRATIONS.slice(0, 18)) db.exec(m.ddl ?? m.sql!)
    db.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=18;
      INSERT INTO project(id,generation,worktree,sandboxes,time_created,time_updated)
        VALUES('user','${crypto.randomUUID()}','/work/oc-replay-user','[]',1,1),
              ('trial','${crypto.randomUUID()}','/work/temporary','[]',1,1);
      INSERT INTO session(id,project_id,slug,directory,title,version,kind,metadata,time_created,time_updated)
        VALUES('s','trial','trial','/work/temporary','result','1','assistant','{"rsiPlanID":"plan","rsiRunID":"run"}',1,1);
      INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
        VALUES('op','global','one','one','evolve','{}','done','done',1,1,1);
      INSERT INTO rsi_family VALUES('family','hot');
      INSERT INTO rsi_capsule_revision VALUES('revision','global','family',1,'{}','{}','eligible',999);
      INSERT INTO rsi_evaluation_plan VALUES('plan','op','qualification','{}',100,0,'passed');
      INSERT INTO rsi_plan_member VALUES('plan','family','revision','{}',1);
      INSERT INTO rsi_capsule_run VALUES('run','plan','family','base',1,1,'s','pass','{"result":"pass"}',1,10);
      COMMIT`)
    expect(upgrade(db, file)).toMatchObject({ from: 18, to: DATABASE_MIGRATIONS.at(-1)!.version, action: "migrated", backupPath: expect.any(String) })
  } finally {
    db.close()
  }
  const reopened = new SQLite(file)
  try {
    expect(upgrade(reopened, file)).toMatchObject({ from: DATABASE_MIGRATIONS.at(-1)!.version, action: "validated" })
    expect(reopened.query("SELECT id FROM project WHERE replay_run_id IS NULL").all()).toEqual([{ id: "user" }])
    expect(
      reopened
        .query(
          `SELECT s.title,r.state FROM project p JOIN rsi_capsule_run r ON r.id=p.replay_run_id
       JOIN session s ON s.id=r.session_id`,
        )
        .all(),
    ).toEqual([{ title: "result", state: "pass" }])
    expect(reopened.query("SELECT count(*) n FROM pragma_foreign_key_check").get()).toEqual({ n: 0 })
  } finally {
    reopened.close()
  }
})
