import { queryAllFinalized } from "./sqlite-statement"
import { startCheckpoint } from "./checkpoint-worker"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement, type RuntimeExecutionReservation } from "../runtime/execution-settlement"
import { Database as BunDatabase } from "bun:sqlite"
import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { Context } from "../util/context"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Global } from "../global"
import { Log } from "../util/log"
import path from "path"
import * as fsSync from "fs"
import * as fsPromises from "fs/promises"
import { randomUUID } from "crypto"
import { ApplicationSchema, DatabaseAuthorityTable } from "./schema"
import { SCHEMA_DDL } from "./ddl"
import {
  DATABASE_APPLICATION_ID,
  migrateSchema,
  reportSchemaProgress,
  SchemaMigrationError,
  type MigrationReceipt,
  type SchemaMigrationProgress,
} from "./schema-migration"
import { DATABASE_MIGRATIONS } from "./migrations"
import { rebuildDerivedIndexes as rebuildDerivedIndexesOnSqlite, reconcileDerivedIndexesInTransaction } from "./derived-index"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { type DatabaseUnavailableErrorData, log, DatabaseUnavailableError, stringField, DatabaseEffectAdmissionClosedError, errorGraph, unavailableDataFromSqlite, sqliteUnavailableSource, DatabaseResetTargetRemovalError } from "./db-errors"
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

  const ctx = Context.create<{
    tx: TxOrDb
    effects: (() => void | Promise<void>)[]
    closed: boolean
    transactionDepth: number
  }>("database")

  const state = {
    sqlite: undefined as BunDatabase | undefined,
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
              job = startCheckpoint(sqlite.filename, Date.now() >= state.nextRetention ? state.retentionAfter : undefined)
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

  type EffectOwner = { closed: boolean }
  type LifecycleOwner<T = unknown> = {
    key: string
    label: string
    acceptedEffects: Set<EffectOwner>
    promise: Promise<T>
  }

  const effectOwnerContext = Context.create<EffectOwner>("database-effect-owner")
  const activeEffects = new Map<EffectOwner, Promise<void>>()
  let lifecycleOwner: LifecycleOwner | undefined
  let effectSettlementGate: symbol | undefined
  let effectSettlementAcquiring = false

  function assertEffectAdmission(operation: string): void {
    if (effectSettlementGate) throw new DatabaseEffectAdmissionClosedError(operation)
  }

  function lifecycleConflict(operation: string, owner: LifecycleOwner) {
    return new Error(`${operation} rejected because Database.${owner.label} owns the database lifecycle`)
  }

  function inheritedOwnerFailure(operation: string): Error | undefined {
    const effectOwner = effectOwnerContext.tryUse()
    if (effectOwner?.closed) {
      return new Error(`${operation} rejected because its inherited database effect owner is closed`)
    }
    const databaseOwner = ctx.tryUse()
    if (databaseOwner?.closed) {
      return new Error(`${operation} rejected because its inherited database context owner is closed`)
    }
  }

  function assertInheritedOwnersOpen(operation: string) {
    const failure = inheritedOwnerFailure(operation)
    if (failure) throw failure
  }

  function assertLifecycleUnowned(operation: string) {
    assertInheritedOwnersOpen(operation)
    if (lifecycleOwner) throw lifecycleConflict(operation, lifecycleOwner)
  }

  function assertDatabaseAccess(operation: string) {
    assertInheritedOwnersOpen(operation)
    if (effectSettlementGate) {
      const acceptedEffectOwner = effectOwnerContext.tryUse()
      if (!acceptedEffectOwner || acceptedEffectOwner.closed || !activeEffects.has(acceptedEffectOwner)) {
        throw new DatabaseEffectAdmissionClosedError(operation)
      }
    }
    const owner = lifecycleOwner
    if (!owner) return
    const effectOwner = effectOwnerContext.tryUse()
    if (effectOwner && !effectOwner.closed && owner.acceptedEffects.has(effectOwner)) return
    throw lifecycleConflict(operation, owner)
  }

  function runSharedLifecycle<T>(key: string, label: string, operation: () => Promise<T>): Promise<T> {
    const operationLabel = `Database.${label}`
    const inheritedFailure = inheritedOwnerFailure(operationLabel)
    if (inheritedFailure) return Promise.reject(inheritedFailure)
    const effectOwner = effectOwnerContext.tryUse()
    const databaseOwner = ctx.tryUse()
    if (databaseOwner && !databaseOwner.closed) {
      return Promise.reject(new Error(`${operationLabel} rejected lifecycle entry from an active database context`))
    }

    const current = lifecycleOwner
    if (current) {
      if (current.key === key) {
        const effectOwner = effectOwnerContext.tryUse()
        if (effectOwner && !effectOwner.closed && current.acceptedEffects.has(effectOwner)) {
          return Promise.reject(
            new Error(`Database.${label} rejected recursive lifecycle entry from an accepted post-commit effect`),
          )
        }
        return current.promise as Promise<T>
      }
      return Promise.reject(lifecycleConflict(`Database.${label}`, current))
    }
    if (effectOwner && activeEffects.has(effectOwner)) {
      return Promise.reject(new Error(`${operationLabel} rejected lifecycle entry from an active post-commit effect`))
    }

    const owner: LifecycleOwner<T> = {
      key,
      label,
      acceptedEffects: new Set(activeEffects.keys()),
      promise: undefined as unknown as Promise<T>,
    }
    lifecycleOwner = owner
    owner.promise = operation()
    const clearOwner = () => {
      if (lifecycleOwner === owner) lifecycleOwner = undefined
    }
    void owner.promise.then(clearOwner, clearOwner)
    return owner.promise
  }

  function runSynchronousLifecycle<T>(label: string, operation: () => T): T {
    assertLifecycleUnowned(`Database.${label}`)
    const databaseOwner = ctx.tryUse()
    if (databaseOwner && !databaseOwner.closed) {
      throw new Error(`Database.${label} rejected lifecycle entry from an active database context`)
    }
    if (activeEffects.size > 0) {
      throw new Error(`Database.${label} rejected because ${activeEffects.size} post-commit effect(s) are active`)
    }
    const owner: LifecycleOwner<T> = {
      key: `${label}:sync`,
      label,
      acceptedEffects: new Set(),
      promise: Promise.resolve(undefined as T),
    }
    lifecycleOwner = owner
    try {
      return operation()
    } finally {
      if (lifecycleOwner === owner) lifecycleOwner = undefined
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
    if (input.clearUnavailable) {
      state.unavailable = undefined
      state.lastSchemaReceipt = undefined
    }
    client.reset()
  }

  function openOwnedSqlite(dbPath: string) {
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

  let schemaProgress: ((progress: SchemaMigrationProgress) => void) | undefined

  /** Observe only the synchronous open, without retaining a launch on the cached client. */
  export function prepareClient(onProgress?: (progress: SchemaMigrationProgress) => void) {
    const previous = schemaProgress
    schemaProgress = onProgress
    try {
      return Client()
    } finally {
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
          reconcileDerivedIndexes: (txSqlite) => reconcileDerivedIndexesInTransaction(txSqlite),
          validate: () =>
            provideDatabaseContext(
              { effects: [], tx: integrityDB, closed: false, transactionDepth: 0 },
              "Database.Client.dataIntegrity",
              () => assertCurrentDataIntegrity(sqlite, integrityDB, dbPath),
            ),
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
    return rebuildDerivedIndexesOnSqlite(sqlite, { names })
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
    ]
  }

  async function removeTargets(targets: ResetTargetInput[]): Promise<ResetTarget[]> {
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

  const effectLog = Log.create({ service: "db-effect" })
  const EFFECT_FAILURE_SAMPLE_LIMIT = 32
  const effectFailures: unknown[] = []
  let effectFailureCount = 0
  let effectActivityVersion = 0
  let effectIdleOwner: Promise<void> | undefined

  function markEffectActivity() {
    effectActivityVersion++
  }

  function recordEffectFailure(error: unknown) {
    effectFailureCount++
    if (effectFailures.length < EFFECT_FAILURE_SAMPLE_LIMIT) effectFailures.push(error)
    effectLog.warn("post-commit effect failed", {
      error: error instanceof Error ? error.message : String(error),
      pendingFailures: effectFailureCount,
    })
    markEffectActivity()
  }

  function delay(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms))
  }

  function registerEffect(owner: EffectOwner) {
    let resolveCompletion!: () => void
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve
    })
    activeEffects.set(owner, completion)
    markEffectActivity()
    return () => {
      owner.closed = true
      activeEffects.delete(owner)
      markEffectActivity()
      resolveCompletion()
    }
  }

  function isPromiseLike(value: unknown): value is Promise<unknown> {
    return (
      (typeof value === "object" || typeof value === "function") &&
      value !== null &&
      "then" in value &&
      typeof value.then === "function"
    )
  }

  function runEffect(fn: () => void | Promise<void>) {
    assertEffectAdmission("Database.effect")
    const owner: EffectOwner = { closed: false }
    const finish = registerEffect(owner)
    let result: void | Promise<void>
    try {
      result = effectOwnerContext.provide(owner, fn)
      if (!isPromiseLike(result)) {
        finish()
        return
      }
    } catch (error) {
      recordEffectFailure(error)
      finish()
      return
    }
    void Promise.resolve(result).then(
      () => finish(),
      (error) => {
        recordEffectFailure(error)
        finish()
      },
    )
  }

  export function runLifecycleActivity<T>(label: string, operation: () => Promise<T>): Promise<T> {
    const normalizedLabel = label.trim()
    if (!normalizedLabel) return Promise.reject(new Error("Database.runLifecycleActivity requires a label"))
    const operationLabel = `Database.runLifecycleActivity(${normalizedLabel})`
    if (effectSettlementGate) return Promise.reject(new DatabaseEffectAdmissionClosedError(operationLabel))
    const inheritedFailure = inheritedOwnerFailure(operationLabel)
    if (inheritedFailure) return Promise.reject(inheritedFailure)
    const databaseOwner = ctx.tryUse()
    if (databaseOwner && !databaseOwner.closed) {
      return Promise.reject(new Error(`${operationLabel} rejected lifecycle activity from an active database context`))
    }
    const inheritedEffect = effectOwnerContext.tryUse()
    if (inheritedEffect && activeEffects.has(inheritedEffect)) {
      return Promise.reject(new Error(`${operationLabel} rejected nested lifecycle activity`))
    }
    if (lifecycleOwner) return Promise.reject(lifecycleConflict(operationLabel, lifecycleOwner))

    const owner: EffectOwner = { closed: false }
    const finish = registerEffect(owner)
    let result: Promise<T>
    try {
      result = effectOwnerContext.provide(owner, operation)
    } catch (error) {
      finish()
      return Promise.reject(error)
    }
    return Promise.resolve(result).finally(finish)
  }

  /** Execute post-commit effects and retain failures for the next idle boundary. */
  function drainEffects(effects: (() => void | Promise<void>)[]) {
    for (const fn of effects) {
      runEffect(fn)
    }
  }

  function provideDatabaseContext<T>(
    owner: { tx: TxOrDb; effects: (() => void | Promise<void>)[]; closed: boolean; transactionDepth: number },
    operation: string,
    callback: () => T,
  ): T {
    try {
      const result = ctx.provide(owner, callback)
      if (isPromiseLike(result)) throw new Error(`${operation} callback must be synchronous`)
      return result
    } finally {
      owner.closed = true
    }
  }

  function assertSynchronousResult<T>(result: T, operation: string): T {
    if (isPromiseLike(result)) throw new Error(`${operation} callback must be synchronous`)
    return result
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

  /**
   * Detach a background operation from the caller's synchronous transaction
   * and post-commit effect ownership. The operation must establish any DB
   * lifecycle it needs after entering this scope.
   */
  export function runOutsideContext<T>(fn: () => T): T {
    return effectOwnerContext.without(() => ctx.without(fn))
  }

  export function effect(callback: () => unknown) {
    // Effects own completion, never the callback's return value. Keep
    // synchronous effects synchronous and propagate asynchronous failures.
    const fn = () => {
      const result = callback()
      if (isPromiseLike(result)) return Promise.resolve(result).then(() => undefined)
    }
    assertEffectAdmission("Database.effect")
    assertLifecycleUnowned("Database.effect")
    const active = ctx.tryUse()
    if (active) {
      if (active.closed) throw new Error("Database.effect rejected because its database context owner is closed")
      active.effects.push(fn)
      return
    }
    runEffect(fn)
  }

  export class EffectSettlementInactivityError extends Error {
    override readonly name = "DatabaseEffectSettlementInactivityError"

    constructor(
      public readonly activeEffectCount: number,
      public readonly inactivityTimeoutMilliseconds: number,
    ) {
      super(
        `Database effect settlement made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
          `${activeEffectCount} lifecycle effect(s) remain`,
      )
    }
  }

  export function awaitEffectIdle(idleTimeoutMs: number): Promise<void> {
    if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs <= 0) {
      throw new Error(`Database.awaitEffectIdle: invalid idleTimeoutMs ${idleTimeoutMs}`)
    }
    const currentEffect = effectOwnerContext.tryUse()
    const inheritedFailure = inheritedOwnerFailure("Database.awaitEffectIdle")
    if (inheritedFailure) return Promise.reject(inheritedFailure)
    if (currentEffect && activeEffects.has(currentEffect)) {
      return Promise.reject(new Error("Database.awaitEffectIdle rejected a post-commit effect waiting for itself"))
    }
    const currentDatabase = ctx.tryUse()
    if (currentDatabase && !currentDatabase.closed) {
      return Promise.reject(new Error("Database.awaitEffectIdle rejected a wait from an active database context"))
    }
    if (effectIdleOwner) return effectIdleOwner

    const owner = (async () => {
      let lastActivityVersion = effectActivityVersion
      let idleDeadline = Date.now() + idleTimeoutMs
      while (activeEffects.size > 0) {
        if (effectActivityVersion !== lastActivityVersion) {
          lastActivityVersion = effectActivityVersion
          idleDeadline = Date.now() + idleTimeoutMs
        }

        const remaining = idleDeadline - Date.now()
        if (remaining <= 0) {
          throw new EffectSettlementInactivityError(activeEffects.size, idleTimeoutMs)
        }

        const snapshot = [...activeEffects.values()]
        await Promise.race([Promise.allSettled(snapshot).then(() => undefined), delay(Math.min(50, remaining))])
      }

      const failures = effectFailures.splice(0)
      const failureCount = effectFailureCount
      effectFailureCount = 0
      if (failureCount > failures.length) {
        failures.push(
          new Error(
            `${failureCount - failures.length} additional post-commit database effect failure(s) were logged beyond the retained diagnostic sample limit`,
          ),
        )
      }
      if (failureCount > 0) {
        throw new AggregateError(failures, `${failureCount} post-commit database effect(s) failed`)
      }
    })()

    effectIdleOwner = owner
    const clearOwner = () => {
      if (effectIdleOwner === owner) effectIdleOwner = undefined
    }
    void owner.then(clearOwner, clearOwner)
    return owner
  }

  export async function acquireEffectSettlementGate(idleTimeoutMs: number): Promise<Disposable> {
    if (effectSettlementGate || effectSettlementAcquiring) {
      throw new Error("Database effect settlement is already in progress")
    }
    effectSettlementAcquiring = true
    try {
      for (;;) {
        await awaitEffectIdle(idleTimeoutMs)
        if (activeEffects.size > 0) continue
        const token = Symbol("database-effect-settlement")
        effectSettlementGate = token
        return {
          [Symbol.dispose]() {
            if (effectSettlementGate === token) effectSettlementGate = undefined
          },
        }
      }
    } finally {
      effectSettlementAcquiring = false
    }
  }

  export function hasActiveContext() {
    const active = ctx.tryUse()
    return active !== undefined && !active.closed
  }

  export function hasActiveTransaction() {
    const active = ctx.tryUse()
    return active !== undefined && !active.closed && active.transactionDepth > 0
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
    if (active && active.transactionDepth > 0) return runSavepoint(active.tx, () => callback(active.tx), "Database.transaction")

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
    if (active && active.transactionDepth > 0) return runSavepoint(active.tx, () => callback(active.tx), "Database.immediateTransaction")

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
