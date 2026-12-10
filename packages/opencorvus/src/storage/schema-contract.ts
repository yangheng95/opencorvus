import { queryAllFinalized } from "./sqlite-statement"
import type { Database as BunDatabase } from "bun:sqlite"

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
    FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name
  `,
  )
}

export function readSchemaObjectShape(sqlite: BunDatabase): SchemaObjectShape {
  return new Map(
    readSchemaObjects(sqlite).map((row) => [
      `${row.type}:${row.name}`,
      `${row.table_name}:${row.sql === null ? "<implicit>" : row.sql.trim()}`,
    ]),
  )
}

export function findSchemaObjectDrift(expected: SchemaObjectShape, actual: SchemaObjectShape): string | undefined {
  for (const objectKey of actual.keys()) {
    if (!expected.has(objectKey)) return `unexpected schema object ${objectKey}`
  }
  for (const [objectKey, expectedSql] of expected) {
    const actualSql = actual.get(objectKey)
    if (actualSql === undefined) return `missing schema object ${objectKey}`
    if (actualSql !== expectedSql) return `schema object ${objectKey} differs from current DDL`
  }
}
