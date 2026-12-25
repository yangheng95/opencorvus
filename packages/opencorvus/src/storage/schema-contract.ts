import { queryAllFinalized } from "./sqlite-statement"
import type { Database as BunDatabase } from "bun:sqlite"

export class SchemaMigrationError extends Error {
  override readonly name = "SchemaMigrationError"
  constructor(
    readonly code:
      | "DATA_INTEGRITY_ERROR"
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

export type SchemaObjectShape = Map<string, string>

export type SchemaObject = {
  type: "table" | "index" | "trigger" | "view"
  name: string
  table_name: string
  sql: string | null
}

export function readSchemaObjects(sqlite: BunDatabase): SchemaObject[] {
  return queryAllFinalized<SchemaObject>(
    sqlite,
    `
    SELECT type, name, tbl_name AS table_name, sql
    FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name
  `,
  )
}

export function readSchemaObjectShape(sqlite: BunDatabase): SchemaObjectShape {
  return schemaObjectShapeFromObjects(readSchemaObjects(sqlite))
}

const objectKey = (object: SchemaObject) => `${object.type}:${object.name}`

export function schemaObjectShapeFromObjects(objects: readonly SchemaObject[]): SchemaObjectShape {
  return new Map(
    objects.map((row) => [objectKey(row), `${row.table_name}:${row.sql === null ? "<implicit>" : row.sql.trim()}`]),
  )
}

function* schemaObjectDrifts(expected: SchemaObjectShape, actual: SchemaObjectShape): Generator<string, undefined> {
  for (const objectKey of actual.keys()) {
    if (!expected.has(objectKey)) yield `unexpected schema object ${objectKey}`
  }
  for (const [objectKey, expectedSql] of expected) {
    const actualSql = actual.get(objectKey)
    if (actualSql === undefined) yield `missing schema object ${objectKey}`
    else if (actualSql !== expectedSql) yield `schema object ${objectKey} differs from current DDL`
  }
}

export function findSchemaObjectDrift(expected: SchemaObjectShape, actual: SchemaObjectShape): string | undefined {
  return schemaObjectDrifts(expected, actual).next().value
}

export function listSchemaObjectDrifts(expected: SchemaObjectShape, actual: SchemaObjectShape): string[] {
  return [...schemaObjectDrifts(expected, actual)].sort()
}

export function isReconcilableSchemaObject(object: SchemaObject): boolean {
  if (object.type === "index") return object.sql !== null && !/^CREATE\s+UNIQUE\s+INDEX\b/i.test(object.sql.trim())
  return object.type === "trigger" || object.type === "view"
}

export function filterAuthoritativeSchemaShape(objects: readonly SchemaObject[]): SchemaObjectShape {
  return schemaObjectShapeFromObjects(objects.filter((object) => !isReconcilableSchemaObject(object)))
}

export function findAuthoritativeSchemaDrift(
  expected: readonly SchemaObject[] | { authoritativeShape: SchemaObjectShape },
  actualObjects: readonly SchemaObject[],
): string | undefined {
  const shape =
    "authoritativeShape" in expected ? expected.authoritativeShape : filterAuthoritativeSchemaShape(expected)
  return findSchemaObjectDrift(shape, filterAuthoritativeSchemaShape(actualObjects))
}

export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`

// Versioned table rebuilds also replace explicit unique indexes. Reconciliation
// passes only the changed, rebuildable subset to these same ordered operations.
const creationOrder = ["index", "view", "trigger"] as const

export function dropIndexesViewsAndTriggers(sqlite: BunDatabase, objects: readonly SchemaObject[]): void {
  for (const type of creationOrder.toReversed()) {
    for (const object of objects) {
      if (object.type === type && object.sql !== null) {
        sqlite.exec(`DROP ${type.toUpperCase()} IF EXISTS main.${quoteIdentifier(object.name)}`)
      }
    }
  }
}

export function createIndexesViewsAndTriggers(sqlite: BunDatabase, objects: readonly SchemaObject[]): void {
  for (const type of creationOrder) {
    for (const object of objects) {
      if (object.type === type && object.sql !== null) sqlite.exec(object.sql)
    }
  }
}

function declarativeObjects(objects: readonly SchemaObject[]) {
  return new Map(objects.filter(isReconcilableSchemaObject).map((object) => [objectKey(object), object]))
}

/** Reconcile only after verifying the authoritative schema under the same writer lock. */
export function reconcileDeclarativeSchemaObjects(
  sqlite: BunDatabase,
  expectedObjects: readonly SchemaObject[],
  rebuild?: () => void,
): { reconciled: string[] } {
  const expected = declarativeObjects(expectedObjects)
  const actual = declarativeObjects(readSchemaObjects(sqlite))
  const changed = new Set<string>()
  for (const [key, object] of actual) {
    const target = expected.get(key)
    if (!target || object.table_name !== target.table_name || object.sql?.trim() !== target.sql?.trim()) {
      changed.add(key)
    }
  }
  for (const key of expected.keys()) {
    if (!actual.has(key)) changed.add(key)
  }
  if (!rebuild && changed.size === 0) return { reconciled: [] }
  if (!sqlite.inTransaction) throw new Error("Schema reconciliation requires an active SQLite transaction.")

  // DROP VIEW also removes its INSTEAD OF triggers, including unchanged ones.
  for (const [key, object] of actual) {
    if (object.type === "trigger" && changed.has(`view:${object.table_name}`)) changed.add(key)
  }
  const affected = (object: SchemaObject) => changed.has(objectKey(object))
  dropIndexesViewsAndTriggers(sqlite, [...actual.values()].filter(affected))
  rebuild?.()
  createIndexesViewsAndTriggers(sqlite, [...expected.values()].filter(affected))
  return { reconciled: [...changed].sort() }
}
