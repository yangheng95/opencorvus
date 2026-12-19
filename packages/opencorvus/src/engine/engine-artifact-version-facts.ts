import { ArtifactProducerSchema, type ArtifactReadInput } from "@opencorvus-ai/plugin/artifact-catalog"
import { createHash } from "node:crypto"
import { Database } from "@/storage/db"
import { and, eq, sql } from "drizzle-orm"
import type { EngineArtifactRow } from "./artifact"
import { engineArtifactCatalogLabelIndex } from "./artifact-catalog-constants"
import {
  assertEngineArtifactCatalogIndexIdentity,
  deriveEngineArtifactCatalogMetadata,
} from "./artifact-catalog-metadata"
import { EngineArtifactTable, EngineArtifactVersionTable } from "./engine.sql"

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex")
}

type EngineLocator = Extract<ArtifactReadInput["locator"], { source: "engine_artifact" }>

function selectVersions(db: Database.TxOrDb, taskID: string, locators: readonly EngineLocator[]) {
  // Drive the unique revision indexes from the requested set. A task-first
  // IN subquery can select the task/kind index and walk its entire history.
  const revisions = JSON.stringify(locators.map((locator) => locator.catalog_revision))
  const current = db
    .select({
      id: EngineArtifactTable.id,
      task_id: EngineArtifactTable.task_id,
      kind: EngineArtifactTable.kind,
      label: EngineArtifactTable.label,
      payloadRaw: sql<Uint8Array>`CAST(${EngineArtifactTable.payload} AS BLOB)`,
      payload_sha256: EngineArtifactTable.payload_sha256,
      payload_bytes: EngineArtifactTable.payload_bytes,
      payloadBlockSHA256sRaw: sql<Uint8Array>`CAST(${EngineArtifactTable.payload_block_sha256s} AS BLOB)`,
      payload_block_index_sha256: EngineArtifactTable.payload_block_index_sha256,
      catalog_artifact_type: EngineArtifactTable.catalog_artifact_type,
      catalog_schema_diagnostic: EngineArtifactTable.catalog_schema_diagnostic,
      catalogProducerRaw: sql<Uint8Array | null>`CAST(${EngineArtifactTable.catalog_producer} AS BLOB)`,
      catalog_import_source_task_id: EngineArtifactTable.catalog_import_source_task_id,
      catalog_resource_count: EngineArtifactTable.catalog_resource_count,
      catalogResourceMediaTypesRaw: sql<Uint8Array>`CAST(${EngineArtifactTable.catalog_resource_media_types} AS BLOB)`,
      catalog_search_text: EngineArtifactTable.catalog_search_text,
      catalog_search_text_truncated: EngineArtifactTable.catalog_search_text_truncated,
      catalog_metadata_sha256: EngineArtifactTable.catalog_metadata_sha256,
      catalog_revision: EngineArtifactTable.catalog_revision,
      time_created: EngineArtifactTable.time_created,
      time_updated: EngineArtifactTable.time_updated,
    })
    .from(sql`json_each(${revisions}) requested`)
    .crossJoin(EngineArtifactTable)
    .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.catalog_revision, sql`requested.value`)))
    .all()
  const history = db
    .select({
      id: EngineArtifactVersionTable.artifact_id,
      task_id: EngineArtifactVersionTable.task_id,
      kind: EngineArtifactVersionTable.kind,
      label: EngineArtifactVersionTable.label,
      payloadRaw: sql<Uint8Array>`CAST(${EngineArtifactVersionTable.payload} AS BLOB)`,
      payload_sha256: EngineArtifactVersionTable.payload_sha256,
      payload_bytes: EngineArtifactVersionTable.payload_bytes,
      payloadBlockSHA256sRaw: sql<Uint8Array>`CAST(${EngineArtifactVersionTable.payload_block_sha256s} AS BLOB)`,
      payload_block_index_sha256: EngineArtifactVersionTable.payload_block_index_sha256,
      catalog_artifact_type: EngineArtifactVersionTable.catalog_artifact_type,
      catalog_schema_diagnostic: EngineArtifactVersionTable.catalog_schema_diagnostic,
      catalogProducerRaw: sql<Uint8Array | null>`CAST(${EngineArtifactVersionTable.catalog_producer} AS BLOB)`,
      catalog_import_source_task_id: EngineArtifactVersionTable.catalog_import_source_task_id,
      catalog_resource_count: EngineArtifactVersionTable.catalog_resource_count,
      catalogResourceMediaTypesRaw: sql<Uint8Array>`CAST(${EngineArtifactVersionTable.catalog_resource_media_types} AS BLOB)`,
      catalog_search_text: EngineArtifactVersionTable.catalog_search_text,
      catalog_search_text_truncated: EngineArtifactVersionTable.catalog_search_text_truncated,
      catalog_metadata_sha256: EngineArtifactVersionTable.catalog_metadata_sha256,
      catalog_revision: EngineArtifactVersionTable.catalog_revision,
      time_created: EngineArtifactVersionTable.time_created,
      time_updated: EngineArtifactVersionTable.time_updated,
    })
    .from(sql`json_each(${revisions}) requested`)
    .crossJoin(EngineArtifactVersionTable)
    .where(
      and(
        eq(EngineArtifactVersionTable.task_id, taskID),
        eq(EngineArtifactVersionTable.catalog_revision, sql`requested.value`),
      ),
    )
    .all()
  return [...current, ...history]
}

function verifiedArtifact(selected: ReturnType<typeof selectVersions>[number]): EngineArtifactRow {
  const decodeJSON = (raw: Uint8Array, field: string): unknown => {
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))
    } catch (cause) {
      throw new Error(`Engine Artifact ${selected.id} ${field} is not valid UTF-8 canonical JSON`, { cause })
    }
  }
  const bytes = Buffer.from(selected.payloadRaw)
  if (bytes.byteLength !== selected.payload_bytes || sha256(bytes) !== selected.payload_sha256) {
    throw new Error(`Engine Artifact ${selected.id} payload bytes do not match its canonical catalog metadata`)
  }
  const row = {
    id: selected.id,
    task_id: selected.task_id,
    kind: selected.kind,
    label: selected.label,
    payload: decodeJSON(bytes, "payload") as EngineArtifactRow["payload"],
    payload_sha256: selected.payload_sha256,
    payload_bytes: selected.payload_bytes,
    payload_block_sha256s: decodeJSON(selected.payloadBlockSHA256sRaw, "payload_block_sha256s") as string[],
    payload_block_index_sha256: selected.payload_block_index_sha256,
    catalog_artifact_type: selected.catalog_artifact_type,
    catalog_schema_diagnostic: selected.catalog_schema_diagnostic,
    catalog_producer: selected.catalogProducerRaw
      ? (decodeJSON(selected.catalogProducerRaw, "catalog_producer") as EngineArtifactRow["catalog_producer"])
      : null,
    catalog_import_source_task_id: selected.catalog_import_source_task_id,
    catalog_resource_count: selected.catalog_resource_count,
    catalog_resource_media_types: decodeJSON(
      selected.catalogResourceMediaTypesRaw,
      "catalog_resource_media_types",
    ) as string[],
    catalog_search_text: selected.catalog_search_text,
    catalog_search_text_truncated: selected.catalog_search_text_truncated,
    catalog_metadata_sha256: selected.catalog_metadata_sha256,
    catalog_revision: selected.catalog_revision,
    time_created: selected.time_created,
    time_updated: selected.time_updated,
  } satisfies EngineArtifactRow
  const producer = ArtifactProducerSchema.nullable().parse(row.catalog_producer)
  assertEngineArtifactCatalogIndexIdentity({
    id: row.id,
    artifact_id: row.id,
    task_id: row.task_id,
    kind: row.kind,
    label_index: engineArtifactCatalogLabelIndex(row.label),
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
    catalog_resource_media_types: row.catalog_resource_media_types,
    catalog_search_text: row.catalog_search_text,
    catalog_search_text_truncated: row.catalog_search_text_truncated,
    catalog_metadata_sha256: row.catalog_metadata_sha256,
  })
  const derivedPayload = deriveEngineArtifactCatalogMetadata({
    kind: row.kind,
    payloadText: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  })
  if (row.payload_block_index_sha256 !== derivedPayload.payload_block_index_sha256) {
    throw new Error(
      `artifact_read: Engine Artifact ${row.id} payload block index does not match its canonical catalog metadata`,
    )
  }
  return row
}

/** One read cut across both partitions. Validate every selected version against
 * its exact immutable locator before returning any envelope to a reader. */
export function requireEngineArtifactsByLocator(input: {
  db?: Database.TxOrDb
  taskID: string
  locators: readonly EngineLocator[]
}): EngineArtifactRow[] {
  if (input.locators.length === 0) return []
  const read = (db: Database.TxOrDb) => {
    const rows = selectVersions(db, input.taskID, input.locators)
    const byRevision = new Map(rows.map((row) => [row.catalog_revision, row]))
    if (byRevision.size !== rows.length) throw new Error("Duplicate Engine Artifact catalog revision")
    return input.locators.map((locator) => {
      const row = byRevision.get(locator.catalog_revision)
      if (row && row.id === locator.artifact_id && row.payload_sha256 === locator.expected_sha256) return row
      const existing = db
        .select({ taskID: EngineArtifactTable.task_id })
        .from(EngineArtifactTable)
        .where(eq(EngineArtifactTable.id, locator.artifact_id))
        .get()
      if (existing && existing.taskID !== input.taskID) {
        throw new Error(`Exact Engine Artifact ${locator.artifact_id} belongs to another Task`)
      }
      throw new Error(
        `Exact Engine Artifact ${locator.artifact_id}@revision=${locator.catalog_revision}@${locator.expected_sha256} does not exist`,
      )
    })
  }
  return (input.db ? read(input.db) : Database.readSnapshot(read)).map(verifiedArtifact)
}

export function requireEngineArtifactByLocator(input: {
  db?: Database.TxOrDb
  taskID: string
  locator: EngineLocator
}): EngineArtifactRow {
  return requireEngineArtifactsByLocator({ ...input, locators: [input.locator] })[0]!
}
