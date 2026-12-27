import { Database as SQLite } from "bun:sqlite"
import { mkdirSync, lstatSync } from "node:fs"
import path from "node:path"
import { Context } from "../util/context"
import { Log } from "../util/log"
import { DatabaseUnavailableError, DatabaseEffectAdmissionClosedError } from "./db-errors"
import type { TxOrDb } from "./db-types"

export const ctx = Context.create<{
  tx: TxOrDb
  effects: (() => void | Promise<void>)[]
  closed: boolean
  transactionDepth: number
}>("database")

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

export function assertDatabaseAccess(operation: string) {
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

export function runSharedLifecycle<T>(key: string, label: string, operation: () => Promise<T>): Promise<T> {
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

export function runSynchronousLifecycle<T>(label: string, operation: () => T): T {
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
export function drainEffects(effects: (() => void | Promise<void>)[]) {
  for (const fn of effects) {
    runEffect(fn)
  }
}

export function provideDatabaseContext<T>(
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

export function assertSynchronousResult<T>(result: T, operation: string): T {
  if (isPromiseLike(result)) throw new Error(`${operation} callback must be synchronous`)
  return result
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

function assertArchiveComplete(file: string) {
  const pending = path.join(path.dirname(file), "recovery-backups", "pending.json")
  if (lstatSync(pending, { throwIfNoEntry: false })) {
    throw new DatabaseUnavailableError({
      code: "DATABASE_ARCHIVE_PENDING", path: file, operation: "Database.open",
      message: `Finish desktop database archive recovery before opening ${file}. Pending receipt: ${pending}`,
    })
  }
}

// Keep one stable lock inode outside the reset family. SQLite's rollback-mode
// file locks are shared by live connections, exclusive for maintenance, and
// released by the OS on process death. Never unlink the coordination file.
export function acquireDatabaseGuard(file: string, exclusive: boolean) {
  const root = path.join(path.dirname(file), "recovery-backups")
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!lstatSync(root).isDirectory()) throw new Error(`Invalid database recovery directory: ${root}`)
  const lock = path.join(root, `${path.basename(file)}.maintenance.lock`)
  const existing = lstatSync(lock, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) throw new Error(`Invalid database maintenance lock: ${lock}`)
  const guard = new SQLite(lock, { create: true })
  try {
    guard.exec(exclusive ? "BEGIN EXCLUSIVE" : "BEGIN; SELECT count(*) FROM sqlite_schema")
    assertArchiveComplete(file)
    return guard
  } catch (error) {
    guard.close(true)
    throw error
  }
}
