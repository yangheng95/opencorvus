import * as lifecycle from "./db-lifecycle"
import {
  ctx,
  assertDatabaseAccess,
  runSharedLifecycle,
  runSynchronousLifecycle,
  drainEffects,
  provideDatabaseContext,
  assertSynchronousResult,
} from "./db-lifecycle"
import { queryAllFinalized } from "./sqlite-statement"
import { startCheckpoint } from "./checkpoint-worker"
import {
  RuntimeExecutionAdmissionClosedError,
  RuntimeExecutionSettlement,
  type RuntimeExecutionReservation,
} from "../runtime/execution-settlement"
import { Database as BunDatabase } from "bun:sqlite"
import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Global } from "../global"
import path from "path"
import * as fsSync from "fs"
import * as fsPromises from "fs/promises"
import { randomUUID } from "crypto"
import { ApplicationSchema, DatabaseAuthorityTable } from "./schema"
import { SCHEMA_DDL } from "./ddl"
import {
  DATABASE_APPLICATION_ID,
  migrateSchema,
  reconcileCurrentSchema,
  assertForeignKeys,
  assertQuickCheck,
  schemaVersion,
  schemaApplicationId,
  reportSchemaProgress,
  SchemaMigrationError,
  type MigrationReceipt,
  type SchemaMigrationProgress,
} from "./schema-migration"
import { DATABASE_MIGRATIONS } from "./migrations"
import { DERIVED_INDEX_DEFINITIONS, reconcileDerivedIndexesInTransaction } from "./derived-index"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  type DatabaseUnavailableErrorData,
  log,
  DatabaseUnavailableError,
  stringField,
  errorGraph,
  unavailableDataFromSqlite,
  sqliteUnavailableSource,
  DatabaseResetTargetRemovalError,
} from "./db-errors"
import { isCheckpointBlocked, checkpointSqlite, configureSqlite } from "./db-pragmas"
import { assertCurrentDataIntegrity } from "./db-integrity"
export { NotFoundError } from "./db-errors"
export { isSqliteUniqueConstraintError } from "./db-errors"
export { isSqliteIdentityConstraintError } from "./db-errors"
export type { DatabaseUnavailableErrorData } from "./db-errors"
export { DatabaseUnavailableError } from "./db-errors"
export { DatabaseResetTargetRemovalError } from "./db-errors"
export { DatabaseEffectAdmissionClosedError } from "./db-errors"
import * as DbTypes from "./db-types"

export * from "drizzle-orm"
export namespace Database {
  export type Transaction = DbTypes.Transaction
  export type TxOrDb = DbTypes.TxOrDb

  export import runLifecycleActivity = lifecycle.runLifecycleActivity
  export import runOutsideContext = lifecycle.runOutsideContext
  export import effect = lifecycle.effect
  export import EffectSettlementInactivityError = lifecycle.EffectSettlementInactivityError
  export import awaitEffectIdle = lifecycle.awaitEffectIdle
  export import acquireEffectSettlementGate = lifecycle.acquireEffectSettlementGate
  export import hasActiveContext = lifecycle.hasActiveContext
  export import hasActiveTransaction = lifecycle.hasActiveTransaction

  const RESET_EFFECT_INACTIVITY_TIMEOUT_MS = 60_000
  const CHECKPOINT_INTERVAL_MS = 1_000

  // SQLite state is process-wide and single-source: `<Global.Path.data>/opencorvus.db`.
  // Project-scoped routing (`Instance.directory`) selects which project rows
  // a request operates on; it does NOT select a different SQLite file.
  //
  // Path() stays a function — not a const — so OPENCORVUS_HOME resolves
  // lazily on first DB open, after benchmarks / portable launchers have set
  // their env.
  export function Path() {
    return path.join(Global.Path.data, "opencorvus.db")
  }

  const state = {
    sqlite: undefined as BunDatabase | undefined,
    guard: undefined as BunDatabase | undefined,
    unavailable: undefined as DatabaseUnavailableErrorData | undefined,
    lastSchemaReceipt: undefined as MigrationReceipt | undefined,
    connectionEpoch: 0,
    retentionAfter: 0,
    nextRetention: 0,
    checkpointTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    checkpointJob: undefined as ReturnType<typeof startCheckpoint> | undefined,
    checkpointAdmission: undefined as RuntimeExecutionReservation | undefined,
  }

  function stopCheckpoint() {
    clearTimeout(state.checkpointTimer)
    state.checkpointTimer = undefined
    state.checkpointAdmission?.settle()
    state.checkpointAdmission = undefined
  }

  RuntimeExecutionSettlement.onAdmissionReopened("database_checkpoint", () => {
    if (state.sqlite) scheduleCheckpoint(state.sqlite)
  })

  function scheduleCheckpoint(sqlite: BunDatabase) {
    if (state.sqlite !== sqlite || state.unavailable || state.checkpointTimer || state.checkpointJob) return
    let admission: RuntimeExecutionReservation
    try {
      admission = RuntimeExecutionSettlement.reserve(
        "database_checkpoint",
        `database-checkpoint:${state.connectionEpoch}`,
      )
    } catch (error) {
      if (error instanceof RuntimeExecutionAdmissionClosedError) return
      throw error
    }
    state.checkpointAdmission = admission
    admission.onCancel(() => {
      if (state.checkpointAdmission === admission) stopCheckpoint()
      // An already-running SQLite operation owns its real thread exit. A
      // shutdown cancellation cannot interrupt it midway through file writes.
    })
    state.checkpointTimer = runOutsideContext(() =>
      setTimeout(() => {
        state.checkpointTimer = undefined
        state.checkpointAdmission = undefined
        admission.settleWith(
          (async () => {
            if (state.sqlite !== sqlite || state.unavailable) return
            let job: ReturnType<typeof startCheckpoint> | undefined
            try {
              // Admission may reopen under another async runtime root. This
              // timer belongs to the physical connection that scheduled it.
              job = startCheckpoint(
                sqlite.filename,
                Date.now() >= state.nextRetention ? state.retentionAfter : undefined,
              )
              state.checkpointJob = job
              const result = await job.exited
              if (state.sqlite !== sqlite || state.checkpointJob !== job) return
              state.checkpointJob = undefined
              if (result.maintenance) {
                state.retentionAfter = result.maintenance.after
                state.nextRetention = state.retentionAfter || result.maintenance.free ? 0 : Date.now() + 60_000
              }
              log.debug("checkpoint", {
                source: "periodic",
                mode: "PASSIVE",
                busy: result.busy,
                logFrames: result.log,
                checkpointedFrames: result.checkpointed,
                duration: result.duration,
              })
            } catch (error) {
              if (state.sqlite !== sqlite || (job && state.checkpointJob !== job)) return
              if (job) {
                try {
                  job.release()
                  state.checkpointJob = undefined
                } catch (releaseError) {
                  error = new AggregateError([error, releaseError], "SQLite checkpoint and resource release failed", {
                    cause: error,
                  })
                }
              }
              const blocked = !state.checkpointJob && isCheckpointBlocked(error)
              if (blocked) {
                log.debug("checkpoint blocked", { error: error instanceof Error ? error.message : String(error) })
              } else {
                const failure = isUnavailableError(error)
                  ? error
                  : new DatabaseUnavailableError(
                      {
                        path: sqlite.filename,
                        operation: "Database.checkpoint",
                        code: "SQLITE_CHECKPOINT_FAILED",
                        message: `SQLite checkpoint failed: ${error instanceof Error ? error.message : String(error)}`,
                      },
                      { cause: error },
                    )
                const normalized = normalizeError(failure, "Database.checkpoint")
                log.error("checkpoint failed", {
                  error: normalized instanceof Error ? normalized.message : String(normalized),
                })
                return
              }
            }
            // Measure the interval from completion, so slow I/O cannot create a
            // catch-up loop. New writes never postpone the next scheduled attempt.
            scheduleCheckpoint(sqlite)
          })(),
        )
      }, CHECKPOINT_INTERVAL_MS).unref(),
    )
  }

  function releaseCheckpoint() {
    const job = state.checkpointJob
    if (!job) return
    const error = job.release()
    state.checkpointJob = undefined
    // A later strict close or maintenance operation can fail while this main
    // connection remains valid. Preserve its cadence until retirement succeeds.
    if (state.sqlite) scheduleCheckpoint(state.sqlite)
    if (error && !isCheckpointBlocked(error)) {
      throw isUnavailableError(error)
        ? error
        : new DatabaseUnavailableError(
            {
              path: state.sqlite?.filename ?? Path(),
              operation: "Database.checkpoint",
              code: stringField(error, "code") ?? "SQLITE_CHECKPOINT_FAILED",
              message: `SQLite checkpoint failed: ${error.message}`,
            },
            { cause: error },
          )
    }
  }

  function unavailableError() {
    return state.unavailable ? new DatabaseUnavailableError(state.unavailable) : undefined
  }

  function releaseOwnedSqlite(input: {
    clearUnavailable: boolean
    checkpoint: boolean
    closeMode: "graceful" | "strict"
  }) {
    releaseCheckpoint()
    const sqlite = state.sqlite
    if (!sqlite) {
      stopCheckpoint()
      state.guard?.close(true)
      state.guard = undefined
      if (input.clearUnavailable) {
        state.unavailable = undefined
        state.lastSchemaReceipt = undefined
      }
      client.reset()
      return
    }

    if (input.checkpoint && state.unavailable === undefined) checkpointSqlite(sqlite, "TRUNCATE", "close")
    sqlite.close(input.closeMode === "strict")

    stopCheckpoint()
    state.sqlite = undefined
    state.guard?.close(true)
    state.guard = undefined
    if (input.clearUnavailable) {
      state.unavailable = undefined
      state.lastSchemaReceipt = undefined
    }
    client.reset()
  }

  function openOwnedSqlite(dbPath: string) {
    state.guard = lifecycle.acquireDatabaseGuard(dbPath, !!maintenance)
    lifecycle.assertArchiveComplete(dbPath)
    const sqlite = new BunDatabase(dbPath, { create: true })
    state.sqlite = sqlite
    state.connectionEpoch += 1
    // Install the connection's busy handler before even inspecting schema.
    // Independent OpenCorvus processes can open the same database while
    // another opener is confirming WAL, auto-vacuum, or schema state.
    sqlite.run("PRAGMA busy_timeout = 5000")
    return sqlite
  }

  function recordUnavailable(error: unknown, operation: string) {
    for (const candidate of errorGraph(error)) {
      if (!DatabaseUnavailableError.isInstance(candidate)) continue
      if (!state.unavailable) state.unavailable = candidate.data
      stopCheckpoint()
      client.reset()
      return new DatabaseUnavailableError(state.unavailable, { cause: error })
    }
    const data = unavailableDataFromSqlite(error, operation, state.sqlite?.filename ?? Path())
    if (!data) return undefined
    if (!state.unavailable) state.unavailable = data
    stopCheckpoint()
    client.reset()
    return new DatabaseUnavailableError(state.unavailable, error instanceof Error ? { cause: error } : undefined)
  }

  function throwOwnedInitializationFailure(error: unknown, operation: string): never {
    const normalized = recordUnavailable(error, operation) ?? error
    try {
      releaseOwnedSqlite({ clearUnavailable: false, checkpoint: false, closeMode: "strict" })
    } catch (closeError) {
      const cleanupFailure = recordUnavailable(closeError, `${operation}.cleanup`) ?? closeError
      throw new AggregateError(
        [normalized, cleanupFailure],
        `${operation} initialization and SQLite close both failed`,
        {
          cause: normalized,
        },
      )
    }
    throw normalized
  }

  export function normalizeError(error: unknown, operation: string): unknown {
    const unavailable = recordUnavailable(error, operation)
    if (!unavailable) return error
    try {
      releaseOwnedSqlite({ clearUnavailable: false, checkpoint: false, closeMode: "strict" })
      return unavailable
    } catch (closeError) {
      const cleanupFailure = recordUnavailable(closeError, `${operation}.cleanup`) ?? closeError
      return new AggregateError(
        [unavailable, cleanupFailure],
        `OpenCorvus database became unavailable during ${operation} and its SQLite connection could not be closed`,
        { cause: unavailable },
      )
    }
  }

  export function isUnavailableError(error: unknown): boolean {
    return errorGraph(error).some(
      (candidate) => DatabaseUnavailableError.isInstance(candidate) || sqliteUnavailableSource(candidate) !== undefined,
    )
  }

  export function unavailable() {
    return state.unavailable ? { ...state.unavailable } : undefined
  }

  export function lastSchemaReceipt(): MigrationReceipt | undefined {
    return state.lastSchemaReceipt ? { ...state.lastSchemaReceipt } : undefined
  }

  function throwIfUnavailable(): void {
    const error = unavailableError()
    if (error) throw error
  }

  function throwNormalized(error: unknown, operation: string): never {
    throw normalizeError(error, operation)
  }

  function hardenDatabaseFileModes(dbPath: string) {
    if (process.platform === "win32") return
    for (const target of databaseFileTargets(dbPath)) {
      try {
        fsSync.chmodSync(target.path, 0o600)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error
      }
    }
  }

  let maintenance: { rebuildFts?: boolean; rebuildDerivedIndexes?: readonly string[] } | undefined
  let schemaProgress: ((progress: SchemaMigrationProgress) => void) | undefined

  /** Observe only the synchronous open, without retaining a launch on the cached client. */
  export function prepareClient(
    onProgress?: (progress: SchemaMigrationProgress) => void,
    repair?: { rebuildFts?: boolean; rebuildDerivedIndexes?: readonly string[] },
  ) {
    if (repair && state.sqlite) close()
    const previousMaintenance = maintenance
    maintenance = repair
    const previous = schemaProgress
    schemaProgress = onProgress
    try {
      return Client()
    } finally {
      maintenance = previousMaintenance
      schemaProgress = previous
    }
  }

  const client = lazy(() => {
    throwIfUnavailable()
    if (state.sqlite) {
      throw new Error("Database.Client cannot replace the SQLite connection retained after an incomplete close")
    }
    const dbPath = Path()
    reportSchemaProgress(schemaProgress, { stage: "opening_db" })
    log.info("opening database", { path: dbPath })
    // Ensure data dir exists — benchmarks create OPENCORVUS_HOME at runtime,
    // so the data subdirectory may not have been created by global/index.ts
    // module-load ensureDirectory calls.
    const dbDir = path.dirname(dbPath)
    fsSync.mkdirSync(dbDir, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") fsSync.chmodSync(dbDir, 0o700)

    try {
      lifecycle.assertArchiveComplete(dbPath)
      const existed = fsSync.existsSync(dbPath)
      const sqlite = openOwnedSqlite(dbPath)
      state.retentionAfter = 0
      state.nextRetention = 0
      if (!existed) configureSqlite(sqlite)
      const integrityDB = drizzle({ client: sqlite, schema: ApplicationSchema })
      let migration
      try {
        migration = migrateSchema({
          sqlite,
          databasePath: dbPath,
          onProgress: schemaProgress,
          migrations: DATABASE_MIGRATIONS,
          currentDDL: SCHEMA_DDL,
          skipRegistryReplay: true,
          applicationId: DATABASE_APPLICATION_ID,
          rebuildLegacy: true,
          reconcileDerivedIndexes: (txSqlite) => {
            if (maintenance) {
              assertQuickCheck(txSqlite)
              assertForeignKeys(txSqlite)
            }
            return reconcileDerivedIndexesInTransaction(txSqlite, {
              inspect: !!maintenance,
              forceNames: maintenance?.rebuildFts
                ? new Set<string>()
                : maintenance?.rebuildDerivedIndexes?.length
                  ? new Set(maintenance.rebuildDerivedIndexes)
                  : undefined,
            })
          },
          validate: () => {
            if (maintenance) {
              assertQuickCheck(sqlite)
              for (const def of DERIVED_INDEX_DEFINITIONS) {
                const drift = def.inspectConsistency?.(sqlite)
                if (drift?.length) throw new SchemaMigrationError("DATA_INTEGRITY_ERROR", drift.join(", "))
              }
            }
            return provideDatabaseContext(
              { effects: [], tx: integrityDB, closed: false, transactionDepth: 0 },
              "Database.Client.dataIntegrity",
              () => assertCurrentDataIntegrity(sqlite, integrityDB, dbPath),
            )
          },
        })
        state.lastSchemaReceipt = migration
      } catch (cause) {
        if (!(cause instanceof SchemaMigrationError)) throw cause
        const sqliteUnavailable = cause.code === "SCHEMA_MIGRATION_FAILED" ? sqliteUnavailableSource(cause) : undefined
        throw new DatabaseUnavailableError(
          {
            message: cause.message + (cause.backupPath ? ` The pre-upgrade backup is at ${cause.backupPath}.` : ""),
            path: dbPath,
            operation: "Database.Client.schemaMigration",
            code: sqliteUnavailable?.code ?? cause.code,
          },
          { cause },
        )
      }
      if (existed) configureSqlite(sqlite)
      hardenDatabaseFileModes(dbPath)
      log.info("database schema ready", {
        path: dbPath,
        ...migration,
      })

      const db = drizzle({ client: sqlite, schema: ApplicationSchema })

      return db
    } catch (error) {
      throwOwnedInitializationFailure(error, "Database.Client")
    }
  })

  export function Client() {
    assertDatabaseAccess("Database.Client")
    const db = client()
    // A new admitted access after a completed embedded-server handoff resumes
    // this physical connection; an active runtime settlement still rejects it.
    if (state.sqlite) scheduleCheckpoint(state.sqlite)
    return db
  }

  /** Process-local identity of the currently open physical SQLite handle.
   * Closing and reopening invalidates every process-local rowid cursor;
   * schema migration preserves the durable database identity. */
  export function physicalConnectionEpoch(): number {
    if (!state.sqlite) Client()
    return state.connectionEpoch
  }

  /** Execute a read-only raw query and finalize its SQLite statement before
   * the caller can cross a database close, rebuild, or checkpoint boundary. */
  export function allFinalized<TResult>(sql: string): TResult[] {
    assertDatabaseAccess("Database.allFinalized")
    Client()
    const sqlite = state.sqlite
    if (!sqlite) throw new Error("Database.allFinalized requires an open SQLite connection")
    return queryAllFinalized<TResult>(sqlite, sql)
  }

  /**
   * Explicitly rebuild one or all registered derived SQLite indexes (e.g., FTS5
   * full-text search indexes) from authoritative tables inside a write transaction.
   */
  export function rebuildDerivedIndexes(names?: readonly string[]): { rebuilt: string[] } {
    assertDatabaseAccess("Database.rebuildDerivedIndexes")
    Client()
    const sqlite = state.sqlite
    if (!sqlite) throw new Error("Database.rebuildDerivedIndexes requires an open SQLite connection")
    return immediateTransaction(() => {
      const version = schemaVersion(sqlite)
      if (version !== DATABASE_MIGRATIONS.length || schemaApplicationId(sqlite) !== DATABASE_APPLICATION_ID)
        throw new SchemaMigrationError("SCHEMA_MIGRATION_REQUIRED", "Database version changed after opening")
      const { rebuilt } = reconcileCurrentSchema(sqlite, SCHEMA_DDL, version, (connection) =>
        reconcileDerivedIndexesInTransaction(connection, { forceNames: new Set(names) }),
      )
      assertForeignKeys(sqlite)
      return { rebuilt }
    })
  }

  /**
   * Return the durable identity of this logical database instance.
   * The singleton row is created transactionally on first use. Reopening the
   * same database preserves it; resetting or rebuilding the database creates
   * a different identity even when Database.Path() is unchanged.
   */
  export function Identity(): string {
    assertDatabaseAccess("Database.Identity")
    return Client().transaction((db) => {
      db.insert(DatabaseAuthorityTable)
        .values({
          key: "primary",
          instance_id: randomUUID(),
          time_created: Date.now(),
        })
        .onConflictDoNothing({ target: DatabaseAuthorityTable.key })
        .run()
      const row = db
        .select({ instanceID: DatabaseAuthorityTable.instance_id })
        .from(DatabaseAuthorityTable)
        .where(eq(DatabaseAuthorityTable.key, "primary"))
        .get()
      if (!row?.instanceID) throw new Error("Database authority identity was not persisted")
      return row.instanceID
    })
  }

  export function close() {
    return runSynchronousLifecycle("close", () => {
      try {
        // Server shutdown has already fenced and settled every logical database owner.
        // Bun's strict close also rejects completed prepared statements retained by
        // Drizzle query objects, so retire this process connection gracefully. Reset
        // and rebuild keep the strict mode because they reuse or remove the file now.
        releaseOwnedSqlite({ clearUnavailable: true, checkpoint: true, closeMode: "graceful" })
      } catch (error) {
        throw recordUnavailable(error, "Database.close") ?? error
      }
    })
  }

  export function hasOpenConnection() {
    return !!state.sqlite
  }

  export type ResetTarget = { label: string; path: string; ok: true }
  type ResetTargetInput = { label: string; path: string }

  function databaseFileTargets(databasePath = Path()): ResetTargetInput[] {
    const dbPath = databasePath
    return [
      { label: "db", path: dbPath },
      { label: "db-wal", path: `${dbPath}-wal` },
      { label: "db-shm", path: `${dbPath}-shm` },
      { label: "db-journal", path: `${dbPath}-journal` },
    ]
  }

  async function removeTargets(targets: ResetTargetInput[]): Promise<ResetTarget[]> {
    using guard = lifecycle.acquireDatabaseGuard(targets[0]!.path, true)
    const results: ResetTarget[] = []
    for (const target of targets) {
      try {
        await fsPromises.rm(target.path, { recursive: true, force: true })
        results.push({ ...target, ok: true })
      } catch (err) {
        const cause = err instanceof Error ? err : new Error(String(err))
        throw new DatabaseResetTargetRemovalError(
          {
            message:
              `Database reset stopped after removing ${results.length} of ${targets.length} targets: ` +
              `failed to remove ${target.label} at ${target.path}: ${cause.message}`,
            target,
            completed: results.map(({ label, path }) => ({ label, path })),
          },
          { cause },
        )
      }
    }
    return results
  }

  // Overlay DB reset is a file deletion operation for the current runtime
  // SQLite path reported by /global/health. It must not read SQLite state
  // first, because schema drift or a corrupt DB file is the primary reason the
  // user needs this action.
  export function resetFiles(databasePath: string): Promise<ResetTarget[]> {
    const normalizedDatabasePath = databasePath.trim()
    if (!path.isAbsolute(normalizedDatabasePath)) {
      return Promise.reject(new Error(`Database.resetFiles databasePath must be an absolute path: ${databasePath}`))
    }
    const currentDatabasePath = Path()
    if (normalizedDatabasePath !== currentDatabasePath) {
      return Promise.reject(
        new Error(`Database.resetFiles databasePath must match Database.Path(): expected ${currentDatabasePath}`),
      )
    }
    return runSharedLifecycle(`resetFiles:${normalizedDatabasePath}`, "resetFiles", async () => {
      await awaitEffectIdle(RESET_EFFECT_INACTIVITY_TIMEOUT_MS)
      try {
        releaseOwnedSqlite({ clearUnavailable: true, checkpoint: true, closeMode: "strict" })
      } catch (error) {
        throw recordUnavailable(error, "Database.resetFiles.close") ?? error
      }
      return removeTargets(databaseFileTargets(normalizedDatabasePath))
    })
  }

  // Strict sequential wipe used by `opencorvus db reset` CLI. A failed target
  // stops deletion and reports completed work; retrying is safe because missing
  // targets are accepted by fs.rm({ force: true }). The SQLite file itself is
  // global (`Database.Path()`); caller still MUST pass the project directory
  // explicitly so project-scoped scratch under `<projectDir>/.opencorvus/` can
  // be removed alongside the shared DB.
  export function reset(projectDir: string): Promise<ResetTarget[]> {
    const normalizedProjectDir = projectDir.trim()
    if (!path.isAbsolute(normalizedProjectDir)) {
      return Promise.reject(new Error(`Database.reset projectDir must be an absolute path: ${projectDir}`))
    }
    const targets: ResetTargetInput[] = [
      ...databaseFileTargets(),
      { label: "runtime", path: ProjectRuntimePaths.projectRuntimeRoot(normalizedProjectDir) },
    ]
    return runSharedLifecycle(`reset:${normalizedProjectDir}`, "reset", async () => {
      await awaitEffectIdle(RESET_EFFECT_INACTIVITY_TIMEOUT_MS)
      try {
        releaseOwnedSqlite({ clearUnavailable: true, checkpoint: true, closeMode: "strict" })
      } catch (error) {
        throw recordUnavailable(error, "Database.reset.close") ?? error
      }
      return removeTargets(targets)
    })
  }

  /**
   * Run `PRAGMA wal_checkpoint(TRUNCATE)` to collapse the WAL back into the
   * main DB file and truncate it on disk. Only meaningful after bulk
   * DELETEs that shift many pages to free-list. Must run outside a
   * transaction — caller is responsible for not holding one.
   */
  export function checkpointTruncate(): ReturnType<typeof checkpointSqlite> {
    // Forcing Client() ensures the sqlite handle is initialised; we cannot use
    // `use()` here because checkpoint must not run inside a transaction ctx.
    try {
      Client()
      const sqlite = state.sqlite
      if (!sqlite) throw new Error("Database checkpoint requires an open connection")
      releaseCheckpoint()
      try {
        return checkpointSqlite(sqlite, "TRUNCATE", "maintenance")
      } finally {
        scheduleCheckpoint(sqlite)
      }
    } catch (error) {
      throwNormalized(error, "Database.checkpointTruncate")
    }
  }

  /**
   * Run `VACUUM` to rebuild the DB file and reclaim free pages into the
   * filesystem. Expensive; call only after large-scale deletes. Must run
   * outside a transaction.
   */
  export function vacuum() {
    try {
      Client()
      const sqlite = state.sqlite
      if (!sqlite) return
      releaseCheckpoint()
      sqlite.run("VACUUM")
      scheduleCheckpoint(sqlite)
    } catch (error) {
      throwNormalized(error, "Database.vacuum")
    }
  }

  /**
   * Reclaim up to `pages` freelist pages back to the OS. Only effective when
   * the DB was created with `auto_vacuum = INCREMENTAL`. Cheap — O(pages) —
   * so safe to call after every cascading delete. Must run outside a
   * transaction.
   */
  export function incrementalVacuum(pages = 1000) {
    try {
      Client()
      const sqlite = state.sqlite
      if (!sqlite) return
      sqlite.run(`PRAGMA incremental_vacuum(${pages})`)
    } catch (error) {
      throwNormalized(error, "Database.incrementalVacuum")
    }
  }

  export class ActiveDatabaseTransactionRequiredError extends Error {
    override readonly name = "ActiveDatabaseTransactionRequiredError"

    constructor(public readonly operation: string) {
      super(`${operation} requires an active Database transaction`)
    }
  }

  export function use<T>(
    callback: (trx: TxOrDb) => T,
    ..._synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    assertDatabaseAccess("Database.use")
    throwIfUnavailable()
    const active = ctx.tryUse()
    if (active) return assertSynchronousResult(callback(active.tx), "Database.use")

    try {
      throwIfUnavailable()
      const db = Client()
      const owner = { effects: [] as (() => void | Promise<void>)[], tx: db, closed: false, transactionDepth: 0 }
      const result = provideDatabaseContext(owner, "Database.use", () => callback(db))
      drainEffects(owner.effects)
      return result
    } catch (error) {
      throwNormalized(error, "Database.use")
    }
  }

  /** Keep synchronous multi-query projections on the caller's snapshot, or open a short read transaction. */
  export function readSnapshot<T>(
    callback: (db: TxOrDb) => T,
    ...synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    const read = hasActiveTransaction() ? use : transaction
    return read(callback, ...synchronousOnly)
  }

  export function requireActiveTransaction(operation: string): void {
    if (!hasActiveTransaction()) throw new ActiveDatabaseTransactionRequiredError(operation)
  }

  let savepointSequence = 0

  function runSavepoint<T>(db: TxOrDb, callback: () => T, operation: string): T {
    const active = ctx.tryUse()
    if (!active || active.closed || active.tx !== db) {
      throw new ActiveDatabaseTransactionRequiredError(operation)
    }
    const name = `database_savepoint_${process.pid}_${++savepointSequence}`
    const effectStart = active.effects.length
    db.run(sql.raw(`SAVEPOINT "${name}"`))
    try {
      const result = assertSynchronousResult(
        provideDatabaseContext(
          {
            tx: db,
            effects: active.effects,
            closed: false,
            transactionDepth: active.transactionDepth + 1,
          },
          operation,
          callback,
        ),
        operation,
      )
      db.run(sql.raw(`RELEASE SAVEPOINT "${name}"`))
      return result
    } catch (cause) {
      active.effects.splice(effectStart)
      try {
        db.run(sql.raw(`ROLLBACK TO SAVEPOINT "${name}"`))
      } finally {
        db.run(sql.raw(`RELEASE SAVEPOINT "${name}"`))
      }
      throw cause
    }
  }

  /** Create an exact nested SQLite transaction while preserving the Database
   * context's transaction depth and post-commit effect ownership. */
  export function savepoint<T>(
    db: TxOrDb,
    callback: () => T,
    ..._synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    return runSavepoint(db, callback, "Database.savepoint")
  }

  export function transaction<T>(
    callback: (tx: TxOrDb) => T,
    ..._synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    assertDatabaseAccess("Database.transaction")
    throwIfUnavailable()
    const active = ctx.tryUse()
    if (active && active.transactionDepth > 0)
      return runSavepoint(active.tx, () => callback(active.tx), "Database.transaction")

    try {
      throwIfUnavailable()
      const effects: (() => void | Promise<void>)[] = []
      const result = Client().transaction((tx) => {
        return {
          value: provideDatabaseContext(
            { tx, effects, closed: false, transactionDepth: 1 },
            "Database.transaction",
            () => callback(tx),
          ),
        }
      })
      drainEffects(effects)
      return result.value
    } catch (error) {
      throwNormalized(error, "Database.transaction")
    }
  }

  /** Acquire SQLite's cross-process writer reservation before the first read.
   * Use for find-or-create authorities whose losing caller must observe the
   * winner instead of racing a deferred read transaction into SQLITE_BUSY. */
  export function immediateTransaction<T>(
    callback: (tx: TxOrDb) => T,
    ..._synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    assertDatabaseAccess("Database.immediateTransaction")
    throwIfUnavailable()
    const active = ctx.tryUse()
    if (active && active.transactionDepth > 0)
      return runSavepoint(active.tx, () => callback(active.tx), "Database.immediateTransaction")

    try {
      const effects: (() => void | Promise<void>)[] = []
      const result = Client().transaction(
        (tx) => ({
          value: provideDatabaseContext(
            { tx, effects, closed: false, transactionDepth: 1 },
            "Database.immediateTransaction",
            () => callback(tx),
          ),
        }),
        { behavior: "immediate" },
      )
      drainEffects(effects)
      return result.value
    } catch (error) {
      throwNormalized(error, "Database.immediateTransaction")
    }
  }
}
