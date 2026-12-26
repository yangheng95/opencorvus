import { Database as SQLite } from "bun:sqlite"
import assert from "node:assert/strict"
import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core"
import { collectTables, SCHEMA_DDL } from "../../src/storage/ddl"
import { reconcileDerivedIndexesInTransaction } from "../../src/storage/derived-index"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import {
  dropIndexesViewsAndTriggers,
  filterAuthoritativeSchemaShape,
  findSchemaObjectDrift,
  isReconcilableSchemaObject,
  readSchemaObjects,
  readSchemaObjectShape,
} from "../../src/storage/schema-contract"
import {
  DATABASE_APPLICATION_ID,
  migrateSchema,
  schemaVersion,
  validateMigrationRegistry,
} from "../../src/storage/schema-migration"
import { queryAllFinalized } from "../../src/storage/sqlite-statement"

function verifyMappings(sqlite: SQLite) {
  const dialect = new SQLiteSyncDialect()
  const tables = collectTables()
  for (const table of tables) {
    const { columns, indexes, name } = getTableConfig(table)
    const physical = queryAllFinalized<{ name: string; type: string }>(sqlite, `PRAGMA table_info("${name}")`)
    const actual = physical.map((c) => c.name + ":" + c.type.toLowerCase()).sort()
    assert.deepEqual(actual, columns.map((c) => c.name + ":" + c.getSQLType().toLowerCase()).sort(), name)
    const declared = queryAllFinalized<{ name: string; unique: number; partial: number }>(
      sqlite,
      `PRAGMA index_list("${name}")`,
    )
    for (const { config } of indexes) {
      const index = declared.find((row) => row.name === config.name)
      assert.ok(index, `Missing ${name}.${config.name}`)
      assert.equal(!!index.unique, !!config.unique, config.name)
      assert.equal(!!index.partial, !!config.where, config.name)
      const keys = queryAllFinalized<{ name: string | null; desc: number; key: number }>(
        sqlite,
        `PRAGMA index_xinfo("${config.name}")`,
      ).filter((entry) => entry.key)
      const mapped = config.columns.map((column) => {
        if ("name" in column) return [column.name, false]
        const expression = dialect.sqlToQuery(column).sql.trim()
        const direct = /^"[^"]+"\."([^"]+)"(?: (?:ASC|DESC))?$/i.exec(expression)
        return [direct?.[1] ?? null, /\sDESC$/i.test(expression)]
      })
      assert.deepEqual(
        keys.map((c) => [c.name, !!c.desc]),
        mapped,
        config.name,
      )
    }
  }
  return tables.length
}

export function checkDatabaseMigrations() {
  const version = validateMigrationRegistry(DATABASE_MIGRATIONS, SCHEMA_DDL)
  using target = new SQLite(":memory:")
  target.exec(SCHEMA_DDL)
  const expected = readSchemaObjectShape(target)
  const upgrade = {
    databasePath: ":memory:",
    migrations: DATABASE_MIGRATIONS,
    currentDDL: SCHEMA_DDL,
    applicationId: DATABASE_APPLICATION_ID,
    reconcileDerivedIndexes: reconcileDerivedIndexesInTransaction,
    skipRegistryReplay: true,
    validate() {},
  }

  // Start at v1 even when the registry gains another full DDL anchor. Let the
  // production migrator run every preparation, semantic change and table rebuild.
  using replay = new SQLite(":memory:")
  replay.exec(DATABASE_MIGRATIONS[0]!.ddl!)
  replay.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA user_version = 1`)
  const steps: { version: number; violations: unknown[] }[] = []
  const legacySpace = `
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES('p','/legacy',1,1,'[]','11111111-1111-4111-8111-111111111111');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES('s','p','legacy','/legacy','History','1','assistant',1,1);
    INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES('m','s',1,1,'{"role":"assistant"}');
    INSERT INTO interactive_artifact(id,message_id,payload,time_created,time_updated)
      VALUES('a','m','{"renderer":"presentation@1","title":"Legacy","slides":[{}]}',1,1);`
  const variants = new Map([
    [10, "DROP TRIGGER engine_task_root_ingress_disposition_insert"],
    [12, "DROP INDEX engine_task_root_ingress_epoch_idx"],
    [19, "DROP TRIGGER engine_control_activation_lease_grant_no_delete"],
    [20, ""],
    [24, "CREATE INDEX engine_artifact_incident_idx ON engine_artifact(id)"],
    [25, "CREATE INDEX rsi_run_queued ON rsi_capsule_run(id)"],
    [
      26,
      `INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES('op','global','corr','idem','evolve','{}','done','done',1,1,1);
      INSERT INTO rsi_budget_reservation(call_id,op_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
      VALUES('call','op','step',1,'2026-12-25',100,'{}','uncertain',1,1)`,
    ],
    [29, legacySpace + `
      INSERT INTO session_event(session_id,seq,kind,ref_id,payload,time_created)
      VALUES('s',1,'session_control','coding:skill',
        '{"control_kind":"skill_surface_baseline","agent":"coding","tool_id":"skill","baseline_names":["first","second"]}',3);`],
    [27, legacySpace],
    [28, legacySpace + `
      INSERT INTO artifact_space_entry(id,project_id,directory,owner_kind,owner_id,owner_title,session_id,message_id,
        source_kind,category,renderer_or_mime,title,subtitle,locator_json,time_created,time_updated)
        VALUES('ia:s:a','p','/legacy','chat','s','History','s','m','interactive','presentation',
          'presentation@1','Legacy','1 slides','{"kind":"interactive","sessionID":"s","artifactID":"a","messageID":"m","renderer":"presentation@1"}',1,1);
      INSERT INTO artifact_space_pin VALUES('ia:s:a','p',71),('orphan','p',1);
      INSERT INTO database_derived_index(name,definition_version,rebuilt_at)
        VALUES('artifact_space_fts','artifact_space_fts@v1-han-space',1);`],
  ])
  const snapshots = new Map<number, Buffer>()
  migrateSchema({
    ...upgrade,
    sqlite: replay,
    onProgress(event) {
      // Each boundary observes the preceding version, including v1 and vN.
      // Observers cannot abort a migration, so verify the full record afterwards.
      if (event.stage !== "migrating" && event.stage !== "reconciling_schema") return
      const current = schemaVersion(replay)
      steps.push({ version: current, violations: queryAllFinalized(replay, "PRAGMA foreign_key_check") })
      if (variants.has(current)) snapshots.set(current, replay.serialize())
    },
  })
  assert.deepEqual(
    steps,
    DATABASE_MIGRATIONS.map(({ version }) => ({ version, violations: [] })),
  )
  assert.equal(findSchemaObjectDrift(expected, readSchemaObjectShape(replay)), undefined)

  const mapped = verifyMappings(replay)
  for (const [from, drift] of variants) {
    const bytes = snapshots.get(from)
    assert.ok(bytes, `The full replay must reach v${from}`)
    using drifted = SQLite.deserialize(bytes)
    if (drift) drifted.exec(drift)
    else {
      const original = readSchemaObjects(drifted)
      dropIndexesViewsAndTriggers(drifted, original.filter(isReconcilableSchemaObject))
      assert.deepEqual(readSchemaObjectShape(drifted), filterAuthoritativeSchemaShape(original))
    }
    const receipt = migrateSchema({ ...upgrade, sqlite: drifted })
    assert.equal(receipt.action, "migrated")
    assert.equal(receipt.from, from)
    assert.equal(receipt.to, version)
    if (from === 29) {
      assert.deepEqual(queryAllFinalized(drifted, "SELECT json_extract(payload,'$.baseline_entries') AS entries FROM session_event"),
        [{ entries: '[{"name":"first","description":""},{"name":"second","description":""}]' }])
    } else if (from === 26) {
      assert.deepEqual(queryAllFinalized(drifted, "SELECT call_id,cap_micro,state FROM rsi_budget_reservation"), [
        { call_id: "call", cap_micro: 100, state: "uncertain" },
      ])
      assert.deepEqual(queryAllFinalized(drifted, "SELECT * FROM rsi_conversation_revision"), [
        { correlation_id: "corr", revision: 1 },
      ])
    } else if (from === 27 || from === 28) {
      assert.deepEqual(queryAllFinalized(drifted, `
        SELECT e.title, e.subtitle, e.subtitle_metrics_json, f.project_id FROM artifact_space_entry e
        JOIN artifact_space_fts f ON f.entry_id=e.id WHERE artifact_space_fts MATCH 'legacy'`),
        [{ title: "Legacy", subtitle: null, subtitle_metrics_json: '[{"kind":"slides","count":1}]', project_id: "p" }])
      if (from === 28) {
        assert.deepEqual(queryAllFinalized(drifted, "SELECT * FROM artifact_space_pin"),
          [{ entry_id: "ia:s:a", project_id: "p", time_pinned: 71 }])
      }
      assert.deepEqual(queryAllFinalized(drifted, "PRAGMA foreign_key_check"), [])
    } else assert.ok(receipt.reconciledSchemaObjects?.length)
    assert.deepEqual(readSchemaObjectShape(drifted), expected)
    assert.deepEqual(queryAllFinalized(drifted, "PRAGMA integrity_check"), [{ integrity_check: "ok" }])
  }

  console.log(
    `database-migrations check ok — OCV2 target version ${version}, ${steps.length} steps replayed with foreign keys checked, ${mapped} Drizzle mappings and v${[...variants.keys()].join("/v")} upgrades verified`,
  )
}

if (import.meta.main) checkDatabaseMigrations()
