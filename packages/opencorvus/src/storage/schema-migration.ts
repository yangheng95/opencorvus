import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { inspectDerivedOwnership } from "./derived-index"
import { queryAllFinalized } from "./sqlite-statement"
import {
  SchemaMigrationError,
  createIndexesViewsAndTriggers,
  dropIndexesViewsAndTriggers,
  filterAuthoritativeSchemaShape,
  findAuthoritativeSchemaDrift,
  findSchemaObjectDrift,
  quoteIdentifier as quote,
  readSchemaObjects,
  readSchemaObjectShape,
  reconcileDeclarativeSchemaObjects,
  schemaObjectShapeFromObjects,
  type SchemaObject,
  type SchemaObjectShape,
} from "./schema-contract"

/**
 * SQLite header application_id ("OCV2" = 0x4F435632 = 1329813042) separating
 * the clean OCV2 baseline epoch from pre-rebuild legacy databases (application_id = 0).
 */
export const DATABASE_APPLICATION_ID = 0x4f435632
const MIGRATION_BUSY_TIMEOUT_MS = 15_000

export type SchemaMigrationContext = { databasePath: string }

export type SchemaMigration = {
  version: number
  name: string
  /** Full target schema (required for version 1 baseline, or optional for declarative table rebuilds). */
  ddl?: string
  /** Lightweight incremental SQL applied directly on top of the previous version without duplicating full DDL. */
  sql?: string
  /** Explicit semantic changes run synchronously inside the upgrade transaction. */
  migrate?: (sqlite: SQLite, context: SchemaMigrationContext) => void
  /** A later published repair can prepare data before an immutable older guard.
   * Runs after beforeVersion-1, under the same backup, lock and transaction. */
  prepare?: { beforeVersion: number; run: (sqlite: SQLite, context: SchemaMigrationContext) => void }
}

export { SchemaMigrationError } from "./schema-contract"

type Column = { name: string; type: string; hidden: number }
type Table = { name: string; type: "table" | "virtual" | "shadow" | "view"; wr: number }

const columns = (sqlite: SQLite, name: string) =>
  queryAllFinalized<Column>(sqlite, `PRAGMA table_xinfo(${quote(name)})`)
const tables = (sqlite: SQLite) =>
  new Map(
    queryAllFinalized<Table & { schema: string }>(sqlite, "PRAGMA table_list")
      .filter((table) => table.schema === "main" && !table.name.startsWith("sqlite_"))
      .map((table) => [table.name, table]),
  )

function required(message: string): never {
  throw new SchemaMigrationError("SCHEMA_MIGRATION_REQUIRED", message)
}

/** Keep every existing field and row identity. Semantic changes belong to the versioned migration. */
function synchronizeTables(sqlite: SQLite, target: SQLite, expected: readonly SchemaObject[]): void {
  const before = tables(sqlite)
  const after = tables(target)
  const existing = new Map(readSchemaObjects(sqlite).map((object) => [`${object.type}:${object.name}`, object]))
  for (const table of before.values()) {
    if (table.type !== "shadow" && !after.has(table.name)) {
      required(`Table ${table.name} needs an explicit data migration; its records have been retained.`)
    }
  }
  for (const table of after.values()) {
    if (table.type === "shadow" || table.type === "view") continue
    const definition = expected.find((object) => object.type === "table" && object.name === table.name)?.sql
    if (!definition) required(`The target schema has no table definition for ${table.name}.`)
    const old = existing.get(`table:${table.name}`)
    if (!old) {
      sqlite.exec(definition)
      continue
    }
    if (old.sql?.trim() === definition.trim()) continue
    const sourceTable = before.get(table.name)!
    if (table.type !== "table" || sourceTable.type !== "table" || sourceTable.wr !== table.wr) {
      required(`Table ${table.name} requires an explicit virtual-table or row-identity migration.`)
    }
    const sourceColumns = columns(sqlite, table.name)
    const targetColumns = new Map(columns(target, table.name).map((column) => [column.name, column]))
    for (const column of sourceColumns) {
      const next = targetColumns.get(column.name)
      if (!next || next.type.toUpperCase() !== column.type.toUpperCase() || next.hidden !== column.hidden) {
        required(`Column ${table.name}.${column.name} needs an explicit migration; its values have been retained.`)
      }
    }
    const tempName = `opencorvus_migration_${randomUUID().replaceAll("-", "")}`
    // The canonical definition comes from SQLite itself, not user-supplied SQL fragments.
    const prefix = /^CREATE TABLE(?: IF NOT EXISTS)?\s+(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[^\s(]+)/i
    if (!prefix.test(definition)) required(`Unsupported table declaration for ${table.name}.`)
    sqlite.exec(definition.replace(prefix, `CREATE TABLE ${quote(tempName)}`))
    const retained = sourceColumns.filter((column) => column.hidden === 0).map((column) => column.name)
    if (table.wr === 0) {
      const rowid = ["rowid", "_rowid_", "oid"].find(
        (name) => !targetColumns.has(name) && !sourceColumns.some((column) => column.name === name),
      )
      if (!rowid) required(`Table ${table.name} requires an explicit rowid migration.`)
      retained.unshift(rowid)
    }
    const names = retained.map(quote).join(", ")
    sqlite.exec(`INSERT INTO ${quote(tempName)} (${names}) SELECT ${names} FROM ${quote(table.name)}`)
    sqlite.exec(`DROP TABLE ${quote(table.name)}`)
    sqlite.exec(`ALTER TABLE ${quote(tempName)} RENAME TO ${quote(table.name)}`)
  }
}

function applyMigration(sqlite: SQLite, migration: SchemaMigration, context: SchemaMigrationContext): void {
  const target = migration.ddl !== undefined ? new SQLite(":memory:") : undefined
  try {
    if (target) {
      target.exec(migration.ddl!)
      // The transaction's writer lock excludes other writes throughout the complete upgrade.
      dropIndexesViewsAndTriggers(sqlite, readSchemaObjects(sqlite))
    }
    if (migration.sql) sqlite.exec(migration.sql)
    const result: unknown = migration.migrate?.(sqlite, context)
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      throw new Error(`Migration ${migration.version} must complete synchronously inside its SQLite transaction.`)
    }
    if (!target) return
    const expected = readSchemaObjects(target)
    synchronizeTables(sqlite, target, expected)
    createIndexesViewsAndTriggers(sqlite, expected)
    const drift = findSchemaObjectDrift(schemaObjectShapeFromObjects(expected), readSchemaObjectShape(sqlite))
    if (drift) required(`Migration ${migration.version} did not reach its declared target: ${drift}`)
  } finally {
    target?.close(true)
  }
}

function dropAllUserSchemaObjects(sqlite: SQLite): void {
  dropIndexesViewsAndTriggers(sqlite, readSchemaObjects(sqlite))
  // Drop virtual tables (e.g., FTS5) first so SQLite cleans up their shadow tables automatically.
  for (const table of tables(sqlite).values()) {
    if (table.type === "virtual") sqlite.exec(`DROP TABLE IF EXISTS ${quote(table.name)}`)
  }
  for (const table of tables(sqlite).values()) {
    if (table.type === "table") sqlite.exec(`DROP TABLE IF EXISTS ${quote(table.name)}`)
  }
}

function pruneMigrationBackups(directory: string, prefix: string, newest: string) {
  // Reserve one of the two slots for the receipt we are about to return,
  // even if the system clock moved backwards during a retry.
  try {
    const previous = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== newest && entry.name.startsWith(prefix))
      .filter(({ name }) => /^\d+\.[\da-f-]{36}\.sqlite$/i.test(name.slice(prefix.length)))
      .map(({ name }) => {
        const file = path.join(directory, name)
        return { file, timestamp: Number.parseInt(name.slice(prefix.length), 10), mtime: fs.statSync(file).mtimeMs }
      })
      .sort((a, b) => b.timestamp - a.timestamp || b.mtime - a.mtime)
    for (const { file } of previous.slice(1)) {
      try {
        fs.unlinkSync(file)
      } catch {
        // A reader may have opened or removed this snapshot. Retry on the next backup.
      }
    }
  } catch {
    // Directory enumeration and metadata reads are best-effort after publication.
  }
}

function saveSnapshotFile(
  sqlite: SQLite,
  databasePath: string,
  subdir: "migration-backups" | "legacy-backups",
  tag: string,
): string {
  const directory = path.join(path.dirname(databasePath), subdir)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") fs.chmodSync(directory, 0o700)
  const prefix = `${path.basename(databasePath)}.${tag}.`
  const name = `${prefix}${Date.now()}.${randomUUID()}.sqlite`
  const destination = path.join(directory, name)
  const staging = fs.mkdtempSync(path.join(directory, ".snapshot-"))
  const pending = path.join(staging, `${name}.partial`)
  let descriptor: number | undefined
  try {
    // SQLite copies its consistent snapshot directly into a fresh path inside
    // the private staging directory (0o700 on POSIX), including committed WAL
    // frames, without pre-creating the destination (macOS libsqlite3 rejects
    // VACUUM INTO on an existing file) and without a database-sized JS allocation.
    // Only the destination is compacted. Source rowids are never rewritten.
    sqlite.run("VACUUM main INTO ?", [pending])
    if (process.platform !== "win32") fs.chmodSync(pending, 0o600)
    descriptor = fs.openSync(pending, "r+")
    if (fs.writeSync(descriptor, Buffer.from([1, 1]), 0, 2, 18) !== 2) {
      throw new Error("Could not finalize the standalone backup header")
    }
    fs.fsyncSync(descriptor)
    fs.closeSync(descriptor)
    descriptor = undefined
    {
      using restored = new SQLite(pending, { readonly: true })
      if (
        schemaApplicationId(restored) !== schemaApplicationId(sqlite) ||
        schemaVersion(restored) !== schemaVersion(sqlite) ||
        findSchemaObjectDrift(readSchemaObjectShape(sqlite), readSchemaObjectShape(restored))
      )
        throw new Error("Staged database backup differs from the source schema or epoch")
      assertQuickCheck(restored)
    }
    fs.renameSync(pending, destination)
    if (subdir === "migration-backups") pruneMigrationBackups(directory, prefix, name)
    return destination
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

export function assertQuickCheck(sqlite: SQLite) {
  const rows = queryAllFinalized<{ quick_check: string }>(sqlite, "PRAGMA quick_check(8)")
  if (rows.length !== 1 || rows[0]?.quick_check !== "ok")
    throw new SchemaMigrationError("DATA_INTEGRITY_ERROR", "SQLite quick_check failed: " + JSON.stringify(rows))
}

export function assertForeignKeys(sqlite: SQLite) {
  const violations = queryAllFinalized(sqlite, "SELECT * FROM pragma_foreign_key_check LIMIT 8")
  if (violations.length)
    throw new SchemaMigrationError(
      "DATA_INTEGRITY_ERROR",
      "Foreign-key integrity failed: " + JSON.stringify(violations),
    )
}

export function schemaVersion(sqlite: SQLite): number {
  return queryAllFinalized<{ user_version: number }>(sqlite, "PRAGMA user_version")[0].user_version
}

export function schemaApplicationId(sqlite: SQLite): number {
  return queryAllFinalized<{ application_id: number }>(sqlite, "PRAGMA application_id")[0].application_id
}

function isLegacyEpochDatabase(sqlite: SQLite, targetApplicationId: number | undefined): boolean {
  if (targetApplicationId === undefined) return false
  const currentAppId = schemaApplicationId(sqlite)
  if (currentAppId === targetApplicationId) return false
  const from = schemaVersion(sqlite)
  const hasObjects = readSchemaObjects(sqlite).length > 0
  return currentAppId === 0 && (from > 0 || hasObjects)
}

type TargetSchemaSnapshot = {
  objects: readonly SchemaObject[]
  shape: SchemaObjectShape
  authoritativeShape: SchemaObjectShape
}

// Production has one current DDL. Retain just its parsed objects, never a live
// SQLite handle or any state read from a user's database.
let cachedTarget: { ddl: string; snapshot: TargetSchemaSnapshot } | undefined

function readTargetSchemaSnapshot(ddl: string): TargetSchemaSnapshot {
  if (cachedTarget?.ddl === ddl) return cachedTarget.snapshot
  using target = new SQLite(":memory:")
  target.exec(ddl)
  const objects = readSchemaObjects(target)
  const snapshot = {
    objects,
    shape: schemaObjectShapeFromObjects(objects),
    authoritativeShape: filterAuthoritativeSchemaShape(objects),
  }
  cachedTarget = { ddl, snapshot }
  return snapshot
}

function reconcileSchema(
  sqlite: SQLite,
  target: TargetSchemaSnapshot,
  fail: (drift: string) => never,
  rebuild?: () => void,
): string[] {
  const actualObjects = readSchemaObjects(sqlite)
  const ownership = rebuild ? inspectDerivedOwnership(actualObjects) : undefined
  if (ownership?.conflicts.length) fail(ownership.conflicts.join(", "))
  const expected = ownership?.missing.size
    ? target.objects.filter((object) => object.type !== "table" || !ownership.absentTables.has(object.name))
    : target
  const authoritativeDrift = findAuthoritativeSchemaDrift(expected, actualObjects)
  if (authoritativeDrift) fail(authoritativeDrift)
  const { reconciled } = reconcileDeclarativeSchemaObjects(sqlite, target.objects, rebuild)
  const drift = findSchemaObjectDrift(target.shape, readSchemaObjectShape(sqlite))
  if (drift) fail(drift)
  return reconciled
}

/** Used by both startup and explicit rebuilds on an already-open connection. */
export function reconcileCurrentSchema(
  sqlite: SQLite,
  ddl: string,
  version: number,
  rebuild?: MigrationInput["reconcileDerivedIndexes"],
) {
  let rebuilt: string[] = []
  const reconciled = reconcileSchema(
    sqlite,
    readTargetSchemaSnapshot(ddl),
    (drift) =>
      required(
        `Database version ${version} differs from its declared schema: ${drift}. A versioned migration is required.`,
      ),
    rebuild &&
      (() => {
        rebuilt = rebuild(sqlite).rebuilt
      }),
  )
  return { rebuilt, reconciled }
}

export function assertMigrationRegistryMetadata(migrations: readonly SchemaMigration[]): number {
  if (!migrations.length || migrations.findIndex((step, index) => step?.version !== index + 1) >= 0) {
    throw new Error("Database migrations must declare a contiguous sequence beginning at version 1.")
  }
  const baseline = migrations[0]!
  if (!baseline.ddl?.trim()) {
    throw new Error("Database migration version 1 must declare the baseline ddl.")
  }
  for (const step of migrations) {
    if (
      step.prepare &&
      (!Number.isInteger(step.prepare.beforeVersion) ||
        step.prepare.beforeVersion < 2 ||
        step.prepare.beforeVersion >= step.version)
    ) {
      throw new Error(
        `Migration ${step.version} preparation must precede an existing earlier migration after its predecessor.`,
      )
    }
  }
  return migrations.length
}

// SQLite defers name resolution in views and trigger bodies until a statement
// uses them. Compile the relevant statements on the replay only, without running
// them. Assign every writable column so UPDATE OF triggers are compiled too.
function validateDeclarativeReferences(sqlite: SQLite, objects: readonly SchemaObject[]): void {
  const views = new Set(objects.filter((object) => object.type === "view").map((view) => view.name))
  for (const name of views) sqlite.prepare(`SELECT * FROM ${quote(name)}`).finalize()

  const owners = new Set(objects.filter((object) => object.type === "trigger").map((trigger) => trigger.table_name))
  for (const name of owners) {
    const table = quote(name)
    const assignments = columns(sqlite, name)
      .filter((column) => column.hidden === 0)
      .map((column) => `${quote(column.name)} = NULL`)
    for (const statement of [
      `INSERT INTO ${table} DEFAULT VALUES`,
      ...(assignments.length > 0 ? [`UPDATE ${table} SET ${assignments.join(", ")}`] : []),
      `DELETE FROM ${table}`,
    ]) {
      try {
        sqlite.prepare(statement).finalize()
      } catch (error) {
        // A view accepts only the operations for which it has an INSTEAD OF trigger.
        if (
          views.has(name) &&
          error instanceof Error &&
          error.message === `cannot modify ${name} because it is a view`
        ) {
          continue
        }
        throw error
      }
    }
  }
}

// Replay only registry definitions in a private database. Semantic preparations
// and data migrations belong exclusively to the live upgrade transaction.
function replayDefinitions(replayed: SQLite, migrations: readonly SchemaMigration[]) {
  let anchorIndex = migrations.length - 1
  while (anchorIndex > 0 && migrations[anchorIndex]!.ddl === undefined) {
    anchorIndex -= 1
  }
  const anchor = migrations[anchorIndex]!
  replayed.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE")
  replayed.exec(anchor.ddl!)
  replayed.exec(`PRAGMA user_version = ${anchor.version}`)
  for (const step of migrations.slice(anchorIndex + 1)) {
    if (step.sql) replayed.exec(step.sql)
    replayed.exec(`PRAGMA user_version = ${step.version}`)
  }
}

function reconcilePredecessor(sqlite: SQLite, migrations: readonly SchemaMigration[], from: number) {
  using model = new SQLite(":memory:")
  replayDefinitions(model, migrations.slice(0, from))
  const expected = readSchemaObjects(model)
  const actual = readSchemaObjects(sqlite)
  const { conflicts } = inspectDerivedOwnership(actual)
  if (conflicts.length) required(conflicts.join(", "))
  // A preparation may recognize an early copy of a table introduced in
  // the next step. Restore its own indexes only for that exact definition.
  const next = migrations[from]!
  if (next.sql && migrations.some((step) => step.prepare?.beforeVersion === next.version)) {
    model.exec(next.sql)
    const future = readSchemaObjects(model)
    const early = new Set(
      future
        .filter(
          (object) =>
            object.type === "table" &&
            !expected.some((old) => old.name === object.name) &&
            actual.some((old) => old.name === object.name && old.sql === object.sql),
        )
        .map((table) => table.name),
    )
    expected.push(...future.filter((object) => object.type === "index" && early.has(object.table_name)))
  }
  return reconcileDeclarativeSchemaObjects(sqlite, expected).reconciled
}

/** Replay the latest complete schema and its incremental revisions, then verify the declared objects. */
export function validateMigrationRegistry(migrations: readonly SchemaMigration[], currentDDL: string): number {
  const version = assertMigrationRegistryMetadata(migrations)
  const target = readTargetSchemaSnapshot(currentDDL)
  const replayed = new SQLite(":memory:")
  try {
    replayDefinitions(replayed, migrations)
    reconcileSchema(replayed, target, (drift) =>
      required(`The application schema requires a new versioned migration: ${drift}`),
    )
    validateDeclarativeReferences(replayed, target.objects)
    replayed.exec("COMMIT")
  } finally {
    replayed.close(true)
  }
  return version
}

export type SchemaMigrationProgress =
  | { stage: "opening_db" }
  | { stage: "backing_up"; from: number; to: number }
  | { stage: "migrating"; from: number; to: number; current: number }
  | { stage: "reconciling_schema"; from: number; to: number }
  | { stage: "verifying"; from: number; to: number }

type MigrationInput = {
  sqlite: SQLite
  databasePath: string
  onProgress?: (progress: SchemaMigrationProgress) => void
  migrations: readonly SchemaMigration[]
  currentDDL: string
  /** The production registry is replayed by check:database-migrations. Always validate the opened database. */
  skipRegistryReplay?: boolean
  /** When set, stamps SQLite header PRAGMA application_id to distinguish clean OCV2 databases from legacy files. */
  applicationId?: number
  /** When true (and applicationId is set), archives pre-epoch legacy databases and rebuilds cleanly in-place. */
  rebuildLegacy?: boolean
  /** Optional transactional hook to reconcile declarative derived indexes (e.g., FTS5) after authority validation and trigger retirement. */
  reconcileDerivedIndexes?: (sqlite: SQLite) => { rebuilt: string[] }
  validate: () => void
}

export function reportSchemaProgress(onProgress: MigrationInput["onProgress"], progress: SchemaMigrationProgress) {
  try {
    onProgress?.(progress)
  } catch {
    // A progress observer cannot determine the outcome of a database operation.
  }
}

export type MigrationAction = "initialized" | "validated" | "migrated" | "rebuilt"

export type MigrationReceipt = {
  action: MigrationAction
  from: number
  to: number
  backupPath?: string
  legacyVersion?: number
  rebuiltDerivedIndexes?: string[]
  reconciledSchemaObjects?: string[]
}

function isSqliteLockContention(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    /^(SQLITE_BUSY|SQLITE_LOCKED)(_|$)/.test(String(error.code))
  )
}

function migrateSchemaTransaction(input: MigrationInput, version: number, guarded: boolean): MigrationReceipt {
  const { sqlite, migrations } = input
  let transaction = false
  let backupPath: string | undefined
  let from = schemaVersion(sqlite)
  let action: MigrationAction = "validated"
  let legacyVersion: number | undefined
  let rebuiltDerivedIndexes: string[] | undefined
  let predecessorRepairs: string[] = []
  const privateMemory = input.databasePath === ":memory:"
  function backup(directory: "migration-backups" | "legacy-backups", tag: string) {
    // Exclusive locking mode retains the physical file lock between these
    // transactions. VACUUM INTO requires no open transaction. No source
    // mutations have occurred and the entire migration chain still commits once.
    if (!guarded || privateMemory) throw new Error("A file backup requires exclusive migration ownership")
    reportSchemaProgress(input.onProgress, { stage: "backing_up", from, to: version })
    sqlite.exec("COMMIT")
    transaction = false
    backupPath = saveSnapshotFile(sqlite, input.databasePath, directory, tag)
    sqlite.exec("BEGIN IMMEDIATE")
    transaction = true
    if (schemaVersion(sqlite) !== from) throw new Error("Database version changed under exclusive migration ownership")
  }
  try {
    sqlite.exec("BEGIN IMMEDIATE")
    transaction = true
    from = schemaVersion(sqlite)
    const appId = input.applicationId !== undefined ? schemaApplicationId(sqlite) : undefined
    const legacy = Boolean(input.rebuildLegacy && isLegacyEpochDatabase(sqlite, input.applicationId))
    const fresh = !legacy && from === 0 && readSchemaObjects(sqlite).length === 0

    if (legacy) {
      if (!guarded && !privateMemory) {
        required(
          "The database belongs to a legacy pre-OCV2 epoch. Reopen it to acquire the exclusive rebuild lock before archiving and rebuilding.",
        )
      }
      legacyVersion = from
      if (!privateMemory) {
        backup("legacy-backups", `legacy-v${from}`)
      }
      dropAllUserSchemaObjects(sqlite)
      sqlite.exec(input.currentDDL)
      if (input.applicationId !== undefined) sqlite.exec(`PRAGMA application_id = ${input.applicationId}`)
      sqlite.exec(`PRAGMA user_version = ${version}`)
      action = "rebuilt"
      from = 0
    } else {
      if (input.applicationId !== undefined && appId !== input.applicationId && !(fresh && appId === 0)) {
        throw new SchemaMigrationError(
          "SCHEMA_BASELINE_REQUIRED",
          `Database application_id ${appId} does not match the current schema epoch (${input.applicationId}).`,
        )
      }
      if (from < 0) required(`Database version ${from} is invalid; its metadata requires recovery.`)
      if (from > version) {
        throw new SchemaMigrationError(
          "SCHEMA_VERSION_AHEAD",
          `Database version ${from} requires a newer application (this build supports ${version}).`,
        )
      }
      if (!fresh && from === 0) {
        throw new SchemaMigrationError(
          "SCHEMA_BASELINE_REQUIRED",
          "This unversioned database predates the supported migration baseline. Establish the current baseline through explicitly authorized database maintenance.",
        )
      }
      if (fresh) {
        sqlite.exec(input.currentDDL)
        if (input.applicationId !== undefined) sqlite.exec(`PRAGMA application_id = ${input.applicationId}`)
        sqlite.exec(`PRAGMA user_version = ${version}`)
        action = "initialized"
      } else if (from < version) {
        if (!guarded && !privateMemory)
          required(
            "The database became an older version during admission. Reopen it to acquire the migration file lock before upgrading.",
          )
        if (!privateMemory) {
          backup("migration-backups", `v${from}-to-v${version}`)
        }
        predecessorRepairs = reconcilePredecessor(sqlite, migrations, from)
        for (const migration of migrations) {
          if (migration.version <= from) continue
          reportSchemaProgress(input.onProgress, { stage: "migrating", from, to: version, current: migration.version })
          for (const repair of migrations) {
            if (repair.version <= from || repair.prepare?.beforeVersion !== migration.version) continue
            const prepared: unknown = repair.prepare.run(sqlite, { databasePath: input.databasePath })
            if (prepared && typeof (prepared as PromiseLike<unknown>).then === "function") {
              throw new Error(
                `Migration ${repair.version} preparation must complete synchronously inside its SQLite transaction.`,
              )
            }
          }
          applyMigration(sqlite, migration, { databasePath: input.databasePath })
          sqlite.exec(`PRAGMA user_version = ${migration.version}`)
        }
        action = "migrated"
      } else {
        action = "validated"
      }
    }

    reportSchemaProgress(input.onProgress, { stage: "reconciling_schema", from, to: version })
    const { rebuilt, reconciled: targetRepairs } = reconcileCurrentSchema(
      sqlite,
      input.currentDDL,
      version,
      input.reconcileDerivedIndexes,
    )
    if (rebuilt.length) rebuiltDerivedIndexes = rebuilt
    const reconciledSchemaObjects = [...new Set([...predecessorRepairs, ...targetRepairs])].sort()
    if (
      action === "migrated" ||
      action === "rebuilt" ||
      reconciledSchemaObjects.length > 0 ||
      (rebuiltDerivedIndexes?.length ?? 0) > 0
    ) {
      reportSchemaProgress(input.onProgress, { stage: "verifying", from, to: version })
    }
    assertForeignKeys(sqlite)
    const validation: unknown = input.validate()
    if (validation && typeof (validation as PromiseLike<unknown>).then === "function") {
      throw new Error("Database migration validation must complete synchronously before commit.")
    }
    sqlite.exec("COMMIT")
    transaction = false
    return {
      action,
      from,
      to: version,
      ...(backupPath ? { backupPath } : {}),
      ...(legacyVersion !== undefined ? { legacyVersion } : {}),
      ...(rebuiltDerivedIndexes ? { rebuiltDerivedIndexes } : {}),
      ...(reconciledSchemaObjects.length ? { reconciledSchemaObjects } : {}),
    }
  } catch (cause) {
    if (!transaction && !backupPath && isSqliteLockContention(cause)) {
      throw cause
    }
    if (transaction) {
      try {
        sqlite.exec("ROLLBACK")
        transaction = false
      } catch (rollback) {
        throw new SchemaMigrationError(
          "SCHEMA_MIGRATION_FAILED",
          "Database migration and transaction rollback failed; retain the database and its backup for recovery.",
          backupPath,
          { cause: new AggregateError([cause, rollback]) },
        )
      }
    }
    if (isSqliteLockContention(cause)) throw cause
    if (cause instanceof SchemaMigrationError) {
      throw new SchemaMigrationError(cause.code, cause.message, backupPath ?? cause.backupPath, { cause })
    }
    // Ordinary current-version data errors retain their public domain contract.
    if (action === "validated" && from === version && !backupPath) throw cause
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_FAILED",
      `Database migration from ${legacyVersion ?? from} to ${version} failed and was rolled back: ${cause instanceof Error ? cause.message : String(cause)}`,
      backupPath,
      { cause },
    )
  }
}

/** Upgrade before exposing the connection to any reader, writer, or recovery entry.
 * A normal WAL attachment keeps the file lock shared with every old reader.
 * Its upgrade to EXCLUSIVE excludes even idle cached old decoders, unlike a
 * writer transaction alone. Restore NORMAL with a finalized main-file access. */
export function migrateSchema(input: MigrationInput): MigrationReceipt {
  const { sqlite } = input
  const version = input.skipRegistryReplay
    ? assertMigrationRegistryMetadata(input.migrations)
    : validateMigrationRegistry(input.migrations, input.currentDDL)
  if (sqlite.inTransaction) throw new Error("Schema migration requires its owned connection outside a transaction.")
  sqlite.exec("PRAGMA main.locking_mode = NORMAL")
  const from = schemaVersion(sqlite)
  const legacy = Boolean(input.rebuildLegacy && isLegacyEpochDatabase(sqlite, input.applicationId))
  const fresh = !legacy && from === 0 && readSchemaObjects(sqlite).length === 0
  const foreignKeys = queryAllFinalized<{ foreign_keys: number }>(sqlite, "PRAGMA foreign_keys")[0].foreign_keys
  let busyTimeout: number | undefined
  let guardAttempted = false
  let primary: { error: unknown } | undefined
  let receipt: MigrationReceipt | undefined
  const cleanupErrors: unknown[] = []
  try {
    const privateMemory = input.databasePath === ":memory:"
    const upgrading = !fresh && !legacy && from < version
    const guardedMutation = !privateMemory && (upgrading || legacy)
    if (guardedMutation) {
      busyTimeout = queryAllFinalized<{ timeout: number }>(sqlite, "PRAGMA busy_timeout")[0].timeout
      if (busyTimeout < MIGRATION_BUSY_TIMEOUT_MS) sqlite.exec(`PRAGMA busy_timeout = ${MIGRATION_BUSY_TIMEOUT_MS}`)
      guardAttempted = true
      sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE")
      // Establish WAL before either mutation creates full-text tables on this connection.
      const journalMode = () =>
        queryAllFinalized<{ journal_mode: string }>(sqlite, "PRAGMA main.journal_mode")[0]?.journal_mode
      if (journalMode() !== "wal") {
        sqlite.exec("PRAGMA main.journal_mode = WAL")
        // The first WAL read must initialize the shared wal-index in NORMAL.
        // Otherwise SQLite pins EXCLUSIVE until the connection leaves WAL.
        // Reacquire the guard before admission, which rereads the version.
        sqlite.exec("PRAGMA main.locking_mode = NORMAL")
        schemaVersion(sqlite)
        sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE")
        const journal = journalMode()
        if (journal !== "wal") {
          required(`Could not establish WAL mode for the database upgrade (journal mode: ${journal ?? "unknown"}).`)
        }
      }
    }
    sqlite.exec("PRAGMA foreign_keys = OFF")
    receipt = migrateSchemaTransaction(input, version, guardAttempted || privateMemory)
  } catch (error) {
    primary = { error }
  }
  if (busyTimeout !== undefined) {
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${busyTimeout}`)
    } catch (error) {
      cleanupErrors.push(error)
    }
  }
  if (guardAttempted) {
    try {
      sqlite.exec("PRAGMA main.locking_mode = NORMAL")
      if (sqlite.inTransaction)
        throw new Error("Migration rollback left an active transaction; its file lock has not been released.")
      const mode = queryAllFinalized<{ locking_mode: string }>(sqlite, "PRAGMA main.locking_mode")[0]?.locking_mode
      if (mode !== "normal") throw new Error(`Migration file lock remains in ${mode ?? "unknown"} mode.`)
      try {
        schemaVersion(sqlite)
      } catch (error) {
        // When another process still holds an exclusive lock after lock contention prevented
        // us from committing, this connection holds no exclusive lock and NORMAL is already set.
        if (!(primary && !receipt && isSqliteLockContention(primary.error) && isSqliteLockContention(error))) {
          throw error
        }
      }
    } catch (error) {
      cleanupErrors.push(error)
    }
  }
  try {
    if (sqlite.inTransaction)
      throw new Error("Migration rollback left an active transaction; foreign-key settings were not restored.")
    sqlite.exec(`PRAGMA foreign_keys = ${foreignKeys ? "ON" : "OFF"}`)
  } catch (error) {
    cleanupErrors.push(error)
  }
  if (cleanupErrors.length) {
    const errors = [...(primary ? [primary.error] : []), ...cleanupErrors]
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_FAILED",
      receipt
        ? `Database version ${receipt.to} committed, but the migration connection could not be safely released. Retain the database and backup for recovery.`
        : "Database migration or connection release failed. Retain the database and backup for recovery.",
      receipt?.backupPath ?? (primary?.error instanceof SchemaMigrationError ? primary.error.backupPath : undefined),
      {
        cause: new AggregateError(
          errors,
          "Migration and original connection settlement errors",
          primary ? { cause: primary.error } : undefined,
        ),
      },
    )
  }
  if (primary) throw primary.error
  if (!receipt) throw new Error("Schema migration completed without its original receipt.")
  return receipt
}
