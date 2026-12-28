import { Database as SQLite } from "bun:sqlite"
import assert from "node:assert/strict"
import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core"
import { collectTables, SCHEMA_DDL, tableName } from "../../src/storage/ddl"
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

// Only these table/index pairs are owned solely by migration SQL. The replay
// shape comparison also verifies their full definitions, including predicates
// and expressions. v24 channel indexes and v27 rsi_resolution_usage are mapped
// by Drizzle and therefore go through the ordinary index checks below.
const sqlOnlyIndexes = [
  // Message, delivery and input references (v2 through v14).
  "message.message_activation_idx",
  "bus_publication_outbox.permission_auto_reply_idx",
  "message.message_pending_delivery_idx",
  "engine_task_root_ingress.engine_task_root_ingress_source_id_idx",
  "protocol_event.protocol_event_input_message_idx",
  // v17 preserves the v16 history under renamed tables and adds authority indexes.
  "rsi_pointer_v16.rsi_genome_pointer_project_idx",
  "rsi_capsule_v16.rsi_eval_capsule_scope_bucket_idx",
  "rsi_capsule_v16.rsi_eval_capsule_fingerprint_idx",
  "rsi_skill_v16.rsi_skill_telemetry_lifecycle_idx",
  "rsi_operation.rsi_ready",
  "rsi_operation.rsi_trace",
  "rsi_activation.rsi_history",
  "rsi_budget_reservation.rsi_day",
  "rsi_runtime_health_event.rsi_streak",
  "rsi_event.rsi_event_op",
  "rsi_audit_log.rsi_audit_page",
  // v18 evaluation identity, costs and evidence traversal.
  "rsi_evaluation_plan.rsi_plan_op",
  "rsi_budget_reservation.rsi_run_cost",
  "rsi_skill_usage_event.rsi_skill_turn",
  "rsi_evidence_edge.rsi_evidence_back",
  "rsi_evidence_edge.rsi_evidence_forward",
  // v20 retention and sparse calendar projections.
  "event_occurrence.event_occurrence_outbox_idx",
  "event_job_fire.event_job_fire_source_idx",
  "tool_part_outcome.tool_part_outcome_calendar_idx",
  "part.part_calendar_idx",
  "message.message_summary_idx",
  // v25 incident payload expression and v26 resolution/queue access paths.
  "engine_artifact.engine_artifact_incident_idx",
  "rsi_budget_resolution.rsi_budget_resolution_scope",
  "rsi_capsule_run.rsi_run_queued",
  "rsi_plan_member.rsi_plan_member_revision",
  "rsi_operation.rsi_operation_scope_kind_updated",
  "rsi_operation.rsi_operation_scope_non_observe",
  // v39 deletion references on the retained v16 tables.
  "rsi_capsule_v16.rsi_capsule_v16_project_idx",
  "rsi_capsule_v16.rsi_capsule_v16_source_session_idx",
  "rsi_skill_v16.rsi_skill_v16_project_idx",
]

// Omitted actions mean SQLite's NO ACTION. Keep composite relationships intact:
// individual column pairs would also match two independent single-column keys.
const sqlOnlyForeignKeys = [
  // v17 retained these v16 tables outside the live Drizzle registry.
  "rsi_pointer_v16(project_id) -> project(id) ON DELETE CASCADE",
  "rsi_capsule_v16(project_id) -> project(id) ON DELETE CASCADE",
  "rsi_capsule_v16(source_session_id) -> session(id) ON DELETE SET NULL",
  "rsi_skill_v16(project_id) -> project(id) ON DELETE CASCADE",
]

function foreignKey(source: string, target: string, onUpdate = "no action", onDelete = "no action") {
  const update = onUpdate.toUpperCase()
  const deletion = onDelete.toUpperCase()
  return `${source} -> ${target}` +
    (update === "NO ACTION" ? "" : ` ON UPDATE ${update}`) +
    (deletion === "NO ACTION" ? "" : ` ON DELETE ${deletion}`)
}

function verifyConstraints(kind: string, expected: string[], physical: string[]) {
  const remaining = new Set<string>()
  for (const key of expected) {
    assert.ok(!remaining.has(key), `Duplicate ${kind} declaration or stale SQL-only exception: ${key}`)
    remaining.add(key)
  }
  for (const key of physical) {
    assert.ok(remaining.delete(key), `Undeclared physical ${kind}: ${key}`)
  }
  assert.equal(remaining.size, 0, `Missing physical ${kind}: ${[...remaining].join(", ")}`)
}

export function verifyDatabaseMappings(sqlite: SQLite) {
  const dialect = new SQLiteSyncDialect()
  const tables = collectTables()
  const expectedIndexes = [...sqlOnlyIndexes]
  const expectedKeys = [...sqlOnlyForeignKeys]
  for (const table of tables) {
    const { columns, indexes, name, foreignKeys } = getTableConfig(table)
    for (const key of foreignKeys) {
      const reference = key.reference()
      expectedKeys.push(foreignKey(
        `${name}(${reference.columns.map((column) => column.name).join(",")})`,
        `${tableName(reference.foreignTable)}(${reference.foreignColumns.map((column) => column.name).join(",")})`,
        key.onUpdate,
        key.onDelete,
      ))
    }
    const physical = queryAllFinalized<{ name: string; type: string }>(sqlite, `PRAGMA table_info("${name}")`)
    const actual = physical.map((c) => c.name + ":" + c.type.toLowerCase()).sort()
    assert.deepEqual(actual, columns.map((c) => c.name + ":" + c.getSQLType().toLowerCase()).sort(), name)
    const declared = queryAllFinalized<{ name: string; unique: number; partial: number }>(
      sqlite,
      `PRAGMA index_list("${name}")`,
    )
    for (const { config } of indexes) {
      expectedIndexes.push(`${name}.${config.name}`)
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
  const indexes = queryAllFinalized<{ key: string }>(sqlite, `
    SELECT tbl_name || '.' || name AS key FROM sqlite_master
    WHERE type = 'index' AND sql IS NOT NULL ORDER BY tbl_name, name`)
  verifyConstraints("index", expectedIndexes, indexes.map((index) => index.key))

  // Scan every migrated table, including historical tables outside collectTables().
  // Group composite foreign-key columns in JS rather than `group_concat(... ORDER BY ...)`
  // so macOS Intel system SQLite (< 3.44) executes the same schema check cleanly.
  const keyRows = queryAllFinalized<{
    table_name: string
    id: number
    from_col: string
    to_col: string
    target_table: string
    on_update: string
    on_delete: string
  }>(sqlite, `
    SELECT m.name AS table_name, f.id, f."from" AS from_col,
           coalesce(f."to", '<primary>') AS to_col, f."table" AS target_table,
           f.on_update, f.on_delete
    FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table' ORDER BY m.name, f.id, f.seq`)
  const groupedKeys = new Map<
    string,
    { tableName: string; targetTable: string; fromCols: string[]; toCols: string[]; onUpdate: string; onDelete: string }
  >()
  for (const row of keyRows) {
    const id = `${row.table_name}\0${row.id}`
    const current = groupedKeys.get(id)
    if (current) {
      current.fromCols.push(row.from_col)
      current.toCols.push(row.to_col)
    } else {
      groupedKeys.set(id, {
        tableName: row.table_name,
        targetTable: row.target_table,
        fromCols: [row.from_col],
        toCols: [row.to_col],
        onUpdate: row.on_update,
        onDelete: row.on_delete,
      })
    }
  }
  const keys = [...groupedKeys.values()].map((key) => ({
    source: `${key.tableName}(${key.fromCols.join(",")})`,
    target: `${key.targetTable}(${key.toCols.join(",")})`,
    on_update: key.onUpdate,
    on_delete: key.onDelete,
  }))
  verifyConstraints("foreign key", expectedKeys, keys.map((key) =>
    foreignKey(key.source, key.target, key.on_update, key.on_delete)))
  return { tables: tables.length, indexes: indexes.length, foreignKeys: keys.length }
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
    [38, "DROP INDEX protocol_event_stream_idx"],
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

  const mapped = verifyDatabaseMappings(replay)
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
    `database-migrations check ok — OCV2 target version ${version}, ${steps.length} steps replayed with foreign keys checked, ${mapped.tables} Drizzle mappings, ${mapped.indexes} indexes, ${mapped.foreignKeys} foreign keys and v${[...variants.keys()].join("/v")} upgrades verified`,
  )
}

if (import.meta.main) checkDatabaseMigrations()
