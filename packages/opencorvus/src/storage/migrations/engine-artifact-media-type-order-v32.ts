import type { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { queryAllFinalized } from "../sqlite-statement"

const LABEL_INDEX_CODE_POINTS = 513

function labelIndex(label: string): string {
  let result = ""
  let count = 0
  for (const codePoint of label) {
    if (count === LABEL_INDEX_CODE_POINTS) break
    result += codePoint
    count += 1
  }
  return result
}

function stableJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJSON).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJSON(child)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

type CatalogMetadataRow = {
  rowid: string
  artifact_id: string
  task_id: string
  kind: string
  label: string
  time_created: number
  time_updated: number
  payload_sha256: string
  payload_bytes: number
  payload_block_index_sha256: string
  catalog_artifact_type: string | null
  catalog_schema_diagnostic: string | null
  catalog_producer: string | null
  catalog_import_source_task_id: string | null
  catalog_resource_count: number
  catalog_resource_media_types: string
  catalog_search_text: string
  catalog_search_text_truncated: number
  catalog_metadata_sha256: string
}

function metadataDigest(row: CatalogMetadataRow, mediaTypes: readonly string[]): string {
  const producer = row.catalog_producer === null ? null : JSON.parse(row.catalog_producer)
  return createHash("sha256")
    .update(
      stableJSON({
        version: 2,
        artifact_id: row.artifact_id,
        task_id: row.task_id,
        kind: row.kind,
        label_index: labelIndex(row.label),
        time_created: row.time_created,
        time_updated: row.time_updated,
        payload_sha256: row.payload_sha256,
        payload_bytes: row.payload_bytes,
        payload_block_index_sha256: row.payload_block_index_sha256,
        catalog_artifact_type: row.catalog_artifact_type,
        catalog_schema_diagnostic: row.catalog_schema_diagnostic,
        catalog_producer: producer,
        catalog_import_source_task_id: row.catalog_import_source_task_id,
        catalog_resource_count: row.catalog_resource_count,
        catalog_resource_media_types: mediaTypes,
        catalog_search_text: row.catalog_search_text,
        catalog_search_text_truncated: Boolean(row.catalog_search_text_truncated),
      }),
    )
    .digest("hex")
}

function normalizeTable(sqlite: SQLite, table: "engine_artifact" | "engine_artifact_version", idColumn: "id" | "artifact_id") {
  const select = sqlite.prepare<CatalogMetadataRow, [string]>(
    `SELECT CAST(rowid AS TEXT) AS rowid, ${idColumn} AS artifact_id, task_id, kind, label,
       time_created, time_updated, payload_sha256, payload_bytes, payload_block_index_sha256,
       catalog_artifact_type, catalog_schema_diagnostic, catalog_producer, catalog_import_source_task_id,
       catalog_resource_count, catalog_resource_media_types, catalog_search_text,
       catalog_search_text_truncated, catalog_metadata_sha256
     FROM ${table}
     WHERE rowid >= CAST(? AS INTEGER) AND catalog_resource_count > 1
     ORDER BY rowid LIMIT 128`,
  )
  const update = sqlite.prepare(
    `UPDATE ${table} SET catalog_resource_media_types = ?, catalog_metadata_sha256 = ? WHERE rowid = CAST(? AS INTEGER)`,
  )
  try {
    let cursor = -(1n << 63n)
    while (true) {
      const page = select.all(cursor.toString())
      if (!page.length) break
      for (const row of page) {
        cursor = BigInt(row.rowid) + 1n
        let parsed: unknown
        try {
          parsed = JSON.parse(row.catalog_resource_media_types)
        } catch {
          continue
        }
        if (!Array.isArray(parsed) || parsed.length < 2 || !parsed.every((item): item is string => typeof item === "string")) {
          continue
        }
        const canonical = [...new Set(parsed)].sort(compareCodeUnits)
        if (canonical.length !== parsed.length) continue
        if (canonical.every((item, index) => item === parsed[index])) continue
        // Only canonicalize intact rows whose existing catalog_metadata_sha256 matches their stored fields.
        let storedDigest: string
        try {
          storedDigest = metadataDigest(row, parsed)
        } catch {
          continue
        }
        if (storedDigest !== row.catalog_metadata_sha256) continue
        const nextDigest = metadataDigest(row, canonical)
        update.run(JSON.stringify(canonical), nextDigest, row.rowid)
      }
      if (page.length < 128 || cursor >= (1n << 63n)) break
    }
  } finally {
    select.finalize()
    update.finalize()
  }
}

const TRIGGER_NAMES = [
  { table: "engine_artifact", name: "engine_artifact_catalog_metadata_update" },
  { table: "engine_artifact", name: "engine_artifact_archive_previous_version" },
  { table: "engine_artifact_version", name: "engine_artifact_version_no_update" },
] as const

/**
 * OCV2 v32 migration: canonicalize engine_artifact and engine_artifact_version
 * `catalog_resource_media_types` arrays from locale collation order to
 * UTF-16 code-unit order and recompute `catalog_metadata_sha256` atomically
 * for verified pre-v32 rows without altering payloads, revisions, or history.
 */
export function migrateEngineArtifactMediaTypeOrderV32(sqlite: SQLite): void {
  if (!sqlite.inTransaction) {
    throw new Error("Engine artifact media-type order migration requires the schema writer transaction")
  }
  const triggers: Array<{ name: string; sql: string }> = []
  for (const item of TRIGGER_NAMES) {
    const [row] = queryAllFinalized<{ sql: string }>(
      sqlite,
      `SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='${item.table}' AND name='${item.name}'`,
    )
    if (!row?.sql) {
      throw new Error(`Missing required trigger ${item.name} on ${item.table} during OCV2 v32 migration`)
    }
    triggers.push({ name: item.name, sql: row.sql })
  }
  for (const trigger of triggers) {
    sqlite.exec(`DROP TRIGGER ${trigger.name}`)
  }
  try {
    normalizeTable(sqlite, "engine_artifact", "id")
    normalizeTable(sqlite, "engine_artifact_version", "artifact_id")
  } finally {
    for (const trigger of triggers) {
      sqlite.exec(trigger.sql)
    }
  }
}
