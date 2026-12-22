import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { queryAllFinalized } from "./sqlite-statement"
import { findSchemaObjectDrift, readSchemaObjects, readSchemaObjectShape } from "./schema-contract"

/**
 * SQLite header application_id ("OCV2" = 0x4F435632 = 1329813042) separating
 * the clean OCV2 baseline epoch from pre-rebuild legacy databases (application_id = 0).
 */
export const DATABASE_APPLICATION_ID = 0x4f435632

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

export class SchemaMigrationError extends Error {
  override readonly name = "SchemaMigrationError"
  constructor(
    readonly code:
      | "SCHEMA_VERSION_AHEAD"
      | "SCHEMA_BASELINE_REQUIRED"
      | "SCHEMA_MIGRATION_REQUIRED"
      | "SCHEMA_MIGRATION_FAILED",
    message: string,
    readonly backupPath?: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

type Column = { name: string; type: string; hidden: number }
type Table = { name: string; type: "table" | "virtual" | "shadow" | "view"; wr: number }

const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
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
function synchronizeTables(sqlite: SQLite, target: SQLite): void {
  const before = tables(sqlite)
  const after = tables(target)
  const expected = readSchemaObjects(target)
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
  if (migration.ddl !== undefined) {
    const target = new SQLite(":memory:")
    try {
      target.exec(migration.ddl)
      // The transaction's writer lock excludes other writes throughout the complete upgrade.
      for (const object of readSchemaObjects(sqlite)) {
        if (object.type === "trigger" || object.type === "view" || object.type === "index") {
          sqlite.exec(`DROP ${object.type.toUpperCase()} IF EXISTS ${quote(object.name)}`)
        }
      }
      if (migration.sql) sqlite.exec(migration.sql)
      const result: unknown = migration.migrate?.(sqlite, context)
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        throw new Error(`Migration ${migration.version} must complete synchronously inside its SQLite transaction.`)
      }
      synchronizeTables(sqlite, target)
      for (const object of readSchemaObjects(target)) {
        if (object.type !== "table" && object.sql) sqlite.exec(object.sql)
      }
      const drift = findSchemaObjectDrift(readSchemaObjectShape(target), readSchemaObjectShape(sqlite))
      if (drift) required(`Migration ${migration.version} did not reach its declared target: ${drift}`)
    } finally {
      target.close(true)
    }
    return
  }

  if (migration.sql) sqlite.exec(migration.sql)
  const result: unknown = migration.migrate?.(sqlite, context)
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    throw new Error(`Migration ${migration.version} must complete synchronously inside its SQLite transaction.`)
  }
}

function dropAllUserSchemaObjects(sqlite: SQLite): void {
  for (const object of readSchemaObjects(sqlite)) {
    if (object.type === "trigger") sqlite.exec(`DROP TRIGGER IF EXISTS ${quote(object.name)}`)
  }
  for (const object of readSchemaObjects(sqlite)) {
    if (object.type === "view") sqlite.exec(`DROP VIEW IF EXISTS ${quote(object.name)}`)
  }
  for (const object of readSchemaObjects(sqlite)) {
    if (object.type === "index") sqlite.exec(`DROP INDEX IF EXISTS ${quote(object.name)}`)
  }
  // Drop virtual tables (e.g., FTS5) first so SQLite cleans up their shadow tables automatically.
  for (const table of tables(sqlite).values()) {
    if (table.type === "virtual") sqlite.exec(`DROP TABLE IF EXISTS ${quote(table.name)}`)
  }
  for (const table of tables(sqlite).values()) {
    if (table.type === "table") sqlite.exec(`DROP TABLE IF EXISTS ${quote(table.name)}`)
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
  const name = `${path.basename(databasePath)}.${tag}.${Date.now()}.${randomUUID()}.sqlite`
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
    fs.renameSync(pending, destination)
    return destination
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
    fs.rmSync(staging, { recursive: true, force: true })
  }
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

/** Check that replaying baseline v1 + all incremental revisions matches currentDDL with zero drift. */
export function validateMigrationRegistry(migrations: readonly SchemaMigration[], currentDDL: string): number {
  if (migrations.length === 0 || migrations.some((step, index) => step.version !== index + 1)) {
    throw new Error("Database migrations must declare a contiguous sequence beginning at version 1.")
  }
  const baseline = migrations[0]!
  if (!baseline.ddl) {
    throw new Error("Database migration version 1 must declare the baseline ddl.")
  }
  const version = migrations.at(-1)!.version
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
  const expected = new SQLite(":memory:")
  const replayed = new SQLite(":memory:")
  try {
    expected.exec(currentDDL)
    let anchorIndex = migrations.length - 1
    while (anchorIndex > 0 && migrations[anchorIndex]!.ddl === undefined) {
      anchorIndex -= 1
    }
    const anchor = migrations[anchorIndex]!
    replayed.exec("PRAGMA foreign_keys = OFF")
    replayed.exec(anchor.ddl!)
    replayed.exec(`PRAGMA user_version = ${anchor.version}`)
    for (const step of migrations.slice(anchorIndex + 1)) {
      if (step.sql) replayed.exec(step.sql)
      replayed.exec(`PRAGMA user_version = ${step.version}`)
    }
    const drift = findSchemaObjectDrift(readSchemaObjectShape(expected), readSchemaObjectShape(replayed))
    if (drift) required(`The application schema requires a new versioned migration: ${drift}`)
  } finally {
    expected.close(true)
    replayed.close(true)
  }
  return version
}

type MigrationInput = {
  sqlite: SQLite
  databasePath: string
  migrations: readonly SchemaMigration[]
  currentDDL: string
  /** When set, stamps SQLite header PRAGMA application_id to distinguish clean OCV2 databases from legacy files. */
  applicationId?: number
  /** When true (and applicationId is set), archives pre-epoch legacy databases and rebuilds cleanly in-place. */
  rebuildLegacy?: boolean
  /** Optional transactional hook to reconcile declarative derived indexes (e.g., FTS5) before drift validation. */
  reconcileDerivedIndexes?: (sqlite: SQLite) => { rebuilt: string[] }
  validate: () => void
}

export type MigrationAction = "initialized" | "validated" | "migrated" | "rebuilt"

export type MigrationReceipt = {
  action: MigrationAction
  from: number
  to: number
  backupPath?: string
  legacyVersion?: number
  rebuiltDerivedIndexes?: string[]
}

function migrateSchemaTransaction(input: MigrationInput, version: number, guarded: boolean): MigrationReceipt {
  const { sqlite, migrations } = input
  let transaction = false
  let backupPath: string | undefined
  let from = schemaVersion(sqlite)
  let action: MigrationAction = "validated"
  let legacyVersion: number | undefined
  let rebuiltDerivedIndexes: string[] | undefined
  const privateMemory = input.databasePath === ":memory:"
  function backup(directory: "migration-backups" | "legacy-backups", tag: string) {
    // Exclusive locking mode retains the physical file lock between these
    // transactions. VACUUM INTO requires no open transaction. No source
    // mutations have occurred and the entire migration chain still commits once.
    if (!guarded || privateMemory) throw new Error("A file backup requires exclusive migration ownership")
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
    const fresh = !legacy && readSchemaObjects(sqlite).length === 0 && from === 0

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
      if (input.applicationId !== undefined && !fresh && appId !== input.applicationId) {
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
        for (const migration of migrations) {
          if (migration.version <= from) continue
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

    if (input.reconcileDerivedIndexes) {
      const reconciled = input.reconcileDerivedIndexes(sqlite)
      if (reconciled.rebuilt.length > 0) {
        rebuiltDerivedIndexes = reconciled.rebuilt
      }
    }

    const target = new SQLite(":memory:")
    try {
      target.exec(input.currentDDL)
      const drift = findSchemaObjectDrift(readSchemaObjectShape(target), readSchemaObjectShape(sqlite))
      if (drift)
        required(
          `Database version ${version} differs from its declared schema: ${drift}. A versioned migration is required.`,
        )
    } finally {
      target.close(true)
    }
    const violations = queryAllFinalized<{ table: string; rowid: number | null; parent: string; fkid: number }>(
      sqlite,
      "PRAGMA foreign_key_check",
    )
    if (violations.length) throw new Error(`Foreign-key integrity failed: ${JSON.stringify(violations.slice(0, 8))}`)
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
    }
  } catch (cause) {
    if (
      !transaction &&
      !backupPath &&
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      String(cause.code).startsWith("SQLITE_BUSY")
    ) {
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
    if (
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      /^(SQLITE_BUSY|SQLITE_LOCKED)(_|$)/.test(String(cause.code))
    )
      throw cause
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
  const version = validateMigrationRegistry(input.migrations, input.currentDDL)
  if (sqlite.inTransaction) throw new Error("Schema migration requires its owned connection outside a transaction.")
  sqlite.exec("PRAGMA main.locking_mode = NORMAL")
  const from = schemaVersion(sqlite)
  const legacy = Boolean(input.rebuildLegacy && isLegacyEpochDatabase(sqlite, input.applicationId))
  const fresh = !legacy && from === 0 && readSchemaObjects(sqlite).length === 0
  const foreignKeys = queryAllFinalized<{ foreign_keys: number }>(sqlite, "PRAGMA foreign_keys")[0].foreign_keys
  let guardAttempted = false
  let primary: { error: unknown } | undefined
  let receipt: MigrationReceipt | undefined
  const cleanupErrors: unknown[] = []
  try {
    const privateMemory = input.databasePath === ":memory:"
    if (!privateMemory && legacy) {
      guardAttempted = true
      sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE")
    } else if (!fresh && !legacy && from < version && !privateMemory) {
      const journal = queryAllFinalized<{ journal_mode: string }>(sqlite, "PRAGMA main.journal_mode")[0]?.journal_mode
      if (journal !== "wal")
        required(
          `Upgrading an existing database requires WAL file locking (current journal mode: ${journal ?? "unknown"}). Close every older application and establish WAL through authorized database maintenance before reopening.`,
        )
      guardAttempted = true
      sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE")
    }
    sqlite.exec("PRAGMA foreign_keys = OFF")
    receipt = migrateSchemaTransaction(input, version, guardAttempted || privateMemory)
  } catch (error) {
    primary = { error }
  }
  if (guardAttempted) {
    try {
      sqlite.exec("PRAGMA main.locking_mode = NORMAL")
      if (sqlite.inTransaction)
        throw new Error("Migration rollback left an active transaction; its file lock has not been released.")
      schemaVersion(sqlite)
      const mode = queryAllFinalized<{ locking_mode: string }>(sqlite, "PRAGMA main.locking_mode")[0]?.locking_mode
      if (mode !== "normal") throw new Error(`Migration file lock remains in ${mode ?? "unknown"} mode.`)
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
