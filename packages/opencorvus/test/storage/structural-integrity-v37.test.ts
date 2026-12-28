import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import { ProjectIdentityConvergence } from "@/project/identity-convergence"
import { ProjectTable } from "@/project/project.sql"
import { Database, eq, sql } from "@/storage/db"
import { SCHEMA_DDL } from "@/storage/ddl"
import { reconcileDerivedIndexesInTransaction } from "@/storage/derived-index"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { readSchemaObjectShape } from "@/storage/schema-contract"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

function seedV36(db: SQLite) {
  db.exec("PRAGMA journal_mode=WAL; BEGIN")
  for (const step of DATABASE_MIGRATIONS.slice(0, 36)) {
    if (step.ddl) db.exec(step.ddl)
    if (step.sql) db.exec(step.sql)
  }
  db.exec(`
    PRAGMA application_id=${DATABASE_APPLICATION_ID};
    PRAGMA user_version=36;
    INSERT INTO project(id,worktree,sandboxes,generation,time_created,time_updated) VALUES
      ('alpha','/alpha','[]','11111111-1111-4111-8111-111111111111',1,2),
      ('beta','/beta','[]','22222222-2222-4222-8222-222222222222',3,4);
    INSERT INTO memory_file(id,project_id,title,source,time_created,time_updated)
      VALUES('file','alpha','Notebook','user',1,2);
    INSERT INTO memory_chunk(rowid,id,file_id,project_id,content,token_count,time_created,time_updated)
      VALUES(41,'chunk','file','alpha','durable passage',2,5,6);
    INSERT INTO rsi_skill_v16(scope_key,skill_name,scope,origin,lifecycle,source_session_ids,invocations,time_created,time_updated)
      VALUES('global','manual','global','manual','active','[]',7,1,2);
    INSERT INTO channel_delivery(project_id,project_generation,occurrence,result_id,platform,channel,thread,reply_to,
      ordinal,part,status,attempt,time_updated)
      SELECT id,generation,'event','result','discord','room','thread','thread',0,
        '{"kind":"text","text":"reply"}','ambiguous','first',9 FROM project WHERE id='alpha';
  `)
  reconcileDerivedIndexesInTransaction(db)
  // The recorded definition is current even though the projection has lost a row.
  db.exec("DELETE FROM memory_fts; COMMIT; PRAGMA foreign_keys=ON")
}

function upgrade(sqlite: SQLite, databasePath: string) {
  return migrateSchema({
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
}

const chunks = (db: SQLite) => queryAllFinalized(db, "SELECT rowid, * FROM memory_chunk ORDER BY rowid")

test("v36 upgrade preserves history, rebuilds memory search and enforces file ownership across reopen", async () => {
  await using dir = await memoryDirectory()
  const file = path.join(dir.path, "history.sqlite")
  {
    using db = new SQLite(file)
    seedV36(db)
    const original = chunks(db)
    const deliveries = queryAllFinalized(db, "SELECT * FROM channel_delivery")
    const receipt = upgrade(db, file)
    expect(receipt).toMatchObject({ action: "migrated", from: 36, to: 37, rebuiltDerivedIndexes: ["memory_fts"] })
    expect(typeof receipt.backupPath).toBe("string")
    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(36)
    expect(chunks(backup)).toEqual(original)
    expect(chunks(db)).toEqual(original)
    expect(queryAllFinalized(db, "SELECT * FROM channel_delivery")).toEqual(deliveries)
    expect(queryAllFinalized(db, "SELECT skill_name, invocations FROM rsi_skill_v16")).toEqual([
      { skill_name: "manual", invocations: 7 },
    ])
    expect(queryAllFinalized(db, "SELECT chunk_id, project_id, title FROM memory_fts WHERE memory_fts MATCH 'durable'"))
      .toEqual([{ chunk_id: "chunk", project_id: "alpha", title: "Notebook" }])
    using fresh = new SQLite(":memory:")
    fresh.exec(SCHEMA_DDL)
    expect(readSchemaObjectShape(db)).toEqual(readSchemaObjectShape(fresh))
  }
  using reopened = new SQLite(file)
  reopened.exec("PRAGMA foreign_keys=ON")
  expect(upgrade(reopened, file)).toMatchObject({ action: "validated", from: 37, to: 37 })
  expect(() => reopened.exec("UPDATE memory_chunk SET project_id='beta' WHERE id='chunk'"))
    .toThrow("FOREIGN KEY constraint failed")
  reopened.exec("UPDATE memory_file SET project_id='beta' WHERE id='file'")
  expect(chunks(reopened)).toEqual([{
    rowid: 41, id: "chunk", file_id: "file", project_id: "beta", content: "durable passage",
    token_count: 2, time_created: 5, time_updated: 6,
  }])
}, 30000)

test("conflicting legacy owners stop the upgrade with the original schema and private content intact", () => {
  using db = new SQLite(":memory:")
  seedV36(db)
  db.exec("UPDATE memory_chunk SET project_id='beta'")
  const before = { schema: readSchemaObjectShape(db), chunks: chunks(db) }
  expect(() => upgrade(db, ":memory:")).toThrow("memory_chunk has no matching memory_file and project owner")
  expect(schemaVersion(db)).toBe(36)
  expect({ schema: readSchemaObjectShape(db), chunks: chunks(db) }).toEqual(before)
})

test.each([
  ["Channel rejection receipts", sql`INSERT INTO channel_delivery_rejection
    (delivery_id,attempt,project_id,project_generation,platform,evidence,time_created)
    SELECT 1,'attempt',id,generation,'discord','declined',1 FROM project WHERE id='duplicate'`],
  ["Provider usage receipts", sql`INSERT INTO provider_usage_event
    (id,occurred_at,provider_id,model_id,purpose,input_tokens,output_tokens,reasoning_tokens,
     cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,billing_status,project_id)
    VALUES('event',1,'p','m','session',1,1,0,0,0,2,0,'unpriced','duplicate')`],
  ["Unmeasured Provider attempts", sql`INSERT INTO provider_unmeasured_attempt(request_id,occurred_at,project_id,outcome)
    VALUES('request',1,'duplicate','aborted')`],
] as const)("%s preserve the exact project even after the original owner row retires", async (label, insert) => {
  await using dir = await memoryProject()
  try {
    const duplicate = Database.immediateTransaction((db) => {
      const project = { worktree: dir.path, sandboxes: [] }
      db.insert(ProjectTable).values({ ...project, id: "canonical" }).run()
      const owner = db.insert(ProjectTable).values({ ...project, id: "duplicate" }).returning().get()
      db.run(insert)
      return owner
    })
    await expect(ProjectIdentityConvergence.converge({ worktree: dir.path, canonicalProjectID: "canonical" }))
      .rejects.toMatchObject({
        name: "ProjectIdentityConvergenceConflictError",
        data: { message: `${label} contains 1 immutable fact(s) for duplicate Project identity` },
      })
    expect(Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, duplicate.id)).get()))
      .toEqual(duplicate)
  } finally {
    await resetMemoryDatabase()
  }
}, 30000)

test("each scheduler revision key has one unique index and the archives retain their lookup keys", () => {
  using db = new SQLite(":memory:")
  db.exec(SCHEMA_DDL)
  expect(queryAllFinalized(db, `
    SELECT m.name, i."unique" AS is_unique FROM sqlite_schema m JOIN pragma_index_list(m.tbl_name) i ON i.name=m.name
    WHERE m.type='index' AND m.tbl_name IN ('automation','automation_definition_tombstone','event_job_definition_tombstone')
      AND (SELECT group_concat(name, ',' ORDER BY seqno) FROM pragma_index_info(m.name))='definition_id,revision'
    ORDER BY m.name`)).toEqual([
    { name: "automation_definition_revision_idx", is_unique: 1 },
    { name: "automation_definition_tombstone_revision_idx", is_unique: 1 },
    { name: "event_job_definition_tombstone_revision_idx", is_unique: 1 },
  ])
  expect(queryAllFinalized(db, `
    SELECT tbl_name, (SELECT group_concat(name, ',' ORDER BY seqno) FROM pragma_index_info(m.name)) AS columns
    FROM sqlite_schema m WHERE type='index' AND sql IS NOT NULL
      AND tbl_name IN ('rsi_pointer_v16','rsi_capsule_v16','rsi_skill_v16') ORDER BY tbl_name, columns`)).toEqual([
    { tbl_name: "rsi_capsule_v16", columns: "scope_key,bucket,time_updated" },
    { tbl_name: "rsi_capsule_v16", columns: "scope_key,fingerprint" },
    { tbl_name: "rsi_pointer_v16", columns: "project_id" },
    { tbl_name: "rsi_skill_v16", columns: "scope_key,lifecycle,invocations" },
  ])
})
