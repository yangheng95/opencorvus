import { type ExactEngineRow, sha256, type ArtifactReadResult } from "./model"
import { Database, sql, eq, and, desc } from "@/storage/db"
import { EngineArtifactTable, type EngineArtifactKind, EngineArtifactVersionTable } from "@/engine/engine.sql"
import {
  ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS,
  engineArtifactCatalogLabelIndex,
} from "@/engine/artifact-catalog-constants"
import { ArtifactProducerSchema, type ArtifactReadInput } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  assertEngineArtifactCatalogIndexIdentity,
  ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES,
  engineArtifactPayloadBlockIndexSHA256,
} from "@/engine/artifact-catalog-metadata"
import { decodeUTF8Window } from "./text-window"

function exactEngineRow(artifactID: string): ExactEngineRow {
  const row = Database.use((db) =>
    db
      .select({
        id: EngineArtifactTable.id,
        taskID: EngineArtifactTable.task_id,
        kind: EngineArtifactTable.kind,
        label: sql<string>`substr(${EngineArtifactTable.label}, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})`,
        payloadSHA256: EngineArtifactTable.payload_sha256,
        payloadBytes: EngineArtifactTable.payload_bytes,
        payloadBlockIndexSHA256: EngineArtifactTable.payload_block_index_sha256,
        artifactType: EngineArtifactTable.catalog_artifact_type,
        schemaDiagnostic: EngineArtifactTable.catalog_schema_diagnostic,
        producer: EngineArtifactTable.catalog_producer,
        importSourceTaskID: EngineArtifactTable.catalog_import_source_task_id,
        resourceCount: EngineArtifactTable.catalog_resource_count,
        resourceMediaTypes: EngineArtifactTable.catalog_resource_media_types,
        catalogSearchText: EngineArtifactTable.catalog_search_text,
        catalogSearchTextTruncated: EngineArtifactTable.catalog_search_text_truncated,
        catalogMetadataSHA256: EngineArtifactTable.catalog_metadata_sha256,
        catalogRevision: EngineArtifactTable.catalog_revision,
        timeCreated: EngineArtifactTable.time_created,
        timeUpdated: EngineArtifactTable.time_updated,
      })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.id, artifactID))
      .get(),
  )
  if (!row) throw new Error(`artifact_read: Engine Artifact ${artifactID} does not exist`)
  assertExactEngineIndex(row)
  return row
}

function assertExactEngineIndex(row: ExactEngineRow): void {
  const producer = ArtifactProducerSchema.nullable().safeParse(row.producer)
  if (!producer.success) {
    throw new Error(`Engine Artifact ${row.id} catalog producer metadata is invalid`)
  }
  assertEngineArtifactCatalogIndexIdentity({
    id: row.id,
    artifact_id: row.id,
    task_id: row.taskID,
    kind: row.kind,
    label_index: row.label,
    time_created: row.timeCreated,
    time_updated: row.timeUpdated,
    payload_sha256: row.payloadSHA256,
    payload_bytes: row.payloadBytes,
    payload_block_index_sha256: row.payloadBlockIndexSHA256,
    catalog_artifact_type: row.artifactType,
    catalog_schema_diagnostic: row.schemaDiagnostic,
    catalog_producer: producer.data,
    catalog_import_source_task_id: row.importSourceTaskID,
    catalog_resource_count: row.resourceCount,
    catalog_resource_media_types: row.resourceMediaTypes,
    catalog_search_text: row.catalogSearchText,
    catalog_search_text_truncated: row.catalogSearchTextTruncated,
    catalog_metadata_sha256: row.catalogMetadataSHA256,
  })
}

export function exactEngineArtifactLocator(input: {
  taskID: string
  artifactID: string
}): Extract<ArtifactReadInput["locator"], { source: "engine_artifact" }> {
  const row = exactEngineRow(input.artifactID)
  if (row.taskID !== input.taskID) {
    throw new Error(`artifact locator: Engine Artifact ${row.id} belongs to another Task`)
  }
  return {
    source: "engine_artifact",
    artifact_id: row.id,
    catalog_revision: row.catalogRevision,
    expected_sha256: row.payloadSHA256,
  }
}

type ExactEngineArtifactReadIndex = Readonly<{
  id: string
  taskID: string
  kind: EngineArtifactKind
  label: string
  payloadSHA256: string
  payloadBytes: number
  payloadBlockIndexSHA256: string
  artifactType: string | null
  schemaDiagnostic: string | null
  producer: unknown
  importSourceTaskID: string | null
  resourceCount: number
  resourceMediaTypes: string[]
  catalogSearchText: string
  catalogSearchTextTruncated: boolean
  catalogMetadataSHA256: string
  catalogRevision: number
  timeCreated: number
  timeUpdated: number
  partition: "current" | "history"
}>

export class ArtifactReadNotFoundError extends Error {
  override readonly name = "ArtifactReadNotFoundError"
}

export class ArtifactReadRangeError extends Error {
  override readonly name = "ArtifactReadRangeError"
}

export function exactEngineArtifactReadIndex(input: {
  db: Database.TxOrDb
  taskID: string
  artifactID: string
  catalogRevision: number
  expectedSHA256: string
}): ExactEngineArtifactReadIndex {
  const current = input.db
    .select({
      id: EngineArtifactTable.id,
      taskID: EngineArtifactTable.task_id,
      kind: EngineArtifactTable.kind,
      label: EngineArtifactTable.label,
      payloadSHA256: EngineArtifactTable.payload_sha256,
      payloadBytes: EngineArtifactTable.payload_bytes,
      payloadBlockIndexSHA256: EngineArtifactTable.payload_block_index_sha256,
      artifactType: EngineArtifactTable.catalog_artifact_type,
      schemaDiagnostic: EngineArtifactTable.catalog_schema_diagnostic,
      producer: EngineArtifactTable.catalog_producer,
      importSourceTaskID: EngineArtifactTable.catalog_import_source_task_id,
      resourceCount: EngineArtifactTable.catalog_resource_count,
      resourceMediaTypes: EngineArtifactTable.catalog_resource_media_types,
      catalogSearchText: EngineArtifactTable.catalog_search_text,
      catalogSearchTextTruncated: EngineArtifactTable.catalog_search_text_truncated,
      catalogMetadataSHA256: EngineArtifactTable.catalog_metadata_sha256,
      catalogRevision: EngineArtifactTable.catalog_revision,
      timeCreated: EngineArtifactTable.time_created,
      timeUpdated: EngineArtifactTable.time_updated,
    })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.id, input.artifactID),
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.catalog_revision, input.catalogRevision),
        eq(EngineArtifactTable.payload_sha256, input.expectedSHA256),
      ),
    )
    .get()
  const selected = current
    ? ({ ...current, partition: "current" } as const)
    : (() => {
        const history = input.db
          .select({
            id: EngineArtifactVersionTable.artifact_id,
            taskID: EngineArtifactVersionTable.task_id,
            kind: EngineArtifactVersionTable.kind,
            label: EngineArtifactVersionTable.label,
            payloadSHA256: EngineArtifactVersionTable.payload_sha256,
            payloadBytes: EngineArtifactVersionTable.payload_bytes,
            payloadBlockIndexSHA256: EngineArtifactVersionTable.payload_block_index_sha256,
            artifactType: EngineArtifactVersionTable.catalog_artifact_type,
            schemaDiagnostic: EngineArtifactVersionTable.catalog_schema_diagnostic,
            producer: EngineArtifactVersionTable.catalog_producer,
            importSourceTaskID: EngineArtifactVersionTable.catalog_import_source_task_id,
            resourceCount: EngineArtifactVersionTable.catalog_resource_count,
            resourceMediaTypes: EngineArtifactVersionTable.catalog_resource_media_types,
            catalogSearchText: EngineArtifactVersionTable.catalog_search_text,
            catalogSearchTextTruncated: EngineArtifactVersionTable.catalog_search_text_truncated,
            catalogMetadataSHA256: EngineArtifactVersionTable.catalog_metadata_sha256,
            catalogRevision: EngineArtifactVersionTable.catalog_revision,
            timeCreated: EngineArtifactVersionTable.time_created,
            timeUpdated: EngineArtifactVersionTable.time_updated,
          })
          .from(EngineArtifactVersionTable)
          .where(
            and(
              eq(EngineArtifactVersionTable.artifact_id, input.artifactID),
              eq(EngineArtifactVersionTable.task_id, input.taskID),
              eq(EngineArtifactVersionTable.catalog_revision, input.catalogRevision),
              eq(EngineArtifactVersionTable.payload_sha256, input.expectedSHA256),
            ),
          )
          .orderBy(desc(EngineArtifactVersionTable.catalog_revision))
          .limit(1)
          .get()
        return history ? ({ ...history, partition: "history" } as const) : undefined
      })()
  if (!selected) {
    const existing = input.db
      .select({ taskID: EngineArtifactTable.task_id })
      .from(EngineArtifactTable)
      .where(eq(EngineArtifactTable.id, input.artifactID))
      .get()
    if (existing && existing.taskID !== input.taskID) {
      throw new ArtifactReadNotFoundError(`artifact_read: Engine Artifact ${input.artifactID} belongs to another Task`)
    }
    throw new ArtifactReadNotFoundError(
      `Exact Engine Artifact ${input.artifactID}@revision=${input.catalogRevision}@${input.expectedSHA256} does not exist`,
    )
  }
  const producer = ArtifactProducerSchema.nullable().parse(selected.producer)
  assertEngineArtifactCatalogIndexIdentity({
    id: selected.id,
    artifact_id: selected.id,
    task_id: selected.taskID,
    kind: selected.kind,
    label_index: engineArtifactCatalogLabelIndex(selected.label),
    time_created: selected.timeCreated,
    time_updated: selected.timeUpdated,
    payload_sha256: selected.payloadSHA256,
    payload_bytes: selected.payloadBytes,
    payload_block_index_sha256: selected.payloadBlockIndexSHA256,
    catalog_artifact_type: selected.artifactType,
    catalog_schema_diagnostic: selected.schemaDiagnostic,
    catalog_producer: producer,
    catalog_import_source_task_id: selected.importSourceTaskID,
    catalog_resource_count: selected.resourceCount,
    catalog_resource_media_types: selected.resourceMediaTypes,
    catalog_search_text: selected.catalogSearchText,
    catalog_search_text_truncated: selected.catalogSearchTextTruncated,
    catalog_metadata_sha256: selected.catalogMetadataSHA256,
  })
  return selected
}

export function exactEngineArtifactReadWindow(input: {
  db: Database.TxOrDb
  index: ExactEngineArtifactReadIndex
  byteOffset: number
  maxBytes: number
}): { bytes: Uint8Array; windowStart: number } {
  if (input.byteOffset > input.index.payloadBytes) {
    throw new ArtifactReadRangeError(
      `artifact_read ${input.index.id}: byte_offset ${input.byteOffset} exceeds ${input.index.payloadBytes} bytes`,
    )
  }
  const firstBlock = Math.floor(input.byteOffset / ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES)
  const requestedEnd = Math.min(input.index.payloadBytes, input.byteOffset + input.maxBytes + 3)
  const lastBlockExclusive = Math.ceil(requestedEnd / ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES)
  const windowStart = firstBlock * ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES
  const windowEnd = Math.min(input.index.payloadBytes, lastBlockExclusive * ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES)
  const length = windowEnd - windowStart
  const hashPaths = [0, 1, 2].map((offset) => `$[${firstBlock + offset}]`)
  const selectedWindow =
    input.index.partition === "current"
      ? input.db
          .select({
            bytes: sql<Uint8Array>`CAST(substr(CAST(${EngineArtifactTable.payload} AS BLOB), ${windowStart + 1}, ${length}) AS BLOB)`,
            firstHash: sql<string | null>`json_extract(${EngineArtifactTable.payload_block_sha256s}, ${hashPaths[0]})`,
            secondHash: sql<string | null>`json_extract(${EngineArtifactTable.payload_block_sha256s}, ${hashPaths[1]})`,
            thirdHash: sql<string | null>`json_extract(${EngineArtifactTable.payload_block_sha256s}, ${hashPaths[2]})`,
            allHashes: EngineArtifactTable.payload_block_sha256s,
          })
          .from(EngineArtifactTable)
          .where(
            and(
              eq(EngineArtifactTable.id, input.index.id),
              eq(EngineArtifactTable.task_id, input.index.taskID),
              eq(EngineArtifactTable.catalog_revision, input.index.catalogRevision),
            ),
          )
          .get()
      : input.db
          .select({
            bytes: sql<Uint8Array>`CAST(substr(CAST(${EngineArtifactVersionTable.payload} AS BLOB), ${windowStart + 1}, ${length}) AS BLOB)`,
            firstHash: sql<
              string | null
            >`json_extract(${EngineArtifactVersionTable.payload_block_sha256s}, ${hashPaths[0]})`,
            secondHash: sql<
              string | null
            >`json_extract(${EngineArtifactVersionTable.payload_block_sha256s}, ${hashPaths[1]})`,
            thirdHash: sql<
              string | null
            >`json_extract(${EngineArtifactVersionTable.payload_block_sha256s}, ${hashPaths[2]})`,
            allHashes: EngineArtifactVersionTable.payload_block_sha256s,
          })
          .from(EngineArtifactVersionTable)
          .where(
            and(
              eq(EngineArtifactVersionTable.artifact_id, input.index.id),
              eq(EngineArtifactVersionTable.task_id, input.index.taskID),
              eq(EngineArtifactVersionTable.catalog_revision, input.index.catalogRevision),
            ),
          )
          .get()
  if (!selectedWindow) {
    throw new Error(`artifact_read: Engine Artifact ${input.index.id} changed during its exact read`)
  }
  if (selectedWindow.bytes.byteLength !== length) {
    throw new Error(
      `artifact_read: Engine Artifact ${input.index.id} payload bytes do not match its canonical catalog metadata`,
    )
  }
  const bytes = Buffer.from(selectedWindow.bytes)
  const allHashes = selectedWindow.allHashes
  if (!Array.isArray(allHashes) || allHashes.some((hash) => typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) {
    throw new Error(`artifact_read: Engine Artifact ${input.index.id} payload block index is malformed`)
  }
  if (
    engineArtifactPayloadBlockIndexSHA256({
      payloadSHA256: input.index.payloadSHA256,
      payloadBytes: input.index.payloadBytes,
      blockSHA256s: allHashes,
    }) !== input.index.payloadBlockIndexSHA256
  ) {
    throw new Error(
      `artifact_read: Engine Artifact ${input.index.id} payload block index does not match its canonical catalog metadata`,
    )
  }
  const coveredHashes = [selectedWindow.firstHash, selectedWindow.secondHash, selectedWindow.thirdHash]
  for (let block = firstBlock; block < lastBlockExclusive; block += 1) {
    const relativeStart = block * ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES - windowStart
    const blockBytes = bytes.subarray(relativeStart, relativeStart + ENGINE_ARTIFACT_PAYLOAD_BLOCK_BYTES)
    if (coveredHashes[block - firstBlock] !== sha256(blockBytes)) {
      throw new Error(
        `artifact_read: Engine Artifact ${input.index.id} payload bytes do not match its canonical catalog metadata; payload block ${block} does not match its canonical catalog metadata`,
      )
    }
  }
  return { bytes, windowStart }
}

export function boundedEngineArtifactTextReadResult(input: {
  locator: Extract<ArtifactReadInput["locator"], { source: "engine_artifact" }>
  index: ExactEngineArtifactReadIndex
  bytes: Uint8Array
  windowStart: number
  byteOffset: number
  maxBytes: number
}): ArtifactReadResult {
  const relativeOffset = input.byteOffset - input.windowStart
  if (relativeOffset < input.bytes.byteLength && (input.bytes[relativeOffset]! & 0xc0) === 0x80) {
    throw new Error(`artifact_read ${input.index.id}: byte_offset ${input.byteOffset} is not a UTF-8 boundary`)
  }
  const { text, byteEnd } = decodeUTF8Window({
    bytes: input.bytes.subarray(relativeOffset),
    offset: input.byteOffset,
    maxBytes: input.maxBytes,
    context: `artifact_read ${input.index.id}`,
  })
  const complete = byteEnd === input.index.payloadBytes
  return {
    chunk: {
      locator: input.locator,
      media_type: "application/json",
      byte_start: input.byteOffset,
      byte_end: byteEnd,
      next_offset: complete ? null : byteEnd,
      total_bytes: input.index.payloadBytes,
      complete,
      sha256: input.index.payloadSHA256,
      text,
      attachment: false,
    },
  }
}

/**
 * Resolve one exact Engine Artifact for Host-side domain validation without
 * falling back to an ID-only second read. The returned row, digest metadata,
 * and payload belong to one SQLite statement snapshot.
 */
/**
 * The immutable payload digest of one exact catalog revision.
 *
 * `artifact_id` plus `catalog_revision` already identify exactly one version,
 * so the digest is derived here instead of being restated by a caller that
 * would have to transcribe it.
 */
export function engineArtifactRevisionDigest(input: {
  db?: Database.TxOrDb
  taskID: string
  artifactID: string
  catalogRevision: number
}): string {
  const query = (db: Database.TxOrDb) => {
    const current = db
      .select({ sha256: EngineArtifactTable.payload_sha256, taskID: EngineArtifactTable.task_id })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.id, input.artifactID),
          eq(EngineArtifactTable.catalog_revision, input.catalogRevision),
        ),
      )
      .get()
    if (current) return current
    return db
      .select({
        sha256: EngineArtifactVersionTable.payload_sha256,
        taskID: EngineArtifactVersionTable.task_id,
      })
      .from(EngineArtifactVersionTable)
      .where(
        and(
          eq(EngineArtifactVersionTable.artifact_id, input.artifactID),
          eq(EngineArtifactVersionTable.catalog_revision, input.catalogRevision),
        ),
      )
      .orderBy(desc(EngineArtifactVersionTable.catalog_revision))
      .limit(1)
      .get()
  }
  const selected = input.db ? query(input.db) : Database.use(query)
  if (!selected) {
    throw new Error(`Exact Engine Artifact ${input.artifactID}@revision=${input.catalogRevision} does not exist`)
  }
  if (selected.taskID !== input.taskID) {
    throw new Error(`Exact Engine Artifact ${input.artifactID} belongs to another Task`)
  }
  return selected.sha256
}
