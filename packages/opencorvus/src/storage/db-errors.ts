import { Log } from "../util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { SchemaMigrationError } from "./schema-migration"


export const NotFoundError = NamedError.create(
  "NotFoundError",
  z.object({
    message: z.string(),
  }),
)

/** Driver-level classification for a durable unique winner. Callers may
 * re-read their canonical fact after this code, but must never parse SQLite's
 * localized or version-dependent English message text. */
export function isSqliteUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && (error as { code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE",
  )
}

export function isSqliteIdentityConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const code = (error as { code?: unknown }).code
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY"
}

export type DatabaseUnavailableErrorData = {
  message: string
  path: string
  operation: string
  code: string
  errno?: number
  byteOffset?: number
}

export const DatabaseUnavailableError = NamedError.create(
  "DatabaseUnavailableError",
  z.object({
    message: z.string(),
    path: z.string(),
    operation: z.string(),
    code: z.string(),
    errno: z.number().optional(),
    byteOffset: z.number().optional(),
  }),
)

export const DatabaseResetTargetRemovalError = NamedError.create(
  "DatabaseResetTargetRemovalError",
  z.object({
    message: z.string(),
    target: z.object({
      label: z.string(),
      path: z.string(),
    }),
    completed: z.array(
      z.object({
        label: z.string(),
        path: z.string(),
      }),
    ),
  }),
)

export class DatabaseEffectAdmissionClosedError extends Error {
  override readonly name = "DatabaseEffectAdmissionClosedError"

  constructor(public readonly operation: string) {
    super(`${operation} rejected because database effect admission is closed during runtime settlement`)
  }
}

export const log = Log.create({ service: "db" })

const SQLITE_UNAVAILABLE_CODE_PREFIXES = ["SQLITE_IOERR", "SQLITE_CANTOPEN", "SQLITE_CORRUPT", "SQLITE_READONLY"]
const SQLITE_UNAVAILABLE_CODES = new Set(["SQLITE_NOTADB", "SQLITE_FULL"])

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined
  return (input as Record<string, unknown>)[key]
}

export function stringField(input: unknown, key: string): string | undefined {
  const value = objectField(input, key)
  return typeof value === "string" ? value : undefined
}

function numberField(input: unknown, key: string): number | undefined {
  const value = objectField(input, key)
  return typeof value === "number" ? value : undefined
}

export function errorGraph(input: unknown): unknown[] {
  const pending = [input]
  const visited = new Set<unknown>()
  const result: unknown[] = []
  while (pending.length > 0) {
    const current = pending.shift()
    if (current === undefined || current === null || visited.has(current)) continue
    if (typeof current === "object" || typeof current === "function") visited.add(current)
    result.push(current)

    const cause = objectField(current, "cause")
    if (cause !== undefined && cause !== current) pending.push(cause)
    if (current instanceof AggregateError) pending.push(...current.errors)
  }
  return result
}

export function extractDatabaseFailureDiagnostics(error: unknown) {
  const diagnostics: { errorCode?: string; databasePath?: string; backupPath?: string } = {}
  for (const candidate of errorGraph(error)) {
    if (DatabaseUnavailableError.isInstance(candidate) && candidate.data) {
      diagnostics.errorCode ??= candidate.data.code
      diagnostics.databasePath ??= candidate.data.path
    } else if (candidate instanceof SchemaMigrationError) {
      diagnostics.errorCode ??= candidate.code
      if (candidate.backupPath) diagnostics.backupPath ??= candidate.backupPath
    } else {
      const code = stringField(candidate, "code")
      if (code?.startsWith("SQLITE_")) diagnostics.errorCode ??= code
    }
  }
  return diagnostics
}

function isSqliteUnavailableCode(code: string): boolean {
  if (SQLITE_UNAVAILABLE_CODES.has(code)) return true
  return SQLITE_UNAVAILABLE_CODE_PREFIXES.some((prefix) => code === prefix || code.startsWith(`${prefix}_`))
}

export function sqliteUnavailableSource(error: unknown): { error: unknown; code: string } | undefined {
  for (const candidate of errorGraph(error)) {
    const code = stringField(candidate, "code")
    if (code && isSqliteUnavailableCode(code)) return { error: candidate, code }
  }
}

export function unavailableDataFromSqlite(
  error: unknown,
  operation: string,
  dbPath: string,
): DatabaseUnavailableErrorData | undefined {
  const source = sqliteUnavailableSource(error)
  if (!source) return undefined
  const sourceMessage = source.error instanceof Error ? source.error.message : String(source.error)
  const data: DatabaseUnavailableErrorData = {
    path: dbPath,
    operation,
    code: source.code,
    message: `OpenCorvus database is unavailable at ${dbPath} during ${operation}: ${sourceMessage}`,
  }
  const errno = numberField(source.error, "errno")
  if (errno !== undefined) data.errno = errno
  const byteOffset = numberField(source.error, "byteOffset")
  if (byteOffset !== undefined) data.byteOffset = byteOffset
  return data
}
