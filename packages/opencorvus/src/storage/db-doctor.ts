import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import {
  createManagedTemporaryDirectorySync,
  removeManagedDirectoryTreeSync,
} from "@opencorvus-ai/util/runtime-directories"
import { Global } from "../global"
import { Database } from "./db"
import { extractDatabaseFailureDiagnostics, stringField } from "./db-errors"
import { SCHEMA_DDL } from "./ddl"
import { DERIVED_INDEX_DEFINITIONS, inspectDerivedOwnership } from "./derived-index"
import { DATABASE_MIGRATIONS } from "./migrations"
import {
  filterAuthoritativeSchemaShape,
  isReconcilableSchemaObject,
  listSchemaObjectDrifts,
  readSchemaObjects,
  schemaObjectShapeFromObjects,
  type SchemaObject,
} from "./schema-contract"
import {
  assertMigrationRegistryMetadata,
  assertQuickCheck,
  assertForeignKeys,
  DATABASE_APPLICATION_ID,
  schemaApplicationId,
  schemaVersion as readUserVersion,
  type MigrationReceipt,
  type SchemaMigration,
} from "./schema-migration"
import { queryAllFinalized } from "./sqlite-statement"

export type DatabaseDoctorStatus =
  | "missing"
  | "healthy"
  | "upgrade_available"
  | "reconcilable_drift"
  | "legacy_rebuild_available"
  | "version_ahead"
  | "authoritative_drift"
  | "integrity_error"
  | "locked_or_unreadable"

export type DatabaseDoctorReport = {
  path: string
  exists: boolean
  sizeBytes: number
  walSizeBytes: number
  shmSizeBytes: number
  backups: { migration: number; legacy: number; recovery: number; latestMigrationBackup?: string }
  applicationId?: number
  epoch: "ocv2" | "legacy" | "unknown"
  userVersion?: number
  targetVersion: number
  pendingMigrations?: number
  journalMode?: string
  schemaVersion?: number
  authoritativeDrift: string[]
  reconcilableDrift: string[]
  staleDerivedIndexes: string[]
  errorCode?: string
  errorMessage?: string
  status: DatabaseDoctorStatus
  recommendation: { en: string; zh: string }
}

const recommendations: Record<DatabaseDoctorStatus, DatabaseDoctorReport["recommendation"]> = {
  missing: {
    en: "Check the database path. OpenCorvus creates a new database on first use.",
    zh: "请核对数据库路径。首次使用时 OpenCorvus 会创建新数据库。",
  },
  healthy: {
    en: "The schema and search index versions are current. No repair is needed.",
    zh: "数据库结构和搜索索引版本均为最新，无需修复。",
  },
  upgrade_available: {
    en: "Close other OpenCorvus processes and run opencorvus db repair to back up and upgrade the database.",
    zh: "请关闭其他 OpenCorvus 进程，运行 opencorvus db repair 备份并升级数据库。",
  },
  reconcilable_drift: {
    en: "Run opencorvus db repair to restore schema objects and refresh stale search indexes.",
    zh: "运行 opencorvus db repair 修复结构对象并更新过期的搜索索引。",
  },
  legacy_rebuild_available: {
    en: "Check the path before repair. OpenCorvus archives this legacy database in legacy-backups and starts a fresh database. Old rows remain in the archive.",
    zh: "修复前请核对路径。OpenCorvus 会将旧版数据库归档到 legacy-backups 并新建数据库，旧数据仅保留在归档中。",
  },
  version_ahead: {
    en: "Open this database with a newer OpenCorvus version that supports its schema.",
    zh: "请使用支持此数据库版本的新版 OpenCorvus 打开。",
  },
  authoritative_drift: {
    en: "Preserve the database and backups. Check the application version and seek a compatible migration before repair.",
    zh: "请保留原库及备份，核对应用版本，确认有兼容的迁移方案后再修复。",
  },
  integrity_error: {
    en: "Preserve the database and backups. Check the reported integrity errors before attempting recovery.",
    zh: "请保留原库和备份，在恢复之前核查报告的完整性错误。",
  },
  locked_or_unreadable: {
    en: "Close other apps using the database, check file permissions and retry. If the error persists, keep the database files and backups for recovery.",
    zh: "请关闭占用数据库的进程，检查文件权限后重试。若仍失败，请保留全部数据库文件和备份以便恢复。",
  },
}

function inspectBackups(directory: string): DatabaseDoctorReport["backups"] {
  const backups: DatabaseDoctorReport["backups"] = { migration: 0, legacy: 0, recovery: 0 }
  let latest = -Infinity
  for (const kind of ["migration", "legacy", "recovery"] as const) {
    const folder = path.join(directory, `${kind}-backups`)
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (kind === "recovery" && entry.isDirectory()) {
        backups.recovery++
      } else if (entry.isFile() && entry.name.endsWith(".sqlite")) {
        const file = path.join(folder, entry.name)
        const stat = fs.statSync(file, { throwIfNoEntry: false })
        if (!stat) continue
        backups[kind]++
        if (kind === "migration" && stat.mtimeMs > latest) {
          latest = stat.mtimeMs
          backups.latestMigrationBackup = file
        }
      }
    }
  }
  return backups
}

function walHeader(file: string) {
  const fd = fs.openSync(file, "r")
  try {
    // SQLite file format write/read versions at offsets 18 and 19.
    const header = Buffer.alloc(2)
    fs.readSync(fd, header, 0, 2, 18)
    return header.includes(2)
  } finally {
    fs.closeSync(fd)
  }
}

// A WAL can be recycled in place with the same file size and modification
// timestamp. Compare bytes in bounded blocks as well as file identities.
function matchesSnapshot(source: string, copy: string) {
  const a = fs.openSync(source, "r")
  try {
    const b = fs.openSync(copy, "r")
    try {
      const left = Buffer.allocUnsafe(256 * 1024)
      const right = Buffer.allocUnsafe(left.length)
      for (;;) {
        const n = fs.readSync(a, left)
        if (fs.readSync(b, right) !== n || !left.subarray(0, n).equals(right.subarray(0, n))) return false
        if (!n) return true
      }
    } finally {
      fs.closeSync(b)
    }
  } finally {
    fs.closeSync(a)
  }
}

function inspectReadOnly<T>(file: string, main: fs.Stats, wal: fs.Stats | undefined, read: (db: SQLite) => T): T {
  function inspect(databasePath: string) {
    const sqlite = new SQLite(databasePath, { readonly: true })
    try {
      // A rollback database can switch to WAL between the header read and
      // the first SQLite read. Forbid shared-memory attachment in that race.
      if (databasePath === file) sqlite.exec("PRAGMA main.locking_mode = EXCLUSIVE")
      sqlite.exec("BEGIN")
      return read(sqlite)
    } finally {
      sqlite.close(true)
    }
  }

  // Even SQLITE_OPEN_READONLY can create a WAL or write reader marks to
  // shared memory. Let SQLite build its own wal-index in a private directory,
  // including committed frames, without attaching to the source sidecars.
  if (!wal && !walHeader(file)) return inspect(file)
  const directory = createManagedTemporaryDirectorySync(Global.Path.temporary, "db-doctor-")
  try {
    const snapshot = path.join(directory, "snapshot.db")
    fs.copyFileSync(file, snapshot, fs.constants.COPYFILE_FICLONE)
    if (wal) fs.copyFileSync(`${file}-wal`, `${snapshot}-wal`, fs.constants.COPYFILE_FICLONE)
    const changed = (name: string, before?: fs.Stats) => {
      const after = fs.statSync(name, { throwIfNoEntry: false })
      return before?.ino !== after?.ino || before?.size !== after?.size || before?.mtimeMs !== after?.mtimeMs
    }
    if (
      !matchesSnapshot(file, snapshot) ||
      (wal && !matchesSnapshot(`${file}-wal`, `${snapshot}-wal`)) ||
      changed(file, main) ||
      changed(`${file}-wal`, wal)
    ) {
      throw Object.assign(new Error("Database changed during inspection. Retry when idle."), { code: "EBUSY" })
    }
    return inspect(snapshot)
  } catch (error) {
    if (stringField(error, "code") === "ENOENT")
      throw Object.assign(new Error("Database changed during inspection. Retry when idle.", { cause: error }), {
        code: "EBUSY",
      })
    throw error
  } finally {
    removeManagedDirectoryTreeSync(directory)
  }
}

function inspectCurrentSchema(sqlite: SQLite, actual: SchemaObject[], ddl: string, report: DatabaseDoctorReport) {
  using target = new SQLite(":memory:")
  target.exec(ddl)
  const expected = readSchemaObjects(target)
  const ownership = inspectDerivedOwnership(actual)
  const expectedAuthority = filterAuthoritativeSchemaShape(
    expected.filter((object) => object.type !== "table" || !ownership.absentTables.has(object.name)),
  )
  const actualAuthority = filterAuthoritativeSchemaShape(actual)
  const reconcilable = (objects: SchemaObject[]) =>
    schemaObjectShapeFromObjects(objects.filter(isReconcilableSchemaObject))
  report.authoritativeDrift = listSchemaObjectDrifts(expectedAuthority, actualAuthority)
  report.authoritativeDrift.push(...ownership.conflicts)
  report.reconcilableDrift = listSchemaObjectDrifts(reconcilable(expected), reconcilable(actual))

  // A missing or malformed metadata table is itself authoritative drift.
  const metadata = "table:database_derived_index"
  if (expectedAuthority.has(metadata) && expectedAuthority.get(metadata) === actualAuthority.get(metadata)) {
    const rows = queryAllFinalized<{ name: string; definition_version: string }>(
      sqlite,
      "SELECT name, definition_version FROM database_derived_index",
    )
    const recorded = new Map(rows.map((row) => [row.name, row.definition_version]))
    report.staleDerivedIndexes = DERIVED_INDEX_DEFINITIONS.filter(
      (def) => ownership.missing.has(def.name) || recorded.get(def.name) !== def.definitionVersion,
    ).map((def) => def.name)
  }
  if (report.authoritativeDrift.length) return "authoritative_drift"
  assertQuickCheck(sqlite)
  assertForeignKeys(sqlite)
  if (expectedAuthority.has("table:artifact_space_entry") && !ownership.missing.has("artifact_space_fts")) {
    // Probe both directions with rowid lookups. Stop at the first mismatched
    // identity per class, including equal-size indexes with the wrong rows.
    const problems = queryAllFinalized<{ problem: string }>(sqlite, `
      SELECT 'artifact_space_entry missing or mismatched search identity' problem WHERE EXISTS (
        SELECT 1 FROM artifact_space_entry e LEFT JOIN artifact_space_fts f ON f.rowid=e.rowid
        WHERE f.entry_id IS NOT e.id OR f.project_id IS NOT e.project_id LIMIT 1)
      UNION ALL SELECT 'artifact_space_fts extra search identity' WHERE EXISTS (
        SELECT 1 FROM artifact_space_fts f LEFT JOIN artifact_space_entry e ON e.rowid=f.rowid
        WHERE e.id IS NULL LIMIT 1)
      UNION ALL SELECT 'artifact_space_pin orphaned identity' WHERE EXISTS (
        SELECT 1 FROM artifact_space_pin p LEFT JOIN artifact_space_entry e ON e.id=p.entry_id
        WHERE e.project_id IS NOT p.project_id LIMIT 1)`)
    report.reconcilableDrift.push(...problems.map(row => row.problem))
    if (problems.length && !report.staleDerivedIndexes.includes("artifact_space_fts")) {
      report.staleDerivedIndexes.push("artifact_space_fts")
    }
  }
  if (report.reconcilableDrift.length || report.staleDerivedIndexes.length) return "reconcilable_drift"
  return "healthy"
}

export function inspectDatabaseHealth(
  options: {
    databasePath?: string
    migrations?: readonly SchemaMigration[]
    currentDDL?: string
    applicationId?: number
  } = {},
): DatabaseDoctorReport {
  const file = options.databasePath ?? Database.Path()
  const targetAppId = options.applicationId ?? DATABASE_APPLICATION_ID
  const targetVersion = assertMigrationRegistryMetadata(options.migrations ?? DATABASE_MIGRATIONS)
  const report: DatabaseDoctorReport = {
    path: file,
    exists: false,
    sizeBytes: 0,
    walSizeBytes: 0,
    shmSizeBytes: 0,
    backups: { migration: 0, legacy: 0, recovery: 0 },
    epoch: "unknown",
    targetVersion,
    authoritativeDrift: [],
    reconcilableDrift: [],
    staleDerivedIndexes: [],
    status: "missing",
    recommendation: { ...recommendations.missing },
  }
  try {
    const main = fs.statSync(file, { throwIfNoEntry: false })
    report.exists = !!main
    report.sizeBytes = main?.size ?? 0
    const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false })
    report.walSizeBytes = wal?.size ?? 0
    report.shmSizeBytes = fs.statSync(`${file}-shm`, { throwIfNoEntry: false })?.size ?? 0
    report.backups = inspectBackups(path.dirname(file))
    if (!main) return report

    report.status = inspectReadOnly(file, main, wal, (sqlite): DatabaseDoctorStatus => {
      const appId = schemaApplicationId(sqlite)
      const version = readUserVersion(sqlite)
      report.applicationId = appId
      report.userVersion = version
      report.journalMode = queryAllFinalized<{ journal_mode: string }>(sqlite, "PRAGMA journal_mode")[0].journal_mode
      report.schemaVersion = queryAllFinalized<{ schema_version: number }>(
        sqlite,
        "PRAGMA schema_version",
      )[0].schema_version
      const actual = readSchemaObjects(sqlite)
      const populated = version > 0 || actual.length > 0
      report.epoch = appId === targetAppId ? "ocv2" : appId === 0 && populated ? "legacy" : "unknown"
      if (report.epoch === "legacy") return "legacy_rebuild_available"
      if (appId !== targetAppId && appId !== 0) {
        report.errorCode = "SCHEMA_BASELINE_REQUIRED"
        report.errorMessage = `Unknown database application_id ${appId}`
        return "authoritative_drift"
      }
      if (version > targetVersion) return "version_ahead"
      if (version === 0 && actual.length) return "authoritative_drift"
      report.pendingMigrations = targetVersion - version
      if (version < targetVersion) return "upgrade_available"
      return inspectCurrentSchema(sqlite, actual, options.currentDDL ?? SCHEMA_DDL, report)
    })
  } catch (error) {
    report.errorCode = extractDatabaseFailureDiagnostics(error).errorCode ?? stringField(error, "code")
    report.status =
      report.errorCode === "DATA_INTEGRITY_ERROR" || report.errorCode?.startsWith("SQLITE_CORRUPT")
        ? "integrity_error"
        : "locked_or_unreadable"
    report.errorMessage = error instanceof Error ? error.message : String(error)
  }
  report.recommendation = { ...recommendations[report.status] }
  return report
}

export type DatabaseRepairReceipt = {
  path: string
  receipt: MigrationReceipt
  rebuiltDerivedIndexes?: string[]
}

export function repairDatabase(options?: { rebuildFts?: boolean }): DatabaseRepairReceipt {
  const rebuildFts = options?.rebuildFts || inspectDatabaseHealth().staleDerivedIndexes.includes("artifact_space_fts")
  Database.prepareClient(undefined, { rebuildFts })
  const receipt = Database.lastSchemaReceipt()
  if (!receipt) throw new Error("Database opened without a schema receipt.")
  const rebuiltDerivedIndexes = rebuildFts ? receipt.rebuiltDerivedIndexes : undefined
  return { path: Database.Path(), receipt, ...(rebuiltDerivedIndexes ? { rebuiltDerivedIndexes } : {}) }
}
