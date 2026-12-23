import { Database as SQLite } from "bun:sqlite"
import assert from "node:assert/strict"
import { SCHEMA_DDL } from "../../src/storage/ddl"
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
  let v20: Buffer | undefined
  migrateSchema({
    ...upgrade,
    sqlite: replay,
    onProgress(event) {
      // Each boundary observes the preceding version, including v1 and vN.
      // Observers cannot abort a migration, so verify the full record afterwards.
      if (event.stage !== "migrating" && event.stage !== "reconciling_schema") return
      const current = schemaVersion(replay)
      steps.push({ version: current, violations: queryAllFinalized(replay, "PRAGMA foreign_key_check") })
      if (current === 20) v20 = replay.serialize()
    },
  })
  assert.deepEqual(
    steps,
    DATABASE_MIGRATIONS.map(({ version }) => ({ version, violations: [] })),
  )
  assert.equal(findSchemaObjectDrift(expected, readSchemaObjectShape(replay)), undefined)

  assert.ok(v20, "The full replay must reach v20")
  using drifted = SQLite.deserialize(v20)
  const original = readSchemaObjects(drifted)
  dropIndexesViewsAndTriggers(drifted, original.filter(isReconcilableSchemaObject))
  assert.deepEqual(readSchemaObjectShape(drifted), filterAuthoritativeSchemaShape(original))
  const receipt = migrateSchema({ ...upgrade, sqlite: drifted })
  assert.equal(receipt.action, "migrated")
  assert.equal(receipt.from, 20)
  assert.equal(receipt.to, version)
  assert.ok((receipt.reconciledSchemaObjects?.length ?? 0) > 0)
  assert.equal(findSchemaObjectDrift(expected, readSchemaObjectShape(drifted)), undefined)
  assert.deepEqual(queryAllFinalized(drifted, "PRAGMA integrity_check"), [{ integrity_check: "ok" }])

  console.log(
    `database-migrations check ok — OCV2 target version ${version}, ${steps.length} steps replayed with foreign keys checked, drifted v20 self-heal verified (${receipt.reconciledSchemaObjects!.length} objects)`,
  )
}

if (import.meta.main) checkDatabaseMigrations()
