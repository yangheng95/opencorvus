import * as lifecycle from "./db-lifecycle"
import {
  ctx,
  assertDatabaseAccess,
  runSharedLifecycle,
  drainEffects,
  provideDatabaseContext,
  assertSynchronousResult,
} from "./db-lifecycle"
import { sql } from "drizzle-orm"
import { throwIfUnavailable, throwNormalized, releaseOwnedSqlite, recordUnavailable, databaseFileTargets } from "./db-connection"
import path from "path"
import * as fsPromises from "fs/promises"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { DatabaseResetTargetRemovalError } from "./db-errors"
import * as connection from "./db-connection"
import * as DbTypes from "./db-types"

export {
  NotFoundError, isSqliteUniqueConstraintError, isSqliteIdentityConstraintError, type DatabaseUnavailableErrorData,
  DatabaseUnavailableError, DatabaseResetTargetRemovalError, DatabaseEffectAdmissionClosedError,
} from "./db-errors"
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
  export const Path = connection.Path
  export const normalizeError = connection.normalizeError
  export const isUnavailableError = connection.isUnavailableError
  export const unavailable = connection.unavailable
  export const lastSchemaReceipt = connection.lastSchemaReceipt
  export const prepareClient = connection.prepareClient
  export const Client = connection.Client
  export const physicalConnectionEpoch = connection.physicalConnectionEpoch
  export const allFinalized = connection.allFinalized
  export function rebuildDerivedIndexes(names?: readonly string[]): { rebuilt: string[] } {
    assertDatabaseAccess("Database.rebuildDerivedIndexes")
    return immediateTransaction(() => connection.rebuildDerivedIndexesInTransaction(names))
  }
  export const Identity = connection.Identity
  export const close = connection.close
  export const hasOpenConnection = connection.hasOpenConnection
  export const checkpointTruncate = connection.checkpointTruncate
  export const vacuum = connection.vacuum
  export const incrementalVacuum = connection.incrementalVacuum
  export type ResetTarget = { label: string; path: string; ok: true }
  type ResetTargetInput = { label: string; path: string }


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
